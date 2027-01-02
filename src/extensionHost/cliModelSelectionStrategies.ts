import { resolveDshConfigModel, type DshConfigModels } from "../cli/dshConfigModels";
import { resolveGrokConfigModel, type GrokConfigModels } from "../cli/grokConfigModels";
import { resolveKimiCodeConfigModel, type KimiCodeConfigModels } from "../config/kimiCodeConfig";
import { resolveZcodeConfigModel, type ZcodeConfigModels } from "../config/zcodeConfig";
import type { PiLoopModels } from "../config/piConfig";
import type { CliCapabilityResult, CliName } from "../cli/types";
import {
  getManagedModelOptionsForCliFromStore,
  getModelOptionsForCliFromStore,
  getSelectedCliModelFromStore,
  getSelectedLoopCliModelFromStore,
  mergeUniqueModelNames,
  normalizeCliModelName,
  selectCliLoopModelInStore,
  selectCliModelInStore,
  type CliModelStore,
  type LoopTaskRoleForModelSelection,
} from "../modelSelectionStore";

export type CliModelSelectionStrategyDeps = {
  getCodexConfigModel?: (configId: string | null | undefined) => string | null | undefined;
  getGrokConfigModels: (configId: string | null | undefined) => GrokConfigModels | undefined;
  resolveDefaultGrokStoreKey: () => string;
  getDshConfigModels?: (configId: string | null | undefined) => DshConfigModels | undefined;
  resolveDefaultDshStoreKey?: () => string;
  getKimiCodeConfigModels?: (configId: string | null | undefined) => KimiCodeConfigModels | undefined;
  resolveDefaultKimiCodeStoreKey?: () => string;
  getZcodeConfigModels?: (configId: string | null | undefined) => ZcodeConfigModels | undefined;
  resolveDefaultZcodeStoreKey?: () => string;
  getPiLoopModels?: (configId: string | null | undefined) => PiLoopModels | undefined;
};

export type CliModelSelectionFeature = "model-selection" | "loop-role-model-selection";
export type CliModelSelectionCapability = CliCapabilityResult<
  CliName,
  CliModelSelectionFeature,
  "unsupported-by-cli"
>;

export type CliModelSelectionStrategy = {
  getCapability: (feature: CliModelSelectionFeature) => CliModelSelectionCapability;
  getSelectedModel: (store: CliModelStore, configId: string | null) => string | null;
  getSelectedLoopModel: (
    store: CliModelStore,
    role: LoopTaskRoleForModelSelection,
    configId: string | null,
  ) => string | null;
  getModelOptions: (store: CliModelStore, configId: string | null) => string[];
  getManagedModelOptions: (store: CliModelStore, configId: string | null) => string[];
  selectModel: (store: CliModelStore, model: string | null, configId: string | null) => CliModelStore;
  selectLoopModel: (
    store: CliModelStore,
    role: LoopTaskRoleForModelSelection,
    model: string | null,
    configId: string | null,
  ) => CliModelStore;
  resolveStoreConfigKey: (configId: string | null | undefined) => string | null;
  getModelDisplayName: (model: string | null, configId: string | null) => string | null;
};

type StoreBackedCliName = Exclude<CliName, "grok" | "dsh" | "kimi-code" | "zcode">;

function withCapabilities(
  cli: CliName,
  supportedFeatures: readonly CliModelSelectionFeature[],
  strategy: Omit<CliModelSelectionStrategy, "getCapability">,
): CliModelSelectionStrategy {
  return {
    ...strategy,
    getCapability(feature) {
      if (supportedFeatures.includes(feature)) {
        return { supported: true, cli, feature };
      }
      return { supported: false, cli, feature, reason: "unsupported-by-cli" };
    },
  };
}

const UNCONFIGURED_DSH_STORE_KEY = "dsh:unconfigured";
const UNCONFIGURED_KIMI_CODE_STORE_KEY = "kimi-code:unconfigured";
const UNCONFIGURED_ZCODE_STORE_KEY = "zcode:unconfigured";

