import { buildZcodeLaunchArgs } from "../interactive/zcodeAppServerProtocol";
import { getCliArgs, getThinkingArgs, readExplicitDshPatchArgs, readExplicitKimiAcpArgs } from "./config";
import { applyModelArg } from "./modelArgs";
import type { CliName, ThinkingMode } from "./types";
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
  applyIsolation: (args: readonly string[]) => string[];
  applyBeforePrompt: (args: readonly string[], options: CliRunArgOptions) => string[];
  appendPrompt: (args: readonly string[], options: CliRunArgOptions, prompt: string) => string[];
};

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
    applyIsolation(args) {
      return readExplicitDshPatchArgs(args);
    },
    applyBeforePrompt(args) {
      return readExplicitDshPatchArgs(args);
    },
    appendPrompt(args, _options, prompt) {
      if (prompt.trim()) {
        throw new Error("DSH one-shot prompt arguments are outside the verified ACP launch contract.");
      }
      return readExplicitDshPatchArgs(args);
    },
  };
}

function createZcodeRunArgStrategy(): CliRunArgStrategy {
  return {
    includeThinkingArgs: false,
    applyIsolation(args) {
      return buildZcodeLaunchArgs(args);
    },
    applyBeforePrompt(args) {
      return buildZcodeLaunchArgs(args);
    },
    appendPrompt(args, _options, prompt) {
      if (prompt.trim()) {
        throw new Error("ZCode one-shot prompt arguments are outside the verified app-server contract.");
      }
      return buildZcodeLaunchArgs(args);
    },
  };
}

function createPiRunArgStrategy(): CliRunArgStrategy {
  return {
    includeThinkingArgs: false,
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
    applyIsolation(args) {
      return readExplicitKimiAcpArgs(args);
    },
    applyBeforePrompt(args) {
      return readExplicitKimiAcpArgs(args);
    },
    appendPrompt(args, _options, prompt) {
      if (prompt.trim()) {
        throw new Error("Kimi Code one-shot prompt arguments are outside the verified ACP launch contract.");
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
