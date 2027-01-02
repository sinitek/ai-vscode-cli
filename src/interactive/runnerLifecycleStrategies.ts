import { normalizeCodexRunSelection, type CodexRunSelection } from "./codexThreadSelection";
import { ClaudeInteractiveRunner } from "./claudeRunner";
import { CodexInteractiveRunner } from "./codexRunner";
import { DshInteractiveRunner } from "./dshRunner";
import { KimiInteractiveRunner } from "./kimiRunner";
import { ZcodeInteractiveRunner } from "./zcodeRunner";
import { GrokInteractiveRunner } from "./grokRunner";
import { PiInteractiveRunner } from "./piRunner";
import type { CliName } from "../cli/types";
import type {
  CodexRunnerEntry,
  DshRunnerCreateOptions,
  DshRunnerEntry,
  InteractiveRunnerLifecycleCapability,
  InteractiveRunnerCli,
  RunnerEntry,
  RunnerRelease,
  PiRunnerCreateOptions,
  RunnerLifecycleStrategy,
  RunnerSetOptions,
  SetRunnerMetadataInput,
  StrategyForCli,
  StrategyRegistry,
} from "./runnerLifecycleTypes";

type CodexRunnerLifecycleStrategy = StrategyForCli<"codex"> & {
  readSelection(entry: CodexRunnerEntry): CodexRunSelection;
};

function copyArgs(args: readonly string[]): string[] {
  return [...args];
}

function sameOrUnspecified(existingValue: string | undefined, nextValue: string | undefined): boolean {
  return existingValue === nextValue || existingValue === undefined || existingValue === "";
}

