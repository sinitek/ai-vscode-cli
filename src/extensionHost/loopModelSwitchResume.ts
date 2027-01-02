import type { LoopSubtaskRecord, LoopTaskRecord } from "../loopTaskStore";
import type { TaskRunStatus } from "../promptRunState";
import { shouldWakeLoopMainAfterSubtaskCompletion } from "../loopSubtaskLifecycle";
import { buildLoopSubtaskExecutionPlan } from "../loopParallel";
import { createLoopOrchestrationOwnershipTracker } from "../loopOrchestrationOwnership";
import { isSameLoopOrphanNoticeTask } from "./loopOrphanNoticeReceiver";

export type ResumeClassicLoopMain = (onTaskStarted: () => void) => void | Promise<void>;

/** Holds the interrupted task until its main controller can observe and launch the original batch. */
export type ClassicLoopRecoveryBatch = {
  subtaskIds: string[];
  activeSubtaskIds: string[];
  isCurrent: (candidate: LoopTaskRecord) => boolean;
  release: () => void;
};

export type LoopModelSwitchResumeDeps = {
  readTask: (taskId: string) => LoopTaskRecord | null;
  updateTask: (taskId: string, patch: Partial<LoopTaskRecord>) => LoopTaskRecord | null;
  resumeEventDrivenSubtasks: (taskId: string) => boolean;
  hasClassicController: (taskId: string) => boolean;
  waitForClassicIdle: (taskId: string) => Promise<void>;
  isSubtaskRunning: (taskId: string, subtaskId: string) => boolean;
  isSubtaskManaged?: (taskId: string, subtaskId: string) => boolean;
  runClassicSubtask: (task: LoopTaskRecord, subtask: LoopSubtaskRecord) => Promise<TaskRunStatus>;
  onError: (error: unknown) => void;
};

