import type { CliName } from "../../cli/types";

export type WebviewCliModelNormalizationScope = "generic" | "role-payload" | "subtask";
export type WebviewCliModelThinkingScope = "generic" | "loop-role" | "subtask";

export type WebviewCliModelOptionContext = {
  configuredDefaultModel?: unknown;
};

export type WebviewCliModelOptionDescription = {
  usesConfigDeclaredModels: boolean;
  supportsManagedModelSelection: boolean;
  supportsModelSelection: boolean;
  canOpenModelManagerDialog: boolean;
  supportsLoopRoleModelSelection: boolean;
  noConfiguredModelLabelKey: string;
  noConfiguredModelText?: string;
};

export type WebviewCliModelThinkingOptionsContext = {
  scope: WebviewCliModelThinkingScope;
  advertisedOptions?: unknown;
  optionsAdvertised?: boolean;
  modelOptions?: unknown;
};

export type WebviewCliModelDefaultThinkingContext = {
  scope: WebviewCliModelThinkingScope;
  selectedValue?: unknown;
  currentValue?: unknown;
  options?: readonly unknown[];
};

export type WebviewCliModelStrategy = {
  describeModelOptions(context?: WebviewCliModelOptionContext): WebviewCliModelOptionDescription;
  normalizeThinkingValue(value: unknown, scope: WebviewCliModelNormalizationScope): string;
  getThinkingOptions(context: WebviewCliModelThinkingOptionsContext): string[];
  getDefaultThinkingValue(context: WebviewCliModelDefaultThinkingContext): string;
};

