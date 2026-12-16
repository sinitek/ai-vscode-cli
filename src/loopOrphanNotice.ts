import type { LoopTaskRecord } from "./loopTaskStore";

/** Committed together with orphan settlement; delivery survives a host restart. */
export type LoopOrphanNotice = {
  key: string;
  subtaskId: string;
  attemptId: string;
  sessionId: string | null;
  text: string;
  state?: "not-started";
  delivered?: true;
  disposition?: "redispatched";
};

export function getUnresolvedLoopUnstartedNotices(task: Pick<LoopTaskRecord,
  "schedulingMode" | "activeSubtaskId" | "activeSubtaskIds" | "subTasks" | "loopOrphanNotices">): LoopOrphanNotice[] {
  if (task.schedulingMode === "event_driven") return [];

  const latestBySubtask = new Map<string, LoopOrphanNotice>();
  for (const notice of task.loopOrphanNotices ?? []) {
    if (notice.state === "not-started") latestBySubtask.set(notice.subtaskId, notice);
  }

  const activeIds = new Set(task.activeSubtaskIds ?? []);
  if (task.activeSubtaskId) activeIds.add(task.activeSubtaskId);
  const members = new Map(task.subTasks.map(member => [member.id, member]));
  return [...latestBySubtask.values()].filter(notice => {
    const member = members.get(notice.subtaskId);
    return notice.disposition !== "redispatched"
      && member?.status === "pending"
      && !activeIds.has(notice.subtaskId)
      && member.classicAttemptId === undefined
      && member.classicAttemptPhase === undefined
      && member.lastStartedAt === undefined;
  });
}

export function loopOrphanNotice(task: LoopTaskRecord, subtaskId: string, attemptId: string): LoopOrphanNotice {
  const key = `loop-orphan:${JSON.stringify([task.id, subtaskId, attemptId])}`;
  return { key, subtaskId, attemptId, sessionId: task.sessionId ?? null,
    text: `[${key}] 子任务失去当前执行标签，结果未知。\ntaskId: ${task.id}\nsubtaskId: ${subtaskId}\nattemptId: ${attemptId}\n请主任务检查已有报告和产物。${task.schedulingMode === "event_driven" ? "未完成时走当前事件的返工或接替派发流程。" : "未完成时用 blockedSubtaskActions 的 continue 沿原子任务 ID 补派。"}` };
}

export function loopUnstartedSubtaskNotice(task: LoopTaskRecord, subtaskId: string, dispatchId: string): LoopOrphanNotice {
  const key = `loop-unstarted:${JSON.stringify([task.id, subtaskId, dispatchId])}`;
  return { key, subtaskId, attemptId: dispatchId, sessionId: task.sessionId ?? null, state: "not-started",
    text: `[${key}] 子任务没有进入运行 Tab，已恢复为待启动状态。请主任务核对依赖与执行计划后，按原子任务 ID 重新派发。\ntaskId: ${task.id}\nsubtaskId: ${subtaskId}\ndispatchId: ${dispatchId}` };
}

export function orphanNoticePatch(task: LoopTaskRecord, notices: readonly LoopOrphanNotice[]): Partial<LoopTaskRecord> {
  const outbox = [...(task.loopOrphanNotices ?? [])];
  const requirements = [...(task.supplementalRequirements ?? [])];
  for (const notice of notices) {
    if (!outbox.some(item => item.key === notice.key)) outbox.push(notice);
    if (!requirements.includes(notice.text)) requirements.push(notice.text);
  }
  return { loopOrphanNotices: outbox, supplementalRequirements: requirements };
}

export function normalizeLoopOrphanNotices(value: unknown): LoopOrphanNotice[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result = new Map<string, LoopOrphanNotice>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || typeof raw.key !== "string" || !raw.key
      || typeof raw.subtaskId !== "string" || !raw.subtaskId || typeof raw.attemptId !== "string" || !raw.attemptId
      || typeof raw.text !== "string" || !raw.text || (raw.sessionId !== null && typeof raw.sessionId !== "string")
      || (raw.state !== undefined && raw.state !== "not-started")) continue;
    result.set(raw.key, { key: raw.key, subtaskId: raw.subtaskId, attemptId: raw.attemptId,
      text: raw.text, sessionId: raw.sessionId, ...(raw.state === "not-started" ? { state: "not-started" } : {}),
      ...(raw.delivered === true ? { delivered: true } : {}),
      ...(raw.disposition === "redispatched" ? { disposition: "redispatched" } : {}) });
  }
  return [...result.values()];
}

/** The receiver must persist by notice.key before returning true. An uncertain
 * delivery or acknowledgement retries with the same key, including after restart. */
export function createLoopOrphanNoticeDrainer(deps: {
  read: (id: string) => LoopTaskRecord | null;
  commit: (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => LoopTaskRecord | null;
  deliver: (task: LoopTaskRecord, notice: LoopOrphanNotice) => boolean | Promise<boolean>;
  eligible: (task: LoopTaskRecord) => boolean;
  onError: (error: unknown) => void;
}) {
  const pending = new Set<string>();
  return (task: LoopTaskRecord): void => {
    for (const notice of task.loopOrphanNotices ?? []) {
      if (notice.delivered || pending.has(notice.key) || !deps.eligible(task)) continue;
      pending.add(notice.key);
      void (async () => {
        try {
          const before = deps.read(task.id);
          if (!before || !deps.eligible(before) || before.sessionId !== task.sessionId
            || (before.sessionId ?? null) !== notice.sessionId) return;
          if (!await deps.deliver(before, notice)) return;
          const latest = deps.read(task.id);
          if (!latest || !deps.eligible(latest) || latest.sessionId !== before.sessionId) return;
          deps.commit(latest, { loopOrphanNotices: latest.loopOrphanNotices?.map(item => item.key === notice.key
            ? { ...item, delivered: true } : item), updatedAt: Date.now() });
        } catch (error) { deps.onError(error); }
        finally { pending.delete(notice.key); }
      })();
    }
  };
}
