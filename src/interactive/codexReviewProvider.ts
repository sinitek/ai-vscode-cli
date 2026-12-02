import { parse } from "@iarna/toml";
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";

type Fields = Record<string, unknown>;
export type CodexReviewRpc = "config/read" | "account/read" | "config/value/write" | "getAuthStatus";
const object = (value: unknown): Fields | undefined => value !== null && typeof value === "object" && !Array.isArray(value)
  ? value as Fields : undefined;
const providerOf = (config: Fields | undefined, id: string) => object(object(config?.model_providers)?.[id]);
const fields = new Set(["name", "base_url", "wire_api", "env_key", "requires_openai_auth", "supports_websockets", "supports_standalone_web_search"]);
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : object(value) ? Object.fromEntries(Object.keys(value as Fields).sort().map(key => [key, canonical((value as Fields)[key])])) : value;
const matches = (left: unknown, right: unknown) => JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
const sameSource = (left: unknown, right: unknown) => matches(left, right);

export function codexReviewResponsesUrl(endpoint: unknown): string | undefined {
  if (typeof endpoint !== "string") return undefined;
  try {
    const url = new URL(endpoint);
    if (url.username || url.password || url.search || url.hash || /[\\\s?#]/u.test(endpoint)
      || !(url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname)))) return undefined;
    url.pathname = `${url.pathname.replace(/\/+$/u, "")}/responses`;
    return url.href;
  } catch { return undefined; }
}

export async function resolveCodexReviewProvider(input: {
  providerId: string; configFile: string; cwd: string; env: NodeJS.ProcessEnv; mayFill: boolean; signal: AbortSignal;
  expectedProvider?: Readonly<{ providerDigest: string; apiKey: string }>;
  current: () => boolean; rpc: (method: CodexReviewRpc, params: Fields) => Promise<Fields>;
}) {
  const { providerId, configFile, signal } = input;
  const live = () => !signal.aborted && input.current();
  if (!live() || !/^[\w-]{1,128}$/u.test(providerId) || !isAbsolute(configFile)) return undefined;
  const resolvedConfigFile = await realpath(configFile);
  if (!live()) return undefined;
  const read = () => input.rpc("config/read", { cwd: input.cwd, includeLayers: true });
  let [snapshot, account] = await Promise.all([read(), input.rpc("account/read", { refreshToken: false })]);
  if (!live() || object(account.account)?.type !== "apiKey" || account.requiresOpenaiAuth !== true) return undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const config = object(snapshot.config), provider = providerOf(config, providerId);
    const layers = Array.isArray(snapshot.layers) ? snapshot.layers.map(object) : [];
    const users = layers.filter(layer => object(layer?.name)?.type === "user" && !layer?.disabledReason);
    const layer = users[0], source = object(layer?.name), raw = providerOf(object(layer?.config), providerId);
    const origins = object(snapshot.origins);
    if (config?.model_provider !== providerId || !provider || !raw || !origins || users.length !== 1 || source?.profile
      || source?.file !== resolvedConfigFile || typeof layer?.version !== "string" || !layer.version
      || Object.entries(origins).some(([key, metadata]) => (key === "model_provider" || key === `model_providers.${providerId}`
        || key.startsWith(`model_providers.${providerId}.`)) && !sameSource(object(metadata)?.name, source))
      || typeof raw.base_url !== "string" || raw.base_url !== provider.base_url || raw.requires_openai_auth !== true
      || provider.requires_openai_auth !== true || provider.wire_api !== "responses" || (raw.wire_api ?? "responses") !== "responses"
      || (provider.env_key ?? null) !== (raw.env_key ?? null)
      || Object.keys(raw).some(key => !fields.has(key))
      || Object.entries(provider).some(([key, value]) => !fields.has(key) && value != null)
      || Object.entries(raw).some(([key, value]) => !matches(provider[key], value))) return undefined;
    const responseUrl = codexReviewResponsesUrl(raw.base_url);
    if (!responseUrl || !live() || (await stat(resolvedConfigFile)).size > 2 * 1024 * 1024) return undefined;
    const disk = parse(await readFile(resolvedConfigFile, { encoding: "utf8", signal }));
    const diskProvider = providerOf(disk, providerId);
    if (!live() || disk.model_provider !== providerId || !diskProvider || !matches(diskProvider, raw)) return undefined;
    const envKey = raw.env_key;
    if (envKey !== undefined && (typeof envKey !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(envKey) || !input.env[envKey]?.trim())) return undefined;
    if (raw.wire_api === undefined && (!input.mayFill || attempt !== 0)) return undefined;
    let apiKey: unknown;
    if (typeof envKey === "string") apiKey = input.env[envKey];
    else {
      const auth = await input.rpc("getAuthStatus", { includeToken: true, refreshToken: false });
      if (auth.authMethod !== "apikey" || auth.requiresOpenaiAuth !== true) return undefined;
      apiKey = auth.authToken;
    }
    if (await realpath(configFile) !== resolvedConfigFile || !live() || typeof apiKey !== "string" || !apiKey.trim() || /[\r\n]/u.test(apiKey)) return undefined;
    const providerDigest = createHash("sha256").update(JSON.stringify([providerId, responseUrl, envKey ?? null, "responses"])).digest("hex");
    if (input.expectedProvider && (input.expectedProvider.providerDigest !== providerDigest || input.expectedProvider.apiKey !== apiKey)) return undefined;
    if (raw.wire_api === undefined) {
      const written = await input.rpc("config/value/write", { keyPath: `model_providers.${providerId}.wire_api`, value: "responses",
        mergeStrategy: "upsert", filePath: resolvedConfigFile, expectedVersion: layer.version });
      if (!live() || written.status !== "ok" || written.filePath !== resolvedConfigFile || written.overriddenMetadata) return undefined;
      snapshot = await read();
      continue;
    }
    return { providerId, responseUrl, providerDigest, apiKey };
  }
  return undefined;
}