export function createLoopModelSwitchResumeCoordinator(deps: LoopModelSwitchResumeDeps) {
  const ownership = createLoopOrchestrationOwnershipTracker();
  const singleResumeTasks = new Set<string>();
  const pendingBatches = new Set<string>();

  async function resumeSubtask(taskId: string, subtaskId: string, round: number): Promise<boolean> {
    if (singleResumeTasks.has(taskId)) return false;
    const task = deps.readTask(taskId);
    const activeIds = new Set(task?.activeSubtaskIds ?? (task?.activeSubtaskId ? [task.activeSubtaskId] : []));
    const subtask = task?.subTasks.find(item => item.id === subtaskId);
    if (!task || task.schedulingMode === "event_driven" || task.status === "completed"
      || (task.status !== "running" && !(task.status === "stopped" && task.runtimeInterrupted === true))
      || task.userStopSource || task.pendingClarification || task.currentRound !== round
      || !subtask || (subtask.status !== "running" && subtask.status !== "blocked") || !activeIds.has(subtaskId)
      || deps.hasClassicController(taskId) || ownership.getCount(taskId)
      || deps.isSubtaskRunning(taskId, subtaskId)) return false;

    singleResumeTasks.add(taskId);
    const release = ownership.acquire(taskId);
    try {
      const updated = deps.updateTask(taskId, {
        status: "running", runtimeInterrupted: undefined, updatedAt: Date.now(),
      });
      if (!updated || updated.status !== "running"
        || !updated.subTasks.some(item => item.id === subtaskId && (item.status === "running" || item.status === "blocked"))) {
        throw new Error("子任务续跑状态未能保存，请刷新后重试。");
      }
      void deps.runClassicSubtask(updated, updated.subTasks.find(item => item.id === subtaskId)!)
        .catch(deps.onError)
        .finally(() => {
          release();
          singleResumeTasks.delete(taskId);
        });
      return true;
    } catch (error) {
      release();
      singleResumeTasks.delete(taskId);
      deps.onError(error);
      return false;
    }
  }

  function resume(taskId: string, resumeMain: ResumeClassicLoopMain): boolean | ClassicLoopRecoveryBatch | Promise<boolean | ClassicLoopRecoveryBatch> {
    const task = deps.readTask(taskId);
    if (!task || task.status === "completed") return true;
    if (task.schedulingMode === "event_driven") return deps.resumeEventDrivenSubtasks(taskId);
    if (pendingBatches.has(taskId)) return true;
    if (task.status === "stopped" && (deps.hasClassicController(taskId) || ownership.getCount(taskId))) {
      // An interrupted run can still write its final status until its controller exits.
      return Promise.all([deps.waitForClassicIdle(taskId), ownership.waitForIdle(taskId)]).then(() =>
        deps.readTask(taskId)?.status === "stopped" ? resume(taskId, resumeMain) : true);
    }
    if (ownership.getCount(taskId) || (task.routeCapabilityHold && deps.hasClassicController(taskId))) return true;
    const activeIds = new Set(task.activeSubtaskIds ?? (task.activeSubtaskId ? [task.activeSubtaskId] : []));
    const subtasks = task.subTasks.filter((subtask) => {
      const open = Boolean(subtask.routeCapabilityHold) || subtask.status === "running" || subtask.status === "blocked"
        || (subtask.status === "pending" && activeIds.has(subtask.id));
      if (!open || !deps.isSubtaskRunning(taskId, subtask.id)) return open;
      return deps.isSubtaskManaged?.(taskId, subtask.id) === true;
    });
    if (!subtasks.length) {
      return deps.hasClassicController(taskId) || task.subTasks.some((subtask) => deps.isSubtaskRunning(taskId, subtask.id));
    }
    subtasks.forEach((subtask) => activeIds.add(subtask.id));
    const release = ownership.acquire(taskId);
    if (!deps.hasClassicController(taskId)) {
      // Only reserve locally. The new controller commits running after it owns
      // the cross-window claim and has checked the original session and version.
      const source = { ...task };
      let held = true;
      pendingBatches.add(taskId);
      return {
        subtaskIds: subtasks.map(child => child.id),
        activeSubtaskIds: [...activeIds],
        isCurrent: candidate => held && !deps.hasClassicController(taskId)
          && isSameLoopOrphanNoticeTask(source, candidate)
          && candidate.status === source.status && candidate.updatedAt === source.updatedAt
          && candidate.userStopSource === source.userStopSource,
        release: () => {
          if (!held) return;
          held = false;
          pendingBatches.delete(taskId);
          release();
        },
      };
    }
    let updated: LoopTaskRecord | null;
    try {
      updated = deps.updateTask(taskId, {
        status: "running",
        runtimeInterrupted: undefined,
        userStopSource: undefined,
        activeSubtaskId: [...activeIds][0] ?? null,
        activeSubtaskIds: [...activeIds],
        updatedAt: Date.now(),
      });
      if (updated?.status !== "running") throw new Error("任务恢复失败，请刷新后重试。");
    } catch (error) {
      release();
      throw error;
    }
    void (async () => {
      try {
        for (const group of buildLoopSubtaskExecutionPlan(subtasks).groups) {
          if (deps.readTask(taskId)?.status !== "running") return;
          const results = await Promise.allSettled(group.map(async (subtask) => deps.runClassicSubtask(updated, subtask)));
          const failed = results.find((result) => result.status === "rejected");
          if (failed?.status === "rejected") throw failed.reason;
          if (results.some((result) => result.status === "fulfilled" && result.value !== "end")) return;
        }
        await deps.waitForClassicIdle(taskId);
        const latest = deps.readTask(taskId);
        if (latest
          && shouldWakeLoopMainAfterSubtaskCompletion(latest)
          && !deps.hasClassicController(taskId)
          && !latest.subTasks.some((subtask) => deps.isSubtaskRunning(taskId, subtask.id))) {
          await resumeMain(release);
        }
      } catch (error) {
        deps.onError(error);
      } finally {
        release();
      }
    })();
    return true;
  }

  return { resume, resumeSubtask, collectRunningTaskIds: ownership.collectTaskIds };
}
