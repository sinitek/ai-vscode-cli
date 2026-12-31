import type * as ConfigService from "./configService";
import { parseCodexConfigModel } from "../cli/codexConfigModel";
import { parseGrokConfigModels, resolveGrokConfigModel, type GrokConfigModels } from "../cli/grokConfigModels";
import { parseDshConfigModels, readDshModelWireForRun, resolveDshConfigModel, type DshConfigModels } from "../cli/dshConfigModels";
import { parseKimiCodeConfigModels, resolveKimiCodeConfigModel, type KimiCodeConfigModels } from "./kimiCodeConfig";
import { parseZcodeModelConfig, readZcodeConfigModels, resolveParsedZcodeModelWireForRun, type ZcodeConfigModels } from "./zcodeConfig";
import { t } from "../i18n";
import { projectPiLoopModels, type PiLoopModels } from "./piConfig";

type ConfiguredModelCli = "codex" | "grok" | "dsh" | "kimi-code" | "zcode";
type ConfiguredModelRefreshStrategy = { prepare(): Promise<() => void> };
type ConfiguredModelRefreshValue<T> = {
  read(): Promise<T>;
  publish(value: T): void;
};
type ConfigContent = Pick<Awaited<ReturnType<typeof ConfigService.getCurrentConfig>>, "content" | "configContent">;
type ProfileContent = Pick<NonNullable<Awaited<ReturnType<typeof ConfigService.getConfigById>>>, "content" | "configContent">;

export interface ConfiguredModelReadPort {
  getCurrentConfig(cli: ConfiguredModelCli): Promise<ConfigContent>;
  getConfigById(cli: "dsh", configId: string): Promise<ProfileContent | null>;
  readGrokConfigText(): ReturnType<typeof ConfigService.readGrokConfigText>;
  readPiProfileModelConfig?: typeof ConfigService.readPiProfileModelConfig;
}

export type ConfiguredModelErrorPort = (event: string, payload: { error: string }) => Promise<void> | void;

function errorToMessage(error: unknown): string {
  return error instanceof Error ? (error.message || String(error)) : String(error);
}

function emptyDshModels(error: string): DshConfigModels {
  return { models: [], labels: {}, defaultModel: null, wireByModelId: {}, reasoningOptionsByModelId: {}, error };
}

export class ConfiguredModelRepository {
  private readonly codexModelByConfigId = new Map<string | null, string | null>();
  private readonly grokModelsByConfigId = new Map<string | null, GrokConfigModels>();
  private readonly dshModelsByConfigId = new Map<string | null, DshConfigModels>();
  private readonly kimiCodeModelsByConfigId = new Map<string | null, KimiCodeConfigModels>();
  private readonly zcodeModelsByConfigId = new Map<string | null, ZcodeConfigModels>();
  private piModels: { configId: string | null; models?: PiLoopModels; error?: string } = { configId: null };

  constructor(private readonly reader: ConfiguredModelReadPort, private readonly logError: ConfiguredModelErrorPort) {}

  private createRefreshStrategy<T>({ read, publish }: ConfiguredModelRefreshValue<T>): ConfiguredModelRefreshStrategy {
    return {
      async prepare() {
        const value = await read();
        return () => publish(value);
      },
    };
  }

  private async prepareStrategies(strategies: ConfiguredModelRefreshStrategy[]): Promise<() => void> {
    const commits = await Promise.all(strategies.map((strategy) => strategy.prepare()));
    return () => commits.forEach((commit) => commit());
  }

  getCodexConfigModel(configId: string | null | undefined): string | null | undefined {
    return configId === undefined ? undefined : this.codexModelByConfigId.get(configId);
  }

  getGrokConfigModels(configId: string | null | undefined): GrokConfigModels | undefined {
    return configId === undefined ? undefined : this.grokModelsByConfigId.get(configId);
  }

  getDshConfigModels(configId: string | null | undefined): DshConfigModels | undefined {
    return configId === undefined ? undefined : this.dshModelsByConfigId.get(configId);
  }

  getKimiCodeConfigModels(configId: string | null | undefined): KimiCodeConfigModels | undefined {
    return configId === undefined ? undefined : this.kimiCodeModelsByConfigId.get(configId);
  }

