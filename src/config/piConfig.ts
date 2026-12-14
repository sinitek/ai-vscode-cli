import { createHash } from "crypto";
import * as os from "os";
import * as path from "path";
import { parsePiNativeDocument, type PiNativeDocument, type PiJsonObject } from "./piNativeDocument";

export { parsePiNativeDocument, type PiNativeDocument, type PiJsonObject } from "./piNativeDocument";

export const PI_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];
export type PiThinkingPreference = PiThinkingLevel | "ultra";

export function isPiThinkingPreference(value: unknown): value is PiThinkingPreference {
  return value === "ultra" || isPiThinkingLevel(value);
}

export function isPiThinkingLevel(value: unknown): value is PiThinkingLevel {
  return typeof value === "string" && PI_THINKING_LEVELS.some((level) => level === value);
}
export const PI_NATIVE_DOCUMENTS = { settings: "settings.json", models: "models.json", mcp: "mcp.json" } as const;

export type PiProfileConfig = {
  schemaVersion: 2;
  agentDir?: string;
  // Kept for existing profiles, whose launch overrides take precedence over native settings.
  model?: string;
  thinking?: PiThinkingLevel;
} & Partial<Record<PiNativeDocument, PiJsonObject>>;

type PiProfileModel = {
  id: string;
  name?: string;
  reasoning?: boolean;
  thinkingLevelMap?: PiJsonObject;
};

function getPiProfileThinkingLevels(model: PiProfileModel): PiThinkingLevel[] {
  if (model.reasoning !== true) return ["off"];
  return PI_THINKING_LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    return mapped !== null && ((level !== "xhigh" && level !== "max") || mapped !== undefined);
  });
}

export function toPiNativeThinkingLevel(level: PiThinkingPreference): PiThinkingLevel;
export function toPiNativeThinkingLevel(level: string): string;
export function toPiNativeThinkingLevel(level: string): string {
  return level === "ultra" ? "max" : level;
}

function getPiProfileModels(profile: PiProfileConfig) {
  const providers = profile.models?.providers as Record<string, PiJsonObject> | undefined;
  return Object.entries(providers ?? {}).flatMap(([provider, value]) =>
    ((value.models ?? []) as PiProfileModel[])
      .map((model) => ({ ...model, provider, value: provider + "/" + model.id })));
}

function getPiProfileDefaultModel(profile: PiProfileConfig, models: ReturnType<typeof getPiProfileModels>) {
  const settings = profile.settings;
  return models.find((model) => model.value === profile.model)
    ?? (profile.model ? models.find((model) => model.id === profile.model) : undefined)
    ?? models.find((model) => model.provider === settings?.defaultProvider && model.id === settings?.defaultModel)
    ?? models[0];
}

export function ensurePiThinkingLevelMaps(models: PiJsonObject): PiJsonObject {
  const addMap = (value: unknown): unknown => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const model = value as PiJsonObject;
    const existing = model.thinkingLevelMap;
    const thinkingLevelMap = existing !== null && typeof existing === "object" && !Array.isArray(existing)
      ? existing as PiJsonObject : {};
    return { ...model, thinkingLevelMap: { ...thinkingLevelMap, xhigh: "xhigh", max: "max" } };
  };
  const providers = models.providers;
  const modelOverrides = models.modelOverrides;
  return {
    ...models,
    ...(providers !== null && typeof providers === "object" && !Array.isArray(providers) ? {
      providers: Object.fromEntries(Object.entries(providers).map(([id, value]) => {
        if (value === null || typeof value !== "object" || Array.isArray(value)) return [id, value];
        const provider = value as PiJsonObject;
        return [id, Array.isArray(provider.models)
          ? { ...provider, models: provider.models.map(addMap) } : provider];
      })),
    } : {}),
    ...(modelOverrides !== null && typeof modelOverrides === "object" && !Array.isArray(modelOverrides) ? {
      modelOverrides: Object.fromEntries(Object.entries(modelOverrides).map(([id, value]) => [id, addMap(value)])),
    } : {}),
  };
}

