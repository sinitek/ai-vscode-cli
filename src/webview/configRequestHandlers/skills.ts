import { isPiProfileId } from "../../config/piConfig";
import type * as ConfigService from "../../config/configService";
import type { ConfigRequestMessage, ConfigResponseMessage } from "../configProtocol";

export type ConfigSkillRequestServices = Pick<typeof ConfigService,
  | "getCliSkillsList"
  | "openCliSkillsDirectory"
  | "deleteCliSkill"
  | "copyCliSkill"
  | "searchLobehubSkills"
  | "installLobehubSkill"
  | "installLocalSkillZipFromPath"
>;

export type ConfigSkillRequestInteraction = {
  resolvePiSkillsAgentDir?: (profileId?: string) => Promise<string>;
  pickLocalSkillZip: () => Promise<string | null>;
  pickSkillPlatforms: () => Promise<string[] | null>;
};

type SkillRequest<Action extends ConfigRequestMessage["action"]> = Extract<ConfigRequestMessage, { action: Action }>;

export function createConfigSkillRequestHandlers(
  services: ConfigSkillRequestServices,
  interaction: ConfigSkillRequestInteraction,
) {
  async function piDirectory(platform: string, profileId?: string): Promise<[] | [string]> {
    if (platform !== "pi" || !interaction.resolvePiSkillsAgentDir) return [];
    if (profileId && !isPiProfileId(profileId)) throw new Error("Pi 档案 ID 无效。");
    return [await interaction.resolvePiSkillsAgentDir(profileId)];
  }
  return {
    async getCliSkillsList(request: SkillRequest<"getCliSkillsList">, response: ConfigResponseMessage): Promise<void> {
      response.data = await services.getCliSkillsList(request.platform, ...await piDirectory(request.platform, request.profileId));
    },
    async openCliSkillsDirectory(request: SkillRequest<"openCliSkillsDirectory">, response: ConfigResponseMessage): Promise<void> {
      response.data = await services.openCliSkillsDirectory(request.platform, ...await piDirectory(request.platform, request.profileId));
    },
    async deleteCliSkill(request: SkillRequest<"deleteCliSkill">, response: ConfigResponseMessage): Promise<void> {
      response.data = await services.deleteCliSkill(request.platform, request.name, ...await piDirectory(request.platform, request.profileId));
    },
    async copyCliSkill(request: SkillRequest<"copyCliSkill">, response: ConfigResponseMessage): Promise<void> {
      response.data = await services.copyCliSkill(request.platform, request.name, request.targetPlatform,
        ...await piDirectory(request.platform === "pi" ? "pi" : request.targetPlatform, request.platform === "pi" ? request.profileId : undefined));
    },
    async searchLobehubSkills(request: SkillRequest<"searchLobehubSkills">, response: ConfigResponseMessage): Promise<void> {
      response.data = await services.searchLobehubSkills(request.payload);
    },
    async installLobehubSkill(request: SkillRequest<"installLobehubSkill">, response: ConfigResponseMessage): Promise<void> {
      const [piAgentDir] = request.payload?.platforms?.includes?.("pi") ? await piDirectory("pi") : [];
      response.data = await services.installLobehubSkill(request.payload, ...(piAgentDir ? [{ piAgentDir }] : []));
    },
    async pickAndInstallLocalSkillZip(
      _request: SkillRequest<"pickAndInstallLocalSkillZip">,
      response: ConfigResponseMessage,
    ): Promise<void> {
      const filePath = await interaction.pickLocalSkillZip();
      if (filePath === null) {
        response.data = null;
        return;
      }
      const platforms = await interaction.pickSkillPlatforms();
      if (!platforms?.length) {
        response.data = null;
        return;
      }
      const [piAgentDir] = platforms.includes("pi") ? await piDirectory("pi") : [];
      response.data = await services.installLocalSkillZipFromPath({ platforms }, filePath, ...(piAgentDir ? [piAgentDir] : []));
    },
  };
}
