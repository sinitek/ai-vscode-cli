import type { CliName } from "../../cli/types";
import type { VibeDelegationSelection } from "../../vibeDelegationTypes";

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
        return Array.isArray(context.advertisedOptions)
          ? filterOptions(context.advertisedOptions, nativeOptions) : ["off", ...extendedOptions];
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

export function projectVibeModelSelection(
  cli: CliName,
  models: readonly string[],
  labels: Readonly<Record<string, string>> | undefined,
  selected: string | null,
  configuredDefaultModel?: string | null,
): VibeDelegationSelection {
  const strategy = getWebviewCliModelStrategy(cli).describeModelOptions({ configuredDefaultModel });
  if (!strategy.supportsModelSelection) {
    const fixedModel = configuredDefaultModel || selected || null;
    return {
      options: fixedModel ? [{ value: fixedModel, label: labels?.[fixedModel]?.trim() || fixedModel, enabled: false }] : [],
      selected: fixedModel,
      editable: false,
      defaultValue: fixedModel,
      reason: "模型跟随目标 CLI 的配置。",
    };
  }
  const options = models.filter((value) => value.trim() && value !== "__manage__")
    .map((value) => ({ value, label: labels?.[value]?.trim() || value, enabled: true }));
  const defaultValue = strategy.usesConfigDeclaredModels ? configuredDefaultModel ?? null : "";
  if (!strategy.usesConfigDeclaredModels) options.unshift({ value: "", label: "默认", enabled: true });
  return {
    options,
    selected: options.some((option) => option.value === selected)
      ? selected : strategy.usesConfigDeclaredModels ? options[0]?.value ?? null : "",
    editable: options.length > 0,
    defaultValue,
  };
}

export function getOpenCodeModelOptionLabel(model: { ref?: string; label?: string; modelId?: string } | null): string {
  const ref = typeof model?.ref === "string" ? model.ref.trim() : "";
  const rawLabel = typeof model?.label === "string" ? model.label : "";
  const label = rawLabel.trim();
  const suffix = ref ? " (" + ref + ")" : "";
  const normalizedLabel = label === suffix.trim()
    ? ""
    : suffix && rawLabel.trimEnd().endsWith(suffix)
      ? rawLabel.trimEnd().slice(0, -suffix.length).trim()
      : label;
  if (normalizedLabel && normalizedLabel !== ref) return normalizedLabel;
  const modelId = typeof model?.modelId === "string" ? model.modelId.trim() : "";
  return modelId || ref.slice(ref.lastIndexOf("/") + 1);
}

export function projectVibeOpenCodeModelSelection(
  models: readonly { ref: string; label?: string; modelId?: string }[],
  selected: string | null,
  defaultValue?: string | null,
): VibeDelegationSelection {
  return {
    options: models.map((model) => ({ value: model.ref, label: getOpenCodeModelOptionLabel(model), enabled: true })),
    selected: models.some((model) => model.ref === selected) ? selected : null,
    editable: models.length > 0,
    defaultValue,
  };
}

export function projectVibePiModelSelection(
  models: readonly { value: string; label: string }[],
  selected: string | null,
): VibeDelegationSelection {
  return {
    options: models.map(({ value, label }) => ({ value, label, enabled: true })),
    selected,
    editable: models.length > 0,
  };
}

export function projectVibeThinkingSelection(
  cli: CliName,
  currentValue?: string | null,
  advertisedOptions?: readonly string[] | null,
): VibeDelegationSelection {
  const strategy = getWebviewCliModelStrategy(cli);
  const scope = "generic";
  const awaitingNativeOptions = (cli === "kimi-code" || cli === "zcode" || cli === "pi")
    && !Array.isArray(advertisedOptions);
  const unavailableReason = awaitingNativeOptions ? "思考力度需由匹配的原生会话确认。" : undefined;
  const values = cli === "pi" && advertisedOptions?.length === 0 ? []
    : cli === "opencode"
    ? getWebviewCliModelStrategy("codex").getThinkingOptions({ scope })
    : strategy.getThinkingOptions({ scope, advertisedOptions, optionsAdvertised: Array.isArray(advertisedOptions) });
  const options = values.map((value) => {
    const enabled = !awaitingNativeOptions
      && (cli !== "pi" || advertisedOptions?.includes(value === "ultra" ? "max" : value) === true);
    return { value, label: value, enabled, ...(enabled ? {} : { reason: unavailableReason ?? "当前模型未公布此思考力度。" }) };
  });
  const enabled = options.filter((option) => option.enabled).map(({ value }) => value);
  const current = cli === "codex" || cli === "kimi-code"
    ? strategy.normalizeThinkingValue(currentValue, scope) : currentValue?.trim() ?? "";
  let selected: string | null = null;
  if (enabled.includes(current)) {
    selected = current;
  } else if (cli === "opencode") {
    selected = "medium";
  } else if (cli !== "pi" && enabled.length > 0) {
    selected = strategy.getDefaultThinkingValue({ scope, options: enabled, currentValue: current });
  }
  return {
    options, selected, editable: enabled.length > 0,
    defaultValue: cli === "opencode" ? "medium" : null,
    ...(awaitingNativeOptions ? { status: "unknown" as const, reason: unavailableReason }
      : cli === "kimi-code" || cli === "zcode" || cli === "pi" ? { status: "ready" as const } : {}),
  };
}

export function buildWebviewCliModelStrategyRuntimeSource(): string {
  return [
    createWebviewCliModelStrategies.toString(),
    "var WEBVIEW_CLI_MODEL_STRATEGIES = createWebviewCliModelStrategies();",
    getWebviewCliModelStrategy.toString(),
    projectVibeModelSelection.toString(),
    getOpenCodeModelOptionLabel.toString(),
    projectVibeOpenCodeModelSelection.toString(),
    projectVibePiModelSelection.toString(),
    projectVibeThinkingSelection.toString(),
  ].join("\n");
}