function createStoreBackedCliModelSelectionStrategy(cli: StoreBackedCliName): CliModelSelectionStrategy {
  const supportedFeatures: CliModelSelectionFeature[] = cli === "codex"
    ? ["model-selection", "loop-role-model-selection"]
    : cli === "opencode" || cli === "pi"
      ? ["loop-role-model-selection"]
      : [];
  return withCapabilities(cli, supportedFeatures, {
    getSelectedModel(store, configId) {
      return getSelectedCliModelFromStore(store, cli, configId);
    },
    getSelectedLoopModel(store, role, configId) {
      return getSelectedLoopCliModelFromStore(store, cli, role, configId);
    },
    getModelOptions(store, configId) {
      return getModelOptionsForCliFromStore(store, cli, configId);
    },
    getManagedModelOptions(store, configId) {
      return getManagedModelOptionsForCliFromStore(store, cli, configId);
    },
    selectModel(store, model, configId) {
      return selectCliModelInStore(store, cli, model, configId);
    },
    selectLoopModel(store, role, model, configId) {
      return selectCliLoopModelInStore(store, cli, role, model, configId);
    },
    resolveStoreConfigKey(configId) {
      return configId ?? null;
    },
    getModelDisplayName(model) {
      return model;
    },
  });
}

function createCodexCliModelSelectionStrategy(deps: CliModelSelectionStrategyDeps): CliModelSelectionStrategy {
  const stored = createStoreBackedCliModelSelectionStrategy("codex");

  function resolveModel(model: string | null, configId: string | null): string | null {
    const configuredModel = normalizeCliModelName(deps.getCodexConfigModel?.(configId));
    if (!model || model.toLowerCase() === configuredModel?.toLowerCase()) {
      return configuredModel ?? model;
    }
    return model;
  }

  return {
    ...stored,
    getSelectedModel(store, configId) {
      return resolveModel(stored.getSelectedModel(store, configId), configId);
    },
    getSelectedLoopModel(store, role, configId) {
      const configuredModel = normalizeCliModelName(deps.getCodexConfigModel?.(configId));
      const roleModel = configId ? normalizeCliModelName(store.selectedLoopByConfigId?.[configId]?.[role]) : null;
      if (configuredModel && (
        (!roleModel && !stored.getSelectedModel(store, configId))
        || roleModel?.toLowerCase() === configuredModel.toLowerCase()
      )) {
        return configuredModel;
      }
      return resolveModel(stored.getSelectedLoopModel(store, role, configId), configId);
    },
    getModelOptions(store, configId) {
      const configuredModel = normalizeCliModelName(deps.getCodexConfigModel?.(configId));
      return mergeUniqueModelNames(
        configuredModel ? [configuredModel] : [],
        stored.getModelOptions(store, configId),
      );
    },
  };
}