export function createWebviewCliModelStrategies(): Record<CliName, WebviewCliModelStrategy> {
  const extendedOptions = ["low", "medium", "high", "xhigh", "max", "ultra"];
  const nativeOptions = ["low", "medium", "high", "xhigh", "max"];
  const baseGenericOptions = ["low", "medium", "high"];

  function readString(value: unknown): string {
    return typeof value === "string" ? value : "";
  }

  function copyOptions(value: unknown): string[] {
    return Array.isArray(value) ? value.slice() as string[] : [];
  }

  function filterOptions(value: unknown, allowed: readonly string[]): string[] {
    return Array.isArray(value)
      ? value.filter((option): option is string => typeof option === "string" && allowed.includes(option))
      : [];
  }

  function normalizeValue(value: unknown, allowed: readonly string[], offValue: string, ultraValue?: string): string {
    const normalized = readString(value).trim();
    if (normalized === "ultra" && ultraValue !== undefined) {
      return ultraValue;
    }
    if (normalized === "off") {
      return offValue;
    }
    return allowed.includes(normalized) ? normalized : "";
  }

  function createDescription(
    overrides: Partial<WebviewCliModelOptionDescription>,
  ): WebviewCliModelOptionDescription {
    return {
      usesConfigDeclaredModels: false,
      supportsManagedModelSelection: false,
      supportsModelSelection: false,
      canOpenModelManagerDialog: false,
      supportsLoopRoleModelSelection: false,
      noConfiguredModelLabelKey: "modelOptionDefault",
      ...overrides,
    };
  }

  function readOptions(context: WebviewCliModelDefaultThinkingContext): readonly unknown[] {
    return Array.isArray(context.options) ? context.options : [];
  }

  function firstOption(options: readonly unknown[]): string {
    return typeof options[0] === "string" ? options[0] : "";
  }

  function genericDefault(context: WebviewCliModelDefaultThinkingContext): string {
    const options = readOptions(context);
    const current = readString(context.currentValue);
    return options.includes(current) ? current : options.includes("high") ? "high" : firstOption(options);
  }

  function optionsDefault(context: WebviewCliModelDefaultThinkingContext): string {
    const options = readOptions(context);
    const selected = readString(context.selectedValue);
    const current = readString(context.currentValue);
    return options.includes(selected) ? selected : options.includes(current) ? current : firstOption(options);
  }

  function createStrategy(overrides: Partial<WebviewCliModelStrategy>): WebviewCliModelStrategy {
    const strategy: WebviewCliModelStrategy = {
      describeModelOptions() {
        return createDescription({});
      },
      normalizeThinkingValue(value) {
        return normalizeValue(value, extendedOptions, "low");
      },
      getThinkingOptions(context) {
        return context.scope === "generic" ? ["off", ...baseGenericOptions] : [...extendedOptions];
      },
      getDefaultThinkingValue(context) {
        if (context.scope === "generic") {
          return genericDefault(context);
        }
        const selected = readString(context.selectedValue);
        return selected || strategy.normalizeThinkingValue(context.currentValue, "generic") || "medium";
      },
    };
    return Object.assign(strategy, overrides);
  }

  return {
    codex: createStrategy({
      describeModelOptions(context = {}) {
        return createDescription({
          usesConfigDeclaredModels: Boolean(context.configuredDefaultModel),
          supportsManagedModelSelection: true,
          supportsModelSelection: true,
          canOpenModelManagerDialog: true,
          supportsLoopRoleModelSelection: true,
        });
      },
      getThinkingOptions() {
        return [...extendedOptions];
      },
    }),
    claude: createStrategy({
      normalizeThinkingValue(value, scope) {
        return normalizeValue(value, extendedOptions, scope === "generic" ? "low" : "off");
      },
      getThinkingOptions(context) {
        if (context.scope === "generic") {
          return ["off", ...extendedOptions];
        }
        return context.scope === "subtask" ? ["off", ...extendedOptions] : [...extendedOptions];
      },
    }),
    opencode: createStrategy({}),
    grok: createStrategy({
      describeModelOptions() {
        return createDescription({
          usesConfigDeclaredModels: true,
          supportsManagedModelSelection: true,
          supportsModelSelection: true,
          supportsLoopRoleModelSelection: true,
          noConfiguredModelLabelKey: "grokNoConfiguredModel",
        });
      },
      normalizeThinkingValue(value) {
        return normalizeValue(value, extendedOptions, "off");
      },
      getThinkingOptions() {
        return ["off", ...extendedOptions];
      },
    }),
    dsh: createStrategy({
      describeModelOptions() {
        return createDescription({
          usesConfigDeclaredModels: true,
          supportsModelSelection: true,
          supportsLoopRoleModelSelection: true,
          noConfiguredModelLabelKey: "dshNoConfiguredModel",
        });
      },
      normalizeThinkingValue(value, scope) {
        return normalizeValue(value, scope === "subtask" ? nativeOptions : extendedOptions, scope === "subtask" ? "" : "low");
      },
      getThinkingOptions(context) {
        return filterOptions(context.scope === "generic" ? context.advertisedOptions : context.modelOptions, nativeOptions);
      },
      getDefaultThinkingValue(context) {
        return context.scope === "generic" ? genericDefault(context) : optionsDefault(context);
      },
    }),
    "kimi-code": createStrategy({
      describeModelOptions() {
        return createDescription({
          usesConfigDeclaredModels: true,
          supportsManagedModelSelection: true,
          supportsModelSelection: true,
          canOpenModelManagerDialog: true,
          supportsLoopRoleModelSelection: true,
          noConfiguredModelLabelKey: "kimiCodeNoConfiguredModel",
        });
      },
      normalizeThinkingValue(value, scope) {
        return normalizeValue(value, nativeOptions, "", scope === "subtask" ? "" : "max");
      },
      getThinkingOptions(context) {
        if (context.scope === "subtask") {
          return [...nativeOptions];
        }
        const advertised = filterOptions(context.advertisedOptions, nativeOptions);
        if (advertised.length > 0) {
          return advertised;
        }
        return context.scope === "generic" && context.optionsAdvertised ? [] : [...nativeOptions];
      },
      getDefaultThinkingValue(context) {
        return context.scope === "generic" ? genericDefault(context) : optionsDefault(context);
      },
    }),
    zcode: createStrategy({
      describeModelOptions() {
        return createDescription({
          usesConfigDeclaredModels: true,
          supportsModelSelection: true,
          supportsLoopRoleModelSelection: true,
          noConfiguredModelLabelKey: "zcodeNoConfiguredModel",
        });
      },
      getThinkingOptions(context) {
        if (context.scope !== "generic") {
          return [...extendedOptions];
        }
        return Array.isArray(context.advertisedOptions) ? copyOptions(context.advertisedOptions) : ["off", ...extendedOptions];
      },
    }),
    pi: createStrategy({
      describeModelOptions() {
        return createDescription({
          usesConfigDeclaredModels: true,
          supportsModelSelection: true,
          supportsLoopRoleModelSelection: true,
          noConfiguredModelText: "当前 Pi 配置无可用模型",
        });
      },
      normalizeThinkingValue(value, scope) {
        return normalizeValue(value, extendedOptions, scope === "generic" ? "low" : "");
      },
      getThinkingOptions(context) {
        return context.scope === "generic" ? [...extendedOptions] : copyOptions(context.modelOptions);
      },
      getDefaultThinkingValue(context) {
        return context.scope === "generic" ? genericDefault(context) : readString(context.selectedValue);
      },
    }),
  };
}

const WEBVIEW_CLI_MODEL_STRATEGIES = createWebviewCliModelStrategies();

export function getWebviewCliModelStrategy(cli: string): WebviewCliModelStrategy {
  return (WEBVIEW_CLI_MODEL_STRATEGIES as Record<string, WebviewCliModelStrategy>)[cli]
    || WEBVIEW_CLI_MODEL_STRATEGIES.opencode;
}

export function buildWebviewCliModelStrategyRuntimeSource(): string {
  return [
    createWebviewCliModelStrategies.toString(),
    "var WEBVIEW_CLI_MODEL_STRATEGIES = createWebviewCliModelStrategies();",
    getWebviewCliModelStrategy.toString(),
  ].join("\n");
}
