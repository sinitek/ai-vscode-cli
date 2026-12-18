import { prepareKimiInteractiveLaunch } from "../extensionHost/kimiInteractiveLaunch";
import { t } from "../i18n";
import { resolveKimiHostResumeId } from "../interactive/kimiAppServerProtocol";
import type {
  ContextCompactionPreparedRun,
  ContextCompactionRunDeps,
  ContextCompactionRunnerManager,
  ContextCompactionStrategyHooks,
} from "./types";
import { withActiveCompactionRunner } from "./withActiveRunner";

export async function executeKimiContextCompaction(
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
