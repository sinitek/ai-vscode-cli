import fs = require("fs");
import os = require("os");
import path = require("path");
import vm = require("vm");
import ts = require("typescript");
import type { ChatMessage } from "../../../webview/types";
import type { PromptRunInput } from "../../../promptRunTypes";
import type { LoopTaskRecord } from "../../../loopTaskStore";
import type { TaskRunRecord, TaskRunStatus } from "../../../promptRunState";
import type { LoopPlusPromptTarget } from "../../../extensionHost/loopPlusOrchestration";
import type { LoopPlusSchedulerSnapshot } from "../../../loopPlusScheduler";
import type { LoopPlusRuntimeAdapter, LoopPlusRuntimeAdapterDeps } from "../../../extensionHost/loopPlusRuntimeAdapter";
import type { FirstLoopMainExecution } from "../../../extensionHost/promptRunHandoff";
import { createLoopMainQuestionQueue } from "../../../loopMainQuestionQueue";
import { isLoopPlusWakeEnabled } from "../../../loopPlusInterruptionSource";

type PublishOptions = {
  status?: TaskRunStatus | null;
  failureDetail?: string;
  content?: string | null;
  late?: boolean;
  prompt?: string;
  createdAt?: number;
  runStartedAt?: number;
  runEndedAt?: number;
  userCreatedAt?: number;
  assistantId?: string;
  runId?: string;
  attemptId?: string;
};

type ParkedAttempt = {
  input: PromptRunInput;
  tabId: string;
  done: () => void;
};

type MainAction = (input: PromptRunInput, tabId: string) => Promise<void> | void;
type AttemptAction = (input: PromptRunInput, tabId: string) => Promise<void> | void;

export type LoopPlusRuntimeFixture = {
  rootDir: string;
  storeFile: string;
  target: LoopPlusPromptTarget;
  adapter: LoopPlusRuntimeAdapter;
  refreshes: Array<{ taskId: string; snapshot: LoopPlusSchedulerSnapshot | undefined }>;
  hostMessages: string[];
  completionMessages: Array<{ target: LoopPlusPromptTarget; task: LoopTaskRecord }>;
  refusals: string[];
  mainCalls: PromptRunInput[];
  attemptCalls: PromptRunInput[];
  createdTaskIds: string[];
  createdSubtaskTargets: Array<LoopPlusPromptTarget & { reuseExistingTab?: boolean }>;
  rootsDisposed: number[];
  rootsCreated: number[];
  logs: Array<{ event: string; detail: unknown }>;
  executionCwds: Array<string | undefined>;
  queueMain: (action: MainAction) => void;
  setAttemptAction: (action: AttemptAction | null) => void;
  setSubtaskConversation: (value: boolean) => void;
  setCompatible: (value: boolean) => void;
  setHoldAbort: (value: boolean) => void;
  setRootFailure: (message: string | null) => void;
  setSubtaskTab: (tabId: string | null) => void;
  setReportFailure: (message: string | null) => void;
  releaseFirstReply: (subtaskId: string, text?: string) => void;
  setCancelInvocation: (cancel: ((tabId: string) => void) | null) => void;
  publish: (input: PromptRunInput, tabId: string, options?: PublishOptions) => void;
  getMessages: (tabId: string) => ChatMessage[];
  completionSubscriptionCount: () => number;
  seedHistory: (input: PromptRunInput, tabId: string, options: { content: string; status: TaskRunStatus; prompt?: string; assistantId?: string; sessionId?: string }) => void;
  parkedSubtaskIds: () => string[];
  parkedAttempts: () => Array<{ subtaskId: string; tabId: string; input: PromptRunInput }>;
  peekParked: (subtaskId: string) => { input: PromptRunInput; tabId: string } | null;
  cancelledTabs: string[];
  closeSubtaskTabAttempts: string[];
  closedSubtaskTabs: string[];
  setCloseSubtaskTabError: (message: string | null, failureCount?: number) => void;
  finishParked: (subtaskId: string, options?: PublishOptions) => void;
  releaseParked: (subtaskId: string) => void;
  releaseParkedIfPresent: (subtaskId: string) => boolean;
  releaseHeldMain: () => void;
  holdMain: () => Promise<void>;
  readTask: (taskId: string) => LoopTaskRecord | null;
  saveTask: (task: LoopTaskRecord) => void;
  removeTask: (taskId: string) => void;
  dispose: () => void;
};

type LoopPlusTaskPersistence = {
  create(task: LoopTaskRecord): LoopTaskRecord;
  read: LoopPlusRuntimeAdapterDeps["readTask"];
  save(task: LoopTaskRecord): void;
  update?: LoopPlusRuntimeAdapterDeps["updateTask"];
  remove(taskId: string): void | boolean;
};

export function seedMainParent(fixture: LoopPlusRuntimeFixture, id: string): void {
  fixture.saveTask({ id, cli: fixture.target.cli, sessionId: fixture.target.sessionId, workspaceKey: "workspace",
    taskStoreFile: fixture.storeFile, rootPrompt: "验收交付", schedulingMode: "event_driven", status: "running",
    createdAt: 1, updatedAt: 1, maxRounds: 10, currentRound: 0, communicationDir: fixture.rootDir,
    mainCommunicationFile: path.join(fixture.rootDir, "main.md"), subTasks: [], rounds: [],
    completionRoundSummaries: [], completionRequirementCoverage: [] });
}

