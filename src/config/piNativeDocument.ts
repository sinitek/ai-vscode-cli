export type PiNativeDocument = "settings" | "models" | "mcp";
export type PiJsonObject = Record<string, unknown>;

export function validatePiNativeDocument(key: PiNativeDocument, value: unknown): PiJsonObject {
  function object(value: unknown, message: string): PiJsonObject {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(message);
    return value as PiJsonObject;
  }

  function optionalText(value: unknown, field: string): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || /[\r\n\0]/.test(value)) throw new Error(`Pi ${field} 必须是单行文本。`);
    return value.trim() || undefined;
  }

  function validateModels(models: PiJsonObject): void {
    if (models.providers === undefined) return;
    const providers = object(models.providers, "Pi models.providers 必须是对象。");
    for (const [providerId, value] of Object.entries(providers)) {
      if (!providerId.trim() || providerId.includes("/") || /[\r\n\0]/.test(providerId)) {
        throw new Error("Pi 供应商 ID 不能为空或包含斜杠。");
      }
      const provider = object(value, "Pi 供应商配置必须是对象。");
      for (const key of ["name", "baseUrl", "api"]) optionalText(provider[key], key);
      if (provider.models === undefined) continue;
      if (!Array.isArray(provider.models)) throw new Error("Pi 供应商的 models 必须是数组。");
      const ids = new Set<string>();
      for (const entry of provider.models) {
        const model = object(entry, "Pi 模型配置必须是对象。");
        const id = optionalText(model.id, "id");
        if (!id || id !== model.id || ids.has(id)) throw new Error("Pi 模型 ID 必须非空且在同一供应商内唯一。");
        ids.add(id);
        for (const key of ["name", "api", "baseUrl"]) optionalText(model[key], key);
        for (const key of ["contextWindow", "maxTokens"]) {
          const number = model[key];
          if (number !== undefined && (!Number.isSafeInteger(number) || (number as number) <= 0)) {
            throw new Error("Pi 模型的上下文窗口和输出上限必须是正整数。");
          }
        }
      }
    }
  }

  function validateMcp(mcp: PiJsonObject): void {
    if (mcp.mcpServers === undefined) return;
    const servers = object(mcp.mcpServers, "Pi mcpServers 必须是对象。");
    const names = new Set<string>();
    for (const [name, value] of Object.entries(servers)) {
      const normalizedName = name.replace(/-/g, "_");
      if (!/^[a-zA-Z0-9_-]+$/.test(name) || names.has(normalizedName)) {
        throw new Error("Pi MCP 服务名称必须唯一且只包含字母、数字、下划线或连字符。");
      }
      names.add(normalizedName);
      const server = object(value, "Pi MCP 服务必须是对象。");
      const command = optionalText(server.command, "command");
      const url = optionalText(server.url, "url");
      if (Boolean(command) === Boolean(url) || (server.type !== undefined
        && !(command ? server.type === "stdio" : server.type === "http" || server.type === "streamable-http"))) {
        throw new Error("Pi MCP 服务必须指定一种受支持的传输方式。");
      }
      if (url) {
        try {
          const parsed = new URL(url);
          if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error();
        } catch {
          throw new Error("Pi MCP 服务地址必须为 HTTP 或 HTTPS，且不能包含用户名或密码。");
        }
      }
      if (server.args !== undefined && (!Array.isArray(server.args) || !server.args.every((arg) => typeof arg === "string"))) {
        throw new Error("Pi MCP 服务的 args 必须是字符串数组。");
      }
      if (server.enabled !== undefined && typeof server.enabled !== "boolean") throw new Error("Pi MCP enabled 必须是布尔值。");
    }
  }

  const document = object(value, "Pi 原生配置文件必须是 JSON 对象。");
  if (key === "models") validateModels(document);
  if (key === "mcp") validateMcp(document);
  if (key === "settings") {
    for (const field of ["defaultProvider", "defaultModel", "defaultThinkingLevel"]) optionalText(document[field], field);
    if (document.defaultThinkingLevel !== undefined
      && !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(document.defaultThinkingLevel as string)) {
      throw new Error("Pi defaultThinkingLevel 必须是 off、minimal、low、medium、high、xhigh 或 max。");
    }
    const { sessionDir, ...settings } = document;
    return settings;
  }
  return document;
}

export function parsePiNativeDocument(key: PiNativeDocument, source: string): PiJsonObject {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error("Pi 原生配置文件必须是有效的 JSON。");
  }
  return validatePiNativeDocument(key, parsed);
}
