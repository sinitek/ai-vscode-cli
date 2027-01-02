import { canHostContextCompaction, isAutomaticContextCompactionCandidate } from "./cli/cliExecutionPolicy";
import { resolveCliCommand } from "./cli/commandRunner";
import { getGrokAgentArgs } from "./cli/config";
import type { CliName } from "./cli/types";
import { executeClaudeContextCompaction } from "./contextCompaction/claude";
import { executeCodexContextCompaction } from "./contextCompaction/codex";
import { executeGrokContextCompaction } from "./contextCompaction/grok";
import { executeKimiContextCompaction } from "./contextCompaction/kimi";
import { executeOpenCodeContextCompaction } from "./contextCompaction/openCode";
import { executePiContextCompaction } from "./contextCompaction/pi";
import type {
  ContextCompactionOptions,
  ContextCompactionCapability,
  ContextCompactionRunDeps,
  ContextCompactionRunStatus,
  ContextCompactionStrategy,
  ContextCompactionStrategyCli,
} from "./contextCompaction/types";
import { executeZcodeContextCompaction } from "./contextCompaction/zcode";
import { t } from "./i18n";
import { PiCompactionTimeoutError } from "./interactive/piRunner";
import { logError, logInfo, sanitizeEnv } from "./logger";
import { getErrorInfo } from "./promptRetry";

export { buildCompactionPrompt, extractRecentTurns, formatTurnsForBootstrap } from "./contextCompaction/claude";
export {
  createDefaultGeminiNativeContextCompactionDeps,
  finalizeGeminiStreamJsonState,
  processGeminiStreamJsonChunk,
  runGeminiNativeContextCompactionWithDeps,
  type GeminiNativeContextCompactionDeps,
  type GeminiNativeContextCompactionOptions,
} from "./contextCompaction/gemini";
export { executePiContextCompaction };
export type {
  ContextCompactionCapability,
  ContextCompactionOptions,
  ContextCompactionRunDeps,
  ContextCompactionRunnerManager,
  ContextCompactionRunStatus,
} from "./contextCompaction/types";

class ContextCompactionTimeoutError extends Error {
  public constructor(timeoutMs: number) {
    super(`Context compaction timed out after ${timeoutMs}ms`);
    this.name = "ContextCompactionTimeoutError";
  }
}

type ContextCompactionStrategyRegistry = {
  [TCli in ContextCompactionStrategyCli]: ContextCompactionStrategy & { readonly cli: TCli };
};

type ContextCompactionCapabilityRegistry = {
  [TCli in CliName]: TCli extends ContextCompactionStrategyCli
    ? Readonly<{ supported: true; cli: TCli; strategy: ContextCompactionStrategyRegistry[TCli] }>
    : Readonly<{ supported: false; cli: TCli; reason: "not-implemented" }>;
};

export function isAutoContextCompactionCli(cli: string): cli is ContextCompactionStrategyCli {
  return isAutomaticContextCompactionCandidate(cli)
    && getContextCompactionCapability(cli).supported;
}

const contextCompactionStrategyRegistry: ContextCompactionStrategyRegistry = {
  codex: {
    cli: "codex",
    execute: executeCodexContextCompaction,
  },
  claude: {
    cli: "claude",
    execute: executeClaudeContextCompaction,
  },
  opencode: {
    cli: "opencode",
    execute: executeOpenCodeContextCompaction,
  },
  grok: {
    cli: "grok",
    execute: executeGrokContextCompaction,
  },
  "kimi-code": {
    cli: "kimi-code",
    execute: executeKimiContextCompaction,
  },
  zcode: {
    cli: "zcode",
    execute: executeZcodeContextCompaction,
  },
  pi: {
    cli: "pi",
    execute: executePiContextCompaction,
  },
};

const contextCompactionCapabilityRegistry: ContextCompactionCapabilityRegistry = {
  codex: { supported: true, cli: "codex", strategy: contextCompactionStrategyRegistry.codex },
  claude: { supported: true, cli: "claude", strategy: contextCompactionStrategyRegistry.claude },
  opencode: { supported: true, cli: "opencode", strategy: contextCompactionStrategyRegistry.opencode },
  grok: { supported: true, cli: "grok", strategy: contextCompactionStrategyRegistry.grok },
  dsh: { supported: false, cli: "dsh", reason: "not-implemented" },
  "kimi-code": { supported: true, cli: "kimi-code", strategy: contextCompactionStrategyRegistry["kimi-code"] },
  zcode: { supported: true, cli: "zcode", strategy: contextCompactionStrategyRegistry.zcode },
  pi: { supported: true, cli: "pi", strategy: contextCompactionStrategyRegistry.pi },
};