function createGrokCliModelSelectionStrategy(deps: CliModelSelectionStrategyDeps): CliModelSelectionStrategy {
  function resolveStoreConfigKey(configId: string | null | undefined): string {
    return configId ?? deps.resolveDefaultGrokStoreKey();
  }

  function getSelectedModel(store: CliModelStore, configId: string | null): string | null {
    const selectedModel = getSelectedCliModelFromStore(store, "grok", resolveStoreConfigKey(configId));
    return resolveGrokConfigModel(deps.getGrokConfigModels(configId), selectedModel);
  }

  return withCapabilities("grok", ["model-selection", "loop-role-model-selection"], {
    getSelectedModel,
    getSelectedLoopModel(store, role, configId) {
      const storedRoleModel = store.selectedLoopByConfigId?.[resolveStoreConfigKey(configId)]?.[role];
      return resolveGrokConfigModel(
        deps.getGrokConfigModels(configId),
        storedRoleModel ?? getSelectedModel(store, configId),
      );
    },
    getModelOptions(_store, configId) {
      return [...(deps.getGrokConfigModels(configId)?.models ?? [])];
    },
    getManagedModelOptions(_store, configId) {
      return [];
    },
    selectModel(store, model, configId) {
      const resolved = resolveGrokConfigModel(deps.getGrokConfigModels(configId), model);
      const storeKey = resolveStoreConfigKey(configId);
      return {
        ...store,
        selectedByConfigId: {
          ...store.selectedByConfigId,
          [storeKey]: resolved ?? "",
        },
      };
    },
    selectLoopModel(store, role, model, configId) {
      const resolved = resolveGrokConfigModel(deps.getGrokConfigModels(configId), model);
      const storeKey = resolveStoreConfigKey(configId);
      const selection = { ...store.selectedLoopByConfigId[storeKey] };
      if (resolved) {
        selection[role] = resolved;
      } else {
        delete selection[role];
      }
      return {
        ...store,
        selectedLoopByConfigId: {
          ...store.selectedLoopByConfigId,
          [storeKey]: selection,
        },
      };
    },
    resolveStoreConfigKey,
    getModelDisplayName(model, configId) {
      if (model) {
        return deps.getGrokConfigModels(configId)?.labels[model] ?? model;
      }
      return model;
    },
  });
}

type ProfileModelList = { models: string[]; labels: Record<string, string> };

type ProfileModelSelectionOptions = {
  cli: CliName;
  getModels: (configId: string | null | undefined) => ProfileModelList | undefined;
  resolveModel: (models: ProfileModelList | undefined, model: string | null) => string | null;
  resolveDefaultStoreKey: () => string | undefined;
  unconfiguredStoreKey: string;
  getModelDisplayName: (models: ProfileModelList | undefined, model: string) => string | null;
};

function createProfileModelSelectionStrategy(options: ProfileModelSelectionOptions): CliModelSelectionStrategy {
  function resolveStoreConfigKey(configId: string | null | undefined): string {
    return configId ?? options.resolveDefaultStoreKey() ?? options.unconfiguredStoreKey;
  }

  function getSelectedModel(store: CliModelStore, configId: string | null): string | null {
    const storedModel = store.selectedByConfigId?.[resolveStoreConfigKey(configId)];
    return options.resolveModel(options.getModels(configId), typeof storedModel === "string" ? storedModel : null);
  }

  return withCapabilities(options.cli, ["model-selection", "loop-role-model-selection"], {
    getSelectedModel,
    getSelectedLoopModel(store, role, configId) {
      const storedRoleModel = store.selectedLoopByConfigId?.[resolveStoreConfigKey(configId)]?.[role];
      return options.resolveModel(options.getModels(configId), storedRoleModel ?? getSelectedModel(store, configId));
    },
    getModelOptions(_store, configId) {
      return [...(options.getModels(configId)?.models ?? [])];
    },
    getManagedModelOptions(_store, configId) {
      return [...(options.getModels(configId)?.models ?? [])];
    },
    selectModel(store, model, configId) {
      const resolved = options.resolveModel(options.getModels(configId), model);
      const storeKey = resolveStoreConfigKey(configId);
      return {
        ...store,
        selectedByConfigId: { ...store.selectedByConfigId, [storeKey]: resolved ?? "" },
      };
    },
    selectLoopModel(store, role, model, configId) {
      const resolved = options.resolveModel(options.getModels(configId), model);
      const storeKey = resolveStoreConfigKey(configId);
      const selection = { ...store.selectedLoopByConfigId[storeKey] };
      if (resolved) {
        selection[role] = resolved;
      } else {
        delete selection[role];
      }
      return {
        ...store,
        selectedLoopByConfigId: { ...store.selectedLoopByConfigId, [storeKey]: selection },
      };
    },
    resolveStoreConfigKey,
    getModelDisplayName(model, configId) {
      if (!model) {
        return model;
      }
      return options.getModelDisplayName(options.getModels(configId), model);
    },
  });
}

