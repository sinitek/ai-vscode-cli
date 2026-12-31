import test = require("node:test");
import type { TestContext } from "node:test";
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";
import { configurePromptRuleIndex } from "../../promptRuleIndex";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";

import type { CliName } from "../../cli/types";
import type { CodexInteractiveRunner, CodexStreamHandlers } from "../../interactive/codexRunner";
import type { OriginalCodexThreadTurn } from "../../interactive/codexRunnerCore";
import type { ClaudeStreamHandlers } from "../../interactive/claudeRunner";
import type { GrokStreamHandlers } from "../../interactive/grokRunner";
import type { InteractiveRunnerManager } from "../../interactive/manager";
import type { TaskRunRecord, TaskRunStatus } from "../../promptRunState";
import type { ChatMessage } from "../../webview/types";
import type { PromptRunInput, PromptRunTarget } from "../../promptRunTypes";
import type { InteractiveTabRun } from "../../extensionHost/promptExecutionShared";
import type { VibeChildNativeAppender } from "../../extensionHost/vibeDelegationChild";
import type { HumanInteractionRequest, HumanInteractionSubmission } from "../../humanInteraction";
import { loopSubtaskAutoCompactions } from "../../loopSubtaskAutoCompact";
import { finalizeLoopSubtaskRun } from "../../loopSubtaskLifecycle";
import { resolvePiProfileConfig } from "../../config/piConfig";
import { getPiMappedConversationId, getPiMappedSessionFile, upsertMapping, type SessionMetaStore } from "../../interactive/metaStore";
import { withCodexIdentityFixture } from "../config/codexRuntimeConfigFixture";
import { t as translate } from "../../i18n";
import { buildTaskRunCompletionText } from "../../promptRunState";
import { takeOverSessionTab } from "../../extensionHost/sessionTabOwnership";
import { formatClaudeToolResultMessage, formatClaudeToolUseMessage } from "../../trace/claudeToolFormat";
import { projectLoopAskThinking } from "../../loopAskThread";
import { resolveSessionHealth } from "../../sessionHealth";
import type { ConversationTabRecord } from "../../sessionTabs";
import * as logger from "../../logger";
import { createVibeCompactionQueueFixture } from "./fixtures/vibeCompactionQueueFixture";
import { createLoopPlusRuntimeFixture } from "./fixtures/loopPlusRuntimeFixture";
import { loopPlusAcceptanceChecksFixture } from "../loopPlusAcceptFixture";
import { handleCodexItemEvent, createCodexTurnAssistantObserver } from "../../interactive/codexRunnerRuntime";
import { codexAssistantItemIdentity } from "../../interactive/codexAppServerProtocol";


installVscodeMock();

const {
  createPromptInteractiveRuntimeHost,
} = require("../../extensionHost/promptInteractiveRuntime") as typeof import("../../extensionHost/promptInteractiveRuntime");
const { selectLoopPlusContinuationDetail } = require("../../extensionHost/loopPlusRuntimeAdapter") as typeof import("../../extensionHost/loopPlusRuntimeAdapter");
const { GrokInteractiveRunner } = require("../../interactive/grokRunner") as typeof import("../../interactive/grokRunner");
const { ClaudeInteractiveRunner } = require("../../interactive/claudeRunner") as typeof import("../../interactive/claudeRunner");

type PromptInteractiveRuntimeDeps = Parameters<typeof createPromptInteractiveRuntimeHost>[0];
const originalCodexEvidence = { identity: "original-native-identity", provider: "original-provider" };

type RunStatusEvent = {
  tabId: string;
  status: "start" | "end" | "error" | "stopped";
  message?: string;
  prompt?: string;
};

type PersistedMessages = {
  cli: CliName;
  sessionId: string | null;
  tabId: string;
  messages: ChatMessage[];
};

type CodexRunBehavior = (prompt: string, handlers: CodexStreamHandlers) => Promise<void>;
type ClaudeRunBehavior = (prompt: string, handlers: ClaudeStreamHandlers) => Promise<void>;

function cloneMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => ({ ...message }));
}

function createDeferred(): { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void } {
  let resolvePromise: () => void = () => undefined;
  let rejectPromise: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function createInteractiveRuntimeHarness(options: {
  codexRunBehavior?: CodexRunBehavior;
  codexSteerBehavior?: (prompt: string, images: string[], onAccepted?: () => void, verifyBeforeSend?: () => void) => Promise<void>;
  claudeRunBehavior?: ClaudeRunBehavior;
  requireExplicitFinalAnswer?: boolean;
  autoCompactAfterRun?: boolean;
  humanInteractionEnabled?: boolean;
  selectedModel?: string | null;
  runtimeDeps?: Partial<PromptInteractiveRuntimeDeps>;
  humanInteractionSubmission?: HumanInteractionSubmission | ((request: HumanInteractionRequest) => Promise<HumanInteractionSubmission> | HumanInteractionSubmission);
} = {}) {
  const activeRunsByTabId = new Map<string, InteractiveTabRun>();
  const tabs = new Map<string, ConversationTabRecord>();
  const closedTabs: string[] = [];
  const messagesBySession = new Map<string, ChatMessage[]>();
  const pendingMessagesByTab = new Map<string, ChatMessage[]>();
  const panelMessages: Array<Record<string, unknown>> = [];
  const runStatusEvents: RunStatusEvent[] = [];
  const taskRecords: TaskRunRecord[] = [];
  const completionNotificationEligibility: boolean[] = [];
  const persistedMessages: PersistedMessages[] = [];
  const memoryPersistStatuses: TaskRunStatus[] = [];
  const preparedLabels: Array<{ cli: CliName; tabId: string; prompt: string }> = [];
  const adoptedSessions: Array<{ cli: CliName; sessionId: string; tabId?: string | null }> = [];
  const migratedSessions: Array<{ cli: CliName; localSessionId: string; targetSessionId: string }> = [];
  const mappingUpserts: Array<{ cli: CliName; sessionId: string; mappedId: string; freezePrevious?: string }> = [];
  const processTitles: Array<{ cli: CliName; sessionId: string }> = [];
  const codexPrompts: string[] = [];
  const runnerFingerprints: (string | undefined)[] = [];
  const humanInteractionRequests: HumanInteractionRequest[] = [];
  const canceledHumanInteractionTabs: Array<{ tabId: string; statusText?: string }> = [];
  let idCounter = 0;
  let codexRunnerCreateCalls = 0;
  let claudeRunnerCreateCalls = 0;
  let codexStopCalls = 0;
  let claudeStopCalls = 0;
  let codexThreadId: string | null = null;
  let claudeSessionId: string | null = null;
  const claudeMappedSessionIds: Array<string | null> = [];

  const codexRunner = {
    getThreadId: () => codexThreadId,
    steer: async (prompt: string, images: string[], onAccepted?: () => void, verifyBeforeSend?: () => void) => {
      if (options.codexSteerBehavior) await options.codexSteerBehavior(prompt, images, onAccepted, verifyBeforeSend);
      else onAccepted?.();
    },
    runStreamed: async (prompt: string, handlers: CodexStreamHandlers): Promise<void> => {
      codexPrompts.push(prompt);
      await (options.codexRunBehavior ?? (async (_prompt, streamHandlers) => {
        codexThreadId = "thread-default";
        streamHandlers.onThreadId("thread-default");
        streamHandlers.onAssistantDelta("[final_answer] default", { codexFinalAnswer: true });
      }))(prompt, handlers);
    },
    stopAndRebuild: () => {
      codexStopCalls += 1;
    },
    dispose: () => undefined,
  } as unknown as CodexInteractiveRunner;

  const claudeRunner = {
    getSessionId: () => claudeSessionId,
    updateSessionId: (sessionId: string) => {
      claudeSessionId = sessionId;
    },
    runStreamed: async (prompt: string, handlers: ClaudeStreamHandlers): Promise<void> => {
      await (options.claudeRunBehavior ?? (async (_prompt, streamHandlers) => {
        claudeSessionId = "claude-session-default";
        streamHandlers.onSessionId("claude-session-default");
        streamHandlers.onAssistantDelta("[final_answer] default");
      }))(prompt, handlers);
    },
    stopAndRebuild: () => {
      claudeStopCalls += 1;
    },
    dispose: () => undefined,
  };

  const manager = {
    getCodexRunnerSelection: () => null,
    hasCodexRunner: () => false,
    hasGrokRunner: () => false,
    getOrCreateCodexRunner: (input: Parameters<InteractiveRunnerManager["getOrCreateCodexRunner"]>[0]) => {
      runnerFingerprints.push(input.configFingerprint);
      codexRunnerCreateCalls += 1;
      return codexRunner;
    },
    getOrCreateClaudeRunner: (input: Parameters<InteractiveRunnerManager["getOrCreateClaudeRunner"]>[0]) => {
      runnerFingerprints.push(input.configFingerprint);
      claudeMappedSessionIds.push(input.mappedSessionId ?? null);
      claudeRunnerCreateCalls += 1;
      return claudeRunner;
    },
    setRunner: (...input: Parameters<InteractiveRunnerManager["setRunner"]>) => { runnerFingerprints.push(input[6]?.configFingerprint); },
  } as unknown as InteractiveRunnerManager;

  const getSessionMessages = (sessionId: string): ChatMessage[] => {
    const existing = messagesBySession.get(sessionId);
    if (existing) {
      return existing;
    }
    const next: ChatMessage[] = [];
    messagesBySession.set(sessionId, next);
    return next;
  };

  const deps: PromptInteractiveRuntimeDeps = {
    AI_TASK_RAW_OUTPUT_MAX_BYTES: 1024,
    activeRunsByTabId,
    adoptSessionId: (cli, sessionId, tabId) => {
      adoptedSessions.push({ cli, sessionId, tabId });
    },
    applyProcessTitle: () => undefined,
    applyThinkingWorkspaceFiles: () => undefined,
    appendTaskRun: (record, options) => {
      taskRecords.push(record);
      completionNotificationEligibility.push(options?.notifyCompletion !== false);
    },
    buildSubagentProgressLabels: () => ({
      provider: { codex: "Codex", loop: "Loop", opencode: "OpenCode" },
      subagent: "subagent",
      status: {
        running: "running",
        completed: "completed",
        failed: "failed",
        interrupted: "interrupted",
      },
      errorPrefix: "error: ",
    }),
    buildTaskRunCompletionText: (status, durationMs) => `completion:${status}:${durationMs ?? "none"}`,
    createMessageId: () => `msg-${++idCounter}`,
    getActiveConfigIdForCli: () => "config-main",
    getConversationTabById: (tabId) => tabs.get(tabId),
    takeOverSessionForTab: (target, isAborted) => takeOverSessionTab(target, {
      getWorkspaceKey: () => "workspace",
      getTabs: () => [...tabs.values()],
      getActiveRuns: () => [...activeRunsByTabId.values()],
      stopTab: (tabId) => activeRunsByTabId.get(tabId)?.stop(),
      isTabRunActive: (tabId) => activeRunsByTabId.has(tabId),
      closeTab: async (tabId) => { tabs.delete(tabId); closedTabs.push(tabId); },
    }, isAborted),
    getEffectiveCliArgs: () => ["--effective"],
    getEffectiveThinkingMode: () => "medium",
    getGlobalHumanInteractionEnabled: () => options.humanInteractionEnabled !== false,
    getPendingSessionDraft: (tabId) => {
      const existing = pendingMessagesByTab.get(tabId);
      if (existing) {
        return { messages: existing };
      }
      const next: ChatMessage[] = [];
      pendingMessagesByTab.set(tabId, next);
      return { messages: next };
    },
    getSelectedCliModel: () => options.selectedModel === undefined ? "gpt-5.5" : options.selectedModel,
    getWorkspaceInteractiveMode: () => "coding",
    getInteractiveRunnerManager: () => manager,
    loadSessionMessages: (_cli, sessionId) => getSessionMessages(sessionId),
    logCliStartup: () => undefined,
    maybeAutoCompactContextAfterPromptSuccess: async () => undefined,
    maybePersistLongTermMemoryFromRun: ({ status }) => {
      memoryPersistStatuses.push(status);
    },
    migrateLocalSessionToTargetSession: (cli, localSessionId, targetSessionId) => {
      migratedSessions.push({ cli, localSessionId, targetSessionId });
      return true;
    },
    persistMessagesForTab: (cli, sessionId, tabId, messages) => {
      persistedMessages.push({ cli, sessionId, tabId, messages: cloneMessages(messages) });
    },
    preparePendingLabel: (cli, tabId, prompt) => {
      preparedLabels.push({ cli, tabId, prompt });
    },
    resolveClaudeInteractiveEntrypoint: () => undefined,
    resolveCodexInteractiveSelection: () => null,
    resolveInteractiveMappedId: () => null,
    resolveInteractiveSessionForResume: async (_cli, sessionId) => sessionId,
    resolveWorkspaceCwd: () => process.cwd(),
    requestHumanInteraction: async (request) => {
      humanInteractionRequests.push(request);
      if (typeof options.humanInteractionSubmission === "function") {
        return options.humanInteractionSubmission(request);
      }
      return options.humanInteractionSubmission ?? {
        interactionId: request.interactionId,
        tabId: request.tabId,
        status: "completed",
        values: {},
      };
    },
    cancelHumanInteractionForTab: (tabId, statusText) => {
      canceledHumanInteractionTabs.push({ tabId, statusText });
    },
    sendPanelMessage: (payload) => {
      panelMessages.push(payload);
    },
    sendRunStatusForTab: (tabId, status, runOptions) => {
      runStatusEvents.push({ tabId, status, ...runOptions });
    },
    shouldAutoCompactContextAfterRunForTarget: () => options.autoCompactAfterRun === true,
    shouldRequireExplicitFinalAnswerForRun: () => options.requireExplicitFinalAnswer ?? true,
    t: (key, params) => (params ? `${key}:${JSON.stringify(params)}` : key),
    updateProcessTitle: (cli, sessionId) => {
      processTitles.push({ cli, sessionId });
    },
    upsertInteractiveMapping: (cli, sessionId, mappedId, upsertOptions) => {
      mappingUpserts.push({
        cli,
        sessionId,
        mappedId,
        freezePrevious: upsertOptions?.freezePrevious,
      });
    },
    ...options.runtimeDeps,
  };

  const host = createPromptInteractiveRuntimeHost(deps);
  return {
    host: {
      runPromptInteractive: (...args: Parameters<typeof host.runPromptInteractive>) => {
        const target = args[1];
        if (!tabs.has(target.tabId)) {
          tabs.set(target.tabId, { id: target.tabId, cli: target.cli, sessionId: target.sessionId,
            sessionIdByCli: { [target.cli]: target.sessionId }, createdAt: Date.now() });
        }
        return host.runPromptInteractive(...args);
      },
    },
    tabs,
    closedTabs,
    activeRunsByTabId,
    messagesBySession,
    panelMessages,
    runStatusEvents,
    taskRecords,
    completionNotificationEligibility,
    persistedMessages,
    memoryPersistStatuses,
    preparedLabels,
    adoptedSessions,
    migratedSessions,
    mappingUpserts,
    processTitles,
    codexPrompts,
    runnerFingerprints,
    humanInteractionRequests,
    canceledHumanInteractionTabs,
    get codexRunnerCreateCalls() {
      return codexRunnerCreateCalls;
    },
    get claudeRunnerCreateCalls() {
      return claudeRunnerCreateCalls;
    },
    claudeMappedSessionIds,
    get codexStopCalls() {
      return codexStopCalls;
    },
    get claudeStopCalls() {
      return claudeStopCalls;
    },
    setCodexThreadId(threadId: string | null) {
      codexThreadId = threadId;
    },
    setClaudeSessionId(sessionId: string | null) {
      claudeSessionId = sessionId;
    },
  };
}

function createPromptInput(overrides: Partial<PromptRunInput> = {}): PromptRunInput {
  return {
    displayPrompt: "run interactive task",
    modelPrompt: "run interactive task",
    contextTags: ["ctx"],
    ...overrides,
  };
}

function createTarget(overrides: Partial<PromptRunTarget> = {}): PromptRunTarget {
  return {
    tabId: "tab-1",
    cli: "codex",
    sessionId: "session-1",
    ...overrides,
  };
}

test("Codex 追加在原回合记录用户消息、执行快照和后续回复，且不重启或停止", async () => {
  const started = createDeferred(); const finish = createDeferred();
  const h = createInteractiveRuntimeHarness({ codexRunBehavior: async (_prompt, handlers) => {
    handlers.onTurnStarted?.("append-turn");
    handlers.onAssistantDelta("原任务执行中"); started.resolve(); await finish.promise;
    handlers.onAssistantDelta("[final_answer] 已按补充要求完成", { codexFinalAnswer: true, assistantItemId: "after-append" });
  } });
  const running = h.host.runPromptInteractive(createPromptInput(), createTarget());
  await started.promise;
  const run = h.activeRunsByTabId.get("tab-1")!;
  assert.ok(run.appendPrompt);
  assert.equal(run.appendPromptReady, true);
  await run.appendPrompt!({ displayPrompt: "新增要求", modelPrompt: "新增要求及上下文", contextTags: ["file"] }, "added-user");
  assert.equal(h.activeRunsByTabId.get("tab-1"), run);
  const saved = h.persistedMessages.at(-1)!.messages.find(message => message.id === "added-user");
  assert.equal(saved?.role, "user"); assert.equal(saved?.content, "新增要求");
  assert.equal(saved?.executionModel, "gpt-5.5"); assert.deepEqual(saved?.contextTags, ["file"]);
  assert.equal(h.codexStopCalls, 0); assert.equal(h.codexRunnerCreateCalls, 1);
  finish.resolve(); await running;
  assert.equal(h.taskRecords.length, 1); assert.equal(h.taskRecords[0].status, "end");
  assert.equal(run.appendPrompt, undefined);
  assert.equal(run.appendPromptReady, false);
  assert.ok(h.persistedMessages.at(-1)?.messages.some(message => message.content.includes("已按补充要求完成")));
});

test("Codex 追加拒绝不会保存用户气泡或中断原运行", async () => {
  const started = createDeferred(); const finish = createDeferred();
  const h = createInteractiveRuntimeHarness({ codexRunBehavior: async (_prompt, handlers) => {
    handlers.onTurnStarted?.("active-turn"); started.resolve(); await finish.promise; handlers.onAssistantDelta("[final_answer] 原任务完成", { codexFinalAnswer: true });
  }, codexSteerBehavior: async () => { throw new Error("不支持追加"); } });
  const running = h.host.runPromptInteractive(createPromptInput(), createTarget()); await started.promise;
  await assert.rejects(h.activeRunsByTabId.get("tab-1")!.appendPrompt!(createPromptInput({ displayPrompt: "失败追加" }), "failed-append"), /不支持/);
  assert.equal(h.panelMessages.some(event => (event.message as ChatMessage)?.id === "failed-append"), false);
  assert.equal(h.codexStopCalls, 0); finish.resolve(); await running;
  assert.equal(h.taskRecords[0].status, "end");
});

test("Codex 子任务查收提醒仅使用当前原生回合且不登记普通追加或用户消息", async () => {
  const started = createDeferred();
  const finish = createDeferred();
  const waitingForSend = createDeferred();
  const resumeSend = createDeferred();
  const received: string[] = [];
  let current = true;
  let append: NonNullable<Parameters<NonNullable<PromptRunInput["onLoopPeerAppender"]>>[0]> | undefined;
  const h = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onTurnStarted?.("peer-turn");
      started.resolve();
      await finish.promise;
      handlers.onAssistantDelta("[final_answer] 原任务完成", { codexFinalAnswer: true });
    },
    codexSteerBehavior: async (text, _, onAccepted, verifyBeforeSend) => {
      assert.ok(verifyBeforeSend);
      verifyBeforeSend();
      if (text === "迟到提醒") {
        waitingForSend.resolve();
        await resumeSend.promise;
        verifyBeforeSend();
      }
      received.push(text);
      onAccepted?.();
    },
  });
  const running = h.host.runPromptInteractive(createPromptInput({
    taskRole: "subtask", loopTaskId: "parent", loopSubtaskId: "child", loopAttemptId: "attempt",
    onLoopPeerAppender: port => { append = port; },
  }), createTarget());
  await started.promise;
  const run = h.activeRunsByTabId.get("tab-1")!;
  const oldAppender = append;
  assert.ok(oldAppender);
  assert.equal(run.appendPrompt, undefined);
  assert.equal(run.appendPromptReady, false);
  const originalUserMessages = run.messageTarget.filter(message => message.role === "user");
  await oldAppender("查收提醒", () => current);
  assert.deepEqual(run.messageTarget.filter(message => message.role === "user"), originalUserMessages);
  const late = assert.rejects(oldAppender("迟到提醒", () => current), /执行已变化/);
  await waitingForSend.promise;
  current = false;
  resumeSend.resolve();
  await late;
  finish.resolve();
  await running;
  assert.equal(append, undefined);
  assert.deepEqual(received, ["查收提醒"]);
  assert.equal(h.codexStopCalls, 0);
  assert.equal(h.codexPrompts.length, 1);
});

test("追加确认到达时工作区已切换，不写入新工作区或误报可以重发", async () => {
  const started = createDeferred(); const finish = createDeferred(); let workspace = "original";
  const h = createInteractiveRuntimeHarness({ runtimeDeps: { getWorkspaceKey: () => workspace },
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onTurnStarted?.("active-turn"); started.resolve(); await finish.promise; handlers.onAssistantDelta("[final_answer] 原任务完成", { codexFinalAnswer: true });
    }, codexSteerBehavior: async (_prompt, _images, onAccepted) => { workspace = "new"; onAccepted?.(); } });
  const running = h.host.runPromptInteractive(createPromptInput(), createTarget()); await started.promise;
  await assert.rejects(h.activeRunsByTabId.get("tab-1")!.appendPrompt!(createPromptInput(), "late-append"), /已接收追加.*勿重复追加/);
  assert.equal(h.panelMessages.some(event => (event.message as ChatMessage)?.id === "late-append"), false);
  workspace = "original"; finish.resolve(); await running;
});

