import { t } from "../i18n";
import { normalizeCodexRunSelection } from "../interactive/codexThreadSelection";
import { logInfo } from "../logger";
import type { ContextCompactionPreparedRun, ContextCompactionRunDeps, ContextCompactionStrategyHooks } from "./types";
import { withActiveCompactionRunner } from "./withActiveRunner";

export async function executeCodexContextCompaction(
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
