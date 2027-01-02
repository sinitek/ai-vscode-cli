import {
  createLoopPeerCommunication, loopPeerFailure, type LoopPeerAddress, type LoopPeerBinding,
  type LoopPeerMcpLaunch, type LoopPeerPiConnection, type LoopPeerPiLaunch, type LoopPeerScope,
  type LoopPeerToolLaunch,
} from "../loopPeerCommunication";
import { readSnapshot } from "../loopPlusSchedulerSnapshot";
import type { LoopTaskRecord } from "../loopTaskStore";
import type { PromptRunInput } from "../promptRunTypes";
import type { CliName } from "../cli/types";

export type LoopPeerRuntimeCli = "codex" | "pi" | "claude" | "dsh" | "grok" | "kimi-code" | "opencode" | "zcode";

type LoopPeerAdapterSpec = {
  transport: "mcp" | "pi" | "tool";
  wake: "appender" | "subscription" | "none";
};

const LOOP_PEER_ADAPTERS: Record<LoopPeerRuntimeCli, LoopPeerAdapterSpec> = {
  codex: { transport: "mcp", wake: "appender" },
  pi: { transport: "pi", wake: "appender" },
  claude: { transport: "tool", wake: "subscription" },
  dsh: { transport: "mcp", wake: "none" },
  grok: { transport: "mcp", wake: "none" },
  "kimi-code": { transport: "mcp", wake: "none" },
  opencode: { transport: "mcp", wake: "none" },
  zcode: { transport: "mcp", wake: "none" },
};

export function resolveLoopPeerRuntimeCli(cli: CliName): LoopPeerRuntimeCli | null {
  return Object.prototype.hasOwnProperty.call(LOOP_PEER_ADAPTERS, cli) ? cli as LoopPeerRuntimeCli : null;
}

export type LoopPeerExecutionIdentity = Omit<LoopPeerAddress, "leaseId">;

export function isLoopPeerExecutionCurrent(task: LoopTaskRecord | null, identity: LoopPeerExecutionIdentity): boolean {
  if (!task || task.workspaceKey !== identity.workspaceKey || task.id !== identity.taskId || task.userStopSource
    || task.status === "completed" || task.status === "stopped" || task.status === "error" || task.runtimeInterrupted
    || task.department !== undefined || task.departmentInvalid !== undefined) return false;
  const member = task.subTasks.find(candidate => candidate.id === identity.subtaskId);
  if (!member || member.status === "completed" || member.status === "skipped") return false;
  if (task.schedulingMode !== "event_driven") {
    return member.classicAttemptId === identity.attemptId
      && (member.classicAttemptPhase === "launching" || member.classicAttemptPhase === "running");
  }
  const reservation = member.launchReservation;
  if (reservation && (reservation.attemptId !== identity.attemptId || reservation.state !== "claimed")) return false;
  try {
    const snapshot = readSnapshot(task.loopPlus);
    return !snapshot.completed && !snapshot.parentStopped && snapshot.running.some(
      attempt => attempt.subtaskId === identity.subtaskId && attempt.attemptId === identity.attemptId,
    );
  } catch {
    return false;
  }
}

export function resolveLoopPeerExecution(
  task: LoopTaskRecord | null, workspaceKey: string, input: PromptRunInput,
): LoopPeerExecutionIdentity | null {
  const { loopTaskId, loopSubtaskId, loopAttemptId } = input;
  if (input.taskRole !== "subtask" || input.loopAsk || input.vibeChild || input.loopPlusReviewBinding
    || !workspaceKey || !loopTaskId || !loopSubtaskId || !loopAttemptId) return null;
  const identity = { workspaceKey, taskId: loopTaskId, subtaskId: loopSubtaskId, attemptId: loopAttemptId };
  return isLoopPeerExecutionCurrent(task, identity) ? identity : null;
}

type NativeAppend = NonNullable<Parameters<NonNullable<PromptRunInput["onLoopPeerAppender"]>>[0]>;

/**
 * An active turn only receives a reminder. The execution's existing inbox remains
 * authoritative, including when a native CLI cannot confirm an append.
 */
export function createLoopPeerInboxWake(isCurrent: () => boolean, prompt: string) {
  let append: NativeAppend | undefined;
  let disposed = false;
  let pending = false;
  let draining = false;
  const seen = new Set<string>();

  const drain = () => {
    if (draining || !pending || !append || disposed || !isCurrent()) return;
    draining = true;
    queueMicrotask(async () => {
      const nativeAppend = append;
      const canSend = () => !disposed && append === nativeAppend && isCurrent();
      try {
        if (!nativeAppend || !canSend()) return;
        pending = false;
        await nativeAppend(prompt, canSend);
      } catch {
        // The native transport may have accepted the reminder before losing
        // its receipt. Leave the message available for the normal inbox check.
      } finally {
        draining = false;
        drain();
      }
    });
  };

  return {
    notify(eventId: string): void {
      if (disposed || !eventId || seen.has(eventId) || !isCurrent()) return;
      seen.add(eventId);
      pending = true;
      drain();
    },
    setAppender(value?: NativeAppend): void {
      if (disposed) return;
      append = value;
      drain();
    },
    dispose(): void {
      disposed = true;
      append = undefined;
      seen.clear();
    },
  };
}

const INBOX_REMINDER = "当前子任务收到新的成员通信。请使用当前回合的成员通信工具查收收件箱，继续本次任务。";