function createDshCliModelSelectionStrategy(deps: CliModelSelectionStrategyDeps): CliModelSelectionStrategy {
  return createProfileModelSelectionStrategy({
    cli: "dsh",
    getModels: (configId) => deps.getDshConfigModels?.(configId),
    resolveModel: (models, model) => resolveDshConfigModel(models as DshConfigModels | undefined, model),
    resolveDefaultStoreKey: () => deps.resolveDefaultDshStoreKey?.(),
    unconfiguredStoreKey: UNCONFIGURED_DSH_STORE_KEY,
    getModelDisplayName(models, model) {
      const config = models as DshConfigModels | undefined;
      if (!config || config.error || !config.models.includes(model)) {
        return null;
      }
      return config.labels[model] ?? model;
    },
  });
}

function createKimiCodeCliModelSelectionStrategy(deps: CliModelSelectionStrategyDeps): CliModelSelectionStrategy {
  return createProfileModelSelectionStrategy({
    cli: "kimi-code",
    getModels: (configId) => deps.getKimiCodeConfigModels?.(configId),
    resolveModel: (models, model) => resolveKimiCodeConfigModel(models as KimiCodeConfigModels | undefined, model),
    resolveDefaultStoreKey: () => deps.resolveDefaultKimiCodeStoreKey?.(),
    unconfiguredStoreKey: UNCONFIGURED_KIMI_CODE_STORE_KEY,
    getModelDisplayName: (models, model) => models?.labels[model] ?? model,
  });
}

function createZcodeCliModelSelectionStrategy(deps: CliModelSelectionStrategyDeps): CliModelSelectionStrategy {
  return createProfileModelSelectionStrategy({
    cli: "zcode",
    getModels: (configId) => deps.getZcodeConfigModels?.(configId),
    resolveModel: (models, model) => resolveZcodeConfigModel(models as ZcodeConfigModels | undefined, model),
    resolveDefaultStoreKey: () => deps.resolveDefaultZcodeStoreKey?.(),
    unconfiguredStoreKey: UNCONFIGURED_ZCODE_STORE_KEY,
    getModelDisplayName: (models, model) => models?.labels[model] ?? model,
  });
}

export function createCliModelSelectionStrategies(
  deps: CliModelSelectionStrategyDeps,
): Record<CliName, CliModelSelectionStrategy> {
  return {
    codex: createCodexCliModelSelectionStrategy(deps),
    claude: createStoreBackedCliModelSelectionStrategy("claude"),
    opencode: createStoreBackedCliModelSelectionStrategy("opencode"),
    grok: createGrokCliModelSelectionStrategy(deps),
    dsh: createDshCliModelSelectionStrategy(deps),
    "kimi-code": createKimiCodeCliModelSelectionStrategy(deps),
    zcode: createZcodeCliModelSelectionStrategy(deps),
    pi: {
      ...createStoreBackedCliModelSelectionStrategy("pi"),
      getSelectedLoopModel(store, role, configId) {
        const config = deps.getPiLoopModels?.(configId);
        const selected = configId ? store.selectedLoopByConfigId?.[configId]?.[role] : undefined;
        return selected && config?.models.includes(selected) ? selected : config?.defaultModel ?? null;
      },
      getModelOptions(_store, configId) {
        return deps.getPiLoopModels?.(configId)?.models ?? [];
      },
      selectLoopModel(store, role, model, configId) {
        if (!configId || !model || !deps.getPiLoopModels?.(configId)?.models.includes(model)) return store;
        return {
          ...store,
          selectedLoopByConfigId: {
            ...store.selectedLoopByConfigId,
            [configId]: { ...store.selectedLoopByConfigId?.[configId], [role]: model },
          },
        };
      },
      getModelDisplayName(model, configId) {
        return model ? deps.getPiLoopModels?.(configId)?.labels[model] ?? model : null;
      },
    },
  };
}