test("Codex 准备与自动重试间隙禁用追加，新 attempt 活动后恢复", async (t) => {
  const first = createDeferred(); const fail = createDeferred(); const waiting = createDeferred();
  const retry = createDeferred(); const second = createDeferred(); const finish = createDeferred();
  let attempts = 0;
  let previousHandlers: CodexStreamHandlers | undefined;
  let previousAppend: InteractiveTabRun["appendPrompt"];
  t.mock.method(require("../../promptRetry"), "waitForHiddenRetryDelay", async () => {
    waiting.resolve(); await retry.promise; return true;
  });
  const h = createInteractiveRuntimeHarness({ codexRunBehavior: async (_prompt, handlers) => {
    const run = h.activeRunsByTabId.get("tab-1")!;
    assert.equal(run.appendPromptReady, false);
    assert.ok(run.appendPrompt);
    previousHandlers?.onTurnStarted?.("late-old-attempt");
    assert.equal(run.appendPromptReady, false);
    previousHandlers = handlers;
    handlers.onTurnStarted?.(`attempt-${++attempts}`);
    assert.equal(run.appendPromptReady, true);
    if (attempts === 1) { first.resolve(); await fail.promise; throw new Error("temporary provider failure"); }
    second.resolve(); await finish.promise;
    handlers.onAssistantDelta("[final_answer] 已完成", { codexFinalAnswer: true });
  } });
  const running = h.host.runPromptInteractive(createPromptInput(), createTarget());
  await first.promise;
  const run = h.activeRunsByTabId.get("tab-1")!;
  previousAppend = run.appendPrompt;
  fail.resolve(); await waiting.promise;
  assert.equal(run.appendPrompt, undefined);
  assert.equal(run.appendPromptReady, false);
  assert.equal(h.panelMessages.filter(m => m.type === "promptAppendAvailability").at(-1)?.available, false);
  retry.resolve(); await second.promise;
  assert.equal(h.activeRunsByTabId.get("tab-1"), run);
  assert.equal(run.appendPromptReady, true);
  await assert.rejects(previousAppend!(createPromptInput(), "old-attempt-addition"), /归属已变化/);
  assert.equal(h.panelMessages.filter(m => m.type === "promptAppendAvailability").at(-1)?.available, true);
  finish.resolve(); await running;
  assert.equal(run.appendPromptReady, false);
  assert.equal(attempts, 2);
});

test("普通 Codex 追加按本次任务身份开放，残留模式不冒充 Loop 主任务", async () => {
  const started = createDeferred(); const finish = createDeferred();
  const h = createInteractiveRuntimeHarness({ runtimeDeps: { getWorkspaceInteractiveMode: () => "loop" },
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onTurnStarted?.("ordinary-turn"); started.resolve(); await finish.promise;
      handlers.onAssistantDelta("[final_answer] 完成", { codexFinalAnswer: true });
    } });
  const running = h.host.runPromptInteractive(createPromptInput(), createTarget()); await started.promise;
  const run = h.activeRunsByTabId.get("tab-1")!;
  assert.ok(run.appendPrompt); assert.equal(run.appendPromptReady, true);
  finish.resolve(); await running;
});

for (const mode of ["classic", "event_driven"] as const) {
  test(`${mode} 主决策追加只确认原生接收，保留原消息锚点与最终交接`, async () => {
    const started = createDeferred(); const finish = createDeferred(); const accepted = createDeferred();
    const received: string[] = []; const handoffs: unknown[] = [];
    const h = createInteractiveRuntimeHarness({
      codexRunBehavior: async (_prompt, handlers) => {
        assert.equal(Boolean(handlers.loopPlusMain), mode === "event_driven");
        handlers.onTurnStarted?.("main-turn");
        handlers.onAssistantDelta("主决策执行中"); started.resolve(); await finish.promise;
        handlers.onAssistantDelta('{"action":"continue","summary":"同轮补充已处理"}', { codexFinalAnswer: true, assistantItemId: "main-decision" });
      },
      codexSteerBehavior: async (prompt, _images, onAccepted) => {
        received.push(prompt); await accepted.promise; onAccepted?.();
      },
    });
    const running = h.host.runPromptInteractive(createPromptInput({ taskRole: "main", loopTaskId: "task-main", loopRound: 1,
      loopPlusMainRuntime: mode === "event_driven" ? { onUnexpectedExit: () => undefined } : undefined,
      loopPlusFinalAssistantHandoff: handoff => handoffs.push(handoff),
    }), createTarget());
    await started.promise;
    const run = h.activeRunsByTabId.get("tab-1")!;
    const originalUserIds = run.messageTarget.filter(m => m.role === "user").map(m => m.id);
    assert.equal(run.taskRole, "main"); assert.equal(run.loopTaskId, "task-main");
    assert.ok(run.appendPrompt); assert.equal(run.appendPromptReady, true);
    let delivered = false;
    const delivery = run.appendPrompt!({ displayPrompt: "补充", modelPrompt: "只送入同一主回合", contextTags: [] }, "owner-message")
      .then(() => { delivered = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(delivered, false); assert.deepEqual(received, ["只送入同一主回合"]);
    accepted.resolve(); await delivery;
    assert.deepEqual(run.messageTarget.filter(m => m.role === "user").map(m => m.id), originalUserIds);
    assert.equal(run.messageTarget.some(m => m.id === "owner-message"), false);
    assert.equal(h.codexStopCalls, 0); assert.equal(h.codexPrompts.length, 1);
    finish.resolve(); await running;
    assert.equal(run.appendPromptReady, false); assert.equal(run.appendPrompt, undefined);
    assert.equal(h.taskRecords.length, 1); assert.equal(h.taskRecords[0].status, "end");
    assert.equal(handoffs.length, 1);
    assert.equal((handoffs[0] as { content: string }).content, '{"action":"continue","summary":"同轮补充已处理"}');
  });
}

test("追加登记排除提问、子任务、reviewer 与缺少任务归属的运行", async () => {
  const cases: Partial<PromptRunInput>[] = [
    { taskRole: "main" }, { loopTaskId: "task" },
    { taskRole: "subtask", loopTaskId: "task", loopSubtaskId: "child" },
    { taskRole: "main", loopTaskId: "task", loopAsk: true },
    { taskRole: "main", loopTaskId: "task", loopSubtaskId: "reviewer" },
    { taskRole: "main", loopTaskId: "task", loopAttemptId: "child-attempt" },
  ];
  for (const fields of cases) {
    const h = createInteractiveRuntimeHarness({ codexRunBehavior: async (_prompt, handlers) => {
      handlers.onTurnStarted?.("forbidden-turn");
      const run = h.activeRunsByTabId.get("tab-1")!;
      assert.equal(run.appendPrompt, undefined); assert.equal(run.appendPromptReady, false);
      handlers.onAssistantDelta("[final_answer] 完成", { codexFinalAnswer: true });
    } });
    await h.host.runPromptInteractive(createPromptInput(fields), createTarget());
  }
});

test("Loop 追加原生失败与任务归属漂移不保存气泡，也不污染后续回合", async () => {
  for (const drift of [false, true]) {
    const started = createDeferred(); const finish = createDeferred();
    const h = createInteractiveRuntimeHarness({
      codexRunBehavior: async (_prompt, handlers) => {
        handlers.onTurnStarted?.("main-turn"); started.resolve(); await finish.promise;
        handlers.onAssistantDelta("[final_answer] 原主决策", { codexFinalAnswer: true });
      },
      codexSteerBehavior: async (_prompt, _images, onAccepted) => {
        if (!drift) throw new Error("原生拒绝追加");
        h.activeRunsByTabId.get("tab-1")!.loopTaskId = "other-task";
        onAccepted?.();
      },
    });
    const running = h.host.runPromptInteractive(createPromptInput({ taskRole: "main", loopTaskId: "task" }), createTarget());
    await started.promise;
    await assert.rejects(h.activeRunsByTabId.get("tab-1")!.appendPrompt!(createPromptInput(), "failed-addition"), drift ? /已接收追加.*已变化/ : /原生拒绝/);
    assert.equal(h.persistedMessages.some(p => p.messages.some(m => m.id === "failed-addition")), false);
    assert.equal(h.codexStopCalls, 0);
    finish.resolve(); await running;
  }
});

test("原线程主决策在提交登记后才安装追加端口，准备阶段不可追加", async (context) => {
  const { CodexInteractiveRunner } = require("../../interactive/codexRunner") as typeof import("../../interactive/codexRunner");
  const started = createDeferred(); const finish = createDeferred(); const sent: string[] = [];
  context.mock.method(CodexInteractiveRunner.prototype, "runStreamed", async (_prompt: string, handlers: CodexStreamHandlers,
    _observer: unknown, original: OriginalCodexThreadTurn) => {
    assert.equal(h.activeRunsByTabId.has("tab-1"), false);
    assert.equal(original.threadId, "original-thread");
    const prepared = await original.preparePrompt(); prepared.commit(); prepared.afterSend();
    const run = h.activeRunsByTabId.get("tab-1")!;
    assert.ok(run.appendPrompt); assert.equal(run.appendPromptReady, false);
    handlers.onTurnStarted?.("original-main-turn"); started.resolve(); await finish.promise;
    handlers.onAssistantDelta('{"status":"continue"}', { codexFinalAnswer: true });
  });
  context.mock.method(CodexInteractiveRunner.prototype, "steer", async (prompt: string, _images: string[], onAccepted?: () => void) => {
    sent.push(prompt); onAccepted?.();
  });
  let activeConfigId = "original-profile";
  const h = createInteractiveRuntimeHarness({ runtimeDeps: {
    getActiveConfigIdForCli: () => activeConfigId,
    resolveInteractiveMappedId: () => "original-thread", readRuntimeConfigFingerprint: async () => "original-fingerprint",
  } });
  const running = h.host.runPromptInteractive(createPromptInput({ taskRole: "main", loopTaskId: "original-task" }), createTarget(), {
    requireOriginalSession: true,
    prepareOriginalSession: {
      configId: "original-profile", codexConfigEvidence: originalCodexEvidence, isConfigCurrent: () => true,
      prepare: () => ({ ...createPromptInput(), commit: () => undefined, afterSend: () => undefined }),
    },
  });
  await started.promise;
  const run = h.activeRunsByTabId.get("tab-1")!;
  assert.equal(run.appendPromptReady, true);
  await run.appendPrompt!(createPromptInput({ modelPrompt: "原线程同轮补充" }), "owner-original");
  assert.deepEqual(sent, ["原线程同轮补充"]);
  activeConfigId = "another-profile";
  await assert.rejects(run.appendPrompt!(createPromptInput({ modelPrompt: "错误归属" }), "wrong-owner"), /归属已变化/u);
  assert.deepEqual(sent, ["原线程同轮补充"]);
  activeConfigId = "original-profile";
  assert.equal(run.messageTarget.some(m => m.id === "owner-original"), false);
  finish.resolve(); await running;
  assert.equal(run.appendPromptReady, false); assert.equal(run.appendPrompt, undefined);
});

test("only successful Vibe execution records the completion marker for tab restoration", async () => {
  const vibe = createInteractiveRuntimeHarness();
  await vibe.host.runPromptInteractive(createPromptInput(), createTarget());
  const vibeCompletion = vibe.persistedMessages.at(-1)?.messages.find((message) => message.vibeTaskCompleted);
  assert.equal(vibeCompletion?.role, "system");
  assert.deepEqual(vibe.completionNotificationEligibility, [true]);

  const loopSubtask = createInteractiveRuntimeHarness();
  await loopSubtask.host.runPromptInteractive(createPromptInput({ taskRole: "subtask", loopTaskId: "parent" }), createTarget());
  assert.equal(loopSubtask.persistedMessages.flatMap((entry) => entry.messages).some((message) => message.vibeTaskCompleted), false);

});

for (const activeDraft of [null, "local_display-draft"] as const) {
  test(`首轮在原生 ID 到达时同时接回原主任务和标签草稿 ${activeDraft ?? "空"}`, async (context) => {
    const source = "local_leader-seed";
    const { CodexInteractiveRunner } = require("../../interactive/codexRunner") as typeof import("../../interactive/codexRunner");
    context.mock.method(CodexInteractiveRunner.prototype, "runStreamed", async (_prompt: string, handlers: CodexStreamHandlers) => {
      if (activeDraft) harness.tabs.get("tab-1")!.sessionId = activeDraft;
      handlers.onThreadId("thread-default");
      handlers.onAssistantDelta("[final_answer] 完成", { codexFinalAnswer: true });
    });
    const target = createTarget({ sessionId: null });
    const bound: unknown[][] = [];
    const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
      resolveInteractiveSessionForResume: async (_cli, sessionId) => { assert.equal(sessionId, null); return sessionId; },
      bindOrdinaryLoopMainSession: (...args) => { bound.push(args); },
    } });
    await harness.host.runPromptInteractive(createPromptInput({ taskRole: "main", loopTaskId: "original" }), target, {
      loopMainDraftSessionId: source,
    });
    const expectedSources = activeDraft ? [activeDraft, source] : [source];
    assert.deepEqual(harness.migratedSessions, expectedSources.map(localSessionId => ({ cli: target.cli, localSessionId, targetSessionId: "thread-default" })));
    assert.deepEqual(bound, [["original", target.cli, source, "thread-default"]]);
  });
}

test("a failed local migration keeps the interactive transcript on the old session", async () => {
  const local = "local_uncommitted";
  const attempts: Array<{ source: string; target: string }> = [];
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onThreadId("thread-uncommitted");
      handlers.onAssistantDelta("[final_answer] 本地保留", { codexFinalAnswer: true });
    },
    runtimeDeps: {
      migrateLocalSessionToTargetSession: (_cli, source, target) => {
        attempts.push({ source, target });
        return false;
      },
    },
  });
  await harness.host.runPromptInteractive(createPromptInput(), createTarget({ sessionId: local }));
  assert.deepEqual(attempts, [{ source: local, target: "thread-uncommitted" }]);
  assert.deepEqual(harness.adoptedSessions, []);
  assert.equal(harness.persistedMessages.at(-1)?.sessionId, local);
  assert.ok(harness.persistedMessages.at(-1)?.messages.some((message) => message.content.includes("本地保留")));
});

test("Loop+ completion text receives the current subtask reply before messages are flushed", async () => {
  const reply = "[final_answer] 本轮子任务已执行完成";
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta(reply, { codexFinalAnswer: true });
    },
    runtimeDeps: {
      buildTaskRunCompletionText: (status, _duration, record, messages) => {
        assert.equal(status, "end");
        assert.ok(record && messages);
        assert.equal(harness.persistedMessages.some((item) => item.messages.some((message) => message.content === reply)), false);
        assert.equal(selectLoopPlusContinuationDetail(messages, record, {
          taskId: "parent", role: "subtask", round: 1, subtaskId: "child", attemptId: "child-1",
        }), reply);
        return "子任务执行结束，等待主任务验收。";
      },
    },
  });
  await harness.host.runPromptInteractive(createPromptInput({
    taskRole: "subtask", loopTaskId: "parent", loopRound: 1, loopSubtaskId: "child", loopAttemptId: "child-1",
  }), createTarget());
  assert.ok(harness.persistedMessages.at(-1)?.messages.some((message) => message.content === "子任务执行结束，等待主任务验收。"));
  assert.equal(harness.persistedMessages.flatMap((entry) => entry.messages).some((message) => message.vibeTaskCompleted), false);
});
test("交互子任务开始时群聊可读到当前 attempt，停止后移除运行证据", async () => {
  const entered = createDeferred();
  const finish = createDeferred();
  const starts: string[] = [];
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async () => { entered.resolve(); await finish.promise; },
    runtimeDeps: { onSubtaskRunStarted: taskId => {
      const active = harness.activeRunsByTabId.get("tab-1");
      assert.equal(active?.loopTaskId, taskId);
      assert.equal(active?.loopSubtaskId, "child");
      starts.push(active?.loopAttemptId ?? "");
    } },
  });
  const running = harness.host.runPromptInteractive(createPromptInput({
    taskRole: "subtask", loopTaskId: "parent", loopRound: 1, loopSubtaskId: "child", loopAttemptId: "repair-2",
  }), createTarget());
  try {
    await entered.promise;
    assert.deepEqual(starts, ["repair-2"]);
    harness.activeRunsByTabId.get("tab-1")!.stop();
    assert.equal(harness.activeRunsByTabId.has("tab-1"), false);
  } finally {
    finish.resolve();
    await running;
  }
  assert.deepEqual(harness.taskRecords.map(record => record.status), ["stopped"]);
});
test("a second tab stops and closes the previous same-session owner before continuing with a new cwd", async () => {
  const started = createDeferred();
  const finish = createDeferred();
  let attempt = 0;
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      attempt += 1;
      started.resolve();
      if (attempt === 1) {
        await finish.promise;
        handlers.onThreadId("stale-thread");
        handlers.onTaskListUpdate?.([{ text: "过期任务", done: true }]);
      }
      handlers.onAssistantDelta("[final_answer] 完成", { codexFinalAnswer: true });
    },
  });
  const first = harness.host.runPromptInteractive(createPromptInput(), createTarget(), { cwd: "/tmp/first-subtask" });
  await started.promise;
  try {
    await harness.host.runPromptInteractive(
      createPromptInput({ displayPrompt: "继续", modelPrompt: "继续" }),
      createTarget({ tabId: "tab-2" }), { cwd: "/tmp/next-subtask" },
    );
    assert.equal(harness.codexStopCalls, 1);
    assert.deepEqual(harness.closedTabs, ["tab-1"]);
    assert.equal(harness.codexRunnerCreateCalls, 2);
    assert.equal(harness.activeRunsByTabId.has("tab-1"), false);
    assert.equal(harness.activeRunsByTabId.has("tab-2"), false);
    assert.deepEqual(harness.taskRecords.map((record) => record.status), ["stopped", "end"]);
    assert.equal(harness.messagesBySession.get("session-1")?.filter((message) => message.role === "user").length, 2);
  } finally {
    finish.resolve();
    await first;
  }
  assert.deepEqual(harness.taskRecords.map((record) => record.status), ["stopped", "end"]);
  assert.equal(harness.processTitles.some((item) => item.sessionId === "stale-thread"), false);
  assert.equal(harness.panelMessages.some((item) => item.type === "taskListUpdate"), false);
});

test("asynchronous preparation cannot admit two runs for the same session", async () => {
  const preparation = createDeferred();
  const started = createDeferred();
  const finish = createDeferred();
  let attempt = 0;
  const harness = createInteractiveRuntimeHarness({
    runtimeDeps: { readRuntimeConfigFingerprint: async () => { await preparation.promise; return "identity"; } },
    codexRunBehavior: async (_prompt, handlers) => {
      attempt += 1;
      started.resolve();
      if (attempt === 1) {
        await finish.promise;
      }
      handlers.onAssistantDelta("[final_answer] 完成", { codexFinalAnswer: true });
    },
  });
  const first = harness.host.runPromptInteractive(createPromptInput(), createTarget());
  const second = harness.host.runPromptInteractive(createPromptInput(), createTarget({ tabId: "tab-2" }));
  preparation.resolve();
  await started.promise;
  assert.equal(harness.codexRunnerCreateCalls, 1);
  assert.equal(harness.activeRunsByTabId.has("tab-1"), false);
  assert.equal(harness.activeRunsByTabId.has("tab-2"), true);
  finish.resolve();
  await Promise.all([first, second]);
});

test("another session remains runnable while a subtask owns its session", async () => {
  const started = createDeferred();
  const finish = createDeferred();
  let attempt = 0;
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      attempt += 1;
      if (attempt === 1) {
        started.resolve();
        await finish.promise;
      }
      handlers.onAssistantDelta("[final_answer] 完成", { codexFinalAnswer: true });
    },
  });
  const first = harness.host.runPromptInteractive(createPromptInput(), createTarget());
  await started.promise;
  try {
    await harness.host.runPromptInteractive(createPromptInput(), createTarget({ tabId: "tab-2", sessionId: "session-2" }));
    assert.equal(harness.activeRunsByTabId.has("tab-1"), true);
    assert.equal(harness.taskRecords.length, 1);
  } finally {
    finish.resolve();
    await first;
  }
  assert.equal(harness.taskRecords.length, 2);
});

test("same-tab duplicate submission cannot interrupt its active turn", async () => {
  const started = createDeferred();
  const finish = createDeferred();
  const harness = createInteractiveRuntimeHarness({ codexRunBehavior: async (_prompt, handlers) => {
    started.resolve();
    await finish.promise;
    handlers.onAssistantDelta("[final_answer] 完成", { codexFinalAnswer: true });
  } });
  const first = harness.host.runPromptInteractive(createPromptInput(), createTarget());
  await started.promise;
  try {
    await assert.rejects(harness.host.runPromptInteractive(createPromptInput(), createTarget()), { code: "SESSION_RUN_ACTIVE" });
    assert.equal(harness.codexStopCalls, 0);
    assert.deepEqual(harness.closedTabs, []);
  } finally {
    finish.resolve();
    await first;
  }
});

test("a stopped Codex turn cannot register a late thread or task list over its replacement", async () => {
  const started = createDeferred();
  const finishOld = createDeferred();
  let attempt = 0;
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      attempt += 1;
      if (attempt === 1) {
        started.resolve();
        await finishOld.promise;
        handlers.onThreadId("stale-thread");
        handlers.onTaskListUpdate?.([{ text: "过期任务", done: true }]);
      } else {
        handlers.onAssistantDelta("[final_answer] 新任务完成", { codexFinalAnswer: true });
      }
    },
  });
  const oldRun = harness.host.runPromptInteractive(createPromptInput(), createTarget());
  await started.promise;
  harness.activeRunsByTabId.get("tab-1")!.stop();
  await harness.host.runPromptInteractive(createPromptInput(), createTarget());
  const mappingCount = harness.mappingUpserts.length;
  const eventCount = harness.runStatusEvents.length;
  finishOld.resolve();
  await oldRun;
  assert.equal(harness.mappingUpserts.length, mappingCount);
  assert.equal(harness.processTitles.some((item) => item.sessionId === "stale-thread"), false);
  assert.equal(harness.panelMessages.some((item) => item.type === "taskListUpdate"), false);
  assert.equal(harness.runStatusEvents.length, eventCount);
});