export async function waitForLoopPlus(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`timed out: ${label}`);
}

export function createLoopPlusRuntimeFixture(options: {
  cli?: LoopPlusPromptTarget["cli"];
  cloneReview?: LoopPlusRuntimeAdapterDeps["cloneReview"];
  prepareReviewPermit?: LoopPlusRuntimeAdapterDeps["prepareReviewPermit"];
  appendSubtaskChat?: LoopPlusRuntimeAdapterDeps["appendSubtaskChat"];
  createPerformanceTrace?: LoopPlusRuntimeAdapterDeps["createPerformanceTrace"];
  maxConcurrency?: number;
  decisionSubtaskMax?: (taskId?: string) => number;
  loadedExtensionInstallPath?: LoopPlusRuntimeAdapterDeps["loadedExtensionInstallPath"];
  configId?: string | null;
  resolveThinkingMode?: LoopPlusRuntimeAdapterDeps["resolveThinkingMode"];
  executionRootFactory?: LoopPlusRuntimeAdapterDeps["createExecutionRoot"];
  findLegacyGrokExecutionCwd?: LoopPlusRuntimeAdapterDeps["findLegacyGrokExecutionCwd"];
  acquireAttemptExecution?: LoopPlusRuntimeAdapterDeps["acquireAttemptExecution"];
  prepareConfigLockResume?: () => Promise<void>;
  runConfigLockResume?: (execution: FirstLoopMainExecution, notifyStarted: () => void, signal?: AbortSignal) => Promise<void>;
  beforePromptStart?: (input: PromptRunInput) => Promise<void>;
  runPromptOverride?: LoopPlusRuntimeAdapterDeps["runPrompt"];
  assertNewTaskModeAvailable?: LoopPlusRuntimeAdapterDeps["assertNewTaskModeAvailable"];
  onSubtaskTargetCreated?: (target: LoopPlusPromptTarget) => void;
  readRuns?: LoopPlusRuntimeAdapterDeps["readRuns"];
  observeRunCompletions?: boolean;
  taskPersistence?: LoopPlusTaskPersistence;
  durableWake?: LoopPlusRuntimeAdapterDeps["durableWake"];
  commitOrdinaryRun?: LoopPlusRuntimeAdapterDeps["commitOrdinaryRun"];
  commitConfigLockResume?: LoopPlusRuntimeAdapterDeps["commitConfigLockResume"];
  taskPersistenceFactory?: (rootDir: string) => LoopPlusTaskPersistence;
  beforeRun?: (input: PromptRunInput) => Promise<void>;
  onSubtaskPreparationFailed?: LoopPlusRuntimeAdapterDeps["onSubtaskPreparationFailed"];
  onMainActivityChange?: LoopPlusRuntimeAdapterDeps["onMainActivityChange"];
  /** Same seam as the extension's persisted-task surface refresh. Existing callers omit it. */
  onTaskSurfaceRefresh?: (taskId: string) => void;
  isInvocationActive?: LoopPlusRuntimeAdapterDeps["isInvocationActive"];
  now?: LoopPlusRuntimeAdapterDeps["now"];
  hasRunningSubtaskTab?: LoopPlusRuntimeAdapterDeps["hasRunningSubtaskTab"];
  deliverOrphanNotice?: LoopPlusRuntimeAdapterDeps["deliverOrphanNotice"];
  revealClarification?: LoopPlusRuntimeAdapterDeps["revealClarification"];
  waitForClarification?: LoopPlusRuntimeAdapterDeps["waitForClarification"];
  /** Defaults to the ordinary fixture workspace. Production records use their real key. */
  activeWorkspaceKey?: () => string;
  holdSubtaskFirstReply?: boolean;
  reuseSubtaskTabs?: boolean;
  beforeCloseSubtaskTab?: (tabId: string) => Promise<void>;

} = {}): LoopPlusRuntimeFixture {
  const { createLoopPlusRuntimeAdapter } = require("../../../extensionHost/loopPlusRuntimeAdapter") as typeof import("../../../extensionHost/loopPlusRuntimeAdapter");
  const { createLoopPlusPersistedTaskRefresher } = require("../../../extensionHost/promptRunRuntime") as typeof import("../../../extensionHost/promptRunRuntime");
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "loop-plus-runtime-"));
  const storeFile = path.join(rootDir, "loop-tasks.json");
  const taskPersistence = options.taskPersistenceFactory?.(rootDir) ?? options.taskPersistence;
  const taskRecords = new Map<string, LoopTaskRecord>();
  const target: LoopPlusPromptTarget = { tabId: "tab-main", cli: options.cli ?? "codex", sessionId: "session" };
  const messages = new Map<string, ChatMessage[]>();
  const runs: TaskRunRecord[] = [];
  const completionListeners = new Set<(run: TaskRunRecord) => void>();
  const refreshes: LoopPlusRuntimeFixture["refreshes"] = [];
  const hostMessages: string[] = [];
  const completionMessages: LoopPlusRuntimeFixture["completionMessages"] = [];
  const refusals: string[] = [];
  const mainCalls: PromptRunInput[] = [];
  const attemptCalls: PromptRunInput[] = [];
  const heldFirstReplies = new Map<string, (text: string) => void>();
  const createdTaskIds: string[] = [];
  const createdSubtaskTargets: LoopPlusPromptTarget[] = [];
  const executionCwds: Array<string | undefined> = [];
  const rootsDisposed: number[] = [];
  const rootsCreated: number[] = [];
  const logs: LoopPlusRuntimeFixture["logs"] = [];
  const mainQueue: MainAction[] = [];
  const parked = new Map<string, ParkedAttempt>();
  let sequence = 0;
  let rootSequence = 0;
  let attemptAction: AttemptAction | null = null;
  let subtaskConversation = false;
  let compatible = true;
  let holdAbort = false;
  let rootFailure: string | null = null;
  let releaseMain: (() => void) | null = null;
  let subtaskTabOverride: string | null = null;
  let taskSequence = 0;
  let reportFailure: string | null = null;
  let cancelOverride: ((tabId: string) => void) | null = null;
  const removedTaskIds = new Set<string>();
  const cancelledTabs: string[] = [];
  const closeSubtaskTabAttempts: string[] = [];
  const closedSubtaskTabs: string[] = [];
  let closeSubtaskTabError: string | null = null;
  let closeSubtaskTabFailuresRemaining = 0;

  function nextId(prefix: string): string {
    sequence += 1;
    return `${prefix}-${sequence}`;
  }

  function bucket(tabId: string): ChatMessage[] {
    const existing = messages.get(tabId);
    if (existing) {
      return existing;
    }
    const created: ChatMessage[] = [];
    messages.set(tabId, created);
    return created;
  }

  function readTasks(): LoopTaskRecord[] {
    return [...taskRecords.values()];
  }

  function writeTasks(tasks: LoopTaskRecord[]): void {
    taskRecords.clear();
    for (const task of tasks) taskRecords.set(task.id, task);
  }

  function readTask(taskId: string, readOptions?: import("../../../loopTaskStore").LoopTaskStoreReadOptions): LoopTaskRecord | null {
    if (removedTaskIds.has(taskId)) {
      readOptions?.onUnavailable?.("task-not-found");
      return null;
    }
    let unavailableReported = false;
    const optionsWithUnavailable = readOptions ? { ...readOptions, onUnavailable: (reason: import("../../../loopTaskStore").LoopTaskReadUnavailableReason) => {
      unavailableReported = true;
      readOptions.onUnavailable?.(reason);
    } } : undefined;
    const task = taskPersistence ? taskPersistence.read(taskId, optionsWithUnavailable) : taskRecords.get(taskId) ?? null;
    if (!task && !unavailableReported) readOptions?.onUnavailable?.("task-not-found");
    return task;
  }

  function saveTask(task: LoopTaskRecord): void {
    removedTaskIds.delete(task.id);
    if (taskPersistence) { taskPersistence.save(task); return; }
    const tasks = readTasks().filter((item) => item.id !== task.id);
    tasks.push(task);
    writeTasks(tasks);
  }

  function releaseInvocation(tabId: string): void {
    if (tabId === target.tabId && releaseMain) {
      const release = releaseMain;
      releaseMain = null;
      release();
    }
    if (holdAbort) {
      return;
    }
    for (const [subtaskId, attempt] of Array.from(parked.entries())) {
      if (attempt.tabId === tabId) {
        parked.delete(subtaskId);
        attempt.done();
      }
    }
  }

  function publish(input: PromptRunInput, tabId: string, options: PublishOptions = {}): void {
    const createdAt = typeof options.createdAt === "number"
      ? options.createdAt
      : (options.late ? 1 : Date.now());
    const userCreatedAt = typeof options.userCreatedAt === "number" ? options.userCreatedAt : createdAt;
    const runStartedAt = typeof options.runStartedAt === "number" ? options.runStartedAt : createdAt;
    const runEndedAt = typeof options.runEndedAt === "number" ? options.runEndedAt : createdAt;
    const prompt = options.prompt ?? input.displayPrompt;
    if (!options.late) {
      bucket(tabId).push({
        id: nextId("user"),
        role: "user",
        content: input.displayPrompt,
        createdAt: userCreatedAt,
        merge: false,
        taskRole: input.taskRole,
        loopTaskId: input.loopTaskId,
        loopRound: input.loopRound,
        loopSubtaskId: input.loopSubtaskId,
        loopAttemptId: options.attemptId ?? input.loopAttemptId,
      });
    }
    if (typeof options.content === "string") {
      bucket(tabId).push({
        id: options.assistantId ?? nextId("assistant"),
        role: "assistant",
        content: options.content,
        createdAt,
        taskRole: input.taskRole,
        loopTaskId: input.loopTaskId,
        loopRound: input.loopRound,
        loopSubtaskId: input.loopSubtaskId,
        loopAttemptId: options.attemptId ?? input.loopAttemptId,
      });
    }
    if (options.status) {
      const runTarget = createdSubtaskTargets.find((item) => item.tabId === tabId) ?? target;
      const run: TaskRunRecord = {
        id: options.runId ?? nextId("run"),
        cli: runTarget.cli,
        sessionId: runTarget.sessionId,
        prompt,
        startedAt: runStartedAt,
        endedAt: runEndedAt,
        durationMs: Math.max(0, runEndedAt - runStartedAt),
        status: options.status,
        failureDetail: options.failureDetail,
        taskRole: input.taskRole,
        loopTaskId: input.loopTaskId,
        loopRound: input.loopRound,
        loopSubtaskId: input.loopSubtaskId,
        loopAttemptId: options.attemptId ?? input.loopAttemptId,
      };
      runs.push(run);
      completionListeners.forEach((listener) => listener(run));
    }
  }

  function releaseParked(subtaskId: string): void {
    const attempt = parked.get(subtaskId);
    if (!attempt) {
      throw new Error(`no parked attempt for ${subtaskId}`);
    }
    parked.delete(subtaskId);
    attempt.done();
  }

  function finishParked(subtaskId: string, options: PublishOptions = {}): void {
    const attempt = parked.get(subtaskId);
    if (!attempt) {
      throw new Error(`no parked attempt for ${subtaskId}`);
    }
    publish(attempt.input, attempt.tabId, options);
    releaseParked(subtaskId);
  }

  const fixturePrompt: LoopPlusRuntimeAdapterDeps["runPrompt"] = async (input, promptOptions) => {
      if (options.runPromptOverride) return options.runPromptOverride(input, promptOptions);
      await options.beforeRun?.(input);
      if (options.beforePromptStart) {
        await options.beforePromptStart(input);
      }
      if (promptOptions?.isAborted?.()) {
        return;
      }
      promptOptions?.onStarted?.();
      const tabId = promptOptions?.targetTabId ?? target.tabId;
      executionCwds.push(input.executionCwd);
      if (input.taskRole === "subtask") {
        attemptCalls.push(input);
        const subtaskId = input.loopSubtaskId ?? input.displayPrompt;
        const publishFirstReply = (text: string) => input.onLoopPlusAssistantReply?.(text);
        if (options.holdSubtaskFirstReply) heldFirstReplies.set(subtaskId, publishFirstReply);
        else publishFirstReply("子任务已开始处理。");
        if (attemptAction) { await attemptAction(input, tabId); return; }
        await new Promise<void>((resolve) => {
          parked.set(input.loopSubtaskId ?? input.displayPrompt, { input, tabId, done: resolve });
        });
        return;
      }
      mainCalls.push(input);
      const action = mainQueue.shift();
      if (!action) {
        throw new Error(`unexpected Loop+ main call ${mainCalls.length}`);
      }
      await action(input, tabId);
    };
  const adapter: LoopPlusRuntimeAdapter = createLoopPlusRuntimeAdapter({
    cloneReview: options.cloneReview,
    prepareReviewPermit: options.prepareReviewPermit,
    appendSubtaskChat: options.appendSubtaskChat,
    createPerformanceTrace: options.createPerformanceTrace,
    acquireAttemptExecution: options.acquireAttemptExecution,
    now: options.now,
    log: (event, detail) => { logs.push({ event, detail }); },
    isInvocationActive: options.isInvocationActive,
    hasRunningSubtaskTab: options.hasRunningSubtaskTab,
    deliverOrphanNotice: options.deliverOrphanNotice,
    onMainActivityChange: options.onMainActivityChange,
    revealClarification: options.revealClarification,
    waitForClarification: options.waitForClarification,
    getActiveConfigIdForCli: () => options.configId ?? null,
    maxConcurrency: options.maxConcurrency,
    decisionSubtaskMax: options.decisionSubtaskMax,
    loadedExtensionInstallPath: options.loadedExtensionInstallPath,
    delay: async () => undefined,
    readTask,
    assertNewTaskModeAvailable: options.assertNewTaskModeAvailable ?? (() => undefined),
    createTask: ({ cli, rootPrompt, sessionId, snapshot, prompt }) => {
      taskSequence += 1;
      const taskId = `${path.basename(rootDir)}-${taskSequence}`;
      createdTaskIds.push(taskId);
      const now = Date.now();
      const communicationDir = path.join(rootDir, "comm", taskId);
      fs.mkdirSync(communicationDir, { recursive: true });
      const task: LoopTaskRecord = {
        id: taskId,
        cli,
        workspaceKey: "workspace",
        taskStoreFile: storeFile,
        rootPrompt,
        schedulingMode: "event_driven",
        loopPlus: snapshot,
        ...(prompt.loopPlusAcceptancePlan ? { loopPlusAcceptancePlan: prompt.loopPlusAcceptancePlan } : {}),
        status: "running",
        createdAt: now,
        updatedAt: now,
        maxRounds: 20,
        currentRound: 0,
        communicationDir,
        mainCommunicationFile: path.join(communicationDir, "main.md"),
        sessionId,
        activeSubtaskId: null,
        activeSubtaskIds: [],
        subTasks: [],
        rounds: [],
        supplementalRequirements: [],
        completionRoundSummaries: [],
        completionRequirementCoverage: [],
      };
      if (taskPersistence) return taskPersistence.create(task);
      saveTask(task);
      return readTask(taskId) ?? task;
    },
    durableWake: options.durableWake,
    commitOrdinaryRun: options.commitOrdinaryRun,
    commitConfigLockResume: options.commitConfigLockResume,
    updateTask: createLoopPlusPersistedTaskRefresher({
      updateTask: (taskId: string, patch: Partial<LoopTaskRecord>) => {
        if (taskPersistence?.update) return taskPersistence.update(taskId, patch);
        const existing = readTask(taskId);
        if (!existing) {
          return null;
        }
        saveTask({
          ...existing,
          ...patch,
          id: existing.id,
          updatedAt: typeof patch.updatedAt === "number" ? patch.updatedAt : Date.now(),
        });
        return readTask(taskId);
      },
      refreshTaskSurfaces: (taskId: string) => {
        const task = readTask(taskId);
        refreshes.push({
          taskId,
          snapshot: task?.loopPlus as LoopPlusSchedulerSnapshot | undefined,
        });
        options.onTaskSurfaceRefresh?.(taskId);
      },
    }),
    appendHostMessage: (_target, message) => {
      hostMessages.push(message);
    },
    appendCompletionMessages: (promptTarget, task) => {
      completionMessages.push({ target: promptTarget, task });
    },
    prepareCommunication: (task, subtask, round) => {
      const filePath = path.join(task.communicationDir, `round-${round}-${subtask.id}.md`);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      if (!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, `# ${subtask.id}\n`, "utf8");
      }
      return filePath;
    },
    appendAttemptReport: (filePath, content) => {
      if (reportFailure) {
        const message = reportFailure;
        reportFailure = null;
        throw new Error(message);
      }
      if (!filePath.startsWith(rootDir)) {
        throw new Error(`attempt report escaped the fixture directory: ${filePath}`);
      }
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.appendFileSync(filePath, content, "utf8");
    },
    runPrompt: async (input, promptOptions) => {
      if (!promptOptions?.firstMainExecution) return fixturePrompt(input, promptOptions);
      if (options.prepareConfigLockResume) await options.prepareConfigLockResume();
      if (promptOptions.isAborted?.()) return;
      if (options.runConfigLockResume) {
        await options.runConfigLockResume(promptOptions.firstMainExecution, () => promptOptions.onStarted?.(), promptOptions.signal);
        await fixturePrompt(input, { ...promptOptions, onStarted: undefined });
      } else {
        const prepared = await promptOptions.firstMainExecution.prepare();
        prepared.commit();
        prepared.afterSend();
        await fixturePrompt(input, promptOptions);
      }
    },
    getMessages: (promptTarget) => bucket(promptTarget.tabId),
    readRuns: options.readRuns ?? (() => runs),
    subscribeRunCompletion: options.observeRunCompletions === false ? undefined : (listener) => {
      completionListeners.add(listener);
      return () => { completionListeners.delete(listener); };
    },
    resolveThinkingMode: options.resolveThinkingMode ?? (() => "low"),
    findLegacyGrokExecutionCwd: options.findLegacyGrokExecutionCwd,
    createExecutionRoot: (grokExecutionRootId, useWorkspaceCwd, grokExecutionCwd) => {
      if (rootFailure) {
        throw new Error(rootFailure);
      }
      rootSequence += 1;
      const rootId = rootSequence;
      rootsCreated.push(rootId);
      const root = options.executionRootFactory?.(grokExecutionRootId, useWorkspaceCwd, grokExecutionCwd);
      return {
        cwd: root?.cwd ?? path.join(rootDir, `root-${rootId}`),
        workspaceCwd: root?.workspaceCwd,
        isolateProjectInstructions: root?.isolateProjectInstructions,
        dispose: async () => {
          const result = root ? await root.dispose() : { ok: true as const, retainedDirectory: false };
          rootsDisposed.push(rootId);
          return result;
        },
      };
    },
    createSubtaskTarget: (cli, targetOptions) => {
      const reusable = options.reuseSubtaskTabs && targetOptions?.reuseExistingTab
        ? [...createdSubtaskTargets].reverse().find((previous) => previous.cli === cli
          && previous.loopTaskId === targetOptions.loopTaskId && previous.loopSubtaskId === targetOptions.loopSubtaskId
          && previous.sessionId === (targetOptions.sessionId ?? null) && !closedSubtaskTabs.includes(previous.tabId))
        : undefined;
      const created = {
        tabId: subtaskTabOverride ?? reusable?.tabId ?? nextId("subtab"),
        cli,
        sessionId: targetOptions?.sessionId ?? null,
        loopTaskId: targetOptions?.loopTaskId,
        loopSubtaskId: targetOptions?.loopSubtaskId,
        reuseExistingTab: targetOptions?.reuseExistingTab,
      };
      createdSubtaskTargets.push(created);
      options.onSubtaskTargetCreated?.(created);
      return created;
    },
    onSubtaskPreparationFailed: options.onSubtaskPreparationFailed,
    closeSubtaskTab: async (tabId) => {
      closeSubtaskTabAttempts.push(tabId);
      await options.beforeCloseSubtaskTab?.(tabId);
      if (closeSubtaskTabError && closeSubtaskTabFailuresRemaining > 0) {
        closeSubtaskTabFailuresRemaining -= 1;
        throw new Error(closeSubtaskTabError);
      }
      closedSubtaskTabs.push(tabId);
      messages.delete(tabId);
    },
    cancelInvocation: (tabId) => {
      cancelledTabs.push(tabId);
      if (cancelOverride) {
        cancelOverride(tabId);
        return;
      }
      releaseInvocation(tabId);
    },
    resolveSessionId: (promptTarget) => promptTarget.sessionId,
    activeWorkspaceKey: options.activeWorkspaceKey ?? (() => "workspace"),
    isSubtaskConversation: () => subtaskConversation,
    isTaskCompatible: () => compatible,
    bindResumeTarget: (taskId, cli, sessionId) => {
      const existing = readTask(taskId);
      if (!existing) {
        return null;
      }
      saveTask({ ...existing, cli, sessionId, updatedAt: Date.now() });
      return readTask(taskId);
    },
    hiddenContinuePrompt: () => "continue",
    normalizeContinuePrompt: (prompt) => {
      const normalized = prompt.trim();
      return normalized || null;
    },
    appendRefusal: (_promptTarget, kind) => {
      refusals.push(kind);
    },
  });

  return {
    rootDir,
    storeFile,
    target,
    adapter,
    refreshes,
    hostMessages,
    completionMessages,
    refusals,
    mainCalls,
    attemptCalls,
    createdTaskIds,
    createdSubtaskTargets,
    rootsDisposed,
    rootsCreated,
    logs,
    executionCwds,
    getMessages: bucket,
    completionSubscriptionCount: () => completionListeners.size,
    queueMain: (action) => {
      mainQueue.push(action);
    },
    setAttemptAction: (action) => {
      attemptAction = action;
    },
    setSubtaskConversation: (value) => {
      subtaskConversation = value;
    },
    setCompatible: (value) => {
      compatible = value;
    },
    setHoldAbort: (value) => {
      holdAbort = value;
    },
    setRootFailure: (message) => {
      rootFailure = message;
    },
    setSubtaskTab: (tabId) => {
      subtaskTabOverride = tabId;
    },
    setReportFailure: (message) => {
      reportFailure = message;
    },
    releaseFirstReply: (subtaskId, text = "子任务已开始处理。") => {
      const publishFirstReply = heldFirstReplies.get(subtaskId);
      if (!publishFirstReply) throw new Error(`no held first reply for ${subtaskId}`);
      publishFirstReply(text);
      if (text.trim()) heldFirstReplies.delete(subtaskId);
    },
    setCancelInvocation: (cancel) => {
      cancelOverride = cancel;
    },
    publish,
    seedHistory: (input, tabId, options) => {
      const createdAt = Date.now() - 60_000;
      bucket(tabId).push({
        id: options.assistantId ?? nextId("old-assistant"),
        role: "assistant",
        content: options.content,
        createdAt,
        taskRole: input.taskRole,
        loopTaskId: input.loopTaskId,
        loopRound: input.loopRound ?? 1,
        loopSubtaskId: input.loopSubtaskId,
        loopAttemptId: input.loopAttemptId,
      });
      runs.push({
        id: nextId("old-run"),
        cli: "codex",
        sessionId: options.sessionId ?? target.sessionId,
        prompt: options.prompt ?? input.displayPrompt,
        startedAt: createdAt,
        endedAt: createdAt,
        durationMs: 0,
        status: options.status,
        taskRole: input.taskRole,
        loopTaskId: input.loopTaskId,
        loopRound: input.loopRound ?? 1,
        loopSubtaskId: input.loopSubtaskId,
        loopAttemptId: input.loopAttemptId,
      });
    },
    parkedSubtaskIds: () => Array.from(parked.keys()),
    parkedAttempts: () => Array.from(parked.entries()).map(([subtaskId, attempt]) => ({
      subtaskId,
      tabId: attempt.tabId,
      input: attempt.input,
    })),
    peekParked: (subtaskId) => {
      const attempt = parked.get(subtaskId);
      if (!attempt) {
        return null;
      }
      return { input: attempt.input, tabId: attempt.tabId };
    },
    cancelledTabs,
    closeSubtaskTabAttempts,
    closedSubtaskTabs,
    setCloseSubtaskTabError: (message, failureCount = 1) => {
      closeSubtaskTabError = message;
      closeSubtaskTabFailuresRemaining = message ? Math.max(0, Math.floor(failureCount)) : 0;
    },
    finishParked,
    releaseParked,
    releaseParkedIfPresent: (subtaskId) => {
      if (!parked.has(subtaskId)) return false;
      releaseParked(subtaskId);
      return true;
    },
    releaseHeldMain: () => {
      const release = releaseMain;
      releaseMain = null;
      release?.();
    },
    holdMain: () => new Promise((resolve) => {
      releaseMain = resolve;
    }),
    readTask,
    saveTask,
    removeTask: (taskId) => {
      if (taskPersistence) {
        if (taskPersistence.remove(taskId) === false) throw new Error(`task persistence refused removal: ${taskId}`);
        removedTaskIds.add(taskId);
        return;
      }
      writeTasks(readTasks().filter((item) => item.id !== taskId));
      removedTaskIds.add(taskId);
    },
    dispose: () => {
      fs.rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

type LoopPlusStopRunner = {
  loopTaskId?: string;
  taskRole?: "main" | "subtask";
  messageTarget: [];
  stop: () => void;
};

type LoopPlusStopContext = {
  taskRole: "main" | "subtask" | null;
  loopTaskId: string | null;
};

type LoopPlusNotedTask = {
  id: string;
  schedulingMode?: string;
  status?: string;
};

type LoopPlusStopScriptExports = {
  cancelInvocation: (tabId: string) => void;
  stopRunForTab: (tabId: string | null) => void;
  stopLoopRunsForTask: (taskId: string) => void;
  preemptActivePromptRun: (tabId: string) => void;
};

export type LoopPlusExtensionStopHarness = {
  wiredCancelSource: string;
  cancelInvocation: (tabId: string) => void;
  stopRunForTab: (tabId: string | null) => void;
  stopLoopRunsForTask: (taskId: string) => void;
  preemptActivePromptRun: (tabId: string) => void;
  noteTab: (tabId: string, context: LoopPlusStopContext) => void;
  noteTask: (task: LoopPlusNotedTask) => void;
  attachInteractive: (tabId: string, spec: { loopTaskId?: string; taskRole?: "main" | "subtask"; onStop?: () => void }) => void;
  attachParallel: (tabId: string, spec: { loopTaskId?: string; taskRole?: "main" | "subtask"; onStop?: () => void }) => void;
  attachPrimary: (tabId: string, spec: { loopTaskId?: string; taskRole?: "main" | "subtask"; onStop?: () => void }) => void;
  stoppedTabs: string[];
  delegationStopTabIds: string[];
  fallbackTaskIds: string[];
  userStopSources: unknown[];
  parentStopIds: string[];
};

function extensionSourcePath(): string {
  const candidates = [
    path.join(process.cwd(), "src", "extension.ts"),
    path.resolve(__dirname, "../../../../src/extension.ts"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error("src/extension.ts was not found for Loop+ stop closure extraction");
}

function extractFunctionText(sourceFile: ts.SourceFile, name: string): string {
  let text = "";
  const visit = (node: ts.Node): void => {
    if (text) {
      return;
    }
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      text = node.getText(sourceFile);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (!text) {
    throw new Error(`extension.ts is missing ${name}`);
  }
  return text;
}

function extractWiredCancel(sourceFile: ts.SourceFile): string {
  let text = "";
  const visit = (node: ts.Node): void => {
    if (text) {
      return;
    }
    if (
      ts.isCallExpression(node)
      && ts.isIdentifier(node.expression)
      && node.expression.text === "createLoopPlusRuntimeAdapter"
      && node.arguments[0]
      && ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      for (const property of node.arguments[0].properties) {
        if (
          ts.isPropertyAssignment(property)
          && ts.isIdentifier(property.name)
          && property.name.text === "cancelInvocation"
        ) {
          text = property.initializer.getText(sourceFile);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  if (!text) {
    throw new Error("extension.ts does not wire cancelInvocation into the Loop+ adapter");
  }
  return text;
}

export function createLoopPlusExtensionStopHarness(options: {
  getHost: () => { stopParent: (taskId: string) => void };
  readTask?: (taskId: string) => LoopTaskRecord | null;
}): LoopPlusExtensionStopHarness {
  const sourceText = fs.readFileSync(extensionSourcePath(), "utf8");
  const sourceFile = ts.createSourceFile("extension.ts", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const functionNames = [
    "stopLoopPlusInvocationRunner",
    "cancelLoopPlusInvocation",
    "stopRunForTab",
    "stopLoopPlusParent",
    "resolveLoopPlusParentStopContext",
    "resolveConversationTabRunContext",
    "preemptActivePromptRun",
    "stopLoopRunsForTask",
    "resolvePrimaryLoopTaskId",
    "collectRunningLoopTaskIds",
    "resolveLoopConversationTabContextFromParallelRun",
    "resolveLoopConversationTabContextFromInteractiveRun",
  ];
  const wiredCancelSource = extractWiredCancel(sourceFile);
  const {
    normalizeLoopTaskId,
    resolveLoopConversationTabContextFromMessages,
    resolveLoopRunConversationTabContext,
  } = require("../../../panelStateBuilder") as typeof import("../../../panelStateBuilder");
  const {
    shouldCloseLoopPlusParentGateBeforeAbort,
  } = require("../../../extensionHost/promptRunRuntime") as typeof import("../../../extensionHost/promptRunRuntime");
  const {
    createClassicLoopOrphanWakeHandoff,
  } = require("../../../extensionHost/loopOrphanNoticeReceiver") as typeof import("../../../extensionHost/loopOrphanNoticeReceiver");
  const interactiveRunsByTabId = new Map<string, LoopPlusStopRunner>();
  const parallelRunsByTabId = new Map<string, LoopPlusStopRunner>();
  const contexts = new Map<string, LoopPlusStopContext>();
  const extraTasks = new Map<string, LoopPlusNotedTask>();
  const stoppedTabs: string[] = [];
  const delegationStopTabIds: string[] = [];
  const fallbackTaskIds: string[] = [];
  const userStopSources: unknown[] = [];
  const parentStopIds: string[] = [];
  const primary: { tabId: string | null; onStop: (() => void) | null } = { tabId: null, onStop: null };
  const script = [
    ...functionNames.map((name) => extractFunctionText(sourceFile, name)),
    "function getPrimaryRunTabId() { return primary.tabId; }",
    "function isPrimaryRunActive() { return Boolean(primary.tabId); }",
    "function stopParallelRunForTab(tabId) {",
    "  const run = parallelRunsByTabId.get(tabId);",
    "  if (!run) return false;",
    "  parallelRunsByTabId.delete(tabId);",
    "  stoppedTabs.push(tabId);",
    "  run.stop();",
    "  return true;",
    "}",
    "function stopActiveRun() {",
    "  if (!primary.tabId) return;",
    "  const tabId = primary.tabId;",
    "  const onStop = primary.onStop;",
    "  primary.tabId = null;",
    "  primary.onStop = null;",
    "  activeTaskRun = null;",
    "  stoppedTabs.push(tabId);",
    "  if (onStop) onStop();",
    "}",
    "function getConversationTabById(tabId) {",
    "  if (!contexts.has(tabId)) return null;",
    "  return { id: tabId, cli: 'codex' };",
    "}",
    "function resolveConversationTabLoopContext(tab) {",
    "  return contexts.get(tab.id) || { taskRole: null, loopTaskId: null };",
    "}",
    "function readLoopTaskRecord(taskId) {",
    "  const live = readLiveTask(taskId);",
    "  if (live) return live;",
    "  return extraTasks.get(taskId) || null;",
    "}",
    "function markLoopTaskStoppedByUser(taskId, source) {",
    "  fallbackTaskIds.push(taskId);",
    "  userStopSources.push(source);",
    "  return null;",
    "}",
    "function postPanelState() { return Promise.resolve(); }",
    "const promptAutoRepairController = { isRepairing: () => false, cancel: () => {} };",
    "function getLoopPlusOrchestrationHost() {",
    "  return {",
    "    stopParent(taskId) {",
    "      parentStopIds.push(taskId);",
    "      hostProvider().stopParent(taskId);",
    "    },",
    "  };",
    "}",
    `const __wiredCancel = ${wiredCancelSource};`,
    "const __exports = {",
    "  cancelInvocation: __wiredCancel,",
    "  stopRunForTab: stopRunForTab,",
    "  stopLoopRunsForTask: stopLoopRunsForTask,",
    "  preemptActivePromptRun: preemptActivePromptRun,",
    "};",
    "__exports",
  ].join("\n");
  const compiled = ts.transpileModule(script, {
    compilerOptions: {
      module: ts.ModuleKind.None,
      target: ts.ScriptTarget.ES2020,
      strict: false,
    },
  }).outputText;
  const sandbox = {
    isLoopPlusWakeEnabled,
    shouldCloseLoopPlusParentGateBeforeAbort,
    vibeDelegationHost: {
      stop(tabId: string) {
        delegationStopTabIds.push(tabId);
      },
    },
    loopMainQuestionQueue: createLoopMainQuestionQueue(),
    piAutoCompactionRuns: new Map(),
    normalizeLoopTaskId,
    resolveLoopRunConversationTabContext,
    resolveLoopConversationTabContextFromMessages,
    interactiveRunsByTabId,
    parallelRunsByTabId,
    loopPlusParentGateDepth: 0,
    activeTaskRun: null as {
      loopTaskId?: string;
      taskRole?: "main" | "subtask";
    } | null,
    activeMessageTarget: null as unknown[] | null,
    primaryPromptRunController: {
      get activeTaskRun() {
        return sandbox.activeTaskRun;
      },
      set activeTaskRun(value) {
        sandbox.activeTaskRun = value;
      },
      get activeMessageTarget() {
        return sandbox.activeMessageTarget;
      },
      set activeMessageTarget(value) {
        sandbox.activeMessageTarget = value;
      },
    },
    loopOrchestrationOwnership: {
      collectTaskIds: (): string[] => [],
    },
    classicRecoveryStarts: new Set<string>(),
    classicLoopOrphanWake: createClassicLoopOrphanWakeHandoff(),
    loopModelSwitchResumeCoordinator: { collectRunningTaskIds: () => new Set<string>() },
    loopPlusRuntimeAdapter: null,
    parentStopIds,
    fallbackTaskIds,
    userStopSources,
    stoppedTabs,
    hostProvider: () => options.getHost(),
    readLiveTask: (taskId: string) => options.readTask?.(taskId) ?? null,
    extraTasks,
    contexts,
    primary,
  };
  const context = vm.createContext(sandbox);
  const compiledExports = vm.runInContext(compiled, context) as LoopPlusStopScriptExports;
  return {
    wiredCancelSource,
    cancelInvocation: (tabId) => compiledExports.cancelInvocation(tabId),
    stopRunForTab: (tabId) => compiledExports.stopRunForTab(tabId),
    stopLoopRunsForTask: (taskId) => compiledExports.stopLoopRunsForTask(taskId),
    preemptActivePromptRun: (tabId) => compiledExports.preemptActivePromptRun(tabId),
    noteTab: (tabId, tabContext) => {
      contexts.set(tabId, tabContext);
    },
    noteTask: (task) => {
      extraTasks.set(task.id, task);
    },
    attachInteractive: (tabId, spec) => {
      interactiveRunsByTabId.set(tabId, {
        loopTaskId: spec.loopTaskId,
        taskRole: spec.taskRole,
        messageTarget: [],
        stop: () => {
          if (!interactiveRunsByTabId.has(tabId)) {
            return;
          }
          interactiveRunsByTabId.delete(tabId);
          stoppedTabs.push(tabId);
          spec.onStop?.();
        },
      });
    },
    attachParallel: (tabId, spec) => {
      parallelRunsByTabId.set(tabId, {
        loopTaskId: spec.loopTaskId,
        taskRole: spec.taskRole,
        messageTarget: [],
        stop: () => {
          spec.onStop?.();
        },
      });
    },
    attachPrimary: (tabId, spec) => {
      primary.tabId = tabId;
      primary.onStop = spec.onStop ?? null;
      sandbox.activeTaskRun = {
        loopTaskId: spec.loopTaskId,
        taskRole: spec.taskRole,
      };
    },
    stoppedTabs,
    delegationStopTabIds,
    fallbackTaskIds,
    userStopSources,
    parentStopIds,
  };
}
