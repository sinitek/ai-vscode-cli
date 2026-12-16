import type { RunProcess } from "../cli/commandRunner";
import { promptRuleSupplement } from "../promptRuleIndex";
import { runOpenCodeManagedPrompt } from "../cli/openCodeManagedPrompt";
import { buildConversationExecutionProfile } from "../conversationTabConfiguration";
import type { OpenCodeSubagentMonitor } from "../cli/openCodeSubagentMonitor";
import type { CliName, ThinkingMode } from "../cli/types";
import type { FinalConclusionCheckOptions } from "../finalConclusion";
import type { I18nKey } from "../i18n";
import type { LoopMainAutoCompactRequest } from "../loopMainAutoCompact";
import { scheduleAutoCompactAfterPrompt } from "../loopSubtaskAutoCompact";
import { recordLoopSubtaskProcessResult } from "../loopSubtaskProcessActivity";
import type { LoopTaskRole } from "../promptRunState";
import type { ChatMessage } from "../webview/types";
import type { PromptRunInput, PromptRunTarget } from "../promptRunTypes";
import type {
  OpenCodeRuntimePreparation,
  OpenCodeRuntimePreparationInput,
  PreparedOpenCodeSubagentRuntime,
  PromptRunExecutionOptions,
} from "./promptExecutionShared";

export type OpenCodePromptAttemptResult =
  | { type: "exit"; code: number | null }
  | { type: "error"; error: Error };

export type OpenCodePromptRunOutput = ReturnType<typeof import("../cli/commandRunner").parseOpenCodeRunOutput>;

export type OpenCodePromptStreamState = {
  rawStdout: string;
  rawStderr: string;
  sessionBuffer: string;
  attemptHadNormalReply: boolean;
};

export type OpenCodePromptRunGuard =
  | { status: "skip" }
  | {
    status: "ready";
    prompt: string;
    modelPrompt: string;
    runCli: "opencode";
  };

export type OpenCodePromptPreparedRun = {
  input: PromptRunInput;
  target: PromptRunTarget;
  executionOptions: PromptRunExecutionOptions;
  prompt: string;
  modelPrompt: string;
  runCli: "opencode";
  cwd: string | undefined;
  runtimePreparation: OpenCodeRuntimePreparation;
  runtimeModel: string;
  thinkingMode: ThinkingMode;
  includeFinalAnswerInstruction: boolean;
  humanInteractionEnabled: boolean;
  thinkingPrompt: string;
  hiddenRetryPrompt: string;
  shouldAutoCompactAfterRun: boolean;
  messageTarget: ChatMessage[];
};

export type OpenCodePromptUserIdentity = {
  userMessageId: string;
  userCreatedAt: number;
};

export type OpenCodePromptRetryContext = {
  retryNumber: number;
  retryDelayMs: number;
  attemptNumber: number;
  hiddenRetryCount: number;
  isFreshSessionRecoveryAttempt: boolean;
};

export type OpenCodePromptAttemptContext = {
  attemptNumber: number;
  hiddenRetryCount: number;
  isFreshSessionRecoveryAttempt: boolean;
};

export type OpenCodePromptStartupWatchdog = {
  arm: () => void;
  noteActivity?: () => void;
  dispose: () => void;
};

export type OpenCodePromptStartupWatchdogContext = {
  attemptNumber: number;
  hiddenRetryCount: number;
  isRunActive: () => boolean;
  getOutputLengths: () => { stdout: number; stderr: number };
  settle: (result: OpenCodePromptAttemptResult) => void;
};

export type OpenCodePromptSubagentMonitorContext = {
  subagentRuntime: PreparedOpenCodeSubagentRuntime;
  attemptNumber: number;
  directory: string;
};

export type OpenCodePromptStreamFinishContext = {
  attemptPrompt: string;
  attemptResult: OpenCodePromptAttemptResult;
  stream: OpenCodePromptStreamState;
  runtimeSessionId: string | null;
  attemptNumber: number;
  hiddenRetryCount: number;
  isFreshSessionRecoveryAttempt: boolean;
};

export type OpenCodePromptSessionAdoption = {
  attemptResult: OpenCodePromptAttemptResult;
  rawStdout: string;
  rawStderr: string;
  sessionBuffer: string;
  isFreshSessionRecoveryAttempt: boolean;
  isLoopMainRun: boolean;
  runtimeSessionId: string | null;
};

