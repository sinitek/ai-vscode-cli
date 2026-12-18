import { appendBoundedUtf8Text } from "../boundedText";
import {
  buildOpenCodeRunFailureMessage,
  buildProcessLabel,
  parseOpenCodeSessionId,
  parseOpenCodeRunOutput,
  runCliStream,
} from "../cli/commandRunner";
import { logInfo } from "../logger";
import type { ContextCompactionPreparedRun, ContextCompactionRunDeps, ContextCompactionStrategyHooks } from "./types";

type OpenCodeNativeCompactResult = {
  compacted: boolean;
  sessionId: string;
  finalText: string | null;
};

const OPENCODE_NATIVE_COMPACT_COMMAND = "/compact";
const CONTEXT_COMPACTION_RAW_OUTPUT_MAX_BYTES = 8 * 1024 * 1024;

function buildOpenCodeCompactSuccessMessage(sessionId: string): string {
  return `OpenCode context compaction completed for current session: ${sessionId}`;
}

function buildOpenCodeCompactFailureMessage(message: string): string {
  return `OpenCode context compaction failed: ${message}`;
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

export async function executeOpenCodeContextCompaction(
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
