import { buildProcessLabel, runCliStream } from "../cli/commandRunner";
import { GEMINI_NATIVE_COMPACT_PROMPT } from "../cli/geminiCompaction";
import {
  finalizeGeminiStreamJsonRemainder,
  getGeminiEventDisplay,
  parseGeminiStreamJsonChunk,
  type GeminiStreamJsonEvent,
} from "../cli/geminiStreamJson";
import { buildGeminiThinkingRuntimeProfile } from "../cli/geminiThinking";
import type { CliName, ThinkingMode } from "../cli/types";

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