test("交互子任务的启动通知可以查到本次登记的执行者", async () => {
  const preparing = createDeferred();
  const resume = createDeferred();
  const registered: string[] = [];
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
    readRuntimeConfigFingerprint: async () => {
      preparing.resolve();
      await resume.promise;
      return "runtime-fingerprint";
    },
  } });
  const target = createTarget();
  const pending = harness.host.runPromptInteractive(createPromptInput({
    taskRole: "subtask", loopTaskId: "parent", loopSubtaskId: "worker", loopAttemptId: "lp1-worker",
  }), target, { onRunRegistered: () => {
    registered.push(harness.activeRunsByTabId.get(target.tabId)!.loopAttemptId!);
  } });
  await preparing.promise;
  assert.deepEqual(registered, []);
  resume.resolve();
  await pending;
  assert.deepEqual(registered, ["lp1-worker"]);
});

test("an aborted Loop question does not start after asynchronous runtime preparation", async () => {
  const preparation = createDeferred();
  const preparing = createDeferred();
  let aborted = false;
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
    readRuntimeConfigFingerprint: async () => {
      preparing.resolve();
      await preparation.promise;
      return "runtime-fingerprint";
    },
  } });
  const stages: string[] = [];
  const pending = harness.host.runPromptInteractive(
    createPromptInput({ loopAsk: true, onLoopPlusInteractiveStage: stage => stages.push(stage) }), createTarget(), { isAborted: () => aborted },
  );
  await preparing.promise;
  assert.equal(harness.activeRunsByTabId.size, 0);
  aborted = true;
  preparation.resolve();
  await pending;
  assert.deepEqual(stages, ["take-over-target", "read-config"]);
  assert.deepEqual(harness.codexPrompts, []);
  assert.deepEqual(harness.runStatusEvents, []);
  assert.equal(harness.activeRunsByTabId.size, 0);
});

test("interactive preparation cannot start a closed, replaced or rebound target", async () => {
  for (const change of ["closed", "object", "cli", "session", "mapped-session", "workspace"] as const) {
    const preparing = createDeferred();
    const release = createDeferred();
    let workspace = "original";
    const h = createInteractiveRuntimeHarness({ runtimeDeps: {
      getWorkspaceKey: () => workspace,
      readRuntimeConfigFingerprint: async () => { preparing.resolve(); await release.promise; return "identity"; },
    } });
    const pending = h.host.runPromptInteractive(createPromptInput(), createTarget());
    await preparing.promise;
    const tab = h.tabs.get("tab-1")!;
    if (change === "closed") h.tabs.delete(tab.id);
    if (change === "object") h.tabs.set(tab.id, { ...tab });
    if (change === "cli") tab.cli = "claude";
    if (change === "session") tab.sessionId = "another";
    if (change === "mapped-session") tab.sessionIdByCli.codex = "another";
    if (change === "workspace") workspace = "changed";
    release.resolve();
    await pending;
    assert.equal(h.codexRunnerCreateCalls, 0, change);
    assert.deepEqual(h.runStatusEvents, [], change);
  }
});

test("Loop+ recovery rechecks its original binding and send lease after async preparation", async () => {
  for (const change of ["closed", "object", "cli", "session", "mapped-session", "stopped", "owned"] as const) {
    const preparing = createDeferred();
    const release = createDeferred();
    let allowed = true;
    const h = createInteractiveRuntimeHarness({ runtimeDeps: {
      resolveInteractiveMappedId: () => "original-thread",
      readRuntimeConfigFingerprint: async () => { preparing.resolve(); await release.promise; return "identity"; },
    }, codexRunBehavior: async (_prompt, handlers) => {
      if (!handlers.loopPlusMain?.recovery?.canSend()) {
        throw Object.assign(new Error("recovery denied"), { code: "SESSION_RUN_ACTIVE" });
      }
    } });
    const input = createPromptInput({
      taskRole: "main", loopTaskId: "loop-task",
      loopPlusMainRuntime: {
        onUnexpectedExit: () => undefined,
        recovery: { target: createTarget(), nativeSessionId: "original-thread", canSend: () => allowed },
      },
    });
    const pending = h.host.runPromptInteractive(input, createTarget());
    await preparing.promise;
    const tab = h.tabs.get("tab-1")!;
    if (change === "closed") h.tabs.delete(tab.id);
    if (change === "object") h.tabs.set(tab.id, { ...tab });
    if (change === "cli") tab.cli = "claude";
    if (change === "session") tab.sessionId = "another";
    if (change === "mapped-session") tab.sessionIdByCli.codex = "another";
    if (change === "stopped") allowed = false;
    if (change === "owned") h.activeRunsByTabId.set(tab.id, { runId: "replacement", tabId: tab.id,
      cli: "codex", sessionId: "session-1", stopped: false } as InteractiveTabRun);
    release.resolve();
    if (change === "owned") await assert.rejects(pending, { code: "SESSION_RUN_ACTIVE" });
    else await pending;
    assert.equal(h.codexRunnerCreateCalls, change === "stopped" ? 1 : 0, change);
    assert.deepEqual(h.runStatusEvents, [], change);
  }
});

test("Loop+ recovery checks the lease immediately before send and never uses hidden retry", async () => {
  let allowed = true;
  let sends = 0;
  const h = createInteractiveRuntimeHarness({ runtimeDeps: {
    resolveInteractiveMappedId: () => "original-thread",
  }, codexRunBehavior: async (_prompt, handlers) => {
    const recovery = handlers.loopPlusMain?.recovery;
    if (!recovery?.canSend()) throw new Error("recovery-denied");
    sends += 1;
    recovery.afterSend();
    throw new (require("../../interactive/codexRunner").CodexUnexpectedTurnExitError)("unexpected exit", "original-thread");
  } });
  const input = createPromptInput({ taskRole: "main", loopTaskId: "loop-task", loopPlusMainRuntime: {
    onUnexpectedExit: () => undefined,
    recovery: { target: createTarget(), nativeSessionId: "original-thread", canSend: () => allowed },
  } });
  allowed = false;
  await h.host.runPromptInteractive(input, createTarget());
  assert.equal(sends, 0);
  assert.deepEqual(h.runStatusEvents, []);
});

test("Loop+ interruption callback accepts only a typed unexpected exit from the current Codex call", async () => {
  const unexpected = require("../../interactive/codexRunner").CodexUnexpectedTurnExitError;
  for (const outcome of ["natural", "stopped"] as const) {
    const exits: string[] = [];
    const h = createInteractiveRuntimeHarness({ runtimeDeps: {
      resolveInteractiveMappedId: () => "original-thread",
    }, codexRunBehavior: async (_prompt, handlers) => {
      if (outcome === "natural") throw new unexpected("closed", "original-thread");
      handlers.onTrace("stopped");
      handlers.onAssistantDelta("[final_answer] normal completion", { codexFinalAnswer: true });
    } });
    const input = createPromptInput({ taskRole: "main", loopTaskId: "loop-task", loopPlusMainRuntime: {
      onUnexpectedExit: (threadId) => exits.push(threadId),
    } });
    if (outcome === "natural") await assert.rejects(h.host.runPromptInteractive(input, createTarget()));
    else await h.host.runPromptInteractive(input, createTarget());
    assert.deepEqual(exits, outcome === "natural" ? ["original-thread"] : []);
  }
});

test("interactive main reports only its completed final assistant as a Loop+ handoff", async () => {
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: productionConclusionDeps,
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta('{"status":"completed"}', { codexFinalAnswer: true });
    } });
  const handoffs: unknown[] = [];
  await harness.host.runPromptInteractive(createPromptInput({ taskRole: "main", loopTaskId: "task-bound",
    loopRound: 7, loopAttemptId: "attempt-bound", loopPlusFinalAssistantHandoff: (handoff) => handoffs.push(handoff) }), createTarget());
  assert.equal(handoffs.length, 1);
  assert.deepEqual(handoffs[0], {
    runId: harness.taskRecords[0].id,
    sessionId: "session-1",
    taskId: "task-bound",
    round: 7,
    role: "main",
    attemptId: "attempt-bound",
    content: '{"status":"completed"}',
  });
});

test("interactive assistant bubbles signal Loop+ startup for normal and thinking output", async () => {
  const replies: string[] = [];
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta("先做分析。", { kind: "thinking" });
      handlers.onAssistantDelta("已经开始处理。", { codexFinalAnswer: true });
    },
  });
  await harness.host.runPromptInteractive(createPromptInput({
    taskRole: "subtask",
    loopTaskId: "task-output",
    loopSubtaskId: "child-output",
    onLoopPlusAssistantReply: (content) => replies.push(content),
  }), createTarget());
  assert.deepEqual(replies, ["先做分析。", "已经开始处理。"]);
});

test("Vibe responds to a failed rule read once within the current invocation", async (context) => {
  const root = path.resolve(__dirname, "../../..");
  assert.ok(configurePromptRuleIndex(root, "indexed"));
  context.after(() => { configurePromptRuleIndex(root, "full"); });
  const inputs: string[] = [];
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: productionConclusionDeps,
    codexRunBehavior: async (prompt, handlers) => {
      inputs.push(prompt);
      const marker = prompt.match(/RULES_UNREADABLE:[a-f0-9]{16}/)?.[0];
      if (inputs.length === 1) assert.ok(marker);
      else assert.equal(marker, undefined);
      handlers.onAssistantDelta(marker ?? "[final_answer] 已完成", { codexFinalAnswer: true });
    } });
  await harness.host.runPromptInteractive(createPromptInput(), createTarget());
  assert.equal(inputs.length, 2);
  assert.match(inputs[1], /本轮规则正文已附/);
  assert.match(inputs[1], /run interactive task/);
  assert.equal(harness.taskRecords.length, 1);
});

test("same interactive main call hands its terminal to Loop+ validation without projection or retry", { timeout: 5000 }, async () => {
  const terminal = JSON.stringify({ status: "completed", answerConclusion: "same call",
    progressEstimate: { delivered: 1, implementation: 0, verification: 0, rework: 0 },
    finalSummary: "first-pass validation", acceptance: { passed: true, checks: loopPlusAcceptanceChecksFixture() },
    requirementCoverage: [{ name: "scope", passed: true }] });
  let calls = 0;
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: productionConclusionDeps,
    codexRunBehavior: async (_prompt, handlers) => {
      calls++;
      handlers.onAssistantDelta(terminal, { codexFinalAnswer: true });
    } });
  let taskId = "";
  const fixture = createLoopPlusRuntimeFixture({ readRuns: () => harness.taskRecords, runPromptOverride: async (input, options) => {
    taskId = input.loopTaskId!;
    await harness.host.runPromptInteractive(input, { tabId: options!.targetTabId!, cli: "codex", sessionId: "session" });
  } });
  try {
    assert.equal(await fixture.adapter.runEventDriven({ displayPrompt: "validate the completed work", modelPrompt: "validate the completed work",
      contextTags: [] }, { schedulingMode: "event_driven" }, fixture.target), true);
    assert.equal(calls, 1);
    assert.equal(harness.taskRecords[0]?.status, "end");
    assert.equal(fixture.readTask(taskId)?.status, "completed");
    assert.equal(fixture.getMessages(fixture.target.tabId).some((message) => message.role === "assistant"), false);
    assert.ok(fixture.logs.some((entry) => entry.event === "loop-plus-invocation-diagnostic"
      && (entry.detail as { code?: string }).code === "authoritative-handoff-used"));
  } finally {
    fixture.dispose();
  }
});

test("interactive Loop+ refuses a native final marker when a later assistant message is selected", async () => {
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: productionConclusionDeps,
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta('{"status":"completed"}', { codexFinalAnswer: true, assistantItemId: "final-item" });
      handlers.onAssistantDelta("ordinary later message", { assistantItemId: "later-item" });
    } });
  const handoffs: unknown[] = [];
  await harness.host.runPromptInteractive(createPromptInput({ taskRole: "main", loopTaskId: "task-bound",
    loopRound: 7, loopAttemptId: "attempt-bound", loopPlusFinalAssistantHandoff: (handoff) => handoffs.push(handoff) }), createTarget());
  assert.deepEqual(handoffs, []);
});

test("original Codex session admission does not commit after a preparation-time rebind or new owner", async () => {
  for (const drift of ["rebind", "occupied"] as const) {
    const preparing = createDeferred();
    const prepared = createDeferred();
    let commits = 0;
    const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
      readRuntimeConfigFingerprint: async () => { preparing.resolve(); await prepared.promise; return "leased-identity"; },
    } });
    const target = createTarget();
    const run = harness.host.runPromptInteractive(createPromptInput(), target, { requireOriginalSession: true,
      prepareOriginalSession: {
        configId: "config-main",
        codexConfigEvidence: originalCodexEvidence,
        isConfigCurrent: () => true,
        prepare: () => ({ ...createPromptInput(), commit: () => { commits += 1; }, afterSend: () => undefined }),
      },
    });
    const settled = drift === "occupied" ? assert.rejects(run, { code: "SESSION_RUN_ACTIVE" }) : run;
    await preparing.promise;
    if (drift === "rebind") harness.tabs.get(target.tabId)!.sessionIdByCli.codex = "different-session";
    else harness.activeRunsByTabId.set("other-tab", { runId: "other-run", tabId: "other-tab", cli: target.cli,
      sessionId: target.sessionId, startedAt: Date.now(), prompt: "Other task", stop: () => assert.fail("must not preempt"),
      messageTarget: [], stopped: false });
    prepared.resolve();
    await settled;
    assert.equal(commits, 0);
    assert.equal(harness.codexRunnerCreateCalls, 0);
    assert.deepEqual(harness.preparedLabels, []);
    assert.deepEqual(harness.taskRecords, []);
    assert.deepEqual(harness.runStatusEvents, []);
  }
});

test("original Codex turn rejects a different local profile before fingerprint capture or at commit", async (context) => {
  const { CodexInteractiveRunner } = require("../../interactive/codexRunner") as typeof import("../../interactive/codexRunner");
  for (const phase of ["capture", "commit"] as const) {
    let configId = phase === "capture" ? "other-profile" : "original-profile";
    const fingerprints: Array<string | null> = [];
    const sent: string[] = [];
    let commits = 0;
    const runner = context.mock.method(CodexInteractiveRunner.prototype, "runStreamed", async (_prompt: string,
      _handlers: CodexStreamHandlers, _observer: unknown, original: OriginalCodexThreadTurn) => {
      assert.equal(original.threadId, "original-thread");
      assert.equal(original.codexConfigEvidence, originalCodexEvidence);
      const prepared = await original.preparePrompt();
      configId = "other-profile";
      prepared.commit();
      sent.push(prepared.prompt);
    });
    const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
      getActiveConfigIdForCli: () => "ordinary-profile",
      resolveInteractiveMappedId: () => "original-thread",
      readRuntimeConfigFingerprint: async (_cli, id, _cwd, evidence) => {
        assert.equal(evidence, originalCodexEvidence);
        fingerprints.push(id);
        return "original-fingerprint";
      },
    } });
    await assert.rejects(harness.host.runPromptInteractive(createPromptInput(), createTarget(), {
      requireOriginalSession: true,
      prepareOriginalSession: {
        configId: "original-profile",
        codexConfigEvidence: originalCodexEvidence,
        isConfigCurrent: () => configId === "original-profile",
        prepare: () => ({ ...createPromptInput(), commit: () => { commits += 1; }, afterSend: () => undefined }),
      },
    }), /原配置已变化|原会话、标签或配置已变化/u);
    assert.equal(runner.mock.callCount(), phase === "capture" ? 0 : 1);
    assert.deepEqual(fingerprints, phase === "capture" ? [] : ["original-profile"]);
    assert.deepEqual(sent, []);
    assert.equal(commits, 0);
    assert.deepEqual(harness.taskRecords, []);
    assert.deepEqual(harness.runStatusEvents, []);
    runner.mock.restore();
  }
});

test("original Codex turn sends the committed prompt even when start notifications fail", async (context) => {
  const { CodexInteractiveRunner } = require("../../interactive/codexRunner") as typeof import("../../interactive/codexRunner");
  const sent: string[] = [];
  let notificationReached = false;
  context.mock.method(CodexInteractiveRunner.prototype, "runStreamed", async (_prompt: string, handlers: CodexStreamHandlers,
    _observer: unknown, original: OriginalCodexThreadTurn) => {
    const prepared = await original.preparePrompt();
    prepared.commit();
    sent.push(prepared.prompt);
    prepared.afterSend();
    handlers.onAssistantDelta("[final_answer] finished", { codexFinalAnswer: true });
  });
  const h = createInteractiveRuntimeHarness({ runtimeDeps: {
    preparePendingLabel: () => { throw new Error("label notification failed"); },
    resolveInteractiveMappedId: () => "original-thread",
    readRuntimeConfigFingerprint: async () => "original-fingerprint",
  } });
  let commits = 0;
  const input = createPromptInput();
  await h.host.runPromptInteractive(input, createTarget(), {
    requireOriginalSession: true,
    prepareOriginalSession: {
      configId: "config-main",
      codexConfigEvidence: originalCodexEvidence,
      isConfigCurrent: () => true,
      prepare: () => ({
        displayPrompt: "committed display", modelPrompt: "committed first turn",
        commit: () => { commits += 1; assert.equal(sent.length, 0); },
        afterSend: () => { notificationReached = sent.length === 1; throw new Error("resume notification failed"); },
      }),
    },
  });
  assert.equal(commits, 1);
  assert.equal(notificationReached, true);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /committed first turn/u);
  assert.equal(h.runStatusEvents.at(-1)?.status, "end");
  assert.equal(h.activeRunsByTabId.size, 0);
});

test("a replaced Claude tab cannot publish late session or task-list updates", async () => {
  const started = createDeferred();
  const finish = createDeferred();
  let attempt = 0;
  const h = createInteractiveRuntimeHarness({ claudeRunBehavior: async (_prompt, handlers) => {
    attempt += 1;
    if (attempt === 1) {
      started.resolve();
      await finish.promise;
      handlers.onSessionId("stale-claude-session");
      handlers.onTaskListUpdate?.([{ text: "旧任务", done: true }]);
    } else {
      handlers.onAssistantDelta("[final_answer] 完成");
    }
  } });
  const first = h.host.runPromptInteractive(createPromptInput(), createTarget({ cli: "claude" }));
  await started.promise;
  try {
    await h.host.runPromptInteractive(createPromptInput(), createTarget({ cli: "claude", tabId: "tab-2" }));
    assert.equal(h.claudeStopCalls, 1);
    assert.deepEqual(h.closedTabs, ["tab-1"]);
  } finally {
    finish.resolve();
    await first;
  }
  assert.deepEqual(h.taskRecords.map((record) => record.status), ["stopped", "end"]);
  assert.equal(h.processTitles.some((item) => item.sessionId === "stale-claude-session"), false);
  assert.equal(h.panelMessages.some((item) => item.type === "taskListUpdate"), false);
});

test("Claude delegation keeps its draft unbound when persistence comes before native session notification", async context => {
  Reflect.apply(context.mock.timers.enable, context.mock.timers, [{ apis: ["setTimeout"] }]);
  const nativeSessionId = "native-claude-child";
  const target = createTarget({ cli: "claude", sessionId: null });
  const final = context.mock.fn<NonNullable<PromptRunInput["onVibeFinal"]>>();
  const persist = context.mock.fn<PromptInteractiveRuntimeDeps["persistMessagesForTab"]>((cli, sessionId, tabId) => {
    if (!sessionId) {
      const tab = h.tabs.get(tabId)!;
      tab.sessionId = "local_child-draft";
      tab.sessionIdByCli[cli] = tab.sessionId;
    }
  });
  const h = createInteractiveRuntimeHarness({ runtimeDeps: {
    getWorkspaceKey: () => "test-workspace",
    readSharedConfigSelection: async () => ({ ready: true, configId: "config-main", revision: "claude-revision" }),
    persistMessagesForTab: persist,
    adoptSessionId: (cli, sessionId, tabId) => {
      const tab = h.tabs.get(tabId!)!;
      tab.sessionId = sessionId;
      tab.sessionIdByCli[cli] = sessionId;
    },
  } });
  context.mock.method(ClaudeInteractiveRunner.prototype, "prepareVibeChildSession", async () => ({
    sessionId: nativeSessionId, model: "claude-sonnet-4-6", thinkingMode: "high",
  }));
  let tabSessionBeforeCallback: string | null | undefined;
  context.mock.method(ClaudeInteractiveRunner.prototype, "runStreamed", async (_prompt: string, handlers: ClaudeStreamHandlers) => {
    handlers.onPromptSent?.();
    context.mock.timers.tick(200);
    tabSessionBeforeCallback = h.tabs.get(target.tabId)?.sessionId;
    handlers.onSessionId(nativeSessionId);
    handlers.onAssistantDelta("[final_answer] 委派完成");
    handlers.onEvent?.({ type: "result", subtype: "success", is_error: false });
  });
  const releaseStarted = createDeferred();
  const released = createDeferred();
  context.mock.method(ClaudeInteractiveRunner.prototype, "disposeAndWait", async () => {
    releaseStarted.resolve();
    await released.promise;
  });
  const verifyBeforeSend = context.mock.fn<NonNullable<PromptRunInput["vibeChild"]>["verifyBeforeSend"]>(async () => undefined);
  const running = h.host.runPromptInteractive(createPromptInput({
    onVibeFinal: final,
    thinkingModeOverride: "high",
    vibeChild: {
      workspaceKey: "test-workspace", configId: "config-main", permission: "read",
      boundary: { kind: "read-only" }, requiresSessionVerification: true,
      recheckGrant: async () => undefined, verifyBeforeSend,
      onStarted: () => undefined, onWaitingUser: () => undefined,
    },
  }), target);

  try {
    assert.equal(await Promise.race([releaseStarted.promise.then(() => "draining"), running.then(() => "finished")]), "draining");
  } finally {
    released.resolve();
  }
  await running;

  assert.equal(verifyBeforeSend.mock.calls[0]?.arguments[0]?.nativeSessionId, nativeSessionId);
  assert.equal(final.mock.calls[0]?.arguments[0].sessionId, nativeSessionId);
  assert.equal(final.mock.calls[0]?.arguments[0].status, "end");
  assert.equal(tabSessionBeforeCallback, null);
  assert.equal(h.tabs.get(target.tabId)?.sessionIdByCli.claude, nativeSessionId);
  assert.deepEqual(persist.mock.calls.map(call => call.arguments[1]), [nativeSessionId]);
  assert.equal(h.taskRecords[0]?.status, "end");
  assert.deepEqual(h.completionNotificationEligibility, [false]);
});

