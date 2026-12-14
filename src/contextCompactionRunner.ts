import {
  buildOpenCodeRunFailureMessage,
  buildProcessLabel,
  parseOpenCodeSessionId,
  parseOpenCodeRunOutput,
  resolveCliCommand,
  runCliStream,
  type RunProcess,
} from "./cli/commandRunner";
import { GEMINI_NATIVE_COMPACT_PROMPT } from "./cli/geminiCompaction";
import { canHostContextCompaction, isAutomaticContextCompactionCandidate } from "./cli/cliExecutionPolicy";
import {
  finalizeGeminiStreamJsonRemainder,
  getGeminiEventDisplay,
  parseGeminiStreamJsonChunk,
  type GeminiStreamJsonEvent,
} from "./cli/geminiStreamJson";
import { buildGeminiThinkingRuntimeProfile } from "./cli/geminiThinking";
import { isClaudeNativeCompactUnsupportedError } from "./interactive/claudeCompaction";
import { resolveKimiHostResumeId } from "./interactive/kimiAppServerProtocol";
import { prepareKimiInteractiveLaunch } from "./extensionHost/kimiInteractiveLaunch";
import { resolveGrokResumeSessionId } from "./interactive/grokAppServerProtocol";
import { isZcodeSessionId } from "./interactive/zcodeAppServerProtocol";
import { getGrokAgentArgs } from "./cli/config";
import { ClaudeInteractiveRunner } from "./interactive/claudeRunner";
import type { InteractiveRunnerManager } from "./interactive/manager";
import {
  normalizeCodexRunSelection,
  type CodexRunSelection,
} from "./interactive/codexThreadSelection";
import { t } from "./i18n";
import { logError, logInfo, sanitizeEnv } from "./logger";
import { CliName, InteractiveMode, ThinkingMode } from "./cli/types";
import { ChatMessage } from "./webview/types";
import { appendBoundedUtf8Text } from "./boundedText";
import { getErrorInfo } from "./promptRetry";
import * as path from "path";
import * as fs from "fs/promises";
import { readPiSessionCwd } from "./config/piAgentConfig";
import { PiCompactionTimeoutError } from "./interactive/piRunner";

type GeminiStreamJsonState = {
  remainder: string;
  assistantText: string;
  resultStatus: string | null;
  errorText: string | null;
};

type GeminiStreamJsonHandlers = {
  onAssistantText?: (text: string) => void;
  onTraceText?: (text: string) => void;
  onSessionId?: (sessionId: string) => void;
  onPlainText?: (text: string) => void;
};

type OpenCodeNativeCompactResult = {
  compacted: boolean;
  sessionId: string;
  finalText: string | null;
};

type OpenCodeRuntimeOptions = {
  openCodeVariant?: string | null;
  model?: string | null;
  openCodeSmallModel?: string | null;
  openCodeConfigContent?: string | null;
  envOverrides?: Record<string, string>;
};

const OPENCODE_NATIVE_COMPACT_COMMAND = "/compact";
const CONTEXT_COMPACTION_RAW_OUTPUT_MAX_BYTES = 8 * 1024 * 1024;

class ContextCompactionTimeoutError extends Error {
  public constructor(timeoutMs: number) {
    super(`Context compaction timed out after ${timeoutMs}ms`);
    this.name = "ContextCompactionTimeoutError";
  }
}

function buildOpenCodeCompactSuccessMessage(sessionId: string): string {
  return `OpenCode context compaction completed for current session: ${sessionId}`;
}

function buildOpenCodeCompactFailureMessage(message: string): string {
  return `OpenCode context compaction failed: ${message}`;
}

export function processGeminiStreamJsonChunk(
  state: GeminiStreamJsonState,
  chunk: string,
  handlers: GeminiStreamJsonHandlers = {}
): void {
  const parsed = parseGeminiStreamJsonChunk(state.remainder, chunk);
  state.remainder = parsed.remainder;
  parsed.events.forEach((event) => processGeminiStreamJsonEvent(state, event, handlers));
  const plainText = formatGeminiPlainTextLines(parsed.textLines);
  if (plainText) {
    state.assistantText += plainText;
    handlers.onPlainText?.(plainText);
  }
}

export function finalizeGeminiStreamJsonState(
  state: GeminiStreamJsonState,
  handlers: GeminiStreamJsonHandlers = {}
): void {
  const parsed = finalizeGeminiStreamJsonRemainder(state.remainder);
  state.remainder = "";
  if (!parsed) {
    return;
  }
  if (parsed.kind === "event") {
    processGeminiStreamJsonEvent(state, parsed.event, handlers);
    return;
  }
  const text = parsed.text.trimEnd();
  if (text) {
    state.assistantText += text;
    handlers.onPlainText?.(text);
  }
}

function formatGeminiPlainTextLines(lines: string[]): string {
  return lines.join("\n").trimEnd();
}

function processGeminiStreamJsonEvent(
  state: GeminiStreamJsonState,
  event: GeminiStreamJsonEvent,
  handlers: GeminiStreamJsonHandlers
): void {
  const display = getGeminiEventDisplay(event);
  if (display.assistantText) {
    state.assistantText += display.assistantText;
    handlers.onAssistantText?.(display.assistantText);
  }
  if (display.traceText) {
    handlers.onTraceText?.(display.traceText);
  }
  if (display.sessionId) {
    handlers.onSessionId?.(display.sessionId);
  }
  if (display.resultStatus) {
    state.resultStatus = display.resultStatus;
  }
  if (display.errorText) {
    state.errorText = display.errorText;
  }
}

export function extractRecentTurns(messages: ChatMessage[], maxTurns: number): ChatMessage[] {
  // Keep the last N user turns (+ following assistant if present).
  const result: ChatMessage[] = [];
  let collected = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg) {
      continue;
    }
    if (msg.role === "user") {
      // include assistant after this user message if it exists
      const assistant = messages[i + 1];
      if (assistant && assistant.role === "assistant") {
        result.push(assistant);
      }
      result.push(msg);
      collected += 1;
      if (collected >= maxTurns) {
        break;
      }
    }
  }
  return result.reverse();
}

