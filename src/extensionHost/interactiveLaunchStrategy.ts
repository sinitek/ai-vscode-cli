import { readPiDelegationEntrypoint } from "../interactive/piDelegationEntrypoint";
import { buildCliArgs } from "../cli/cliRunArgStrategies";
import { CLI_EXECUTION_POLICY } from "../cli/cliExecutionPolicy";
import { resolveCliCommand } from "../cli/commandResolution";
import { buildGrokAgentStdioArgs, getCliCommand, getDshCommand, getGrokAgentArgs, getGrokCommand, getKimiCommand, getZcodeCommand } from "../cli/config";
import type { CliName, InteractiveMode, ThinkingMode } from "../cli/types";
import { selectCliExecutionMode, supportsCliExecutionMode, type CliExecutionMode } from "../cli/cliExecutionPolicy";
import { isLocalSessionId } from "../interactive/sessionHistoryRepair";
import { prepareDshIsolatedLaunch, type DshInteractiveLaunch } from "./dshInteractiveLaunch";
import { prepareKimiInteractiveLaunch, type KimiInteractiveLaunch } from "./kimiInteractiveLaunch";
import { prepareZcodeInteractiveLaunch, type ZcodeInteractiveLaunch } from "./zcodeInteractiveLaunch";
import { buildPiRunArgs, buildPiRunEnvOverrides, isPiThinkingLevel, toPiNativeThinkingLevel, type PiSessionScope, type ResolvedPiProfile } from "../config/piConfig";
import { preparePiSession, type PiSessionLaunch } from "../config/piAgentConfig";

export type InteractiveLaunchCli = {
  [Cli in CliName]: typeof CLI_EXECUTION_POLICY[Cli]["modes"]["interactive"] extends true ? Cli : never;
}[CliName];

type DshLaunch = Pick<DshInteractiveLaunch, "agentArgs" | "env" | "isolatedHome">;
type KimiLaunch = Pick<KimiInteractiveLaunch, "agentArgs" | "env" | "modeId" | "modelAlias" | "thinkingValue">;
type ZcodeLaunch = Pick<ZcodeInteractiveLaunch, "agentArgs" | "env" | "modeId" | "modelRef" | "thinkingValue" | "delegation">;

type LaunchInput = {
  requestedModel: string | null;
  selectedModel: string | null;
  thinkingMode: ThinkingMode;
  interactiveMode: InteractiveMode;
  imagePaths?: string[];
  isolateProjectInstructions?: boolean;
  sessionId: string | null;
  tabId: string;
  activeConfigId?: string | null;
  piSessionScope?: PiSessionScope;
  explicitThinking?: boolean;
  vibeChild?: {
    workspaceKey: string;
    cwd: string;
    configId: string;
    profileRevision?: string;
    signal?: AbortSignal;
    isCurrent?(): boolean;
    permission?: "read" | "write";
    boundary: import("./vibeDelegationPermissions").VibeChildBoundary;
    recheckGrant?(): Promise<unknown>;
  };
};

export type InteractiveLaunchDeps = {
  getEffectiveCliArgs: (cli: CliName, model: string | null) => string[];
  resolveClaudeInteractiveEntrypoint?: (command: string | undefined) => string | undefined;
  resolveGrokModelForRun?: (model: string | null) => Promise<string>;
  resolveGrokDelegationLaunch?: (input: NonNullable<LaunchInput["vibeChild"]> & {
    model: string | null;
    thinkingMode: ThinkingMode;
  }) => Promise<{ model: string; isolatedCommand?: string; sandboxProfile: import("../cli/config").GrokSandboxProfile }>;
  resolveDshModelWireForRun?: (model: string | null, configId?: string | null) => Promise<string>;
  resolveKimiModelWireForRun?: (model: string | null) => Promise<string>;
  resolveZcodeModelWireForRun?: (model: string | null) => Promise<string>;
  resolveZcodeDelegationLaunch?: (input: NonNullable<LaunchInput["vibeChild"]>) => Promise<import("./zcodeDelegationTrustLaunch").ZcodeDelegationLaunchInput>;
  prepareDshInteractiveLaunch?: (input: { sessionKey: string; expectedProfileId?: string }) => Promise<DshLaunch>;
  prepareKimiInteractiveLaunch?: (input: { interactiveMode: InteractiveMode; selectedModel: string | null; thinkingMode: ThinkingMode }) => Promise<KimiLaunch>;
  prepareZcodeInteractiveLaunch?: typeof prepareZcodeInteractiveLaunch;
  getPiProfileForRun?: (profileId: string | null) => Promise<ResolvedPiProfile>;
  resolvePiDelegationLaunch?: (input: NonNullable<LaunchInput["vibeChild"]>, command: string) => string | undefined;
};