export type OpenCodePromptMissingConclusionRetryLog = {
  cli: "opencode";
  runId: string;
  tabId: string;
  sessionId: string | null;
  taskRole: LoopTaskRole | undefined;
  loopTaskId: string | undefined;
  loopRound: number | undefined;
  attempt: number;
  retryCount: number;
  maxRetries: number;
  conversationHasFinalConclusion: boolean;
  currentAttemptHasAssistantAnswer: boolean;
  structuredFinalAnswer: boolean;
  stdoutLength: number;
  stderrLength: number;
  freshSessionRecoveryQueued: boolean;
};

export type OpenCodePromptMissingConclusionFailureLog = {
  cli: "opencode";
  runId: string;
  tabId: string;
  sessionId: string | null;
  taskRole: LoopTaskRole | undefined;
  loopTaskId: string | undefined;
  loopRound: number | undefined;
  hiddenRetryCount: number;
  conversationHasFinalConclusion: boolean;
  currentAttemptHasAssistantAnswer: boolean;
  structuredFinalAnswer: boolean;
  stdoutLength: number;
  stderrLength: number;
};

export type OpenCodePromptMissingConclusionRetry = {
  shouldRecoverFreshSession: boolean;
  missingConclusionMessage: string;
  hiddenRetryCount: number;
};

type OpenCodePromptFailureAttempt = {
  attemptResult: OpenCodePromptAttemptResult;
  openCodeOutput: OpenCodePromptRunOutput;
  failureMessage: string;
  hiddenRetryCount: number;
  stdoutLength: number;
  stderrLength: number;
};

export type OpenCodePromptSuccessCompletion = {
  sessionId: string | null;
  durationMs: number | null;
};

