import { readFile } from "node:fs/promises";
import { isGrokTomlTable, parseGrokToml } from "../config/grokToml";
import { resolveGrokConfigPath } from "../shared/userHomePaths";

export type GrokReviewIdentity = Readonly<{
  executable: string;
  providerIdentity: string;
  apiKey: string;
  model: string;
  wireModel: string;
  responseModel: string;
  effort: string;
  mainSessionId: string;
}>;

export async function readGrokReviewProvider(model: string, env: NodeJS.ProcessEnv = process.env, onReadError?: () => void) {
  let text: string;
  try {
    text = await readFile(resolveGrokConfigPath(env), "utf8");
  } catch {
    onReadError?.();
    return undefined;
  }
  try {
    const parsed = parseGrokToml(text);
    if (!parsed.ok || !isGrokTomlTable(parsed.value.model)) return undefined;
    const selected = parsed.value.model[model];
    if (!isGrokTomlTable(selected)) return undefined;
    const { api_backend: backend, model: wireModel } = selected;
    if (backend !== "responses" && backend !== "chat_completions" && backend !== "messages") return undefined;
    if (typeof selected.base_url !== "string" || typeof wireModel !== "string" || !wireModel) return undefined;
    const base = new URL(selected.base_url);
    if (!["http:", "https:"].includes(base.protocol) || base.search || base.hash || base.username || base.password) return undefined;
    const keys = Array.isArray(selected.env_key) ? selected.env_key : [selected.env_key];
    const key = keys.find((name): name is string => typeof name === "string" && !!env[name]?.trim());
    const apiKey = typeof selected.api_key === "string" && selected.api_key.trim() || (key && env[key]) || env.XAI_API_KEY;
    if (!apiKey) return undefined;
    const path = backend === "chat_completions" ? "chat/completions" : backend;
    const url = base.href.replace(/\/+$/u, "") + "/" + path;
    const { api_key: _configuredKey, ...publicSettings } = selected;
    const providerIdentity = JSON.stringify([model, publicSettings]);
    return { backend, wireModel, url, apiKey, providerIdentity } as const;
  } catch {
    return undefined;
  }
}

export type GrokReviewProvider = NonNullable<Awaited<ReturnType<typeof readGrokReviewProvider>>>;
