import * as fs from "fs/promises";
import * as path from "path";
import { readPiSessionCwd } from "../config/piAgentConfig";
import type { ContextCompactionPreparedRun, ContextCompactionRunDeps, ContextCompactionStrategyHooks } from "./types";
import { withActiveCompactionRunner } from "./withActiveRunner";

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