export function formatTurnsForBootstrap(messages: ChatMessage[]): string {
  const lines: string[] = [];
  for (const message of messages) {
    const content = (message.content ?? "").trimEnd();
    if (!content) {
      continue;
    }
    if (message.role === "user") {
      lines.push("USER:");
      lines.push(content);
      lines.push("");
    } else if (message.role === "assistant") {
      lines.push("ASSISTANT:");
      lines.push(content);
      lines.push("");
    }
  }
  return lines.join("\n").trim() + "\n";
}

type CompactionPromptMessageKey =
  | "compact.systemPrompt"
  | "compact.systemPrompt.reqTitle"
  | "compact.systemPrompt.req1"
  | "compact.systemPrompt.req2"
  | "compact.systemPrompt.req3"
  | "compact.systemPrompt.summaryTitle";

export function buildCompactionPrompt(translate: (key: CompactionPromptMessageKey) => string): string {
  return [
    translate("compact.systemPrompt"),
    translate("compact.systemPrompt.reqTitle"),
    translate("compact.systemPrompt.req1"),
    translate("compact.systemPrompt.req2"),
    translate("compact.systemPrompt.req3"),
    "",
    translate("compact.systemPrompt.summaryTitle"),
    "FACTS:",
    "- ...",
    "TODOS:",
    "- [ ] ...",
    "DECISIONS:",
    "- ...",
    "CONSTRAINTS:",
    "- ...",
    "INDEX:",
    "- file: <path> - <note>",
    "- cmd: <command> - <note>",
    "- conclusion: <text> - <note>",
  ].join("\n");
}

export type GeminiNativeContextCompactionDeps = {
  runCliStream: typeof runCliStream;
  buildProcessLabel: typeof buildProcessLabel;
  prepareGeminiRunProfile: (
    selectedModel: string | null,
    thinkingMode: ThinkingMode,
    cwd?: string
  ) => { runtimeModel: string | null; envOverrides?: Record<string, string> };
  setActiveProcess: (process: ReturnType<typeof runCliStream> | undefined) => void;
};

export type GeminiNativeContextCompactionOptions = {
  sessionId: string;
  tabId?: string | null;
  selectedModel: string | null;
  cwd: string | null;
  thinkingMode: ThinkingMode;
  onTraceText?: (text: string) => void;
  onAssistantText?: (text: string) => void;
  onRawStream?: (chunk: string, stream: "stdout" | "stderr") => void;
};

export async function runGeminiNativeContextCompactionWithDeps(
  deps: GeminiNativeContextCompactionDeps,
  options: GeminiNativeContextCompactionOptions
): Promise<{ compacted: boolean; sessionId: string; resultStatus: string | null; errorText: string | null }> {
  const runCli = "gemini" as unknown as CliName;
  const geminiRunProfile = deps.prepareGeminiRunProfile(options.selectedModel, options.thinkingMode, options.cwd ?? undefined);
  const runtimeModel = geminiRunProfile.runtimeModel ?? options.selectedModel;
  const runtimeEnvOverrides = geminiRunProfile.envOverrides;
  const geminiStreamState: GeminiStreamJsonState = { remainder: "", assistantText: "", resultStatus: null, errorText: null };
  let adoptedSessionId = options.sessionId;

  const attemptResult = await new Promise<
    { type: "exit"; code: number | null }
    | { type: "error"; error: Error }
  >((resolve) => {
    let settled = false;
    const settle = (result: { type: "exit"; code: number | null } | { type: "error"; error: Error }): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };

    const process = deps.runCliStream(
      runCli,
      GEMINI_NATIVE_COMPACT_PROMPT,
      {
        onStdout: (chunk: string) => {
          options.onRawStream?.(chunk, "stdout");
          processGeminiStreamJsonChunk(geminiStreamState, chunk, {
            onAssistantText: (text) => {
              options.onAssistantText?.(text);
            },
            onTraceText: (text) => options.onTraceText?.(text),
            onSessionId: (nextSessionId) => {
              adoptedSessionId = nextSessionId;
            },
            onPlainText: (text) => {
              options.onAssistantText?.(text);
            },
          });
        },
        onStderr: (chunk: string) => {
          options.onRawStream?.(chunk, "stderr");
          if (chunk.trim()) {
            options.onTraceText?.(chunk.trimEnd());
          }
        },
        onExit: (code: number | null) => settle({ type: "exit", code }),
        onError: (error: Error) => settle({ type: "error", error }),
      },
      {
        cwd: options.cwd ?? undefined,
        sessionId: options.sessionId,
        thinkingMode: options.thinkingMode,
        model: runtimeModel,
        envOverrides: runtimeEnvOverrides,
        processLabel: deps.buildProcessLabel(runCli, options.sessionId),
      }
    );

    deps.setActiveProcess(process);
  });

  finalizeGeminiStreamJsonState(geminiStreamState, {
    onAssistantText: (text) => {
      options.onAssistantText?.(text);
    },
    onTraceText: (text) => options.onTraceText?.(text),
    onSessionId: (nextSessionId) => {
      adoptedSessionId = nextSessionId;
    },
    onPlainText: (text) => {
      options.onAssistantText?.(text);
    },
  });

  deps.setActiveProcess(undefined);

  if (attemptResult.type === "error") {
    throw attemptResult.error;
  }

  if (attemptResult.code !== 0) {
    throw new Error(geminiStreamState.errorText || `Gemini compaction exited with code ${attemptResult.code ?? 1}`);
  }

  if (geminiStreamState.resultStatus && geminiStreamState.resultStatus !== "success") {
    throw new Error(geminiStreamState.errorText || `Gemini compaction result status: ${geminiStreamState.resultStatus}`);
  }

  return {
    compacted: true,
    sessionId: adoptedSessionId,
    resultStatus: geminiStreamState.resultStatus,
    errorText: geminiStreamState.errorText,
  };
}

