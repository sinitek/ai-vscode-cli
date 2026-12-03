import {
  type OpenCodeConfigModelIssueCode,
  type OpenCodeModelRole,
  parseOpenCodeConfigModels,
  parseOpenCodeModelReference,
} from "../cli/opencodeconfigmodels";
import { isPlainObject } from "../shared/jsonObject";

const OPENCODE_PLACEHOLDER_PROVIDER_IDS = new Set(["myprovider"]);
const OPENCODE_PLACEHOLDER_MODEL_IDS = new Set([
  "my-model-name",
  "my-small-model-name",
  "gateway-chat-model",
  "gateway-small-model",
]);
const OPENCODE_PLACEHOLDER_BASE_URLS = new Set([
  "https://api.example.com",
  "https://api.example.com/v1",
  "https://api.myapi.example/v1",
  "https://www.packyapi.com",
]);
export const OPENCODE_PROVIDER_ADAPTER_NPM_BY_PROTOCOL = Object.freeze({
  anthropic: "@ai-sdk/anthropic",
  google: "@ai-sdk/google",
  openai: "@ai-sdk/openai",
  openaiCompatible: "@ai-sdk/openai-compatible",
});

export function parseOpenCodeModelVariants(
  content: string | undefined,
  providerId: string,
  modelId: string
): string[] {
  if (!providerId || !modelId) {
    return [];
  }

  const parsedModels = parseOpenCodeConfigModels(content);
  const target = parseOpenCodeModelReference(`${providerId}/${modelId}`);
  if (!target || !parsedModels.candidates.some((candidate) => candidate.ref === target.ref)) {
    return [];
  }
  const parsed = parsedModels.config;
  if (!parsed || !isPlainObject(parsed.provider)) {
    return [];
  }
  const providerConfig = parsed.provider[providerId];
  if (!isPlainObject(providerConfig) || !isPlainObject(providerConfig.models)) {
    return [];
  }

  const modelConfig = providerConfig.models[modelId];
  if (!isPlainObject(modelConfig) || !isPlainObject(modelConfig.variants)) {
    return [];
  }

  return Object.entries(modelConfig.variants)
    .filter(([variantName, variantConfig]) => (
      variantName.length > 0
      && !(isPlainObject(variantConfig) && variantConfig.disabled === true)
    ))
    .map(([variantName]) => variantName);
}

export function parseEnvText(content: string | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of (content ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) {
      continue;
    }
    let value = match[2].trim();
    if (
      (value.startsWith("\"") && value.endsWith("\""))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    env[match[1]] = value;
  }
  return env;
}

export type OpenCodeConfigValidationIssueCode =
  | OpenCodeConfigModelIssueCode
  | "placeholder-provider"
  | "placeholder-model"
  | "placeholder-base-url"
  | "missing-env"
  | "openai-compatible-base-url-missing"
  | "openai-compatible-base-url-missing-v1";

export type OpenCodeConfigValidationIssue = {
  code: OpenCodeConfigValidationIssueCode;
  message: string;
  role?: OpenCodeModelRole;
  ref?: string;
};

export type OpenCodeConfigValidationResult = {
  ok: boolean;
  issues: OpenCodeConfigValidationIssue[];
};

function collectEnvRefs(value: unknown, refs: Set<string>): void {
  if (typeof value === "string") {
    const envPattern = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;
    let match: RegExpExecArray | null;
    while ((match = envPattern.exec(value)) !== null) {
      refs.add(match[1]);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectEnvRefs(item, refs));
    return;
  }
  if (isPlainObject(value)) {
    Object.values(value).forEach((item) => collectEnvRefs(item, refs));
  }
}

function addOpenCodeValidationIssue(
  issues: OpenCodeConfigValidationIssue[],
  code: OpenCodeConfigValidationIssueCode,
  message: string
): void {
  if (!issues.some((issue) => issue.code === code && issue.message === message)) {
    issues.push({ code, message });
  }
}