test("Claude 子轮停止后仍将原生释放失败交给受信执行器", { timeout: 2000 }, async context => {
  const started = createDeferred();
  const interrupted = createDeferred();
  const target = createTarget({ cli: "claude", sessionId: null });
  const nativeSessionId = "native-claude-stopped-child";
  const h = createInteractiveRuntimeHarness({ runtimeDeps: {
    getWorkspaceKey: () => "test-workspace",
    readSharedConfigSelection: async () => ({ ready: true, configId: "config-main", revision: "claude-revision" }),
    adoptSessionId: (cli, sessionId, tabId) => {
      const tab = h.tabs.get(tabId!)!;
      tab.sessionId = sessionId;
      tab.sessionIdByCli[cli] = sessionId;
    },
  } });
  context.mock.method(ClaudeInteractiveRunner.prototype, "prepareVibeChildSession", async () => ({
    sessionId: nativeSessionId, model: "claude-sonnet-4-6", thinkingMode: "high",
  }));
  context.mock.method(ClaudeInteractiveRunner.prototype, "runStreamed", async (_prompt: string, handlers: ClaudeStreamHandlers) => {
    handlers.onSessionId(nativeSessionId);
    handlers.onPromptSent?.();
    await interrupted.promise;
  });
  context.mock.method(ClaudeInteractiveRunner.prototype, "stopAndRebuild", interrupted.resolve);
  context.mock.method(ClaudeInteractiveRunner.prototype, "disposeAndWait", async () => { throw new Error("退出未确认"); });
  const running = h.host.runPromptInteractive(createPromptInput({
    thinkingModeOverride: "high",
    vibeChild: {
      workspaceKey: "test-workspace", configId: "config-main", permission: "read",
      boundary: { kind: "read-only" }, requiresSessionVerification: true,
      recheckGrant: async () => undefined, verifyBeforeSend: async () => undefined,
      onStarted: started.resolve, onWaitingUser: () => undefined,
    },
  }), target);
  assert.equal(await Promise.race([started.promise.then(() => "started"), running.then(() => "finished")]), "started");
  h.activeRunsByTabId.get(target.tabId)?.stop();
  await assert.rejects(running, { code: "CHILD_RELEASE_FAILED" });
  assert.equal(h.activeRunsByTabId.has(target.tabId), false);
});

test("the interactive host passes the verified native identity through creation and registration", async () => {
  for (const cli of ["codex", "claude"] as const) {
    const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
      readRuntimeConfigFingerprint: async (requestedCli, configId, cwd) => {
        assert.equal(requestedCli, cli);
        assert.equal(configId, "config-main");
        assert.equal(cwd, process.cwd());
        return "native-config-and-auth-fingerprint";
      },
    } });
    await harness.host.runPromptInteractive(createPromptInput(), createTarget({ cli }));
    assert.ok(harness.runnerFingerprints.length >= 2);
    assert.ok(harness.runnerFingerprints.every((fingerprint) => fingerprint === "native-config-and-auth-fingerprint"));
  }
});

test("host uses execution cwd for ordinary and Loop turns, reuses semantic identity and replaces on real changes", async () => {
  await withCodexIdentityFixture(async (f) => {
    const { InteractiveRunnerManager } = require("../../interactive/manager") as typeof import("../../interactive/manager");
    const manager = new InteractiveRunnerManager();
    const runners: CodexInteractiveRunner[] = [];
    const getRunner = manager.getOrCreateCodexRunner.bind(manager);
    manager.getOrCreateCodexRunner = (input) => {
      const runner = getRunner(input);
      runners.push(runner);
      runner.runStreamed = async (_prompt, handlers) => {
        await f.trust(f.a);
        handlers.onThreadId("synthetic-thread");
        handlers.onAssistantDelta("[final_answer] completed", { codexFinalAnswer: true });
      };
      return runner;
    };
    const requestedCwds: Array<string | undefined> = [];
    const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
      getInteractiveRunnerManager: () => manager,
      resolveInteractiveMappedId: () => "synthetic-thread",
      resolveWorkspaceCwd: () => f.b,
      readRuntimeConfigFingerprint: async (cli, configId, cwd) => {
        requestedCwds.push(cwd);
        return f.fingerprint(cli, configId, cwd);
      },
    } });
    try {
      await harness.host.runPromptInteractive(createPromptInput(), createTarget(), { cwd: f.a });
      await f.trust(f.b);
      await harness.host.runPromptInteractive(createPromptInput({ loopTaskId: "synthetic-loop" }), createTarget(), { cwd: f.a });
      assert.equal(runners[1], runners[0]);
      await f.writeConfig('approval_policy="never"\n');
      await harness.host.runPromptInteractive(createPromptInput(), createTarget(), { cwd: f.a });
      assert.notEqual(runners[2], runners[0]);
      assert.deepEqual(requestedCwds, [f.a, f.a, f.a]);
      assert.equal(harness.runStatusEvents.filter((event) => event.status === "end").length, 3);
    } finally {
      manager.disposeAll();
    }
  });
});

function createPiCompactionFixture(context: TestContext, isolated = false) {
  const directory = mkdtempSync(path.join(tmpdir(), "pi-vibe-compact-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const sessionPath = path.join(directory, "native.jsonl");
  const cwd = isolated ? directory : process.cwd();
  writeFileSync(sessionPath, JSON.stringify({ type: "session", cwd, id: "session-1" }) + "\n");
  return { directory, sessionPath, cwd, fixture: createVibeCompactionQueueFixture("pi", sessionPath, isolated ? "loop" : "vibe") };
}

test("Pi keeps its first partition across native adoption, a Vibe continuation and an ordinary prompt", async (context) => {
  const home = mkdtempSync(path.join(tmpdir(), "pi-first-partition-"));
  context.after(() => rmSync(home, { recursive: true, force: true }));
  context.mock.method(require("node:os"), "homedir", () => home);
  Reflect.apply(context.mock.timers.enable, context.mock.timers, [{ apis: ["setTimeout"] }]);
  const cwd = path.join(home, "workspace");
  mkdirSync(cwd);
  const tabId = "tab-1";
  const localId = "local_pi-draft";
  const nativeId = "native-pi-session";
  const original: ChatMessage = { id: "original-pi-prompt", role: "user", content: "Delegate once", createdAt: 123 };
  let draft = [original];
  const meta: SessionMetaStore = {};
  const launches: Array<Parameters<InteractiveRunnerManager["getOrCreatePiRunner"]>[0]> = [];
  let nativeFile: string;
  let listener: ((event: object) => void) | undefined;
  let turn = 0;
  const state = () => ({ sessionId: nativeId, sessionFile: nativeFile });
  const runner = {
    status: { kind: "new" },
    async start() {
      context.mock.timers.tick(200);
      assert.equal(h.activeRunsByTabId.get(tabId)?.sessionId, localId);
      const args = launches[0].args ?? [];
      const sessionDir = args[args.indexOf("--session-dir") + 1];
      assert.ok(sessionDir);
      mkdirSync(sessionDir, { recursive: true });
      nativeFile = path.join(sessionDir, "first.jsonl");
      writeFileSync(nativeFile, JSON.stringify({ type: "session", cwd: realpathSync(cwd), id: nativeId }) + "\n");
      this.status.kind = "ready";
      return state();
    },
    getState: async () => state(),
    getAvailableModels: async () => [],
    getContextUsage: async () => null,
    setAutoCompaction: async () => undefined,
    onEvent(fn: typeof listener) { listener = fn; return () => { listener = undefined; }; },
    async prompt() {
      listener?.({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `[final_answer] Reply ${++turn}` } });
      return { disposition: "started" };
    },
  };
  const adopt = (sessionId: string) => {
    const entry = h.activeRunsByTabId.get(tabId)!;
    if (!entry.sessionId) draft = entry.messageTarget;
    const tab = h.tabs.get(tabId)!;
    tab.sessionId = sessionId;
    tab.sessionIdByCli.pi = sessionId;
    const messages = [...(h.messagesBySession.get(sessionId) ?? []), ...draft];
    h.messagesBySession.set(sessionId, messages);
    draft = [];
    entry.sessionId = sessionId;
    entry.messageTarget = messages;
  };
  const h = createInteractiveRuntimeHarness({ runtimeDeps: {
    getPiProfileForRun: async () => resolvePiProfileConfig(JSON.stringify({ schemaVersion: 2, agentDir: home }), { homeDir: home }),
    resolveWorkspaceCwd: () => cwd,
    getPendingSessionDraft: () => ({ messages: draft }),
    persistMessagesForTab: (_cli, sessionId, _tabId, messages) => {
      if (!sessionId) { draft = messages; adopt(localId); }
      else h.messagesBySession.set(sessionId, cloneMessages(messages));
    },
    migrateLocalSessionToTargetSession: (_cli, from, to, options) => {
      assert.equal(from, localId);
      assert.equal(to, nativeId);
      const messages = cloneMessages(options?.sourceMessages ?? h.messagesBySession.get(from) ?? []);
      h.messagesBySession.set(to, messages);
      const entry = h.activeRunsByTabId.get(tabId)!;
      if (entry.sessionId === from) Object.assign(entry, { sessionId: to, messageTarget: messages });
      return true;
    },
    adoptSessionId: (_cli, id) => adopt(id),
    resolveInteractiveMappedId: (_cli, id) => getPiMappedSessionFile(meta, id),
    resolvePiConversationId: (id) => getPiMappedConversationId(meta, id),
    upsertInteractiveMapping: (cli, id, file, options) => { upsertMapping(meta, cli, id, file, options); },
    getInteractiveRunnerManager: () => ({
      waitForPendingDisposal: async () => undefined,
      getOrCreatePiRunner: (options: typeof launches[number]) => { launches.push(options); return runner; },
      hasPiRunner: () => true,
      detachRunner: () => undefined,
      setRunner: () => undefined,
    } as unknown as InteractiveRunnerManager),
  } });
  const target = createTarget({ cli: "pi", tabId, sessionId: null });
  await h.host.runPromptInteractive(createPromptInput({ preloadedUserMessageId: original.id }), target);
  assert.notEqual(getPiMappedConversationId(meta, nativeId), nativeId);
  assert.equal(getPiMappedSessionFile(meta, nativeId), nativeFile!);
  assert.equal(h.messagesBySession.get(nativeId)?.filter((message) => message.id === original.id).length, 1);
  const bound = { ...target, sessionId: nativeId };
  const continuation = createPromptInput({ vibeContinuation: { sessionId: nativeId, configId: "config-main" } });
  await h.host.runPromptInteractive(continuation, bound, { requireOriginalSession: true });
  await h.host.runPromptInteractive(createPromptInput(), bound);
  assert.deepEqual(launches.map(({ sessionPath }) => sessionPath), [null, nativeFile!, nativeFile!]);
  assert.deepEqual(launches.slice(1).map(({ args }) => args), [launches[0].args, launches[0].args]);
  assert.equal(h.messagesBySession.get(nativeId)?.filter((message) => message.id === original.id).length, 1);
  assert.deepEqual(h.messagesBySession.get(nativeId)?.filter((message) => message.role === "assistant")
    .map(({ content }) => content), ["[final_answer] Reply 1", "[final_answer] Reply 2", "[final_answer] Reply 3"]);

  upsertMapping(meta, "pi", nativeId, path.join(home, "other-workspace", "other.jsonl"));
  await assert.rejects(h.host.runPromptInteractive(continuation, bound, { requireOriginalSession: true }), /无法续接原 Pi 会话/);
  assert.equal(launches.length, 3);
});

test("Pi delegation starts on the verified child session's native agent event and returns its final answer", async t => {
  for (const scenario of ["verified Pi child", "missing Pi boundary", "stopped before session adoption"] as const) await t.test(scenario, async context => {
    const cwd = mkdtempSync(path.join(tmpdir(), "pi-vibe-child-"));
    context.after(() => rmSync(cwd, { force: true, recursive: true }));
    context.mock.method(require("node:os"), "homedir", () => cwd);
    const boundary = { kind: "read-only" as const };
    const model = { provider: "fixture", id: "model" };
    const state = { sessionId: "pi-child-native", sessionFile: path.join(cwd, "child.jsonl"), model, thinkingLevel: "max",
      isStreaming: true, pendingMessageCount: 0 };
    const phases: string[] = [];
    const disposedRunners: string[] = [];
    const target = createTarget({ cli: "pi", sessionId: null });
    const startupRunner = createDeferred();
    const releaseRunner = createDeferred();
    const streamStarted = createDeferred();
    const finishPrompt = createDeferred();
    const deliveries: [string, string][] = [];
    let appender: VibeChildNativeAppender | undefined;
    let startupRunnerId: string | null = null;
    let emit: ((event: object) => void) | undefined;
    const runner = {
      status: { kind: "new" },
      async start() {
        if (scenario === "stopped before session adoption") h.activeRunsByTabId.get(target.tabId)?.stop();
        this.status.kind = "ready";
        return state;
      },
      getState: async () => state,
      getAvailableModels: async () => [model],
      getAvailableThinkingLevels: async () => ["max"],
      getContextUsage: async () => null,
      getVibeDelegationReadOnlyBoundary: async () => scenario === "missing Pi boundary" ? undefined : boundary,
      setAutoCompaction: async (enabled: boolean) => { assert.equal(enabled, false); },
      abort: async () => undefined,
      steer: async (prompt: string) => { deliveries.push(["steer", prompt]); },
      followUp: async (prompt: string) => { deliveries.push(["follow_up", prompt]); },
      onEvent(listener: typeof emit) { emit = listener; return () => { emit = undefined; }; },
      async prompt() {
        phases.push("prompt");
        emit?.({ type: "agent_start" });
        streamStarted.resolve();
        await finishPrompt.promise;
        emit?.({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "复核完成" } });
        emit?.({ type: "agent_end" });
        return { disposition: "started" };
      },
    };
    const h = createInteractiveRuntimeHarness({ runtimeDeps: {
      resolveWorkspaceCwd: () => cwd,
      getWorkspaceKey: () => "workspace",
      readSharedConfigSelection: async () => ({ ready: true, configId: "config-main", revision: "pi-revision" }),
      getPiProfileForRun: async () => ({ agentDir: cwd, sessionDir: cwd }),
      resolvePiDelegationLaunch: () => "/fixture/pi",
      adoptSessionId: (cli, sessionId, tabId) => {
        assert.ok(tabId);
        const tab = h.tabs.get(tabId)!;
        const draft = h.activeRunsByTabId.get(tabId)?.messageTarget;
        if (draft) h.messagesBySession.set(sessionId, cloneMessages(draft));
        tab.sessionId = sessionId;
        tab.sessionIdByCli[cli] = sessionId;
      },
      getInteractiveRunnerManager: () => ({
        waitForPendingDisposal: async (_cli: string, id: string) => {
          if (scenario === "stopped before session adoption" && id === startupRunnerId && disposedRunners.includes(id)) {
            startupRunner.resolve();
            await releaseRunner.promise;
          }
        },
        getOrCreatePiRunner: (options: Parameters<InteractiveRunnerManager["getOrCreatePiRunner"]>[0]) => {
          assert.equal(options.vibeReadOnlyWorkspaceRoot, realpathSync(cwd));
          assert.equal(options.sessionPath, null);
          startupRunnerId = options.sessionId;
          return runner;
        },
        disposeIfMatches: (_cli: string, id: string) => { disposedRunners.push(id); },
        hasPiRunner: () => true,
        detachRunner: () => undefined,
        setRunner: () => undefined,
      } as unknown as InteractiveRunnerManager),
    } });
    const input = createPromptInput({
      throwOnError: true, cliCommandRepairAttempted: true, model: "fixture/model", thinkingModeOverride: "ultra",
      vibeChild: {
        workspaceKey: "workspace", configId: "config-main", permission: "read", boundary,
        requiresSessionVerification: true,
        recheckGrant: async () => undefined,
        async verifyBeforeSend(actual) {
          assert.equal(actual?.nativeSessionId, state.sessionId);
          assert.equal(actual?.model, "fixture/model");
          assert.equal(actual?.thinkingMode, "max");
          assert.deepEqual(actual?.boundary, boundary);
          phases.push("verified");
        },
        onStarted: () => { phases.push("started"); },
        onWaitingUser: () => undefined,
        registerAppend: append => { appender = append; },
      },
      onVibeFinal: final => {
        if (final.status !== "end") return;
        assert.equal(final.sessionId, state.sessionId);
        assert.equal(final.content, "复核完成");
        phases.push("final");
      },
    });
    const result = h.host.runPromptInteractive(input, target);
    if (scenario === "missing Pi boundary") await assert.rejects(result, { code: "PERMISSION_UNAVAILABLE" });
    else if (scenario === "stopped before session adoption") {
      try {
        assert.equal(await Promise.race([startupRunner.promise.then(() => "draining"), result.then(() => "finished")]), "draining");
        assert.deepEqual(disposedRunners, [startupRunnerId]);
        assert.equal(h.tabs.get(target.tabId)?.sessionId, null);
      } finally {
        releaseRunner.resolve();
      }
      await result;
    } else {
      try {
        assert.equal(await Promise.race([streamStarted.promise.then(() => "streaming"), result.then(() => "finished")]), "streaming");
        assert.ok(appender);
        const activeAppender = appender;
        assert.equal(h.activeRunsByTabId.get(target.tabId)?.appendPrompt, undefined);
        await assert.rejects(activeAppender("撤销的补充", async () => { throw new Error("授权已撤销"); }), /授权已撤销/);
        assert.equal(await activeAppender("原生追加", async actual => {
          assert.equal(actual.nativeSessionId, state.sessionId);
          assert.equal(actual.model, "fixture/model");
          assert.deepEqual(actual.boundary, boundary);
        }), true);
        state.pendingMessageCount = 1;
        assert.equal(await activeAppender("排队追加", async () => undefined), true);
        assert.deepEqual(deliveries, [["steer", "原生追加"], ["follow_up", "排队追加"]]);
      } finally {
        finishPrompt.resolve();
      }
      await result;
      assert.equal(appender, undefined);
      assert.deepEqual(h.messagesBySession.get(state.sessionId)?.filter(message => message.role === "user").map(message => message.content),
        ["run interactive task", "原生追加", "排队追加"]);
    }
    assert.deepEqual(phases, scenario === "verified Pi child" ? ["verified", "prompt", "started", "final"] : []);
    assert.ok(!h.panelMessages.some(message => message.type === "promptAppendAvailability" && message.available === true));
  });
});

for (const cli of ["codex", "opencode", "pi"] as const) test(`Loop main queue holds the next invocation until ${cli} compaction settles`, { timeout: 2000 }, async (context) => {
  const fixture = cli === "pi" ? createPiCompactionFixture(context).fixture : createVibeCompactionQueueFixture(cli);
  const target = { tabId: "tab-1", sessionId: "session-1", cli };
  let nextStarted = false;
  const main = fixture.mainQueue.runMain(target.tabId, () => fixture.maybeAutoCompactContextAfterPromptSuccess(
    target, target.sessionId, fixture.minDuration + 1, {
      overlapLoopDispatch: true,
      ...(cli === "pi" ? { piRun: { cwd: process.cwd(), isCurrent: () => true } } : {}),
    },
  ));
  const next = fixture.mainQueue.runMain(target.tabId, async () => { nextStarted = true; });
  try {
    await Promise.all([main, fixture.nativeStarted]);
    assert.equal(nextStarted, false);
    assert.ok(fixture.mainQueue.getCompaction(target.tabId));
    await fixture.mainQueue.runMain("independent-tab", async () => undefined);
    assert.equal(nextStarted, false);
  } finally {
    fixture.finishNative();
  }
  await next;
  assert.equal(nextStarted, true);
});