export function createDefaultGeminiNativeContextCompactionDeps(
  setActiveProcess: (process: ReturnType<typeof runCliStream> | undefined) => void
): GeminiNativeContextCompactionDeps {
  return {
    runCliStream,
    buildProcessLabel,
    prepareGeminiRunProfile: buildGeminiThinkingRuntimeProfile,
    setActiveProcess,
  };
}

type OpenCodeNativeContextCompactionOptions = {
  sessionId: string;
  tabId?: string | null;
  selectedModel: string | null;
  cwd: string | null;
};

async function runOpenCodeNativeContextCompactionWithDeps(
  deps: ContextCompactionRunDeps,
  options: OpenCodeNativeContextCompactionOptions
): Promise<OpenCodeNativeCompactResult> {
  const runtimeOptions = await deps.prepareOpenCodeRunProfile?.(
    options.selectedModel,
    options.cwd ?? undefined,
    "opencode"
  ) ?? { model: options.selectedModel };
  const runStream = deps.runCliStream ?? runCliStream;
  const processLabelBuilder = deps.buildProcessLabel ?? buildProcessLabel;
  const parseOutput = deps.parseOpenCodeRunOutput ?? parseOpenCodeRunOutput;
  const buildFailureMessage = deps.buildOpenCodeRunFailureMessage ?? buildOpenCodeRunFailureMessage;
  let rawStdout = "";
  let rawStderr = "";

  const attemptResult = await new Promise<
    { type: "exit"; code: number | null }
    | { type: "error"; error: Error }
  >((resolve) => {
    let settled = false;
    const settle = (result: { type: "exit"; code: number | null } | { type: "error"; error: Error }): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(result);
    };

    const process = runStream(
      "opencode",
      OPENCODE_NATIVE_COMPACT_COMMAND,
      {
        onStdout: (chunk: string) => {
          rawStdout = appendBoundedUtf8Text(
            rawStdout,
            chunk,
            CONTEXT_COMPACTION_RAW_OUTPUT_MAX_BYTES
          ).text;
          deps.sendRawStreamDelta(chunk, { stream: "stdout" });
        },
        onStderr: (chunk: string) => {
          rawStderr = appendBoundedUtf8Text(
            rawStderr,
            chunk,
            CONTEXT_COMPACTION_RAW_OUTPUT_MAX_BYTES
          ).text;
          deps.sendRawStreamDelta(chunk, { stream: "stderr" });
          if (chunk.trim()) {
            deps.appendTraceMessage(chunk.trimEnd());
          }
        },
        onExit: (code: number | null) => settle({ type: "exit", code }),
        onError: (error: Error) => settle({ type: "error", error }),
      },
      {
        cwd: options.cwd ?? undefined,
        sessionId: options.sessionId,
        openCodeVariant: runtimeOptions.openCodeVariant,
        model: runtimeOptions.model ?? options.selectedModel,
        openCodeSmallModel: runtimeOptions.openCodeSmallModel,
        openCodeConfigContent: runtimeOptions.openCodeConfigContent,
        envOverrides: runtimeOptions.envOverrides,
        processLabel: processLabelBuilder("opencode", options.sessionId),
      }
    );

    deps.setActiveProcess(process);
  });

  deps.setActiveProcess(undefined);
  const output = parseOutput(rawStdout, rawStderr);

  if (attemptResult.type === "error") {
    throw new Error(buildOpenCodeCompactFailureMessage(attemptResult.error.message || String(attemptResult.error)));
  }

  if (attemptResult.code !== 0) {
    const failureMessage = buildFailureMessage(
      output,
      `OpenCode /compact exited with code ${attemptResult.code ?? 1}.`,
      {
        missingFinalOutputMessage: "OpenCode /compact exited without returning a final result.",
        missingFinalOutputWithStatusMessage: (statusText) => `OpenCode /compact exited without returning a final result. Last status: ${statusText}`,
      }
    );
    throw new Error(buildOpenCodeCompactFailureMessage(failureMessage));
  }

  if (!output.finalText) {
    const failureMessage = buildFailureMessage(
      output,
      "OpenCode /compact completed without returning a final result.",
      {
        missingFinalOutputMessage: "OpenCode /compact completed without returning a final result. Verify that this OpenCode CLI version supports slash commands in `opencode run --auto --format json`.",
        missingFinalOutputWithStatusMessage: (statusText) => `OpenCode /compact completed without returning a final result. Last status: ${statusText}`,
      }
    );
    throw new Error(buildOpenCodeCompactFailureMessage(failureMessage));
  }

  if (isOpenCodeNativeCompactUnsupportedText(output.finalText)) {
    throw new Error(buildOpenCodeCompactFailureMessage(
      "This OpenCode CLI did not accept the native /compact command in `opencode run --auto --format json`. Update OpenCode or compact from the OpenCode TUI."
    ));
  }

  return {
    compacted: true,
    sessionId: parseOpenCodeSessionId(rawStdout) ?? options.sessionId,
    finalText: output.finalText,
  };
}

function isOpenCodeNativeCompactUnsupportedText(text: string | null): boolean {
  if (!text) {
    return false;
  }
  return /(?:unknown|unrecognized|unsupported|invalid)\s+(?:slash\s+)?command|not\s+(?:a\s+)?command/iu.test(text)
    && /\/(?:compact|summarize)\b/iu.test(text);
}

export type ContextCompactionOptions = {
  silent?: boolean;
  cli?: CliName;
  tabId?: string | null;
  sessionId?: string | null;
  /** Original execution directory of a completed Pi turn. */
  piExecutionCwd?: string;
  timeoutMs?: number;
  /** Caller already reserved the primary run and still wants compaction to proceed. */
  allowActiveRun?: boolean;
  onStopReady?: (stop: () => void) => void;
  onStarted?: () => void;
};