export function resolvePiProfileOptions(
  profile: PiProfileConfig,
  selection: { model?: string; thinking?: PiThinkingPreference },
  getRememberedThinking?: (model: string) => PiThinkingPreference | undefined,
): { models: Array<{ value: string; provider: string; id: string; label: string }>; currentModel: string | null; thinkingLevels: PiThinkingLevel[]; currentThinking: PiThinkingPreference | string } {
  const models = getPiProfileModels(profile);
  const selected = models.find((model) => model.value === selection.model) ?? getPiProfileDefaultModel(profile, models);
  const settings = profile.settings;
  const thinkingLevels = selected ? getPiProfileThinkingLevels(selected) : [];
  const perModelThinking = selected && (settings?.modelThinkingLevels as PiJsonObject | undefined)?.[selected.value];
  const preferred = selection.thinking ?? (selected && getRememberedThinking?.(selected.value));
  const requestedThinking = preferred && thinkingLevels.includes(toPiNativeThinkingLevel(preferred))
    ? preferred : profile.thinking ?? perModelThinking ?? settings?.defaultThinkingLevel ?? "medium";
  return {
    models: models.map(({ value, provider, id, name }) => ({ value, provider, id, label: name || id })),
    currentModel: selected?.value ?? null,
    thinkingLevels,
    currentThinking: isPiThinkingPreference(requestedThinking) && thinkingLevels.includes(toPiNativeThinkingLevel(requestedThinking))
      ? requestedThinking : thinkingLevels[0] ?? "",
  };
}

export function projectPiLoopModels(profile: PiProfileConfig) {
  const models = getPiProfileModels(profile);
  const thinkingOptionsByModel = Object.fromEntries(models.map((model) => {
    const thinkingLevels = getPiProfileThinkingLevels(model);
    const visible = thinkingLevels.filter((level) => level !== "off" && level !== "minimal");
    return [model.value, thinkingLevels.includes("max") ? [...visible, "ultra"] : visible];
  }));
  return {
    models: models.map(({ value }) => value),
    labels: Object.fromEntries(models.map(({ value, name, id }) => [value, name || id])),
    defaultModel: getPiProfileDefaultModel(profile, models)?.value ?? null,
    thinkingOptionsByModel,
  };
}

export type PiLoopModels = ReturnType<typeof projectPiLoopModels>;

export type ResolvedPiProfile = {
  agentDir: string;
  sessionDir: string;
  globalRulesFingerprint?: string;
  model?: string;
  thinking?: PiThinkingLevel;
};

export type PiPathOptions = {
  homeDir?: string;
  platform?: NodeJS.Platform;
};

export type PiSessionScope = {
  cwd: string;
  workspace?: string;
  profileId?: string | null;
  task?: readonly string[];
  conversationId: string;
  newSessionId?: string;
  mappedSessionPath?: string | null;
};

const CONFIG_KEYS = new Set(["schemaVersion", "agentDir", "model", "thinking", ...Object.keys(PI_NATIVE_DOCUMENTS)]);

export function isPiProfileId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
}

function object(value: unknown, message: string): PiJsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(message);
  return value as PiJsonObject;
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || /[\r\n\0]/.test(value)) throw new Error(`Pi ${field} 必须是单行文本。`);
  return value.trim() || undefined;
}

function pathFor(options: PiPathOptions): typeof path.posix {
  return (options.platform ?? process.platform) === "win32" ? path.win32 : path.posix;
}

function normalizePath(value: string, options: PiPathOptions): string {
  const homeDir = options.homeDir ?? os.homedir();
  const pathApi = /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\") ? path.win32 : pathFor(options);
  const normalized = pathApi === path.win32 ? value.replace(/\//g, "\\") : value.replace(/\\/g, "/");
  if (normalized === "~") return pathApi.normalize(homeDir);
  return pathApi.resolve(homeDir, /^~[\\/]/.test(normalized) ? normalized.slice(2) : normalized);
}

export function resolvePiAgentDirectory(agentDir?: string, options: PiPathOptions = {}): string {
  const directory = normalizePath(agentDir || "~/.pi/agent", options);
  const api = pathFor(options);
  const homePi = api.join(options.homeDir ?? os.homedir(), ".pi");
  const relative = api.relative(homePi, directory);
  const inHomePi = !api.isAbsolute(relative) && relative.split(api.sep)[0] !== "..";
  if (!inHomePi && directory.split(/[\\/]/).some((part) => part.toLowerCase() === ".pi")) {
    throw new Error("Pi Agent 目录必须是用户级目录，请选择工作区 .pi 之外的目录。");
  }
  return directory;
}

export function resolvePiSessionRoot(options: PiPathOptions = {}): string {
  return pathFor(options).join(options.homeDir ?? os.homedir(), ".pi", "session");
}

function identity(values: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 32);
}