type LaunchDetails = {
  codex: object;
  claude: { claudeEntrypoint: string | undefined };
  grok: { grokAgentArgs: string[]; isolatedCommand?: string; sandboxProfile?: import("../cli/config").GrokSandboxProfile };
  dsh: { dshModelWire: string | null; dshLaunch: DshLaunch | null };
  "kimi-code": { kimiModelWire: string; kimiLaunch: KimiLaunch };
  zcode: { zcodeModelWire: string; zcodeLaunch: ZcodeLaunch };
  pi: { piProfile: ResolvedPiProfile; piEnvOverrides: Record<string, string>; piSession: PiSessionLaunch | null };
};

type LaunchBase = {
  readonly command: string;
  readonly commandForRunner: string;
  readonly args: string[];
  readonly startupLog?: { resolvedCommand?: string; resolvedFrom?: string; execPath: string; entrypoint?: string };
};

export type InteractiveLaunch<Cli extends InteractiveLaunchCli = InteractiveLaunchCli> = {
  [Key in Cli]: { readonly cli: Key } & LaunchBase & Readonly<LaunchDetails[Key]>;
}[Cli];

type InteractiveLaunchRegistry = {
  [Cli in InteractiveLaunchCli]: {
    supportsVibeChild?: boolean;
    resolveModel?: (model: string | null) => Promise<string>;
    prepare(input: LaunchInput): InteractiveLaunch<Cli> | Promise<InteractiveLaunch<Cli>>;
  };
};

function resolveBundledClaudeCliPath(): string | undefined {
  try {
    return require.resolve("@anthropic-ai/claude-agent-sdk/cli.js");
  } catch {
    return undefined;
  }
}

export function resolveClaudeInteractiveEntrypoint(
  command: string | undefined,
  platform: NodeJS.Platform = process.platform,
  resolveBundled = resolveBundledClaudeCliPath,
): string | undefined {
  if (!command) return undefined;
  return platform === "win32" && /\.(cmd|bat)$/i.test(command) ? resolveBundled() : command;
}

export function resolvePromptExecutionMode(
  cli: CliName,
  hasOtherTabRun: boolean,
  firstMainRun = false,
): CliExecutionMode {
  return selectCliExecutionMode(cli, { hasOtherTabRun, firstMainRun });
}

export function supportsInteractiveLaunch(cli: CliName): boolean {
  return supportsCliExecutionMode(cli, "interactive");
}

export const PI_VIBE_DELEGATION_UNAVAILABLE_REASON =
  "当前 Pi 命令未匹配受控只读入口。支持 @earendil-works/pi-coding-agent 1.10.0 和 @mariozechner/pi-coding-agent 0.73.1。";

export function resolvePiVibeDelegationEntrypoint(resolvedCommand: string | undefined): string | undefined {
  return readPiDelegationEntrypoint(resolvedCommand)?.entrypoint;
}

export function isInteractiveLaunchCli(cli: CliName, registry: InteractiveLaunchRegistry): cli is InteractiveLaunchCli {
  return Object.prototype.hasOwnProperty.call(registry, cli);
}