export function validateOpenCodeConfigForRun(
  content: string | undefined,
  envContent: string | undefined,
  processEnv: NodeJS.ProcessEnv = process.env
): OpenCodeConfigValidationResult {
  const parsedModels = parseOpenCodeConfigModels(content);
  const issues: OpenCodeConfigValidationIssue[] = parsedModels.issues
    .filter((issue) => issue.severity === "error")
    .map((issue) => ({
      code: issue.code,
      message: issue.message,
      ...(issue.role ? { role: issue.role } : {}),
      ...(issue.ref ? { ref: issue.ref } : {}),
    }));
  if (!parsedModels.config) {
    return {
      ok: false,
      issues,
    };
  }

  const config = parsedModels.config;
  const provider = isPlainObject(config.provider) ? config.provider : {};
  const modelRefs = [config.model, config.small_model]
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter(Boolean);

  for (const providerId of Object.keys(provider)) {
    if (OPENCODE_PLACEHOLDER_PROVIDER_IDS.has(providerId.toLowerCase())) {
      addOpenCodeValidationIssue(
        issues,
        "placeholder-provider",
        `OpenCode config still uses placeholder provider "${providerId}". Replace it with a real provider id.`
      );
    }
  }

  for (const modelRef of modelRefs) {
    const [providerId, modelId] = modelRef.split("/", 2);
    if (OPENCODE_PLACEHOLDER_PROVIDER_IDS.has((providerId ?? "").toLowerCase())) {
      addOpenCodeValidationIssue(
        issues,
        "placeholder-provider",
        `OpenCode model "${modelRef}" still uses placeholder provider "${providerId}".`
      );
    }
    if (OPENCODE_PLACEHOLDER_MODEL_IDS.has((modelId ?? "").toLowerCase())) {
      addOpenCodeValidationIssue(
        issues,
        "placeholder-model",
        `OpenCode model "${modelRef}" still uses placeholder model id "${modelId}".`
      );
    }
  }

  for (const [providerId, rawProviderConfig] of Object.entries(provider)) {
    if (!isPlainObject(rawProviderConfig)) {
      continue;
    }
    const providerConfig = rawProviderConfig as Record<string, unknown>;
    const npmPackage = typeof providerConfig.npm === "string" ? providerConfig.npm.trim() : "";
    const options = isPlainObject(providerConfig.options) ? providerConfig.options : {};
    const baseURL = typeof options.baseURL === "string" ? options.baseURL.trim().replace(/\/+$/, "") : "";
    if (baseURL && OPENCODE_PLACEHOLDER_BASE_URLS.has(baseURL)) {
      addOpenCodeValidationIssue(
        issues,
        "placeholder-base-url",
        `OpenCode provider "${providerId}" still uses example baseURL "${baseURL}".`
      );
    }
    if (npmPackage === OPENCODE_PROVIDER_ADAPTER_NPM_BY_PROTOCOL.openaiCompatible) {
      if (!baseURL) {
        addOpenCodeValidationIssue(
          issues,
          "openai-compatible-base-url-missing",
          `OpenCode provider "${providerId}" uses @ai-sdk/openai-compatible and must configure options.baseURL for the compatible API endpoint.`
        );
      } else if (!/\/v1$/u.test(baseURL)) {
        addOpenCodeValidationIssue(
          issues,
          "openai-compatible-base-url-missing-v1",
          `OpenCode provider "${providerId}" uses @ai-sdk/openai-compatible; baseURL should usually include the OpenAI-compatible /v1 endpoint.`
        );
      }
    }
  }

  const envRefs = new Set<string>();
  collectEnvRefs(config, envRefs);
  const parsedEnv = parseEnvText(envContent);
  for (const envName of envRefs) {
    const value = parsedEnv[envName] ?? processEnv[envName];
    if (typeof value !== "string" || value.trim().length === 0) {
      addOpenCodeValidationIssue(
        issues,
        "missing-env",
        `OpenCode config references {env:${envName}}, but that variable is not set in the process environment.`
      );
    }
  }

  return {
    ok: issues.length === 0,
    issues,
  };
}
