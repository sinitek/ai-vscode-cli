import { readLoopPeerProgress } from "./loopPeerCommunication";
import type { LoopPeerProgress } from "./loopPeerCommunicationStore";
import { currentLoopPlusPeerAttempts, selectLoopPeerProgressForCurrentAttempts } from "./loopPeerProgressPrompt";
import { readSnapshot } from "./loopPlusSchedulerSnapshot";
import { readLoopTaskRecord } from "./loopTaskStore";

type LoopProgressTaskSnapshot = {
  id: string;
  status: string;
  workspaceKey?: string;
  runtimeInterrupted?: boolean;
  schedulingMode?: string;
  loopPlus?: unknown;
  subTasks: readonly {
    id: string;
    title: string;
    status?: string;
    classicAttemptId?: string;
    classicAttemptPhase?: string;
  }[];
};

export type RunningLoopSubtaskProgress = {
  subtaskId: string;
  title: string;
  attemptId: string;
  progress: { text: string; updatedAt: number } | null;
};

function latestProgressBySubtask(
  progress: readonly LoopPeerProgress[],
  currentAttemptBySubtask: ReadonlyMap<string, string>,
): Map<string, LoopPeerProgress> {
  const latest = new Map<string, LoopPeerProgress>();
  for (const item of selectLoopPeerProgressForCurrentAttempts(progress, currentAttemptBySubtask)) {
    const previous = latest.get(item.subtaskId);
    if (!previous || item.updatedAt >= previous.updatedAt) latest.set(item.subtaskId, item);
  }
  return latest;
}

/** Returns only live attempts and their matching business-progress snapshot. */
export function listRunningLoopSubtaskProgress(
  task: LoopProgressTaskSnapshot,
  progress: readonly LoopPeerProgress[],
): RunningLoopSubtaskProgress[] {
  if (task.status !== "running" || task.runtimeInterrupted) return [];

  const currentAttemptBySubtask = new Map<string, string>();
  const running: Array<{ subtaskId: string; title: string; attemptId: string }> = [];
  if (task.schedulingMode === "event_driven") {
    let snapshot;
    try {
      snapshot = readSnapshot(task.loopPlus);
    } catch {
      return [];
    }
    if (snapshot.parentStopped || snapshot.completed) return [];
    const latestAttempts = currentLoopPlusPeerAttempts(snapshot);
    for (const item of snapshot.running) {
      if (latestAttempts.get(item.subtaskId) !== item.attemptId) continue;
      currentAttemptBySubtask.set(item.subtaskId, item.attemptId);
      const fallbackTitle = task.subTasks.find(member => member.id === item.subtaskId)?.title;
      running.push({
        subtaskId: item.subtaskId,
        title: item.title?.trim() || fallbackTitle?.trim() || item.subtaskId,
        attemptId: item.attemptId,
      });
    }
  } else {
    for (const item of task.subTasks) {
      if (item.status !== "running" || item.classicAttemptPhase !== "running" || !item.classicAttemptId) continue;
      currentAttemptBySubtask.set(item.id, item.classicAttemptId);
      running.push({ subtaskId: item.id, title: item.title, attemptId: item.classicAttemptId });
    }
  }

  const latestProgress = latestProgressBySubtask(progress, currentAttemptBySubtask);
  return running.map(item => {
    const current = latestProgress.get(item.subtaskId);
    return {
      ...item,
      progress: current ? { text: current.text, updatedAt: current.updatedAt } : null,
    };
  });
}

/** Read a single parent task and its communication snapshot for the helper API. */
export function readRunningLoopSubtaskProgress(taskId: string): {
  taskId: string;
  runningSubtasks: RunningLoopSubtaskProgress[];
} {
  const task = readLoopTaskRecord(taskId, { throwOnError: true });
  if (!task || task.id !== taskId || !task.workspaceKey) {
    throw new Error("当前 Loop 父任务不可用。");
  }
  const progress = readLoopPeerProgress({ workspaceKey: task.workspaceKey, taskId: task.id });
  return { taskId: task.id, runningSubtasks: listRunningLoopSubtaskProgress(task, progress) };
}