function emptyGrokSessionError(): Error {
  return Object.assign(new Error("empty grok session"), { reason: "empty" });
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export const codexRunnerLifecycleStrategy: CodexRunnerLifecycleStrategy = {
  cli: "codex",
  prepare(options) {
    return {
      sessionId: options.sessionId,
      options,
      selection: normalizeCodexRunSelection({
        configId: options.configId,
        model: options.model,
      }),
    };
  },
  canReuse(entry, prepared) {
    return entry.command === prepared.options.command
      && entry.cwd === prepared.options.cwd
      && entry.configId === prepared.selection.configId;
  },
  applyReuse(entry, prepared) {
    entry.thinkingMode = prepared.options.thinkingMode;
    entry.interactiveMode = prepared.options.interactiveMode;
    entry.model = prepared.selection.model;
    entry.args = copyArgs(prepared.options.args);
    entry.runner.updateOptions({
      command: prepared.options.command,
      args: prepared.options.args,
      cwd: prepared.options.cwd,
      thinkingMode: prepared.options.thinkingMode,
      interactiveMode: prepared.options.interactiveMode,
      model: prepared.selection.model,
      threadId: prepared.options.threadId,
      configFingerprint: prepared.options.configFingerprint,
    });
  },
  createRunner(prepared) {
    return new CodexInteractiveRunner({
      command: prepared.options.command,
      args: prepared.options.args,
      cwd: prepared.options.cwd,
      thinkingMode: prepared.options.thinkingMode,
      interactiveMode: prepared.options.interactiveMode,
      model: prepared.selection.model,
      threadId: prepared.options.threadId,
      configFingerprint: prepared.options.configFingerprint,
    });
  },
  createRegistration(prepared, runner) {
    return {
      cli: "codex",
      sessionId: prepared.sessionId,
      runner,
      thinkingMode: prepared.options.thinkingMode,
      interactiveMode: prepared.options.interactiveMode,
      model: prepared.selection.model,
      configId: prepared.selection.configId,
      command: prepared.options.command,
      args: copyArgs(prepared.options.args),
      cwd: prepared.options.cwd,
    };
  },
  applySetMetadata(entry, input) {
    const selection = normalizeCodexRunSelection({
      configId: input.options.configId,
      model: input.model,
    });
    entry.sessionId = input.sessionId;
    entry.thinkingMode = input.thinkingMode;
    entry.interactiveMode = input.interactiveMode;
    entry.model = selection.model;
    entry.configId = selection.configId;
    entry.command = input.options.command;
    entry.args = copyArgs(input.options.args ?? []);
    entry.cwd = input.options.cwd;
  },
  createSetRegistration(input) {
    const selection = normalizeCodexRunSelection({
      configId: input.options.configId,
      model: input.model,
    });
    return {
      cli: "codex",
      sessionId: input.sessionId,
      runner: input.runner,
      thinkingMode: input.thinkingMode,
      interactiveMode: input.interactiveMode,
      model: selection.model,
      configId: selection.configId,
      command: input.options.command,
      args: copyArgs(input.options.args ?? []),
      cwd: input.options.cwd,
    };
  },
  readSelection(entry) {
    return normalizeCodexRunSelection({
      configId: entry.configId,
      model: entry.model,
    });
  },
  stop(runner) {
    runner.stopAndRebuild();
  },
};

export const claudeRunnerLifecycleStrategy: StrategyForCli<"claude"> = {
  cli: "claude",
  prepare(options) {
    return {
      sessionId: options.sessionId,
      options,
    };
  },
  canReuse(entry, prepared) {
    if (entry.runner.isDisposed()) {
      return false;
    }
    const isolateProjectInstructions = prepared.options.isolateProjectInstructions === true;
    return entry.thinkingMode === prepared.options.thinkingMode
      && entry.interactiveMode === prepared.options.interactiveMode
      && entry.model === prepared.options.model
      && entry.isolateProjectInstructions === isolateProjectInstructions
      && sameOrUnspecified(entry.command, prepared.options.command)
      && sameOrUnspecified(entry.cwd, prepared.options.cwd)
      && sameOrUnspecified(entry.entrypoint, prepared.options.entrypoint);
  },
  applyReuse(entry, prepared) {
    const runnerSessionId = entry.runner.getSessionId();
    const expectedSessionId = runnerSessionId || prepared.options.mappedSessionId;
    if (expectedSessionId && runnerSessionId !== expectedSessionId) {
      entry.runner.updateSessionId(expectedSessionId);
    }
    entry.thinkingMode = prepared.options.thinkingMode;
    entry.interactiveMode = prepared.options.interactiveMode;
    entry.model = prepared.options.model;
    entry.command = prepared.options.command;
    entry.args = copyArgs(prepared.options.args);
    entry.cwd = prepared.options.cwd;
    entry.entrypoint = prepared.options.entrypoint;
    entry.isolateProjectInstructions = prepared.options.isolateProjectInstructions === true;
  },
  createRunner(prepared) {
    return new ClaudeInteractiveRunner({
      command: prepared.options.command,
      args: prepared.options.args,
      cwd: prepared.options.cwd,
      thinkingMode: prepared.options.thinkingMode,
      interactiveMode: prepared.options.interactiveMode,
      model: prepared.options.model,
      entrypoint: prepared.options.entrypoint,
      sessionId: prepared.options.mappedSessionId,
      isolateProjectInstructions: prepared.options.isolateProjectInstructions,
    });
  },
  createRegistration(prepared, runner) {
    return {
      cli: "claude",
      sessionId: prepared.sessionId,
      runner,
      thinkingMode: prepared.options.thinkingMode,
      interactiveMode: prepared.options.interactiveMode,
      model: prepared.options.model,
      command: prepared.options.command,
      args: copyArgs(prepared.options.args),
      cwd: prepared.options.cwd,
      entrypoint: prepared.options.entrypoint,
      isolateProjectInstructions: prepared.options.isolateProjectInstructions === true,
    };
  },
  applySetMetadata(entry, input) {
    entry.sessionId = input.sessionId;
    entry.thinkingMode = input.thinkingMode;
    entry.interactiveMode = input.interactiveMode;
    entry.model = input.model;
    if (typeof input.options.command === "string") {
      entry.command = input.options.command;
    }
    if (input.options.args) {
      entry.args = copyArgs(input.options.args);
    }
    if (input.options.cwd !== undefined) {
      entry.cwd = input.options.cwd;
    }
    if (input.options.entrypoint !== undefined) {
      entry.entrypoint = input.options.entrypoint;
    }
    if (input.options.isolateProjectInstructions !== undefined) {
      entry.isolateProjectInstructions = input.options.isolateProjectInstructions;
    }
  },
  createSetRegistration(input) {
    return {
      cli: "claude",
      sessionId: input.sessionId,
      runner: input.runner,
      thinkingMode: input.thinkingMode,
      interactiveMode: input.interactiveMode,
      model: input.model,
      command: input.options.command ?? "",
      args: copyArgs(input.options.args ?? []),
      cwd: input.options.cwd,
      entrypoint: input.options.entrypoint,
      isolateProjectInstructions: input.options.isolateProjectInstructions === true,
    };
  },
  stop(runner) {
    runner.stopAndRebuild();
  },
};

export const grokRunnerLifecycleStrategy: StrategyForCli<"grok"> = {
  cli: "grok",
  prepare(options) {
    const sessionId = options.sessionId.trim();
    if (!sessionId) {
      throw emptyGrokSessionError();
    }
    return {
      sessionId,
      options: { ...options, sessionId },
    };
  },
  canReuse(entry, prepared) {
    return entry.runner.isReusable()
      && entry.thinkingMode === prepared.options.thinkingMode
      && entry.interactiveMode === prepared.options.interactiveMode
      && entry.model === prepared.options.model
      && entry.command === prepared.options.command
      && entry.cwd === prepared.options.cwd;
  },
  applyReuse(entry, prepared) {
    entry.thinkingMode = prepared.options.thinkingMode;
    entry.interactiveMode = prepared.options.interactiveMode;
    entry.model = prepared.options.model;
    entry.command = prepared.options.command;
    entry.args = copyArgs(prepared.options.agentArgs);
    entry.cwd = prepared.options.cwd;
  },
  createRunner(prepared) {
    return new GrokInteractiveRunner({
      command: prepared.options.command,
      agentArgs: prepared.options.agentArgs,
      cwd: prepared.options.cwd,
      thinkingMode: prepared.options.thinkingMode,
      model: prepared.options.model,
      localSessionId: prepared.options.localSessionId ?? null,
    });
  },
  createRegistration(prepared, runner) {
    return {
      cli: "grok",
      sessionId: prepared.sessionId,
      runner,
      thinkingMode: prepared.options.thinkingMode,
      interactiveMode: prepared.options.interactiveMode,
      model: prepared.options.model,
      command: prepared.options.command,
      args: copyArgs(prepared.options.agentArgs),
      cwd: prepared.options.cwd,
    };
  },
  applySetMetadata(entry, input) {
    entry.sessionId = input.sessionId;
    entry.configId = input.options.configId;
    entry.thinkingMode = input.thinkingMode;
    entry.interactiveMode = input.interactiveMode;
    entry.model = input.model;
    if (typeof input.options.command === "string") {
      entry.command = input.options.command;
    }
    if (input.options.args) {
      entry.args = copyArgs(input.options.args);
    }
    if (input.options.cwd !== undefined) {
      entry.cwd = input.options.cwd;
    }
  },
  createSetRegistration(input) {
    return {
      cli: "grok",
      sessionId: input.sessionId,
      configId: input.options.configId,
      runner: input.runner,
      thinkingMode: input.thinkingMode,
      interactiveMode: input.interactiveMode,
      model: input.model,
      command: input.options.command ?? "",
      args: copyArgs(input.options.args ?? []),
      cwd: input.options.cwd,
    };
  },
  stop(runner) {
    runner.cancelTurn();
  },
};

type LocalRunnerMetadata = Pick<DshRunnerEntry,
  "thinkingMode" | "interactiveMode" | "model" | "command" | "args" | "cwd" | "localSessionId" | "env">;
type LocalRunnerSelection = Pick<LocalRunnerMetadata, "thinkingMode" | "interactiveMode" | "model">;

function prepareLocalRunner<TOptions extends Pick<DshRunnerCreateOptions, "sessionId" | "agentArgs" | "localSessionId">>(
  cli: "dsh" | "kimi-code" | "zcode",
  options: TOptions,
): { sessionId: string; options: TOptions } {
  const sessionId = options.sessionId.trim();
  if (!sessionId) {
    throw Object.assign(new Error(`empty ${cli} session`), { reason: "empty" });
  }
  return {
    sessionId,
    options: {
      ...options,
      sessionId,
      agentArgs: copyArgs(options.agentArgs),
      localSessionId: options.localSessionId ?? null,
    },
  };
}

function createLocalRunnerMetadata(
  { thinkingMode, interactiveMode, model }: LocalRunnerSelection,
  { command, args, cwd, localSessionId, env }: RunnerSetOptions,
): LocalRunnerMetadata {
  return {
    thinkingMode,
    interactiveMode,
    model,
    command: command ?? "",
    args: copyArgs(args ?? []),
    cwd,
    localSessionId: localSessionId ?? null,
    env,
  };
}

function createPreparedLocalRunnerMetadata(options: DshRunnerCreateOptions): LocalRunnerMetadata {
  return createLocalRunnerMetadata(options, { ...options, args: options.agentArgs });
}

function applyLocalRunnerSetMetadata(
  entry: LocalRunnerMetadata & { sessionId: string },
  { sessionId, thinkingMode, interactiveMode, model, options }: Omit<SetRunnerMetadataInput<unknown>, "runner">,
): void {
  entry.sessionId = sessionId;
  entry.thinkingMode = thinkingMode;
  entry.interactiveMode = interactiveMode;
  entry.model = model;
  if (typeof options.command === "string") {
    entry.command = options.command;
  }
  if (options.args) {
    entry.args = copyArgs(options.args);
  }
  if (options.cwd !== undefined) {
    entry.cwd = options.cwd;
  }
  if (options.localSessionId !== undefined) {
    entry.localSessionId = options.localSessionId;
  }
  if (options.env) {
    entry.env = options.env;
  }
}

export const dshRunnerLifecycleStrategy: StrategyForCli<"dsh"> = {
  cli: "dsh",
  prepare(options) {
    return prepareLocalRunner("dsh", options);
  },
  canReuse(entry, prepared) {
    return entry.runner.isReusable()
      && entry.command === prepared.options.command
      && entry.cwd === prepared.options.cwd
      && entry.interactiveMode === prepared.options.interactiveMode
      && entry.localSessionId === (prepared.options.localSessionId ?? null)
      && (entry.env?.DSH_HOME ?? "") === (prepared.options.env?.DSH_HOME ?? "")
      && sameStringList(entry.args, prepared.options.agentArgs);
  },
  applyReuse(entry, prepared) {
    Object.assign(entry, createPreparedLocalRunnerMetadata(prepared.options));
  },
  createRunner(prepared) {
    return new DshInteractiveRunner({
      command: prepared.options.command,
      agentArgs: prepared.options.agentArgs,
      cwd: prepared.options.cwd,
      thinkingMode: prepared.options.thinkingMode,
      model: prepared.options.model,
      localSessionId: prepared.options.localSessionId ?? null,
      env: prepared.options.env,
      loopPeerMcp: prepared.options.loopPeerMcp,
    });
  },
  createRegistration(prepared, runner) {
    return {
      cli: "dsh",
      sessionId: prepared.sessionId,
      runner,
      ...createPreparedLocalRunnerMetadata(prepared.options),
    };
  },
  applySetMetadata(entry, input) {
    applyLocalRunnerSetMetadata(entry, input);
  },
  createSetRegistration(input) {
    return {
      cli: "dsh",
      sessionId: input.sessionId,
      runner: input.runner,
      ...createLocalRunnerMetadata(input, input.options),
    };
  },
  stop(runner) {
    runner.cancelTurn();
  },
};

export const kimiCodeRunnerLifecycleStrategy: StrategyForCli<"kimi-code"> = {
  cli: "kimi-code",
  prepare(options) {
    return prepareLocalRunner("kimi-code", options);
  },
  canReuse(entry, prepared) {
    return entry.runner.isReusable()
      && entry.command === prepared.options.command
      && entry.cwd === prepared.options.cwd
      && entry.interactiveMode === prepared.options.interactiveMode
      && entry.localSessionId === (prepared.options.localSessionId ?? null)
      && (entry.env?.KIMI_CODE_HOME ?? "") === (prepared.options.env?.KIMI_CODE_HOME ?? "")
      && sameStringList(entry.args, prepared.options.agentArgs);
  },
  applyReuse(entry, prepared) {
    Object.assign(entry, createPreparedLocalRunnerMetadata(prepared.options));
  },
  createRunner(prepared) {
    return new KimiInteractiveRunner({
      command: prepared.options.command,
      agentArgs: prepared.options.agentArgs,
      cwd: prepared.options.cwd,
      thinkingMode: prepared.options.thinkingValue ?? null,
      modeId: prepared.options.modeId ?? null,
      model: prepared.options.model,
      localSessionId: prepared.options.localSessionId ?? null,
      env: prepared.options.env,
    });
  },
  createRegistration(prepared, runner) {
    return {
      cli: "kimi-code",
      sessionId: prepared.sessionId,
      runner,
      ...createPreparedLocalRunnerMetadata(prepared.options),
    };
  },
  applySetMetadata(entry, input) {
    applyLocalRunnerSetMetadata(entry, input);
  },
  createSetRegistration(input) {
    return {
      cli: "kimi-code",
      sessionId: input.sessionId,
      runner: input.runner,
      ...createLocalRunnerMetadata(input, input.options),
    };
  },
  stop(runner) {
    runner.cancelTurn();
  },
};

export const zcodeRunnerLifecycleStrategy: StrategyForCli<"zcode"> = {
  cli: "zcode",
  prepare(options) {
    return prepareLocalRunner("zcode", options);
  },
  canReuse(entry, prepared) {
    return entry.runner.isReusable()
      && entry.command === prepared.options.command
      && entry.cwd === prepared.options.cwd
      && entry.interactiveMode === prepared.options.interactiveMode
      && entry.localSessionId === (prepared.options.localSessionId ?? null)
      && sameStringList(entry.args, prepared.options.agentArgs);
  },
  applyReuse(entry, prepared) {
    Object.assign(entry, createPreparedLocalRunnerMetadata(prepared.options));
  },
  createRunner(prepared) {
    return new ZcodeInteractiveRunner({
      command: prepared.options.command,
      agentArgs: prepared.options.agentArgs,
      cwd: prepared.options.cwd,
      thinkingMode: prepared.options.thinkingValue ?? null,
      modeId: prepared.options.modeId ?? null,
      model: prepared.options.model,
      localSessionId: prepared.options.localSessionId ?? null,
      env: prepared.options.env,
    });
  },
  createRegistration(prepared, runner) {
    return {
      cli: "zcode",
      sessionId: prepared.sessionId,
      runner,
      ...createPreparedLocalRunnerMetadata(prepared.options),
    };
  },
  applySetMetadata(entry, input) {
    applyLocalRunnerSetMetadata(entry, input);
  },
  createSetRegistration(input) {
    return {
      cli: "zcode",
      sessionId: input.sessionId,
      runner: input.runner,
      ...createLocalRunnerMetadata(input, input.options),
    };
  },
  stop(runner) {
    runner.cancelTurn();
  },
};

export const piRunnerLifecycleStrategy: StrategyForCli<"pi"> = {
  cli: "pi",
  prepare(options) {
    const sessionId = options.sessionId.trim();
    if (!sessionId) throw Object.assign(new Error("empty pi session"), { reason: "empty" });
    return { sessionId, options: { ...options, sessionId, args: copyArgs(options.args), sessionPath: options.sessionPath ?? null } };
  },
  canReuse(entry, prepared) {
    return entry.command === prepared.options.command && entry.cwd === prepared.options.cwd
      && entry.sessionPath === (prepared.options.sessionPath ?? null)
      && entry.vibeReadOnlyWorkspaceRoot === prepared.options.vibeReadOnlyWorkspaceRoot
      && entry.configFingerprint === prepared.options.configFingerprint
      && (entry.env?.PI_CODING_AGENT_DIR ?? "") === (prepared.options.env?.PI_CODING_AGENT_DIR ?? "")
      && sameStringList(entry.args, prepared.options.args)
      && entry.runner.status.kind !== "failed" && entry.runner.status.kind !== "disposed";
  },
  applyReuse(entry, prepared) {
    Object.assign(entry, { command: prepared.options.command, args: copyArgs(prepared.options.args), cwd: prepared.options.cwd,
      sessionPath: prepared.options.sessionPath ?? null, configFingerprint: prepared.options.configFingerprint,
      vibeReadOnlyWorkspaceRoot: prepared.options.vibeReadOnlyWorkspaceRoot,
      thinkingMode: prepared.options.thinkingMode,
      interactiveMode: prepared.options.interactiveMode, model: prepared.options.model, env: prepared.options.env });
  },
  createRunner(prepared) {
    return new PiInteractiveRunner({ command: prepared.options.command, args: prepared.options.args, cwd: prepared.options.cwd,
      sessionPath: prepared.options.sessionPath, vibeReadOnlyWorkspaceRoot: prepared.options.vibeReadOnlyWorkspaceRoot,
      env: prepared.options.env, loopPeerPi: prepared.options.loopPeerPi });
  },
  createRegistration(prepared, runner) {
    return { cli: "pi", sessionId: prepared.sessionId, runner, thinkingMode: prepared.options.thinkingMode,
      interactiveMode: prepared.options.interactiveMode, model: prepared.options.model, command: prepared.options.command,
      args: copyArgs(prepared.options.args), cwd: prepared.options.cwd, sessionPath: prepared.options.sessionPath ?? null,
      vibeReadOnlyWorkspaceRoot: prepared.options.vibeReadOnlyWorkspaceRoot,
      configFingerprint: prepared.options.configFingerprint, env: prepared.options.env };
  },
  applySetMetadata(entry, input) {
    entry.sessionId = input.sessionId;
    entry.thinkingMode = input.thinkingMode;
    entry.interactiveMode = input.interactiveMode;
    entry.model = input.model;
    entry.env = input.options.env;
    if (input.options.args !== undefined) entry.args = copyArgs(input.options.args);
    if (input.options.localSessionId !== undefined) entry.sessionPath = input.options.localSessionId;
  },
  createSetRegistration(input) { return { cli: "pi", sessionId: input.sessionId, runner: input.runner,
    thinkingMode: input.thinkingMode, interactiveMode: input.interactiveMode, model: input.model,
    command: input.options.command ?? "", args: copyArgs(input.options.args ?? []), cwd: input.options.cwd ?? process.cwd(),
    sessionPath: input.options.localSessionId ?? null, env: input.options.env }; },
  stop(runner) { void runner.abort().catch(() => undefined); },
};

export const runnerLifecycleStrategies: StrategyRegistry = {
  codex: codexRunnerLifecycleStrategy,
  claude: claudeRunnerLifecycleStrategy,
  grok: grokRunnerLifecycleStrategy,
  dsh: dshRunnerLifecycleStrategy,
  "kimi-code": kimiCodeRunnerLifecycleStrategy,
  zcode: zcodeRunnerLifecycleStrategy,
  pi: piRunnerLifecycleStrategy,
};

/**
 * Reports whether a CLI has an interactive runner lifecycle implementation.
 * Callers can distinguish an unsupported CLI from a missing session or runner.
 */
export function getInteractiveRunnerLifecycleCapability(cli: CliName): InteractiveRunnerLifecycleCapability {
  if (Object.prototype.hasOwnProperty.call(runnerLifecycleStrategies, cli)) {
    return {
      supported: true,
      cli: cli as InteractiveRunnerCli,
      feature: "interactive-runner-lifecycle",
    };
  }
  return {
    supported: false,
    cli: cli as Exclude<CliName, InteractiveRunnerCli>,
    feature: "interactive-runner-lifecycle",
    reason: "no-interactive-runner-implementation",
  };
}

export function stopManagedRunner(entry: RunnerEntry): void {
  runnerLifecycleStrategies[entry.cli].stop(entry.runner as never);
}

export function disposeManagedRunner(entry: RunnerEntry): RunnerRelease {
  if (entry.cli === "pi") {
    return entry.runner.dispose();
  }
  if (entry.cli === "zcode") {
    return entry.runner.dispose();
  }
  // Codex owns its home/thread release barrier inside withThread. Other CLIs
  // expose synchronous disposal, which is not proof of native process exit.
  entry.runner.dispose();
  return undefined;
}