export type OpenCodePromptRunPorts = {
  guardRun: (input: PromptRunInput, target: PromptRunTarget) => OpenCodePromptRunGuard;
  resolveWorkspaceCwd: () => string | undefined;
  noteMissingWorkspace: (cli: "opencode", cwd: string | undefined) => void;
  prepareOpenCodeRuntime: (
    input?: string | null | OpenCodeRuntimePreparationInput,
  ) => Promise<OpenCodeRuntimePreparation>;
  getEffectiveThinkingMode: (cli: CliName, model?: string | null) => ThinkingMode;
  applyThinkingWorkspaceFiles: (cli: CliName, thinkingMode: ThinkingMode, cwd?: string) => void;
  shouldAutoCompactContextAfterRunForTarget: (target: PromptRunTarget) => boolean;
  preparePendingLabel: (cli: CliName, tabId: string, prompt: string) => void;
  readGlobalHumanInteractionEnabled: () => boolean;
  buildThinkingPrompt: typeof import("../promptRuntime").buildThinkingPrompt;
  buildHiddenRetryPrompt: typeof import("../promptRuntime").buildHiddenRetryPrompt;
  beforeLoadMessages: () => void;
  loadSessionMessages: (cli: CliName, sessionId: string) => ChatMessage[];
  getPendingSessionDraft: (tabId: string, cli: CliName) => { messages: ChatMessage[] };
  stageRunBeforeUserMessage: (prepared: OpenCodePromptPreparedRun) => void;
  createMessageId: () => string;
  bindRunIdentityBeforeUserBubble: (
    prepared: OpenCodePromptPreparedRun,
    identity: OpenCodePromptUserIdentity,
  ) => void;
  buildUserChatMessage: (input: PromptRunInput, createdAt: number, messageId: string) => ChatMessage;
  appendUserMessage: (messageTarget: ChatMessage[], message: ChatMessage) => void;
  replaceUserMessage: (message: ChatMessage) => void;
  finishRunActivation: (
    prepared: OpenCodePromptPreparedRun,
    identity: OpenCodePromptUserIdentity,
  ) => void;
  isRunActive: () => boolean;
  resolveMessageTarget: () => ChatMessage[];
  getRunId: () => string;
  getSessionId: () => string | null;
  takeContinuationPrompt: () => string | null;
  getHiddenRetryDelayMs: (retryNumber: number) => number;
  waitForHiddenRetryDelay: (retryNumber: number, isRunActive: () => boolean) => Promise<boolean>;
  prepareHiddenRetry: (context: OpenCodePromptRetryContext) => void;
  publishSystem: (content: string) => void;
  t: (key: I18nKey, params?: Record<string, string | number | boolean>) => string;
  buildHiddenRetryStartedMessage: (retryNumber: number) => string;
  logHiddenRetry: (context: OpenCodePromptRetryContext) => void;
  resolveCliSessionIdForResume: (cli: CliName, sessionId: string | null) => string | null;
  beginStreamAttempt: (context: OpenCodePromptAttemptContext) => void;
  prepareOpenCodeSubagentRuntime: (options: {
    cwd: string | undefined;
    runId: string;
    runtime: OpenCodeRuntimePreparation;
    isolateProjectInstructions?: boolean;
  }) => Promise<PreparedOpenCodeSubagentRuntime>;
  shouldAnnounceSubagentMonitorUnavailable: (error: Error | null, alreadyShown: boolean) => boolean;
  prepareSubagentMonitorUnavailableNotice: () => void;
  logSubagentMonitorStart: (context: {
    subagentRuntime: PreparedOpenCodeSubagentRuntime;
    runtimeSessionId: string | null;
    attemptNumber: number;
    hiddenRetryCount: number;
  }) => void;
  getManagedPromptArgs?: (runtime: OpenCodeRuntimePreparation, execution: PromptRunExecutionOptions) => readonly string[];
  createStartupWatchdog: (context: OpenCodePromptStartupWatchdogContext) => OpenCodePromptStartupWatchdog;
  createSubagentMonitor: (context: OpenCodePromptSubagentMonitorContext) => OpenCodeSubagentMonitor;
  runCliStream: typeof import("../cli/commandRunner").runCliStream;
  buildProcessLabel: typeof import("../cli/commandRunner").buildProcessLabel;
  appendBoundedUtf8Text: typeof import("../boundedText").appendBoundedUtf8Text;
  maxRawOutputBytes: number;
  maxHiddenRetries: number;
  onStdoutChunk: (chunk: string, stream: OpenCodePromptStreamState) => void;
  onStderrChunk: (chunk: string, stream: OpenCodePromptStreamState) => void;
  onAttemptProcessStarted: (process: RunProcess, runtimeSessionId: string | null) => void;
  finishStreamAttempt: (context: OpenCodePromptStreamFinishContext) => boolean | Promise<boolean>;
  adoptSession: (adoption: OpenCodePromptSessionAdoption) => void;
  beginSuccessfulExit: (context: {
    attemptResult: OpenCodePromptAttemptResult;
    stream: OpenCodePromptStreamState;
    attemptPrompt: string;
    runtimeSessionId: string | null;
  }) => void;
  parseOpenCodeRunOutput: typeof import("../cli/commandRunner").parseOpenCodeRunOutput;
  recoverOpenCodeMissingAssistantOutput: (input: {
    stdout: string;
    stderr: string;
    cwd?: string;
  }) => Promise<OpenCodePromptRunOutput>;
  appendParsedOutput: (output: OpenCodePromptRunOutput) => ChatMessage[];
  maybeHandleNaturalLanguageHumanInteraction: (
    targetMessages: ChatMessage[],
    finalText: string | null,
  ) => Promise<"continue" | "stopped" | false>;
  hasAssistantFinalConclusionAfterMessage: (
    messages: ChatMessage[],
    messageId: string,
    options?: FinalConclusionCheckOptions,
  ) => boolean;
  shouldRequireExplicitFinalAnswerForRun: (input: PromptRunInput) => boolean;
  resolveOpenCodeSuccessfulExitOutcome: typeof import("../openCodeRunCompletion").resolveOpenCodeSuccessfulExitOutcome;
  buildOpenCodeMissingFinalConclusionMessage: (output: OpenCodePromptRunOutput) => string;
  shouldRecoverOpenCodeLoopMainSessionInFreshSession: typeof import("../openCodeRunCompletion").shouldRecoverOpenCodeLoopMainSessionInFreshSession;
  logMissingFinalConclusionRetry: (payload: OpenCodePromptMissingConclusionRetryLog) => void;
  publishMissingConclusionRetry: (
    messageTarget: ChatMessage[],
    retry: OpenCodePromptMissingConclusionRetry,
  ) => void;
  logMissingFinalConclusionFailure: (payload: OpenCodePromptMissingConclusionFailureLog) => void;
  finalizeMissingFinalConclusion: (context: {
    missingConclusionMessage: string;
    finalMessageTarget: ChatMessage[];
    hiddenRetryCount: number;
    openCodeOutput: OpenCodePromptRunOutput;
  }) => Promise<void>;
  finalizeSuccessfulExit: (context: {
    finalMessageTarget: ChatMessage[];
    openCodeOutput: OpenCodePromptRunOutput;
    currentAttemptHasAssistantAnswer: boolean;
    conversationHasFinalConclusion: boolean;
  }) => Promise<OpenCodePromptSuccessCompletion>;
  publishSuccessfulCompletion: () => void;
  maybeAutoCompactContextAfterPromptSuccess: (
    target: PromptRunTarget,
    sessionId: string | null,
    durationMs: number | null | undefined,
    options?: LoopMainAutoCompactRequest,
  ) => Promise<void>;
  getAttemptFailureMessage: typeof import("../promptRetry").getAttemptFailureMessage;
  buildOpenCodeFailureMessage: (output: OpenCodePromptRunOutput, fallbackMessage: string) => string;
  isHiddenRetryEligibleAttempt: typeof import("../promptRetry").isHiddenRetryEligibleAttempt;
  resetHiddenRetryCountOnRecoveredReply: typeof import("../hiddenRetry").resetHiddenRetryCountOnRecoveredReply;
  recordFailedAttemptRetry: (context: OpenCodePromptFailureAttempt) => void;
  finalizeFailedAttempt: (context: OpenCodePromptFailureAttempt) => Promise<void>;
};