for (const outcome of ["end", "compact-stopped", "prompt-stopped", "prompt-failed", "subtask", "stopped-subtask", "stale-subtask"] as const) {
  test(`Interactive host settles a long Pi turn (${outcome})`, { timeout: 2000 }, async (context) => {
    const isSubtask = outcome === "subtask" || outcome === "stopped-subtask" || outcome === "stale-subtask";
    const { directory, sessionPath, cwd, fixture } = createPiCompactionFixture(context, isSubtask);
    context.mock.method(require("node:os"), "homedir", () => directory);
    const target = createTarget({ cli: "pi" });
    const profile = resolvePiProfileConfig(JSON.stringify({ schemaVersion: 2, agentDir: directory }), { homeDir: directory });
    const promptStarted = createDeferred();
    const finishPrompt = createDeferred();
    const promptFailure = Object.assign(new Error("Pi prompt rejected"), { name: "PiRunnerBusyError" });
    let emit: ((event: Record<string, unknown>) => void) | undefined;
    let promptStops = 0;
    let scheduled = 0;
    let revision = {};
    let now = Date.now();
    context.mock.method(Date, "now", () => now);
    const runner = Object.assign(fixture.piRunner!, {
      getAvailableModels: async () => [],
      setAutoCompaction: async () => undefined,
      onEvent: (listener: typeof emit) => { emit = listener; return () => { emit = undefined; }; },
      prompt: async () => {
        now += fixture.minDuration + 1;
        promptStarted.resolve();
        await finishPrompt.promise;
        if (outcome === "prompt-failed") throw promptFailure;
        emit?.({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "[final_answer] 已完成" } });
        return { disposition: "started" };
      },
    });
    const abort = runner.abort;
    runner.abort = async () => {
      if (outcome === "prompt-stopped") { promptStops += 1; finishPrompt.resolve(); }
      else await abort();
    };
    const harness = createInteractiveRuntimeHarness({ autoCompactAfterRun: true, runtimeDeps: {
      getPiProfileForRun: async () => profile,
      resolveInteractiveMappedId: () => sessionPath,
      getInteractiveRunnerManager: () => ({
        waitForPendingDisposal: async () => undefined,
        getOrCreatePiRunner: () => runner,
        getPiRunner: () => runner,
        hasPiRunner: () => true,
        setRunner: () => undefined,
      } as unknown as InteractiveRunnerManager),
      maybeAutoCompactContextAfterPromptSuccess: (...args) => {
        scheduled += 1;
        return fixture.maybeAutoCompactContextAfterPromptSuccess(...args);
      },
      getTabRunRevision: () => revision,
      sendRunStatusForTab: (tabId, status, options) => fixture.publish({ tabId, status, ...options }),
    } });
    const taskId = `pi-${outcome}`;
    const subtaskId = "child";
    const input = isSubtask ? createPromptInput({ taskRole: "subtask", loopTaskId: taskId, loopSubtaskId: subtaskId }) : createPromptInput();
    const run = harness.host.runPromptInteractive(input, target, { cwd });
    try {
      assert.equal(await Promise.race([promptStarted.promise.then(() => "started"), run.then(() => "finished")]), "started");
      if (outcome === "prompt-stopped") harness.activeRunsByTabId.get(target.tabId)?.stop();
      finishPrompt.resolve();
      if (outcome === "end" || outcome === "compact-stopped") {
        await fixture.assertSettlement(outcome === "end" ? "end" : "stopped", run, () => {
          assert.equal(harness.taskRecords.at(-1)?.status, "end");
        });
        assert.equal(scheduled, 1);
      } else if (isSubtask) {
        await run;
        assert.equal(harness.taskRecords.at(-1)?.status, "end");
        assert.equal(scheduled, 0);
        assert.equal(loopSubtaskAutoCompactions.has("pi", target.sessionId), true);
        if (outcome === "stale-subtask") revision = {};
        const events: string[] = [];
        let continued = false;
        const sessionWait = loopSubtaskAutoCompactions.wait("pi", target.sessionId).then(() => { continued = true; });
        if (outcome === "stale-subtask") fixture.closeTab();
        await finalizeLoopSubtaskRun({ taskId, subtaskId, round: 1, runStatus: "end", assistantContent: "已完成", tabId: target.tabId }, {
          markSubtaskRunFinished: () => { events.push("reported"); return "committed"; },
          closeSubtaskTab: async () => { events.push("closed"); fixture.closeTab(); },
          logSubtaskTabAutoClosed: () => undefined,
        });
        assert.equal(await Promise.race([fixture.nativeStarted.then(() => "compacting"), sessionWait.then(() => "settled")]),
          outcome === "stale-subtask" ? "settled" : "compacting");
        if (outcome !== "stale-subtask") {
          await loopSubtaskAutoCompactions.wait("pi", "another-session");
          assert.deepEqual(events, ["reported"]);
          if (outcome === "stopped-subtask") {
            fixture.holdNativeAbort();
            fixture.stopTab();
            assert.equal(fixture.nativeStops(), 1);
            fixture.assertStopped();
            fixture.finishNative();
            await new Promise<void>((resolve) => setImmediate(resolve));
            assert.deepEqual(events, ["reported"]);
            assert.equal(continued, false);
            assert.equal(loopSubtaskAutoCompactions.has("pi", target.sessionId), true);
            fixture.finishAbort();
          } else {
            fixture.finishNative();
          }
        }
        await sessionWait;
        assert.deepEqual(events, ["reported", "closed"]);
        assert.equal(fixture.piCompleted(), outcome === "subtask");
        assert.equal(scheduled, 1);
      } else {
        if (outcome === "prompt-failed") await assert.rejects(run, (error) => error === promptFailure);
        else await run;
        assert.equal(harness.taskRecords.at(-1)?.status, outcome === "prompt-failed" ? "error" : "stopped");
        assert.equal(promptStops, outcome === "prompt-stopped" ? 1 : 0);
        assert.equal(scheduled, 0);
        assert.equal(fixture.piCompleted(), false);
      }
    } finally {
      finishPrompt.resolve();
      fixture.finishNative();
      fixture.finishAbort();
      if (isSubtask) loopSubtaskAutoCompactions.notify(taskId, subtaskId, false);
    }
  });
}

for (const [label, durationMs] of [["exactly five minutes", 300_000], ["short tasks", 299_999], ["unknown duration", null]] as const) {
  test(`Pi after-run compaction skips ${label}`, { timeout: 2000 }, async (context) => {
    const { fixture } = createPiCompactionFixture(context);
    const target = createTarget({ cli: "pi" });
    try {
      const run = fixture.maybeAutoCompactContextAfterPromptSuccess(target, target.sessionId, durationMs, {
        piRun: { cwd: process.cwd(), isCurrent: () => true },
      });
      assert.equal(await Promise.race([run.then(() => "skipped"), fixture.nativeStarted.then(() => "compacting")]), "skipped");
      assert.equal(fixture.piCompleted(), false);
    } finally {
      fixture.finishNative();
    }
  });
}

for (const outcome of ["end", "stopped", "skipped"] as const) test(`Interactive Vibe host compaction queue settlement (${outcome})`, { timeout: 2000 }, async (context) => {
  const fixture = createVibeCompactionQueueFixture("codex");
  let now = Date.now();
  context.mock.method(Date, "now", () => now);
  const harness = createInteractiveRuntimeHarness({
    autoCompactAfterRun: true,
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onThreadId("thread-default");
      handlers.onAssistantDelta("[final_answer] default", { codexFinalAnswer: true });
      now += fixture.minDuration + (outcome === "skipped" ? 0 : 1);
    },
    runtimeDeps: {
      maybeAutoCompactContextAfterPromptSuccess: fixture.maybeAutoCompactContextAfterPromptSuccess,
      sendRunStatusForTab: (tabId, status, runOptions) => fixture.publish({ tabId, status, ...runOptions }),
    },
  });
  const run = harness.host.runPromptInteractive(createPromptInput(), createTarget());
  await fixture.assertSettlement(outcome, run, () => {
    assert.equal(harness.taskRecords.at(-1)?.status, "end", "model result remains completed");
  });
  assert.equal(harness.codexStopCalls, 0);
});

test("interactive subtask completion returns before compaction and waits for the parent notification", { timeout: 2000 }, async () => {
  const compactGate = createDeferred();
  const started = createDeferred();
  const compactions: unknown[] = [];
  const harness = createInteractiveRuntimeHarness({
    autoCompactAfterRun: true,
    runtimeDeps: {
      maybeAutoCompactContextAfterPromptSuccess: async (target, sessionId, _duration, options) => {
        compactions.push({ sessionId, targetSessionId: target.sessionId, options });
        started.resolve();
        await compactGate.promise;
      },
    },
  });
  await harness.host.runPromptInteractive(createPromptInput({ taskRole: "subtask", loopTaskId: "interactive-report-first", loopSubtaskId: "child" }), createTarget());
  assert.equal(harness.taskRecords.at(-1)?.status, "end");
  assert.equal(harness.activeRunsByTabId.size, 0);
  assert.deepEqual(compactions, []);
  loopSubtaskAutoCompactions.notify("interactive-report-first", "child", true);
  await started.promise;
  assert.deepEqual(compactions, [{ sessionId: "session-1", targetSessionId: "session-1", options: { isolatedRun: true } }]);
  compactGate.resolve();
  await loopSubtaskAutoCompactions.wait("codex", "session-1");
});

test("a real Codex subtask handoff failure still fails the invocation and never schedules compaction", async () => {
  const { createCodexHandoffError } = require("../../interactive/codexThreadErrors") as typeof import("../../interactive/codexThreadErrors");
  const failure = createCodexHandoffError({ connectionId: 8, threadId: "thread-child", stage: "waiting_close",
    reason: "timeout", rpcMethod: "thread/unsubscribe" });
  let compactions = 0;
  const harness = createInteractiveRuntimeHarness({
    autoCompactAfterRun: true,
    codexRunBehavior: async () => { throw failure; },
    runtimeDeps: { maybeAutoCompactContextAfterPromptSuccess: async () => { compactions += 1; } },
  });
  await assert.rejects(harness.host.runPromptInteractive(createPromptInput({ taskRole: "subtask",
    loopTaskId: "real-execution-failure", loopSubtaskId: "child",
  }), createTarget()), (error) => error === failure);
  assert.equal(harness.taskRecords.at(-1)?.status, "error");
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "error"]);
  assert.equal(harness.activeRunsByTabId.size, 0);
  loopSubtaskAutoCompactions.notify("real-execution-failure", "child", true);
  await loopSubtaskAutoCompactions.wait("codex", "session-1");
  assert.equal(compactions, 0);
});

test("an unreadable configuration identity cannot start an interactive runner", async () => {
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
    readRuntimeConfigFingerprint: async () => { throw new Error("配置读取失败"); },
  } });
  await assert.rejects(harness.host.runPromptInteractive(createPromptInput(), createTarget()), /配置读取失败/);
  assert.equal(harness.codexRunnerCreateCalls, 0);
});

test("interactive runtime host keeps empty prompts inside its boundary", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async () => {
      throw new Error("runner should not start for empty prompts");
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({ displayPrompt: "", modelPrompt: "", contextTags: ["ignored"] }),
    createTarget({ tabId: "tab-empty", sessionId: "session-empty" }),
  );

  assert.equal(harness.codexRunnerCreateCalls, 0);
  assert.deepEqual(harness.runStatusEvents, []);
  assert.equal(harness.activeRunsByTabId.size, 0);
  assert.deepEqual(harness.persistedMessages, []);
});

test("ZCode default config is resolved before launch and its runner completes through the interactive host", async () => {
  const wire = "local-glm/glm-5.3-flash$max";
  const resolvedModels: Array<string | null> = [];
  const launchModels: Array<string | null> = [];
  const settings = {
    model: "local-glm/glm-5.3-flash", modelOptions: ["local-glm/glm-5.3-flash"],
    thinking: "max", thinkingOptions: ["low", "high", "max"], thinkingEnabled: true, modeId: "yolo",
  };
  const runner = {
    start: async () => ({ sessionId: "sess_zcode-test", settings, usage: null, resumed: false }),
    getSettings: () => settings,
    setModel: async (model: string, thinkingMode: string) => {
      assert.equal(model, wire);
      assert.equal(thinkingMode, "high");
      settings.thinking = thinkingMode;
    },
    setThoughtLevel: async (level: string) => assert.equal(level, "high"),
    cancelTurn: () => undefined,
    prompt: async (_prompt: string, handlers: import("../../interactive/zcodeRunner").ZcodeStreamHandlers) => {
      const text = "[final_answer] 已生成冒泡排序文件。";
      handlers.onAssistantDelta?.(text);
      return { text, usage: null };
    },
  };
  const harness = createInteractiveRuntimeHarness({
    selectedModel: null,
    runtimeDeps: {
      getEffectiveThinkingMode: () => "high",
      resolveZcodeModelWireForRun: async (model) => {
        resolvedModels.push(model);
        return wire;
      },
      prepareZcodeInteractiveLaunch: async (input) => {
        launchModels.push(input.selectedModel);
        return { agentArgs: ["app-server", "--stdio", "--mode", "yolo"], env: {}, modeId: "yolo", modelRef: wire, thinkingValue: "high" };
      },
      getInteractiveRunnerManager: () => ({
        waitForPendingDisposal: async () => {},
        hasZcodeRunner: () => true,
        getOrCreateZcodeRunner: (input: { model: string | null }) => {
          assert.equal(input.model, wire);
          return runner;
        },
        setRunner: () => undefined,
        detachRunner: () => undefined,
      }) as unknown as InteractiveRunnerManager,
    },
  });
  await harness.host.runPromptInteractive(createPromptInput(), createTarget({ cli: "zcode" }));
  assert.deepEqual(resolvedModels, [null]);
  assert.deepEqual(launchModels, [wire]);
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "end"]);
  assert.deepEqual(harness.taskRecords.map((record) => record.status), ["end"]);
  assert.ok(harness.panelMessages.some((message) => message.type === "zcodeThinkingOptions" && message.currentValue === "high"));
  assert.equal(harness.activeRunsByTabId.size, 0);
});

for (const replaceRun of [false, true]) {
  test(`ZCode startup runner replacement ${replaceRun ? "preserves the new run" : "ends the original run as an error"}`, async (context) => {
    const starting = createDeferred();
    const releaseStart = createDeferred();
    const settings = { model: null, thinkingOptions: [] };
    const runner = {
      start: context.mock.fn(async () => {
        starting.resolve();
        await releaseStart.promise;
        return { sessionId: "sess_late", usage: { tokensInContextWindow: 240, modelContextWindow: 128_000 } };
      }),
      getSettings: () => settings,
      setModel: context.mock.fn(async () => {}),
      cancelTurn: context.mock.fn(),
      prompt: context.mock.fn(async () => ({ text: "不应发送", usage: null })),
    };
    const replacementRunner = { cancelTurn: context.mock.fn() };
    const target = createTarget({ cli: "zcode", sessionId: "local_zcode" });
    const runners = new Map<string, unknown>([[target.sessionId!, runner]]);
    const setRunner = context.mock.fn();
    const detachRunner = context.mock.fn();
    const harness = createInteractiveRuntimeHarness({
      selectedModel: null,
      runtimeDeps: {
        resolveZcodeModelWireForRun: async () => "provider/model",
        prepareZcodeInteractiveLaunch: async () => ({ agentArgs: [], env: {}, modeId: "yolo", modelRef: null, thinkingValue: null }),
        getInteractiveRunnerManager: () => ({
          waitForPendingDisposal: async () => {},
          getOrCreateZcodeRunner: () => runner,
          hasZcodeRunner: (key: string, candidate: unknown) => runners.get(key) === candidate,
          setRunner,
          detachRunner,
        }) as unknown as InteractiveRunnerManager,
      },
    });
    const pending = harness.host.runPromptInteractive(createPromptInput(), target);
    await starting.promise;
    const oldEntry = harness.activeRunsByTabId.get(target.tabId)!;
    assert.ok(oldEntry);
    runners.set(target.sessionId!, replacementRunner);
    const replacementEntry = { ...oldEntry, runId: "replacement-run", sessionId: "sess_replacement", stop: context.mock.fn(), messageTarget: [] };
    if (replaceRun) {
      harness.activeRunsByTabId.set(target.tabId, replacementEntry);
      harness.tabs.get(target.tabId)!.sessionId = replacementEntry.sessionId;
    }
    releaseStart.resolve();
    if (replaceRun) {
      await pending;
      assert.equal(harness.activeRunsByTabId.get(target.tabId), replacementEntry);
      assert.equal(harness.tabs.get(target.tabId)?.sessionId, "sess_replacement");
      assert.deepEqual(replacementEntry.messageTarget, []);
      assert.equal(replacementEntry.stop.mock.callCount(), 0);
      assert.deepEqual(harness.runStatusEvents.map(({ status }) => status), ["start"]);
      assert.deepEqual(harness.taskRecords, []);
    } else {
      await assert.rejects(pending, { code: "RUNNER_DISPOSED" });
      assert.equal(harness.activeRunsByTabId.has(target.tabId), false);
      assert.deepEqual(harness.runStatusEvents.map(({ status }) => status), ["start", "error"]);
      assert.deepEqual(harness.taskRecords.map(({ status }) => status), ["error"]);
    }
    assert.equal(harness.panelMessages.some((payload) => {
      const message = payload.message as ChatMessage | undefined;
      return payload.type === "appendMessage" && payload.tabId === target.tabId && message?.role === "system"
        && message.content === "ZCode 启动期间，当前运行已失效或运行器已被替换。";
    }), !replaceRun);
    assert.equal(runners.get(target.sessionId!), replacementRunner);
    assert.equal(runner.start.mock.callCount(), 1);
    assert.equal(runner.prompt.mock.callCount(), 0);
    assert.equal(runner.setModel.mock.callCount(), 0);
    for (const untouched of [runner.cancelTurn, replacementRunner.cancelTurn, setRunner, detachRunner]) {
      assert.equal(untouched.mock.callCount(), 0);
    }
    assert.deepEqual(harness.mappingUpserts, []);
    assert.deepEqual(harness.adoptedSessions, []);
    assert.equal(harness.panelMessages.some(({ type }) => type === "contextTokenUsage"), false);
  });
}

test("interactive streaming resolves its message by identity after earlier bubbles are deleted", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta("[final_answer] first", { codexFinalAnswer: true });
      const target = harness.activeRunsByTabId.get("tab-1")!.messageTarget;
      const active = target.find((message) => message.content.includes("first"))!;
      assert.ok(target.indexOf(active) > 0);
      target.splice(0, target.indexOf(active));
      handlers.onAssistantDelta(" second", { codexFinalAnswer: true });
      assert.equal(active.content, "[final_answer] first second");
    },
  });
  await harness.host.runPromptInteractive(createPromptInput(), createTarget());
  assert.equal(harness.taskRecords.at(-1)?.status, "end");
  assert.ok(harness.persistedMessages.at(-1)?.messages.some((message) => message.content === "[final_answer] first second"));
});

test("interactive runtime host completes a successful Codex runner turn", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      assert.equal(handlers.requestUserInputEnabled, true);
      harness.setCodexThreadId("thread-success");
      handlers.onThreadId("thread-success");
      handlers.onTrace("thinking trace", "thinking");
      handlers.onEvent?.({ type: "codex.lifecycle", event: "turn_started" });
      handlers.onTaskListUpdate([{ text: "inspect runtime", done: false }]);
      handlers.onTokenUsageUpdate?.({
        tokensInContextWindow: 12345,
        modelContextWindow: 272000,
        threadId: "thread-success",
      });
      handlers.onAssistantDelta("[final_answer] completed", { codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(createPromptInput(), createTarget());

  const messages = harness.messagesBySession.get("session-1") ?? [];
  assert.deepEqual(messages.find((message) => message.role === "user")?.executionProfile, {
    configId: "config-main", model: "gpt-5.5", thinkingMode: "medium",
  });
  const finalMessage = messages.find((message) => message.role === "assistant" && message.codexFinalAnswer === true);
  assert.ok(finalMessage);
  assert.equal(finalMessage.content, "[final_answer] completed");
  assert.equal(finalMessage.loopAttemptId, undefined);
  assert.equal(harness.taskRecords.at(-1)?.loopAttemptId, undefined);
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "end"]);
  assert.deepEqual(harness.taskRecords.map((record) => record.status), ["end"]);
  assert.deepEqual(harness.memoryPersistStatuses, ["end"]);
  assert.equal(harness.activeRunsByTabId.size, 0);
  assert.ok(harness.persistedMessages.some((item) => item.sessionId === "session-1" && item.messages.some((message) => message.id === finalMessage.id)));
  assert.ok(harness.panelMessages.some((message) => message.type === "rawStreamDelta" && message.stream === "event"));
  assert.ok(harness.panelMessages.some((message) => message.type === "taskListUpdate" && message.tabId === "tab-1"));
  assert.ok(harness.panelMessages.some((message) => (
    message.type === "contextTokenUsage"
    && message.tabId === "tab-1"
    && message.tokensInContextWindow === 12345
    && message.modelContextWindow === 272000
  )));
  assert.equal(harness.mappingUpserts.length, 1);
  assert.deepEqual(
    {
      cli: harness.mappingUpserts[0]?.cli,
      sessionId: harness.mappingUpserts[0]?.sessionId,
      mappedId: harness.mappingUpserts[0]?.mappedId,
    },
    { cli: "codex", sessionId: "session-1", mappedId: "thread-success" },
  );
  assert.deepEqual(harness.processTitles, [{ cli: "codex", sessionId: "thread-success" }]);
});

test("interactive runtime carries Loop+ attempt identity to assistant, thinking, subagent messages and run record", async () => {
  const attemptId = "interactive-attempt-17";
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta("thinking details", { kind: "thinking", reasoningItemId: "reasoning-1" });
      handlers.onSubagentUpdate?.({ threadId: "agent-1", status: "running", delta: "checking files" });
      handlers.onAssistantDelta("[final_answer] completed", { codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(createPromptInput({
    taskRole: "subtask",
    loopTaskId: "loop-task-17",
    loopRound: 3,
    loopSubtaskId: "A",
    loopAttemptId: attemptId,
  }), createTarget());

  const messages = harness.messagesBySession.get("session-1") ?? [];
  const finalMessage = messages.find((message) => message.codexFinalAnswer === true);
  const thinkingMessage = messages.find((message) => message.kind === "thinking");
  const subagentMessage = messages.find((message) => message.subagentId === "agent-1");
  assert.equal(harness.taskRecords.at(-1)?.loopAttemptId, attemptId);
  assert.equal(finalMessage?.loopAttemptId, attemptId);
  assert.equal(thinkingMessage?.loopAttemptId, attemptId);
  assert.equal(subagentMessage?.loopAttemptId, attemptId);
  assert.equal(harness.runStatusEvents.at(-1)?.status, "end");
});

test("interactive runtime host reuses a final bubble when its native final phase arrives late", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta("[final_answer] **最终结论**", { assistantItemId: "answer-1" });
      handlers.onAssistantDelta("：正文完整。", { assistantItemId: "answer-1", codexFinalAnswer: true });
      handlers.onAssistantDelta("", { assistantItemId: "answer-1", codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(createPromptInput(), createTarget());

  const replies = (harness.messagesBySession.get("session-1") ?? [])
    .filter((message) => message.role === "assistant" && message.kind !== "thinking");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].content, "[final_answer] **最终结论**：正文完整。");
  assert.equal(replies[0].codexFinalAnswer, true);
  const appended = harness.panelMessages.filter((message) => message.type === "appendMessage"
    && (message.message as ChatMessage)?.role === "assistant");
  assert.equal(appended.length, 1);
  assert.equal(harness.runStatusEvents.at(-1)?.status, "end");
});

test("Codex item completion snapshot reaches persisted Loop-visible assistant text exactly", async () => {
  const expected = JSON.stringify({
    action: "continue",
    summary: "中段改写与缺失流片段均以完成快照为准。\n特殊字符：\\ \" \u0000",
    tasks: [],
  });
  const streamed = `${expected.slice(0, 24)}BROKEN-MIDDLE${expected.slice(45, -8)}`;
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      const observer = createCodexTurnAssistantObserver(handlers.onAssistantDelta);
      const assistantItemIdentity = codexAssistantItemIdentity("thread-snapshot", "turn-snapshot", "decision-item");
      const assistantBuffers = new Map([[assistantItemIdentity, streamed]]);
      const eventOptions = {
        eventType: "item.completed" as const,
        rawItem: { type: "agent_message", id: "decision-item", text: expected, phase: "final_answer" },
        threadId: "thread-snapshot",
        primaryThreadId: "thread-snapshot",
        turnId: "turn-snapshot",
        assistantBuffers,
        completedAssistantItems: new Set<string>(),
        emittedTraceContents: new Map<string, string>(),
        handlers: {
          onAssistantDelta: observer.emit,
          onTrace: () => {},
          onTaskListUpdate: () => {},
          onPrimaryAgentMessageCompleted: observer.observeAgentMessagePhase,
          onPrimaryToolActivity: observer.observeToolActivity,
        },
        onVisibleError: () => assert.fail("unexpected item error"),
        formatCollabToolFailure: () => "unexpected collaboration failure",
      };
      // Simulate the normal delta notification arriving before the completed item.
      observer.emit(streamed, {
        assistantItemId: "decision-item",
        assistantItemIdentity,
      });
      handleCodexItemEvent(eventOptions);
      handleCodexItemEvent(eventOptions);
    },
  });

  await harness.host.runPromptInteractive(createPromptInput(), createTarget());

  const stored = (harness.messagesBySession.get("session-1") ?? []).find((message) => message.codexFinalAnswer);
  assert.ok(stored);
  assert.equal(stored.content, expected);
  assert.deepEqual(JSON.parse(stored.content), JSON.parse(expected));
  assert.ok(harness.persistedMessages.some((entry) => entry.sessionId === "session-1"
    && entry.messages.some((message) => message.id === stored.id && message.content === expected)));
  const replacements = harness.panelMessages.filter((message) => message.type === "replaceMessage"
    && (message.message as ChatMessage)?.id === stored.id);
  assert.equal(replacements.length, 1);
  assert.ok(replacements.every((message) => (message.message as ChatMessage).content === expected));
});