export type ContextCompactionRunStatus = "end" | "error" | "stopped";

export type ContextCompactionRunnerManager = Pick<
  InteractiveRunnerManager,
  "beginActiveRun" | "endActiveRun" | "getOrCreateCodexRunner" | "getOrCreateClaudeRunner" | "getOrCreateGrokRunner" | "getOrCreateKimiCodeRunner" | "hasKimiCodeRunner" | "getOrCreateZcodeRunner" | "hasZcodeRunner" | "waitForPendingDisposal" | "setRunner"
> & Partial<Pick<InteractiveRunnerManager, "getPiRunner">>;

export type ContextCompactionRunDeps = {
  getCurrentCli: () => CliName;
  getActiveConversationTabId: () => string | null;
  isInteractiveSupported: (cli: CliName) => boolean;
  appendSystemMessageForCli: (cli: CliName, sessionId: string | null, content: string) => void;
  getCurrentSessionId: (cli: CliName) => string | null;
  hasActiveProcessOrInteractiveStop: () => boolean;
  resolveInteractiveSessionForResume: (
    cli: CliName,
    sessionId: string | null,
    tabId: string | null
  ) => Promise<string | null | undefined>;
  resolveWorkspaceCwd: () => string | undefined;
  getActiveConfigIdForCli: (cli: CliName) => string | null;
  getSelectedCliModel: (cli: CliName, configId?: string | null) => string | null;
  readReviewTurnSelection?: (cli: CliName, session: string, configId: string | null) => { model: string; thinkingMode: ThinkingMode } | undefined;
  getEffectiveThinkingMode: (cli: CliName, model: string | null) => ThinkingMode;
  getWorkspaceInteractiveMode: (cli: CliName) => InteractiveMode;
  applyThinkingWorkspaceFiles: (cli: CliName, thinkingMode: ThinkingMode, cwd?: string) => void;
  getEffectiveCliArgs: (cli: CliName, model: string | null) => string[];
  getCliCommand: (cli: CliName) => string;
  resolveClaudeInteractiveEntrypoint: (command: string | undefined) => string | undefined;
  logCliStartup: (payload: {
    cli: CliName;
    cwd?: string;
    command: string;
    args: string[];
    env: Record<string, string>;
    mode: "interactive" | "one-shot";
  }) => void;
  loadSessionMessages: (cli: CliName, sessionId: string) => ChatMessage[];
  createMessageId: () => string;
  beginActiveRunState: (options: {
    runId: string;
    cli: CliName;
    sessionId: string;
    tabId: string | null;
    messageTarget: ChatMessage[];
  }) => void;
  getActiveRunId: () => string | undefined;
  getContextCompactionTabState?: (tabId: string) => {
    cli: CliName;
    sessionId: string | null;
    runId: string | undefined;
    runRevision: object;
  } | undefined;
  setActiveInteractiveStop: (stop: (() => void) | null) => void;
  isActiveInteractiveStop: (stop: () => void) => boolean;
  appendStopMessageToStore: () => void;
  killActiveProcess: () => void;
  sendRunStatus: (
    status: "start" | "end" | "error" | "stopped",
    message?: string,
    options?: { activity?: "contextCompaction" }
  ) => void;
  appendCompletionMessage: (status: ContextCompactionRunStatus) => void;
  persistActiveMessages: () => void;
  clearActiveRun: () => void;
  interactiveRunnerManager: ContextCompactionRunnerManager;
  resolveInteractiveMappedId: (cli: CliName, sessionId: string) => string | null;
  appendSystemMessage: (content: string) => void;
  upsertInteractiveMapping: (
    cli: CliName,
    localSessionId: string,
    mappedSessionId: string,
    options?: { freezePrevious?: string; codexSelection?: CodexRunSelection | null }
  ) => void;
  sendRawStreamDelta: (
    content: unknown,
    options?: { stream?: "stdout" | "stderr" | "event"; appendNewline?: boolean }
  ) => void;
  sendPanelMessage: (message:
    | { type: "taskListUpdate"; items: { text: string; done: boolean }[] }
    | {
      type: "contextTokenUsage";
      tabId?: string;
      tokensInContextWindow: number | null;
      modelContextWindow: number | null;
      contextWindowSource: "zcode-projection" | "kimi-config-window" | "pi-native";
    }
  ) => void;
  updateProcessTitle: (cli: CliName, sessionId: string) => void;
  appendTraceMessage: (content: string) => void;
  prepareKimiInteractiveLaunch?: typeof prepareKimiInteractiveLaunch;
  resolveKimiModelWireForRun?: (model: string | null) => Promise<string>;
  readRuntimeConfigFingerprint?: (cli: CliName, configId: string | null, workingDirectory?: string) => Promise<string>;
  prepareGeminiRunProfile?: GeminiNativeContextCompactionDeps["prepareGeminiRunProfile"];
  prepareOpenCodeRunProfile?: (
    selectedModel: string | null,
    cwd?: string,
    cli?: CliName
  ) => Promise<OpenCodeRuntimeOptions> | OpenCodeRuntimeOptions;
  setActiveProcess: (process: RunProcess | undefined) => void;
  appendAssistantChunk: (chunk: string) => void;
  adoptSessionId: (cli: CliName, sessionId: string, tabId: string | null) => void;
  runCliStream?: typeof runCliStream;
  buildProcessLabel?: typeof buildProcessLabel;
  parseOpenCodeRunOutput?: typeof parseOpenCodeRunOutput;
  buildOpenCodeRunFailureMessage?: typeof buildOpenCodeRunFailureMessage;
};

type ContextCompactionStrategyCli = Exclude<CliName, "dsh">;

type ContextCompactionPreparedRun = {
  cli: CliName;
  tabId: string | null;
  sessionId: string;
  cwd: string | undefined;
  activeConfigId: string | null;
  selectedModel: string | null;
  thinkingMode: ThinkingMode;
  compactReviewThread: boolean;
  interactiveMode: InteractiveMode;
  args: string[];
  command: string;
  commandForRunner: string;
  claudeEntrypoint: string | undefined;
  messageTarget: ChatMessage[];
};

