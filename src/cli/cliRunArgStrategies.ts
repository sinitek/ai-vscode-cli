import { buildZcodeLaunchArgs } from "../interactive/zcodeAppServerProtocol";
import { getCliArgs, getThinkingArgs, readExplicitDshPatchArgs, readExplicitKimiAcpArgs } from "./config";
import { applyModelArg } from "./modelArgs";
import type { CliCapabilityResult, CliName, ThinkingMode } from "./types";
import { buildClaudePrompt } from "./claudeToolPolicy";
import { buildOpenCodeRunArgs } from "./openCodeRunArgs";
import { buildPiRunArgs, type ResolvedPiProfile } from "../config/piConfig";

/**
 * Fields the platform strategies read. Spawn and overlay fields stay out of this type.
 */
export type CliRunArgOptions = {
  thinkingMode?: ThinkingMode;
  isolateProjectInstructions?: boolean;
  openCodeVariant?: string | null;
  model?: string | null;
  openCodeConfigContent?: string | null;
  imagePaths?: readonly unknown[];
  sessionId?: string | null;
  openCodeServerUrl?: string;
  piProfile?: ResolvedPiProfile;
};

/**
 * Existing buildCliArgs callers pass these on the same object literal.
 * Strategies do not read them.
 */
type CliRunArgBuildOptions = CliRunArgOptions & {
  baseArgs?: readonly string[];
  openCodeSmallModel?: string | null;
  openCodeSmallVariant?: string | null;
  envOverrides?: Record<string, string>;
  cwd?: string;
  processLabel?: string;
};

export type CliRunArgStrategy = {
  readonly includeThinkingArgs: boolean;
  readonly promptArgument: CliRunArgPromptCapability;
  applyIsolation: (args: readonly string[]) => string[];
  applyBeforePrompt: (args: readonly string[], options: CliRunArgOptions) => string[];
  appendPrompt: (args: readonly string[], options: CliRunArgOptions, prompt: string) => string[];
};

type DistributiveOmit<T, Key extends PropertyKey> = T extends unknown ? Omit<T, Key> : never;

export type CliRunArgPromptCapability = DistributiveOmit<CliCapabilityResult<CliName, "prompt-argument">, "cli">;

export type CliRunArgCapabilityResult = CliCapabilityResult<CliName, "prompt-argument">;

export type UnsupportedCliRunArgError = Error & Readonly<{
  code: "CLI_CAPABILITY_UNSUPPORTED";
  capability: Extract<CliRunArgCapabilityResult, { supported: false }>;
}>;

export function createUnsupportedCliRunArgError(
  capability: CliRunArgCapabilityResult,
): UnsupportedCliRunArgError {
  if (capability.supported) {
    throw new Error(`Cannot create an unsupported capability error for supported CLI ${capability.cli}.`);
  }
  return Object.assign(new Error(capability.reason), {
    name: "UnsupportedCliRunArgError",
    code: "CLI_CAPABILITY_UNSUPPORTED" as const,
    capability,
  });
}

export function isUnsupportedCliRunArgError(error: unknown): error is UnsupportedCliRunArgError {
  if (!(error instanceof Error) || !("capability" in error) || !("code" in error)) return false;
  const capability = (error as { capability?: unknown }).capability;
  return (error as { code?: unknown }).code === "CLI_CAPABILITY_UNSUPPORTED"
    && typeof capability === "object" && capability !== null
    && (capability as { supported?: unknown }).supported === false;
}

const PROMPT_ARGUMENT_SUPPORTED: CliRunArgPromptCapability = {
  supported: true,
  feature: "prompt-argument",
};

function promptArgumentUnsupported(reason: string): CliRunArgPromptCapability {
  return { supported: false, feature: "prompt-argument", reason };
}

function copyArgs(args: readonly string[]): string[] {
  return [...args];
}

function copyWithFlag(args: readonly string[], flag: string): string[] {
  return args.includes(flag) ? [...args] : [...args, flag];
}

function appendPromptOnly(args: readonly string[], prompt: string): string[] {
  return [...args, prompt];
}