  getZcodeConfigModels(configId: string | null | undefined): ZcodeConfigModels | undefined {
    return configId === undefined ? undefined : this.zcodeModelsByConfigId.get(configId);
  }

  getPiLoopModels(configId: string | null | undefined) {
    return configId && this.piModels.configId === configId ? this.piModels.models : undefined;
  }

  getPiLoopModelError(configId: string | null) {
    return configId && this.piModels.configId === configId ? this.piModels.error : undefined;
  }

  private async readPiModels(configId: string | null) {
    if (!configId || !this.reader.readPiProfileModelConfig) return { configId };
    try {
      return { configId, models: projectPiLoopModels(await this.reader.readPiProfileModelConfig(configId)) };
    } catch (error) {
      const message = errorToMessage(error);
      void this.logError("pi-profile-models-read-failed", { error: message });
      return { configId, error: message };
    }
  }

  cacheGrokConfigModels(configId: string | null, config: GrokConfigModels): void {
    this.grokModelsByConfigId.set(configId, config);
  }

  cacheDshConfigModels(configId: string | null, config: DshConfigModels): void {
    this.dshModelsByConfigId.set(configId, config);
  }

  cacheKimiCodeConfigModels(configId: string | null, config: KimiCodeConfigModels): void {
    this.kimiCodeModelsByConfigId.set(configId, config);
  }

  cacheKimiCodeConfigContent(configId: string | null, content: string): KimiCodeConfigModels {
    const config = parseKimiCodeConfigModels(content);
    this.cacheKimiCodeConfigModels(configId, config);
    return config;
  }

  private async readCodexConfigModel(): Promise<string | null> {
    try {
      const current = await this.reader.getCurrentConfig("codex");
      return parseCodexConfigModel(current.configContent ?? current.content ?? "");
    } catch (error) {
      void this.logError("codex-config-model-read-failed", { error: errorToMessage(error) });
      return null;
    }
  }

  async refreshGrokConfigModels(configId: string | null): Promise<void> {
    const commit = await this.prepareStrategies([this.grokRefreshStrategy(configId)]);
    commit();
  }

  private grokRefreshStrategy(configId: string | null): ConfiguredModelRefreshStrategy {
    return this.createRefreshStrategy({
      read: () => this.readGrokModels(),
      publish: (models) => this.cacheGrokConfigModels(configId, models),
    });
  }

  private async readGrokModels(): Promise<GrokConfigModels> {
    try {
      return parseGrokConfigModels(await this.reader.readGrokConfigText());
    } catch (error) {
      const message = errorToMessage(error);
      void this.logError("grok-config-models-read-failed", { error: message });
      return { models: [], labels: {}, defaultModel: null, error: message };
    }
  }

  async refreshDshConfigModels(configId: string | null): Promise<void> {
    const commit = await this.prepareStrategies([this.dshRefreshStrategy(configId)]);
    commit();
  }

  private dshRefreshStrategy(configId: string | null): ConfiguredModelRefreshStrategy {
    return this.createRefreshStrategy({
      read: () => this.readDshModels(configId),
      publish: (models) => this.cacheDshConfigModels(configId, models),
    });
  }

  private async readDshModels(configId: string | null): Promise<DshConfigModels> {
    try {
      const profile = configId
        ? await this.reader.getConfigById("dsh", configId)
        : await this.reader.getCurrentConfig("dsh");
      return profile
        ? parseDshConfigModels(profile.content ?? profile.configContent ?? "")
        : emptyDshModels("DSH profile was not found.");
    } catch (error) {
      const message = errorToMessage(error);
      void this.logError("dsh-config-models-read-failed", { error: message });
      return emptyDshModels(message);
    }
  }

  async refreshKimiCodeConfigModels(configId: string | null): Promise<void> {
    const commit = await this.prepareStrategies([this.kimiCodeRefreshStrategy(configId)]);
    commit();
  }

  private kimiCodeRefreshStrategy(configId: string | null): ConfiguredModelRefreshStrategy {
    return this.createRefreshStrategy({
      read: () => this.readKimiCodeModels(),
      publish: (models) => this.cacheKimiCodeConfigModels(configId, models),
    });
  }