type ContextCompactionStrategyHooks = {
  withCompactionTimeout: <T>(operation: Promise<T>) => Promise<T>;
  setStopCurrentTurn: (stop: (() => void) | null) => void;
};

type ContextCompactionStrategy = {
  readonly cli: ContextCompactionStrategyCli;
  execute: (
    deps: ContextCompactionRunDeps,
    run: ContextCompactionPreparedRun,
    hooks: ContextCompactionStrategyHooks
  ) => Promise<boolean>;
};

type ContextCompactionStrategyRegistry = {
  [TCli in ContextCompactionStrategyCli]: ContextCompactionStrategy & { readonly cli: TCli };
};

export function isAutoContextCompactionCli(cli: string): cli is ContextCompactionStrategyCli {
  return isAutomaticContextCompactionCandidate(cli);
}

async function withActiveCompactionRunner<TResult>(
  manager: ContextCompactionRunnerManager,
  { cli, sessionId }: Pick<ContextCompactionPreparedRun, "cli" | "sessionId">,
  operation: () => Promise<TResult>
): Promise<TResult> {
  manager.beginActiveRun(cli, sessionId);
  try {
    return await operation();
  } finally {
    manager.endActiveRun(cli, sessionId);
  }
}

async function executeGrokContextCompaction(
  deps: ContextCompactionRunDeps,
  run: ContextCompactionPreparedRun,
  hooks: ContextCompactionStrategyHooks
): Promise<boolean> {
  const mappedSessionId = deps.resolveInteractiveMappedId(run.cli, run.sessionId);
  const resumeSessionId = resolveGrokResumeSessionId(run.sessionId, mappedSessionId);
  if (!resumeSessionId) {
    deps.appendSystemMessage(t("rules.compactNoSession"));
    return false;
  }
  const configFingerprint = deps.readRuntimeConfigFingerprint
    ? await hooks.withCompactionTimeout(deps.readRuntimeConfigFingerprint(run.cli, run.activeConfigId, run.cwd)) : undefined;
  const runner = deps.interactiveRunnerManager.getOrCreateGrokRunner({
    ...(configFingerprint === undefined ? {} : { configFingerprint }),
    sessionId: run.sessionId,
    command: run.command,
    agentArgs: run.args,
    cwd: run.cwd ?? process.cwd(),
    thinkingMode: run.thinkingMode,
    interactiveMode: run.interactiveMode === "department" ? "coding" : run.interactiveMode,
    model: run.selectedModel,
    localSessionId: resumeSessionId,
  });
  hooks.setStopCurrentTurn(() => runner.dispose());
  await withActiveCompactionRunner(deps.interactiveRunnerManager, run, async () => {
    const result = await hooks.withCompactionTimeout(runner.compactSession());
    if (!result.compacted || result.sessionId !== resumeSessionId) {
      throw new Error(t("compact.grokNativeUnconfirmed"));
    }
    deps.upsertInteractiveMapping(run.cli, run.sessionId, result.sessionId);
    deps.appendSystemMessage(t("compact.grokNativeCompressed", { sessionId: result.sessionId }));
    void logInfo("context-compact-grok-complete", {
      cli: run.cli,
      sessionId: run.sessionId,
      acpSessionId: result.sessionId,
      tokensBefore: result.tokensBefore,
      tokensAfter: result.tokensAfter,
    });
  });
  return true;
}

async function executeCodexContextCompaction(
  deps: ContextCompactionRunDeps,
  run: ContextCompactionPreparedRun,
  hooks: ContextCompactionStrategyHooks
): Promise<boolean> {
  const mappedThreadId = deps.resolveInteractiveMappedId(run.cli, run.sessionId);
  if (!mappedThreadId) {
    deps.appendSystemMessage(t("rules.compactNoSession"));
    return false;
  }

  const codexSelection = normalizeCodexRunSelection({
    configId: run.activeConfigId,
    model: run.selectedModel,
  });
  const configFingerprint = deps.readRuntimeConfigFingerprint
    ? await hooks.withCompactionTimeout(deps.readRuntimeConfigFingerprint("codex", codexSelection.configId, run.cwd)) : undefined;
  const runner = deps.interactiveRunnerManager.getOrCreateCodexRunner({
    ...(configFingerprint === undefined ? {} : { configFingerprint }),
    sessionId: run.sessionId,
    threadId: mappedThreadId,
    command: run.command,
    args: run.args,
    cwd: run.cwd,
    thinkingMode: run.thinkingMode,
    interactiveMode: run.interactiveMode,
    model: codexSelection.model,
    configId: codexSelection.configId,
  });
  hooks.setStopCurrentTurn(() => runner.stopAndRebuild());
  await withActiveCompactionRunner(deps.interactiveRunnerManager, run, async () => {
    const result = await hooks.withCompactionTimeout(runner.compactThread(run.compactReviewThread ? { loopPlusReviewBinding: true } : undefined));
    deps.upsertInteractiveMapping(run.cli, run.sessionId, result.threadId, {
      freezePrevious: mappedThreadId,
      codexSelection,
    });
    deps.appendSystemMessage(t("compact.codexNativeCompressed", { threadId: result.threadId }));
    void logInfo("context-compact-codex-complete", {
      cli: run.cli,
      sessionId: run.sessionId,
      threadId: result.threadId,
      compacted: result.compacted,
    });
    deps.interactiveRunnerManager.setRunner("codex", run.sessionId, runner, run.thinkingMode, run.interactiveMode, codexSelection.model, {
      configId: codexSelection.configId,
      command: run.command,
      args: run.args,
      cwd: run.cwd,
      ...(configFingerprint === undefined ? {} : { configFingerprint }),
    });
  });
  return true;
}