export function getContextCompactionCapability(cli: CliName): ContextCompactionCapability {
  return contextCompactionCapabilityRegistry[cli];
}

export async function runContextCompactionWithDeps(
  deps: ContextCompactionRunDeps,
  options: ContextCompactionOptions = {}
): Promise<boolean> {
  const cli = options.cli ?? deps.getCurrentCli();
  const tabId = typeof options.tabId === "string" ? options.tabId : deps.getActiveConversationTabId();
  const silent = options.silent === true;
  const timeoutMs = typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Math.floor(options.timeoutMs)
    : null;
  const capability = getContextCompactionCapability(cli);
  if (!capability.supported) {
    if (!silent) {
      deps.appendSystemMessageForCli(cli, deps.getCurrentSessionId(cli), t("rules.compactUnsupported"));
    }
    return false;
  }
  const strategy = capability.strategy;
  if (!canHostContextCompaction(cli, deps.isInteractiveSupported(cli))) {
    if (!silent) {
      deps.appendSystemMessageForCli(cli, deps.getCurrentSessionId(cli), t("rules.compactUnsupported"));
    }
    return false;
  }
  if (deps.hasActiveProcessOrInteractiveStop() && options.allowActiveRun !== true) {
    if (!silent) {
      deps.appendSystemMessageForCli(cli, deps.getCurrentSessionId(cli), t("rules.compactRunning"));
    }
    return false;
  }
  const currentSessionId = options.sessionId ?? (cli === "pi" && tabId && deps.getContextCompactionTabState
    ? deps.getContextCompactionTabState(tabId)?.sessionId ?? null
    : deps.getCurrentSessionId(cli));
  if (!currentSessionId) {
    if (!silent) {
      deps.appendSystemMessageForCli(cli, currentSessionId, t("rules.compactNoSession"));
    }
    return false;
  }
  const resolvedSessionId = cli === "pi" ? currentSessionId : await deps.resolveInteractiveSessionForResume(cli, currentSessionId, tabId);
  if (resolvedSessionId === undefined || !resolvedSessionId) {
    return false;
  }
  const sessionId = resolvedSessionId;

  const cwd = cli === "pi" && options.piExecutionCwd !== undefined ? options.piExecutionCwd : deps.resolveWorkspaceCwd();
  const activeConfigId = deps.getActiveConfigIdForCli(cli);
  const reviewTurn = options.silent ? deps.readReviewTurnSelection?.(cli, sessionId, activeConfigId) : undefined;
  const selectedModel = reviewTurn?.model ?? deps.getSelectedCliModel(cli, activeConfigId);
  const thinkingMode = reviewTurn?.thinkingMode ?? deps.getEffectiveThinkingMode(cli, selectedModel);
  const interactiveMode = deps.getWorkspaceInteractiveMode(cli);
  deps.applyThinkingWorkspaceFiles(cli, thinkingMode, cwd);

  const args = cli === "grok" ? getGrokAgentArgs() : deps.getEffectiveCliArgs(cli, selectedModel);
  const command = deps.getCliCommand(cli);
  const resolvedCommand = cli === "claude" ? resolveCliCommand(command) : null;
  const commandForRunner = cli === "claude"
    ? (resolvedCommand?.command ?? "claude")
    : command;
  const claudeEntrypoint = cli === "claude"
    ? deps.resolveClaudeInteractiveEntrypoint(resolvedCommand?.command ?? commandForRunner)
    : undefined;
  deps.logCliStartup({
    cli,
    cwd,
    command: commandForRunner,
    args,
    env: sanitizeEnv(process.env),
    mode: "interactive",
  });

  const messageTarget = deps.loadSessionMessages(cli, sessionId);
  const runId = deps.createMessageId();
  deps.beginActiveRunState({ runId, cli, sessionId, tabId, messageTarget });

  // Automatic compaction stays quiet in the transcript, but still drives the
  // Webview's active compaction indicator until the run has finished.
  deps.sendRunStatus("start", undefined, { activity: "contextCompaction" });
  options.onStarted?.();

  let stopCurrentTurn: (() => void) | null = null;
  let rejectStopped!: (error: Error) => void;
  const stopped = new Promise<never>((_resolve, reject) => { rejectStopped = reject; });
  void stopped.catch(() => undefined);
  const checkActive = (): void => {
    if (deps.getActiveRunId() !== runId) {
      throw Object.assign(new Error("上下文压缩已停止。"), { name: "AbortError" });
    }
  };
  const stopFn = (): void => {
    if (deps.getActiveRunId() !== runId) {
      return;
    }
    rejectStopped(Object.assign(new Error("上下文压缩已停止。"), { name: "AbortError" }));
    void logInfo("context-compact-stop-requested", { cli, sessionId, runId });
    if (deps.isActiveInteractiveStop(stopFn)) {
      deps.setActiveInteractiveStop(null);
    }
    deps.appendStopMessageToStore();
    try {
      deps.killActiveProcess();
      stopCurrentTurn?.();
    } catch {
      // ignore
    }
    deps.sendRunStatus("stopped", silent ? undefined : t("run.stoppedByUser"));
    if (!silent) {
      deps.appendCompletionMessage("stopped");
      deps.persistActiveMessages();
    }
    deps.clearActiveRun();
  };
  deps.setActiveInteractiveStop(stopFn);
  options.onStopReady?.(stopFn);
  if (deps.getActiveRunId() !== runId) {
    return false;
  }
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = timeoutMs
    ? new Promise<never>((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        if (deps.getActiveRunId() !== runId) {
          return;
        }
        void logInfo("context-compact-timeout-stop-requested", {
          cli,
          sessionId,
          runId,
          timeoutMs,
          silent,
        });
        stopFn();
        reject(new ContextCompactionTimeoutError(timeoutMs));
      }, timeoutMs);
    })
    : null;
  const withCompactionTimeout = async <T>(operation: Promise<T>): Promise<T> => {
    const result = await Promise.race(timeoutPromise ? [operation, stopped, timeoutPromise] : [operation, stopped]);
    checkActive();
    return result;
  };

  try {
    const compacted = await strategy.execute(deps, {
      cli,
      tabId,
      sessionId,
      cwd,
      activeConfigId,
      selectedModel,
      thinkingMode,
      compactReviewThread: !!reviewTurn,
      interactiveMode,
      args,
      command,
      commandForRunner,
      claudeEntrypoint,
      messageTarget,
    }, {
      withCompactionTimeout,
      setStopCurrentTurn: (stop) => {
        checkActive();
        stopCurrentTurn = stop;
      },
    });
    cleanupAfterRun("end");
    return compacted;
  } catch (error) {
    if (deps.getActiveRunId() !== runId) {
      void logInfo("context-compact-command-stale-error-ignored", {
        cli,
        sessionId,
        runId,
        error: error instanceof Error ? error.message : String(error),
        silent,
      });
      return false;
    }
    if (!silent) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      deps.appendSystemMessage(cli === "pi"
        ? error instanceof PiCompactionTimeoutError ? "Pi 上下文压缩超时，可以重试。" : "Pi 上下文压缩失败，可以重试。"
        : cli === "opencode" && errorMessage ? errorMessage : t("compact.failException"));
    }
    void logError("context-compact-command-failed", {
      cli,
      tabId,
      sessionId,
      runId,
      activity: "contextCompaction",
      error: cli === "pi" ? (error instanceof PiCompactionTimeoutError ? "timeout"
        : error instanceof Error && /^Pi compaction refused: (?:runner|session-id|session-path|cwd|busy)$/.test(error.message)
          ? error.message.slice("Pi compaction refused: ".length) : "failed")
        : error instanceof Error ? error.message : String(error),
      errorCode: getErrorInfo(error).code,
      silent,
    });
    cleanupAfterRun(silent ? "end" : "error");
    return false;
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
    if (deps.isActiveInteractiveStop(stopFn)) {
      deps.setActiveInteractiveStop(null);
    }
  }

  function cleanupAfterRun(status: ContextCompactionRunStatus, userMessage?: string): void {
    if (deps.getActiveRunId() !== runId) {
      void logInfo("context-compact-command-stale-end-ignored", {
        cli,
        sessionId,
        runId,
        status,
      });
      return;
    }
    void logInfo("context-compact-command-end", {
      cli,
      sessionId,
      runId,
      status,
      message: userMessage ?? null,
    });
    deps.sendRunStatus(status === "end" ? "end" : status, silent ? undefined : userMessage);
    if (!silent) {
      deps.appendCompletionMessage(status);
    }
    deps.persistActiveMessages();
    deps.clearActiveRun();
  }
}