export function createInteractiveLaunchStrategies(deps: InteractiveLaunchDeps): InteractiveLaunchRegistry {
  const buildArgs = (cli: "codex" | "claude", input: LaunchInput) => buildCliArgs(cli, {
    thinkingMode: input.thinkingMode,
    model: input.selectedModel,
    imagePaths: input.imagePaths,
    isolateProjectInstructions: input.isolateProjectInstructions,
  });
  return {
    codex: {
      supportsVibeChild: true,
      prepare(input) {
        const args = buildArgs("codex", input);
        const command = getCliCommand("codex");
        return { cli: "codex", command, commandForRunner: command, args };
      },
    },
    claude: {
      supportsVibeChild: true,
      prepare(input) {
        const args = input.isolateProjectInstructions
          ? buildArgs("claude", input)
          : deps.getEffectiveCliArgs("claude", input.selectedModel);
        const command = getCliCommand("claude");
        const resolved = resolveCliCommand(command);
        const commandForRunner = resolved?.command ?? "claude";
        const claudeEntrypoint = (deps.resolveClaudeInteractiveEntrypoint ?? resolveClaudeInteractiveEntrypoint)(commandForRunner);
        return {
          cli: "claude", command, commandForRunner, args, claudeEntrypoint,
          startupLog: {
            resolvedCommand: resolved?.command, resolvedFrom: resolved?.resolvedFrom,
            execPath: process.execPath, entrypoint: claudeEntrypoint,
          },
        };
      },
    },
    grok: {
      supportsVibeChild: Boolean(deps.resolveGrokDelegationLaunch),
      resolveModel: deps.resolveGrokModelForRun,
      async prepare(input) {
        const grokAgentArgs = getGrokAgentArgs();
        let selectedModel = input.selectedModel;
        let isolatedCommand: string | undefined;
        let sandboxProfile: import("../cli/config").GrokSandboxProfile | undefined;
        if (input.vibeChild) {
          if (!deps.resolveGrokDelegationLaunch) throw Object.assign(new Error("Grok 委派没有可核验的原生沙箱入口。"), { code: "PERMISSION_UNAVAILABLE" });
          const resolved = await deps.resolveGrokDelegationLaunch({
            workspaceKey: input.vibeChild.workspaceKey,
            cwd: input.vibeChild.cwd,
            configId: input.vibeChild.configId,
            boundary: input.vibeChild.boundary,
            model: input.selectedModel,
            thinkingMode: input.thinkingMode,
          });
          selectedModel = resolved.model;
          sandboxProfile = resolved.sandboxProfile;
          isolatedCommand = resolved.isolatedCommand;
        }
        const args = buildGrokAgentStdioArgs(grokAgentArgs, selectedModel);
        const command = getGrokCommand();
        return { cli: "grok", command, commandForRunner: command, args, grokAgentArgs, sandboxProfile, ...(isolatedCommand ? { isolatedCommand } : {}) };
      },
    },
    dsh: {
      supportsVibeChild: true,
      async prepare(input) {
        const command = getDshCommand();
        if (!deps.resolveDshModelWireForRun) throw new Error("DSH model wire resolver is not configured.");
        const dshModelWire = await deps.resolveDshModelWireForRun(input.requestedModel, input.vibeChild?.configId);
        const dshLaunch = await (deps.prepareDshInteractiveLaunch ?? prepareDshIsolatedLaunch)({
          sessionKey: input.sessionId && !isLocalSessionId(input.sessionId) ? input.sessionId : input.tabId,
          expectedProfileId: input.vibeChild?.configId,
        });
        const args = [...dshLaunch.agentArgs];
        return { cli: "dsh", command, commandForRunner: command, args, dshModelWire, dshLaunch };
      },
    },
    "kimi-code": {
      async prepare(input) {
        if (!deps.resolveKimiModelWireForRun) throw new Error("Kimi Code model resolver is not configured.");
        const kimiModelWire = await deps.resolveKimiModelWireForRun(input.requestedModel);
        const kimiLaunch = await (deps.prepareKimiInteractiveLaunch ?? prepareKimiInteractiveLaunch)({
          interactiveMode: input.interactiveMode === "department" ? "coding" : input.interactiveMode,
          selectedModel: kimiModelWire,
          thinkingMode: input.thinkingMode,
        });
        const args = [...kimiLaunch.agentArgs];
        const command = getKimiCommand();
        return { cli: "kimi-code", command, commandForRunner: command, args, kimiModelWire, kimiLaunch };
      },
    },
    zcode: {
      supportsVibeChild: Boolean(deps.resolveZcodeDelegationLaunch),
      async prepare(input) {
        if (!deps.resolveZcodeModelWireForRun) throw new Error("ZCode model resolver is not configured.");
        const zcodeModelWire = await deps.resolveZcodeModelWireForRun(input.requestedModel);
        let delegation: import("./zcodeDelegationTrustLaunch").ZcodeDelegationLaunchInput | undefined;
        if (input.vibeChild) {
          if (!deps.resolveZcodeDelegationLaunch) {
            throw Object.assign(new Error("ZCode 委派没有可核验的只读执行入口。"), { code: "PERMISSION_UNAVAILABLE" });
          }
          delegation = await deps.resolveZcodeDelegationLaunch(input.vibeChild);
        }
        const zcodeLaunch = await (deps.prepareZcodeInteractiveLaunch ?? prepareZcodeInteractiveLaunch)({
          interactiveMode: input.interactiveMode,
          selectedModel: zcodeModelWire,
          thinkingMode: input.thinkingMode,
          delegation,
        });
        const args = [...zcodeLaunch.agentArgs];
        const command = getZcodeCommand();
        const commandForRunner = delegation ? (resolveCliCommand(command)?.command ?? command) : command;
        return { cli: "zcode", command, commandForRunner, args, zcodeModelWire, zcodeLaunch };
      },
    },
    pi: {
      supportsVibeChild: Boolean(deps.resolvePiDelegationLaunch && deps.getPiProfileForRun),
      async prepare(input) {
        if (!deps.getPiProfileForRun) throw new Error("Pi profile resolver is not configured.");
        const delegatedCommand = input.vibeChild ? getCliCommand("pi") : undefined;
        let entrypoint: string | undefined;
        if (input.vibeChild) {
          if (!input.vibeChild.configId || input.vibeChild.configId !== input.activeConfigId || input.sessionId
            || !input.piSessionScope || input.piSessionScope.profileId !== input.vibeChild.configId
            || input.piSessionScope.mappedSessionPath) {
            throw Object.assign(new Error("无法确认 Pi 委派的激活档案或独立会话。"), { code: "STALE_OPTIONS" });
          }
          entrypoint = delegatedCommand && input.vibeChild.boundary.kind === "read-only"
            ? deps.resolvePiDelegationLaunch?.({ ...input.vibeChild, cwd: input.piSessionScope.cwd }, delegatedCommand)
            : undefined;
          if (!entrypoint) {
            throw Object.assign(new Error("无法核验 Pi 委派的只读工作区或启动入口。"), { code: "PERMISSION_UNAVAILABLE" });
          }
        }
        const thinking = toPiNativeThinkingLevel(input.thinkingMode);
        const baseProfile = await deps.getPiProfileForRun(input.activeConfigId ?? null);
        const piSession = input.piSessionScope ? await preparePiSession(input.piSessionScope) : null;
        if (input.vibeChild && (piSession?.sessionPath || piSession?.fork)) {
          throw Object.assign(new Error("Pi 委派不能复用已有原生会话。"), { code: "STALE_OPTIONS" });
        }
        const piProfile = {
          ...baseProfile,
          ...(piSession ? { sessionDir: piSession.sessionDir } : {}),
          ...(input.selectedModel ? { model: input.selectedModel } : {}),
          ...(input.explicitThinking && isPiThinkingLevel(thinking) ? { thinking } : {}),
        };
        const args = buildPiRunArgs(piProfile);
        const command = delegatedCommand ?? getCliCommand("pi");
        return { cli: "pi", command, commandForRunner: entrypoint ?? command, args, piProfile, piSession, piEnvOverrides: buildPiRunEnvOverrides(piProfile) };
      },
    },
  };
}
