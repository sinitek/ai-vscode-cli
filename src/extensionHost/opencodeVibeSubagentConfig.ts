import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { isPlainObject, parseJsonObjectText } from "../shared/jsonObject";
import { applyOpenCodeRuntimeModelOverlay } from "../cli/opencodeconfigmodels";
import { buildDshDelegationMcpServer } from "../interactive/dshDelegationFiles";
import type { CleanupResult } from "../cli/executionCleanup";

export type OpenCodeVibeSubagentConfig = {
  configPath: string;
  envOverrides: Record<string, string>;
  cleanup: () => CleanupResult;
};

export type OpenCodeVibeSubagentConfigResult = {
  ok: boolean;
  config: OpenCodeVibeSubagentConfig | null;
  error: string | null;
};

function referencedProviderEnvironment(provider: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  const inspect = (value: unknown): void => {
    if (typeof value === "string") {
      for (const match of value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/gu)) {
        const name = match[1];
        if (name) names.add(name);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(inspect);
      return;
    }
    if (isPlainObject(value)) Object.values(value).forEach(inspect);
  };
  inspect(provider);
  const declaredEnv = provider.env;
  if (Array.isArray(declaredEnv)) {
    for (const name of declaredEnv) {
      if (typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) names.add(name);
    }
  }
  return names;
}

function retainSelectedProviderModels(
  config: Record<string, unknown>,
  modelRefs: Array<string | null | undefined>,
): Record<string, unknown> | null {
  if (!isPlainObject(config.provider)) return null;
  const selected = new Map<string, Set<string>>();
  for (const modelRef of modelRefs) {
    if (!modelRef) continue;
    const separator = modelRef.indexOf("/");
    if (separator < 1 || separator >= modelRef.length - 1) return null;
    const providerId = modelRef.slice(0, separator);
    const modelId = modelRef.slice(separator + 1);
    const modelNames = selected.get(providerId) ?? new Set<string>();
    modelNames.add(modelId);
    selected.set(providerId, modelNames);
  }

  const providers: Record<string, unknown> = {};
  for (const [providerId, modelNames] of selected) {
    const sourceProvider = config.provider[providerId];
    if (!isPlainObject(sourceProvider) || !isPlainObject(sourceProvider.models)) return null;
    const models: Record<string, unknown> = {};
    for (const modelId of modelNames) {
      const model = sourceProvider.models[modelId];
      if (!isPlainObject(model)) return null;
      models[modelId] = model;
    }
    providers[providerId] = { ...sourceProvider, models };
  }
  return providers;
}