async function executeClaudeContextCompaction(
  deps: ContextCompactionRunDeps,
  run: ContextCompactionPreparedRun,
  hooks: ContextCompactionStrategyHooks
): Promise<boolean> {
  const mappedSessionId = deps.resolveInteractiveMappedId(run.cli, run.sessionId);
  let runner = deps.interactiveRunnerManager.getOrCreateClaudeRunner({
    sessionId: run.sessionId,
    mappedSessionId,
    command: run.commandForRunner,
    args: run.args,
    cwd: run.cwd,
    thinkingMode: run.thinkingMode,
    interactiveMode: run.interactiveMode,
    model: run.selectedModel,
    entrypoint: run.claudeEntrypoint,
  });

  hooks.setStopCurrentTurn(() => runner.stopAndRebuild());

  const runClaudeSummaryCompactionFallback = async (): Promise<void> => {
    const summaryResult = await withActiveCompactionRunner(deps.interactiveRunnerManager, run, () =>
      hooks.withCompactionTimeout(runner.runForText(buildCompactionPrompt(t)))
    );
    const compactionSummary = summaryResult.text.trim() ? summaryResult.text.trim() : null;
    const previousSessionId = summaryResult.sessionId ?? runner.getSessionId() ?? mappedSessionId;
    if (!compactionSummary || !previousSessionId) {
      deps.appendSystemMessage(t("compact.failEmpty"));
      return;
    }

    const recent = extractRecentTurns(run.messageTarget, 3);
    const bootstrap = [
      t("compact.resumeNotice"),
      "",
      compactionSummary,
      "",
      t("compact.systemPrompt.recentTitle"),
      formatTurnsForBootstrap(recent),
    ].join("\n");

    runner.dispose();
    runner = new ClaudeInteractiveRunner({
      command: run.commandForRunner,
      args: run.args,
      cwd: run.cwd,
      thinkingMode: run.thinkingMode,
      interactiveMode: run.interactiveMode,
      model: run.selectedModel,
      entrypoint: run.claudeEntrypoint,
      sessionId: null,
    });

    hooks.setStopCurrentTurn(() => runner.stopAndRebuild());
    await withActiveCompactionRunner(deps.interactiveRunnerManager, run, () =>
      hooks.withCompactionTimeout(runner.runStreamed(bootstrap, {
        onAssistantDelta: () => {},
        onTrace: () => {},
        onEvent: (event) => {
          deps.sendRawStreamDelta(event, { stream: "event", appendNewline: true });
        },
        onTaskListUpdate: (items) => {
          deps.sendPanelMessage({ type: "taskListUpdate", items });
        },
        onSessionId: (newSessionId) => {
          deps.updateProcessTitle(run.cli, newSessionId);
          deps.upsertInteractiveMapping(run.cli, run.sessionId, newSessionId, { freezePrevious: previousSessionId });
          deps.appendSystemMessage(t("compact.summaryCompressed", { from: previousSessionId, to: newSessionId }));
          deps.appendTraceMessage(compactionSummary);
          void logInfo("context-compact-claude-complete", {
            cli: run.cli,
            sessionId: run.sessionId,
            newSessionId,
            previousSessionId,
            mode: "summary-fallback",
          });
          deps.interactiveRunnerManager.setRunner("claude", run.sessionId, runner, run.thinkingMode, run.interactiveMode, run.selectedModel);
        },
      }))
    );
  };

  let nativeResult: Awaited<ReturnType<typeof runner.compactSession>> | null = null;
  try {
    nativeResult = await withActiveCompactionRunner(deps.interactiveRunnerManager, run, () =>
      hooks.withCompactionTimeout(runner.compactSession())
    );
  } catch (error) {
    if (!isClaudeNativeCompactUnsupportedError(error)) {
      throw error;
    }
    void logInfo("context-compact-claude-native-fallback", {
      cli: run.cli,
      sessionId: run.sessionId,
      previousSessionId: mappedSessionId,
      reason: "unsupported-native-compact",
      error: error instanceof Error ? error.message : String(error),
    });
    await runClaudeSummaryCompactionFallback();
    return true;
  }

  if (!nativeResult) {
    await runClaudeSummaryCompactionFallback();
    return true;
  }

  const previousSessionId = nativeResult.previousSessionId ?? mappedSessionId;
  const resolvedSessionId = nativeResult.sessionId ?? previousSessionId;
  if (!nativeResult.compacted || !resolvedSessionId) {
    void logInfo("context-compact-claude-native-fallback", {
      cli: run.cli,
      sessionId: run.sessionId,
      previousSessionId,
      nextSessionId: nativeResult.sessionId,
      reason: "missing-native-compact-signal",
    });
    await runClaudeSummaryCompactionFallback();
    return true;
  }

  deps.updateProcessTitle(run.cli, resolvedSessionId);
  deps.upsertInteractiveMapping(
    run.cli,
    run.sessionId,
    resolvedSessionId,
    previousSessionId && previousSessionId !== resolvedSessionId
      ? { freezePrevious: previousSessionId }
      : {}
  );
  deps.appendSystemMessage(
    previousSessionId && previousSessionId !== resolvedSessionId
      ? t("compact.claudeNativeCompressedForked", { from: previousSessionId, to: resolvedSessionId })
      : t("compact.claudeNativeCompressed", { sessionId: resolvedSessionId })
  );
  void logInfo("context-compact-claude-native-complete", {
    cli: run.cli,
    sessionId: run.sessionId,
    previousSessionId,
    resolvedSessionId,
    compacted: nativeResult.compacted,
  });
  deps.interactiveRunnerManager.setRunner("claude", run.sessionId, runner, run.thinkingMode, run.interactiveMode, run.selectedModel);
  return true;
}

