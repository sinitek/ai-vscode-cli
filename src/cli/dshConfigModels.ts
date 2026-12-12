/**
 * DSH model view and runtime adapter facade.
 *
 * Profile JSON decoding and normalization live in dshProfileDocument.ts.
 * This module keeps the existing model-selection and patch serialization exports.
 */

import {
  DSH_PROVIDER_ROUTE,
  DSH_API_KEY_ENV,
  DSH_REASONING_OPTIONS,
  commitDshDocument,
  toDshModelWireValue,
  type DshConfiguredModel,
  type DshProfileDocument,
  type DshReasoningOption,
} from "./dshProfileDocument";

export {
  DSH_API,
  DSH_PROVIDER_ROUTE,
  DSH_API_KEY_ENV,
  DSH_DISPLAY_NAME,
  DSH_EXAMPLE_BASE_URL,
  DSH_REASONING_EFFORTS,
  DSH_REASONING_OPTIONS,
  DSH_SCHEMA_VERSION,
  DSH_SUPPORTED_APIS,
  DSH_SUPPORTS_CONFIGURED_MODEL_LIST,
  DSH_UNVERIFIED_FIELDS,
  DSH_VERIFIED_MODEL_ID,
  commitDshDocument,
  containsDshSecret,
  createDshExampleDocument,
  createDshExampleProfileText,
  serializeDshProfile,
  toDshModelWireValue,
} from "./dshProfileDocument";
export type { DshApi, DshConfiguredModel, DshDocumentCommit, DshModelCompat, DshProfileDocument, DshReasoningEfforts, DshReasoningOption } from "./dshProfileDocument";

export type DshConfigModels = {
  models: string[];
  labels: Record<string, string>;
  defaultModel: string | null;
  wireByModelId: Record<string, string>;
  reasoningOptionsByModelId: Record<string, DshReasoningOption[]>;
  error: string | null;
};

export function parseDshConfigModels(content: string): DshConfigModels {
  const committed = commitDshDocument(content);
  if (!committed.ok) {
    return emptyModels(committed.error);
  }
  const modelIds = committed.document.models.map((model) => model.id);
  const labels: Record<string, string> = {};
  const wireByModelId: Record<string, string> = {};
  const reasoningOptionsByModelId: Record<string, DshReasoningOption[]> = {};
  for (const modelId of modelIds) {
    labels[modelId] = committed.document.models.find((model) => model.id === modelId)?.name || modelId;
    wireByModelId[modelId] = toDshModelWireValue(modelId);
  }
  for (const model of committed.document.models) {
    reasoningOptionsByModelId[model.id] = reasoningOptionsForModel(model);
  }
  return {
    models: modelIds,
    labels,
    defaultModel: committed.document.acpModel,
    wireByModelId,
    reasoningOptionsByModelId,
    error: null,
  };
}

export function readDshModelWireForRun(
  config: DshConfigModels | undefined,
  selectedModel: string | null | undefined,
): string {
  if (!config || config.error) {
    throw new Error(config?.error || "DSH profile is not configured.");
  }
  const selected = typeof selectedModel === "string" ? selectedModel.trim() : "";
  const modelId = selected
    ? interpretExplicitDshRunModel(selected, config)
    : (config.defaultModel && config.models.includes(config.defaultModel) ? config.defaultModel : null);
  if (!modelId) {
    throw new Error(selected
      ? "DSH model selection is not the configured wire value."
      : "DSH has no configured executable model.");
  }
  const wire = config.wireByModelId[modelId];
  const expected = toDshModelWireValue(modelId);
  if (wire !== expected) {
    throw new Error("DSH model wire value is not the configured provider tuple.");
  }
  return wire;
}

function interpretExplicitDshRunModel(selected: string, config: DshConfigModels): string | null {
  const modelId = interpretDshSelection(selected, config.models);
  if (!modelId) {
    return null;
  }
  if (config.models.includes(selected)) {
    return modelId;
  }
  return config.wireByModelId[modelId] === selected ? modelId : null;
}