export function createLoopPeerCommunicationRuntime(deps: {
  readTask: (taskId: string) => LoopTaskRecord | null;
  workspaceKey: () => string;
  refreshGroupChat: (scope: LoopPeerScope) => void;
  directory?: string;
}) {
  const wakes = new Map<string, ReturnType<typeof createLoopPeerInboxWake>>();
  const wakeListeners = new Map<string, Set<() => void>>();
  const active = new Map<string, () => void>();
  let shutdown = false;
  const service = createLoopPeerCommunication({
    directory: deps.directory,
    onMessage: ({ message, recipients }) => {
      for (const address of recipients) {
        wakes.get(address.leaseId)?.notify(message.id);
        for (const notify of wakeListeners.get(address.leaseId) ?? []) {
          try { notify(); } catch { /* A native wake listener cannot affect message delivery. */ }
        }
      }
      const recipient = recipients[0];
      if (recipient) refresh(recipient);
    },
    onProgress: refresh,
  });

  function refresh(scope: LoopPeerScope): void {
    if (deps.workspaceKey() === scope.workspaceKey) {
      deps.refreshGroupChat({ workspaceKey: scope.workspaceKey, taskId: scope.taskId });
    }
  }

  async function prepare(
    input: PromptRunInput,
    options: {
      cli: CliName;
      isCurrent: () => boolean;
      signal?: AbortSignal;
      nativeWake?: boolean;
    },
  ) {
    const runtimeCli = resolveLoopPeerRuntimeCli(options.cli);
    if (!runtimeCli) return null;
    const adapter = LOOP_PEER_ADAPTERS[runtimeCli];
    if (shutdown || !input.loopTaskId || input.taskRole !== "subtask"
      || options.signal?.aborted || !options.isCurrent()) return null;
    const workspaceKey = deps.workspaceKey();
    let task: LoopTaskRecord | null;
    try {
      task = deps.readTask(input.loopTaskId);
    } catch {
      return null;
    }
    const identity = resolveLoopPeerExecution(task, workspaceKey, input);
    if (!identity) return null;

    const key = JSON.stringify([workspaceKey, identity.taskId, identity.subtaskId]);
    let binding: LoopPeerBinding | undefined;
    let ready = false;
    let available = false;
    let piConnection: LoopPeerPiConnection | undefined;
    const listeners = new Set<() => void>();
    const isCurrent = () => {
      try {
        return !shutdown && active.get(key) === dispose && !options.signal?.aborted
          && deps.workspaceKey() === workspaceKey && options.isCurrent()
          && isLoopPeerExecutionCurrent(deps.readTask(identity.taskId), identity);
      } catch {
        return false;
      }
    };
    const wake = adapter.wake === "appender" && options.nativeWake === true
      ? createLoopPeerInboxWake(() => available && isCurrent(), INBOX_REMINDER) : undefined;
    const dispose = () => {
      if (active.get(key) === dispose) active.delete(key);
      options.signal?.removeEventListener("abort", dispose);
      wake?.dispose();
      listeners.clear();
      piConnection = undefined;
      if (binding) {
        wakes.delete(binding.address.leaseId);
        wakeListeners.delete(binding.address.leaseId);
        binding.dispose();
        binding = undefined;
      }
    };
    active.get(key)?.();
    active.set(key, dispose);
    try {
      binding = await service.registerExecution({
        ...identity, title: task?.subTasks.find(member => member.id === identity.subtaskId)?.title,
        signal: options.signal, isCurrent, isReady: () => ready && available,
      });
    } catch {
      dispose();
      return null;
    }
    if (!isCurrent()) {
      dispose();
      return null;
    }
    options.signal?.addEventListener("abort", dispose, { once: true });
    if (wake) wakes.set(binding.address.leaseId, wake);
    const mcp: LoopPeerMcpLaunch = {
      ...binding.mcp,
      markReady: () => { if (isCurrent()) ready = true; },
      setAvailable: value => {
        available = value && adapter.transport === "mcp" && binding?.mcp.isDiscovered() === true;
      },
    };
    const pi: LoopPeerPiLaunch | undefined = adapter.transport === "pi" ? {
      connect: () => {
        available = false;
        const connection: LoopPeerPiConnection = {
          execute: request => {
            return (piConnection === connection ? binding?.execute(request) : undefined)
              ?? loopPeerFailure("inactive-execution");
          },
          setAvailable: value => {
            if (piConnection !== connection) return false;
            available = value && Boolean(binding) && ready && isCurrent();
            return available;
          },
        };
        piConnection = connection;
        return connection;
      },
    } : undefined;
    const tool: LoopPeerToolLaunch | undefined = adapter.transport === "tool" ? {
      execute: request => available && isCurrent()
        ? binding?.execute(request) ?? loopPeerFailure("inactive-execution")
        : loopPeerFailure("inactive-execution"),
      isCurrent,
      setAvailable: value => { available = value && isCurrent(); },
      subscribeInboxWake: notify => {
        if (shutdown || !isCurrent()) return () => undefined;
        listeners.add(notify);
        wakeListeners.set(binding!.address.leaseId, listeners);
        return () => {
          listeners.delete(notify);
          if (listeners.size === 0) wakeListeners.delete(binding!.address.leaseId);
        };
      },
      markInboxWakeDelivered: () => undefined,
    } : undefined;
    return {
      input: { ...input, onLoopPeerAppender: wake?.setAppender },
      mcp,
      pi,
      tool,
      markReady: () => { if (isCurrent()) ready = true; },
      dispose,
    };
  }

  return {
    prepare,
    readPeerCommunication: service.readConversation,
    dispose: () => {
      shutdown = true;
      for (const dispose of active.values()) dispose();
      return service.dispose();
    },
  };
}