test("Codex host keeps the original final marker and snapshot targets across turns with a reused item ID", async () => {
  const threadId = "thread-snapshot";
  const assistantItemId = "reused-item";
  const firstIdentity = codexAssistantItemIdentity(threadId, "first-turn", assistantItemId);
  const secondIdentity = codexAssistantItemIdentity(threadId, "second-turn", assistantItemId);
  const firstText = "原回合的正文";
  const secondText = "新回合的完整快照";
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      const observer = createCodexTurnAssistantObserver(handlers.onAssistantDelta);
      observer.emit(firstText, { assistantItemId, assistantItemIdentity: firstIdentity });
      observer.observeAgentMessagePhase(null);
      assert.equal(observer.promoteUnspecifiedFinalOnCompletedTurn(), true);
      observer.emit("新回合未完成的增量", { assistantItemId, assistantItemIdentity: secondIdentity });
      observer.emit(secondText, { assistantItemId, assistantItemIdentity: secondIdentity, assistantItemSnapshot: true });
      observer.emit("", { assistantItemId, assistantItemIdentity: secondIdentity, codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(createPromptInput(), createTarget());

  const replies = (harness.messagesBySession.get("session-1") ?? [])
    .filter((message) => message.role === "assistant" && message.kind !== "thinking");
  assert.deepEqual(replies.map(({ content, codexFinalAnswer }) => ({ content, codexFinalAnswer })), [
    { content: firstText, codexFinalAnswer: true },
    { content: secondText, codexFinalAnswer: true },
  ]);
  const persisted = harness.persistedMessages.filter((entry) => entry.sessionId === "session-1").at(-1);
  assert.ok(persisted);
  for (const reply of replies) {
    assert.ok(persisted.messages.some((message) => message.id === reply.id
      && message.content === reply.content && message.codexFinalAnswer === true));
    assert.equal(harness.panelMessages.filter((message) => message.type === "assistantDelta"
      && message.id === reply.id && message.codexFinalAnswer === true && message.content === "").length, 1);
  }
  assert.ok(harness.panelMessages.some((message) => message.type === "replaceMessage"
    && (message.message as ChatMessage)?.id === replies[1].id));
});

test("interactive runtime host promotes a partial native message without splitting its text", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta("**最终", { assistantItemId: "answer-1" });
      handlers.onAssistantDelta("结论**：正文完整。", { assistantItemId: "answer-1", codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(createPromptInput(), createTarget());

  const replies = (harness.messagesBySession.get("session-1") ?? [])
    .filter((message) => message.role === "assistant" && message.kind !== "thinking");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].content, "**最终结论**：正文完整。");
  assert.equal(replies[0].codexFinalAnswer, true);
});

test("interactive runtime host keeps a separate final bubble after a different commentary item", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta("我先核对资料。", { assistantItemId: "commentary-1" });
      handlers.onAssistantDelta("[final_answer] **最终结论**", { assistantItemId: "answer-1", codexFinalAnswer: true });
      handlers.onAssistantDelta("：正文完整。", { assistantItemId: "answer-1", codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(createPromptInput(), createTarget());

  const replies = (harness.messagesBySession.get("session-1") ?? [])
    .filter((message) => message.role === "assistant" && message.kind !== "thinking");
  assert.deepEqual(replies.map((message) => message.content), ["我先核对资料。", "[final_answer] **最终结论**：正文完整。"]);
  assert.equal(replies.filter((message) => message.codexFinalAnswer).length, 1);
});

test("interactive runtime host reuses marker final bubbles without native item metadata", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta("[final_answer] **最终结论**");
      handlers.onAssistantDelta("：正文完整。", { codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(createPromptInput(), createTarget());

  const replies = (harness.messagesBySession.get("session-1") ?? [])
    .filter((message) => message.role === "assistant" && message.kind !== "thinking");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].content, "[final_answer] **最终结论**：正文完整。");
  assert.equal(replies[0].codexFinalAnswer, true);
});

test("interactive runtime host targets the original native reply across trace and thinking updates", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      handlers.onAssistantDelta("**最终结论**", { assistantItemId: "answer-1" });
      handlers.onTrace("检索完成", "normal");
      handlers.onAssistantDelta("核对原始资料。", { kind: "thinking", reasoningItemId: "reasoning-1" });
      handlers.onAssistantDelta("", { assistantItemId: "empty-answer", codexFinalAnswer: true });
      handlers.onAssistantDelta("：正文完整。", { assistantItemId: "answer-1", codexFinalAnswer: true });
      handlers.onAssistantDelta("", { assistantItemId: "answer-1", codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(createPromptInput(), createTarget());

  const messages = harness.messagesBySession.get("session-1") ?? [];
  const replies = messages.filter((message) => message.role === "assistant" && message.kind !== "thinking");
  assert.equal(replies.length, 1);
  assert.equal(replies[0].content, "**最终结论**：正文完整。");
  assert.equal(replies[0].codexFinalAnswer, true);
  const thinking = messages.find((message) => message.kind === "thinking");
  assert.equal(thinking?.content, "核对原始资料。");
  assert.notEqual(thinking?.codexFinalAnswer, true);
});

test("interactive automatic repair retry does not enter the general hidden retry loop", async () => {
  let attempts = 0;
  const failure = new Error("temporary provider failure");
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async () => {
      attempts += 1;
      throw failure;
    },
  });
  await assert.rejects(
    harness.host.runPromptInteractive(createPromptInput({ cliCommandRepairAttempted: true }), createTarget()),
    (error) => error === failure,
  );
  assert.equal(attempts, 1);
  assert.equal(harness.activeRunsByTabId.has("tab-1"), false);
});

test("interactive runtime host enables Codex default-mode user input for Vibe runs", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      assert.equal(handlers.requestUserInputEnabled, true);
      harness.setCodexThreadId("thread-human-input");
      handlers.onThreadId("thread-human-input");
      handlers.onAssistantDelta("[final_answer] completed", { codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ tabId: "tab-human-input", sessionId: "session-human-input" }),
  );

  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "end"]);
});
test("interactive runtime host keeps Codex user input disabled when the global form is off", async () => {
  const harness = createInteractiveRuntimeHarness({
    humanInteractionEnabled: false,
    codexRunBehavior: async (_prompt, handlers) => {
      assert.equal(handlers.requestUserInputEnabled, false);
      harness.setCodexThreadId("thread-human-input-off");
      handlers.onThreadId("thread-human-input-off");
      handlers.onAssistantDelta("[final_answer] completed", { codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ tabId: "tab-human-input-off", sessionId: "session-human-input-off" }),
  );

  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "end"]);
});

test("interactive runtime host retries Codex completion-like text without an explicit final signal", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      harness.setCodexThreadId("thread-grok-final");
      handlers.onThreadId("thread-grok-final");
      handlers.onAssistantDelta("已定位到工坊本体卡片和设计文档，接下来核对属性配置的真实字段与用途。");
      handlers.onTrace("exec rg ontology");
      handlers.onAssistantDelta([
        "已完成本体属性配置的全面核对。",
        "",
        "## 补",
        "- 属性面板字段已全部支持。",
        "",
        "**结论**：本体属性配置已齐全，无需调整。",
      ].join("\n"));
    },
  });

  const runPromise = harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ tabId: "tab-grok-final", sessionId: "session-grok-final" }),
  );
  const messages = await waitForSessionMessage(
    () => harness.messagesBySession.get("session-grok-final") ?? [],
    (message) => String(message.content).includes("run.missingFinalConclusionRetryReason"),
  );
  harness.activeRunsByTabId.get("tab-grok-final")?.stop();
  await runPromise;

  assert.equal(harness.codexPrompts.length, 1);
  assert.equal(harness.runStatusEvents.some((event) => event.status === "end"), false);
  assert.ok(messages.some((message) => (
    message.role === "assistant"
    && !message.codexFinalAnswer
    && String(message.content).includes("**结论**：本体属性配置已齐全")
  )));
});

async function waitForSessionMessage(
  getMessages: () => ChatMessage[],
  predicate: (message: ChatMessage) => boolean,
  timeoutMs = 1000,
): Promise<ChatMessage[]> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const messages = getMessages();
    if (messages.some(predicate)) {
      return messages;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out waiting for session message");
}

test("interactive runtime host retries Codex thinking-only completed turns without a final-answer bubble", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      harness.setCodexThreadId("thread-grok-thinking");
      handlers.onThreadId("thread-grok-thinking");
      handlers.onTrace("The abort on cleanup of fetch effects is expected with StrictMode. Let me look at the screenshot.", "thinking");
      handlers.onTurnCompleted?.({
        threadId: "thread-grok-thinking",
        turnId: "turn-grok-thinking",
        status: "completed",
      });
    },
  });

  const runPromise = harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ tabId: "tab-grok-thinking", sessionId: "session-grok-thinking" }),
  );
  const messages = await waitForSessionMessage(
    () => harness.messagesBySession.get("session-grok-thinking") ?? [],
    (message) => String(message.content).includes("run.missingFinalConclusionRetryReason"),
  );
  harness.activeRunsByTabId.get("tab-grok-thinking")?.stop();
  await runPromise;

  assert.equal(harness.codexPrompts.length, 1);
  assert.equal(harness.runStatusEvents.some((event) => event.status === "end"), false);
  assert.ok(messages.some((message) => (
    message.role === "assistant"
    && message.kind === "thinking"
    && String(message.content).includes("abort on cleanup of fetch effects")
  )));
});

test("interactive runtime host retries Codex commentary completed turns without a final-answer bubble", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      harness.setCodexThreadId("thread-glm-final");
      handlers.onThreadId("thread-glm-final");
      handlers.onAssistantDelta("Hi! 我在这里，随时可以帮你处理这个工作区的任务。");
      handlers.onTurnCompleted?.({
        threadId: "thread-glm-final",
        turnId: "turn-glm-final",
        status: "completed",
      });
    },
  });

  const runPromise = harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ tabId: "tab-glm-final", sessionId: "session-glm-final" }),
  );
  const messages = await waitForSessionMessage(
    () => harness.messagesBySession.get("session-glm-final") ?? [],
    (message) => String(message.content).includes("run.missingFinalConclusionRetryReason"),
  );
  harness.activeRunsByTabId.get("tab-glm-final")?.stop();
  await runPromise;

  assert.equal(harness.codexPrompts.length, 1);
  assert.equal(harness.runStatusEvents.some((event) => event.status === "end"), false);
  assert.ok(messages.some((message) => (
    message.role === "assistant"
    && !message.codexFinalAnswer
    && String(message.content).includes("随时可以帮你处理这个工作区的任务")
  )));
});

test("interactive runtime host submits Codex human interaction answers in Vibe mode", async () => {
  const submittedValues = {
    scope: "当前 Webview",
    density: "提高信息密度",
    validation: "桌面与移动端",
  };
  const harness = createInteractiveRuntimeHarness({
    humanInteractionSubmission: {
      interactionId: "ask-1",
      tabId: "tab-human",
      status: "completed",
      values: submittedValues,
    },
    codexRunBehavior: async (_prompt, handlers) => {
      harness.setCodexThreadId("thread-human");
      handlers.onThreadId("thread-human");
      const resolution = await handlers.onRequest?.({
        method: "item/tool/requestUserInput",
        params: {
          id: "ask-1",
          title: "Need context",
          question: "Choose the implementation details.",
          fields: [
            { id: "scope", label: "Scope", type: "text", required: true },
            { id: "density", label: "Density", type: "text", required: true },
            { id: "validation", label: "Validation", type: "text", required: true },
          ],
        },
      });
      assert.deepEqual(resolution?.result, {
        answers: {
          scope: { answers: [submittedValues.scope] },
          density: { answers: [submittedValues.density] },
          validation: { answers: [submittedValues.validation] },
        },
      });
      handlers.onAssistantDelta("[final_answer] continued", { codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({
      displayPrompt: "needs human context",
      modelPrompt: "needs human context",
    }),
    createTarget({ tabId: "tab-human", sessionId: "session-human" }),
  );

  const messages = harness.messagesBySession.get("session-human") ?? [];
  assert.equal(harness.humanInteractionRequests.length, 1);
  assert.equal(harness.humanInteractionRequests[0]?.title, "Need context");
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "end"]);
  assert.ok(messages.some((message) => message.role === "system" && message.content === "run.humanInteractionWaiting"));
  const submittedMessage = messages.find((message) => message.role === "user" && message.content.includes("已提交补充信息"));
  assert.ok(submittedMessage);
  assert.match(submittedMessage.content, /Scope：当前 Webview/u);
  assert.match(submittedMessage.content, /Density：提高信息密度/u);
  assert.match(submittedMessage.content, /Validation：桌面与移动端/u);
  assert.ok(messages.some((message) => message.role === "assistant" && message.content === "[final_answer] continued"));
});

test("interactive human interaction waits before echo/resume and intercepts a repeated question only once per run", { timeout: 5000 }, async () => {
  const clarification = "[final_answer] 请选择实现范围？\nA. 当前文件\nB. 整个项目";
  const requested = createDeferred();
  const release = createDeferred();
  let attempts = 0;
  const harness = createInteractiveRuntimeHarness({
    selectedModel: "original-model",
    humanInteractionSubmission: async (request) => {
      requested.resolve();
      await release.promise;
      return { interactionId: request.interactionId, tabId: request.tabId, status: "completed", values: { answer_1: "当前文件" } };
    },
    codexRunBehavior: async (prompt, handlers) => {
      attempts += 1;
      handlers.onThreadId("thread-once");
      if (attempts === 2) {
        const echo = harness.messagesBySession.get("session-once")?.find((message) => message.role === "user" && message.content.includes("已提交补充信息"));
        assert.ok(echo);
        assert.ok(prompt.includes(echo.content));
        assert.equal(echo.executionModel, "original-model");
        assert.equal(echo.merge, false);
      }
      handlers.onAssistantDelta(clarification, { codexFinalAnswer: true });
      handlers.onTrace("preserved trace", "normal", { merge: false });
    },
  });
  const running = harness.host.runPromptInteractive(
    createPromptInput({ displayPrompt: "实现范围配置", modelPrompt: "实现范围配置" }),
    createTarget({ tabId: "tab-once", sessionId: "session-once" }),
  );
  await requested.promise;
  const messages = harness.messagesBySession.get("session-once") ?? [];
  const originalUser = messages.find((message) => message.role === "user");
  assert.ok(originalUser);
  assert.equal(attempts, 1);
  assert.equal(messages.at(-1)?.content, "run.humanInteractionWaiting");
  assert.equal(messages.filter((message) => message.role === "user").length, 1);
  assert.equal(messages.some((message) => message.content === clarification), false);
  assert.ok(messages.some((message) => message.content === "preserved trace"));
  assert.equal(harness.taskRecords.length, 0);
  const removals = harness.panelMessages.filter((payload) => payload.type === "removeMessage");
  assert.equal(removals.length, 1);
  assert.equal(removals[0]?.tabId, "tab-once");
  release.resolve();
  await running;
  assert.equal(attempts, 2);
  assert.equal(harness.humanInteractionRequests.length, 1);
  assert.equal(messages.find((message) => message.id === originalUser.id), originalUser);
  assert.equal(harness.panelMessages.filter((payload) => payload.type === "removeMessage").length, 1);
  const echoIndex = messages.findIndex((message) => message.role === "user" && message.id !== originalUser.id);
  assert.ok(echoIndex > messages.findIndex((message) => message.content === "run.humanInteractionWaiting"));
  assert.ok(messages.findIndex((message) => message.content === clarification) > echoIndex);
  assert.deepEqual(harness.taskRecords.map((record) => record.status), ["end"]);
});

test("interactive runtime host converts explicit natural clarification replies into human interaction forms", async () => {
  let runCount = 0;
  const harness = createInteractiveRuntimeHarness({
    humanInteractionSubmission: (request) => ({
      interactionId: request.interactionId,
      tabId: request.tabId,
      status: "completed",
      values: {
        answer_1: "秋天",
        answer_2: "古风",
      },
    }),
    codexRunBehavior: async (prompt, handlers) => {
      runCount += 1;
      harness.setCodexThreadId("thread-natural-human");
      handlers.onThreadId("thread-natural-human");
      if (runCount === 1) {
        assert.match(prompt, /Human interaction requirement for Vibe tasks/);
        handlers.onAssistantDelta([
          "[final_answer] 可以。请先回答：",
          "1. 主题是什么？",
          "2. 希望什么风格？",
        ].join("\n"), { codexFinalAnswer: true });
        return;
      }
      assert.match(prompt, /已提交补充信息/);
      assert.match(prompt, /主题是什么？：秋天/);
      assert.match(prompt, /希望什么风格？：古风/);
      handlers.onAssistantDelta("[final_answer] 秋风入纸，古意成诗。", { codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({
      displayPrompt: "写一首诗，你来问我一些要求帮你更精准写出我想要的诗",
      modelPrompt: "写一首诗，你来问我一些要求帮你更精准写出我想要的诗",
    }),
    createTarget({ tabId: "tab-natural-human", sessionId: "session-natural-human" }),
  );

  const messages = harness.messagesBySession.get("session-natural-human") ?? [];
  assert.equal(runCount, 2);
  assert.equal(harness.codexPrompts.length, 2);
  assert.equal(harness.humanInteractionRequests.length, 1);
  assert.deepEqual(
    harness.humanInteractionRequests[0]?.formFields.map((field) => field.label),
    ["主题是什么？", "希望什么风格？"],
  );
  assert.ok(harness.panelMessages.some((message) => message.type === "removeMessage" && message.tabId === "tab-natural-human"));
  assert.ok(messages.some((message) => message.role === "system" && message.content === "run.humanInteractionWaiting"));
  assert.ok(messages.some((message) => message.role === "user" && message.content.includes("主题是什么？：秋天")));
  assert.ok(messages.some((message) => message.role === "assistant" && message.content === "[final_answer] 秋风入纸，古意成诗。"));
  assert.equal(messages.some((message) => message.role === "assistant" && message.content.includes("请先回答")), false);
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "end"]);
});

for (const disposition of ["completed", "aborted", "disabled", "loop"] as const) {
  test(`interactive runtime handles implicit single-choice clarification when ${disposition}`, async () => {
    const question = "“撤销验收”希望如何处理？";
    const options = [
      "本次交付不再验收：记录撤销原因并移出待验收队列（推荐）",
      "撤回已有验收结论：恢复为待验收，重新审查",
    ];
    const clarification = `[final_answer] ${question}\n\n${options.join("\n")}`;
    let attempts = 0;
    const harness = createInteractiveRuntimeHarness({
      humanInteractionEnabled: disposition !== "disabled",
      humanInteractionSubmission: (request) => ({
        interactionId: request.interactionId,
        tabId: request.tabId,
        status: disposition === "aborted" ? "aborted" : "completed",
        values: { answer_1: options[0] },
      }),
      codexRunBehavior: async (prompt, handlers) => {
        attempts += 1;
        harness.setCodexThreadId("thread-acceptance-choice");
        handlers.onThreadId("thread-acceptance-choice");
        if (attempts === 1) {
          handlers.onAssistantDelta(clarification, { codexFinalAnswer: true });
          return;
        }
        assert.equal(disposition, "completed");
        assert.match(prompt, /已提交补充信息/);
        assert.ok(prompt.includes(`${question}：${options[0]}`));
        handlers.onAssistantDelta("[final_answer] 已按所选方案实现撤销验收。", { codexFinalAnswer: true });
      },
    });
    await harness.host.runPromptInteractive(
      createPromptInput({
        displayPrompt: "增加撤销验收功能",
        modelPrompt: "增加撤销验收功能",
        ...(disposition === "loop" ? { loopTaskId: "loop-acceptance" } : {}),
      }),
      createTarget(),
    );

    const shouldInteract = disposition === "completed" || disposition === "aborted";
    assert.equal(harness.humanInteractionRequests.length, shouldInteract ? 1 : 0);
    assert.equal(attempts, disposition === "completed" ? 2 : 1);
    assert.equal(harness.codexRunnerCreateCalls, attempts);
    if (shouldInteract) {
      assert.equal(harness.humanInteractionRequests[0]?.formFields[0]?.type, "radio");
      assert.deepEqual(harness.humanInteractionRequests[0]?.formFields[0]?.options?.map((option) => option.label), options);
      assert.ok(harness.panelMessages.some((message) => message.type === "removeMessage"));
    }
    const messages = harness.messagesBySession.get("session-1") ?? [];
    assert.equal(messages.some((message) => message.role === "assistant" && message.content === clarification), !shouldInteract);
    assert.equal(harness.runStatusEvents.at(-1)?.status, disposition === "aborted" ? "stopped" : "end");
  });
}

test("projects the same Claude tools in the live host and recovered history", async (context) => {
  const fixture = mkdtempSync(path.join(tmpdir(), "claude-trace-projection-"));
  context.after(() => rmSync(fixture, { recursive: true, force: true }));
  const projects = path.join(fixture, ".claude", "projects", "trace-fixture");
  mkdirSync(projects, { recursive: true });
  const sessionId = "claude-trace-session";
  const tools = [
    { type: "tool_use", id: "use-bash", name: "Bash", input: { command: "pwd" } },
    { type: "tool_use", id: "use-read", name: "Read", input: { file_path: "fixture.txt" } },
  ];
  const result = { type: "tool_result", tool_use_id: "use-read", content: "synthetic read output" };
  const transcript = [
    { type: "assistant", message: { role: "assistant", content: tools } },
    { type: "user", message: { role: "user", content: [result] } },
  ].map((entry) => JSON.stringify(entry)).join("\n");
  writeFileSync(path.join(projects, `${sessionId}.jsonl`), transcript);
  const recoveryModule = require.resolve("../../interactive/claudeTranscript");
  const recovered: ChatMessage[] = JSON.parse(execFileSync(process.execPath, ["-e", `
    const { recoverClaudeMessagesFromTranscript } = require(process.argv[1]);
    process.stdout.write(JSON.stringify(recoverClaudeMessagesFromTranscript(process.argv[2])));
  `, recoveryModule, sessionId], {
    encoding: "utf8",
    env: { ...process.env, HOME: fixture, USERPROFILE: fixture },
  }));

  const harness = createInteractiveRuntimeHarness({
    claudeRunBehavior: async (_prompt, handlers) => {
      harness.setClaudeSessionId(sessionId);
      handlers.onSessionId(sessionId);
      for (const tool of tools) {
        handlers.onTrace(formatClaudeToolUseMessage(tool.name, tool.input), "tool-use", { merge: false });
      }
      handlers.onTrace(formatClaudeToolResultMessage(result.content, "Read"), "normal", { merge: false });
      handlers.onAssistantDelta("检查完成。");
      handlers.onEvent?.({ type: "result", subtype: "success", is_error: false });
    },
  });
  const tabId = "tab-claude-trace";
  await harness.host.runPromptInteractive(createPromptInput(), createTarget({ cli: "claude", tabId, sessionId }));
  const traces = harness.persistedMessages.at(-1)?.messages.filter((message) => message.role === "trace") ?? [];
  const fields = ({ role, content, kind, merge }: ChatMessage) => ({ role, content, kind, merge });

  assert.deepEqual(traces.map(fields), recovered.map(fields));
  assert.deepEqual(traces.map((trace) => [trace.kind, trace.merge]), [
    ["tool-use", false], ["tool-use", false], ["normal", false],
  ]);
  assert.equal(traces[0]?.content, "exec pwd");
  assert.equal(traces[2]?.content, "工具结果: Read");
  assert.equal(resolveSessionHealth(undefined, traces), "normal");
  assert.deepEqual(projectLoopAskThinking([], traces), []);
  const updates = harness.panelMessages.filter((message) => message.type === "traceSegment");
  assert.deepEqual(updates.map(({ id, content, kind, merge, tabId }) => ({ id, content, kind, merge, tabId })),
    traces.map(({ id, content, kind, merge }) => ({ id, content, kind, merge, tabId })));
});

test("interactive runtime host accepts a Claude greeting when the result succeeds", async () => {
  const harness = createInteractiveRuntimeHarness({
    claudeRunBehavior: async (_prompt, handlers) => {
      harness.setClaudeSessionId("claude-hi");
      handlers.onSessionId("claude-hi");
      handlers.onAssistantDelta("你好！我是 Kiro，你的 AI 开发助手。");
      handlers.onEvent?.({ type: "result", subtype: "success", is_error: false, result: "你好！我是 Kiro，你的 AI 开发助手。" });
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ cli: "claude", tabId: "tab-claude-hi", sessionId: "session-claude-hi" }),
  );

  const messages = harness.messagesBySession.get("session-claude-hi") ?? [];
  assert.equal(harness.runStatusEvents.at(-1)?.status, "end");
  assert.equal(messages.some((message) => String(message.content).includes("run.missingFinalConclusionRetryReason")), false);
  assert.ok(messages.some((message) => message.role === "assistant" && String(message.content).includes("你好")));
});

test("interactive runtime host accepts a finished Claude greeting without a result event", async () => {
  const harness = createInteractiveRuntimeHarness({
    claudeRunBehavior: async (_prompt, handlers) => {
      harness.setClaudeSessionId("claude-hi-no-result");
      handlers.onSessionId("claude-hi-no-result");
      handlers.onAssistantDelta("你好！我准备好帮你了。");
      handlers.onEvent?.({
        type: "assistant",
        message: {
          stop_reason: "end_turn",
          content: [{ type: "text", text: "你好！我准备好帮你了。" }],
        },
      });
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ cli: "claude", tabId: "tab-claude-no-result", sessionId: "session-claude-no-result" }),
  );

  const messages = harness.messagesBySession.get("session-claude-no-result") ?? [];
  assert.equal(harness.runStatusEvents.at(-1)?.status, "end");
  assert.equal(messages.some((message) => String(message.content).includes("run.missingFinalConclusionRetryReason")), false);
  assert.ok(messages.some((message) => message.role === "assistant" && String(message.content).includes("你好")));
});

test("interactive runtime host does not treat a bare Claude greeting as complete", async () => {
  const harness = createInteractiveRuntimeHarness({
    claudeRunBehavior: async (_prompt, handlers) => {
      harness.setClaudeSessionId("claude-hi-no-signal");
      handlers.onSessionId("claude-hi-no-signal");
      handlers.onAssistantDelta("你好！");
      handlers.onEvent?.({ type: "system", subtype: "turn_duration" });
    },
  });

  const runPromise = harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ cli: "claude", tabId: "tab-claude-no-signal", sessionId: "session-claude-no-signal" }),
  );
  await waitForSessionMessage(
    () => harness.messagesBySession.get("session-claude-no-signal") ?? [],
    (message) => String(message.content).includes("run.missingFinalConclusionRetryReason"),
  );
  harness.activeRunsByTabId.get("tab-claude-no-signal")?.stop();
  await runPromise;
  assert.equal(harness.runStatusEvents.some((event) => event.status === "end"), false);
});

test("interactive runtime host accepts a Claude marker when no native completion signal arrives", async () => {
  const harness = createInteractiveRuntimeHarness({
    claudeRunBehavior: async (_prompt, handlers) => {
      harness.setClaudeSessionId("claude-marker");
      handlers.onSessionId("claude-marker");
      handlers.onAssistantDelta("[final_answer] 你好！");
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ cli: "claude", tabId: "tab-claude-marker", sessionId: "session-claude-marker" }),
  );

  const messages = harness.messagesBySession.get("session-claude-marker") ?? [];
  assert.equal(harness.runStatusEvents.at(-1)?.status, "end");
  assert.equal(messages.some((message) => String(message.content).includes("run.missingFinalConclusionRetryReason")), false);
});

test("interactive runtime host accepts a Codex phase-null reply after it is promoted", async () => {
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      harness.setCodexThreadId("thread-phase-null");
      handlers.onThreadId("thread-phase-null");
      handlers.onAssistantDelta("Hi! I am ready.");
      handlers.onAssistantDelta("", { codexFinalAnswer: true });
      handlers.onTurnCompleted?.({
        threadId: "thread-phase-null",
        turnId: "turn-phase-null",
        status: "completed",
      });
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ tabId: "tab-phase-null", sessionId: "session-phase-null" }),
  );

  const messages = harness.messagesBySession.get("session-phase-null") ?? [];
  assert.equal(harness.runStatusEvents.at(-1)?.status, "end");
  assert.equal(messages.some((message) => String(message.content).includes("run.missingFinalConclusionRetryReason")), false);
  assert.ok(messages.some((message) => message.role === "assistant" && message.codexFinalAnswer === true));
});

