import type { LoopOrphanNotice } from "../loopOrphanNotice";
import type { LoopTaskRecord } from "../loopTaskStore";
import type { ChatMessage } from "../webview/types";

function taskIdentity(task: LoopTaskRecord): string {
  return JSON.stringify([task.id, task.workspaceKey, task.cli, task.sessionId ?? null, task.createdAt,
    task.taskStoreFile, task.schedulingMode === "event_driven"]);
}

export function isSameLoopOrphanNoticeTask(before: LoopTaskRecord, current: LoopTaskRecord): boolean {
  return taskIdentity(before) === taskIdentity(current);
}

/** A wake remains pending until a matching main invocation consumes it or the
 * host can no longer hand it off. The receiver can then retry the same key. */
export function createClassicLoopOrphanWakeHandoff() {
  type Pending = { identity: string; result: Promise<boolean>; resolve: (received: boolean) => void };
  const pending = new Map<string, Map<string, Pending>>();
  const confirmed = new Set<string>();
  const inFlight = new Map<string, symbol>();

  function request(task: LoopTaskRecord, notice: LoopOrphanNotice, wake: () => void): Promise<boolean> {
    const identity = taskIdentity(task);
    const key = JSON.stringify([identity, notice.key]);
    if (confirmed.has(key)) return Promise.resolve(true);
    const requests = pending.get(task.id) ?? new Map<string, Pending>();
    const existing = requests.get(key);
    if (existing) return existing.result;
    let resolve!: Pending["resolve"];
    const result = new Promise<boolean>(done => { resolve = done; });
    requests.set(key, { identity, result, resolve });
    pending.set(task.id, requests);
    try {
      if (!inFlight.has(key)) wake();
    } catch (error) {
      requests.delete(key);
      if (!requests.size) pending.delete(task.id);
      resolve(false);
      throw error;
    }
    return result;
  }

  function confirm(task: LoopTaskRecord, notices: readonly LoopOrphanNotice[]): void {
    const requests = pending.get(task.id);
    for (const notice of notices) {
      const key = JSON.stringify([taskIdentity(task), notice.key]);
      confirmed.add(key);
      requests?.get(key)?.resolve(true);
      requests?.delete(key);
    }
    // Keep a bounded record of confirmed calls in case writing delivered must retry.
    while (confirmed.size > 512) confirmed.delete(confirmed.values().next().value!);
    if (!requests?.size) pending.delete(task.id);
  }

  function finish(taskId: string): void {
    const requests = pending.get(taskId);
    pending.delete(taskId);
    requests?.forEach(request => request.resolve(false));
  }

  function observeInvocation(task: LoopTaskRecord, notices: readonly LoopOrphanNotice[]): (completed: boolean) => void {
    const identity = taskIdentity(task);
    const keys = notices.map(notice => JSON.stringify([identity, notice.key]));
    const invocation = Symbol();
    keys.forEach(key => inFlight.set(key, invocation));
    return completed => {
      const included = notices.filter((_notice, index) => {
        const key = keys[index];
        if (inFlight.get(key) !== invocation) return false;
        inFlight.delete(key);
        return true;
      });
      if (completed && included.length) confirm(task, included);
    };
  }

  function hasPendingFor(task: LoopTaskRecord): boolean {
    const identity = taskIdentity(task);
    return [...(pending.get(task.id)?.values() ?? [])].some(request => request.identity === identity);
  }

  return {
    request, observeInvocation, finish, hasPendingFor,
    hasPending: (taskId: string) => pending.has(taskId),
    pendingKeys: (taskId: string) => [...(pending.get(taskId)?.keys() ?? [])],
  };
}

/** Shared production receiver. The durable message ID closes the append/ack
 * crash window; a repeated delivery retries wake without adding a message. */
export function createLoopOrphanNoticeReceiver(deps: {
  eligible: (task: LoopTaskRecord) => boolean;
  readMessages: (task: LoopTaskRecord) => ChatMessage[];
  persistMessages: (task: LoopTaskRecord, messages: ChatMessage[]) => void;
  wake: (task: LoopTaskRecord, notice: LoopOrphanNotice) => boolean | Promise<boolean>;
}) {
  return async (task: LoopTaskRecord, notice: LoopOrphanNotice): Promise<boolean> => {
    if (!deps.eligible(task) || (task.sessionId ?? null) !== notice.sessionId) return false;
    const messages = deps.readMessages(task);
    if (!messages.some(message => message.id === notice.key)) {
      deps.persistMessages(task, [...messages, { id: notice.key, role: "system", content: notice.text,
        createdAt: Date.now(), taskRole: "main", loopTaskId: task.id, merge: false }]);
      if (!deps.readMessages(task).some(message => message.id === notice.key)) return false;
    }
    if (!deps.eligible(task)) return false;
    return deps.wake(task, notice);
  };
}
