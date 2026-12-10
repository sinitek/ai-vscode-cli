import { normalizeLoopTaskId } from "../loopConversationPresentation";
import { createLoopPlusScheduler, type LoopPlusScheduler, type LoopPlusSchedulerOptions, type LoopPlusSchedulerSnapshot } from "../loopPlusScheduler";
import { resolveLoopSchedulingMode, type LoopTaskRecord, type OrdinaryLoopTaskVersion } from "../loopTaskStore";
import { hasRetiredLoopPlusIdentity } from "./loopPlusMainAdmission";
import { buildLoopPlusIdleSupplement } from "./loopPlusPromptBuilders";

export type LoopPlusSupplementSubmission = "live" | "stored" | "rejected";

type UserMessageRuntime = {
  taskId: string;
  scheduler: LoopPlusScheduler;
  createScheduler: (options: LoopPlusSchedulerOptions) => LoopPlusScheduler;
  released: boolean;
  stopRequested: boolean;
  stopping: boolean;
  autoPaused: boolean;
  pauseStatus: "needs-review" | "error";
  supplementCommitBlocked: boolean;
  forcePrompt: boolean;
  pumpRequested: boolean;
  currentMain: object | null;
  interruptedMain: object | null;
  claimedMainRecovery: object | null;
};

type LoopPlusUserMessageDeps<Runtime extends UserMessageRuntime> = {
  getRuntime: (taskId: string) => Runtime | undefined;
  readTask: (taskId: string) => LoopTaskRecord | null;
  // Confirm user-requested writes through the parent host; idle recovery may decline without throwing.
  updateTask: (taskId: string, patch: Partial<LoopTaskRecord>) => LoopTaskRecord;
  commitOrdinaryRun?: (task: LoopTaskRecord, patch: Partial<LoopTaskRecord>, retainedStatus?: OrdinaryLoopTaskVersion["retainedStatus"]) => LoopTaskRecord | null;
  writeIdleTask: (taskId: string, patch: Partial<LoopTaskRecord>) => LoopTaskRecord | null;
  maxConcurrency: (taskId: string) => number;
  now: () => number;
  requestPump: (runtime: Runtime) => void;
  armLifecycle: (runtime: Runtime) => void;
  supersedeMainRecovery: (runtime: Runtime) => void;
  appendSupplementalRequirementToCommunication?: (task: LoopTaskRecord, requirement: string) => void;
  log?: (event: string, payload: unknown) => void;
};

