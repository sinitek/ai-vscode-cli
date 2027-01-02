import { mergeClaudeSkillsConfig } from "./claudeSkills";
import { mergeCodexSkillsConfig } from "./codexSkills";
import { mergeOpenCodeSkillsConfig } from "./geminiSkills";
import { commitDshDocument, createDshExampleProfileText } from "../cli/dshConfigModels";
import { commitGrokText, validateGrokDocument } from "./grokConfig";
import { commitKimiCodeText } from "./kimiCodeConfig";
import { serializePiConfigContent } from "./piConfig";
import { mergeZcodeProviderConfigText } from "./zcodeConfig";
import { mergeGrokSkillsConfig } from "./grokSkills";
import { applyRuntimeConfigIfNeeded, assertRuntimeConfigApplied, runtimeConfigMatches } from "./runtimeConfigVerification";
import { t } from "../i18n";
import type {
  ApplyPayload,
  ConfigItem,
  CurrentConfig,
  CurrentConfigPlatform,
} from "./types";

export type CliRuntimeInitialFields = {
  content?: string;
  mcpContent?: string;
  configContent?: string;
  authContent?: string;
  claudeSkills?: ConfigItem["claudeSkills"];
  codexSkills?: ConfigItem["codexSkills"];
  openCodeSkills?: ConfigItem["openCodeSkills"];
  grokSkills?: ConfigItem["grokSkills"];
};

export type CliRuntimeConfigFeature =
  | "profile-selection"
  | "external-config-read"
  | "external-config-write"
  | "external-config-backup"
  | "separate-mcp-settings"
  | "profile-skills";

export type CliRuntimeConfigCapability =
  | { readonly supported: true }
  | { readonly supported: false; readonly reason: string };

export type CliRuntimeConfigStrategy = {
  getCapability: (feature: CliRuntimeConfigFeature) => CliRuntimeConfigCapability;
  readCurrent: () => Promise<CurrentConfig>;
  apply: (payload: ApplyPayload, readCodexReadback?: ReadCodexReadback) => Promise<void>;
  backup: () => Promise<string[]>;
  readInitialFields: () => Promise<CliRuntimeInitialFields>;
  fallbackInitialFields: () => CliRuntimeInitialFields;
};

export type ReadCodexReadback = () => Promise<{ config: string; auth: string }>;

export type ClaudeRuntimeConfigIo = {
  readClaudeConfig: () => Promise<string>;
  readClaudeMcpConfig: () => Promise<string>;
  writeClaudeConfig: (content: string) => Promise<void>;
  writeClaudeMcpConfig: (content: string) => Promise<void>;
  backupClaudeConfig: () => Promise<string[]>;
};

export type CodexRuntimeConfigIo = {
  readCodexConfig: () => Promise<{ config: string; auth: string }>;
  writeCodexConfig: (config: string, auth?: string) => Promise<void>;
  backupCodexConfig: () => Promise<string[]>;
};

export type OpenCodeRuntimeConfigIo = {
  readOpenCodeConfig: () => Promise<{ config: string; env: string }>;
  writeOpenCodeConfig: (config: string, env?: string) => Promise<void>;
  backupOpenCodeConfig: () => Promise<string[]>;
};

export type GrokRuntimeConfigIo = {
  readGrokConfigText: () => Promise<string>;
  writeGrokConfigText: (content: string) => Promise<void>;
  backupGrokConfig: () => Promise<string[]>;
};

export type DshRuntimeConfigIo = {
  readDshConfigText: () => Promise<string>;
  writeDshConfigText: (content: string) => Promise<void>;
  backupDshConfig: () => Promise<string[]>;
};

export type ZcodeRuntimeConfigIo = {
  readZcodeConfigText: () => Promise<string>;
  writeZcodeConfigText: (content: string) => Promise<void>;
  backupZcodeConfig: () => Promise<string | null>;
  createDefaultConfigText: () => string;
};

export type KimiCodeRuntimeConfigIo = {
  readKimiCodeConfigText: () => Promise<string>;
  writeKimiCodeConfigText: (content: string) => Promise<void>;
  backupKimiCodeConfig: () => Promise<string[]>;
  createDefaultConfigText: () => string;
};

