import { t } from "../i18n";
import { resolveGrokResumeSessionId } from "../interactive/grokAppServerProtocol";
import { logInfo } from "../logger";
import type { ContextCompactionPreparedRun, ContextCompactionRunDeps, ContextCompactionStrategyHooks } from "./types";
import { withActiveCompactionRunner } from "./withActiveRunner";

export async function executeGrokContextCompaction(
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