  private async readKimiCodeModels(): Promise<KimiCodeConfigModels> {
    try {
      const current = await this.reader.getCurrentConfig("kimi-code");
      return parseKimiCodeConfigModels(current.content ?? "");
    } catch (error) {
      const message = errorToMessage(error);
      void this.logError("kimi-code-config-models-read-failed", { error: message });
      return {
        models: [],
        labels: {},
        defaultModel: null,
        thinkingEffort: null,
        permissionMode: null,
        error: message,
        thinkingOptionsByModel: {},
        defaultThinkingByModel: {},
      };
    }
  }

  async refreshZcodeConfigModels(configId: string | null): Promise<void> {
    const commit = await this.prepareStrategies([this.zcodeRefreshStrategy(configId)]);
    commit();
  }

  private zcodeRefreshStrategy(configId: string | null): ConfiguredModelRefreshStrategy {
    return this.createRefreshStrategy({
      read: () => this.readZcodeModels(),
      publish: (models) => this.zcodeModelsByConfigId.set(configId, models),
    });
  }

  private async readZcodeModels(): Promise<ZcodeConfigModels> {
    try {
      const current = await this.reader.getCurrentConfig("zcode");
      return readZcodeConfigModels(current.content ?? "");
    } catch (error) {
      const message = errorToMessage(error);
      void this.logError("zcode-config-models-read-failed", { error: message });
      return { models: [], labels: {}, defaultModel: null, error: message };
    }
  }

  async prepareRefresh(configIds: Record<ConfiguredModelCli, string | null> & { pi?: string | null }): Promise<() => void> {
    return this.prepareStrategies([
      this.codexRefreshStrategy(configIds.codex),
      this.grokRefreshStrategy(configIds.grok),
      this.kimiCodeRefreshStrategy(configIds["kimi-code"]),
      this.zcodeRefreshStrategy(configIds.zcode),
      this.dshRefreshStrategy(configIds.dsh),
      this.piRefreshStrategy(configIds.pi ?? null),
    ]);
  }

  private codexRefreshStrategy(configId: string | null): ConfiguredModelRefreshStrategy {
    return this.createRefreshStrategy({
      read: () => this.readCodexConfigModel(),
      publish: (model) => this.codexModelByConfigId.set(configId, model),
    });
  }

  private piRefreshStrategy(configId: string | null): ConfiguredModelRefreshStrategy {
    return this.createRefreshStrategy({
      read: () => this.readPiModels(configId),
      publish: (models) => { this.piModels = models; },
    });
  }

  async resolveGrokModelForRun(selectedModel: string | null): Promise<string> {
    const config = parseGrokConfigModels(await this.reader.readGrokConfigText());
    if (config.error) throw new Error(t("grok.invalidConfig"));
    const model = resolveGrokConfigModel(config, selectedModel);
    if (!model) throw new Error(t("grok.noConfiguredModels"));
    return model;
  }

  async resolveKimiCodeModelForRun(selectedModel: string | null): Promise<string> {
    const config = parseKimiCodeConfigModels((await this.reader.getCurrentConfig("kimi-code")).content ?? "");
    if (config.error) throw new Error(t("kimi.invalidConfig"));
    const model = resolveKimiCodeConfigModel(config, selectedModel);
    if (!model) throw new Error(t("kimi.noConfiguredModels"));
    return model;
  }

  async resolveZcodeModelWireForRun(selectedModel: string | null): Promise<string> {
    const content = (await this.reader.getCurrentConfig("zcode")).content ?? "";
    return resolveParsedZcodeModelWireForRun(parseZcodeModelConfig(content), selectedModel);
  }

  private async readDshConfigForRun(configId: string | null): Promise<DshConfigModels> {
    if (!configId) throw new Error("DSH profile is not active.");
    const profile = await this.reader.getConfigById("dsh", configId);
    if (!profile) throw new Error("DSH profile was not found.");
    return parseDshConfigModels(profile.content ?? profile.configContent ?? "");
  }

  async resolveDshModelForRun(selectedModel: string | null, configId: string | null): Promise<string> {
    const config = await this.readDshConfigForRun(configId);
    if (config.error) throw new Error(config.error);
    const model = resolveDshConfigModel(config, selectedModel);
    if (!model) throw new Error("DSH has no configured executable model.");
    return model;
  }

  async resolveDshModelWireForRun(selectedModel: string | null, configId: string | null): Promise<string> {
    return readDshModelWireForRun(await this.readDshConfigForRun(configId), selectedModel);
  }
}