export type CliRuntimeConfigIoPorts = {
  claude: ClaudeRuntimeConfigIo;
  codex: CodexRuntimeConfigIo;
  opencode: OpenCodeRuntimeConfigIo;
  grok: GrokRuntimeConfigIo;
  dsh: DshRuntimeConfigIo;
  "kimi-code": KimiCodeRuntimeConfigIo;
  zcode: ZcodeRuntimeConfigIo;
  pi: Record<string, never>;
};

type LegacyGeminiApplyPayload = ApplyPayload & {
  geminiSkills?: ApplyPayload["openCodeSkills"];
};

const supportedCapability: CliRuntimeConfigCapability = Object.freeze({ supported: true });

function unsupportedCapability(reason: string): CliRuntimeConfigCapability {
  return Object.freeze({ supported: false, reason });
}

const unsupportedReasons = {
  piExternalConfig: "Pi 档案由插件按运行隔离并传入原生 Agent 目录，不读写或备份 Pi 当前全局配置。",
  separateMcpSettings: "该 CLI 的配置策略没有单独的 MCP 设置文档读写端口。",
  profileSkills: "该 CLI 的档案配置策略不保存独立的技能启用列表。",
} as const;

const CLI_RUNTIME_CONFIG_CAPABILITIES: Record<CurrentConfigPlatform, Record<CliRuntimeConfigFeature, CliRuntimeConfigCapability>> = {
  claude: {
    "profile-selection": supportedCapability,
    "external-config-read": supportedCapability,
    "external-config-write": supportedCapability,
    "external-config-backup": supportedCapability,
    "separate-mcp-settings": supportedCapability,
    "profile-skills": supportedCapability,
  },
  codex: {
    "profile-selection": supportedCapability,
    "external-config-read": supportedCapability,
    "external-config-write": supportedCapability,
    "external-config-backup": supportedCapability,
    "separate-mcp-settings": unsupportedCapability(unsupportedReasons.separateMcpSettings),
    "profile-skills": supportedCapability,
  },
  opencode: {
    "profile-selection": supportedCapability,
    "external-config-read": supportedCapability,
    "external-config-write": supportedCapability,
    "external-config-backup": supportedCapability,
    "separate-mcp-settings": unsupportedCapability(unsupportedReasons.separateMcpSettings),
    "profile-skills": supportedCapability,
  },
  grok: {
    "profile-selection": supportedCapability,
    "external-config-read": supportedCapability,
    "external-config-write": supportedCapability,
    "external-config-backup": supportedCapability,
    "separate-mcp-settings": unsupportedCapability(unsupportedReasons.separateMcpSettings),
    "profile-skills": supportedCapability,
  },
  dsh: {
    "profile-selection": supportedCapability,
    "external-config-read": supportedCapability,
    "external-config-write": supportedCapability,
    "external-config-backup": supportedCapability,
    "separate-mcp-settings": unsupportedCapability(unsupportedReasons.separateMcpSettings),
    "profile-skills": unsupportedCapability(unsupportedReasons.profileSkills),
  },
  "kimi-code": {
    "profile-selection": supportedCapability,
    "external-config-read": supportedCapability,
    "external-config-write": supportedCapability,
    "external-config-backup": supportedCapability,
    "separate-mcp-settings": unsupportedCapability(unsupportedReasons.separateMcpSettings),
    "profile-skills": unsupportedCapability(unsupportedReasons.profileSkills),
  },
  zcode: {
    "profile-selection": supportedCapability,
    "external-config-read": supportedCapability,
    "external-config-write": supportedCapability,
    "external-config-backup": supportedCapability,
    "separate-mcp-settings": unsupportedCapability(unsupportedReasons.separateMcpSettings),
    "profile-skills": unsupportedCapability(unsupportedReasons.profileSkills),
  },
  pi: {
    "profile-selection": supportedCapability,
    "external-config-read": unsupportedCapability(unsupportedReasons.piExternalConfig),
    "external-config-write": unsupportedCapability(unsupportedReasons.piExternalConfig),
    "external-config-backup": unsupportedCapability(unsupportedReasons.piExternalConfig),
    "separate-mcp-settings": unsupportedCapability(unsupportedReasons.separateMcpSettings),
    "profile-skills": unsupportedCapability(unsupportedReasons.profileSkills),
  },
};