export async function runOpenCodePromptTemplate(
  input: PromptRunInput,
  target: PromptRunTarget,
  executionOptions: PromptRunExecutionOptions = {},
  ports: OpenCodePromptRunPorts,
): Promise<void> {
  if (executionOptions.isAborted?.()) {
    return;
  }
  const guarded = ports.guardRun(input, target);
  if (guarded.status === "skip") {
    return;
  }
  const { prompt, modelPrompt, runCli } = guarded;
  const cwd = executionOptions.cwd ?? ports.resolveWorkspaceCwd();
  ports.noteMissingWorkspace(runCli, cwd);
  const runtimePreparation = await ports.prepareOpenCodeRuntime({
    role: input.taskRole === "subtask" ? "subtask" : "main",
    model: input.model ?? null,
    variant: input.executionProfile?.openCodeVariant !== undefined ? input.executionProfile.openCodeVariant : input.thinkingModeOverride ?? (input.taskRole === "subtask" ? input.loopSubtaskThinkingMode : input.loopMainThinkingMode),
    requiresSubtaskModel: Boolean(input.loopTaskId),
  });
  if (executionOptions.isAborted?.()) {
    return;
  }
  const runtimeModel = runtimePreparation.effectiveModel;
  const thinkingMode = input.thinkingModeOverride ?? ports.getEffectiveThinkingMode(runCli, runtimeModel);
  // Owner production preparation rejects configured workspace files until it can apply them in its own root.
  ports.applyThinkingWorkspaceFiles(runCli, thinkingMode, cwd);
  const shouldAutoCompactAfterRun = ports.shouldAutoCompactContextAfterRunForTarget(target);
  ports.preparePendingLabel(runCli, target.tabId, prompt);
  const includeFinalAnswerInstruction = !input.loopTaskId;
  const humanInteractionEnabled = !input.loopTaskId && ports.readGlobalHumanInteractionEnabled();
  const rulePrompt = modelPrompt;
  const thinkingPrompt = ports.buildThinkingPrompt(runCli, thinkingMode, rulePrompt, {
    includeFinalAnswerInstruction,
    includeHumanInteractionInstruction: humanInteractionEnabled,
  });
  const hiddenRetryPrompt = ports.buildHiddenRetryPrompt(runCli, thinkingMode, {
    includeFinalAnswerInstruction,
  });
  ports.beforeLoadMessages();
  const messageTarget = target.sessionId
    ? ports.loadSessionMessages(runCli, target.sessionId)
    : ports.getPendingSessionDraft(target.tabId, runCli).messages;
  const prepared: OpenCodePromptPreparedRun = {
    input,
    target,
    executionOptions,
    prompt,
    modelPrompt,
    runCli,
    cwd,
    runtimePreparation,
    runtimeModel,
    thinkingMode,
    includeFinalAnswerInstruction,
    humanInteractionEnabled,
    thinkingPrompt,
    hiddenRetryPrompt,
    shouldAutoCompactAfterRun,
    messageTarget,
  };
  ports.stageRunBeforeUserMessage(prepared);
  const userMessageId = input.preloadedUserMessageId ?? ports.createMessageId();
  const userCreatedAt = Date.now();
  const identity = { userMessageId, userCreatedAt };
  ports.bindRunIdentityBeforeUserBubble(prepared, identity);
  const executionModel = runtimeModel ?? null;
  const executionProfile = buildConversationExecutionProfile(
    runtimePreparation.configId,
    executionModel,
    thinkingMode,
    runtimePreparation.effectiveVariant,
  );
  if (!input.preloadedUserMessageId) {
    ports.appendUserMessage(messageTarget, ports.buildUserChatMessage({ ...input, executionModel, executionProfile }, userCreatedAt, userMessageId));
  } else {
    const userMessage = messageTarget.find((message) => message.id === userMessageId);
    if (userMessage) {
      userMessage.executionModel = executionModel;
      userMessage.executionProfile = executionProfile;
      ports.replaceUserMessage(userMessage);
    }
  }
  ports.finishRunActivation(prepared, identity);

  const maxHiddenRetries = input.cliCommandRepairAttempted ? 0 : ports.maxHiddenRetries;
  let hiddenRetryCount = 0;
  const isLoopMainRun = Boolean(input.loopTaskId && input.taskRole === "main");
  let freshSessionRecoveryPending = false;
  let freshSessionRecoveryAttempted = false;
  let monitorUnavailableNoticeShown = false;
  let ruleContinuation: string | null = null;
  let ruleSupplementSent = false;

  while (true) {
    const isFreshSessionRecoveryAttempt = freshSessionRecoveryPending;
    freshSessionRecoveryPending = false;
    if (isFreshSessionRecoveryAttempt) {
      freshSessionRecoveryAttempted = true;
    }
    const attemptNumber = hiddenRetryCount + 1;
    const continuationPrompt = ruleContinuation ?? ports.takeContinuationPrompt();
    ruleContinuation = null;
    const attemptPrompt: string = continuationPrompt
      ?? ((isFreshSessionRecoveryAttempt || hiddenRetryCount === 0) ? thinkingPrompt : hiddenRetryPrompt);
    if (hiddenRetryCount > 0) {
      const retryNumber = hiddenRetryCount;
      const retryDelayMs = ports.getHiddenRetryDelayMs(retryNumber);
      const shouldContinue = await ports.waitForHiddenRetryDelay(retryNumber, ports.isRunActive);
      if (!shouldContinue) {
        return;
      }
      const retryContext = {
        retryNumber,
        retryDelayMs,
        attemptNumber,
        hiddenRetryCount,
        isFreshSessionRecoveryAttempt,
      };
      ports.prepareHiddenRetry(retryContext);
      if (isFreshSessionRecoveryAttempt) {
        ports.publishSystem(ports.t("run.openCodeLoopFreshSessionRecoveryStarted"));
      }
      ports.publishSystem(ports.buildHiddenRetryStartedMessage(retryNumber));
      ports.logHiddenRetry(retryContext);
    }

    const stream: OpenCodePromptStreamState = {
      rawStdout: "",
      rawStderr: "",
      sessionBuffer: "",
      attemptHadNormalReply: false,
    };
    ports.beginStreamAttempt({
      attemptNumber,
      hiddenRetryCount,
      isFreshSessionRecoveryAttempt,
    });
    const runtimeSessionId = isFreshSessionRecoveryAttempt
      ? null
      : ports.resolveCliSessionIdForResume(runCli, ports.getSessionId());
    const subagentRuntime: PreparedOpenCodeSubagentRuntime = await ports.prepareOpenCodeSubagentRuntime({
      cwd,
      runId: ports.getRunId(),
      runtime: runtimePreparation,
      isolateProjectInstructions: executionOptions.isolateProjectInstructions,
    });
    if (executionOptions.isAborted?.()) {
      subagentRuntime.dispose();
      return;
    }
    if (ports.shouldAnnounceSubagentMonitorUnavailable(subagentRuntime.error, monitorUnavailableNoticeShown)) {
      monitorUnavailableNoticeShown = true;
      ports.prepareSubagentMonitorUnavailableNotice();
      ports.publishSystem(ports.t("run.openCodeSubagentMonitorUnavailable"));
    }
    ports.logSubagentMonitorStart({
      subagentRuntime,
      runtimeSessionId,
      attemptNumber,
      hiddenRetryCount,
    });
    const attemptResult = await runOpenCodePromptAttemptStream({
      ports,
      stream,
      runCli,
      attemptPrompt,
      cwd,
      runtimeSessionId,
      thinkingMode,
      runtimePreparation,
      executionOptions,
      subagentRuntime,
      attemptNumber,
      hiddenRetryCount,
      useManagedPrompt: isLoopMainRun,
    });
    if (!await ports.finishStreamAttempt({
      attemptPrompt,
      attemptResult,
      stream,
      runtimeSessionId,
      attemptNumber,
      hiddenRetryCount,
      isFreshSessionRecoveryAttempt,
    })) {
      return;
    }
    ports.adoptSession({
      attemptResult,
      rawStdout: stream.rawStdout,
      rawStderr: stream.rawStderr,
      sessionBuffer: stream.sessionBuffer,
      isFreshSessionRecoveryAttempt,
      isLoopMainRun,
      runtimeSessionId,
    });
    if (attemptResult.type === "exit" && attemptResult.code === 0) {
      ports.beginSuccessfulExit({
        attemptResult,
        stream,
        attemptPrompt,
        runtimeSessionId,
      });
      let openCodeOutput = ports.parseOpenCodeRunOutput(stream.rawStdout, stream.rawStderr);
      if (!openCodeOutput.hasStructuredFinalAnswer) {
        openCodeOutput = await ports.recoverOpenCodeMissingAssistantOutput({
          stdout: stream.rawStdout,
          stderr: stream.rawStderr,
          cwd,
        });
      }
      const supplement = !ruleSupplementSent
        && promptRuleSupplement(attemptPrompt, openCodeOutput.finalText ?? "");
      if (supplement) {
        ruleSupplementSent = true;
        ruleContinuation = supplement;
        continue;
      }
      const finalMessageTarget = ports.appendParsedOutput(openCodeOutput);
      const humanInteractionResult = await ports.maybeHandleNaturalLanguageHumanInteraction(
        finalMessageTarget,
        openCodeOutput.finalText,
      );
      if (humanInteractionResult === "stopped") {
        return;
      }
      if (humanInteractionResult === "continue") {
        hiddenRetryCount = 0;
        freshSessionRecoveryPending = false;
        continue;
      }
      const conversationHasFinalConclusion = ports.hasAssistantFinalConclusionAfterMessage(
        finalMessageTarget,
        userMessageId,
        {
          observedFinalAnswer: openCodeOutput.hasStructuredFinalAnswer,
          fallbackCreatedAt: userCreatedAt,
          requireExplicitFinalAnswer: ports.shouldRequireExplicitFinalAnswerForRun(input),
        },
      );
      const currentAttemptHasAssistantAnswer = stream.attemptHadNormalReply
        || Boolean(openCodeOutput.finalText?.trim());
      const successfulExitOutcome = ports.resolveOpenCodeSuccessfulExitOutcome({
        isLoopRun: Boolean(input.loopTaskId),
        currentAttemptHasAssistantAnswer,
        conversationHasFinalConclusion,
        hiddenRetryCount,
        maxHiddenRetries,
      });
      if (successfulExitOutcome !== "complete") {
        const missingConclusionMessage = ports.buildOpenCodeMissingFinalConclusionMessage(openCodeOutput);
        if (successfulExitOutcome === "retry") {
          const shouldRecoverFreshSession = ports.shouldRecoverOpenCodeLoopMainSessionInFreshSession({
            isLoopMainRun,
            hasResumableSession: Boolean(ports.resolveCliSessionIdForResume(runCli, ports.getSessionId())),
            hasProviderError: Boolean(openCodeOutput.errorText),
            freshSessionRecoveryAttempted,
          });
          ports.logMissingFinalConclusionRetry({
            cli: runCli,
            runId: ports.getRunId(),
            tabId: target.tabId,
            sessionId: ports.getSessionId(),
            taskRole: input.taskRole,
            loopTaskId: input.loopTaskId,
            loopRound: input.loopRound,
            attempt: hiddenRetryCount + 1,
            retryCount: hiddenRetryCount,
            maxRetries: maxHiddenRetries,
            conversationHasFinalConclusion,
            currentAttemptHasAssistantAnswer,
            structuredFinalAnswer: openCodeOutput.hasStructuredFinalAnswer,
            stdoutLength: stream.rawStdout.length,
            stderrLength: stream.rawStderr.length,
            freshSessionRecoveryQueued: shouldRecoverFreshSession,
          });
          if (shouldRecoverFreshSession) {
            freshSessionRecoveryPending = true;
          }
          ports.publishMissingConclusionRetry(finalMessageTarget, {
            shouldRecoverFreshSession,
            missingConclusionMessage,
            hiddenRetryCount,
          });
          hiddenRetryCount += 1;
          continue;
        }
        ports.logMissingFinalConclusionFailure({
          cli: runCli,
          runId: ports.getRunId(),
          tabId: target.tabId,
          sessionId: ports.getSessionId(),
          taskRole: input.taskRole,
          loopTaskId: input.loopTaskId,
          loopRound: input.loopRound,
          hiddenRetryCount,
          conversationHasFinalConclusion,
          currentAttemptHasAssistantAnswer,
          structuredFinalAnswer: openCodeOutput.hasStructuredFinalAnswer,
          stdoutLength: stream.rawStdout.length,
          stderrLength: stream.rawStderr.length,
        });
        await ports.finalizeMissingFinalConclusion({
          missingConclusionMessage,
          finalMessageTarget,
          hiddenRetryCount,
          openCodeOutput,
        });
        return;
      }
      const completion = await ports.finalizeSuccessfulExit({
        finalMessageTarget,
        openCodeOutput,
        currentAttemptHasAssistantAnswer,
        conversationHasFinalConclusion,
      });
      const deferEndStatus = shouldAutoCompactAfterRun && !input.loopTaskId;
      if (!deferEndStatus) {
        ports.publishSuccessfulCompletion();
      }
      let compactionStarted = false;
      if (shouldAutoCompactAfterRun) {
        const compactTarget = { ...target, sessionId: completion.sessionId };
        compactionStarted = await scheduleAutoCompactAfterPrompt({ ...input, model: runtimeModel ?? undefined, thinkingModeOverride: thinkingMode }, compactTarget, (options) =>
          ports.maybeAutoCompactContextAfterPromptSuccess(compactTarget, compactTarget.sessionId, completion.durationMs, options));
      }
      if (deferEndStatus && !compactionStarted) {
        ports.publishSuccessfulCompletion();
      }
      return;
    }

    const openCodeOutput = ports.parseOpenCodeRunOutput(stream.rawStdout, stream.rawStderr);
    const fallbackMessage = ports.getAttemptFailureMessage(attemptResult, stream.rawStderr);
    const retryEvidence = openCodeOutput.errorText
      ? `${openCodeOutput.errorText}\n${fallbackMessage}`
      : fallbackMessage;
    hiddenRetryCount = ports.resetHiddenRetryCountOnRecoveredReply(hiddenRetryCount, stream.attemptHadNormalReply);
    const failure: OpenCodePromptFailureAttempt = {
      attemptResult,
      openCodeOutput,
      failureMessage: attemptResult.type === "error" && !openCodeOutput.errorText
        ? fallbackMessage
        : ports.buildOpenCodeFailureMessage(openCodeOutput, fallbackMessage),
      hiddenRetryCount,
      stdoutLength: stream.rawStdout.length,
      stderrLength: stream.rawStderr.length,
    };
    if (hiddenRetryCount < maxHiddenRetries && ports.isHiddenRetryEligibleAttempt(attemptResult, retryEvidence)) {
      ports.recordFailedAttemptRetry(failure);
      hiddenRetryCount += 1;
      continue;
    }
    await ports.finalizeFailedAttempt(failure);
    return;
  }
}

