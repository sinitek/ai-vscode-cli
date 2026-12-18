import { t } from "../i18n";
import { isClaudeNativeCompactUnsupportedError } from "../interactive/claudeCompaction";
import { ClaudeInteractiveRunner } from "../interactive/claudeRunner";
import { logInfo } from "../logger";
import type { ChatMessage } from "../webview/types";
import type { ContextCompactionPreparedRun, ContextCompactionRunDeps, ContextCompactionStrategyHooks } from "./types";
import { withActiveCompactionRunner } from "./withActiveRunner";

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

export async function executeClaudeContextCompaction(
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