function withCapabilities(
  cli: CurrentConfigPlatform,
  strategy: Omit<CliRuntimeConfigStrategy, "getCapability">,
): CliRuntimeConfigStrategy {
  return {
    ...strategy,
    getCapability(feature) {
      return CLI_RUNTIME_CONFIG_CAPABILITIES[cli][feature];
    },
  };
}

function createClaudeRuntimeConfigStrategy(io: ClaudeRuntimeConfigIo): Omit<CliRuntimeConfigStrategy, "getCapability"> {
  return {
    async readCurrent() {
      const [content, mcpContent] = await Promise.all([
        io.readClaudeConfig(),
        io.readClaudeMcpConfig(),
      ]);
      return { content, mcpContent };
    },
    async apply(payload) {
      const nextSettings = payload.claudeSkills === undefined
        ? payload.content ?? "{}"
        : mergeClaudeSkillsConfig(payload.content ?? "{}", payload.claudeSkills);
      await applyRuntimeConfigIfNeeded(nextSettings, io.readClaudeConfig, io.writeClaudeConfig, {
        cli: "Claude", file: "settings.json", format: "JSON",
      });
      if (payload.mcpContent) {
        await applyRuntimeConfigIfNeeded(payload.mcpContent, io.readClaudeMcpConfig, io.writeClaudeMcpConfig, {
          cli: "Claude", file: ".claude.json", format: "JSON", patch: true,
        });
      }
    },
    backup() {
      return io.backupClaudeConfig();
    },
    async readInitialFields() {
      const [content, mcpContent] = await Promise.all([
        io.readClaudeConfig(),
        io.readClaudeMcpConfig(),
      ]);
      return {
        content,
        mcpContent,
        claudeSkills: [],
      };
    },
    fallbackInitialFields() {
      return {
        content: "{}",
        mcpContent: "{}",
        claudeSkills: [],
      };
    },
  };
}

function createCodexRuntimeConfigStrategy(io: CodexRuntimeConfigIo): Omit<CliRuntimeConfigStrategy, "getCapability"> {
  return {
    async readCurrent() {
      const { config, auth } = await io.readCodexConfig();
      return { content: config, configContent: config, authContent: auth };
    },
    async apply(payload, readCodexReadback) {
      // Apply prefers payload.content. Profile save still prefers configContent.
      const configContent = payload.content ?? payload.configContent;
      if (configContent === undefined) {
        throw new Error(t("config.codexIncomplete"));
      }
      const current = await io.readCodexConfig();
      const nextConfig = payload.codexSkills === undefined
        ? configContent
        : mergeCodexSkillsConfig(configContent, payload.codexSkills);
      const nextAuth = payload.authContent ?? (current.auth || "{}");
      const matches = runtimeConfigMatches(nextConfig, current.config, { cli: "Codex", file: "config.toml", format: "TOML" })
        && runtimeConfigMatches(nextAuth, current.auth, { cli: "Codex", file: "auth.json", format: "JSON" });
      if (!matches) {
        await io.writeCodexConfig(nextConfig, nextAuth);
      } else if (!readCodexReadback) {
        return;
      }
      const applied = await (readCodexReadback ? readCodexReadback() : io.readCodexConfig());
      assertRuntimeConfigApplied(nextConfig, applied.config, {
        cli: "Codex", file: "config.toml", format: "TOML",
      });
      assertRuntimeConfigApplied(nextAuth, applied.auth, {
        cli: "Codex", file: "auth.json", format: "JSON",
      });
    },
    backup() {
      return io.backupCodexConfig();
    },
    async readInitialFields() {
      const { config, auth } = await io.readCodexConfig();
      return {
        content: config,
        configContent: config,
        authContent: auth,
        codexSkills: [],
      };
    },
    fallbackInitialFields() {
      return {
        content: "",
        configContent: "",
        authContent: "{}",
        codexSkills: [],
      };
    },
  };
}

