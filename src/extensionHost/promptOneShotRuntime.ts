import {
  buildPromptHumanInteractionContinuation,
  buildPromptHumanInteractionSubmissionMessage,
  requestPromptHumanInteraction,
} from "./promptHumanInteraction";
import { splitConfiguredCliCommand } from "../cli/commandResolution";
import { appendBoundedUtf8Text } from "../boundedText";
import {
  buildCliArgs,
  buildProcessLabel,
  createOpenCodeStreamActivityTracker,
  isOpenCodePlaceholderText,
  extractOpenCodeRuntimeSessionId,
  parseOpenCodeRunOutput,
  parseOpenCodeVisibleStreamEvents,
  recoverOpenCodeMissingAssistantOutput,
  runCliStream,
  type OpenCodeVisibleStreamEvent,
  type RunProcess,
} from "../cli/commandRunner";
import { getCliArgs, getCliCommand, getDebugLogging } from "../cli/config";
import { isCliCommandRepairableError } from "../cli/cliCommandRepair";
import type { OpenCodeTaskListItem } from "../cli/openCodeTaskList";
import {
  createOpenCodeSubagentMonitor,
  OPENCODE_SUBAGENT_POLL_INTERVAL_MS,
  type OpenCodeSubagentMonitor,
} from "../cli/openCodeSubagentMonitor";
import { resolveOpenCodeOneShotWatchdogTimeoutMs } from "../cli/opencodewatchdog";
import { createOpenCodeContextUsageTracker, type OpenCodeContextUsage } from "../cli/openCodeContextUsage";
import { resolveOpenCodeContextWindow, type ResolveOpenCodeThinkingCapabilityOptions } from "../cli/openCodeModelCapabilities";
import type { LoopMainAutoCompactRequest } from "../loopMainAutoCompact";
import type { CliName, ThinkingMode } from "../cli/types";
import { hasAssistantFinalConclusionAfterMessage } from "../finalConclusion";
import { buildHiddenRetryFailureMessage, getHiddenRetryDelayMs, resetHiddenRetryCountOnRecoveredReply } from "../hiddenRetry";
import { type I18nKey } from "../i18n";
import {
  buildNaturalLanguageHumanInteractionRequest,
  type HumanInteractionRequest,
  type HumanInteractionSubmission,
} from "../humanInteraction";
import { logCliRaw, logCliStream, logDebug, logError, logInfo, sanitizeEnv } from "../logger";
import { createLoopSubtaskFailure, type LoopSubtaskFailure } from "../loopSubtaskFailure";
import { resolveOpenCodeSuccessfulExitOutcome, shouldRecoverOpenCodeLoopMainSessionInFreshSession } from "../openCodeRunCompletion";
import {
  appendHiddenRetryErrorTraceMessage,
  buildHiddenRetryLimitMessage,
  buildHiddenRetryQueuedMessage,
  buildHiddenRetryStartedMessage,
  getAttemptFailureMessage,
  getErrorInfo,
  HIDDEN_RETRY_MAX_RETRIES,
  isHiddenRetryEligibleAttempt,
  waitForHiddenRetryDelay,
} from "../promptRetry";
import { buildHiddenRetryPrompt, buildThinkingPrompt, readVibeFinalText, redactPromptArg } from "../promptRuntime";
import type { LoopTaskRole, RunActivity, TaskRunDraft, TaskRunStatus } from "../promptRunState";
import { extractSessionId } from "../sessionLifecycle";
import { createSubagentProgressController, type SubagentProgressLabels } from "../subagentProgress";
import type { TraceMessageKind } from "../traceDisplay";
import type { ChatMessage } from "../webview/types";
import { buildCliCommandNotFoundMessage } from "../webviewCommandCoordinator";
import type { PromptRunInput, PromptRunTarget } from "../promptRunTypes";
import type {
  OpenCodeRuntimePreparation,
  OpenCodeRuntimePreparationInput,
  PreparedOpenCodeSubagentRuntime,
  PromptRunExecutionOptions,
} from "./promptExecutionShared";
import { createUnsupportedPromptRuntimeError, resolvePromptRuntimeCapability } from "./promptExecutionShared";
import { runOpenCodePromptTemplate } from "./openCodePromptRunTemplate";
import { createOpenCodePromptSubagentMonitor } from "./openCodePromptSubagentMonitor";

const OPENCODE_JSONL_PENDING_LINE_MAX_BYTES = 64 * 1024;

type OpenCodeRunOutput = ReturnType<typeof parseOpenCodeRunOutput>;