test("interactive runtime passes a complete Vibe tool frame from a normal Vibe final bubble", async () => {
  const challenge = "current-challenge";
  const content = `[final_answer]\n[vibe_tool_calls:${challenge}]\n[{"callId":"list-1","tool":"vibe_list_clis","input":{}}]\n[/vibe_tool_calls]`;
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async (_prompt, handlers) => {
      harness.setCodexThreadId("thread-vibe-frame");
      handlers.onThreadId("thread-vibe-frame");
      handlers.onAssistantDelta(content, { codexFinalAnswer: true });
      handlers.onTurnCompleted?.({ threadId: "thread-vibe-frame", turnId: "turn-vibe-frame", status: "completed" });
    },
  });
  let received: string | undefined;
  const attempts: Array<Record<string, unknown> | undefined> = [];

  await harness.host.runPromptInteractive(createPromptInput({
    isVibeFinalFrame: value => value.includes(`[vibe_tool_calls:${challenge}]`),
    onVibeFinal: final => { received = final.content; return true; },
    vibeParentTrace: (phase, fields) => { if (phase === "interactive-attempt") attempts.push(fields); },
  }), createTarget({ tabId: "tab-vibe-frame", sessionId: "session-vibe-frame" }));

  assert.equal(received, content);
  assert.equal(harness.runStatusEvents.some(event => event.status === "end"), false);
  assert.deepEqual(attempts, [{ runId: harness.taskRecords[0].id, attempt: 1, retryCount: 0 }]);
  assert.equal(harness.taskRecords[0]?.status, "end");
  assert.deepEqual(harness.completionNotificationEligibility, [false]);
});

test("Grok child reaches the restricted adapter from runPrompt only with matching bindings and keeps its newly adopted session", { timeout: 5000 }, async (context) => {
  const source = ts.createSourceFile("extension.ts", readFileSync(path.join(process.cwd(), "src/extension.ts"), "utf8"), ts.ScriptTarget.Latest, true);
  const entryFunctions = ["rememberConversationTaskSummarySubmission", "runPrompt", "runPromptQueued", "runPromptNow"].map(name => {
    const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(declaration, `missing production ${name}`);
    return declaration.getText(source);
  });
  const entry = ts.transpileModule([...entryFunctions, "runPrompt;"].join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const { supportsInteractiveLaunch } = require("../../extensionHost/interactiveLaunchStrategy");
  const { shouldUseClassicLoopProjectInstructions } = require("../../extensionHost/promptExecutionShared");
  const { createSubtaskWorkspacePolicy } = require("../../extensionHost/subtaskWorkspace");
  const { createPromptAutoRepairController } = require("../../extensionHost/promptAutoRepair");
  const { PromptRunHandoff } = require("../../extensionHost/promptRunHandoff");
  const { createLoopMainSessionActivityTracker } = require("../../extensionHost/loopMainSessionIdle");
  const { resolveCompletedLoopSubtaskTabBinding } = require("../../extensionHost/loopSubtaskTabs");
  const { getErrorInfo, isAbortErrorInfo } = require("../../promptRetry");
  const runThroughEntry = (harness: ReturnType<typeof createInteractiveRuntimeHarness>, input: PromptRunInput, target: PromptRunTarget) => {
    if (!harness.tabs.has(target.tabId)) {
      harness.tabs.set(target.tabId, { id: target.tabId, cli: target.cli, sessionId: target.sessionId,
        sessionIdByCli: { [target.cli]: target.sessionId }, createdAt: Date.now() });
    }
    const runPrompt = runInNewContext(entry, {
      isExtensionDeactivating: false,
      activeWorkspaceKey: "test-workspace",
      prepareSubtaskWorkspace: createSubtaskWorkspacePolicy(),
      workspaceSettings: { worktreeEnabled: true },
      resolveWorkspaceCwd: () => workspaceCwd,
      vscode: { workspace: { isTrusted: true } },
      resolvePromptRunTarget: () => ({ ...target }),
      getConversationTabById: (tabId: string) => harness.tabs.get(tabId),
      getConversationTabSessionIdForCli: (tab: ConversationTabRecord, cli: CliName) => tab.sessionIdByCli?.[cli] ?? null,
      assertPromptTargetAvailable: () => undefined,
      resolveCompletedLoopSubtaskTabBinding,
      completedLoopSubtaskTabs: { bindPrompt: () => undefined },
      createPerformanceTrace: () => ({ start: () => () => undefined, measure: (_phase: string, work: () => unknown) => work() }),
      promptRunHandoff: new PromptRunHandoff(),
      loopMainSessionActivity: createLoopMainSessionActivityTracker(),
      takeOverSessionForTab: async () => true,
      shouldAwaitCliCommandAutoRepair: () => false,
      getCliCommand: () => "grok",
      loopMainQuestionQueue: { getCompaction: () => undefined },
      loopSubtaskAutoCompactions: { wait: async () => undefined },
      isTabRunActive: (tabId: string) => harness.activeRunsByTabId.has(tabId),
      sessionLifecycleController: { prepareSessionForPromptRun: () => null },
      scheduleLogRetentionCleanup: () => undefined,
      promptAutoRepairController: createPromptAutoRepairController(),
      configApplyQueue: { waitForIdle: async () => true },
      getActiveConfigIdForCli: () => "config-main",
      loadConfigState: async () => ({ activeConfigId: "config-main" }),
      runPromptInteractive: harness.host.runPromptInteractive,
      appendSystemMessageForPromptTarget: () => undefined,
      sendRunStatusForTab: () => undefined,
      logError: async () => undefined,
      supportsInteractiveLaunch, shouldUseClassicLoopProjectInstructions, getErrorInfo, isAbortErrorInfo,
    }) as (input: PromptRunInput, options: { targetTabId: string; performanceMode: "vibe" }) => Promise<void>;
    return runPrompt(input, { targetTabId: target.tabId, performanceMode: "vibe" });
  };
  const workspaceCwd = realpathSync(process.cwd());
  const boundary = { kind: "read-only" as const };
  const prepareLaunch = context.mock.fn<NonNullable<PromptInteractiveRuntimeDeps["resolveGrokDelegationLaunch"]>>(
    async () => ({ model: "grok-test", sandboxProfile: "read-only" }),
  );
  const effective = {
    acpSessionId: "native-grok-child", model: "grok-test", thinkingMode: "high", resumed: false,
    retainedLocalSessionId: null,
    sandbox: { profile: "read-only" as const, cwd: workspaceCwd, command: "grok", acpHandshakeComplete: true },
  };
  const baseDeps: Partial<PromptInteractiveRuntimeDeps> = {
    getWorkspaceKey: () => "test-workspace",
    readSharedConfigSelection: async () => ({ ready: true, configId: "config-main", revision: "grok-revision" }),
    resolveWorkspaceCwd: () => workspaceCwd,
  };
  const beforeSend = context.mock.fn<NonNullable<PromptRunInput["vibeChild"]>["verifyBeforeSend"]>(async () => undefined);
  const started = context.mock.fn();
  const child: NonNullable<PromptRunInput["vibeChild"]> = {
    workspaceKey: "test-workspace", configId: "config-main", boundary, permission: "read",
    requiresSessionVerification: true, model: "grok-test", thinkingMode: "high",
    recheckGrant: async () => undefined, verifyBeforeSend: beforeSend,
    onStarted: started, onWaitingUser: () => undefined,
  };
  const input = createPromptInput({
    vibeChild: child, model: "grok-test", thinkingModeOverride: "high", throwOnError: true, cliCommandRepairAttempted: true,
  });
  const target = createTarget({ cli: "grok", sessionId: null });
  const noResolver = createInteractiveRuntimeHarness({ runtimeDeps: baseDeps });
  await assert.rejects(runThroughEntry(noResolver, input, target), { code: "PERMISSION_UNAVAILABLE" });

  const driver = createInteractiveRuntimeHarness({ runtimeDeps: {
    ...baseDeps,
    resolveGrokDelegationLaunch: prepareLaunch,
    adoptSessionId: (cli, sessionId, tabId) => {
      const tab = driver.tabs.get(tabId!)!;
      tab.sessionId = sessionId;
      tab.sessionIdByCli[cli] = sessionId;
    },
  } });
  await assert.rejects(runThroughEntry(driver,
    { ...input, vibeChild: { ...child, workspaceKey: "other-workspace" } }, target,
  ), { code: "STALE_OPTIONS" });
  await assert.rejects(runThroughEntry(driver,
    { ...input, vibeChild: { ...child, permission: "write" } }, target,
  ), { code: "PERMISSION_UNAVAILABLE" });
  await assert.rejects(runThroughEntry(driver,
    input, { ...target, sessionId: "existing-session", tabId: "existing-child" },
  ), { code: "STALE_OPTIONS" });
  assert.equal(prepareLaunch.mock.callCount(), 0);

  let evidence: typeof effective | undefined;
  context.mock.method(GrokInteractiveRunner.prototype, "start", async () => effective);
  context.mock.method(GrokInteractiveRunner.prototype, "readSessionEvidence", () => evidence);
  const send = context.mock.method(GrokInteractiveRunner.prototype, "prompt", async (_prompt: string, handlers?: GrokStreamHandlers) => {
    assert.equal(beforeSend.mock.callCount(), 1);
    assert.equal(started.mock.callCount(), 1);
    handlers?.onAssistantDelta?.("Grok 委派结果");
    handlers?.onComplete?.({ stopReason: "end_turn" });
    return { stopReason: "end_turn" };
  });
  await assert.rejects(runThroughEntry(driver, input, target), { code: "STALE_OPTIONS" });
  assert.equal(send.mock.callCount(), 0);
  assert.equal(beforeSend.mock.callCount(), 0);
  assert.equal(started.mock.callCount(), 0);

  evidence = effective;
  await assert.rejects(runThroughEntry(driver, input, { ...target, tabId: "verified-child" }), { code: "STALE_OPTIONS" });
  assert.equal(send.mock.callCount(), 0);
  assert.equal(beforeSend.mock.callCount(), 0);
  assert.equal(started.mock.callCount(), 0);
  assert.deepEqual(prepareLaunch.mock.calls[1].arguments[0], {
    workspaceKey: "test-workspace", cwd: workspaceCwd, configId: "config-main", boundary, model: "grok-test", thinkingMode: "high",
  });
  assert.equal(evidence.sandbox.acpHandshakeComplete, true);
  assert.equal(evidence.sandbox.profile, "read-only");
  assert.equal(evidence.sandbox.cwd, workspaceCwd);

  // Exercise the actual entry and prompt builder, replacing only the isolated model transport.
  assert.ok(configurePromptRuleIndex(workspaceCwd, "indexed"));
  context.after(() => { configurePromptRuleIndex(workspaceCwd, "full"); });
  const modelTurn = require("../../extensionHost/vibeGrokModelTurn") as typeof import("../../extensionHost/vibeGrokModelTurn");
  const isolated = context.mock.method(modelTurn, "runVibeGrokModelTurn", async (params: Parameters<typeof modelTurn.runVibeGrokModelTurn>[0]) => {
    await params.beforeSend("isolated-child-session");
    return "[final_answer] 核对完毕。";
  });
  prepareLaunch.mock.mockImplementation(async () => ({
    model: "grok-test", sandboxProfile: "read-only" as const, isolatedCommand: "grok",
  }));
  await runThroughEntry(driver, input, { ...target, tabId: "isolated-child" });
  assert.equal(isolated.mock.callCount(), 1);
  const { prompt } = isolated.mock.calls[0].arguments[0];
  assert.match(prompt, /修改界面时核对信息层级/);
  assert.doesNotMatch(prompt, /RULES_UNREADABLE|规则根目录|todo_write/);
  assert.equal(started.mock.callCount(), 1);
  assert.equal(beforeSend.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 0);
});

test("DSH Vibe runtime rejects a profile revision change before preparing the child launch", async () => {
  let selectionReads = 0;
  let modelResolutions = 0;
  let launchPreparations = 0;
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
    getWorkspaceKey: () => "test-workspace",
    resolveWorkspaceCwd: () => process.cwd(),
    readSharedConfigSelection: async () => {
      selectionReads += 1;
      return { ready: true, configId: "config-main", revision: selectionReads === 1 ? "revision-1" : "revision-2" };
    },
    resolveDshModelWireForRun: async () => {
      modelResolutions += 1;
      return "provider/model";
    },
    prepareDshInteractiveLaunch: async () => {
      launchPreparations += 1;
      return { agentArgs: [], env: {}, isolatedHome: "/isolated/dsh-home" };
    },
  } });
  let verificationCalls = 0;
  const verifyBeforeSend: NonNullable<PromptRunInput["vibeChild"]>["verifyBeforeSend"] = async () => {
    verificationCalls += 1;
  };
  const input = createPromptInput({
    vibeChild: {
      workspaceKey: "test-workspace", configId: "config-main", permission: "read",
      boundary: { kind: "read-only" }, requiresSessionVerification: true,
      recheckGrant: async () => undefined, verifyBeforeSend, onStarted: () => undefined, onWaitingUser: () => undefined,
    },
  });

  await assert.rejects(
    harness.host.runPromptInteractive(input, createTarget({ cli: "dsh", sessionId: null })),
    { code: "STALE_OPTIONS" },
  );
  assert.equal(selectionReads, 2);
  assert.equal(modelResolutions, 0);
  assert.equal(launchPreparations, 0);
  assert.equal(verificationCalls, 0);
});