function createOpenCodeRuntimeConfigStrategy(io: OpenCodeRuntimeConfigIo): Omit<CliRuntimeConfigStrategy, "getCapability"> {
  return {
    async readCurrent() {
      const { config } = await io.readOpenCodeConfig();
      return { content: config };
    },
    async apply(payload) {
      // Legacy profiles may still send geminiSkills. openCodeSkills wins when both are present.
      const legacyPayload = payload as LegacyGeminiApplyPayload;
      const openCodeSkills = payload.openCodeSkills ?? legacyPayload.geminiSkills;
      const nextSettings = openCodeSkills === undefined
        ? payload.content ?? "{}"
        : mergeOpenCodeSkillsConfig(payload.content ?? "{}", openCodeSkills);
      await applyRuntimeConfigIfNeeded(nextSettings, async () => (await io.readOpenCodeConfig()).config, io.writeOpenCodeConfig, {
        cli: "OpenCode", file: "config.json", format: "JSONC",
      });
    },
    backup() {
      return io.backupOpenCodeConfig();
    },
    async readInitialFields() {
      const { config } = await io.readOpenCodeConfig();
      return {
        content: config,
        openCodeSkills: [],
      };
    },
    fallbackInitialFields() {
      return {
        content: "{}",
        openCodeSkills: [],
      };
    },
  };
}

function createGrokRuntimeConfigStrategy(io: GrokRuntimeConfigIo): Omit<CliRuntimeConfigStrategy, "getCapability"> {
  return {
    async readCurrent() {
      const config = await io.readGrokConfigText();
      return { content: config, configContent: config };
    },
    async apply(payload) {
      const nextContent = payload.content ?? payload.configContent ?? "";
      if (!nextContent.trim()) {
        throw new Error(t("grok.invalidConfig"));
      }
      let contentToCommit = nextContent;
      if (payload.grokSkills !== undefined) {
        const merged = mergeGrokSkillsConfig(nextContent, payload.grokSkills);
        if (!merged.ok) {
          throw new Error(merged.error);
        }
        contentToCommit = merged.content;
        if (!contentToCommit.trim()) {
          throw new Error(t("grok.invalidConfig"));
        }
      }
      const current = await io.readGrokConfigText();
      const committed = commitGrokText(current, contentToCommit);
      if (!committed.ok) {
        throw new Error(committed.error || t("grok.invalidConfig"));
      }
      const fieldError = validateGrokDocument(committed.document);
      if (fieldError) {
        throw new Error(fieldError);
      }
      await applyRuntimeConfigIfNeeded(committed.content, io.readGrokConfigText, io.writeGrokConfigText, {
        cli: "Grok", file: "config.toml", format: "TOML",
      });
    },
    backup() {
      return io.backupGrokConfig();
    },
    async readInitialFields() {
      const config = await io.readGrokConfigText();
      return {
        content: config,
        configContent: config,
        grokSkills: [],
      };
    },
    fallbackInitialFields() {
      return {
        content: "",
        configContent: "",
        grokSkills: [],
      };
    },
  };
}

function createDshRuntimeConfigStrategy(io: DshRuntimeConfigIo): Omit<CliRuntimeConfigStrategy, "getCapability"> {
  return {
    async readCurrent() {
      const config = await io.readDshConfigText();
      return { content: config, configContent: config };
    },
    async apply(payload) {
      const nextContent = payload.content ?? payload.configContent ?? "";
      const committed = commitDshDocument(nextContent);
      if (!committed.ok) {
        throw new Error(committed.error);
      }
      await applyRuntimeConfigIfNeeded(committed.content, io.readDshConfigText, io.writeDshConfigText, {
        cli: "DSH", file: "active-profile.json", format: "JSON",
      });
    },
    backup() {
      return io.backupDshConfig();
    },
    async readInitialFields() {
      const config = await io.readDshConfigText();
      const content = config.trim() ? config : createDshExampleProfileText();
      return {
        content,
        configContent: content,
      };
    },
    fallbackInitialFields() {
      const content = createDshExampleProfileText();
      return {
        content,
        configContent: content,
      };
    },
  };
}