function applyCodexBeforePrompt(args: readonly string[], options: CliRunArgOptions): string[] {
  const withSkip = args.includes("--skip-git-repo-check")
    ? [...args]
    : [...args, "--skip-git-repo-check"];
  if (!Array.isArray(options.imagePaths) || options.imagePaths.length === 0) {
    return withSkip;
  }
  const normalizedImagePaths = options.imagePaths
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
  if (normalizedImagePaths.length === 0) {
    return withSkip;
  }
  return [
    ...withSkip,
    ...normalizedImagePaths.flatMap((imagePath) => ["--image", imagePath]),
  ];
}

export function applyOpenCodeVariantArg(
  args: readonly string[],
  variant: string | null | undefined,
): string[] {
  const normalizedVariant = typeof variant === "string" ? variant.trim() : "";
  const hasExplicitVariant = args.some((arg) => arg === "--variant" || arg.startsWith("--variant="));
  if (!normalizedVariant || hasExplicitVariant) {
    return [...args];
  }
  return [...args, "--variant", normalizedVariant];
}

function applyOpenCodeAutoArg(args: readonly string[]): string[] {
  const normalizedArgs = args.filter((arg) => arg !== "--auto");
  const insertIndex = normalizedArgs[0] === "run" ? 1 : 0;
  return [
    ...normalizedArgs.slice(0, insertIndex),
    "--auto",
    ...normalizedArgs.slice(insertIndex),
  ];
}

export { buildOpenCodeRunArgs } from "./openCodeRunArgs";

function createCodexRunArgStrategy(): CliRunArgStrategy {
  return {
    includeThinkingArgs: true,
    promptArgument: PROMPT_ARGUMENT_SUPPORTED,
    applyIsolation(args) {
      return copyWithFlag(args, "--ignore-rules");
    },
    applyBeforePrompt(args, options) {
      return applyCodexBeforePrompt(args, options);
    },
    appendPrompt(args, _options, prompt) {
      return appendPromptOnly(args, prompt);
    },
  };
}

function createClaudeRunArgStrategy(): CliRunArgStrategy {
  return {
    includeThinkingArgs: true,
    promptArgument: PROMPT_ARGUMENT_SUPPORTED,
    applyIsolation(args) {
      return copyWithFlag(args, "--safe-mode");
    },
    applyBeforePrompt(args) {
      return copyArgs(args);
    },
    appendPrompt(args, _options, prompt) {
      return appendPromptOnly(args, buildClaudePrompt(prompt));
    },
  };
}

function createGrokRunArgStrategy(): CliRunArgStrategy {
  return {
    includeThinkingArgs: true,
    promptArgument: PROMPT_ARGUMENT_SUPPORTED,
    applyIsolation(args) {
      return copyWithFlag(args, "--pure");
    },
    applyBeforePrompt(args) {
      return copyArgs(args);
    },
    appendPrompt(args, _options, prompt) {
      return appendPromptOnly(args, prompt);
    },
  };
}

function createOpenCodeRunArgStrategy(): CliRunArgStrategy {
  return {
    includeThinkingArgs: false,
    promptArgument: PROMPT_ARGUMENT_SUPPORTED,
    applyIsolation(args) {
      return copyWithFlag(args, "--pure");
    },
    applyBeforePrompt(args, options) {
      return applyOpenCodeAutoArg(applyOpenCodeVariantArg(args, options.openCodeVariant));
    },
    appendPrompt(args, options, prompt) {
      return buildOpenCodeRunArgs(args, options.sessionId ?? null, prompt, options.openCodeServerUrl);
    },
  };
}

function createDshRunArgStrategy(): CliRunArgStrategy {
  return {
    includeThinkingArgs: false,
    promptArgument: promptArgumentUnsupported("DSH one-shot prompt arguments are outside the verified ACP launch contract."),
    applyIsolation(args) {
      return readExplicitDshPatchArgs(args);
    },
    applyBeforePrompt(args) {
      return readExplicitDshPatchArgs(args);
    },
    appendPrompt(args, _options, prompt) {
      if (prompt.trim()) {
        throw createUnsupportedCliRunArgError(getCliRunArgCapability("dsh", "prompt-argument"));
      }
      return readExplicitDshPatchArgs(args);
    },
  };
}