export function createOpenCodeVibeSubagentConfig(input: {
  configContent: string;
  mainModel: string;
  subtaskModel: string | null;
  mainVariant: string | null;
  subtaskVariant: string | null;
  workspaceRoot: string;
  authorizedWorkspaceRoot: string;
  profileEnvOverrides: Record<string, string>;
  tempRoot?: string;
}): OpenCodeVibeSubagentConfigResult {
  const workspaceRoot = path.resolve(input.workspaceRoot);
  const authorizedWorkspaceRoot = path.resolve(input.authorizedWorkspaceRoot);
  if (!path.isAbsolute(input.workspaceRoot)
    || !path.isAbsolute(input.authorizedWorkspaceRoot)
    || workspaceRoot !== authorizedWorkspaceRoot) {
    return { ok: false, config: null, error: "OpenCode delegated workspace does not match its authorization." };
  }
  const service = buildDshDelegationMcpServer(workspaceRoot);

  let sourceConfig: Record<string, unknown>;
  try {
    sourceConfig = parseJsonObjectText(input.configContent, {
      mode: "jsonc",
      rootErrorMessage: "OpenCode config must be a JSON object.",
    });
  } catch (error) {
    return { ok: false, config: null, error: "OpenCode config is invalid: " + (error as Error).message };
  }
  const applied = applyOpenCodeRuntimeModelOverlay(sourceConfig, {
    main: input.mainModel,
    subtask: input.subtaskModel,
    mainVariant: input.mainVariant,
    subtaskVariant: input.subtaskVariant,
  });
  if (!applied.ok || !applied.config) {
    return { ok: false, config: null, error: applied.issues.map((issue) => issue.message).join("\n") };
  }

  const provider = retainSelectedProviderModels(applied.config, [input.mainModel, input.subtaskModel]);
  if (!provider) {
    return { ok: false, config: null, error: "Selected OpenCode provider or model declaration is unavailable." };
  }
  const providerEnvironment = new Set<string>();
  for (const providerConfig of Object.values(provider)) {
    if (isPlainObject(providerConfig)) referencedProviderEnvironment(providerConfig).forEach((name) => providerEnvironment.add(name));
  }
  const profileEnvironment: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.profileEnvOverrides)) {
    if (providerEnvironment.has(name) && typeof value === "string") profileEnvironment[name] = value;
  }

  const root = fs.mkdtempSync(path.join(input.tempRoot ?? os.tmpdir(), "sinitek-opencode-vibe-"));
  try { fs.chmodSync(root, 0o700); } catch { /* Windows permissions follow the platform ACL. */ }
  const createdRoot = fs.lstatSync(root);
  try {
    const home = path.join(root, "home");
    const xdgConfig = path.join(root, "xdg-config");
    const xdgData = path.join(root, "xdg-data");
    const xdgState = path.join(root, "xdg-state");
    const xdgCache = path.join(root, "xdg-cache");
    const temporary = path.join(root, "tmp");
    const configPath = path.join(root, "config.json");
    for (const directory of [home, xdgConfig, xdgData, xdgState, xdgCache, temporary]) {
      fs.mkdirSync(directory, { mode: 0o700 });
    }

    const config = {
      model: input.mainModel,
      ...(input.subtaskModel ? { small_model: input.subtaskModel } : {}),
      provider,
      plugin: [],
      instructions: [],
      mcp: {
          [service.name]: {
          type: "local",
            command: [service.command, ...service.args],
          enabled: true,
        },
      },
    };
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", { encoding: "utf8", flag: "wx", mode: 0o600 });
    const protectedEnvironment = {
      HOME: home,
      USERPROFILE: home,
      APPDATA: xdgConfig,
      LOCALAPPDATA: xdgData,
      XDG_CONFIG_HOME: xdgConfig,
      XDG_DATA_HOME: xdgData,
      XDG_STATE_HOME: xdgState,
      XDG_CACHE_HOME: xdgCache,
      TMPDIR: temporary,
      TMP: temporary,
      TEMP: temporary,
      OPENCODE_CONFIG: configPath,
      OPENCODE_CONFIG_DIR: xdgConfig,
      OPENCODE_CONFIG_CONTENT: "",
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    };
    const envOverrides = { ...profileEnvironment, ...protectedEnvironment };

    return {
      ok: true,
      error: null,
      config: {
        configPath,
        envOverrides,
        cleanup: () => {
          try {
            const current = fs.lstatSync(root);
            if (!current.isDirectory() || current.isSymbolicLink() || current.dev !== createdRoot.dev || current.ino !== createdRoot.ino) {
              return { status: "failed", reason: "vibe-config-root-identity-changed" };
            }
            fs.rmSync(root, { recursive: true });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { status: "failed", reason: "vibe-config-cleanup-failed" };
          }
          return fs.existsSync(root)
            ? { status: "failed", reason: "vibe-config-root-remains" }
            : { status: "confirmed", evidence: "owned-vibe-config-root-absent" };
        },
      },
    };
  } catch (error) {
    try {
      const current = fs.lstatSync(root);
      if (current.isDirectory() && !current.isSymbolicLink()
        && current.dev === createdRoot.dev && current.ino === createdRoot.ino) {
        fs.rmSync(root, { recursive: true });
      }
    } catch {
      // The failed construction returns an error and leaves any unverified path untouched.
    }
    return {
      ok: false,
      config: null,
      error: "Could not create isolated OpenCode configuration: " + (error as Error).message,
    };
  }
}
