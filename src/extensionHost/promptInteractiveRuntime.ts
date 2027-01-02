import { realpath } from "fs/promises";
import { randomUUID } from "crypto";
import { relative } from "path";
import {
  buildPromptHumanInteractionContinuation,
  buildPromptHumanInteractionSubmissionMessage,
  requestPromptHumanInteraction,
} from "./promptHumanInteraction";
import { appendBoundedUtf8Text } from "../boundedText";
import { buildConversationExecutionProfile } from "../conversationTabConfiguration";
import type { CodexRuntimeConfigEvidence } from "../config/codexRuntimeConfigIdentity";
import type { LoopMainAutoCompactRequest } from "../loopMainAutoCompact";
import { scheduleAutoCompactAfterPrompt } from "../loopSubtaskAutoCompact";
import { isCliCommandRepairableError } from "../cli/cliCommandRepair";
import { getDebugLogging } from "../cli/config";
import type { OpenCodeTaskListItem } from "../cli/openCodeTaskList";
import type { CliName, InteractiveMode, ThinkingMode } from "../cli/types";
import { hasAssistantFinalConclusionAfterMessage } from "../finalConclusion";
import { containsFinalAnswerTextMarker } from "../finalAnswerProtocol";
import { buildHiddenRetryFailureMessage, getHiddenRetryDelayMs, resetHiddenRetryCountOnRecoveredReply } from "../hiddenRetry";
import { createLoopSubtaskFailure, normalizeLoopSubtaskFailure, type LoopSubtaskFailure } from "../loopSubtaskFailure";
import {
  buildNaturalLanguageHumanInteractionRequest,
  buildCodexHumanInteractionResolution,
  createHumanInteractionRejectedError,
  isHumanInteractionRejectedErrorInfo,
  normalizeHumanInteractionRequestFromCodex,
  type HumanInteractionRequest,
  type HumanInteractionSubmission,
} from "../humanInteraction";
import {
  resolveCodexAssistantMessageContinuation,
  separateCodexReasoningItemDelta,
} from "../interactive/codexRunnerRuntime";
import { CodexUnexpectedTurnExitError } from "../interactive/codexRunner";
import { prepareGrokThinkingContinuation } from "../interactive/grokThinkingBubbles";
import { buildGrokHumanInteractionResolution, isGrokUserQuestionMethod, normalizeHumanInteractionRequestFromGrok } from "../interactive/grokUserQuestion";
import type { CodexRunSelection } from "../interactive/codexThreadSelection";
import type { InteractiveRunnerManager } from "../interactive/manager";
import { isLocalSessionId } from "../interactive/sessionHistoryRepair";
import type { I18nKey } from "../i18n";
import { logCliInteractiveOutput, logCliInteractiveStart, logCliRaw, logError, logEssential, logInfo, logPromptAppendDiagnostic, sanitizeEnv } from "../logger";
import {
  buildHiddenRetryLimitMessage,
  buildHiddenRetryQueuedMessage,
  buildHiddenRetryStartedMessage,
  createHiddenRetryErrorTraceMessage,
  getErrorInfo,
  HIDDEN_RETRY_MAX_RETRIES,
  isHiddenRetryEligibleErrorInfo,
  waitForHiddenRetryDelay,
} from "../promptRetry";
import { buildUserChatMessage } from "../panelStateBuilder";
import { buildHiddenRetryPrompt, buildThinkingPrompt } from "../promptRuntime";
import { promptRuleSupplement } from "../promptRuleIndex";
import {
  appendMessageToStore,
  isVibeTaskRunRecord,
  type LoopTaskRole,
  type TaskRunRecord,
  type TaskRunStatus,
} from "../promptRunState";
import { createSubagentProgressController, type SubagentProgressLabels } from "../subagentProgress";
import { projectTraceMessage, type TraceMessageKind } from "../traceDisplay";
import type { ChatMessage } from "../webview/types";
import type { PromptRunInput, PromptRunTarget } from "../promptRunTypes";
import {
  createUnsupportedPromptRuntimeError,
  resolvePromptRuntimeCapability,
  type InteractiveTabRun,
  type PromptRunExecutionOptions,
} from "./promptExecutionShared";
import { createInteractiveLaunchStrategies, isInteractiveLaunchCli, type InteractiveLaunchDeps } from "./interactiveLaunchStrategy";
import { createInteractiveTurnStrategies, runInteractiveTurn, type InteractiveAssistantChunkOptions } from "./interactiveTurnStrategy";
import { captureVibeDelegationNativeTurn, type VibeDelegationNativeTurn } from "./vibeDelegationNativeOptions";
import { readSharedConfigSelection } from "../config/configService";

type TraceMessageOptions = {
  id?: string;
  merge?: boolean;
  persist?: boolean;
  forceTraceBubble?: boolean;
  taskListItems?: OpenCodeTaskListItem[];
};

export type PromptInteractiveRuntimeHostDeps = InteractiveLaunchDeps & {
  AI_TASK_RAW_OUTPUT_MAX_BYTES: number;
  activeRunsByTabId: Map<string, InteractiveTabRun>;
  adoptSessionId: (cli: CliName, sessionId: string, tabId?: string | null) => void;
  bindOrdinaryLoopMainSession?: (taskId: string, cli: CliName, previousSessionId: string | null, sessionId: string) => void;
  applyProcessTitle: (runId: string, cli: CliName, sessionId: string | null) => void;
  applyThinkingWorkspaceFiles: (cli: CliName, thinkingMode: ThinkingMode, cwd?: string) => void;
  appendTaskRun: (record: TaskRunRecord, options?: { notifyCompletion?: boolean }) => void;
  onSubtaskRunStarted?: (taskId: string) => void;
  buildSubagentProgressLabels: () => SubagentProgressLabels;
  buildTaskRunCompletionText: (status: TaskRunStatus, durationMs?: number | null, record?: TaskRunRecord, messages?: readonly ChatMessage[]) => string;
  createMessageId: () => string;
  getActiveConfigIdForCli: (cli: CliName) => string | null;
  getConversationTabById: (tabId: string) => { sessionId?: string | null; cli?: CliName; sessionIdByCli?: Partial<Record<CliName, string>> } | null | undefined;
  getWorkspaceKey?: () => string;
  readSharedConfigSelection?: (cli: CliName) => Promise<{ ready: boolean; configId: string | null; revision: string } | null>;
  getTabRunRevision?: (tabId: string) => object | undefined;
  takeOverSessionForTab?: (target: PromptRunTarget, isAborted?: () => boolean) => Promise<boolean>;
  getEffectiveThinkingMode: (cli: CliName, model?: string | null) => ThinkingMode;
  getGlobalHumanInteractionEnabled: () => boolean;
  getPendingSessionDraft: (tabId: string, cli: CliName) => { messages: ChatMessage[] };
  getSelectedCliModel: (cli: CliName, configId?: string | null) => string | null;
  preparePiSelection?: (tabId: string, sessionId: string | null, configId: string | null) => Promise<import("./piSessionOptions").PiPendingSelection | undefined>;
  readRuntimeConfigFingerprint?: (cli: CliName, configId: string | null, workingDirectory?: string, codexEvidence?: CodexRuntimeConfigEvidence) => Promise<string>;
  getModelDisplayName?: (cli: CliName, model: string | null) => string | null;
  getWorkspaceInteractiveMode: (cli: CliName) => InteractiveMode;
  getInteractiveRunnerManager: () => InteractiveRunnerManager;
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
  migrateLocalSessionToTargetSession: (
    cli: CliName, localSessionId: string, targetSessionId: string, options?: { sourceMessages?: ChatMessage[] }
  ) => boolean;
  persistMessagesForTab: (cli: CliName, sessionId: string | null, tabId: string, messages: ChatMessage[]) => void;
  preparePendingLabel: (cli: CliName, tabId: string, prompt: string) => void;
  resolveClaudeInteractiveEntrypoint?: (command: string | undefined) => string | undefined;
  resolveCodexInteractiveSelection: (sessionId: string) => CodexRunSelection | null;
  resolveInteractiveMappedId: (cli: CliName, sessionId: string) => string | null;
  resolvePiConversationId?: (sessionId: string) => string | undefined;
  resolveInteractiveSessionForResume: (cli: CliName, sessionId: string | null, tabId: string | null) => Promise<string | null | undefined>;
  resolveWorkspaceCwd: () => string | undefined;
  requestHumanInteraction: (request: HumanInteractionRequest) => Promise<HumanInteractionSubmission>;
  cancelHumanInteractionForTab: (tabId: string, statusText?: string) => void;
  sendPanelMessage: (payload: Record<string, unknown>) => void;
  sendRunStatusForTab: (tabId: string, status: "start" | "end" | "error" | "stopped", options?: {
    message?: string;
    prompt?: string;
    startedAt?: number;
  }) => void;
  shouldAutoCompactContextAfterRunForTarget: (target: PromptRunTarget) => boolean;
  getPiAutoCompactionEnabled?: () => boolean;
  shouldRequireExplicitFinalAnswerForRun: (input: PromptRunInput) => boolean;
  t: (key: I18nKey, params?: Record<string, string | number | boolean>) => string;
  updateProcessTitle: (cli: CliName, sessionId: string) => void;
  upsertInteractiveMapping: (
    cli: CliName,
    sessionId: string,
    mappedId: string,
    options?: { freezePrevious?: string; codexSelection?: CodexRunSelection | null; piConversationId?: string },
  ) => void;
};

export type PromptInteractiveRuntimeHost = {
  runPromptInteractive: (
    input: PromptRunInput,
    target: PromptRunTarget,
    executionOptions?: PromptRunExecutionOptions,
  ) => Promise<void>;
};

