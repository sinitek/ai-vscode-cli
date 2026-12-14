import type { CliName } from "./cli/types";
import { logError } from "./logger";
import { getErrorInfo } from "./promptRetry";
import { shouldOverlapLoopMainContextCompaction, type LoopMainAutoCompactRequest } from "./loopMainAutoCompact";
import type { PromptRunInput, PromptRunTarget } from "./promptRunTypes";

type DeferredCompaction = {
  attemptId?: string;
  start: (completed: boolean, onCompleted?: () => Promise<void>) => void;
  flight: Promise<void>;
};

type CompactionOrigin = {
  activity: "contextCompaction";
  taskId: string;
  subtaskId: string;
  cli: CliName;
  tabId: string;
  sessionId: string;
};

export class LoopSubtaskAutoCompactions {
  private readonly pending = new Map<string, DeferredCompaction>();
  private readonly flights = new Map<string, Promise<void>>();

  constructor(private readonly onError: (error: unknown, origin: CompactionOrigin) => void) {}

  defer(input: PromptRunInput, target: PromptRunTarget, run: () => Promise<void>): boolean {
    if (input.taskRole !== "subtask" || !input.loopTaskId?.trim() || !input.loopSubtaskId?.trim() || !target.sessionId) {
      return false;
    }
    const taskKey = JSON.stringify([input.loopTaskId, input.loopSubtaskId]);
    const sessionKey = JSON.stringify([target.cli, target.sessionId]);
    const attemptId = input.loopAttemptId;
    // Capture the completed invocation before callers reuse input/target objects.
    const origin: CompactionOrigin = {
      activity: "contextCompaction", taskId: input.loopTaskId, subtaskId: input.loopSubtaskId,
      cli: target.cli, tabId: target.tabId, sessionId: target.sessionId,
    };
    const previous = this.flights.get(sessionKey);
    let start!: DeferredCompaction["start"];
    const notified = new Promise<{ completed: boolean; onCompleted?: () => Promise<void> }>((resolve) => {
      start = (completed, onCompleted) => resolve({ completed, onCompleted });
    });
    const flight = notified.then(async ({ completed, onCompleted }) => {
      const close = async () => {
        if (!onCompleted) return;
        try {
          await onCompleted();
        } catch (error) {
          this.onError(error, origin);
        }
      };
      if (!completed) {
        await previous;
        return;
      }
      // Pi validates the live Tab throughout native compaction.
      if (origin.cli === "pi") {
        await previous;
        try {
          await run();
        } finally {
          await close();
        }
      } else {
        await close();
        await previous;
        await run();
      }
    }).catch((error) => this.onError(error, origin)).finally(() => {
      if (this.flights.get(sessionKey) === flight) {
        this.flights.delete(sessionKey);
      }
    });
    this.pending.get(taskKey)?.start(false);
    this.pending.set(taskKey, { attemptId, start, flight });
    this.flights.set(sessionKey, flight);
    return true;
  }

  notify(taskId: string, subtaskId: string, completed: boolean, onCompleted?: () => Promise<void>, attemptId?: string): Promise<void> | undefined {
    const taskKey = JSON.stringify([taskId, subtaskId]);
    const pending = this.pending.get(taskKey);
    if (!pending || pending.attemptId !== attemptId) {
      return undefined;
    }
    this.pending.delete(taskKey);
    pending.start(completed, onCompleted);
    return pending.flight;
  }

  getPendingFlight(taskId: string, subtaskId: string, attemptId: string): Promise<void> | undefined {
    const pending = this.pending.get(JSON.stringify([taskId, subtaskId]));
    return pending?.attemptId === attemptId ? pending.flight : undefined;
  }

  async wait(cli: CliName, sessionId: string | null): Promise<void> {
    if (sessionId) {
      await this.flights.get(JSON.stringify([cli, sessionId]));
    }
  }

  has(cli: CliName, sessionId: string | null): boolean {
    return Boolean(sessionId && this.flights.has(JSON.stringify([cli, sessionId])));
  }

  runWhenReady<T>(cli: CliName, sessionId: string | null, run: () => Promise<T>): Promise<T> {
    const flight = sessionId ? this.flights.get(JSON.stringify([cli, sessionId])) : undefined;
    return flight ? flight.then(run) : run();
  }
}

export const loopSubtaskAutoCompactions = new LoopSubtaskAutoCompactions((error, origin) => {
  const info = getErrorInfo(error);
  void logError("loop-subtask-auto-compact-failed", {
    ...origin,
    error: info.message,
    errorCode: info.code,
  }).catch(() => undefined);
});

export async function scheduleAutoCompactAfterPrompt(
  input: PromptRunInput,
  target: PromptRunTarget,
  run: (options: LoopMainAutoCompactRequest) => Promise<void>,
): Promise<boolean> {
  if (loopSubtaskAutoCompactions.defer(input, target, () => run({ isolatedRun: true }))) {
    return false;
  }
  let started = false;
  const overlapLoopDispatch = shouldOverlapLoopMainContextCompaction(input);
  await run({
    overlapLoopDispatch,
    ...(overlapLoopDispatch ? { loopTaskId: input.loopTaskId } : {}),
    ...(input.loopPlusReviewCreation ? { afterReviewCreation: input.loopPlusReviewCreation } : {}),
    ...(!input.loopTaskId ? { onStarted: () => { started = true; } } : {}),
  });
  return started;
}