type PromptOneShotRuntimeHostDeps = {
  resolveOpenCodeContextWindow?: typeof resolveOpenCodeContextWindow;
  AI_TASK_RAW_OUTPUT_MAX_BYTES: number;
  adoptFreshOpenCodeLoopRecoverySession: (options: {
    sessionId: string;
    previousSessionId: string | null;
    tabId: string;
    messageTarget: ChatMessage[];
    loopTaskId: string;
  }) => ChatMessage[];
  appendAssistantChunk: (chunk: string, kind?: ChatMessage["kind"]) => ChatMessage | void;
  appendCompletionMessage: (status: TaskRunStatus, options?: { failureDetail?: string; failure?: LoopSubtaskFailure; holdVibeTurn?: boolean }) => void;
  appendMessageToStore: (target: ChatMessage[], message: ChatMessage) => void;
  appendSystemMessage: (content: string) => void;
  appendTraceLines: (chunk: string) => void;
  appendTraceMessage: (content: string, kind?: TraceMessageKind, options?: {
    merge?: boolean;
    persist?: boolean;
    forceTraceBubble?: boolean;
    taskListItems?: OpenCodeTaskListItem[];
  }) => void;
  applyProcessTitle: (runId: string, cli: CliName, sessionId: string | null) => void;
  applyThinkingWorkspaceFiles: (cli: CliName, thinkingMode: ThinkingMode, cwd?: string) => void;
  buildOpenCodeFailureMessage: (output: OpenCodeRunOutput, fallbackMessage: string) => string;
  buildOpenCodeMissingFinalConclusionMessage: (output: OpenCodeRunOutput) => string;
  buildSubagentProgressLabels: () => SubagentProgressLabels;
  buildUserChatMessage: (input: PromptRunInput, createdAt: number, messageId: string) => ChatMessage;
  captureSessionFromBuffer: (cli: CliName, buffer: string, draftSessionId?: string) => boolean;
  cancelHumanInteractionForTab: (tabId: string, statusText?: string) => void;
  clearActiveRun: () => void;
  createDisabledOpenCodeSubagentMonitor: () => OpenCodeSubagentMonitor;
  createMessageId: () => string;
  flushTraceBuffer: () => void;
  getActiveRunId: () => string | undefined;
  getActiveTaskRun: () => TaskRunDraft | null;
  getEffectiveThinkingMode: (cli: CliName, model?: string | null) => ThinkingMode;
  getGlobalHumanInteractionEnabled: () => boolean;
  getPendingSessionDraft: (tabId: string, cli: CliName) => { messages: ChatMessage[] };
  killActiveProcess: () => void;
  loadSessionMessages: (cli: CliName, sessionId: string) => ChatMessage[];
  logCliStartup: (payload: {
    cli: CliName;
    cwd?: string;
    command: string;
    args: string[];
    env: Record<string, string>;
    mode: "one-shot" | "interactive";
  }) => void;
  maybeAutoCompactContextAfterPromptSuccess: (
    target: PromptRunTarget,
    sessionId: string | null,
    durationMs: number | null | undefined,
    options?: LoopMainAutoCompactRequest,
  ) => Promise<void>;
  maybePersistLongTermMemoryFromRun: (options: {
    status: TaskRunStatus;
    cli: CliName;
    prompt: string;
    messages: readonly ChatMessage[];
    taskRole?: LoopTaskRole;
    loopTaskId?: string;
    loopRound?: number;
    loopSubtaskId?: string;
    skip?: boolean;
  }) => void;
  persistActiveMessages: () => void;
  prepareOpenCodeRuntime: (input?: string | null | OpenCodeRuntimePreparationInput) => Promise<OpenCodeRuntimePreparation>;
  prepareOpenCodeSubagentRuntime: (options: {
    cwd: string | undefined;
    runId: string;
    runtime: OpenCodeRuntimePreparation;
    isolateProjectInstructions?: boolean;
  }) => Promise<PreparedOpenCodeSubagentRuntime>;
  preparePendingLabel: (cli: CliName, tabId: string, prompt: string) => void;
  requestHumanInteraction: (request: HumanInteractionRequest) => Promise<HumanInteractionSubmission>;
  resetActiveAssistantMessage: () => void;
  resetTraceState: () => void;
  resolveCliSessionIdForResume: (cli: CliName, sessionId: string | null) => string | null;
  resolveWorkspaceCwd: () => string | undefined;
  sendOpenCodeTaskListUpdate: (items: readonly OpenCodeTaskListItem[], options: {
    source: "primary-stream" | "parallel-stream";
    tabId?: string | null;
  }) => void;
  sendPanelMessage: (payload: Record<string, unknown>) => void;
  sendRawStreamDelta: (content: unknown, options?: { stream?: "stdout" | "stderr" | "event"; appendNewline?: boolean }) => void;
  sendRunStatus: (status: "start" | "end" | "error" | "stopped", message?: string, options?: { activity?: RunActivity }) => void;
  sendRunStatusForTab: (tabId: string, status: "end") => void;
  setActiveCliForRun: (cli: CliName | null) => void;
  setActiveMessageTarget: (target: ChatMessage[] | null) => void;
  setActiveProcess: (process: RunProcess) => void;
  setActiveRunId: (runId: string | undefined) => void;
  setActiveSessionId: (sessionId: string | null) => void;
  setActiveTabIdForRun: (tabId: string | null) => void;
  shouldAutoCompactContextAfterRunForTarget: (target: PromptRunTarget) => boolean;
  shouldRequireExplicitFinalAnswerForRun: (input: PromptRunInput) => boolean;
  showCliCommandNotFoundError: (message: string, cli: CliName) => void;
  startTaskRun: (
    runId: string,
    cli: CliName,
    sessionId: string | null,
    prompt: string,
    options?: {
      taskRole?: LoopTaskRole;
      loopTaskId?: string;
      loopRound?: number;
      loopSubtaskId?: string;
      loopAttemptId?: string;
    },
  ) => void;
  startTraceMessage: (cli: CliName) => void;
  t: (key: I18nKey, params?: Record<string, string | number | boolean>) => string;
  updateSessionBuffer: (buffer: string, chunk: string) => string;
};

export type PromptOneShotRuntimeHost = {
  runPromptOneShot: (
    input: PromptRunInput,
    target: PromptRunTarget,
    executionOptions?: PromptRunExecutionOptions,
  ) => Promise<void>;
};

function buildOpenCodeOneShotStartupTimeoutMessage(timeoutMs: number): string {
  const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
  return `OpenCode run --format json 已启动，但 ${seconds} 秒内没有返回助手回答、错误或状态输出。插件已终止本次尝试并进入错误收口；请检查 OpenCode provider/model/key 配置，或在终端运行 \`opencode run --format json '<你的任务>'\` 验证真实任务。`;
}

