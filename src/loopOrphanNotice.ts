import type { LoopTaskRecord } from "./loopTaskStore";

/** Committed together with orphan settlement; delivery survives a host restart. */
export type LoopOrphanNotice = {
  key: string;
  subtaskId: string;
  attemptId: string;
  sessionId: string | null;
  text: string;
  delivered?: true;
};

export function loopOrphanNotice(task: LoopTaskRecord, subtaskId: string, attemptId: string): LoopOrphanNotice {
  const key = `loop-orphan:${JSON.stringify([task.id, subtaskId, attemptId])}`;
  return { key, subtaskId, attemptId, sessionId: task.sessionId ?? null,
    text: `[${key}] 子任务失去当前执行标签，结果未知。\ntaskId: ${task.id}\nsubtaskId: ${subtaskId}\nattemptId: ${attemptId}\n请主任务检查已有报告和产物，再决定验收、续跑或返工；本通知不代表成功或验收通过。` };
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
      || typeof raw.text !== "string" || !raw.text || (raw.sessionId !== null && typeof raw.sessionId !== "string")) continue;
    result.set(raw.key, { key: raw.key, subtaskId: raw.subtaskId, attemptId: raw.attemptId,
      text: raw.text, sessionId: raw.sessionId, ...(raw.delivered === true ? { delivered: true } : {}) });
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