function createZcodeRunArgStrategy(): CliRunArgStrategy {
  return {
    includeThinkingArgs: false,
    promptArgument: promptArgumentUnsupported("ZCode one-shot prompt arguments are outside the verified app-server contract."),
    applyIsolation(args) {
      return buildZcodeLaunchArgs(args);
    },
    applyBeforePrompt(args) {
      return buildZcodeLaunchArgs(args);
    },
    appendPrompt(args, _options, prompt) {
      if (prompt.trim()) {
        throw createUnsupportedCliRunArgError(getCliRunArgCapability("zcode", "prompt-argument"));
      }
      return buildZcodeLaunchArgs(args);
    },
  };
}

function createPiRunArgStrategy(): CliRunArgStrategy {
  return {
    includeThinkingArgs: false,
    promptArgument: PROMPT_ARGUMENT_SUPPORTED,
    applyIsolation(args) {
      return copyArgs(args);
    },
    applyBeforePrompt(args, options) {
      return options.piProfile ? [...args, ...buildPiRunArgs(options.piProfile)] : copyArgs(args);
    },
    appendPrompt(args, _options, prompt) {
      return appendPromptOnly(args, prompt);
    },
  };
}

function createKimiCodeRunArgStrategy(): CliRunArgStrategy {
  return {
    includeThinkingArgs: false,
    promptArgument: promptArgumentUnsupported("Kimi Code one-shot prompt arguments are outside the verified ACP launch contract."),
    applyIsolation(args) {
      return readExplicitKimiAcpArgs(args);
    },
    applyBeforePrompt(args) {
      return readExplicitKimiAcpArgs(args);
    },
    appendPrompt(args, _options, prompt) {
      if (prompt.trim()) {
        throw createUnsupportedCliRunArgError(getCliRunArgCapability("kimi-code", "prompt-argument"));
      }
      return readExplicitKimiAcpArgs(args);
    },
  };
}

export function createCliRunArgStrategies(): Record<CliName, CliRunArgStrategy> {
  return {
    claude: createClaudeRunArgStrategy(),
    codex: createCodexRunArgStrategy(),
    opencode: createOpenCodeRunArgStrategy(),
    grok: createGrokRunArgStrategy(),
    dsh: createDshRunArgStrategy(),
    "kimi-code": createKimiCodeRunArgStrategy(),
    zcode: createZcodeRunArgStrategy(),
    pi: createPiRunArgStrategy(),
  };
}

/** Returns the strategy's prompt delivery support without attempting to launch a CLI. */
export function getCliRunArgCapability(cli: CliName, feature: "prompt-argument"): CliRunArgCapabilityResult {
  const capability = createCliRunArgStrategies()[cli].promptArgument;
  return capability.supported
    ? { supported: true, cli, feature }
    : { supported: false, cli, feature, reason: capability.reason };
}

export function buildCliArgs(
  cli: CliName,
  options: CliRunArgBuildOptions = {},
  prompt?: string,
): string[] {
  const strategy = createCliRunArgStrategies()[cli];
  const baseArgs = options.baseArgs ?? getCliArgs(cli);
  const thinkingArgs = strategy.includeThinkingArgs && options.thinkingMode
    ? getThinkingArgs(cli, options.thinkingMode)
    : [];
  let shared = applyModelArg(cli, [...baseArgs, ...thinkingArgs], options.model, {
    openCodeConfigContent: options.openCodeConfigContent,
  });
  if (options.isolateProjectInstructions) {
    shared = strategy.applyIsolation(shared);
  }
  shared = strategy.applyBeforePrompt(shared, options);
  if (prompt === undefined || prompt === "") {
    return shared;
  }
  return strategy.appendPrompt(shared, options, prompt);
}
