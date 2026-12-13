import type {
  ConfigCloseMessage,
  ConfigOpenExternalMessage,
  ConfigOpenPathMessage,
  ConfigReadyMessage,
  ConfigRequestMessage,
  ConfigRequestPayload,
  ConfigResponseMessage,
} from "./configProtocol";

type Request<Action extends ConfigRequestPayload["action"]> = Extract<ConfigRequestPayload, { action: Action }>;
type Platform = Request<"getList">["platform"];
type LegacyConfig = Request<"save">["config"] & { geminiSkills?: Request<"save">["config"]["openCodeSkills"] };
type LegacyApplyPayload = Request<"apply">["payload"] & { geminiSkills?: Request<"apply">["payload"]["openCodeSkills"] };
type BridgeApi = {
  [Action in ConfigRequestPayload["action"] as Action extends "pickAndInstallLocalSkillZip"
    ? "installLocalSkillZip" : Action]: (...args: never[]) => Promise<unknown>;
};

export type ConfigWebviewBridgePorts = {
  postMessage: (message: ConfigRequestMessage | ConfigReadyMessage | ConfigOpenPathMessage
    | ConfigOpenExternalMessage | ConfigCloseMessage) => unknown;
  createRequestId: () => string;
  downloadsDir: string;
  requestFailedMessage: string;
};

/** Self-contained: the compiled function also runs inside the generated Webview script. */
export function createConfigWebviewBridge(ports: ConfigWebviewBridgePorts) {
  const pendingRequests = new Map<string, {
    resolve: (data: unknown) => void;
    reject: (error: Error) => void;
  }>();

  function requestConfig(payload: ConfigRequestPayload): Promise<unknown> {
    const requestId = ports.createRequestId();
    return new Promise((resolve, reject) => {
      pendingRequests.set(requestId, { resolve, reject });
      ports.postMessage({ type: "config:request", requestId, ...payload });
    });
  }

  function mapConfigFromHost(config: unknown, requestedPlatform?: Platform): unknown {
    if (!config || requestedPlatform !== "opencode") {
      return config;
    }
    const item = config as LegacyConfig;
    return { ...item, platform: "opencode", openCodeSkills: item.openCodeSkills ?? item.geminiSkills ?? [] };
  }

  function mapConfigListFromHost(configs: unknown, requestedPlatform: Platform): unknown[] {
    if (!Array.isArray(configs)) {
      return [];
    }
    return configs.map((config) => mapConfigFromHost(config, requestedPlatform));
  }

  function mapConfigForHost(config: LegacyConfig): Request<"save">["config"] {
    if (!config || config.platform !== "opencode") {
      return config;
    }
    const { geminiSkills, ...rest } = config;
    return { ...rest, openCodeSkills: geminiSkills ?? config.openCodeSkills ?? [] };
  }

  function mapApplyPayloadForHost(payload: LegacyApplyPayload): Request<"apply">["payload"] {
    if (!payload || !Object.prototype.hasOwnProperty.call(payload, "geminiSkills")) {
      return payload;
    }
    const { geminiSkills, ...rest } = payload;
    return { ...rest, openCodeSkills: geminiSkills ?? [] };
  }

  const config = {
    getList: (platform: Platform) => requestConfig({ action: "getList", platform })
      .then((configs) => mapConfigListFromHost(configs, platform)),
    getOrder: (platform: Platform) => requestConfig({ action: "getOrder", platform }),
    setOrder: (platform: Platform, order: Request<"setOrder">["order"]) => requestConfig({ action: "setOrder", platform, order }),
    getById: (platform: Platform, id: string) => requestConfig({ action: "getById", platform, id })
      .then((item) => mapConfigFromHost(item, platform)),
    save: (item: LegacyConfig) => requestConfig({ action: "save", config: mapConfigForHost(item) }),
    copy: (payload: Request<"copy">["payload"]) => requestConfig({ action: "copy", payload })
      .then((item) => mapConfigFromHost(item, payload && payload.targetPlatform)),
    delete: (platform: Platform, id: string) => requestConfig({ action: "delete", platform, id }),
    readPiAgentConfig: (agentDir?: string) => requestConfig({ action: "readPiAgentConfig", agentDir }),
    getCurrent: (platform: Platform) => requestConfig({ action: "getCurrent", platform }),
    apply: (platform: Platform, payload: LegacyApplyPayload) => requestConfig({ action: "apply", platform, payload: mapApplyPayloadForHost(payload) }),
    backup: (platform: Platform) => requestConfig({ action: "backup", platform }),
    getBackups: (platform: Platform) => requestConfig({ action: "getBackups", platform }),
    initDefault: (platform: Platform) => requestConfig({ action: "initDefault", platform })
      .then((item) => mapConfigFromHost(item, platform)),
    getCliSkillsList: (platform: string, profileId?: string) => requestConfig({ action: "getCliSkillsList", platform, ...(profileId ? { profileId } : {}) }),
    openCliSkillsDirectory: (platform: string, profileId?: string) => requestConfig({ action: "openCliSkillsDirectory", platform, ...(profileId ? { profileId } : {}) }),
    deleteCliSkill: (platform: string, name: string, profileId?: string) => requestConfig({ action: "deleteCliSkill", platform, name, ...(profileId ? { profileId } : {}) }),
    copyCliSkill: (platform: string, name: string, targetPlatform: string, profileId?: string) => requestConfig({ action: "copyCliSkill", platform, name, targetPlatform, ...(profileId ? { profileId } : {}) }),
    searchLobehubSkills: (payload?: Request<"searchLobehubSkills">["payload"]) => requestConfig({ action: "searchLobehubSkills", payload }),
    installLobehubSkill: (payload?: Request<"installLobehubSkill">["payload"]) => requestConfig({ action: "installLobehubSkill", payload }),
    installLocalSkillZip: () => requestConfig({ action: "pickAndInstallLocalSkillZip" }),
    exportConfigs: (payload: Request<"exportConfigs">["payload"]) => requestConfig({ action: "exportConfigs", payload }),
    getCliEnabled: () => requestConfig({ action: "getCliEnabled" }),
    getModelImportProviders: (payload: Request<"getModelImportProviders">["payload"]) => requestConfig({ action: "getModelImportProviders", payload }),
    discoverImportModels: (payload: Request<"discoverImportModels">["payload"]) => requestConfig({ action: "discoverImportModels", payload }),
    applyModelImport: (payload: Request<"applyModelImport">["payload"]) => requestConfig({ action: "applyModelImport", payload }),
  } satisfies BridgeApi;

  function handleResponse(message: unknown): void {
    if (!message || typeof message !== "object") {
      return;
    }
    const data = message as Partial<ConfigResponseMessage>;
    if (data.type !== "config:response" || typeof data.requestId !== "string") {
      return;
    }
    const pending = pendingRequests.get(data.requestId);
    if (!pending) {
      return;
    }
    pendingRequests.delete(data.requestId);
    if (data.success) {
      pending.resolve(data.data);
    } else {
      pending.reject(new Error(data.error || ports.requestFailedMessage));
    }
  }

  const bridge = {
    downloadsDir: ports.downloadsDir,
    ready: () => ports.postMessage({ type: "config:ready" }),
    openPath: (path: string) => {
      try { ports.postMessage({ type: "config:openPath", path }); } catch { /* best effort */ }
    },
    openExternal: (url: string) => {
      try { ports.postMessage({ type: "config:openExternal", url }); } catch { /* best effort */ }
    },
    close: () => {
      try { ports.postMessage({ type: "config:close" }); } catch { /* best effort */ }
    },
  };
  return { config, bridge, requestConfig, handleResponse };
}