test("DSH Vibe runtime rejects a profile revision change after launch preparation", async () => {
  let selectionReads = 0;
  let modelResolutions = 0;
  let launchPreparations = 0;
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
    getWorkspaceKey: () => "test-workspace",
    resolveWorkspaceCwd: () => process.cwd(),
    readSharedConfigSelection: async () => {
      selectionReads += 1;
      return { ready: true, configId: "config-main", revision: selectionReads < 4 ? "revision-1" : "revision-2" };
    },
    resolveDshModelWireForRun: async () => {
      modelResolutions += 1;
      return "provider/model";
    },
    prepareDshInteractiveLaunch: async () => {
      launchPreparations += 1;
      return { agentArgs: [], env: {}, isolatedHome: "/isolated/dsh-home" };
    },
  } });
  const input = createPromptInput({
    vibeChild: {
      workspaceKey: "test-workspace", configId: "config-main", permission: "read",
      boundary: { kind: "read-only" }, requiresSessionVerification: true,
      recheckGrant: async () => undefined, verifyBeforeSend: async () => undefined,
      onStarted: () => undefined, onWaitingUser: () => undefined,
    },
  });

  await assert.rejects(
    harness.host.runPromptInteractive(input, createTarget({ cli: "dsh", sessionId: null })),
    { code: "STALE_OPTIONS" },
  );
  assert.equal(selectionReads, 4);
  assert.equal(modelResolutions, 1);
  assert.equal(launchPreparations, 1);
  assert.equal(harness.activeRunsByTabId.size, 0);
});

test("interactive runtime host retries a Claude error result even when assistant text exists", async () => {
  const harness = createInteractiveRuntimeHarness({
    claudeRunBehavior: async (_prompt, handlers) => {
      harness.setClaudeSessionId("claude-error-result");
      handlers.onSessionId("claude-error-result");
      handlers.onAssistantDelta("模型暂时不可用。");
      handlers.onEvent?.({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["upstream failed"] });
    },
  });

  const runPromise = harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ cli: "claude", tabId: "tab-claude-error", sessionId: "session-claude-error" }),
  );
  await waitForSessionMessage(
    () => harness.messagesBySession.get("session-claude-error") ?? [],
    (message) => String(message.content).includes("run.missingFinalConclusionRetryReason"),
  );
  harness.activeRunsByTabId.get("tab-claude-error")?.stop();
  await runPromise;
  assert.equal(harness.runStatusEvents.some((event) => event.status === "end"), false);
});

test("interactive runtime host does not accept a Claude result that ends on a tool call", async () => {
  const harness = createInteractiveRuntimeHarness({
    claudeRunBehavior: async (_prompt, handlers) => {
      harness.setClaudeSessionId("claude-tool");
      handlers.onSessionId("claude-tool");
      handlers.onAssistantDelta("我先查一下。");
      handlers.onTrace("tool: WebSearch", "tool-use");
      handlers.onEvent?.({ type: "result", subtype: "success", is_error: false });
    },
  });

  const runPromise = harness.host.runPromptInteractive(
    createPromptInput({ }),
    createTarget({ cli: "claude", tabId: "tab-claude-tool", sessionId: "session-claude-tool" }),
  );
  await waitForSessionMessage(
    () => harness.messagesBySession.get("session-claude-tool") ?? [],
    (message) => String(message.content).includes("run.missingFinalConclusionRetryReason"),
  );
  harness.activeRunsByTabId.get("tab-claude-tool")?.stop();
  await runPromise;
  assert.equal(harness.runStatusEvents.some((event) => event.status === "end"), false);
});

test("interactive runtime host converts Claude natural clarification replies into human interaction forms", async () => {
  let runCount = 0;
  const harness = createInteractiveRuntimeHarness({
    humanInteractionSubmission: (request) => ({
      interactionId: request.interactionId,
      tabId: request.tabId,
      status: "completed",
      values: {
        answer_1: "秋天",
        answer_2: "古风",
      },
    }),
    claudeRunBehavior: async (prompt, handlers) => {
      runCount += 1;
      harness.setClaudeSessionId("claude-natural-human");
      handlers.onSessionId("claude-natural-human");
      if (runCount === 1) {
        assert.match(prompt, /Human interaction requirement for Vibe tasks/);
        handlers.onAssistantDelta([
          "[final_answer] 可以。请先回答：",
          "1. 主题是什么？",
          "2. 希望什么风格？",
        ].join("\n"));
        return;
      }
      assert.match(prompt, /已提交补充信息/);
      assert.match(prompt, /主题是什么？：秋天/);
      assert.match(prompt, /希望什么风格？：古风/);
      handlers.onAssistantDelta("[final_answer] 秋风入纸，古意成诗。");
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({
      displayPrompt: "写一首诗，你来问我一些要求帮你更精准写出我想要的诗",
      modelPrompt: "写一首诗，你来问我一些要求帮你更精准写出我想要的诗",
    }),
    createTarget({ cli: "claude", tabId: "tab-claude-natural-human", sessionId: "session-claude-natural-human" }),
  );

  const messages = harness.messagesBySession.get("session-claude-natural-human") ?? [];
  assert.equal(runCount, 2);
  assert.equal(harness.humanInteractionRequests.length, 1);
  assert.deepEqual(
    harness.humanInteractionRequests[0]?.formFields.map((field) => field.label),
    ["主题是什么？", "希望什么风格？"],
  );
  assert.ok(harness.panelMessages.some((message) => message.type === "removeMessage" && message.tabId === "tab-claude-natural-human"));
  assert.ok(messages.some((message) => message.role === "system" && message.content === "run.humanInteractionWaiting"));
  assert.ok(messages.some((message) => message.role === "user" && message.content.includes("主题是什么？：秋天")));
  assert.ok(messages.some((message) => message.role === "assistant" && message.content === "[final_answer] 秋风入纸，古意成诗。"));
  assert.equal(messages.some((message) => message.role === "assistant" && message.content.includes("请先回答")), false);
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "end"]);
});

test("interactive runtime host preserves lettered natural clarification options", async () => {
  let runCount = 0;
  const harness = createInteractiveRuntimeHarness({
    humanInteractionSubmission: (request) => ({
      interactionId: request.interactionId,
      tabId: request.tabId,
      status: "completed",
      values: {
        answer_1: "自然 / 四季",
        answer_2: "温柔治愈",
      },
    }),
    codexRunBehavior: async (prompt, handlers) => {
      runCount += 1;
      harness.setCodexThreadId("thread-natural-options");
      handlers.onThreadId("thread-natural-options");
      if (runCount === 1) {
        handlers.onAssistantDelta([
          "[final_answer] 可以。你按下面格式回复选项即可，比如：1A 2C。",
          "1. **主题想写什么？**",
          "A. 爱情 / 思念",
          "B. 人生 / 成长",
          "C. 自然 / 四季",
          "2. **情绪基调？** A. 温柔治愈 B. 孤独克制 C. 热烈浪漫",
        ].join("\n"), { codexFinalAnswer: true });
        return;
      }
      assert.match(prompt, /主题想写什么？：自然 \/ 四季/);
      assert.match(prompt, /情绪基调？：温柔治愈/);
      handlers.onAssistantDelta("[final_answer] 春风拂过四季。", { codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({
      displayPrompt: "写一首诗，你来问我一些要求帮你更精准写出我想要的诗",
      modelPrompt: "写一首诗，你来问我一些要求帮你更精准写出我想要的诗",
    }),
    createTarget({ tabId: "tab-natural-options", sessionId: "session-natural-options" }),
  );

  assert.equal(runCount, 2);
  assert.equal(harness.humanInteractionRequests.length, 1);
  assert.deepEqual(
    harness.humanInteractionRequests[0]?.formFields.map((field) => ({
      label: field.label,
      type: field.type,
      options: field.options?.map((option) => option.label) ?? [],
    })),
    [
      {
        label: "主题想写什么？",
        type: "radio",
        options: ["爱情 / 思念", "人生 / 成长", "自然 / 四季"],
      },
      {
        label: "情绪基调？",
        type: "radio",
        options: ["温柔治愈", "孤独克制", "热烈浪漫"],
      },
    ],
  );
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "end"]);
});

test("interactive runtime host stops when natural-language human interaction is rejected", async () => {
  let runCount = 0;
  const harness = createInteractiveRuntimeHarness({
    humanInteractionSubmission: (request) => ({
      interactionId: request.interactionId,
      tabId: request.tabId,
      status: "aborted",
      values: {},
    }),
    codexRunBehavior: async (_prompt, handlers) => {
      runCount += 1;
      harness.setCodexThreadId("thread-natural-stop");
      handlers.onThreadId("thread-natural-stop");
      handlers.onAssistantDelta([
        "[final_answer] 可以。请先回答：",
        "1. 主题是什么？",
        "2. 希望什么风格？",
      ].join("\n"), { codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({
      displayPrompt: "写一首诗，你来问我一些要求帮你更精准写出我想要的诗",
      modelPrompt: "写一首诗，你来问我一些要求帮你更精准写出我想要的诗",
    }),
    createTarget({ tabId: "tab-natural-stop", sessionId: "session-natural-stop" }),
  );

  const messages = harness.messagesBySession.get("session-natural-stop") ?? [];
  assert.equal(runCount, 1);
  assert.equal(harness.humanInteractionRequests.length, 1);
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "stopped"]);
  assert.deepEqual(harness.taskRecords.map((record) => record.status), ["stopped"]);
  assert.deepEqual(harness.memoryPersistStatuses, ["stopped"]);
  assert.equal(harness.canceledHumanInteractionTabs.length, 1);
  assert.ok(messages.some((message) => message.role === "user" && message.content === "用户已拒绝补充信息。"));
  assert.ok(messages.some((message) => message.role === "system" && message.content === "run.humanInteractionRejected"));
  assert.equal(messages.some((message) => message.role === "assistant" && message.content.includes("请先回答")), false);
});

test("interactive runtime host stops when Codex human interaction is rejected", async () => {
  const harness = createInteractiveRuntimeHarness({
    humanInteractionSubmission: {
      interactionId: "ask-stop",
      tabId: "tab-human-stop",
      status: "aborted",
      values: {},
    },
    codexRunBehavior: async (_prompt, handlers) => {
      harness.setCodexThreadId("thread-human-stop");
      handlers.onThreadId("thread-human-stop");
      await handlers.onRequest?.({
        method: "mcpServer/elicitation/request",
        params: {
          id: "ask-stop",
          title: "Need decision",
          message: "Should this continue?",
          fields: [{ id: "decision", label: "Decision", type: "textarea", required: true }],
        },
      });
      handlers.onAssistantDelta("[final_answer] should not render", { codexFinalAnswer: true });
    },
  });

  await harness.host.runPromptInteractive(
    createPromptInput({
      displayPrompt: "reject human context",
      modelPrompt: "reject human context",
    }),
    createTarget({ tabId: "tab-human-stop", sessionId: "session-human-stop" }),
  );

  const messages = harness.messagesBySession.get("session-human-stop") ?? [];
  assert.equal(harness.humanInteractionRequests.length, 1);
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "stopped"]);
  assert.deepEqual(harness.taskRecords.map((record) => record.status), ["stopped"]);
  assert.deepEqual(harness.memoryPersistStatuses, ["stopped"]);
  assert.equal(harness.canceledHumanInteractionTabs.length, 1);
  assert.ok(messages.some((message) => message.role === "user" && message.content === "用户已拒绝补充信息。"));
  assert.ok(messages.some((message) => message.role === "system" && message.content === "run.humanInteractionRejected"));
  assert.equal(messages.some((message) => message.content === "[final_answer] should not render"), false);
});

// interactive-cli-command-start-failed is emitted through logError, a separate export from logEssential.
function captureLoggerErrors(t: test.TestContext): Array<{ event: string; data: unknown }> {
  const diagnosticLogs: Array<{ event: string; data: unknown }> = [];
  t.mock.method(logger, "logError", (event: string, data?: unknown) => {
    diagnosticLogs.push({ event, data });
    return Promise.resolve();
  });
  return diagnosticLogs;
}

function assertCommandNotFoundDiagnostic(
  diagnosticLogs: Array<{ event: string; data: unknown }>,
  expected: {
    loopTaskId: string | null;
    tabId: string;
    sessionId: string;
    promptText: string;
  },
): void {
  const commandFailure = diagnosticLogs.find((entry) => entry.event === "interactive-cli-command-start-failed");
  const data = commandFailure?.data as Record<string, unknown> | undefined;
  assert.ok(data);
  assert.equal(data.reason, "command-not-found");
  assert.equal(data.loopTaskId, expected.loopTaskId);
  assert.equal(data.cli, "codex");
  assert.equal(data.tabId, expected.tabId);
  assert.equal(data.sessionId, expected.sessionId);
  assert.equal(typeof data.runId, "string");
  for (const entry of diagnosticLogs) {
    const fields = (entry.data ?? {}) as Record<string, unknown>;
    assert.equal(JSON.stringify(fields).includes(expected.promptText), false, entry.event);
    for (const key of ["displayPrompt", "modelPrompt", "prompt", "args", "env", "command", "stdin", "capabilities"]) {
      assert.equal(Object.prototype.hasOwnProperty.call(fields, key), false, `${entry.event}.${key}`);
    }
  }
}

test("interactive runtime host logs command-not-found diagnostics before surfacing runner failures", async (t) => {
  const diagnosticLogs = captureLoggerErrors(t);
  const spawnError = new Error("Codex app-server 异常退出（code 127）：codex: command not found");
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async () => {
      throw spawnError;
    },
  });

  await assert.rejects(
    harness.host.runPromptInteractive(
      createPromptInput({ displayPrompt: "fail interactive", modelPrompt: "fail interactive", cliCommandRepairAttempted: true }),
      createTarget({ tabId: "tab-error", sessionId: "session-error" }),
    ),
    /command not found/,
  );

  const messages = harness.messagesBySession.get("session-error") ?? [];
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "error"]);
  assert.equal(harness.runStatusEvents.at(-1)?.tabId, "tab-error");
  assert.deepEqual(harness.taskRecords.map((record) => record.status), ["error"]);
  assert.equal(harness.taskRecords.at(-1)?.sessionId, "session-error");
  assert.equal(harness.taskRecords.at(-1)?.loopTaskId, undefined);
  assert.deepEqual(harness.memoryPersistStatuses, ["error"]);
  assert.equal(harness.activeRunsByTabId.size, 0);
  assert.ok(messages.some((message) => message.role === "system" && message.content.includes("command not found")));
  assert.ok(harness.persistedMessages.some((item) => item.sessionId === "session-error"));
  assertCommandNotFoundDiagnostic(diagnosticLogs, {
    loopTaskId: null,
    tabId: "tab-error",
    sessionId: "session-error",
    promptText: "fail interactive",
  });
});

test("interactive runtime host stops an active runner and persists the stopped turn", async () => {
  const runStarted = createDeferred();
  const runnerReleased = createDeferred();
  const harness = createInteractiveRuntimeHarness({
    codexRunBehavior: async () => {
      runStarted.resolve();
      await runnerReleased.promise;
    },
  });

  const runPromise = harness.host.runPromptInteractive(
    createPromptInput({ displayPrompt: "stop interactive", modelPrompt: "stop interactive" }),
    createTarget({ tabId: "tab-stop", sessionId: "session-stop" }),
  );
  await runStarted.promise;

  const activeRun = harness.activeRunsByTabId.get("tab-stop");
  assert.ok(activeRun);
  activeRun.stop();
  runnerReleased.resolve();
  await runPromise;

  const messages = harness.messagesBySession.get("session-stop") ?? [];
  assert.equal(harness.codexStopCalls, 1);
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "stopped"]);
  assert.deepEqual(harness.taskRecords.map((record) => record.status), ["stopped"]);
  assert.deepEqual(harness.memoryPersistStatuses, []);
  assert.equal(harness.activeRunsByTabId.size, 0);
  assert.ok(messages.some((message) => message.role === "system" && message.content === "run.stoppedByUser"));
  assert.ok(harness.persistedMessages.some((item) => item.sessionId === "session-stop" && item.messages.some((message) => message.content === "run.stoppedByUser")));
});


test("persists each prompt's execution model when a conversation switches models", async () => {
  const harness = createInteractiveRuntimeHarness();
  await harness.host.runPromptInteractive(createPromptInput({ model: "gpt-5.5" }), createTarget());
  await harness.host.runPromptInteractive(createPromptInput({ model: "gpt-6.1-sol" }), createTarget());
  const saved = harness.persistedMessages.at(-1)?.messages.filter((message) => message.role === "user");
  assert.deepEqual(saved?.map((message) => message.executionModel), ["gpt-5.5", "gpt-6.1-sol"]);
});

test("updates and persists a preloaded prompt model in its target tab", async () => {
  const harness = createInteractiveRuntimeHarness();
  const message: ChatMessage = { id: "preloaded", role: "user", content: "run interactive task", createdAt: 123 };
  harness.messagesBySession.set("session-1", [message]);
  await harness.host.runPromptInteractive(createPromptInput({ preloadedUserMessageId: message.id }), createTarget());
  const saved = harness.persistedMessages.at(-1)?.messages.filter((item) => item.role === "user");
  assert.equal(saved?.length, 1);
  assert.equal(saved?.[0]?.executionModel, "gpt-5.5");
  assert.equal(saved?.[0]?.createdAt, 123);
  assert.ok(harness.panelMessages.some((payload) => payload.type === "replaceMessage" && payload.tabId === "tab-1"
    && (payload.message as ChatMessage).executionModel === "gpt-5.5"));
});

test("records unresolved CLI defaults explicitly and keeps the model after a failed execution", async () => {
  const harness = createInteractiveRuntimeHarness({ selectedModel: null, codexRunBehavior: async () => { throw Object.assign(new Error("spawn codex ENOENT"), { code: "ENOENT" }); } });
  await assert.rejects(harness.host.runPromptInteractive(createPromptInput(), createTarget()), /ENOENT/);
  assert.equal(harness.persistedMessages.at(-1)?.messages.find((message) => message.role === "user")?.executionModel, null);
  assert.ok(harness.runStatusEvents.some((event) => event.status === "error"));
});

test("host-pinned CLI default and Claude off do not inherit a different visible model or thinking mode", async () => {
  const codex = createInteractiveRuntimeHarness({ selectedModel: "visible-model" });
  await codex.host.runPromptInteractive(createPromptInput({ executionProfile: { configId: "config-1", model: null, thinkingMode: "high" }, thinkingModeOverride: "high" }), createTarget());
  assert.equal(codex.persistedMessages.at(-1)?.messages.find((message) => message.role === "user")?.executionProfile?.model, null);
  const claude = createInteractiveRuntimeHarness({ runtimeDeps: { getEffectiveThinkingMode: () => "on" } });
  await claude.host.runPromptInteractive(createPromptInput({ model: "claude-model", thinkingModeOverride: "off",
    executionProfile: { configId: "config-1", model: "claude-model", thinkingMode: "off" } }), { ...createTarget(), cli: "claude" });
  assert.equal(claude.persistedMessages.at(-1)?.messages.find((message) => message.role === "user")?.executionProfile?.thinkingMode, "off");
});

test("ordinary local-only Codex history still requires the shared resume check", async () => {
  let resumeChecks = 0;
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: {
    resolveInteractiveSessionForResume: async (_cli, sessionId) => {
      resumeChecks++; assert.equal(sessionId, "local_leader"); return undefined;
    },
  } });
  await harness.host.runPromptInteractive(createPromptInput({ taskRole: "main", loopTaskId: "leader-task" }),
    createTarget({ sessionId: "local_leader" }));
  assert.equal(resumeChecks, 1);
  assert.equal(harness.codexRunnerCreateCalls, 0);
  assert.deepEqual(harness.taskRecords, []);
});

// Match the production Loop policy: a native completed turn needs no explicit
// final marker. Use real translations and the shared completion formatter.
const productionConclusionDeps: Partial<PromptInteractiveRuntimeDeps> = {
  shouldRequireExplicitFinalAnswerForRun: (input) => !input.loopTaskId,
  t: translate,
  buildTaskRunCompletionText: (status, duration) => buildTaskRunCompletionText(status, duration, {
    failed: translate("run.failed"), stopped: translate("run.stopped"), completed: translate("run.completed"),
    failedWithDuration: (duration) => translate("run.failedWithDuration", { duration }),
    stoppedWithDuration: (duration) => translate("run.stoppedWithDuration", { duration }),
    completedWithDuration: (duration) => translate("run.completedWithDuration", { duration }),
  }),
};

function observeHiddenRetries(t: test.TestContext) {
  const retry = require("../../promptRetry") as typeof import("../../promptRetry");
  return {
    // Keep a regression deterministic: the old loop would perform all retries
    // without sleeping, rather than pass because a one-use closure throws.
    wait: t.mock.method(retry, "waitForHiddenRetryDelay", async () => true),
    queued: t.mock.method(retry, "buildHiddenRetryQueuedMessage"),
    started: t.mock.method(retry, "buildHiddenRetryStartedMessage"),
  };
}

function assertNoHiddenRetries(retries: ReturnType<typeof observeHiddenRetries>, harness: ReturnType<typeof createInteractiveRuntimeHarness>) {
  assert.equal(retries.wait.mock.callCount(), 0);
  assert.equal(retries.queued.mock.callCount(), 0);
  assert.equal(retries.started.mock.callCount(), 0);
  const messages = harness.messagesBySession.get("session-1") ?? [];
  assert.equal(messages.some((m) => /自动继续|自动重试|替换 Owner/.test(m.content)), false);
}

for (const loop of [false, true]) test(`ordinary ${loop ? "Loop employee" : "interactive"} missing conclusion still queues and starts a retry`, async (t) => {
  const retries = observeHiddenRetries(t);
  let calls = 0;
  const harness = createInteractiveRuntimeHarness({ runtimeDeps: productionConclusionDeps, codexRunBehavior: async (_prompt, handlers) => {
    calls++;
    if (calls === 2) await handlers.onAssistantDelta("[final_answer] 完成", { codexFinalAnswer: true });
  } });
  await harness.host.runPromptInteractive(loop ? createPromptInput({ taskRole: "subtask", loopTaskId: "loop-task" }) : createPromptInput(), createTarget());
  assert.equal(calls, 2);
  assert.equal(retries.wait.mock.callCount(), 1);
  assert.equal(retries.queued.mock.callCount(), 1);
  assert.equal(retries.started.mock.callCount(), 1);
  const messages = harness.messagesBySession.get("session-1") ?? [];
  assert.ok(messages.some((m) => m.content.includes("自动继续")));
  assert.ok(messages.some((m) => m.content.includes("次自动重试")));
  assert.deepEqual(harness.runStatusEvents.map((event) => event.status), ["start", "end"]);
});