async function executeOpenCodeContextCompaction(
  deps: ContextCompactionRunDeps,
  run: ContextCompactionPreparedRun,
  hooks: ContextCompactionStrategyHooks
): Promise<boolean> {
  const result = await hooks.withCompactionTimeout(runOpenCodeNativeContextCompactionWithDeps(deps, {
    sessionId: run.sessionId,
    tabId: run.tabId,
    selectedModel: run.selectedModel,
    cwd: run.cwd ?? null,
  }));
  deps.adoptSessionId(run.cli, result.sessionId, run.tabId);
  deps.appendSystemMessage(buildOpenCodeCompactSuccessMessage(result.sessionId));
  void logInfo("context-compact-opencode-native-complete", {
    cli: run.cli,
    sessionId: run.sessionId,
    resolvedSessionId: result.sessionId,
    compacted: result.compacted,
  });
  return true;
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

export async function executePiContextCompaction(
  deps: ContextCompactionRunDeps,
  run: ContextCompactionPreparedRun,
  hooks: ContextCompactionStrategyHooks,
): Promise<boolean> {
  const manager = deps.interactiveRunnerManager;
  const runner = manager.getPiRunner?.(run.sessionId);
  if (!runner || runner.status.kind !== "ready") throw new Error("Pi compaction refused: runner");
  const getTabState = deps.getContextCompactionTabState;
  const originalTab = run.tabId ? getTabState?.(run.tabId) : undefined;
  const compactionRunId = deps.getActiveRunId();
  if (!run.tabId || !originalTab || !getTabState || !compactionRunId) return false;
  const tabId = run.tabId;
  const current = (): boolean => {
    if (deps.getActiveRunId() !== compactionRunId
      || deps.getActiveConfigIdForCli("pi") !== run.activeConfigId) return false;
    const tab = getTabState(tabId);
    return tab?.cli === "pi" && tab.sessionId === run.sessionId
      && tab.runId === originalTab.runId && tab.runRevision === originalTab.runRevision
      && manager.getPiRunner?.(run.sessionId) === runner && runner.status.kind === "ready";
  };
  const mappedSessionPath = deps.resolveInteractiveMappedId("pi", run.sessionId);
  const ownsMappedSession = () => current() && deps.resolveInteractiveMappedId("pi", run.sessionId) === mappedSessionPath;
  if (!ownsMappedSession()) return false;
  return withActiveCompactionRunner(manager, run, async () => {
    const state = await hooks.withCompactionTimeout(runner.getState());
    if (!ownsMappedSession()) return false;
    if (state.sessionId !== run.sessionId) throw new Error("Pi compaction refused: session-id");
    if (!state.sessionFile || !path.isAbsolute(state.sessionFile) || !mappedSessionPath
      || (mappedSessionPath !== state.sessionId
        && (!path.isAbsolute(mappedSessionPath) || path.resolve(mappedSessionPath) !== path.resolve(state.sessionFile)))) {
      throw new Error("Pi compaction refused: session-path");
    }
    const sessionCwd = await hooks.withCompactionTimeout(readPiSessionCwd(state.sessionFile));
    if (!sessionCwd.trim() || !path.isAbsolute(sessionCwd)) throw new Error("Pi compaction refused: cwd");
    const [recordedCwd, activeCwd] = await hooks.withCompactionTimeout(
      Promise.all([fs.realpath(sessionCwd), fs.realpath(run.cwd ?? process.cwd())]),
    );
    if (recordedCwd !== activeCwd) throw new Error("Pi compaction refused: cwd");
    if (!ownsMappedSession()) return false;
    if (state.isStreaming || state.isCompacting || state.pendingMessageCount > 0) throw new Error("Pi compaction refused: busy");
    let stopping: Promise<void> | undefined;
    const stop = () => { stopping ??= runner.abort().catch(() => undefined); };
    hooks.setStopCurrentTurn(stop);
    try {
      await hooks.withCompactionTimeout(runner.compact());
    } finally {
      // Do not release a same-session continuation while Pi is confirming abort.
      await stopping;
    }
    if (!ownsMappedSession()) return false;
    const usage = await hooks.withCompactionTimeout(runner.getContextUsage().catch(() => null));
    if (!ownsMappedSession()) return false;
    deps.sendPanelMessage({ type: "contextTokenUsage", tabId: run.tabId ?? undefined,
      tokensInContextWindow: usage?.tokens ?? null, modelContextWindow: usage?.contextWindow || null,
      contextWindowSource: "pi-native" });
    deps.appendSystemMessage("Pi 当前会话上下文压缩已完成。");
    return true;
  });
}

async function executeKimiContextCompaction(
  deps: ContextCompactionRunDeps,
  run: ContextCompactionPreparedRun,
  hooks: ContextCompactionStrategyHooks,
): Promise<boolean> {
  const mappedSessionId = resolveKimiHostResumeId(run.sessionId, deps.resolveInteractiveMappedId(run.cli, run.sessionId));
  if (!mappedSessionId) {
    deps.appendSystemMessage(t("rules.compactNoSession"));
    return false;
  }
  const runId = deps.getActiveRunId();
  const originalTabState = run.tabId ? deps.getContextCompactionTabState?.(run.tabId) : undefined;
  let cancelled = false;
  let completed = false;
  let runner: ReturnType<ContextCompactionRunnerManager["getOrCreateKimiCodeRunner"]> | null = null;
  const canPublishUsage = (): boolean => {
    if (cancelled || (!completed && deps.getActiveRunId() !== runId) || !run.tabId || !originalTabState || !runner) return false;
    const currentTab = deps.getContextCompactionTabState?.(run.tabId);
    return currentTab?.cli === "kimi-code"
      && currentTab.sessionId === run.sessionId
      && currentTab.runRevision === originalTabState.runRevision
      && (!currentTab.runId || currentTab.runId === runId || currentTab.runId === originalTabState.runId)
      && resolveKimiHostResumeId(run.sessionId, deps.resolveInteractiveMappedId(run.cli, run.sessionId)) === mappedSessionId
      && deps.interactiveRunnerManager.hasKimiCodeRunner(run.sessionId, runner);
  };
  hooks.setStopCurrentTurn(() => {
    cancelled = true;
    runner?.cancelTurn();
  });
  const selectedModel = deps.resolveKimiModelWireForRun
    ? await hooks.withCompactionTimeout(deps.resolveKimiModelWireForRun(run.selectedModel)) : run.selectedModel;
  const launch = await hooks.withCompactionTimeout((deps.prepareKimiInteractiveLaunch ?? prepareKimiInteractiveLaunch)({
    interactiveMode: run.interactiveMode === "department" ? "coding" : run.interactiveMode,
    selectedModel,
    thinkingMode: run.thinkingMode,
  }));
  const configFingerprint = deps.readRuntimeConfigFingerprint
    ? await hooks.withCompactionTimeout(deps.readRuntimeConfigFingerprint(run.cli, run.activeConfigId)) : undefined;
  if (cancelled || deps.getActiveRunId() !== runId) return false;
  runner = deps.interactiveRunnerManager.getOrCreateKimiCodeRunner({
    sessionId: run.sessionId,
    configFingerprint,
    command: run.command,
    agentArgs: launch.agentArgs,
    cwd: run.cwd ?? process.cwd(),
    thinkingMode: run.thinkingMode,
    interactiveMode: run.interactiveMode,
    model: launch.modelAlias,
    thinkingValue: launch.thinkingValue,
    modeId: launch.modeId,
    localSessionId: mappedSessionId,
    env: launch.env,
  });
  return withActiveCompactionRunner(deps.interactiveRunnerManager, run, async () => {
    try {
      const result = await hooks.withCompactionTimeout(runner.compactSession({
        onTokenUsageUpdate: (usage) => {
          if (!canPublishUsage()) return;
          deps.sendPanelMessage({
            type: "contextTokenUsage",
            tabId: run.tabId ?? undefined,
            tokensInContextWindow: usage.tokensInContextWindow,
            modelContextWindow: usage.modelContextWindow,
            contextWindowSource: "kimi-config-window",
          });
        },
      }, {
        model: launch.modelAlias,
        thinkingValue: launch.thinkingValue,
        modeId: launch.modeId,
      }));
      if (cancelled || deps.getActiveRunId() !== runId) return false;
      if (!result.compacted || result.sessionId !== mappedSessionId) {
        runner.dispose();
        throw new Error("Kimi Code 压缩未保留原 ACP 会话。");
      }
      if (originalTabState && !canPublishUsage()) return false;
      deps.upsertInteractiveMapping(run.cli, run.sessionId, mappedSessionId);
      deps.appendSystemMessage(`Kimi Code 当前会话上下文压缩已完成：${mappedSessionId}`);
      completed = true;
      return true;
    } finally {
      if (!completed) cancelled = true;
    }
  });
}

async function executeZcodeContextCompaction(
  deps: ContextCompactionRunDeps,
  run: ContextCompactionPreparedRun,
  hooks: ContextCompactionStrategyHooks,
): Promise<boolean> {
  const mappedSessionId = deps.resolveInteractiveMappedId(run.cli, run.sessionId);
  if (!isZcodeSessionId(mappedSessionId)) {
    deps.appendSystemMessage(t("rules.compactNoSession"));
    return false;
  }
  const runId = deps.getActiveRunId();
  const runner = deps.interactiveRunnerManager.getOrCreateZcodeRunner({
    sessionId: run.sessionId,
    command: run.command,
    agentArgs: run.args,
    cwd: run.cwd ?? process.cwd(),
    thinkingMode: run.thinkingMode,
    interactiveMode: run.interactiveMode,
    model: run.selectedModel,
    localSessionId: mappedSessionId,
  });
  let cancelled = false;
  let cancelWait!: (ready: false) => void;
  const stoppedWhileWaiting = new Promise<false>((resolve) => { cancelWait = resolve; });
  hooks.setStopCurrentTurn(() => {
    cancelled = true;
    cancelWait(false);
    runner.cancelTurn();
  });
  return withActiveCompactionRunner(deps.interactiveRunnerManager, run, async () => {
    const ready = await hooks.withCompactionTimeout(Promise.race([
      deps.interactiveRunnerManager.waitForPendingDisposal("zcode", run.sessionId).then(() => true),
      stoppedWhileWaiting,
    ]));
    if (!ready || cancelled || deps.getActiveRunId() !== runId
      || !deps.interactiveRunnerManager.hasZcodeRunner(run.sessionId, runner)) return false;
    await hooks.withCompactionTimeout(runner.start());
    if (cancelled || deps.getActiveRunId() !== runId
      || !deps.interactiveRunnerManager.hasZcodeRunner(run.sessionId, runner)) return false;
    const result = await hooks.withCompactionTimeout(runner.compact());
    if (result.state !== "accepted" && result.state !== "already_running") {
      throw new Error("ZCode did not accept native compaction.");
    }
    deps.upsertInteractiveMapping(run.cli, run.sessionId, mappedSessionId);
    if (result.usage) {
      deps.sendPanelMessage({
        type: "contextTokenUsage",
        tabId: run.tabId ?? undefined,
        tokensInContextWindow: result.usage.tokensInContextWindow,
        modelContextWindow: result.usage.modelContextWindow,
        contextWindowSource: "zcode-projection",
      });
    }
    deps.appendSystemMessage(t("compact.zcodeNativeCompressed", { sessionId: mappedSessionId }));
    void logInfo("context-compact-zcode-complete", {
      cli: run.cli,
      sessionId: run.sessionId,
      zcodeSessionId: mappedSessionId,
      state: result.state,
      tokensInContextWindow: result.usage?.tokensInContextWindow ?? null,
    });
    return true;
  });
}

function resolveManualContextCompactionStrategy(cli: CliName): ContextCompactionStrategy | undefined {
  if (cli === "dsh") {
    return undefined;
  }
  return contextCompactionStrategyRegistry[cli];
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
  const strategy = resolveManualContextCompactionStrategy(cli);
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
    const compacted = strategy
      ? await strategy.execute(deps, {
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
      })
      : true;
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