export function createPromptOneShotRuntimeHost(deps: PromptOneShotRuntimeHostDeps): PromptOneShotRuntimeHost {
  const {
    AI_TASK_RAW_OUTPUT_MAX_BYTES,
    adoptFreshOpenCodeLoopRecoverySession,
    appendAssistantChunk,
    appendCompletionMessage,
    appendMessageToStore,
    appendSystemMessage,
    appendTraceLines,
    appendTraceMessage,
    applyProcessTitle,
    applyThinkingWorkspaceFiles,
    buildOpenCodeFailureMessage,
    buildOpenCodeMissingFinalConclusionMessage,
    buildSubagentProgressLabels,
    buildUserChatMessage,
    captureSessionFromBuffer,
    cancelHumanInteractionForTab,
    clearActiveRun: clearPrimaryActiveRun,
    createDisabledOpenCodeSubagentMonitor,
    createMessageId,
    flushTraceBuffer,
    getActiveRunId,
    getActiveTaskRun,
    getEffectiveThinkingMode,
    getGlobalHumanInteractionEnabled,
    getPendingSessionDraft,
    killActiveProcess,
    loadSessionMessages,
    logCliStartup,
    maybeAutoCompactContextAfterPromptSuccess,
    maybePersistLongTermMemoryFromRun,
    persistActiveMessages,
    prepareOpenCodeRuntime,
    prepareOpenCodeSubagentRuntime,
    preparePendingLabel,
    requestHumanInteraction,
    resetActiveAssistantMessage,
    resetTraceState,
    resolveCliSessionIdForResume,
    resolveWorkspaceCwd,
    sendOpenCodeTaskListUpdate,
    sendPanelMessage,
    sendRawStreamDelta,
    sendRunStatus,
    setActiveCliForRun,
    setActiveMessageTarget: setPrimaryActiveMessageTarget,
    setActiveProcess,
    setActiveRunId,
    setActiveSessionId: setPrimaryActiveSessionId,
    setActiveTabIdForRun: setPrimaryActiveTabIdForRun,
    shouldAutoCompactContextAfterRunForTarget,
    shouldRequireExplicitFinalAnswerForRun,
    showCliCommandNotFoundError,
    startTaskRun,
    startTraceMessage,
    t,
    updateSessionBuffer,
  } = deps;

  let activeMessageTarget: ChatMessage[] | null = null;
  let activeSessionId: string | null = null;
  let activeTabIdForRun: string | null = null;
  let activeOpenCodeJsonlBuffer = "";
  let activeOpenCodeDisplayedFinalText: string | null = null;
  let activeOpenCodeRecordConsumer: ((record: unknown) => void) | undefined;
  let activeLoopPlusAssistantReply: PromptRunInput["onLoopPlusAssistantReply"];

  const setActiveMessageTarget = (target: ChatMessage[] | null): void => {
    activeMessageTarget = target;
    setPrimaryActiveMessageTarget(target);
  };

  const setActiveSessionId = (sessionId: string | null): void => {
    activeSessionId = sessionId;
    setPrimaryActiveSessionId(sessionId);
  };

  const setActiveTabIdForRun = (tabId: string | null): void => {
    activeTabIdForRun = tabId;
    setPrimaryActiveTabIdForRun(tabId);
  };

  const clearActiveRun = (): void => {
    activeMessageTarget = null;
    activeSessionId = null;
    activeTabIdForRun = null;
    activeOpenCodeJsonlBuffer = "";
    activeOpenCodeDisplayedFinalText = null;
    activeOpenCodeRecordConsumer = undefined;
    activeLoopPlusAssistantReply = undefined;
    clearPrimaryActiveRun();
  };

  async function runPromptOneShot(
    input: PromptRunInput,
    target: PromptRunTarget,
    executionOptions: PromptRunExecutionOptions = {},
  ): Promise<void> {
    if (input.loopPlusMainRuntime?.recovery) return;
    activeLoopPlusAssistantReply = input.onLoopPlusAssistantReply;
    const runCli = target.cli;
    const prompt = input.displayPrompt;
    const activeTabId = target.tabId;
    let messageTarget: ChatMessage[] = [];
    let executionModel: string | null = null;
    let runId = "";
    let classicMainReply: { message: ChatMessage; sessionId: string | null } | undefined;
    const appendOpenCodeAssistantChunk = (content: string): void => {
      const message = appendAssistantChunk(content);
      if (input.onClassicLoopMainReply && message) classicMainReply = { message, sessionId: activeSessionId };
    };
    const handOffClassicMainReply = (message: ChatMessage | undefined, sessionId: string | null): void => {
      input.onClassicLoopMainReply?.(message?.content.trim()
        ? { messageId: message.id, sessionId, content: message.content } : null);
    };
    let userMessageId = "";
    let userCreatedAt = 0;
    let thinkingMode: ThinkingMode = "off";
    let humanInteractionEnabledForVibeRun = false;
    let includeFinalAnswerInstruction = true;
    let pendingHumanInteractionContinuationPrompt: string | null = null;
    let naturalLanguageHumanInteractionCount = 0;
    let silentProgressNoticeShown = false;
    let debugLogging = false;
    let startupCommand = "";
    let startupArgs: string[] = [];
    let runCwd: string | undefined;
    let successfulSessionId: string | null = null;
    let successfulDurationMs: number | null = null;
    let openCodeActivityTracker!: ReturnType<typeof createOpenCodeStreamActivityTracker>;
    let attemptSubagentMonitor: OpenCodeSubagentMonitor | null = null;
    let refreshStartupTimeout = (): void => {};
    let noteStartupOutputActivity = (_active: boolean): void => {};
    let markExternalStartupActivity = (): void => {};
    let subagentProgress: ReturnType<typeof createSubagentProgressController> | null = null;
    let contextWindowOptions: ResolveOpenCodeThinkingCapabilityOptions | null = null;
    let contextWindowPromise: Promise<number | null> | null = null;
    let modelContextWindow: number | null = null;
    let contextWindowResolved = false;
    let usageAttempt = 0;
    let latestContextUsage: OpenCodeContextUsage | null = null;
    let publishedContextUsage: OpenCodeContextUsage | null = null;
    const publishContextUsage = (): void => {
      if (!contextWindowResolved || !latestContextUsage || publishedContextUsage === latestContextUsage
        || getActiveRunId() !== runId || input.taskRole === "subtask" || input.loopSubtaskId) {
        return;
      }
      publishedContextUsage = latestContextUsage;
      sendPanelMessage({
        type: "contextTokenUsage",
        tabId: activeTabId,
        tokensInContextWindow: latestContextUsage.tokensInContextWindow,
        modelContextWindow,
        ...(modelContextWindow === null ? {} : { contextWindowSource: "opencode-model-window" }),
      });
    };

    const appendHumanInteractionSubmission = (
      targetMessages: ChatMessage[],
      submission: HumanInteractionSubmission,
      request: HumanInteractionRequest,
    ): void => {
      const message = buildPromptHumanInteractionSubmissionMessage(
        createMessageId(), executionModel, submission, request,
      );
      appendMessageToStore(targetMessages, message);
      sendPanelMessage({ type: "appendMessage", message, tabId: activeTabId });
    };

    const summarizeMessagesForHumanInteractionLog = (targetMessages: ChatMessage[]): Array<Record<string, unknown>> => (
      targetMessages.slice(-6).map((message, index) => {
        const content = String(message.content ?? "").replace(/\s+/g, " ").trim();
        return {
          offset: targetMessages.length - Math.min(targetMessages.length, 6) + index,
          id: message.id,
          role: message.role,
          kind: message.kind ?? null,
          subagentId: message.subagentId ?? null,
          contentLength: String(message.content ?? "").length,
          contentPreview: content.slice(0, 160),
        };
      })
    );

    const removeLatestAssistantMessage = (targetMessages: ChatMessage[], options: {
      allowThinking?: boolean;
    } = {}): boolean => {
      const userMessageIndex = targetMessages.findIndex((message) => message.id === userMessageId);
      for (let index = targetMessages.length - 1; index > userMessageIndex; index -= 1) {
        const message = targetMessages[index];
        if (
          !message
          || message.role !== "assistant"
          || (!options.allowThinking && message.kind === "thinking")
          || message.subagentId
        ) {
          continue;
        }
        targetMessages.splice(index, 1);
        activeOpenCodeDisplayedFinalText = null;
        resetActiveAssistantMessage();
        sendPanelMessage({ type: "removeMessage", id: message.id, tabId: activeTabId });
        return true;
      }
      return false;
    };

    const buildHumanInteractionContinuationPrompt = (
      submission: HumanInteractionSubmission,
      request: HumanInteractionRequest,
    ): string => buildPromptHumanInteractionContinuation(submission, request, {
      cli: runCli,
      thinkingMode,
      includeFinalAnswerInstruction,
      includeHumanInteractionInstruction: humanInteractionEnabledForVibeRun,
      buildThinkingPrompt,
    });

    const maybeHandleNaturalLanguageHumanInteraction = async (
      targetMessages: ChatMessage[],
      fallbackAssistantText: string | null = null,
    ): Promise<"continue" | "stopped" | false> => {
      if (!humanInteractionEnabledForVibeRun || naturalLanguageHumanInteractionCount > 0) {
        return false;
      }
      const assistantMessage = [...targetMessages].reverse().find((message) => (
        message.role === "assistant"
        && message.kind !== "thinking"
        && !message.subagentId
        && String(message.content ?? "").trim().length > 0
      ));
      const assistantText = String(assistantMessage?.content ?? fallbackAssistantText ?? "").trim();
      const assistantSource = assistantMessage ? "message" : (assistantText ? "opencode-final-text" : "none");
      if (!assistantText) {
        void logDebug("runPrompt-one-shot-natural-human-interaction-skip", {
          cli: runCli,
          tabId: activeTabId,
          runId,
          sessionId: activeSessionId,
          reason: "no-assistant-message",
          messageCount: targetMessages.length,
          activeMessageCount: activeMessageTarget?.length ?? null,
          fallbackAssistantLength: String(fallbackAssistantText ?? "").length,
          candidates: summarizeMessagesForHumanInteractionLog(targetMessages),
        });
        return false;
      }
      const humanRequest = buildNaturalLanguageHumanInteractionRequest({
        tabId: activeTabId,
        fallbackInteractionId: createMessageId(),
        userPrompt: prompt,
        assistantText,
      });
      if (!humanRequest) {
        void logDebug("runPrompt-one-shot-natural-human-interaction-skip", {
          cli: runCli,
          tabId: activeTabId,
          runId,
          sessionId: activeSessionId,
          reason: "unparseable-assistant-message",
          source: assistantSource,
          assistantLength: assistantText.length,
          candidates: summarizeMessagesForHumanInteractionLog(targetMessages),
        });
        return false;
      }
      naturalLanguageHumanInteractionCount += 1;
      const removedAssistantMessage = removeLatestAssistantMessage(targetMessages, {
        allowThinking: !assistantMessage && assistantSource === "opencode-final-text",
      });
      void logDebug("runPrompt-one-shot-natural-human-interaction-prepared", {
        cli: runCli,
        tabId: activeTabId,
        runId,
        sessionId: activeSessionId,
        interactionId: humanRequest.interactionId,
        source: assistantSource,
        fields: humanRequest.formFields.length,
        removedAssistantMessage,
        messageCount: targetMessages.length,
      });
      const submission = await requestPromptHumanInteraction(humanRequest, {
        showWaiting: () => appendSystemMessage(t("run.humanInteractionWaiting")),
        requestHumanInteraction,
        appendSubmission: (submission, request) => appendHumanInteractionSubmission(targetMessages, submission, request),
      });
      if (submission.status === "aborted") {
        const userMessage = t("run.humanInteractionRejected");
        appendSystemMessage(userMessage);
        cancelHumanInteractionForTab(activeTabId, userMessage);
        void logInfo("runPrompt-one-shot-human-interaction-rejected", {
          cli: runCli,
          tabId: activeTabId,
          runId,
          sessionId: activeSessionId,
          interactionId: humanRequest.interactionId,
        });
        sendRunStatus("stopped");
        appendCompletionMessage("stopped");
        persistActiveMessages();
        maybePersistLongTermMemoryFromRun({
          status: "stopped",
          cli: runCli,
          prompt,
          messages: activeMessageTarget ?? targetMessages,
          taskRole: input.taskRole,
          loopTaskId: input.loopTaskId,
          loopRound: input.loopRound,
          loopSubtaskId: input.loopSubtaskId,
          skip: input.skipLongTermMemoryPersist,
        });
        clearActiveRun();
        return "stopped";
      }
      pendingHumanInteractionContinuationPrompt = buildHumanInteractionContinuationPrompt(submission, humanRequest);
      void logInfo("runPrompt-one-shot-natural-human-interaction", {
        cli: runCli,
        tabId: activeTabId,
        runId,
        sessionId: activeSessionId,
        interactionId: humanRequest.interactionId,
        fields: humanRequest.formFields.length,
      });
      return "continue";
    };

    const syncDetectedSessionTargetFromBuffer = (buffer: string, stream: "stdout" | "stderr"): void => {
      const detectedSessionId = extractSessionId(runCli, buffer);
      const previousSessionId = activeSessionId;
      if (!detectedSessionId || detectedSessionId === previousSessionId
        || !captureSessionFromBuffer(runCli, buffer, executionOptions.loopMainDraftSessionId)) {
        return;
      }
      const syncedMessages = loadSessionMessages(runCli, detectedSessionId);
      setActiveSessionId(detectedSessionId);
      setActiveMessageTarget(syncedMessages);
      void logDebug("runPrompt-one-shot-session-target-synced", {
        cli: runCli,
        tabId: activeTabId,
        runId,
        stream,
        previousSessionId,
        sessionId: detectedSessionId,
        messageCount: syncedMessages.length,
        candidates: summarizeMessagesForHumanInteractionLog(syncedMessages),
      });
    };

    await runOpenCodePromptTemplate(input, target, executionOptions, {
      guardRun: (runInput, runTarget) => {
        const displayPrompt = runInput.displayPrompt;
        const cli = runTarget.cli;
        const capability = resolvePromptRuntimeCapability(cli, "one-shot", cli === "opencode");
        if (!capability.supported) {
          throw createUnsupportedPromptRuntimeError(capability, `one-shot-run-unsupported:${cli}`);
        }
        const modelPrompt = runInput.modelPrompt || displayPrompt;
        const contextTags = Array.isArray(runInput.contextTags)
          ? runInput.contextTags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0)
          : [];
        void contextTags;
        if (!displayPrompt) {
          return { status: "skip" };
        }
        return { status: "ready", prompt: displayPrompt, modelPrompt, runCli: "opencode" };
      },
      resolveWorkspaceCwd,
      noteMissingWorkspace: (cli, cwd) => {
        if (!cwd) {
          void logInfo("runPrompt-no-workspace", { cli });
        }
      },
      prepareOpenCodeRuntime,
      getEffectiveThinkingMode,
      applyThinkingWorkspaceFiles,
      shouldAutoCompactContextAfterRunForTarget,
      preparePendingLabel,
      readGlobalHumanInteractionEnabled: () => getGlobalHumanInteractionEnabled(),
      buildThinkingPrompt,
      buildHiddenRetryPrompt,
      beforeLoadMessages: () => {
        debugLogging = getDebugLogging();
      },
      loadSessionMessages,
      getPendingSessionDraft,
      stageRunBeforeUserMessage: (prepared) => {
        messageTarget = prepared.messageTarget;
        executionModel = prepared.runtimePreparation.effectiveModel ?? null;
        thinkingMode = prepared.thinkingMode;
        humanInteractionEnabledForVibeRun = prepared.humanInteractionEnabled;
        includeFinalAnswerInstruction = prepared.includeFinalAnswerInstruction;
        runCwd = prepared.cwd;
        const initialRuntimeSessionId = resolveCliSessionIdForResume(runCli, target.sessionId);
        startupArgs = buildCliArgs(
          runCli,
          {
            sessionId: initialRuntimeSessionId,
            thinkingMode: prepared.thinkingMode,
            openCodeVariant: prepared.runtimePreparation.effectiveVariant,
            openCodeSmallVariant: prepared.runtimePreparation.subtaskVariant,
            model: prepared.runtimeModel,
            openCodeConfigContent: prepared.runtimePreparation.configContent,
            envOverrides: prepared.runtimePreparation.envOverrides,
            isolateProjectInstructions: prepared.executionOptions.isolateProjectInstructions,
          },
          prepared.thinkingPrompt,
        );
        startupCommand = getCliCommand(runCli);
        contextWindowOptions = {
          command: startupCommand,
          configIdentity: prepared.runtimePreparation.configId ?? undefined,
          configContent: prepared.runtimePreparation.configContent,
          model: prepared.runtimeModel,
          cwd: prepared.cwd,
          envOverrides: {
            ...prepared.runtimePreparation.envOverrides,
            OPENCODE_CONFIG_CONTENT: prepared.runtimePreparation.configContent,
          },
        };
        logCliStartup({
          cli: runCli,
          cwd: prepared.cwd,
          command: startupCommand,
          args: redactPromptArg(startupArgs, prepared.thinkingPrompt),
          env: sanitizeEnv({
            ...process.env,
            ...(prepared.runtimePreparation.envOverrides ?? {}),
            ...(prepared.cwd ? { PWD: prepared.cwd } : {}),
          }),
          mode: "one-shot",
        });
        void logInfo("runPrompt-start", {
          cli: runCli,
          command: getCliCommand(runCli),
          args: startupArgs,
          cwd: prepared.cwd,
          sessionId: target.sessionId,
          thinkingMode: prepared.thinkingMode,
          modelRole: prepared.runtimePreparation.role,
          mainModel: prepared.runtimePreparation.mainModel,
          subtaskModel: prepared.runtimePreparation.subtaskModel,
          effectiveModel: prepared.runtimePreparation.effectiveModel,
          modelFallback: prepared.runtimePreparation.modelFallback,
          mainVariant: prepared.runtimePreparation.mainVariant,
          subtaskVariant: prepared.runtimePreparation.subtaskVariant,
          effectiveVariant: prepared.runtimePreparation.effectiveVariant,
        });
      },
      createMessageId,
      bindRunIdentityBeforeUserBubble: (prepared, identity) => {
        userMessageId = identity.userMessageId;
        userCreatedAt = identity.userCreatedAt;
        input.loopPlusMainAdmission?.onRunOpened();
        runId = createMessageId();
        setActiveRunId(runId);
        applyProcessTitle(runId, runCli, target.sessionId);
        startTaskRun(runId, runCli, target.sessionId, prepared.prompt, {
          taskRole: input.taskRole,
          loopTaskId: input.loopTaskId,
          loopRound: input.loopRound,
          loopSubtaskId: input.loopSubtaskId,
          loopAttemptId: input.loopAttemptId,
        });
        setActiveMessageTarget(prepared.messageTarget);
        setActiveSessionId(target.sessionId);
        setActiveCliForRun(runCli);
        setActiveTabIdForRun(activeTabId);
      },
      buildUserChatMessage,
      replaceUserMessage: (message) => {
        sendPanelMessage({ type: "replaceMessage", message, tabId: activeTabId });
      },
      appendUserMessage: (targetMessages, userMessage) => {
        appendMessageToStore(targetMessages, userMessage);
        sendPanelMessage({
          type: "appendMessage",
          message: userMessage,
        });
      },
      finishRunActivation: () => {
        resetActiveAssistantMessage();
        startTraceMessage(runCli);
        resetTraceState();
        sendRunStatus("start");
        subagentProgress = createSubagentProgressController({
          labels: buildSubagentProgressLabels(),
          createMessageId,
          messageMetadata: {
            taskRole: input.taskRole,
            loopTaskId: input.loopTaskId,
            loopRound: input.loopRound,
            loopSubtaskId: input.loopSubtaskId,
            loopAttemptId: input.loopAttemptId,
          },
          appendMessage: (message) => {
            if (!activeMessageTarget || getActiveRunId() !== runId) {
              return;
            }
            resetActiveAssistantMessage();
            appendMessageToStore(activeMessageTarget, message);
            sendPanelMessage({ type: "appendMessage", message, tabId: activeTabId });
          },
          replaceMessage: (message) => {
            if (!activeMessageTarget || getActiveRunId() !== runId) {
              return;
            }
            const index = activeMessageTarget.findIndex((item) => item.id === message.id);
            if (index < 0) {
              appendMessageToStore(activeMessageTarget, message);
              sendPanelMessage({ type: "appendMessage", message, tabId: activeTabId });
              return;
            }
            activeMessageTarget[index] = message;
            sendPanelMessage({ type: "replaceMessage", message, tabId: activeTabId });
          },
          appendDelta: (messageId, content) => {
            if (getActiveRunId() !== runId) {
              return;
            }
            sendPanelMessage({
              type: "assistantDelta",
              id: messageId,
              content,
              tabId: activeTabId,
            });
          },
        });
      },
      isRunActive: () => getActiveRunId() === runId,
      resolveMessageTarget: () => activeMessageTarget ?? messageTarget,
      getRunId: () => runId,
      getSessionId: () => activeSessionId,
      takeContinuationPrompt: () => {
        const continuationPrompt = pendingHumanInteractionContinuationPrompt;
        pendingHumanInteractionContinuationPrompt = null;
        return continuationPrompt;
      },
      getHiddenRetryDelayMs,
      waitForHiddenRetryDelay,
      prepareHiddenRetry: () => {},
      publishSystem: (content) => {
        appendSystemMessage(content);
      },
      t,
      buildHiddenRetryStartedMessage,
      logHiddenRetry: (context) => {
        void logInfo("runPrompt-one-shot-hidden-retry", {
          cli: runCli,
          runId,
          tabId: activeTabId,
          sessionId: activeSessionId,
          attempt: context.attemptNumber,
          retryCount: context.hiddenRetryCount,
          maxRetries: HIDDEN_RETRY_MAX_RETRIES,
          retryDelayMs: context.retryDelayMs,
          freshSessionRecovery: context.isFreshSessionRecoveryAttempt,
        });
      },
      resolveCliSessionIdForResume,
      beginStreamAttempt: () => {
        classicMainReply = undefined;
        openCodeActivityTracker = createOpenCodeStreamActivityTracker();
        activeOpenCodeJsonlBuffer = "";
        activeOpenCodeRecordConsumer = undefined;
        latestContextUsage = null;
        publishedContextUsage = null;
        usageAttempt += 1;
      },
      prepareOpenCodeSubagentRuntime,
      shouldAnnounceSubagentMonitorUnavailable: (error, alreadyShown) => (
        Boolean(error) && !alreadyShown && getActiveRunId() === runId
      ),
      prepareSubagentMonitorUnavailableNotice: () => {
        resetActiveAssistantMessage();
      },
      logSubagentMonitorStart: ({ subagentRuntime, runtimeSessionId }) => {
        const currentUsageAttempt = usageAttempt;
        const tracker = createOpenCodeContextUsageTracker({
          sessionId: runtimeSessionId,
          previousSessionId: runtimeSessionId === null ? activeSessionId : null,
          model: executionModel ?? "",
        });
        activeOpenCodeRecordConsumer = (record) => {
          if (currentUsageAttempt !== usageAttempt || getActiveRunId() !== runId
            || input.taskRole === "subtask" || input.loopSubtaskId) {
            return;
          }
          const usage = tracker.accept(record);
          if (!usage) {
            return;
          }
          latestContextUsage = usage;
          if (!contextWindowPromise && contextWindowOptions) {
            const frozenOptions = contextWindowOptions;
            contextWindowPromise = Promise.resolve()
              .then(() => (deps.resolveOpenCodeContextWindow ?? resolveOpenCodeContextWindow)(frozenOptions))
              .catch(() => null)
              .then((window) => {
                modelContextWindow = window;
                contextWindowResolved = true;
                return window;
              });
          }
          void contextWindowPromise?.then(() => {
            if (currentUsageAttempt === usageAttempt) {
              publishContextUsage();
            }
          });
        };
        void logInfo("runPrompt-one-shot-subagent-monitor-start", {
          cli: runCli,
          runId,
          tabId: activeTabId,
          sessionId: runtimeSessionId,
          endpointSource: subagentRuntime.endpointSource,
          serverPort: subagentRuntime.connection?.serverPort ?? null,
          pollIntervalMs: OPENCODE_SUBAGENT_POLL_INTERVAL_MS,
        });
      },
      getManagedPromptArgs: (runtime, execution) => [
        ...splitConfiguredCliCommand(getCliCommand("opencode")).slice(1),
        ...buildCliArgs("opencode", { baseArgs: getCliArgs("opencode"), model: runtime.effectiveModel,
          openCodeVariant: runtime.effectiveVariant, openCodeConfigContent: runtime.configContent,
          isolateProjectInstructions: execution.isolateProjectInstructions }),
      ],
      createStartupWatchdog: (context) => {
        let startupTimeoutHandle: NodeJS.Timeout | null = null;
        let sawOpenCodeActivity = false;
        const clearStartupTimeout = (): void => {
          if (startupTimeoutHandle) {
            clearTimeout(startupTimeoutHandle);
            startupTimeoutHandle = null;
          }
        };
        refreshStartupTimeout = () => {
          clearStartupTimeout();
          const timeoutMs = resolveOpenCodeOneShotWatchdogTimeoutMs(sawOpenCodeActivity);
          if (timeoutMs === null) {
            return;
          }
          startupTimeoutHandle = setTimeout(() => {
            startupTimeoutHandle = null;
            const activity = openCodeActivityTracker.snapshot();
            const hasCurrentActivity = activity.hasAssistantAnswer
              || activity.hasError
              || activity.hasStatus
              || activity.hasProgress;
            if (hasCurrentActivity) {
              sawOpenCodeActivity = true;
              return;
            }
            const error = new Error(buildOpenCodeOneShotStartupTimeoutMessage(timeoutMs));
            if (getActiveRunId() !== runId) {
              context.settle({ type: "error", error });
              return;
            }
            void logError("runPrompt-one-shot-idle-timeout", {
              cli: runCli,
              runId,
              tabId: activeTabId,
              sessionId: activeSessionId,
              attempt: context.attemptNumber,
              retryCount: context.hiddenRetryCount,
              timeoutMs,
              stdoutLength: context.getOutputLengths().stdout,
              stderrLength: context.getOutputLengths().stderr,
            });
            // Managed cancellation can report synchronously. Settle the actual
            // watchdog error first so cancellation cannot replace its diagnosis
            // or change the existing timeout retry classification.
            context.settle({ type: "error", error });
            killActiveProcess();
          }, timeoutMs);
        };
        noteStartupOutputActivity = (active) => {
          if (active) {
            sawOpenCodeActivity = true;
          }
          refreshStartupTimeout();
        };
        markExternalStartupActivity = () => {
          sawOpenCodeActivity = true;
          refreshStartupTimeout();
        };
        return {
          noteActivity: () => markExternalStartupActivity(),
          arm: () => {
            refreshStartupTimeout();
          },
          dispose: () => {
            clearStartupTimeout();
          },
        };
      },
      createSubagentMonitor: (context) => {
        attemptSubagentMonitor = createOpenCodePromptSubagentMonitor(context, {
          kind: "one-shot",
          createMonitor: createOpenCodeSubagentMonitor,
          createDisabledMonitor: createDisabledOpenCodeSubagentMonitor,
          canUpdateProgress: () => getActiveRunId() === runId,
          canShowEmptyProgressNotice: () => getActiveRunId() === runId,
          hasShownEmptyProgressNotice: () => silentProgressNoticeShown,
          markEmptyProgressNoticeShown: () => { silentProgressNoticeShown = true; },
          updateProgress: (update) => {
            markExternalStartupActivity();
            subagentProgress?.update(update);
          },
          showEmptyProgressNotice: () => {
            resetActiveAssistantMessage();
            appendSystemMessage(t("run.openCodeSubagentPollEmpty"));
          },
          getLogContext: () => ({ cli: runCli, runId, tabId: activeTabId, sessionId: activeSessionId }),
          pollIntervalMs: OPENCODE_SUBAGENT_POLL_INTERVAL_MS,
          logInfo,
          logDebug,
        });
        return attemptSubagentMonitor;
      },
      runCliStream: runCliStream,
      buildProcessLabel,
      appendBoundedUtf8Text,
      maxRawOutputBytes: AI_TASK_RAW_OUTPUT_MAX_BYTES,
      maxHiddenRetries: HIDDEN_RETRY_MAX_RETRIES,
      onStdoutChunk: (chunk, stream) => {
        const activity = openCodeActivityTracker.updateStdout(chunk);
        if (activity.hasAssistantAnswer) {
          stream.attemptHadNormalReply = true;
        }
        noteStartupOutputActivity(
          activity.hasAssistantAnswer || activity.hasError || activity.hasStatus || activity.hasProgress,
        );
        sendRawStreamDelta(chunk, { stream: "stdout" });
        appendOpenCodeJsonlEvents(chunk, appendOpenCodeAssistantChunk);
        stream.sessionBuffer = updateSessionBuffer(stream.sessionBuffer, chunk);
        syncDetectedSessionTargetFromBuffer(stream.sessionBuffer, "stdout");
        attemptSubagentMonitor?.setParentSessionId(extractSessionId(runCli, stream.sessionBuffer));
        if (debugLogging) {
          void logCliStream(runCli, activeSessionId, "stdout", chunk);
        }
      },
      onStderrChunk: (chunk, stream) => {
        const activity = openCodeActivityTracker.updateStderr(chunk);
        noteStartupOutputActivity(
          activity.hasAssistantAnswer || activity.hasError || activity.hasStatus || activity.hasProgress,
        );
        sendRawStreamDelta(chunk, { stream: "stderr" });
        stream.sessionBuffer = updateSessionBuffer(stream.sessionBuffer, chunk);
        syncDetectedSessionTargetFromBuffer(stream.sessionBuffer, "stderr");
        attemptSubagentMonitor?.setParentSessionId(extractSessionId(runCli, stream.sessionBuffer));
        appendTraceLines(chunk);
        if (debugLogging) {
          void logCliStream(runCli, activeSessionId, "stderr", chunk);
        }
      },
      onAttemptProcessStarted: (runProcess, runtimeSessionId) => {
        setActiveProcess(runProcess);
        executionOptions.registerQuestionRun?.(runId);
        attemptSubagentMonitor?.setParentSessionId(runtimeSessionId);
      },
      finishStreamAttempt: async (context) => {
        if (getActiveRunId() !== runId) {
          if (classicMainReply) handOffClassicMainReply(classicMainReply.message, classicMainReply.sessionId);
          return false;
        }
        const currentUsageAttempt = usageAttempt;
        if (context.attemptResult.type !== "exit" || context.attemptResult.code !== 0) {
          activeOpenCodeRecordConsumer = undefined;
          usageAttempt += 1;
          latestContextUsage = null;
        }
        flushOpenCodeJsonlBuffer(appendOpenCodeAssistantChunk);
        if (context.attemptResult.type === "exit" && context.attemptResult.code === 0) {
          await contextWindowPromise;
          if (getActiveRunId() !== runId || currentUsageAttempt !== usageAttempt) {
            if (classicMainReply) handOffClassicMainReply(classicMainReply.message, classicMainReply.sessionId);
            return false;
          }
          publishContextUsage();
        }
        activeOpenCodeRecordConsumer = undefined;
        const finalActivity = openCodeActivityTracker.flush();
        if (finalActivity.hasAssistantAnswer) {
          context.stream.attemptHadNormalReply = true;
        }
        if (debugLogging) {
          void logCliRaw(runCli, activeSessionId, {
            command: startupCommand,
            args: startupArgs,
            cwd: runCwd,
            exitCode: context.attemptResult.type === "exit" ? context.attemptResult.code : null,
            error: context.attemptResult.type === "error" ? context.attemptResult.error.message : undefined,
            stdin: context.attemptPrompt,
            stdout: context.stream.rawStdout,
            raw: context.stream.rawStdout,
            stderr: context.stream.rawStderr,
          });
        }
        return true;
      },
      adoptSession: (adoption) => {
        if (!(adoption.attemptResult.type === "exit" && adoption.attemptResult.code === 0)) {
          return;
        }
        const detectedSessionId = extractSessionId(runCli, `${adoption.rawStdout}\n${adoption.rawStderr}`);
        if (
          adoption.isFreshSessionRecoveryAttempt
          && adoption.isLoopMainRun
          && detectedSessionId
          && detectedSessionId !== activeSessionId
          && input.loopTaskId
        ) {
          const previousSessionId = activeSessionId;
          setActiveMessageTarget(adoptFreshOpenCodeLoopRecoverySession({
            sessionId: detectedSessionId,
            previousSessionId,
            tabId: activeTabId,
            messageTarget: activeMessageTarget ?? messageTarget,
            loopTaskId: input.loopTaskId,
          }));
          setActiveSessionId(detectedSessionId);
        }
      },
      beginSuccessfulExit: (context) => {
        successfulSessionId = activeSessionId;
        const activeTaskRun = getActiveTaskRun();
        successfulDurationMs = activeTaskRun?.id === runId
          ? Math.max(0, Date.now() - activeTaskRun.startedAt)
          : null;
        void logInfo("runPrompt-exit", {
          cli: runCli,
          code: context.attemptResult.type === "exit" ? context.attemptResult.code : null,
        });
        flushOpenCodeJsonlBuffer(appendOpenCodeAssistantChunk);
        flushTraceBuffer();
      },
      parseOpenCodeRunOutput,
      recoverOpenCodeMissingAssistantOutput: async (input) => {
        const recovered = await recoverOpenCodeMissingAssistantOutput(input);
        if (recovered.finalText?.trim()) {
          void logInfo("runPrompt-opencode-export-recovered", {
            cli: runCli,
            runId,
            sessionId: extractOpenCodeRuntimeSessionId(`${input.stdout}\n${input.stderr}`),
            stdoutLength: input.stdout.length,
            stderrLength: input.stderr.length,
          });
        }
        return recovered;
      },
      appendParsedOutput: (openCodeOutput) => {
        let finalMessageTarget = activeMessageTarget ?? messageTarget;
        if (openCodeOutput.finalText) {
          appendOpenCodeFinalText(openCodeOutput.finalText, appendOpenCodeAssistantChunk);
          finalMessageTarget = activeMessageTarget ?? finalMessageTarget;
        }
        return finalMessageTarget;
      },
      maybeHandleNaturalLanguageHumanInteraction,
      hasAssistantFinalConclusionAfterMessage,
      shouldRequireExplicitFinalAnswerForRun,
      resolveOpenCodeSuccessfulExitOutcome,
      buildOpenCodeMissingFinalConclusionMessage,
      shouldRecoverOpenCodeLoopMainSessionInFreshSession,
      logMissingFinalConclusionRetry: (payload) => {
        void logInfo("runPrompt-one-shot-missing-final-conclusion-retry", payload);
      },
      publishMissingConclusionRetry: (finalMessageTarget, retry) => {
        if (retry.shouldRecoverFreshSession) {
          appendSystemMessage(t("run.openCodeLoopFreshSessionRecoveryQueued"));
        } else {
          appendHiddenRetryErrorTraceMessage(finalMessageTarget, retry.missingConclusionMessage, {
            taskRole: input.taskRole,
            loopTaskId: input.loopTaskId,
            loopRound: input.loopRound,
            loopSubtaskId: input.loopSubtaskId,
          }, { createMessageId, sendPanelMessage });
        }
        appendSystemMessage(buildHiddenRetryQueuedMessage(retry.hiddenRetryCount));
      },
      logMissingFinalConclusionFailure: (payload) => {
        void logError("runPrompt-one-shot-missing-final-conclusion", payload);
      },
      finalizeMissingFinalConclusion: async ({ missingConclusionMessage, hiddenRetryCount }) => {
        input.onVibeFinal?.({ status: "error", sessionId: activeSessionId });
        const userMessageText = buildHiddenRetryFailureMessage({
          hiddenRetryCount,
          maxRetries: HIDDEN_RETRY_MAX_RETRIES,
          retryLimitMessage: buildHiddenRetryLimitMessage(),
          fallbackMessage: missingConclusionMessage,
          lastFailureMessage: missingConclusionMessage,
          lastFailurePrefix: t("run.hiddenRetryLastErrorPrefix"),
        });
        sendRunStatus("error", userMessageText);
        appendSystemMessage(userMessageText);
        appendCompletionMessage("error", { failureDetail: missingConclusionMessage });
        persistActiveMessages();
        clearActiveRun();
        if (input.throwOnError) {
          throw new Error(userMessageText);
        }
      },
      finalizeSuccessfulExit: async ({ finalMessageTarget, currentAttemptHasAssistantAnswer, openCodeOutput }) => {
        const holdVibeTurn = input.onVibeFinal?.({
          status: "end", sessionId: successfulSessionId,
          content: currentAttemptHasAssistantAnswer && !openCodeOutput.errorText
            ? openCodeOutput.finalText ?? readVibeFinalText(finalMessageTarget, userMessageId) : undefined,
        }) === true;
        appendCompletionMessage("end", { holdVibeTurn });
        persistActiveMessages();
        if (input.onClassicLoopMainReply) {
          const replyId = classicMainReply?.message.id;
          const reply = finalMessageTarget.find(message => message.id === replyId);
          handOffClassicMainReply(reply, activeSessionId);
        }
        maybePersistLongTermMemoryFromRun({
          status: "end",
          cli: runCli,
          prompt,
          messages: activeMessageTarget ?? messageTarget,
          taskRole: input.taskRole,
          loopTaskId: input.loopTaskId,
          loopRound: input.loopRound,
          loopSubtaskId: input.loopSubtaskId,
          skip: input.skipLongTermMemoryPersist,
        });
        const completion = {
          sessionId: successfulSessionId,
          durationMs: successfulDurationMs,
          holdVibeTurn,
        };
        clearActiveRun();
        return completion;
      },
      publishSuccessfulCompletion: () => deps.sendRunStatusForTab(target.tabId, "end"),
      maybeAutoCompactContextAfterPromptSuccess,
      getAttemptFailureMessage,
      buildOpenCodeFailureMessage,
      isHiddenRetryEligibleAttempt,
      resetHiddenRetryCountOnRecoveredReply,
      recordFailedAttemptRetry: (context) => {
        appendHiddenRetryErrorTraceMessage(activeMessageTarget, context.failureMessage, {
          taskRole: input.taskRole,
          loopTaskId: input.loopTaskId,
          loopRound: input.loopRound,
          loopSubtaskId: input.loopSubtaskId,
        }, { createMessageId, sendPanelMessage });
        appendSystemMessage(buildHiddenRetryQueuedMessage(context.hiddenRetryCount));
      },
      finalizeFailedAttempt: async ({ attemptResult, failureMessage, hiddenRetryCount, openCodeOutput, stdoutLength, stderrLength }) => {
        input.onVibeFinal?.({ status: "error", sessionId: activeSessionId });
        const isNotFound = attemptResult.type === "error" && (attemptResult.error as NodeJS.ErrnoException).code === "ENOENT";
        const rawUserMessage = isNotFound
          ? buildCliCommandNotFoundMessage(runCli, startupCommand, process.platform, t)
          : failureMessage;
        const userMessage = buildHiddenRetryFailureMessage({
          hiddenRetryCount,
          maxRetries: HIDDEN_RETRY_MAX_RETRIES,
          retryLimitMessage: buildHiddenRetryLimitMessage(),
          fallbackMessage: rawUserMessage,
          lastFailureMessage: rawUserMessage,
          lastFailurePrefix: t("run.hiddenRetryLastErrorPrefix"),
        });
        if (attemptResult.type === "error") {
          if (isNotFound) {
            showCliCommandNotFoundError(userMessage, runCli);
          }
          void logError("runPrompt-error", {
            cli: runCli,
            error: isNotFound ? `${attemptResult.error.message} (ENOENT)` : attemptResult.error.message,
          });
        } else {
          void logError("runPrompt-exit", { cli: runCli, code: attemptResult.code });
          void logError("runPrompt-opencode-final-failure", {
            cli: runCli,
            code: attemptResult.code,
            hiddenRetryCount,
            errorText: openCodeOutput.errorText,
            statusText: openCodeOutput.statusText,
            stdoutLength,
            stderrLength,
          });
        }
        sendRunStatus("error", userMessage);
        appendSystemMessage(userMessage);
        flushOpenCodeJsonlBuffer(appendOpenCodeAssistantChunk);
        flushTraceBuffer();
        appendCompletionMessage("error", {
          failureDetail: attemptResult.type === "error" ? failureMessage : userMessage,
          ...(input.taskRole === "subtask" && attemptResult.type === "error"
            ? { failure: createLoopSubtaskFailure(getErrorInfo(attemptResult.error)) } : {}),
        });
        persistActiveMessages();
        clearActiveRun();
        if (attemptResult.type === "error" && isCliCommandRepairableError(attemptResult.error)) {
          throw attemptResult.error;
        }
        if (input.throwOnError) {
          throw new Error(userMessage);
        }
      },
    });
  }

  function appendOpenCodeFinalText(finalText: string, appendAssistant: (content: string) => void): void {
    if (isOpenCodePlaceholderText(finalText)) {
      return;
    }
    const displayedText = activeOpenCodeDisplayedFinalText?.trim() ?? "";
    if (displayedText && finalText === displayedText) {
      activeOpenCodeDisplayedFinalText = finalText;
      return;
    }
    if (displayedText && finalText.startsWith(displayedText)) {
      const remainingText = finalText.slice(displayedText.length).trim();
      if (remainingText) {
        appendAssistant(`${remainingText}\n`);
      }
      activeOpenCodeDisplayedFinalText = finalText;
      return;
    }
    appendAssistant(`${finalText}\n`);
    activeOpenCodeDisplayedFinalText = finalText;
  }

  function appendOpenCodeJsonlEvents(chunk: string, appendAssistant: (content: string) => void): boolean {
    let hasVisibleEvent = false;
    activeOpenCodeJsonlBuffer = consumeOpenCodeJsonlChunk(
      activeOpenCodeJsonlBuffer,
      chunk,
      false,
      (event) => {
        hasVisibleEvent = true;
        appendOpenCodeVisibleEvent(event, appendAssistant);
      },
    );
    return hasVisibleEvent;
  }

  function flushOpenCodeJsonlBuffer(appendAssistant: (content: string) => void): void {
    activeOpenCodeJsonlBuffer = consumeOpenCodeJsonlChunk(
      activeOpenCodeJsonlBuffer,
      "",
      true,
      event => appendOpenCodeVisibleEvent(event, appendAssistant),
    );
  }

  function consumeOpenCodeJsonlChunk(
    currentBuffer: string,
    chunk: string,
    flush: boolean,
    onEvent: (event: OpenCodeVisibleStreamEvent) => void,
  ): string {
    const combined = currentBuffer + chunk.replace(/\r\n/g, "\n");
    const lines = combined.split("\n");
    const pendingLine = flush ? "" : (lines.pop() ?? "");
    const nextBuffer = appendBoundedUtf8Text("", pendingLine, OPENCODE_JSONL_PENDING_LINE_MAX_BYTES).text;
    lines.forEach((line) => {
      parseOpenCodeVisibleStreamEvents(line, activeOpenCodeRecordConsumer).forEach(onEvent);
    });
    return nextBuffer;
  }

  function appendOpenCodeVisibleEvent(event: OpenCodeVisibleStreamEvent, appendAssistant: (content: string) => void): void {
    if (Array.isArray(event.taskListItems)) {
      sendOpenCodeTaskListUpdate(event.taskListItems, { source: "primary-stream" });
    }
    if (event.kind === "assistant") {
      if (isOpenCodePlaceholderText(event.content)) {
        return;
      }
      appendAssistant(event.content);
      activeLoopPlusAssistantReply?.(event.content);
      activeOpenCodeDisplayedFinalText = `${activeOpenCodeDisplayedFinalText ?? ""}${event.content}`;
      return;
    }
    if (event.kind === "thinking") {
      appendTraceMessage(event.content, "thinking");
      activeLoopPlusAssistantReply?.(event.content);
      return;
    }
    appendTraceMessage(event.content, "tool-use", { taskListItems: event.taskListItems });
  }

  return { runPromptOneShot };
}
