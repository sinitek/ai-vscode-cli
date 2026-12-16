import type { CliName } from "../cli/types";
import { getMappedThreadId, getPiMappedSessionFile, type SessionMetaStore } from "../interactive/metaStore";
import { isLocalSessionId } from "../interactive/sessionHistoryRepair";
import type { LoopTaskRecord } from "../loopTaskStore";
import { getConversationTabSessionIdForCli, type ConversationTabRecord } from "../sessionTabs";

type SessionActivity = { cli: CliName | null; sessionId: string | null };

function isRecord(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type LoopMainSessionIdleDeps = {
  readSessionMeta: () => SessionMetaStore;
  getTabs: () => readonly ConversationTabRecord[];
  isTabBusy: (tabId: string) => boolean;
  hasPendingRunnerDisposal: (cli: CliName, sessionId: string) => boolean;
  getActiveSessions: () => Iterable<SessionActivity>;
  hasAutoCompaction: (sessionId: string) => boolean;
  getSessionMainTaskIds: () => Iterable<string>;
  getSessionRecordTaskIds: (sessionId: string) => Iterable<string>;
  getActiveLoopTaskIds: () => Iterable<string>;
  readTask: (taskId: string) => Pick<LoopTaskRecord, "id" | "cli" | "sessionId"> | null;
  isTaskClaimed: (taskId: string) => boolean;
};

/** Keep the original binding while async work can outlive or change its Tab. */
export function createLoopMainSessionActivityTracker() {
  const active = new Set<SessionActivity>();
  return {
    async track<T>(binding: SessionActivity | null, run: () => Promise<T>): Promise<T> {
      if (!binding) return run();
      const entry = { ...binding };
      active.add(entry);
      try {
        return await run();
      } finally {
        active.delete(entry);
      }
    },
    activeSessions: () => active.values(),
  };
}

/** Prove that the session can be used to recreate a missing main Tab. */
export function isLoopMainSessionIdle(
  cli: CliName,
  sessionId: string,
  otherTaskId: string,
  deps: LoopMainSessionIdleDeps,
): boolean {
  if (!sessionId.trim() || !otherTaskId.trim()) return false;
  try {
    const meta = cli === "codex" || cli === "claude" || cli === "pi" ? deps.readSessionMeta() : {};
    if (!isRecord(meta) || (meta.byCli !== undefined && !isRecord(meta.byCli))) return false;
    const mappedSessions = cli === "codex" || cli === "claude" || cli === "pi" ? meta.byCli?.[cli] : undefined;
    if (mappedSessions !== undefined && !isRecord(mappedSessions)) return false;
    const mappedId = (id: string) => cli === "pi" ? getPiMappedSessionFile(meta, id) : getMappedThreadId(meta, cli, id);
    const nativeId = mappedId(sessionId) ?? (isLocalSessionId(sessionId) ? null : sessionId);
    if (!nativeId?.trim()) return false;

    const aliases = new Set([sessionId, nativeId]);
    for (const id of Object.keys(mappedSessions ?? {})) {
      const mapped = mappedId(id);
      if (!mapped?.trim()) return false;
      if (mapped === nativeId) aliases.add(id);
    }

    const couldUseSession = (id: string | null | undefined) => !id?.trim()
      || aliases.has(id) || (isLocalSessionId(id) && !mappedId(id));

    for (const tab of deps.getTabs()) {
      const binding = getConversationTabSessionIdForCli(tab, cli);
      // An alias also represents an existing Tab for this native session.
      if (binding && aliases.has(binding)) return false;
      if ((binding || tab.cli === cli) && couldUseSession(binding) && deps.isTabBusy(tab.id)) return false;
    }
    for (const run of deps.getActiveSessions()) {
      if (!run.cli || (run.cli === cli && couldUseSession(run.sessionId))) return false;
    }
    for (const id of aliases) {
      if (deps.hasPendingRunnerDisposal(cli, id)) return false;
      if (deps.hasAutoCompaction(id)) return false;
    }

    const sessionTaskIds = new Set(deps.getSessionMainTaskIds());
    if (!sessionTaskIds.has(otherTaskId)) return false;
    for (const id of aliases) {
      for (const taskId of deps.getSessionRecordTaskIds(id)) sessionTaskIds.add(taskId);
    }
    for (const taskId of sessionTaskIds) {
      if (deps.isTaskClaimed(taskId)) return false;
    }
    for (const taskId of deps.getActiveLoopTaskIds()) {
      if (sessionTaskIds.has(taskId)) return false;
      const task = deps.readTask(taskId);
      if (!task || task.id !== taskId || (task.cli === cli && couldUseSession(task.sessionId))) return false;
    }
    return true;
  } catch {
    // An unavailable source cannot prove that the session has no owner.
    return false;
  }
}