export function resolveDshConfigModel(
  config: DshConfigModels | undefined,
  selectedModel: string | null | undefined,
): string | null {
  if (!config || config.error || config.models.length === 0) {
    return null;
  }
  const raw = typeof selectedModel === "string" ? selectedModel.trim() : "";
  if (!raw) {
    return fallbackDshModel(config);
  }
  const selected = interpretDshSelection(raw, config.models);
  return selected && config.models.includes(selected) ? selected : null;
}

export function isDshExecutableModel(
  value: string | null | undefined,
  configured: readonly string[],
): boolean {
  const selected = interpretDshSelection(value, configured);
  return Boolean(selected && configured.includes(selected));
}

export function serializeDshPatchYaml(document: DshProfileDocument): string {
  const modelLines = document.models.flatMap((model) => {
    const lines = [
      `          - id: ${quoteYaml(model.id)}`,
      `            name: ${quoteYaml(model.name)}`,
      "            input:",
      "              - text",
    ];
    if (model.maxTokens !== undefined) {
      lines.push(`            maxTokens: ${model.maxTokens}`);
    }
    if (model.contextWindow !== undefined) {
      lines.push(`            contextWindow: ${model.contextWindow}`);
    }
    if (model.reasoningEfforts === false) {
      lines.push("            reasoningEfforts: false");
    } else if (model.reasoningEfforts) {
      lines.push("            reasoningEfforts:");
      for (const [effort, mappedEffort] of Object.entries(model.reasoningEfforts)) {
        lines.push(`              ${effort}: ${mappedEffort}`);
      }
    }
    if (model.compat) {
      lines.push(
        "            compat:",
        "              thinkingFormat: deepseek",
        "              supportsReasoningEffort: true",
      );
    }
    return lines;
  });
  const providerLines = [
    "- id: llm-pi-ai",
    "  config:",
    "    providers:",
    `      ${DSH_PROVIDER_ROUTE}:`,
  ];
  if (document.displayName !== undefined) {
    providerLines.push(`        displayName: ${quoteYaml(document.displayName)}`);
  }
  providerLines.push(
    `        apiKeyEnv: ${DSH_API_KEY_ENV}`,
    `        api: ${document.api}`,
    `        baseURL: ${quoteYaml(document.baseURL)}`,
  );
  if (document.timeoutMs !== undefined) {
    providerLines.push(`        timeoutMs: ${document.timeoutMs}`);
  }
  if (document.streamIdleTimeoutMs !== undefined) {
    providerLines.push(`        streamIdleTimeoutMs: ${document.streamIdleTimeoutMs}`);
  }
  if (document.retryPolicy !== undefined) {
    providerLines.push(
      "        retryPolicy:",
      "          mode: normal",
      "          maxRetries: 1",
      "          backoff:",
      "            initialDelayMs: 200",
      "            maxDelayMs: 1000",
    );
  }
  providerLines.push(
    "        models:",
    ...modelLines,
    "- id: acp",
    "  config:",
    `    provider: ${DSH_PROVIDER_ROUTE}`,
    `    model: ${quoteYaml(document.acpModel)}`,
    "",
  );
  return providerLines.join("\n");
}

function reasoningOptionsForModel(model: DshConfiguredModel): DshReasoningOption[] {
  if (model.reasoningEfforts === false) {
    return [];
  }
  if (!model.reasoningEfforts) {
    return [];
  }
  return DSH_REASONING_OPTIONS.filter((option) => Object.prototype.hasOwnProperty.call(model.reasoningEfforts, option));
}

function emptyModels(error: string): DshConfigModels {
  return {
    models: [],
    labels: {},
    defaultModel: null,
    wireByModelId: {},
    reasoningOptionsByModelId: {},
    error,
  };
}

function fallbackDshModel(config: DshConfigModels): string | null {
  return config.defaultModel && config.models.includes(config.defaultModel)
    ? config.defaultModel
    : null;
}


function interpretDshSelection(
  value: string | null | undefined,
  configured: readonly string[],
): string | null {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    return null;
  }
  if (configured.includes(raw)) {
    return raw;
  }
  if (!raw.startsWith("[")) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length !== 2) {
    return null;
  }
  const [provider, model] = parsed;
  if (provider !== DSH_PROVIDER_ROUTE || typeof model !== "string") {
    return null;
  }
  return configured.includes(model) ? model : null;
}

function quoteYaml(value: string): string {
  return JSON.stringify(value);
}
