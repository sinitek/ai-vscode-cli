import { CLI_LIST, CliName } from "./types";

export type CliExecutionMode = "interactive" | "one-shot" | "parallel";

export type CliExecutionPolicy = {
  readonly interactive: boolean;
  readonly automaticContextCompaction: boolean;
  readonly modes: Readonly<Record<CliExecutionMode, boolean>>;
  readonly compactionRequiresInteractiveHost: boolean;
};

/** A stable, machine-readable answer for callers that need to branch on support. */
export type CliExecutionCapability =
  | Readonly<{ supported: true; cli: CliName; mode: CliExecutionMode }>
  | Readonly<{
      supported: false;
      cli: CliName;
      mode: CliExecutionMode;
      reason: "execution-mode-unsupported";
    }>;

export const CLI_EXECUTION_POLICY = {
  codex: {
    interactive: true,
    automaticContextCompaction: true,
    modes: { interactive: true, "one-shot": false, parallel: false },
    compactionRequiresInteractiveHost: true,
  },
  claude: {
    interactive: true,
    automaticContextCompaction: true,
    modes: { interactive: true, "one-shot": false, parallel: false },
    compactionRequiresInteractiveHost: true,
  },
  opencode: {
    interactive: false,
    automaticContextCompaction: true,
    modes: { interactive: false, "one-shot": true, parallel: true },
    compactionRequiresInteractiveHost: true,
  },
  grok: {
    interactive: true,
    automaticContextCompaction: true,
    modes: { interactive: true, "one-shot": false, parallel: false },
    compactionRequiresInteractiveHost: true,
  },
  dsh: {
    interactive: true,
    automaticContextCompaction: false,
    modes: { interactive: true, "one-shot": false, parallel: false },
    compactionRequiresInteractiveHost: true,
  },
  "kimi-code": {
    interactive: true,
    automaticContextCompaction: true,
    modes: { interactive: true, "one-shot": false, parallel: false },
    compactionRequiresInteractiveHost: true,
  },
  zcode: {
    interactive: true,
    automaticContextCompaction: true,
    modes: { interactive: true, "one-shot": false, parallel: false },
    compactionRequiresInteractiveHost: true,
  },
  pi: {
    interactive: true,
    automaticContextCompaction: true,
    modes: { interactive: true, "one-shot": false, parallel: false },
    compactionRequiresInteractiveHost: true,
  },
} satisfies Record<CliName, CliExecutionPolicy>;

export function isInteractiveCli(cli: CliName): boolean {
  return CLI_EXECUTION_POLICY[cli].interactive;
}

export function isAutomaticContextCompactionCandidate(cli: string): cli is CliName {
  return (CLI_LIST as readonly string[]).includes(cli)
    && CLI_EXECUTION_POLICY[cli as CliName].automaticContextCompaction;
}

export function supportsCliExecutionMode(cli: CliName, mode: CliExecutionMode): boolean {
  return CLI_EXECUTION_POLICY[cli].modes[mode];
}

export function getCliExecutionCapability(cli: CliName, mode: CliExecutionMode): CliExecutionCapability {
  return supportsCliExecutionMode(cli, mode)
    ? { supported: true, cli, mode }
    : { supported: false, cli, mode, reason: "execution-mode-unsupported" };
}

export function canHostContextCompaction(cli: CliName, interactiveHostAvailable: boolean): boolean {
  const policy = CLI_EXECUTION_POLICY[cli];
  return policy.automaticContextCompaction
    && (!policy.compactionRequiresInteractiveHost || interactiveHostAvailable);
}

export function selectCliExecutionMode(
  cli: CliName,
  options: { readonly hasOtherTabRun: boolean; readonly firstMainRun: boolean }
): CliExecutionMode {
  const preferredMode: CliExecutionMode = isInteractiveCli(cli)
    ? "interactive"
    : options.hasOtherTabRun ? "parallel" : "one-shot";
  if (options.firstMainRun) {
    if (!isInteractiveCli(cli)) {
      throw Object.assign(new Error(`First main run requires interactive execution: ${cli}`), {
        code: "CLI_CAPABILITY_UNSUPPORTED",
        capability: getCliExecutionCapability(cli, "interactive"),
      });
    }
    return "interactive";
  }
  const capability = getCliExecutionCapability(cli, preferredMode);
  if (!capability.supported) {
    throw Object.assign(new Error(`Unsupported ${preferredMode} execution mode: ${cli}`), {
      code: "CLI_CAPABILITY_UNSUPPORTED",
      capability,
    });
  }
  return preferredMode;
}