async function runOpenCodePromptAttemptStream(options: {
  useManagedPrompt: boolean;
  ports: OpenCodePromptRunPorts;
  stream: OpenCodePromptStreamState;
  runCli: "opencode";
  attemptPrompt: string;
  cwd: string | undefined;
  runtimeSessionId: string | null;
  thinkingMode: ThinkingMode;
  runtimePreparation: OpenCodeRuntimePreparation;
  executionOptions: PromptRunExecutionOptions;
  subagentRuntime: PreparedOpenCodeSubagentRuntime;
  attemptNumber: number;
  hiddenRetryCount: number;
}): Promise<OpenCodePromptAttemptResult> {
  const {
    ports,
    stream,
    runCli,
    attemptPrompt,
    cwd,
    runtimeSessionId,
    thinkingMode,
    runtimePreparation,
    executionOptions,
    subagentRuntime,
    attemptNumber,
    hiddenRetryCount,
  } = options;
  return await new Promise<OpenCodePromptAttemptResult>((resolve) => {
    let settled = false;
    let runProcess: RunProcess | undefined;
    let settleAttempt: (result: OpenCodePromptAttemptResult) => void = () => {};
    const watchdog = ports.createStartupWatchdog({
      attemptNumber,
      hiddenRetryCount,
      isRunActive: ports.isRunActive,
      getOutputLengths: () => ({
        stdout: stream.rawStdout.length,
        stderr: stream.rawStderr.length,
      }),
      settle: (result) => {
        settleAttempt(result);
      },
    });
    const subagentMonitor = ports.createSubagentMonitor({
      subagentRuntime,
      attemptNumber,
      directory: cwd ?? process.cwd(),
    });
    const settle = (result: OpenCodePromptAttemptResult): void => {
      if (settled) {
        return;
      }
      settled = true;
      subagentMonitor.finish(result.type === "exit" && result.code === 0 ? "completed" : "failed");
      subagentRuntime.dispose();
      watchdog.dispose();
      if (runProcess) recordLoopSubtaskProcessResult(runProcess);
      resolve(result);
    };
    settleAttempt = settle;
    watchdog.arm();
    const managed = options.subagentRuntime.endpointSource === "managed-server"
      && options.subagentRuntime.connection && options.useManagedPrompt;
    let managedArgs: readonly string[];
    try { managedArgs = managed ? ports.getManagedPromptArgs?.(runtimePreparation, executionOptions) ?? [] : []; }
    catch (error) { settle({ type: "error", error: error instanceof Error ? error : new Error(String(error)) }); return; }
    const handlers = {
        onActivity: () => { if (!settled && ports.isRunActive()) watchdog.noteActivity?.(); },
        onStdout: (chunk: string) => {
          if (settled || !ports.isRunActive()) {
            return;
          }
          stream.rawStdout = ports.appendBoundedUtf8Text(stream.rawStdout, chunk, ports.maxRawOutputBytes).text;
          ports.onStdoutChunk(chunk, stream);
        },
        onStderr: (chunk: string) => {
          if (settled || !ports.isRunActive()) {
            return;
          }
          stream.rawStderr = ports.appendBoundedUtf8Text(stream.rawStderr, chunk, ports.maxRawOutputBytes).text;
          ports.onStderrChunk(chunk, stream);
        },
        onExit: (code: number | null) => {
          settle({ type: "exit", code });
        },
        onError: (error: Error) => {
          settle({ type: "error", error });
        },
      };
    // Only classic main runs use this managed-server compatibility transport.
    // Owner streams, configured attach and other roles retain their existing ports.
    runProcess = managed
      ? runOpenCodeManagedPrompt({
        connection: options.subagentRuntime.connection!,
        cwd: cwd ?? process.cwd(), sessionId: runtimeSessionId,
        model: runtimePreparation.effectiveModel, variant: runtimePreparation.effectiveVariant,
        args: managedArgs,
        prompt: attemptPrompt, maxBytes: ports.maxRawOutputBytes,
        isCurrent: () => !settled && ports.isRunActive() && !executionOptions.isAborted?.()
          && JSON.stringify(ports.getManagedPromptArgs?.(runtimePreparation, executionOptions) ?? []) === JSON.stringify(managedArgs),
        onSession: sessionId => subagentMonitor.setParentSessionId(sessionId),
      }, handlers)
      : ports.runCliStream(runCli, attemptPrompt, handlers, {
        cwd,
        sessionId: runtimeSessionId,
        thinkingMode,
        openCodeVariant: runtimePreparation.effectiveVariant,
        openCodeSmallVariant: runtimePreparation.subtaskVariant,
        model: runtimePreparation.effectiveModel,
        openCodeSmallModel: runtimePreparation.subtaskModel,
        openCodeConfigContent: runtimePreparation.configContent,
        envOverrides: runtimePreparation.envOverrides,
        isolateProjectInstructions: executionOptions.isolateProjectInstructions,
        openCodeServerUrl: subagentRuntime.connection?.serverUrl,
        processLabel: ports.buildProcessLabel(runCli, runtimeSessionId ?? ports.getRunId()),
      },
    );
    if (settled) recordLoopSubtaskProcessResult(runProcess);
    // A missing command or a rejected overlay can return a placeholder handle.
    // A real handle is evidence of process handoff, not native prompt acceptance.
    if (!managed && !settled && runProcess.pid !== undefined && runProcess.pid > 0) {
      executionOptions.onClassicSubtaskRunnerObserved?.("opencode-process-handle");
    }
    ports.onAttemptProcessStarted(runProcess, runtimeSessionId);
  });
}