export function resolvePiProfileSessionRoot(profileId?: string | null, options: PiPathOptions = {}): string {
  return pathFor(options).join(resolvePiSessionRoot(options), identity([profileId ?? null]));
}

export function resolvePiSessionBinding(scope: PiSessionScope, options: PiPathOptions = {}): {
  sessionDir: string; sessionPath: string | null;
} {
  const pathApi = pathFor(options);
  const normalized = (value: string) => {
    const resolved = pathApi.resolve(value);
    return pathApi === path.win32 ? resolved.toLowerCase() : resolved;
  };
  const base = pathApi.join(resolvePiProfileSessionRoot(scope.profileId, options), identity([
    scope.workspace === undefined ? null : normalized(scope.workspace),
    // Loop+ execution directories can be recreated on resume. The workspace and
    // persisted task/attempt IDs identify those runs independently of that path.
    scope.task ? null : normalized(scope.cwd),
  ]));
  const mapped = scope.mappedSessionPath;
  const segments = mapped && pathApi.isAbsolute(mapped)
    ? pathApi.relative(base, mapped).split(pathApi.sep)
    : [];
  const ownPartition = identity(scope.task ? ["task", ...scope.task] : ["chat", scope.conversationId]);
  const hasMappedPartition = segments.length === 2 && /^[a-f0-9]{32}$/.test(segments[0])
    && pathApi.extname(segments[1]) === ".jsonl";
  const resume = hasMappedPartition && segments[0] === ownPartition;
  const sessionDir = pathApi.join(base, resume ? segments[0] : ownPartition);
  return { sessionDir, sessionPath: resume && mapped ? pathApi.normalize(mapped) : null };
}

export function parsePiConfigContent(content: string): PiProfileConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    throw new Error("Pi 档案必须是有效的 JSON。");
  }
  const parsed = object(raw, "Pi 档案必须是 JSON 对象。");
  if (parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2) throw new Error("Pi 档案版本无效。");
  if (Object.keys(parsed).some((key) => !CONFIG_KEYS.has(key) && !(parsed.schemaVersion === 1 && key === "sessionDir"))) {
    throw new Error("Pi 档案包含不支持的字段。");
  }
  const agentDir = optionalText(parsed.agentDir, "agentDir");
  const model = optionalText(parsed.model, "model");
  const thinking = optionalText(parsed.thinking, "thinking");
  if (thinking && !isPiThinkingLevel(thinking)) {
    throw new Error("Pi 思考档位无效。");
  }
  const profile: PiProfileConfig = { schemaVersion: 2 };
  if (agentDir) profile.agentDir = agentDir;
  if (model) profile.model = model;
  if (thinking) profile.thinking = thinking as PiThinkingLevel;
  for (const key of Object.keys(PI_NATIVE_DOCUMENTS) as PiNativeDocument[]) {
    if (parsed[key] !== undefined) profile[key] = parsePiNativeDocument(key, JSON.stringify(parsed[key]));
  }
  return profile;
}

export function serializePiConfigContent(config: PiProfileConfig): string {
  return JSON.stringify(parsePiConfigContent(JSON.stringify(config)), null, 2);
}

export function resolvePiProfileConfig(content: string, options: PiPathOptions = {}): ResolvedPiProfile {
  const parsed = parsePiConfigContent(content);
  return {
    agentDir: resolvePiAgentDirectory(parsed.agentDir, options),
    sessionDir: resolvePiSessionRoot(options),
    ...(parsed.model ? { model: parsed.model } : {}),
    ...(parsed.thinking ? { thinking: parsed.thinking } : {}),
  };
}

export function buildPiRunArgs(profile: ResolvedPiProfile): string[] {
  const args = ["--session-dir", profile.sessionDir];
  if (profile.model) args.push("--model", profile.model);
  if (profile.thinking) args.push("--thinking", profile.thinking);
  return args;
}

export function buildPiRunEnvOverrides(profile: ResolvedPiProfile): Record<string, string> {
  return { PI_CODING_AGENT_DIR: profile.agentDir };
}