export function createPromptInteractiveRuntimeHost(deps: PromptInteractiveRuntimeHostDeps): PromptInteractiveRuntimeHost {
  const launchStrategies = createInteractiveLaunchStrategies(deps);
  const interactiveTurnStrategies = createInteractiveTurnStrategies();
  const {
    AI_TASK_RAW_OUTPUT_MAX_BYTES,
    activeRunsByTabId: interactiveRunsByTabId,
    adoptSessionId,
    applyProcessTitle,
    applyThinkingWorkspaceFiles,
    appendTaskRun,
    buildSubagentProgressLabels,
    buildTaskRunCompletionText,
    createMessageId,
    getActiveConfigIdForCli,
    getConversationTabById,
    getEffectiveThinkingMode,
    getGlobalHumanInteractionEnabled,
    getPendingSessionDraft,
    getSelectedCliModel,
    getWorkspaceInteractiveMode,
    getInteractiveRunnerManager,
    loadSessionMessages,
    logCliStartup,
    maybeAutoCompactContextAfterPromptSuccess,
    maybePersistLongTermMemoryFromRun,
    migrateLocalSessionToTargetSession,
    persistMessagesForTab,
    preparePendingLabel,
    resolveCodexInteractiveSelection,
    resolveInteractiveMappedId,
    resolveInteractiveSessionForResume,
    resolveWorkspaceCwd,
    requestHumanInteraction,
    cancelHumanInteractionForTab,
    sendPanelMessage,
    sendRunStatusForTab,
    shouldAutoCompactContextAfterRunForTarget,
    getPiAutoCompactionEnabled,
    shouldRequireExplicitFinalAnswerForRun,
    t,
    updateProcessTitle,
    upsertInteractiveMapping,
  } = deps;
  async function runPromptInteractive(
    input: PromptRunInput,
    target: PromptRunTarget,
    executionOptions: PromptRunExecutionOptions = {},
  ): Promise<void> {
    let prompt = input.displayPrompt;
    let modelPrompt = input.modelPrompt || prompt;
    const prepareOriginalSession = executionOptions.prepareOriginalSession;
    const loopPlusMainRuntime = input.loopPlusMainRuntime;
    const recovery = loopPlusMainRuntime?.recovery;
    if (recovery && (target.cli !== "codex" || !target.sessionId || target.tabId !== recovery.target.tabId
      || target.cli !== recovery.target.cli || target.sessionId !== recovery.target.sessionId
      || prepareOriginalSession)) return;
    const contextTags = Array.isArray(input.contextTags)
      ? input.contextTags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0)
      : [];
    if (!prompt || executionOptions.isAborted?.()) {
      return;
    }
    const nativeChild = input.vibeChild;
    const preparingTab = getConversationTabById(target.tabId);
    const preparingSessionId = preparingTab?.sessionId;
    const preparingCliSessionId = preparingTab?.sessionIdByCli?.[target.cli];
    const preparingWorkspace = deps.getWorkspaceKey?.();
    const isPreparationAborted = (): boolean => executionOptions.isAborted?.() === true
      || !preparingTab || getConversationTabById(target.tabId) !== preparingTab
      || (preparingTab.cli !== undefined && preparingTab.cli !== target.cli)
      || preparingTab.sessionId !== preparingSessionId
      || preparingTab.sessionIdByCli?.[target.cli] !== preparingCliSessionId
      || deps.getWorkspaceKey?.() !== preparingWorkspace;
    if (nativeChild && (!preparingTab || preparingTab.cli !== target.cli
      || nativeChild.workspaceKey !== preparingWorkspace || target.sessionId || preparingSessionId
      || Object.values(preparingTab.sessionIdByCli ?? {}).some(Boolean))) {
      throw Object.assign(new Error("无法确认委派工作区和新的独立标签。"), { code: "STALE_OPTIONS" });
    }
    if (isPreparationAborted()) return;
    const cli = target.cli;
    if (!isInteractiveLaunchCli(cli, launchStrategies)) {
      const capability = resolvePromptRuntimeCapability(cli, "interactive", false);
      if (!capability.supported) {
        throw createUnsupportedPromptRuntimeError(capability, `interactive-runner-unsupported:${cli}`);
      }
      throw createUnsupportedPromptRuntimeError({
        supported: false, cli, mode: "interactive", reason: "runtime-strategy-unavailable",
      }, `interactive-runner-unsupported:${cli}`);
    }
    const capability = resolvePromptRuntimeCapability(cli, "interactive");
    if (!capability.supported) {
      throw createUnsupportedPromptRuntimeError(capability, `interactive-runner-unsupported:${cli}`);
    }
    const launchStrategy = launchStrategies[cli];
    if (nativeChild && !launchStrategy.supportsVibeChild) {
      throw Object.assign(new Error("目标 CLI 未装配可强制执行本次权限的委派入口。"), { code: "PERMISSION_UNAVAILABLE" });
    }
    if (interactiveRunsByTabId.get(target.tabId)?.stopped === false) {
      throw Object.assign(new Error("当前标签仍有任务运行，请先停止原任务再重试。"), { code: "SESSION_RUN_ACTIVE" });
    }
    input.onLoopPlusInteractiveStage?.("take-over-target");
    if (!recovery && !executionOptions.requireOriginalSession && deps.takeOverSessionForTab
      && !await deps.takeOverSessionForTab(target, isPreparationAborted)) {
      return;
    }
    if (isPreparationAborted()) return;

    const interactiveRunnerManager = getInteractiveRunnerManager();

    const workspaceCwd = resolveWorkspaceCwd();
    const executionCwd = executionOptions.cwd ?? workspaceCwd;
    const childLaunch = nativeChild && workspaceCwd && executionCwd
      ? { workspaceKey: nativeChild.workspaceKey, cwd: executionCwd, boundary: nativeChild.boundary } : undefined;
    if (nativeChild && (!childLaunch || nativeChild.boundary?.kind !== (nativeChild.permission === "read" ? "read-only" : "workspace-write"))) {
      throw Object.assign(new Error("无法确认委派所需的工作区和权限边界。"), { code: "PERMISSION_UNAVAILABLE" });
    }
    const cwd = cli === "pi" && executionCwd ? await realpath(executionCwd) : executionCwd;
    const piWorkspace = cli === "pi" && workspaceCwd ? await realpath(workspaceCwd) : workspaceCwd;
    const activeConfigId = prepareOriginalSession?.configId ?? getActiveConfigIdForCli(cli);
    if (nativeChild && (!activeConfigId || activeConfigId !== nativeChild.configId)) {
      throw Object.assign(new Error("无法确认委派目标的激活档案。"), { code: "STALE_OPTIONS" });
    }
    const readSelection = deps.readSharedConfigSelection ?? readSharedConfigSelection;
    const needsSharedChildSelection = nativeChild && (cli === "dsh" || cli === "claude" || cli === "grok" || cli === "zcode");
    const childSelection = needsSharedChildSelection ? await readSelection(cli) : undefined;
    if (needsSharedChildSelection && (!childSelection?.ready || !childSelection.revision || childSelection.configId !== nativeChild.configId)) {
      throw Object.assign(new Error("无法确认委派目标的激活档案。"), { code: "STALE_OPTIONS" });
    }
    const assertChildSelectionCurrent = async (): Promise<void> => {
      if (!needsSharedChildSelection || !nativeChild) return;
      const current = await readSelection(cli);
      if (!current?.ready || current.configId !== nativeChild.configId || current.revision !== childSelection?.revision) {
        throw Object.assign(new Error("目标激活档案已变化，委派未发送。"), { code: "STALE_OPTIONS" });
      }
    };
    await assertChildSelectionCurrent();
    const isExecutionConfigCurrent = () => prepareOriginalSession
      ? prepareOriginalSession.isConfigCurrent()
      : getActiveConfigIdForCli(cli) === activeConfigId;
    const assertOriginalConfigCurrent = () => {
      if (prepareOriginalSession && !isExecutionConfigCurrent()) throw new Error("原配置已变化，任务未启动。");
    };
    assertOriginalConfigCurrent();
    if (prepareOriginalSession && (cli !== "codex" || !prepareOriginalSession.codexConfigEvidence || !deps.readRuntimeConfigFingerprint)) {
      throw new Error("无法确认 Codex 原档案的运行配置，任务未启动。");
    }
    input.onLoopPlusInteractiveStage?.("read-config");
    const configFingerprint = await deps.readRuntimeConfigFingerprint?.(cli, activeConfigId, cwd, prepareOriginalSession?.codexConfigEvidence);
    if (isPreparationAborted()) return;
    assertOriginalConfigCurrent();
    let piSelection = cli === "pi" && !input.loopTaskId && !input.executionProfile
      && getWorkspaceInteractiveMode(cli) === "coding"
      ? await deps.preparePiSelection?.(target.tabId, target.sessionId, activeConfigId) : undefined;
    if (isPreparationAborted()) return;
    const requestedModel = prepareOriginalSession ? input.model ?? null : input.executionProfile
      ? input.executionProfile.model
      : input.model || getSelectedCliModel(cli, activeConfigId);

    input.onLoopPlusInteractiveStage?.("resolve-model");
    const selectedModel = launchStrategy.resolveModel
      ? await launchStrategy.resolveModel(requestedModel)
      : requestedModel;
    if (isPreparationAborted()) return;
    const executionModel = deps.getModelDisplayName?.(cli, selectedModel) ?? selectedModel;
    const thinkingMode = input.thinkingModeOverride ?? getEffectiveThinkingMode(cli, selectedModel);
    const executionProfile = buildConversationExecutionProfile(activeConfigId, selectedModel, thinkingMode);
    const interactiveMode = input.vibeChild ? "coding" : getWorkspaceInteractiveMode(cli);
    if (!input.vibeChild) applyThinkingWorkspaceFiles(cli, thinkingMode, cwd);

    const tabId = target.tabId;
    let nativeRunRevision: object | undefined;
    const vibeNativeTurn: VibeDelegationNativeTurn | undefined = !input.taskRole && !input.loopTaskId
      && !loopPlusMainRuntime && !input.loopAsk && !executionOptions.registerQuestionRun
      ? await captureVibeDelegationNativeTurn({
        cli, workspaceKey: preparingWorkspace ?? deps.getWorkspaceKey?.() ?? "no-workspace", configId: activeConfigId,
        readSelection,
        isCurrent: () => getConversationTabById(tabId) === preparingTab && preparingTab?.cli === cli
          && deps.getWorkspaceKey?.() === preparingWorkspace && getActiveConfigIdForCli(cli) === activeConfigId
          && (nativeRunRevision === undefined || deps.getTabRunRevision?.(tabId) === nativeRunRevision),
        child: nativeChild && {
          model: nativeChild.model ?? input.executionProfile?.model ?? input.model ?? null,
          thinkingMode: nativeChild.thinkingMode ?? input.thinkingModeOverride ?? null,
          verifyBeforeSend: nativeChild.verifyBeforeSend,
          registerAppend: nativeChild.registerAppend && (append => nativeChild.registerAppend?.(append && (async (prompt, verify) => {
            const sessionId = uiSessionId;
            if (!sessionId || !isCurrentChild()) return false;
            const sent = await append(prompt, async actual => {
              await verify(actual);
              if (!isCurrentChild() || uiSessionId !== sessionId) {
                throw Object.assign(new Error("委派会话已变化，补充指令未发送。"), { code: "INVALID_CHILD_TARGET" });
              }
            });
            if (sent && isCurrentChild() && uiSessionId === sessionId) {
              appendMessageForTab(buildUserChatMessage({
                displayPrompt: prompt, contextTags: [], executionModel, executionProfile,
              }, Date.now(), createMessageId()));
              flushPersistForInteractiveRun();
            }
            return sent;
          }))),
        },
      })
      : undefined;
    if (isPreparationAborted()) return;
    const shouldAutoCompactAfterRun = !input.vibeChild && !input.vibeContinuation && shouldAutoCompactContextAfterRunForTarget(target);
    input.onLoopPlusInteractiveStage?.("resolve-session");
    const resolvedSessionId = nativeChild ? null : recovery || executionOptions.requireOriginalSession
      ? target.sessionId
      : await resolveInteractiveSessionForResume(cli, target.sessionId, tabId);
    if (resolvedSessionId === undefined || isPreparationAborted()) {
      return;
    }
    if (!prepareOriginalSession && !recovery) preparePendingLabel(cli, tabId, prompt);

    let uiSessionId = resolvedSessionId;
    let messageTarget = uiSessionId
      ? loadSessionMessages(cli, uiSessionId)
      : getPendingSessionDraft(tabId, cli).messages;

    const includeFinalAnswerInstruction = !input.loopTaskId;
    const humanInteractionEnabledForVibeRun = !input.vibeChild && interactiveMode === "coding"
      && !input.loopTaskId
      && getGlobalHumanInteractionEnabled();
    const hiddenRetryPrompt = buildHiddenRetryPrompt(cli, thinkingMode, {
      includeFinalAnswerInstruction, vibeChild: Boolean(nativeChild),
    });
    const debugLogging = getDebugLogging();
    input.onLoopPlusInteractiveStage?.("prepare-launch");
    const piConversationId = cli === "pi" ? (uiSessionId && deps.resolvePiConversationId?.(uiSessionId))
      || (uiSessionId && !isLocalSessionId(uiSessionId) ? uiSessionId : randomUUID()) : undefined;
    const piMappedSessionPath = cli === "pi" && uiSessionId ? resolveInteractiveMappedId("pi", uiSessionId) : null;
    await assertChildSelectionCurrent();
    const preparation = launchStrategy.prepare({
      requestedModel,
      selectedModel,
      thinkingMode,
      interactiveMode,
      imagePaths: input.imagePaths,
      isolateProjectInstructions: executionOptions.isolateProjectInstructions,
      sessionId: uiSessionId,
      tabId,
      activeConfigId,
      vibeChild: childLaunch && nativeChild ? {
        ...childLaunch, configId: nativeChild.configId, permission: nativeChild.permission,
        ...(cli === "zcode" ? {
          profileRevision: childSelection!.revision,
          signal: executionOptions.signal,
          isCurrent: () => !isPreparationAborted() && isExecutionConfigCurrent() && getConversationTabById(tabId) === preparingTab
            && preparingTab?.cli === cli && (preparingTab.sessionId ?? null) === uiSessionId
            && deps.getWorkspaceKey?.() === preparingWorkspace && isExecutionConfigCurrent(),
          recheckGrant: nativeChild.recheckGrant,
        } : {}),
      } : undefined,
      explicitThinking: input.thinkingModeOverride != null,
      piSessionScope: cli === "pi" ? {
        profileId: activeConfigId,
        cwd: cwd ?? process.cwd(),
        workspace: piWorkspace,
        task: input.loopTaskId ? [input.loopTaskId, input.taskRole ?? "", input.loopSubtaskId ?? "", input.loopAttemptId ?? ""] : undefined,
        conversationId: piConversationId ?? uiSessionId ?? tabId,
        mappedSessionPath: piMappedSessionPath,
      } : undefined,
    });
    const launch = preparation instanceof Promise ? await preparation : preparation;
    await assertChildSelectionCurrent();
    const { command, commandForRunner, args } = launch;

    if (isPreparationAborted()) {
      return;
    }

    const piContinuationSessionPath = launch.cli === "pi" && input.vibeContinuation ? piMappedSessionPath : null;
    if (launch.cli === "pi" && input.vibeContinuation
      && (!piContinuationSessionPath || !launch.piSession?.sessionPath || launch.piSession.fork
        || relative(piContinuationSessionPath, launch.piSession.sessionPath) !== "")) {
      throw new Error("无法续接原 Pi 会话，委派回传已停止。");
    }

    const tabOwner = interactiveRunsByTabId.get(tabId);
    if (tabOwner && !tabOwner.stopped) {
      throw Object.assign(new Error("当前标签仍有任务运行，请先停止原任务再重试。"), { code: "SESSION_RUN_ACTIVE" });
    }
    input.onLoopPlusInteractiveStage?.("take-over-session");
    if (!recovery && !executionOptions.requireOriginalSession && deps.takeOverSessionForTab
      && !await deps.takeOverSessionForTab({ ...target, sessionId: uiSessionId }, isPreparationAborted)) {
      return;
    }
    if (isPreparationAborted()) {
      return;
    }
    input.onLoopPlusInteractiveStage?.("register-run");
    const assertSessionAvailable = (): void => {
      const sessionOwner = Array.from(interactiveRunsByTabId.values()).find((run) => !run.stopped
        && (run.tabId === tabId || (uiSessionId && run.cli === cli && run.sessionId === uiSessionId)));
      if (sessionOwner) {
        throw Object.assign(new Error(`会话仍在标签 ${sessionOwner.tabId} 中运行，请切换到该标签查看，或先停止原任务再重试。`), {
          code: "SESSION_RUN_ACTIVE",
        });
      }
    };
    assertSessionAvailable();
    // Stopping the previous owner flushes its last messages before this turn.
    if (uiSessionId) {
      messageTarget = loadSessionMessages(cli, uiSessionId);
    }
    const buildTurnPrompt = (text = modelPrompt) => buildThinkingPrompt(cli, thinkingMode, text, {
      includeSuffix: false,
      includeFinalAnswerInstruction, vibeChild: Boolean(nativeChild),
      includeHumanInteractionInstruction: humanInteractionEnabledForVibeRun,
    });
    let thinkingPrompt = buildTurnPrompt(modelPrompt);
    const readOriginalThread = () => uiSessionId
      ? resolveInteractiveMappedId(cli, uiSessionId) ?? (isLocalSessionId(uiSessionId) ? null : uiSessionId)
      : null;
    if (recovery && readOriginalThread() !== recovery.nativeSessionId) return;
    const originalThreadId = prepareOriginalSession ? readOriginalThread() : null;
    if (prepareOriginalSession && (cli !== "codex" || !originalThreadId)) {
      throw new Error("无法确认原 Codex 线程，任务未启动。");
    }

    logCliStartup({
      cli,
      cwd,
      command: commandForRunner,
      args,
      env: sanitizeEnv(process.env),
      mode: "interactive",
    });
    void logInfo("runPrompt-interactive-start", {
      cli,
      sessionId: uiSessionId,
      thinkingMode,
      interactiveMode,
      model: selectedModel,
      configId: activeConfigId,
      cwd,
      promptLength: prompt.length,
      modelPromptLength: modelPrompt.length,
      imagePaths: input.imagePaths ?? [],
      tabId,
    });

    let userMessageId = input.preloadedUserMessageId ?? createMessageId();
    let userCreatedAt = Date.now();
    input.loopPlusMainAdmission?.onRunOpened();
    const runId = createMessageId();
    const startedAt = Date.now();
    const processSessionId = uiSessionId ?? runId;

    let assistantMessageId: string | undefined;
    const assistantMessagesByItemId = new Map<string, string>();
    let activeThinkingMessageId: string | undefined;
    let activeThinkingItemId: string | undefined;
    let assistantMessageIndex: number | null = null;
    let completionSent = false;
    let nativeSubtaskDelivery = false;
    let interactiveInput = thinkingPrompt;
    let rawStdout = "";
    let rawStderr = "";
    let didLogInteractiveIo = false;
    let didLogInteractiveStart = false;
    let stopCurrentTurn: (() => void) | null = null;
    // A strategy can be prepared before the original-thread run is registered.
    // Keep its attempt token so late callbacks cannot enable a replacement.
    let promptAppenderState: {
      token: object;
      append: (prompt: string, imagePaths: string[], onAccepted: () => void, verifyBeforeSend?: () => void) => Promise<void>;
      entry?: InteractiveTabRun;
      peerReady?: boolean;
    } | undefined;
    const peerExecution = !input.vibeChild && !input.loopAsk && !input.loopPlusReviewBinding && input.taskRole === "subtask"
      && input.loopTaskId && input.loopSubtaskId && input.loopAttemptId;
    const setLoopPeerAppender = peerExecution && (cli === "codex" || cli === "pi") ? input.onLoopPeerAppender : undefined;
    let hiddenRetryCount = 0;
    let observedCodexFinalAnswer = false;
    let observedCodexPrimaryTurnCompleted = false;
    let observedClaudeFinalAnswer = false;
    let observedGrokFinalAnswer = false;
    let observedDshFinalAnswer = false;
    let observedKimiFinalAnswer = false;
    let observedZcodeFinalAnswer = false;
    let observedPiFinalAnswer = false;
    let observedFinalAssistantMessage: ChatMessage | null = null;
    let latestAssistantMessage: ChatMessage | null = null;
    let classicMainReplyId: string | undefined;
    let attemptStartedAt = startedAt;
    let naturalLanguageHumanInteractionCount = 0;
    let pendingHumanInteractionContinuationPrompt: string | null = null;
    let ruleSupplementSent = false;
    let vibeParentAttempt = 0;

    const syncInteractiveRunEntry = (stop?: () => void): void => {
      const entry = interactiveRunsByTabId.get(tabId);
      if (!entry || entry.runId !== runId) {
        return;
      }
      entry.sessionId = uiSessionId;
      entry.messageTarget = messageTarget;
      if (stop) {
        entry.stop = stop;
      }
    };

    const resolveAssistantMessageIndex = (): number | null => {
      if (assistantMessageIndex !== null && messageTarget[assistantMessageIndex]?.id === assistantMessageId) {
        return assistantMessageIndex;
      }
      const index = assistantMessageId ? messageTarget.findIndex((message) => message.id === assistantMessageId) : -1;
      assistantMessageIndex = index >= 0 ? index : null;
      return assistantMessageIndex;
    };

    const captureObservedFinalAssistantMessage = (observed: boolean): void => {
      if (!observed) {
        observedFinalAssistantMessage = null;
        return;
      }
      const index = resolveAssistantMessageIndex();
      const message = index === null ? null : messageTarget[index];
      observedFinalAssistantMessage = message?.role === "assistant" && message.kind !== "thinking"
        && !message.subagentId && message.taskRole === input.taskRole
        && message.loopTaskId === input.loopTaskId
        && message.loopRound === (input.loopTaskId ? input.loopRound ?? 1 : input.loopRound)
        && message.loopAttemptId === input.loopAttemptId
        && typeof message.createdAt === "number" && message.createdAt >= attemptStartedAt
        ? message : null;
    };

    const isCurrentRunActive = (): boolean => {
      const entry = interactiveRunsByTabId.get(tabId);
      return Boolean(entry && entry.runId === runId && !entry.stopped);
    };
    const isCurrentChild = () => !executionOptions.isAborted?.() && isCurrentRunActive() && isExecutionConfigCurrent()
      && getConversationTabById(tabId) === preparingTab && preparingTab?.cli === cli
      && (preparingTab.sessionId ?? null) === uiSessionId
      && (preparingTab.sessionIdByCli?.[cli] ?? uiSessionId) === uiSessionId
      && deps.getWorkspaceKey?.() === preparingWorkspace;

    const startInteractiveLog = (input: string): void => {
      if (!debugLogging || didLogInteractiveStart) {
        return;
      }
      didLogInteractiveStart = true;
      interactiveInput = input;
      rawStdout = "";
      rawStderr = "";
      void logCliInteractiveStart(cli, uiSessionId, {
        command: commandForRunner,
        args,
        cwd,
        stdin: input,
        ...launch.startupLog,
      });
    };

    const appendDebugStdout = (chunk: string): void => {
      if (!debugLogging) {
        return;
      }
      rawStdout = appendBoundedUtf8Text(rawStdout, chunk, AI_TASK_RAW_OUTPUT_MAX_BYTES).text;
      startInteractiveLog(interactiveInput);
      void logCliInteractiveOutput(cli, uiSessionId, "stdout", chunk);
    };

    const appendTraceLog = (content: string): void => {
      if (!debugLogging || !content.trim()) {
        return;
      }
      const normalized = content.endsWith("\n") ? content : content + "\n";
      rawStderr = appendBoundedUtf8Text(rawStderr, normalized, AI_TASK_RAW_OUTPUT_MAX_BYTES).text;
      startInteractiveLog(interactiveInput);
      void logCliInteractiveOutput(cli, uiSessionId, "trace", normalized);
    };

    const appendDebugEvent = (event: unknown): void => {
      if (!debugLogging) {
        return;
      }
      let text = "";
      if (typeof event === "string") {
        text = event;
      } else {
        try {
          text = JSON.stringify(event);
        } catch {
          text = String(event);
        }
      }
      if (!text.trim()) {
        return;
      }
      startInteractiveLog(interactiveInput);
      void logCliInteractiveOutput(cli, uiSessionId, "event", text);
    };

    const logInteractiveIo = (status: TaskRunStatus, userMessage?: string): void => {
      if (!debugLogging || didLogInteractiveIo) {
        return;
      }
      didLogInteractiveIo = true;
      void logCliRaw(cli, uiSessionId, {
        command,
        args,
        cwd,
        exitCode: status === "end" ? 0 : null,
        error: status === "error" ? userMessage : undefined,
        stdin: interactiveInput,
        stdout: rawStdout,
        raw: rawStdout,
        stderr: rawStderr,
      });
    };

    const beginInteractiveAttempt = (input: string): void => {
      attemptStartedAt = Date.now();
      observedFinalAssistantMessage = null;
      latestAssistantMessage = null;
      classicMainReplyId = undefined;
      didLogInteractiveStart = false;
      didLogInteractiveIo = false;
      interactiveInput = input;
      rawStdout = "";
      rawStderr = "";
      startInteractiveLog(input);
    };

    const appendMessageForTab = (message: ChatMessage): void => {
      appendMessageToStore(messageTarget, message);
      sendPanelMessage({ type: "appendMessage", message, tabId });
      syncInteractiveRunEntry();
      schedulePersistForInteractiveRun();
    };

    let persistTimer: NodeJS.Timeout | null = null;

    const persistMessagesForInteractiveRun = (): void => {
      persistMessagesForTab(cli, uiSessionId, tabId, messageTarget);
      const entry = interactiveRunsByTabId.get(tabId);
      if (!uiSessionId && entry?.runId === runId && entry.sessionId && isLocalSessionId(entry.sessionId)) {
        // Draft persistence can bind a local session while the native runner starts.
        // Keep the run on that session so promotion can't attach its draft twice.
        uiSessionId = entry.sessionId;
        refreshMessageTargetFromSession();
      } else {
        syncInteractiveRunEntry();
      }
    };

    const flushPersistForInteractiveRun = (): void => {
      if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      persistMessagesForInteractiveRun();
    };

    const schedulePersistForInteractiveRun = (): void => {
      // The draft already holds these messages. Binding a local session before
      // the runner reports its native ID would invalidate the child turn.
      if (nativeChild && uiSessionId === null) {
        return;
      }
      if (persistTimer) {
        return;
      }
      persistTimer = setTimeout(() => {
        persistTimer = null;
        persistMessagesForInteractiveRun();
      }, 200);
    };

    const subagentProgress = createSubagentProgressController({
      labels: buildSubagentProgressLabels(),
      createMessageId,
      messageMetadata: {
        taskRole: input.taskRole,
        loopTaskId: input.loopTaskId,
        loopRound: input.loopRound,
        loopSubtaskId: input.loopSubtaskId,
        loopAttemptId: input.loopAttemptId,
      },
      appendMessage: appendMessageForTab,
      replaceMessage: (message) => {
        const index = messageTarget.findIndex((item) => item.id === message.id);
        if (index < 0) {
          appendMessageForTab(message);
          return;
        }
        messageTarget[index] = message;
        sendPanelMessage({ type: "replaceMessage", message, tabId });
        syncInteractiveRunEntry();
        schedulePersistForInteractiveRun();
      },
      appendDelta: (messageId, content) => {
        sendPanelMessage({
          type: "assistantDelta",
          id: messageId,
          content,
          tabId,
        });
        syncInteractiveRunEntry();
        schedulePersistForInteractiveRun();
      },
    });

    const refreshMessageTargetFromSession = (): void => {
      if (!uiSessionId) {
        return;
      }
      messageTarget = loadSessionMessages(cli, uiSessionId);
      if (assistantMessageId) {
        const nextIndex = messageTarget.findIndex((message) => message.id === assistantMessageId);
        assistantMessageIndex = nextIndex >= 0 ? nextIndex : null;
      }
      syncInteractiveRunEntry();
    };

    const ensureAssistantMessage = (
      kind?: ChatMessage["kind"],
      options: InteractiveAssistantChunkOptions & { forceNew?: boolean } = {}
    ): void => {
      const assistantItemId = kind !== "thinking"
        ? String(options.assistantItemIdentity || options.assistantItemId || "").trim()
        : "";
      const existingMessageId = assistantItemId ? assistantMessagesByItemId.get(assistantItemId) : undefined;
      const existingIndex = existingMessageId
        ? messageTarget.findIndex((message) => message.id === existingMessageId && message.role === "assistant")
        : -1;
      if (existingIndex >= 0) {
        assistantMessageId = existingMessageId;
        assistantMessageIndex = existingIndex;
        return;
      }
      const continuation = resolveCodexAssistantMessageContinuation({
        messages: messageTarget,
        activeMessageId: assistantMessageId,
        activeThinkingMessageId,
        activeThinkingItemId,
        kind: kind === "thinking" ? "thinking" : "normal",
        reasoningItemId: options.reasoningItemId,
        forceNew: options.forceNew || Boolean(assistantItemId),
      });
      activeThinkingMessageId = continuation.thinkingMessageId;
      activeThinkingItemId = continuation.thinkingItemId;
      if (continuation.reuseMessageId) {
        assistantMessageId = continuation.reuseMessageId;
        const nextIndex = messageTarget.findIndex((message) => message.id === continuation.reuseMessageId);
        if (nextIndex >= 0) {
          assistantMessageIndex = nextIndex;
        }
        return;
      }
      assistantMessageId = createMessageId();
      const message: ChatMessage = {
        id: assistantMessageId,
        role: "assistant",
        content: "",
        createdAt: Date.now(),
        ...(kind === "thinking" ? { kind: "thinking" } : {}),
        ...(options.codexFinalAnswer === true ? { codexFinalAnswer: true } : {}),
        taskRole: input.taskRole,
        loopTaskId: input.loopTaskId,
        loopRound: input.loopRound,
        loopSubtaskId: input.loopSubtaskId,
        loopAttemptId: input.loopAttemptId,
      };
      appendMessageToStore(messageTarget, message);
      if (assistantItemId) {
        assistantMessagesByItemId.set(assistantItemId, assistantMessageId);
      }
      assistantMessageIndex = messageTarget.length - 1;
      if (kind === "thinking") {
        activeThinkingMessageId = assistantMessageId;
        activeThinkingItemId = continuation.thinkingItemId;
      }
      sendPanelMessage({ type: "appendMessage", message, tabId });
      syncInteractiveRunEntry();
    };

    const appendAssistantChunkForTab = (
      chunk: string,
      kind?: ChatMessage["kind"],
      options: InteractiveAssistantChunkOptions = {}
    ): void => {
      const marksCodexFinalAnswer = options.codexFinalAnswer === true;
      if (!chunk && !marksCodexFinalAnswer) {
        return;
      }
      const assistantItemKey = String(options.assistantItemIdentity || options.assistantItemId || "").trim();
      if (!chunk && assistantItemKey && !assistantMessagesByItemId.has(assistantItemKey)) {
        return;
      }
      let assistantChunk = chunk;
      if (cli === "grok" && kind === "thinking" && assistantChunk) {
        const continuation = prepareGrokThinkingContinuation(messageTarget);
        if (continuation) {
          assistantMessageId = continuation.thinkingMessageId;
          activeThinkingMessageId = continuation.thinkingMessageId;
          const anchorIndex = messageTarget.findIndex((message) => message.id === continuation.thinkingMessageId);
          if (anchorIndex >= 0) {
            assistantMessageIndex = anchorIndex;
          }
          if (continuation.appendedContent) {
            sendPanelMessage({
              type: "assistantDelta",
              id: continuation.thinkingMessageId,
              content: continuation.appendedContent,
              kind: "thinking",
              tabId,
            });
          }
          continuation.removedIds.forEach((id) => {
            sendPanelMessage({ type: "removeMessage", id, tabId });
          });
          const anchor = anchorIndex >= 0 ? messageTarget[anchorIndex] : undefined;
          if (
            continuation.separateNextChunk
            && anchor
            && String(anchor.content || "").trim()
            && !assistantChunk.startsWith("\n")
          ) {
            assistantChunk = `\n\n${assistantChunk}`;
          }
        }
      }
      const last = messageTarget[messageTarget.length - 1];
      const forceNewFinalAnswer = Boolean(
        marksCodexFinalAnswer
        && chunk
        && last
        && last.role === "assistant"
        && last.id === assistantMessageId
        && last.codexFinalAnswer !== true
        && !containsFinalAnswerTextMarker(last.content)
        && String(last.content || "").trim()
      );
      const previousThinkingMessageId = activeThinkingMessageId;
      const previousThinkingItemId = activeThinkingItemId;
      if (assistantChunk || options.assistantItemSnapshot === true || (marksCodexFinalAnswer && assistantItemKey
        && assistantMessagesByItemId.has(assistantItemKey))) {
        ensureAssistantMessage(kind, {
          forceNew: forceNewFinalAnswer,
          codexFinalAnswer: marksCodexFinalAnswer,
          assistantItemId: options.assistantItemId,
          assistantItemIdentity: options.assistantItemIdentity,
          reasoningItemId: options.reasoningItemId,
        });
      }
      const currentIndex = resolveAssistantMessageIndex();
      if (!assistantMessageId || currentIndex === null) {
        return;
      }
      const message = messageTarget[currentIndex];
      if (!message || message.role !== "assistant") {
        return;
      }
      if (message.kind !== "thinking" && !message.subagentId) latestAssistantMessage = message;
      if (input.onClassicLoopMainReply && kind !== "thinking" && message.kind !== "thinking") {
        classicMainReplyId = message.id;
      }
      if (kind === "thinking" && message.id === previousThinkingMessageId) {
        assistantChunk = separateCodexReasoningItemDelta({
          previousContent: message.content,
          previousReasoningItemId: previousThinkingItemId,
          nextReasoningItemId: options.reasoningItemId,
          delta: assistantChunk,
        });
      }
      if (marksCodexFinalAnswer) {
        message.codexFinalAnswer = true;
      }
      if (kind === "thinking") {
        message.kind = "thinking";
      }
      if (options.assistantItemSnapshot === true) {
        message.content = chunk;
      } else if (assistantChunk) {
        message.content += assistantChunk;
      }
      if (options.assistantItemSnapshot === true) {
        sendPanelMessage({ type: "replaceMessage", message, tabId });
      } else {
        sendPanelMessage({
          type: "assistantDelta",
          id: assistantMessageId,
          content: assistantChunk,
          kind,
          tabId,
          ...(marksCodexFinalAnswer ? { codexFinalAnswer: true } : {}),
        });
        input.onLoopPlusAssistantReply?.(assistantChunk);
      }
      syncInteractiveRunEntry();
      schedulePersistForInteractiveRun();
    };

    const removeAssistantPlaceholderForTab = (): boolean => {
      const currentIndex = resolveAssistantMessageIndex();
      if (currentIndex === null) {
        return false;
      }
      const message = messageTarget[currentIndex];
      if (!message || message.role !== "assistant") {
        return false;
      }
      if (message.content.trim()) {
        return false;
      }
      messageTarget.splice(currentIndex, 1);
      assistantMessageIndex = null;
      return true;
    };

    const removeCurrentAssistantMessageForTab = (): string => {
      const currentIndex = resolveAssistantMessageIndex();
      if (currentIndex === null) {
        return "";
      }
      const message = messageTarget[currentIndex];
      if (!message || message.role !== "assistant") {
        return "";
      }
      const removedId = message.id;
      const content = String(message.content ?? "");
      messageTarget.splice(currentIndex, 1);
      assistantMessageIndex = null;
      if (assistantMessageId === removedId) {
        assistantMessageId = undefined;
      }
      sendPanelMessage({ type: "removeMessage", id: removedId, tabId });
      syncInteractiveRunEntry();
      schedulePersistForInteractiveRun();
      return content;
    };

    const appendSystemMessageForTab = (content: string, vibeTaskCompleted = false): void => {
      if (!content.trim()) {
        return;
      }
      appendMessageForTab({
        id: createMessageId(),
        role: "system",
        content,
        createdAt: Date.now(),
        ...(vibeTaskCompleted ? { vibeTaskCompleted: true as const } : {}),
      });
    };

    const appendTraceMessageForTab = (
      content: string,
      kind?: TraceMessageKind,
      options: TraceMessageOptions = {}
    ): void => {
      const projection = projectTraceMessage(content, cli, { kind, merge: options.merge });
      if (!projection.content.trim()) {
        return;
      }
      if (projection.kind === "thinking" && options.forceTraceBubble !== true) {
        appendAssistantChunkForTab(`${projection.content}\n`, "thinking");
        return;
      }
      const existing = options.id ? messageTarget.find((message) => message.id === options.id && message.role === "trace") : undefined;
      const message: ChatMessage = {
        id: options.id ?? createMessageId(),
        role: "trace",
        createdAt: existing?.createdAt ?? Date.now(),
        ...(typeof existing?.sequence === "number" ? { sequence: existing.sequence } : {}),
        ...projection,
      };
      if (options.persist !== false) {
        if (existing) {
          Object.assign(existing, message);
        } else {
          appendMessageToStore(messageTarget, message);
        }
        schedulePersistForInteractiveRun();
      }
      sendPanelMessage({
        type: "traceSegment",
        id: message.id,
        createdAt: message.createdAt,
        sequence: message.sequence,
        ...projection,
        tabId,
        ...(Array.isArray(options.taskListItems) ? { taskListItems: options.taskListItems } : {}),
      });
      syncInteractiveRunEntry();
    };

    const appendCompletionMessageForTab = (
      status: TaskRunStatus,
      failure?: string,
      holdVibeTurn = false,
      structuredFailure?: LoopSubtaskFailure,
    ): TaskRunRecord | null => {
      if (completionSent) {
        return null;
      }
      completionSent = true;
      if (input.onClassicLoopMainReply) {
        const finalId = status === "end" ? observedFinalAssistantMessage?.id ?? classicMainReplyId : classicMainReplyId;
        const reply = messageTarget.find(message => message.id === finalId);
        input.onClassicLoopMainReply(reply?.content.trim()
          ? { messageId: reply.id, sessionId: uiSessionId, content: reply.content } : null);
      }
      const endedAt = Date.now();
      const taskRecord: TaskRunRecord = {
        id: runId,
        cli,
        sessionId: uiSessionId,
        prompt,
        startedAt,
        endedAt,
        ...(status === "end" && nativeSubtaskDelivery ? { loopPlusNativeFinal: true as const } : {}),
        durationMs: Math.max(0, endedAt - startedAt),
        status,
        ...(status === "error" && input.taskRole === "subtask" && failure ? { failureDetail: normalizeLoopSubtaskFailure(failure) } : {}),
        ...(status === "error" && input.taskRole === "subtask" && structuredFailure ? { failure: structuredFailure } : {}),
        taskRole: input.taskRole,
        loopTaskId: input.loopTaskId,
        loopRound: input.loopRound,
        loopSubtaskId: input.loopSubtaskId,
        loopAttemptId: input.loopAttemptId,
      };
      appendTaskRun(taskRecord, { notifyCompletion: !holdVibeTurn && !input.vibeChild });
      if (!holdVibeTurn) appendSystemMessageForTab(
        buildTaskRunCompletionText(status, taskRecord.durationMs, taskRecord, messageTarget),
        status === "end" && isVibeTaskRunRecord(taskRecord),
      );
      return taskRecord;
    };

    const canHandleStructuredHumanInteractionRequest = (): boolean => {
      return (cli === "codex" || cli === "grok") && humanInteractionEnabledForVibeRun;
    };

    const canHandleNaturalLanguageHumanInteraction = (): boolean => {
      return humanInteractionEnabledForVibeRun;
    };

    const appendHumanInteractionSubmissionForTab = (
      submission: HumanInteractionSubmission,
      request: HumanInteractionRequest,
    ): void => {
      appendMessageForTab(buildPromptHumanInteractionSubmissionMessage(
        createMessageId(), executionModel, submission, request,
      ));
    };

    const handleStructuredHumanInteractionRequest = async (request: {
      method: string;
      params?: unknown;
    }) => {
      if (
        !canHandleStructuredHumanInteractionRequest()
        || (
          cli === "grok" ? !isGrokUserQuestionMethod(request.method)
            : request.method !== "item/tool/requestUserInput"
              && request.method !== "mcpServer/elicitation/request"
        )
      ) {
        return null;
      }
      const input = {
        method: request.method,
        params: request.params,
        fallbackInteractionId: createMessageId(),
        tabId,
      };
      const humanRequest = cli === "grok"
        ? normalizeHumanInteractionRequestFromGrok(input)
        : normalizeHumanInteractionRequestFromCodex(input);
      const submission = await requestPromptHumanInteraction(humanRequest, {
        showWaiting: () => appendSystemMessageForTab(t("run.humanInteractionWaiting")),
        requestHumanInteraction,
        appendSubmission: appendHumanInteractionSubmissionForTab,
      });
      if (submission.status === "aborted") {
        throw createHumanInteractionRejectedError();
      }
      return cli === "grok"
        ? buildGrokHumanInteractionResolution(request.params, submission)
        : buildCodexHumanInteractionResolution(request.method, submission);
    };

    const buildHumanInteractionContinuationPrompt = (
      submission: HumanInteractionSubmission,
      request: HumanInteractionRequest,
    ): string => buildPromptHumanInteractionContinuation(submission, request, {
      cli,
      thinkingMode,
      includeFinalAnswerInstruction,
      includeHumanInteractionInstruction: canHandleNaturalLanguageHumanInteraction(),
      buildThinkingPrompt,
    });

    const maybeHandleNaturalLanguageHumanInteraction = async (): Promise<boolean> => {
      if (!canHandleNaturalLanguageHumanInteraction() || naturalLanguageHumanInteractionCount > 0) {
        return false;
      }
      const currentIndex = resolveAssistantMessageIndex();
      if (currentIndex === null) {
        return false;
      }
      const message = messageTarget[currentIndex];
      if (!message || message.role !== "assistant" || message.kind === "thinking") {
        return false;
      }
      const humanRequest = buildNaturalLanguageHumanInteractionRequest({
        tabId,
        fallbackInteractionId: createMessageId(),
        userPrompt: prompt,
        assistantText: String(message.content ?? ""),
      });
      if (!humanRequest) {
        return false;
      }
      naturalLanguageHumanInteractionCount += 1;
      removeCurrentAssistantMessageForTab();
      const submission = await requestPromptHumanInteraction(humanRequest, {
        showWaiting: () => appendSystemMessageForTab(t("run.humanInteractionWaiting")),
        requestHumanInteraction,
        appendSubmission: appendHumanInteractionSubmissionForTab,
      });
      if (submission.status === "aborted") {
        throw createHumanInteractionRejectedError();
      }
      pendingHumanInteractionContinuationPrompt = buildHumanInteractionContinuationPrompt(submission, humanRequest);
      void logInfo("runPrompt-interactive-natural-human-interaction", {
        cli,
        tabId,
        runId,
        sessionId: uiSessionId,
        interactionId: humanRequest.interactionId,
        fields: humanRequest.formFields.length,
      });
      return true;
    };

    let completedPiRunner: ReturnType<InteractiveRunnerManager["getPiRunner"]> = null;
    const capturePiCompactionRun = (): NonNullable<LoopMainAutoCompactRequest["piRun"]> => {
      const sessionId = uiSessionId;
      const revision = deps.getTabRunRevision?.(tabId);
      const runner = completedPiRunner;
      const mapped = sessionId ? resolveInteractiveMappedId("pi", sessionId) : null;
      return {
        cwd: cwd ?? process.cwd(),
        isCurrent: () => {
          const tab = getConversationTabById(tabId);
          return Boolean(sessionId && mapped && revision && runner?.status.kind === "ready"
            && tab === preparingTab && tab?.cli === "pi" && tab.sessionId === sessionId
            && deps.getWorkspaceKey?.() === preparingWorkspace && isExecutionConfigCurrent()
            && deps.getTabRunRevision?.(tabId) === revision && !interactiveRunsByTabId.has(tabId)
            && interactiveRunnerManager.hasPiRunner(sessionId, runner)
            && resolveInteractiveMappedId("pi", sessionId) === mapped);
        },
      };
    };

    const cleanupAfterRun = async (
      status: TaskRunStatus, userMessage?: string, failureDetail = userMessage, failure?: LoopSubtaskFailure,
    ): Promise<void> => {
      if (!isCurrentRunActive()) {
        return;
      }
      const entry = interactiveRunsByTabId.get(tabId);
      if (entry?.runId === runId) {
        entry.terminal = true;
        entry.appendPromptReady = false;
        entry.appendPrompt = undefined;
        setLoopPeerAppender?.();
      }
      subagentProgress.finishRunning(status === "end" ? "completed" : "failed");
      void logInfo("runPrompt-interactive-end", {
        cli,
        sessionId: uiSessionId,
        runId,
        tabId,
        status,
        message: userMessage ?? null,
      });
      logInteractiveIo(status, userMessage);
      if (status === "error" && userMessage) {
        appendSystemMessageForTab(userMessage);
      }
      const latestText = latestAssistantMessage?.content;
      const isCurrentFrame = latestText?.trimStart().startsWith("[final_answer]") && input.isVibeFinalFrame?.(latestText);
      const holdVibeTurn = input.onVibeFinal?.({
        status, sessionId: uiSessionId,
        content: status === "end" && (observedFinalAssistantMessage === latestAssistantMessage || isCurrentFrame) ? latestText : undefined,
      }) === true && status === "end";
      const deferEndStatus = status === "end" && shouldAutoCompactAfterRun && !input.loopTaskId;
      if (!deferEndStatus && !holdVibeTurn) {
        sendRunStatusForTab(tabId, status);
      }
      const taskRecord = appendCompletionMessageForTab(status, failureDetail, holdVibeTurn, failure);
      flushPersistForInteractiveRun();
      maybePersistLongTermMemoryFromRun({
        status,
        cli,
        prompt,
        messages: messageTarget,
        taskRole: input.taskRole,
        loopTaskId: input.loopTaskId,
        loopRound: input.loopRound,
        loopSubtaskId: input.loopSubtaskId,
        skip: input.skipLongTermMemoryPersist,
      });
      interactiveRunsByTabId.delete(tabId);
      let compactionStarted = false;
      if (status === "end" && shouldAutoCompactAfterRun && !holdVibeTurn) {
        const compactTarget = { ...target, sessionId: uiSessionId };
        const piRun = cli === "pi" ? capturePiCompactionRun() : undefined;
        compactionStarted = await scheduleAutoCompactAfterPrompt({ ...input, model: selectedModel ?? undefined, thinkingModeOverride: thinkingMode }, compactTarget, (options) =>
          maybeAutoCompactContextAfterPromptSuccess(compactTarget, compactTarget.sessionId, taskRecord?.durationMs ?? null, { ...options, ...(piRun ? { piRun } : {}) }));
      }
      if (deferEndStatus && !compactionStarted && !holdVibeTurn) {
        sendRunStatusForTab(tabId, "end");
      }
    };

    const updateSessionForNewRun = (
      newId: string,
      options: { freezePrevious?: string | null; codexSelection?: CodexRunSelection | null } = {}
    ): void => {
      if (nativeChild && !isCurrentChild()) {
        throw Object.assign(new Error("委派子会话已变化，未更新目标会话。"), { code: "STALE_OPTIONS" });
      }
      const localSessionIdToPromote = !uiSessionId
        ? (getConversationTabById(tabId)?.sessionId ?? null)
        : (isLocalSessionId(uiSessionId) ? uiSessionId : null);

      if (!uiSessionId || localSessionIdToPromote) {
        if (localSessionIdToPromote && localSessionIdToPromote !== newId
          && !migrateLocalSessionToTargetSession(cli, localSessionIdToPromote, newId, {
            sourceMessages: uiSessionId === localSessionIdToPromote ? messageTarget : undefined,
          })) return;

        const originalDraft = !uiSessionId ? executionOptions.loopMainDraftSessionId : undefined;
        const loopMainTaskId = input.taskRole === "main" && !isLocalSessionId(newId)
          && deps.getWorkspaceKey?.() === preparingWorkspace && getConversationTabById(tabId) === preparingTab
          ? input.loopTaskId : undefined;
        if (loopMainTaskId && originalDraft && originalDraft !== localSessionIdToPromote
          && !migrateLocalSessionToTargetSession(cli, originalDraft, newId)) return;

        adoptSessionId(cli, newId, tabId);
        if (cli !== "pi") {
          upsertInteractiveMapping(cli, newId, newId, {
            freezePrevious: options.freezePrevious ?? undefined,
            codexSelection: options.codexSelection,
          });
        }
        if (loopMainTaskId) {
          deps.bindOrdinaryLoopMainSession?.(loopMainTaskId, cli, originalDraft ?? localSessionIdToPromote ?? null, newId);
        }
        uiSessionId = newId;
        refreshMessageTargetFromSession();
        return;
      }
      if (cli !== "pi") {
        upsertInteractiveMapping(cli, uiSessionId, newId, {
          freezePrevious: options.freezePrevious ?? undefined,
          codexSelection: options.codexSelection,
        });
      }
    };

    const stopFn = (reason?: string): void => {
      const entry = interactiveRunsByTabId.get(tabId);
      if (!entry || entry.runId !== runId || entry.stopped) {
        return;
      }
      entry.stopped = true;
      entry.appendPromptReady = false;
      entry.appendPrompt = undefined;
      setLoopPeerAppender?.();
      subagentProgress.finishRunning("interrupted");
      void logInfo("runPrompt-interactive-stop-requested", { cli, sessionId: uiSessionId, runId, tabId });
      const removedPlaceholder = removeAssistantPlaceholderForTab();
      const stopMessage = reason || t("run.stoppedByUser");
      appendSystemMessageForTab(stopMessage);
      cancelHumanInteractionForTab(tabId, stopMessage);
      try {
        stopCurrentTurn?.();
      } catch {
        // ignore
      }
      logInteractiveIo("stopped", stopMessage);
      input.onVibeFinal?.({ status: "stopped", sessionId: uiSessionId });
      sendRunStatusForTab(tabId, "stopped", { message: stopMessage });
      appendCompletionMessageForTab("stopped", stopMessage);
      if (removedPlaceholder && assistantMessageId) {
        sendPanelMessage({ type: "removeMessage", id: assistantMessageId, tabId });
      }
      flushPersistForInteractiveRun();
      interactiveRunsByTabId.delete(tabId);
    };

    const handleMissingFinalConclusionForTab = (
      source: string
    ): { action: "ok" | "retry" | "error" | "stopped"; message?: string } => {
      if (!isCurrentRunActive()) {
        void logInfo("runPrompt-interactive-missing-final-conclusion-skip-inactive", {
          cli,
          tabId,
          runId,
          sessionId: uiSessionId,
          source,
        });
        return { action: "stopped" };
      }
      if (hasAssistantFinalConclusionAfterMessage(messageTarget, userMessageId, {
        observedFinalAnswer: (source === "codex" && observedCodexFinalAnswer)
          || (source === "claude" && observedClaudeFinalAnswer)
          || (source === "grok" && observedGrokFinalAnswer)
          || (source === "dsh" && observedDshFinalAnswer)
          || (source === "kimi-code" && observedKimiFinalAnswer)
          || (source === "zcode" && observedZcodeFinalAnswer)
          || (source === "pi" && observedPiFinalAnswer),
        observedCompletedTurn: source === "codex" && observedCodexPrimaryTurnCompleted,
        fallbackCreatedAt: userCreatedAt,
        requireExplicitFinalAnswer: shouldRequireExplicitFinalAnswerForRun(input),
      })) {
        return { action: "ok" };
      }
      if (recovery) {
        return { action: "error", message: t("run.missingFinalConclusion") };
      }
      const missingConclusionMessage = t("run.missingFinalConclusionRetryReason");
      if (!input.cliCommandRepairAttempted && hiddenRetryCount < HIDDEN_RETRY_MAX_RETRIES) {
        appendMessageForTab(createHiddenRetryErrorTraceMessage(missingConclusionMessage, {
          taskRole: input.taskRole,
          loopTaskId: input.loopTaskId,
          loopRound: input.loopRound,
          loopSubtaskId: input.loopSubtaskId,
        }, { createMessageId }));
        appendSystemMessageForTab(buildHiddenRetryQueuedMessage(hiddenRetryCount));
        hiddenRetryCount += 1;
        void logInfo("runPrompt-interactive-missing-final-conclusion-retry", {
          cli,
          tabId,
          runId,
          sessionId: uiSessionId,
          source,
          retryCount: hiddenRetryCount,
          maxRetries: HIDDEN_RETRY_MAX_RETRIES,
        });
        return { action: "retry" };
      }
      return {
        action: "error",
        message: buildHiddenRetryFailureMessage({
          hiddenRetryCount,
          maxRetries: HIDDEN_RETRY_MAX_RETRIES,
          retryLimitMessage: buildHiddenRetryLimitMessage(),
          fallbackMessage: missingConclusionMessage,
          lastFailureMessage: missingConclusionMessage,
          lastFailurePrefix: t("run.hiddenRetryLastErrorPrefix"),
        }),
      };
    };

    let runRegistered = false;
    const publishRunStart = (): void => {
      applyProcessTitle(runId, cli, processSessionId);
      if (!input.preloadedUserMessageId) {
        appendMessageForTab(buildUserChatMessage({ ...input, displayPrompt: prompt, executionModel, executionProfile }, userCreatedAt, userMessageId));
      } else {
        const userMessage = messageTarget.find((message) => message.id === userMessageId);
        if (userMessage) {
          userMessage.executionModel = executionModel;
          userMessage.executionProfile = executionProfile;
          sendPanelMessage({ type: "replaceMessage", message: userMessage, tabId });
          schedulePersistForInteractiveRun();
        }
      }
      sendRunStatusForTab(tabId, "start", {
        prompt,
        startedAt,
      });
    };
    const isPromptAppenderIdentityCurrent = (
      state: NonNullable<typeof promptAppenderState>, entry: InteractiveTabRun, sessionId: string | null,
    ): boolean => {
      const tab = getConversationTabById(tabId);
      return deps.getWorkspaceKey?.() === preparingWorkspace && tab === preparingTab
        && tab?.cli === cli && tab.sessionId === sessionId && uiSessionId === sessionId
        && getActiveConfigIdForCli(cli) === activeConfigId && entry.configId === activeConfigId
        && interactiveRunsByTabId.get(tabId) === entry && entry.sessionId === sessionId
        && entry.taskRole === input.taskRole && entry.loopTaskId === input.loopTaskId
        && entry.loopSubtaskId === input.loopSubtaskId && entry.loopAttemptId === input.loopAttemptId
        && promptAppenderState === state;
    };
    const installPromptAppender = (): void => {
      const state = promptAppenderState;
      const entry = interactiveRunsByTabId.get(tabId);
      if (!state || !entry || entry.runId !== runId || state.entry === entry) return;
      state.entry = entry;
      entry.appendPromptReady = false;
      const loopMain = input.taskRole === "main" && Boolean(input.loopTaskId?.trim());
      const ordinaryVibe = !input.taskRole && !input.loopTaskId && !loopPlusMainRuntime;
      // Workspace mode is a selection for the next request, not its ownership.
      const eligible = !input.vibeChild && (cli === "codex" || cli === "pi") && (loopMain || ordinaryVibe) && !input.loopAsk
        && !input.loopSubtaskId && !input.loopAttemptId && interactiveMode !== "department"
        && !executionOptions.registerQuestionRun;
      entry.appendPrompt = eligible ? async (addition, messageId) => {
        const sessionId = uiSessionId;
        if (!sessionId || !isPromptAppenderIdentityCurrent(state, entry, sessionId)
          || !isCurrentRunActive() || entry.terminal || !entry.appendPromptReady) {
          throw new Error("当前回合尚未就绪、已结束或归属已变化，补充指令未发送。");
        }
        await state.append(addition.modelPrompt || addition.displayPrompt, addition.imagePaths ?? [], () => {
          if (!isPromptAppenderIdentityCurrent(state, entry, sessionId) || (loopMain && (entry.stopped || entry.terminal))) {
            throw new Error("Codex 已接收追加，但运行、工作区或会话已变化；请核对原会话，勿重复追加。");
          }
          // The Loop owner records requirements/history and preserves the original
          // decision anchor. Only Vibe creates a user bubble and resets its anchor.
          if (loopMain) return;
          userMessageId = messageId;
          userCreatedAt = Date.now();
          observedCodexFinalAnswer = false;
          observedFinalAssistantMessage = null;
          appendMessageForTab(buildUserChatMessage({ ...addition, executionModel, executionProfile }, userCreatedAt, messageId));
          flushPersistForInteractiveRun();
          void logPromptAppendDiagnostic("saved", { requestId: messageId, tabId, sessionId, runId }).catch(() => undefined);
        });
      } : undefined;
      sendPanelMessage({ type: "promptAppendAvailability", tabId, startedAt, available: false });
    };
    const publishLoopPeerAppender = (
      state: NonNullable<typeof promptAppenderState>, entry: InteractiveTabRun, ready: boolean,
    ): void => {
      if (!setLoopPeerAppender || state.peerReady === ready) return;
      state.peerReady = ready;
      setLoopPeerAppender(ready ? async (prompt, canSend) => {
        const sessionId = uiSessionId;
        const verify = () => {
          if (!sessionId || !state.peerReady || entry.stopped || entry.terminal || executionOptions.isAborted?.()
            || !isPromptAppenderIdentityCurrent(state, entry, sessionId) || !canSend()) {
            throw new Error("子任务执行已变化，未追加成员消息。");
          }
        };
        verify();
        await state.append(prompt, [], verify, verify);
      } : undefined);
    };
    const registerRun = (): void => {
      interactiveRunsByTabId.set(tabId, {
        runId,
        tabId,
        cli,
        sessionId: uiSessionId,
        configId: activeConfigId,
        prompt,
        startedAt,
        stop: stopFn,
        messageTarget,
        stopped: false,
        interactiveMode,
        appendPromptReady: false,
        taskRole: input.taskRole,
        loopTaskId: input.loopTaskId,
        loopRound: input.loopRound,
        loopSubtaskId: input.loopSubtaskId,
        loopAttemptId: input.loopAttemptId,
      });
      runRegistered = true;
      installPromptAppender();
      executionOptions.onRunRegistered?.();
      input.onLoopPlusInteractiveStage?.("run-registered");
      if (input.taskRole === "subtask" && input.loopTaskId) deps.onSubtaskRunStarted?.(input.loopTaskId);
      executionOptions.registerQuestionRun?.(runId);
    };
    if (!prepareOriginalSession) {
      if (!recovery) publishRunStart();
      registerRun();
    }
    const notifyCommittedRun = (notify: () => void): void => {
      try { notify(); } catch (error) {
        try { void logError("loop-plus-resume-notification-failed", { tabId, error: getErrorInfo(error).message }).catch(() => undefined); } catch {}
      }
    };
    let originalTurnStartRejected = false;
    const prepareOriginalTurn = prepareOriginalSession && originalThreadId ? {
      threadId: originalThreadId,
      codexConfigEvidence: prepareOriginalSession.codexConfigEvidence,
      signal: executionOptions.originalSessionPreparationSignal,
      onStartRejected: () => {
        originalTurnStartRejected = true;
        executionOptions.onOriginalTurnStartRejected?.();
      },
      preparePrompt: async () => {
        const verifySession = () => {
          if (isPreparationAborted() || readOriginalThread() !== originalThreadId || !isExecutionConfigCurrent()) {
            throw new Error("原会话、标签或配置已变化，任务未启动。");
          }
          assertSessionAvailable();
        };
        verifySession();
        const prepared = await prepareOriginalSession.prepare();
        const preparedModelPrompt = prepared.modelPrompt || prepared.displayPrompt;
        const preparedThinkingPrompt = buildTurnPrompt(preparedModelPrompt);
        return {
          prompt: preparedThinkingPrompt,
          commit: () => { verifySession(); prepared.commit(); },
          afterSend: () => {
            prompt = prepared.displayPrompt;
            modelPrompt = preparedModelPrompt;
            thinkingPrompt = preparedThinkingPrompt;
            registerRun();
            notifyCommittedRun(prepared.afterSend);
            notifyCommittedRun(() => preparePendingLabel(cli, tabId, prompt));
            notifyCommittedRun(publishRunStart);
            syncInteractiveRunEntry(stopFn);
            notifyCommittedRun(() => beginInteractiveAttempt(thinkingPrompt));
          },
        };
      },
    } : undefined;
    let recoverySent = false;
    const recoveryTurn = recovery ? {
      threadId: recovery.nativeSessionId,
      canSend: () => !isPreparationAborted() && isCurrentRunActive() && isExecutionConfigCurrent()
        && readOriginalThread() === recovery.nativeSessionId
        && !Array.from(interactiveRunsByTabId.values()).some((run) => !run.stopped && run.runId !== runId
          && run.cli === cli && run.sessionId === uiSessionId)
        && recovery.canSend(),
      afterSend: () => {
        recoverySent = true;
        notifyCommittedRun(() => preparePendingLabel(cli, tabId, prompt));
        notifyCommittedRun(publishRunStart);
        notifyCommittedRun(() => beginInteractiveAttempt(thinkingPrompt));
      },
    } : undefined;

    const settleInteractiveAttempt = async (cli: "codex" | "claude" | "grok" | "dsh" | "kimi-code" | "zcode" | "pi"): Promise<"continue" | "return"> => {
      const supplement = !input.vibeChild && !ruleSupplementSent && !recovery && !prepareOriginalSession && isCurrentRunActive()
        && promptRuleSupplement(interactiveInput, latestAssistantMessage?.content ?? "");
      if (supplement) {
        ruleSupplementSent = true;
        pendingHumanInteractionContinuationPrompt = supplement;
        removeCurrentAssistantMessageForTab();
        return "continue";
      }
      if (await maybeHandleNaturalLanguageHumanInteraction()) {
        return "continue";
      }
      const finalConclusionState = handleMissingFinalConclusionForTab(cli);
      if (finalConclusionState.action === "stopped") {
        return "return";
      }
      if (finalConclusionState.action === "retry") {
        return "continue";
      }
      if (finalConclusionState.action === "error") {
        await cleanupAfterRun("error", finalConclusionState.message);
        return "return";
      }
      const observedNativeFinal = observedCodexFinalAnswer || observedClaudeFinalAnswer || observedGrokFinalAnswer
        || observedDshFinalAnswer || observedKimiFinalAnswer || observedZcodeFinalAnswer || observedPiFinalAnswer;
      if (input.taskRole === "subtask" && input.loopTaskId && input.loopSubtaskId && input.loopAttemptId
        && observedNativeFinal && isCurrentRunActive() && observedFinalAssistantMessage?.content.trim() && observedFinalAssistantMessage === latestAssistantMessage) {
        nativeSubtaskDelivery = true;
        input.loopPlusNativeSubtaskFinalObserved?.();
      }
      if (input.taskRole === "main" && input.loopTaskId && !input.loopAsk && observedNativeFinal
        && isCurrentRunActive()) {
        input.loopPlusNativeFinalObserved?.();
      }
      if (input.taskRole === "main" && input.loopTaskId && !input.loopAsk
        && input.loopPlusFinalAssistantHandoff && observedNativeFinal && isCurrentRunActive()) {
        const finalAssistant = observedFinalAssistantMessage;
        if (finalAssistant && finalAssistant === latestAssistantMessage && finalAssistant.content.trim()) {
          input.loopPlusFinalAssistantHandoff({
            runId,
            sessionId: uiSessionId,
            taskId: input.loopTaskId,
            round: input.loopRound ?? 1,
            role: "main",
            attemptId: input.loopAttemptId,
            content: finalAssistant.content,
          });
        }
      }
      await cleanupAfterRun("end");
      return "return";
    };

    while (true) {
      const appenderAttempt = {};
      const attemptNumber = hiddenRetryCount + 1;
      const attemptPrompt = pendingHumanInteractionContinuationPrompt
        ?? (hiddenRetryCount === 0 ? thinkingPrompt : hiddenRetryPrompt);
      pendingHumanInteractionContinuationPrompt = null;
      let attemptHadNormalReply = false;
      let claudeSawAssistantText = false;
      let claudeToolAfterAssistantText = false;
      let claudeResultFailed = false;
      let claudeSawSuccessfulResult = false;
      let claudeSawEndTurn = false;
      if (cli === "codex") {
        observedCodexPrimaryTurnCompleted = false;
      }
      observedClaudeFinalAnswer = false;
      observedPiFinalAnswer = false;
      observedFinalAssistantMessage = null;

      if (hiddenRetryCount > 0) {
        const retryNumber = hiddenRetryCount;
        const retryDelayMs = getHiddenRetryDelayMs(retryNumber);
        const shouldContinue = await waitForHiddenRetryDelay(retryNumber, isCurrentRunActive);
        if (!shouldContinue) {
          return;
        }
        appendSystemMessageForTab(buildHiddenRetryStartedMessage(retryNumber));
        void logInfo("runPrompt-interactive-hidden-retry", {
          cli,
          tabId,
          runId,
          sessionId: uiSessionId,
          attempt: attemptNumber,
          retryCount: hiddenRetryCount,
          maxRetries: HIDDEN_RETRY_MAX_RETRIES,
          retryDelayMs,
        });
      }

      if (runRegistered && !recovery) beginInteractiveAttempt(attemptPrompt);

      try {
        if (!isExecutionConfigCurrent() || (input.vibeParentConfig && !await input.vibeParentConfig.verifyConfig())) {
          throw new Error("配置选择已变化，任务未启动，请重试。");
        }
        if (vibeNativeTurn) nativeRunRevision = deps.getTabRunRevision?.(tabId);
        input.vibeParentTrace?.("interactive-attempt", {
          runId, attempt: ++vibeParentAttempt, retryCount: hiddenRetryCount,
        });
        const disposition = await runInteractiveTurn(interactiveTurnStrategies, {
          ...launch,
          grokAgentArgs: launch.cli === "grok" ? launch.grokAgentArgs : [],
          grokSandboxProfile: launch.cli === "grok" ? launch.sandboxProfile : undefined,
          dshModelWire: launch.cli === "dsh" ? launch.dshModelWire : null,
          dshLaunch: launch.cli === "dsh" ? launch.dshLaunch : null,
          kimiModelWire: launch.cli === "kimi-code" ? launch.kimiModelWire : null,
          kimiLaunch: launch.cli === "kimi-code" ? launch.kimiLaunch : null,
          zcodeModelWire: launch.cli === "zcode" ? launch.zcodeModelWire : null,
          zcodeLaunch: launch.cli === "zcode" ? launch.zcodeLaunch : null,
          piProfile: launch.cli === "pi" ? launch.piProfile : null,
          piEnvOverrides: launch.cli === "pi" ? launch.piEnvOverrides : null,
          capturePiCompactionRunner: (runner) => { completedPiRunner = runner; },
          piSession: launch.cli === "pi" ? launch.piSession : null,
          piContinuationSessionPath,
          piSelection: piSelection && { ...piSelection, applied: () => {
            piSelection?.applied();
            piSelection = undefined;
          } },
          claudeEntrypoint: launch.cli === "claude" ? launch.claudeEntrypoint : undefined,
          tabId,
          runId,
          attemptPrompt,
          cwd,
          workspaceCwd: executionOptions.isolateProjectInstructions ? resolveWorkspaceCwd() : undefined,
          grokLoopResumeSessionId: input.grokLoopResumeSessionId,
          autoCompactionEnabled: cli === "pi" ? getPiAutoCompactionEnabled?.() === true : shouldAutoCompactAfterRun,
          thinkingMode,
          interactiveMode,
          selectedModel,
          activeConfigId,
          configFingerprint,
          vibeCodexChild: cli === "codex" && input.vibeChild && activeConfigId && preparingWorkspace ? {
            beforeSend: async (effective) => {
              if (!isCurrentChild()) {
                throw Object.assign(new Error("委派已停止或目标配置已变化。"), { code: "STALE_OPTIONS" });
              }
              await input.vibeChild!.verifyBeforeSend({ cli, configId: activeConfigId, workspaceKey: preparingWorkspace,
                freshSession: true, sessionVerified: true, boundary: { kind: "read-only" }, ...effective });
            },
            onSent: () => input.vibeChild!.onStarted(),
          } : undefined,
          vibeDshChild: cli === "dsh" && nativeChild ? {
            binding: nativeChild, workspaceKey: preparingWorkspace, workspaceCwd,
            profileRevision: childSelection!.revision,
            readSelection: () => readSelection(cli),
            isCurrent: isCurrentChild, signal: executionOptions.signal,
          } : undefined,
          vibeClaudeTurn: cli === "claude" && nativeChild && childSelection ? {
            profile: { cli, workspaceKey: nativeChild.workspaceKey, configId: nativeChild.configId, profileRevision: childSelection.revision },
            isCurrent: isCurrentChild,
            readSelection: () => readSelection(cli),
            getBoundary: () => isCurrentChild() ? nativeChild.boundary : undefined,
            child: {
              model: nativeChild.model ?? input.executionProfile?.model ?? null,
              thinkingMode: nativeChild.thinkingMode ?? input.thinkingModeOverride ?? null,
              verifyBeforeSend: nativeChild.verifyBeforeSend,
              onStarted: nativeChild.onStarted,
            },
          } : undefined,
          vibeGrokChild: cli === "grok" && nativeChild && childSelection && workspaceCwd ? {
            isolatedCommand: launch.cli === "grok" ? launch.isolatedCommand : undefined,
            binding: nativeChild, workspaceKey: nativeChild.workspaceKey, workspaceCwd, boundary: nativeChild.boundary,
            model: nativeChild.model ?? input.executionProfile?.model ?? null,
            thinkingMode: nativeChild.thinkingMode ?? input.thinkingModeOverride ?? null,
            profileRevision: childSelection.revision, readSelection: () => readSelection(cli),
            isCurrent: isCurrentChild, signal: executionOptions.signal,
          } : undefined,
          vibeNativeTurn,
          isolateProjectInstructions: executionOptions.isolateProjectInstructions,
          originalSessionId: target.sessionId,
          get uiSessionId() {
            return uiSessionId;
          },
          stopFn,
          interactiveRunnerManager,
          interactiveRunsByTabId,
          get attemptHadNormalReply() {
            return attemptHadNormalReply;
          },
          set attemptHadNormalReply(value: boolean) {
            attemptHadNormalReply = value;
          },
          get claudeSawAssistantText() {
            return claudeSawAssistantText;
          },
          set claudeSawAssistantText(value: boolean) {
            claudeSawAssistantText = value;
          },
          get claudeToolAfterAssistantText() {
            return claudeToolAfterAssistantText;
          },
          set claudeToolAfterAssistantText(value: boolean) {
            claudeToolAfterAssistantText = value;
          },
          get claudeResultFailed() {
            return claudeResultFailed;
          },
          set claudeResultFailed(value: boolean) {
            claudeResultFailed = value;
          },
          get claudeSawSuccessfulResult() {
            return claudeSawSuccessfulResult;
          },
          set claudeSawSuccessfulResult(value: boolean) {
            claudeSawSuccessfulResult = value;
          },
          get claudeSawEndTurn() {
            return claudeSawEndTurn;
          },
          set claudeSawEndTurn(value: boolean) {
            claudeSawEndTurn = value;
          },
          get observedCodexFinalAnswer() {
            return observedCodexFinalAnswer;
          },
          set observedCodexFinalAnswer(value: boolean) {
            observedCodexFinalAnswer = value;
            captureObservedFinalAssistantMessage(value);
          },
          get observedCodexPrimaryTurnCompleted() {
            return observedCodexPrimaryTurnCompleted;
          },
          set observedCodexPrimaryTurnCompleted(value: boolean) {
            observedCodexPrimaryTurnCompleted = value;
          },
          get observedClaudeFinalAnswer() {
            return observedClaudeFinalAnswer;
          },
          set observedClaudeFinalAnswer(value: boolean) {
            observedClaudeFinalAnswer = value;
            captureObservedFinalAssistantMessage(value);
          },
          get observedGrokFinalAnswer() {
            return observedGrokFinalAnswer;
          },
          set observedGrokFinalAnswer(value: boolean) {
            observedGrokFinalAnswer = value;
            captureObservedFinalAssistantMessage(value);
          },
          get observedDshFinalAnswer() {
            return observedDshFinalAnswer;
          },
          set observedDshFinalAnswer(value: boolean) {
            observedDshFinalAnswer = value;
            captureObservedFinalAssistantMessage(value);
          },
          get observedKimiFinalAnswer() {
            return observedKimiFinalAnswer;
          },
          set observedKimiFinalAnswer(value: boolean) {
            observedKimiFinalAnswer = value;
            captureObservedFinalAssistantMessage(value);
          },
          get observedZcodeFinalAnswer() {
            return observedZcodeFinalAnswer;
          },
          set observedZcodeFinalAnswer(value: boolean) {
            observedZcodeFinalAnswer = value;
            captureObservedFinalAssistantMessage(value);
          },
          get observedPiFinalAnswer() { return observedPiFinalAnswer; },
          set observedPiFinalAnswer(value: boolean) {
            observedPiFinalAnswer = value;
            captureObservedFinalAssistantMessage(value);
          },
          settleInteractiveAttempt,
          appendAssistantChunkForTab,
          appendTraceMessageForTab,
          appendDebugStdout,
          appendTraceLog,
          appendDebugEvent,
          appendSystemMessageForTab,
          sendPanelMessage,
          updateSessionForNewRun,
          syncInteractiveRunEntry,
          isCurrentRunActive,
          setStopCurrentTurn: (stop) => {
            stopCurrentTurn = stop;
          },
          setPromptAppender: (append) => {
            if (!append) {
              if (promptAppenderState?.token !== appenderAttempt) return;
              if (promptAppenderState.entry) {
                promptAppenderState.entry.appendPrompt = undefined;
                promptAppenderState.entry.appendPromptReady = false;
              }
              promptAppenderState = undefined;
              setLoopPeerAppender?.();
              sendPanelMessage({ type: "promptAppendAvailability", tabId, startedAt, available: false });
              return;
            }
            promptAppenderState = { token: appenderAttempt, append };
            installPromptAppender();
          },
          setPromptAppenderReady: (ready) => {
            const state = promptAppenderState;
            const entry = state?.entry;
            if (state?.token !== appenderAttempt || !entry || interactiveRunsByTabId.get(tabId) !== entry
              || !isCurrentRunActive() || entry.terminal) return;
            // Pi reports its native agent_start here, including for children that cannot append prompts.
            if (ready && cli === "pi" && nativeChild) nativeChild.onStarted();
            entry.appendPromptReady = ready && Boolean(entry.appendPrompt);
            publishLoopPeerAppender(state, entry, ready);
            sendPanelMessage({ type: "promptAppendAvailability", tabId, startedAt, available: entry.appendPromptReady });
          },
          updateProcessTitle,
          updateSubagentProgress: (update) => {
            subagentProgress.update(update);
          },
          handleStructuredHumanInteractionRequest,
          canHandleStructuredHumanInteractionRequest,
          resolveInteractiveMappedId,
          originalCodexThreadTurn: runRegistered ? undefined : prepareOriginalTurn,
          loopPeerMcp: peerExecution && (cli === "codex" || cli === "dsh" || cli === "grok" || cli === "kimi-code" || cli === "zcode") ? executionOptions.loopPeerMcp : undefined,
          loopPeerPi: peerExecution && cli === "pi" ? executionOptions.loopPeerPi : undefined,
          loopPeerTool: peerExecution && cli === "claude" ? executionOptions.loopPeerTool : undefined,
          claudeLoopPeer: peerExecution && cli === "claude" ? executionOptions.loopPeerTool : undefined,
          loopPlusMain: loopPlusMainRuntime ? { recovery: recoveryTurn } : undefined,
          loopPlusReviewBinding: input.loopPlusReviewBinding,
          resolveCodexInteractiveSelection,
          upsertInteractiveMapping: cli === "pi"
            ? (cli, sessionId, file) => upsertInteractiveMapping(cli, sessionId, file, { piConversationId })
            : upsertInteractiveMapping,
          getConversationTabById,
          createMessageId,
          logInfo,
          t,
        });
        if (disposition === "continue") {
          continue;
        }
        if (recovery && !recoverySent && isCurrentRunActive()) interactiveRunsByTabId.delete(tabId);
        return;
      } catch (error) {
        if (isCliCommandRepairableError(error)) {
          void logError("interactive-cli-command-start-failed", {
            cli,
            tabId,
            runId,
            sessionId: uiSessionId,
            loopTaskId: input.loopTaskId ?? null,
            reason: "command-not-found",
          }).catch(() => undefined);
        }
        if (!runRegistered) throw error;
        const info = getErrorInfo(error);
        const entry = interactiveRunsByTabId.get(tabId);
        if (!entry || entry.runId !== runId) {
          // A stopped child removes the host run entry before its native process drains.
          if (nativeChild && info.code === "CHILD_RELEASE_FAILED") throw error;
          return;
        }
        if (recovery && !recoverySent) {
          interactiveRunsByTabId.delete(tabId);
          return;
        }
        if (entry.stopped) {
          void logInfo("runPrompt-interactive-aborted", {
            cli,
            tabId,
            error: info.message,
            errorName: info.name,
            errorCode: info.code,
            errorStack: info.stack,
          });
          if (nativeChild && info.code === "CHILD_RELEASE_FAILED") throw error;
          return;
        }
        if (originalTurnStartRejected) {
          try { await cleanupAfterRun("error", getErrorInfo(error).message); }
          finally {
            if (interactiveRunsByTabId.get(tabId) === entry) interactiveRunsByTabId.delete(tabId);
            throw error;
          }
        }
        if (loopPlusMainRuntime && error instanceof CodexUnexpectedTurnExitError && executionOptions.isAborted?.() !== true) {
          await cleanupAfterRun("error", error.message);
          if (executionOptions.isAborted?.() !== true) loopPlusMainRuntime.onUnexpectedExit(error.threadId);
          throw error;
        }
        subagentProgress.finishRunning("failed");

        if (isHumanInteractionRejectedErrorInfo(info)) {
          const userMessage = t("run.humanInteractionRejected");
          appendSystemMessageForTab(userMessage);
          cancelHumanInteractionForTab(tabId, userMessage);
          void logInfo("runPrompt-interactive-human-interaction-rejected", {
            cli,
            tabId,
            runId,
            sessionId: uiSessionId,
            error: info.message,
            errorName: info.name,
            errorCode: info.code,
          });
          await cleanupAfterRun("stopped");
          return;
        }

        const canContinueCurrentConversation = Boolean(uiSessionId);
        hiddenRetryCount = resetHiddenRetryCountOnRecoveredReply(hiddenRetryCount, attemptHadNormalReply);
        const shouldRetry = !recovery && canContinueCurrentConversation
          && !input.cliCommandRepairAttempted
          && hiddenRetryCount < HIDDEN_RETRY_MAX_RETRIES
          && isHiddenRetryEligibleErrorInfo(info);
        if (shouldRetry) {
          const retryDelayMs = getHiddenRetryDelayMs(hiddenRetryCount + 1);
          appendMessageForTab(createHiddenRetryErrorTraceMessage(info.message, {
            taskRole: input.taskRole,
            loopTaskId: input.loopTaskId,
            loopRound: input.loopRound,
            loopSubtaskId: input.loopSubtaskId,
          }, { createMessageId }));
          appendSystemMessageForTab(buildHiddenRetryQueuedMessage(hiddenRetryCount));
          hiddenRetryCount += 1;
          void logInfo("runPrompt-interactive-hidden-retry-queued", {
            cli,
            tabId,
            runId,
            sessionId: uiSessionId,
            failedAttempt: attemptNumber,
            nextAttempt: attemptNumber + 1,
            retryCount: hiddenRetryCount,
            maxRetries: HIDDEN_RETRY_MAX_RETRIES,
            retryDelayMs,
            error: info.message,
            errorName: info.name,
            errorCode: info.code,
            errorStack: info.stack,
          });
          continue;
        }

        void logError("runPrompt-interactive-error", {
          cli,
          tabId,
          error: info.message,
          errorName: info.name,
          errorCode: info.code,
          errorStack: info.stack,
        });
        const rawUserMessage = error instanceof Error ? error.message : String(error);
        const userMessage = buildHiddenRetryFailureMessage({
          hiddenRetryCount,
          maxRetries: HIDDEN_RETRY_MAX_RETRIES,
          retryLimitMessage: buildHiddenRetryLimitMessage(),
          fallbackMessage: rawUserMessage,
          lastFailureMessage: rawUserMessage,
          lastFailurePrefix: t("run.hiddenRetryLastErrorPrefix"),
        });
        await cleanupAfterRun("error", userMessage, rawUserMessage,
          input.taskRole === "subtask" ? createLoopSubtaskFailure(info) : undefined);
        throw error;
      } finally {
        if (nativeChild && cli === "pi") {
          // A cancelled or failed startup can still own the temporary runner under runId.
          interactiveRunnerManager.disposeIfMatches("pi", runId);
          await interactiveRunnerManager.waitForPendingDisposal("pi", runId);
        }
      }
    }
  }

  return { runPromptInteractive };
}
