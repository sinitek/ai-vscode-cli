import { t } from "../i18n";
import { isZcodeSessionId } from "../interactive/zcodeAppServerProtocol";
import { logInfo } from "../logger";
import type { ContextCompactionPreparedRun, ContextCompactionRunDeps, ContextCompactionStrategyHooks } from "./types";
import { withActiveCompactionRunner } from "./withActiveRunner";

export async function executeZcodeContextCompaction(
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