export function createLoopPlusUserMessages<Runtime extends UserMessageRuntime>(deps: LoopPlusUserMessageDeps<Runtime>) {
  function submitUserMessage(taskId: string, text: string): boolean {
    const normalized = normalizeLoopTaskId(taskId);
    const trimmed = typeof text === "string" ? text.trim() : "";
    if (!normalized || !trimmed) {
      return false;
    }
    const runtime = deps.getRuntime(normalized);
    if (!runtime) {
      return enqueueStoredUserMessage(normalized, trimmed);
    }
    return enqueueLiveUserMessage(runtime, trimmed);
  }

  function submitIdleSupplement(runtime: Runtime, task: LoopTaskRecord, snapshot: LoopPlusSchedulerSnapshot): void {
    if (task.loopPlusAttemptCompletionReceipts?.length) return;
    const blockedSubtaskIds = new Set(task.subTasks.filter(member => member.status === "blocked").map(member => member.id));
    if (snapshot.running.some(record => !blockedSubtaskIds.has(record.subtaskId))) return;

    const text = buildLoopPlusIdleSupplement(snapshot.running);
    const alreadyQueued = snapshot.userMessageQueue.includes(text);
    const requirements = task.supplementalRequirements ?? [];
    const alreadyRecorded = requirements.includes(text);
    if (alreadyQueued && alreadyRecorded && !task.runtimeInterrupted) {
      deps.requestPump(runtime);
      return;
    }
    const delivered = deliverLiveUserMessage(runtime, text, next => {
      const patch: Partial<LoopTaskRecord> = { loopPlus: next, supplementalRequirements: alreadyRecorded ? requirements : [...requirements, text],
        runtimeInterrupted: undefined, updatedAt: deps.now() };
      return deps.commitOrdinaryRun ? deps.commitOrdinaryRun(task, patch) : deps.writeIdleTask(task.id, patch);
    }, alreadyQueued);
    if (!delivered) return;
    if (!alreadyRecorded) deps.appendSupplementalRequirementToCommunication?.(task, text);
    deps.log?.("loop-plus-idle-supplement", { taskId: task.id, interruptedCount: snapshot.running.length });
  }

  function enqueueLiveUserMessage(runtime: Runtime, text: string, supplementalRequirement?: string): boolean {
    if (runtime.released || runtime.stopRequested || runtime.stopping) {
      return false;
    }
    const snapshot = runtime.scheduler.snapshot();
    if (snapshot.parentStopped || snapshot.completed) {
      return false;
    }
    const task = deps.readTask(runtime.taskId);
    if (supplementalRequirement && !task) return false;
    if (task && (hasRetiredLoopPlusIdentity(task) || task.loopPlusBlockerKind === "admin_required")) {
      return false;
    }
    return deliverLiveUserMessage(runtime, text, next => {
      try {
        const patch: Partial<LoopTaskRecord> = {
          status: "running",
          loopPlus: next,
          loopPlusBlockReview: undefined,
          updatedAt: deps.now(),
        };
        if (supplementalRequirement && task) {
          patch.supplementalRequirements = [...(task.supplementalRequirements ?? []).map(item => String(item).trim()).filter(Boolean), supplementalRequirement];
        }
        const retainedStatus = task && (task.status === "stopped" || task.status === "error" || task.status === "needs-review")
          ? task.status
          : undefined;
        return supplementalRequirement && task && deps.commitOrdinaryRun
          ? deps.commitOrdinaryRun(task, patch, retainedStatus)
          : deps.updateTask(runtime.taskId, patch);
      } catch (error) {
        blockSupplementCommit(runtime);
        throw error;
      }
    });
  }

  function deliverLiveUserMessage(runtime: Runtime, text: string,
    commit: (snapshot: LoopPlusSchedulerSnapshot) => LoopTaskRecord | null, alreadyQueued = false): boolean {
    const staged = runtime.createScheduler({ snapshot: runtime.scheduler.snapshot(), maxConcurrency: deps.maxConcurrency(runtime.taskId) });
    if (!alreadyQueued && !staged.enqueueUserMessage(text).queued) return false;
    if (!commit(staged.snapshot())) return false;
    // Publish the staged queue before waking the single consumer, only after storage commits.
    runtime.scheduler = staged;
    runtime.supplementCommitBlocked = false;
    if (runtime.autoPaused) {
      runtime.autoPaused = false;
      deps.armLifecycle(runtime);
    }
    if (runtime.interruptedMain || runtime.claimedMainRecovery) {
      deps.supersedeMainRecovery(runtime);
    }
    if (runtime.currentMain) {
      return true;
    }
    deps.requestPump(runtime);
    return true;
  }

  function blockSupplementCommit(runtime: Runtime): void {
    runtime.supplementCommitBlocked = true;
    if (!runtime.stopRequested && !runtime.scheduler.snapshot().parentStopped && !runtime.autoPaused) {
      runtime.autoPaused = true;
      runtime.pauseStatus = "error";
    }
    runtime.forcePrompt = false;
    runtime.pumpRequested = false;
    deps.log?.("loop-plus-supplement-persist-blocked", {
      taskId: runtime.taskId,
      parentStopped: runtime.scheduler.snapshot().parentStopped,
      autoPaused: runtime.autoPaused,
    });
  }

  function enqueueStoredUserMessage(taskId: string, text: string): boolean {
    const task = deps.readTask(taskId);
    if (!task || hasRetiredLoopPlusIdentity(task) || resolveLoopSchedulingMode(task.schedulingMode) !== "event_driven" || task.loopPlus == null) {
      return false;
    }
    let scheduler: LoopPlusScheduler;
    try {
      scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
    } catch {
      return false;
    }
    if (scheduler.snapshot().parentStopped || scheduler.snapshot().completed) {
      return false;
    }
    const queued = scheduler.enqueueUserMessage(text);
    if (!queued.queued) {
      return false;
    }
    const updated = deps.updateTask(task.id, {
      schedulingMode: "event_driven",
      loopPlus: scheduler.snapshot(),
      loopPlusBlockReview: undefined,
      updatedAt: deps.now(),
    });
    return !!updated;
  }

  function submitSupplementalRequirement(taskId: string, text: string): LoopPlusSupplementSubmission {
    const normalized = normalizeLoopTaskId(taskId);
    const trimmed = typeof text === "string" ? text.trim() : "";
    if (!normalized || !trimmed) return "rejected";
    const runtime = deps.getRuntime(normalized);
    const task = deps.readTask(normalized);
    const held = task?.loopPlusBlockerKind === "admin_required";
    if (runtime && !held) {
      try {
        return enqueueLiveUserMessage(runtime, trimmed, trimmed) ? "live" : "rejected";
      } catch {
        return "rejected";
      }
    }

    if (!task || hasRetiredLoopPlusIdentity(task) || resolveLoopSchedulingMode(task.schedulingMode) !== "event_driven" || task.loopPlus == null) return "rejected";
    let scheduler: LoopPlusScheduler;
    try {
      scheduler = createLoopPlusScheduler({ snapshot: task.loopPlus });
    } catch {
      return "rejected";
    }
    if (scheduler.snapshot().parentStopped || scheduler.snapshot().completed || !scheduler.enqueueUserMessage(trimmed).queued) {
      return "rejected";
    }
    const patch: Partial<LoopTaskRecord> = {
      schedulingMode: "event_driven",
      loopPlus: scheduler.snapshot(),
      ...(held ? {} : { loopPlusBlockReview: undefined }),
      supplementalRequirements: [...(task.supplementalRequirements ?? []).map(item => String(item).trim()).filter(Boolean), trimmed],
      updatedAt: deps.now(),
    };
    const retainedStatus = task.status === "stopped" || task.status === "error" || task.status === "needs-review"
      ? task.status
      : undefined;
    try {
      const updated = deps.commitOrdinaryRun
        ? deps.commitOrdinaryRun(task, patch, retainedStatus)
        : deps.updateTask(task.id, patch);
      if (!updated) return "rejected";
      if (held && runtime) runtime.scheduler = scheduler;
      return "stored";
    } catch {
      return "rejected";
    }
  }

  return { submitUserMessage, submitSupplementalRequirement, submitIdleSupplement, blockSupplementCommit };
}