function createZcodeRuntimeConfigStrategy(io: ZcodeRuntimeConfigIo): Omit<CliRuntimeConfigStrategy, "getCapability"> {
  return {
    async readCurrent() {
      const config = await io.readZcodeConfigText();
      return { content: config, configContent: config };
    },
    async apply(payload) {
      const nextContent = payload.content ?? payload.configContent ?? "";
      const current = await io.readZcodeConfigText();
      const committed = mergeZcodeProviderConfigText(current, nextContent);
      if (!committed.ok) {
        throw new Error(committed.error);
      }
      await applyRuntimeConfigIfNeeded(committed.content, io.readZcodeConfigText, async (content) => {
        await io.backupZcodeConfig();
        await io.writeZcodeConfigText(content);
      }, {
        cli: "ZCode", file: "provider_config.json", format: "JSON",
      });
    },
    async backup() {
      const backup = await io.backupZcodeConfig();
      return backup ? [backup] : [];
    },
    async readInitialFields() {
      const config = await io.readZcodeConfigText();
      if (!config.trim()) {
        const content = io.createDefaultConfigText();
        return { content, configContent: content };
      }
      return { content: config, configContent: config };
    },
    fallbackInitialFields() {
      const content = io.createDefaultConfigText();
      return { content, configContent: content };
    },
  };
}

function createKimiCodeRuntimeConfigStrategy(io: KimiCodeRuntimeConfigIo): Omit<CliRuntimeConfigStrategy, "getCapability"> {
  return {
    async readCurrent() {
      const config = await io.readKimiCodeConfigText();
      return { content: config, configContent: config };
    },
    async apply(payload) {
      const nextContent = payload.content ?? payload.configContent ?? "";
      const current = await io.readKimiCodeConfigText();
      const committed = commitKimiCodeText(current, nextContent);
      if (!committed.ok) {
        throw new Error(committed.error);
      }
      await applyRuntimeConfigIfNeeded(committed.content, io.readKimiCodeConfigText, io.writeKimiCodeConfigText, {
        cli: "Kimi Code", file: "config.toml", format: "TOML",
      });
    },
    backup() {
      return io.backupKimiCodeConfig();
    },
    async readInitialFields() {
      const config = await io.readKimiCodeConfigText();
      // 本机还没有 config.toml 时给出一份能被 `kimi doctor config` 通过的范例，
      // 否则新建的 Kimi Code 档案既没有模型也没有 provider，用户必须先手写 TOML。
      if (!config.trim()) {
        const content = io.createDefaultConfigText();
        return {
          content,
          configContent: content,
        };
      }
      return {
        content: config,
        configContent: config,
      };
    },
    fallbackInitialFields() {
      const content = io.createDefaultConfigText();
      return {
        content,
        configContent: content,
      };
    },
  };
}

function createPiRuntimeConfigStrategy(): Omit<CliRuntimeConfigStrategy, "getCapability"> {
  const content = serializePiConfigContent({ schemaVersion: 2 });
  return {
    async readCurrent() {
      return { content, configContent: content };
    },
    async apply() {
      // Pi profiles select per-run options and never rewrite Pi-owned settings or credentials.
    },
    async backup() {
      return [];
    },
    async readInitialFields() {
      return { content, configContent: content };
    },
    fallbackInitialFields() {
      return { content, configContent: content };
    },
  };
}

export function createCliRuntimeConfigStrategies(
  ports: CliRuntimeConfigIoPorts,
): Record<CurrentConfigPlatform, CliRuntimeConfigStrategy> {
  return {
    claude: withCapabilities("claude", createClaudeRuntimeConfigStrategy(ports.claude)),
    codex: withCapabilities("codex", createCodexRuntimeConfigStrategy(ports.codex)),
    opencode: withCapabilities("opencode", createOpenCodeRuntimeConfigStrategy(ports.opencode)),
    grok: withCapabilities("grok", createGrokRuntimeConfigStrategy(ports.grok)),
    dsh: withCapabilities("dsh", createDshRuntimeConfigStrategy(ports.dsh)),
    "kimi-code": withCapabilities("kimi-code", createKimiCodeRuntimeConfigStrategy(ports["kimi-code"])),
    zcode: withCapabilities("zcode", createZcodeRuntimeConfigStrategy(ports.zcode)),
    pi: withCapabilities("pi", createPiRuntimeConfigStrategy()),
  };
}
