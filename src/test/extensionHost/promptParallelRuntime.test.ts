import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";

import type { RunProcess } from "../../cli/commandRunner";
import type { TaskRunRecord, TaskRunStatus } from "../../promptRunState";
import type { SubagentProgressStatus } from "../../subagentProgress";
import type { ChatMessage } from "../../webview/types";
import type { ClassicLoopMainReply, PromptRunInput, PromptRunTarget } from "../../promptRunTypes";
import type { HumanInteractionRequest, HumanInteractionSubmission } from "../../humanInteraction";

installVscodeMock();

const {
  createPromptParallelRuntimeHost,
} = require("../../extensionHost/promptParallelRuntime") as typeof import("../../extensionHost/promptParallelRuntime");
const {
  appendOpenCodeFinalTextToTabStream,
  consumeOpenCodeTabStreamChunk,
  createOpenCodeTabStreamState,
} = require("../../openCodeTabStream") as typeof import("../../openCodeTabStream");
const { appendBoundedUtf8Text } = require("../../boundedText") as typeof import("../../boundedText");
const { parseOpenCodeRunOutput } = require("../../cli/commandRunner") as typeof import("../../cli/commandRunner");
const {
  getAttemptFailureMessage,
  HIDDEN_RETRY_MAX_RETRIES,
  isHiddenRetryEligibleAttempt,
} = require("../../promptRetry") as typeof import("../../promptRetry");
const { resetHiddenRetryCountOnRecoveredReply } = require("../../hiddenRetry") as typeof import("../../hiddenRetry");

type PromptParallelRuntimeDeps = Parameters<typeof createPromptParallelRuntimeHost>[0];
type RunCliStream = NonNullable<PromptParallelRuntimeDeps["runCliStream"]>;
type RunCliStreamHandlers = Parameters<RunCliStream>[2];
type OpenCodeRunOutput = ReturnType<NonNullable<PromptParallelRuntimeDeps["parseOpenCodeRunOutput"]>>;

const TAB_ID = "tab-1";

type RunStatusEvent = {
  tabId: string;
  status: "start" | "end" | "error" | "stopped";
  options?: {
    message?: string;
    prompt?: string;
    startedAt?: number;
  };
};

function createPromptInput(overrides: Partial<PromptRunInput> = {}): PromptRunInput {
  return {
    displayPrompt: "Implement the runtime node",
    modelPrompt: "Implement the runtime node",
    contextTags: [],
    taskRole: "subtask",
    loopTaskId: "loop-task-1",
    loopRound: 1,
    loopSubtaskId: "loop-subtask-1",
    ...overrides,
  };
}

function createTarget(overrides: Partial<PromptRunTarget> = {}): PromptRunTarget {
  return {
    tabId: TAB_ID,
    cli: "opencode",
    sessionId: null,
    ...overrides,
  };
}

function createAsyncRunCliStreamStub(
  emit: (handlers: RunCliStreamHandlers) => void,
): RunCliStream {
  return ((_cli, _prompt, handlers) => {
    const processHandle: RunProcess = {
      kill: () => true,
    };
    setImmediate(() => emit(handlers));
    return processHandle;
  }) as RunCliStream;
}

function createRuntimePreparation(): Awaited<ReturnType<NonNullable<PromptParallelRuntimeDeps["prepareOpenCodeRuntime"]>>> {
  const model = "packyapi/claude-sonnet-5";
  return {
    envOverrides: {},
    configContent: JSON.stringify({
      model,
      provider: { packyapi: { models: { "claude-sonnet-5": {} } } },
    }),
    role: "subtask",
    mainModel: "packyapi/claude-opus-5",
    subtaskModel: model,
    effectiveModel: model,
    mainVariant: null,
    subtaskVariant: null,
    effectiveVariant: null,
    modelFallback: "none",
    primaryModel: "packyapi/claude-opus-5",
    smallModel: model,
    primaryVariant: null,
    smallVariant: null,
  };
}

function createDisabledSubagentMonitor() {
  return {
    setParentSessionId: () => undefined,
    pollNow: async () => undefined,
    finish: (_status?: SubagentProgressStatus) => undefined,
    dispose: () => undefined,
  };
}

function createParallelRuntimeHarness(options: {
  runCliStream: RunCliStream;
  deps?: PromptParallelRuntimeDeps;
  maxRetries?: number;
  parseOpenCodeRunOutput?: (stdout: string, stderr: string) => OpenCodeRunOutput;
} = {
  runCliStream: createAsyncRunCliStreamStub((handlers) => handlers.onExit(0)),
}) {
  const messages: ChatMessage[] = [];
  const panelMessages: Array<Record<string, unknown>> = [];
  const taskRuns: TaskRunRecord[] = [];
  const runStatusEvents: RunStatusEvent[] = [];
  const persistedMessages: Array<{ cli: string; sessionId: string | null; tabId: string; messages: ChatMessage[] }> = [];
  const memoryPersistStatuses: TaskRunStatus[] = [];
  const parallelRunsByTabId = new Map<string, unknown>();
  let idCounter = 0;

  const deps: PromptParallelRuntimeDeps = {
    AI_TASK_RAW_OUTPUT_MAX_BYTES: 1024 * 1024,
    HIDDEN_RETRY_MAX_RETRIES: options.maxRetries ?? 0,
    OPENCODE_SUBAGENT_POLL_INTERVAL_MS: 100,
    adoptDetectedSessionId: () => true,
    adoptFreshOpenCodeLoopRecoverySession: ({ messageTarget }) => messageTarget,
    appendBoundedUtf8Text,
    appendHiddenRetryErrorTraceMessage: () => undefined,
    appendMessageToStore: (target, message) => {
      target.push(message);
    },
    appendOpenCodeFinalTextToTabStream,
    appendTaskRun: (record) => {
      taskRuns.push(record);
    },
    applyThinkingWorkspaceFiles: () => undefined,
    buildHiddenRetryFailureMessage: ({ fallbackMessage }) => fallbackMessage,
    buildHiddenRetryLimitMessage: () => "retry limit reached",
    buildHiddenRetryPrompt: () => "retry prompt",
    buildHiddenRetryQueuedMessage: () => "retry queued",
    buildHiddenRetryStartedMessage: () => "retry started",
    buildOpenCodeFailureMessage: (output, fallbackMessage) => output.errorText ?? fallbackMessage,
    buildOpenCodeMissingFinalConclusionMessage: () => "missing final conclusion",
    buildProcessLabel: (_cli, runId) => `process:${runId}`,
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
    buildTaskRunCompletionText: (status, durationMs) => `${status}:${durationMs ?? ""}`,
    buildThinkingPrompt: (_cli, _thinkingMode, prompt) => prompt,
    buildUserChatMessage: (input, createdAt, messageId) => ({
      id: messageId,
      role: "user",
      content: input.displayPrompt,
      createdAt,
      contextTags: input.contextTags,
      taskRole: input.taskRole,
      loopTaskId: input.loopTaskId,
      loopRound: input.loopRound,
      loopSubtaskId: input.loopSubtaskId,
    }),
    cancelHumanInteractionForTab: () => undefined,
    consumeOpenCodeTabStreamChunk,
    createDisabledOpenCodeSubagentMonitor: createDisabledSubagentMonitor,
    createMessageId: () => `msg-${++idCounter}`,
    createOpenCodeSubagentMonitor: () => createDisabledSubagentMonitor(),
    createOpenCodeTabStreamState,
    createSubagentProgressController: () => ({
      update: () => undefined,
      finishRunning: () => undefined,
      getMessage: () => null,
    }),
    extractSessionId: () => undefined,
    getAttemptFailureMessage,
    getEffectiveThinkingMode: () => "medium",
    getGlobalHumanInteractionEnabled: () => false,
    getHiddenRetryDelayMs: () => 0,
    getPendingSessionDraft: () => ({ messages }),
    hasAssistantFinalConclusionAfterMessage: () => true,
    isHiddenRetryEligibleAttempt,
    isLocalSessionId: () => false,
    loadSessionMessages: () => messages,
    logDebug: async () => undefined,
    logError: async () => undefined,
    logInfo: async () => undefined,
    maybeAutoCompactContextAfterPromptSuccess: async () => undefined,
    maybePersistLongTermMemoryFromRun: ({ status }) => {
      memoryPersistStatuses.push(status);
    },
    parallelRunsByTabId: parallelRunsByTabId as PromptParallelRuntimeDeps["parallelRunsByTabId"],
    parseOpenCodeRunOutput: options.parseOpenCodeRunOutput ?? (() => ({
      finalText: "[final_answer] done",
      errorText: null,
      statusText: null,
      hasStructuredFinalAnswer: true,
    })),
    persistMessagesForTab: (cli, sessionId, tabId, nextMessages) => {
      persistedMessages.push({ cli, sessionId, tabId, messages: nextMessages.slice() });
    },
    prepareOpenCodeRuntime: async () => createRuntimePreparation(),
    prepareOpenCodeSubagentRuntime: async () => ({
      connection: null,
      endpointSource: "unavailable",
      error: null,
      dispose: () => undefined,
    }),
    preparePendingLabel: () => undefined,
    requestHumanInteraction: async (request) => ({
      interactionId: request.interactionId,
      tabId: request.tabId,
      status: "completed",
      values: {},
    }),
    resetHiddenRetryCountOnRecoveredReply,
    resolveCliSessionIdForResume: (_cli, sessionId) => sessionId,
    resolveOpenCodeSuccessfulExitOutcome: () => "complete",
    resolveWorkspaceCwd: () => process.cwd(),
    runCliStream: options.runCliStream,
    sendOpenCodeTaskListUpdate: (items, sendOptions) => {
      panelMessages.push({ type: "taskListUpdate", items, source: sendOptions.source, tabId: sendOptions.tabId });
    },
    sendPanelMessage: (payload) => {
      panelMessages.push(payload);
    },
    sendRunStatusForTab: (tabId, status, runStatusOptions) => {
      runStatusEvents.push({ tabId, status, options: runStatusOptions });
    },
    shouldAutoCompactContextAfterRunForTarget: () => false,
    shouldRecoverOpenCodeLoopMainSessionInFreshSession: () => false,
    shouldRequireExplicitFinalAnswerForRun: () => false,
    t: (key) => key,
    updateSessionBuffer: (buffer, chunk) => `${buffer}${chunk}`,
    waitForHiddenRetryDelay: async () => true,
  };

  return {
    host: createPromptParallelRuntimeHost({ ...deps, ...options.deps }),
    memoryPersistStatuses,
    messages,
    panelMessages,
    parallelRunsByTabId,
    persistedMessages,
    runStatusEvents,
    taskRuns,
  };
}

test("rejects unsupported parallel runtime CLIs before starting a run", async () => {
  const harness = createParallelRuntimeHarness();

  await assert.rejects(
    harness.host.runPromptParallel(createPromptInput(), createTarget({ cli: "codex" })),
    (error) => {
      assert.match(String(error), /parallel-run-unsupported:codex/);
      assert.equal((error as { code?: string }).code, "CLI_CAPABILITY_UNSUPPORTED");
      assert.deepEqual((error as { capability?: unknown }).capability, {
        supported: false, cli: "codex", mode: "parallel", reason: "execution-mode-unsupported",
      });
      return true;
    },
  );

  assert.deepEqual(harness.taskRuns, []);
  assert.deepEqual(harness.runStatusEvents, []);
  assert.equal(harness.parallelRunsByTabId.has(TAB_ID), false);
});

test("parallel startup evidence observes a real process handle before OpenCode output", async () => {
  const observed: string[] = [];
  const harness = createParallelRuntimeHarness({
    runCliStream: (_cli, _prompt, handlers) => {
      setImmediate(() => {
        assert.deepEqual(observed, ["opencode-process-handle"]);
        handlers.onExit(0);
      });
      return { pid: 42, kill: () => true };
    },
  });
  await harness.host.runPromptParallel(createPromptInput({ loopAttemptId: "attempt" }), createTarget(), {
    onClassicSubtaskRunnerObserved: evidence => observed.push(evidence),
  });
  assert.deepEqual(observed, ["opencode-process-handle"]);
});

test("parallel OpenCode records held Vibe parent rounds without completion attention", async () => {
  for (const holdVibeTurn of [true, false]) {
    const completions: Array<{ record: TaskRunRecord; notifyCompletion?: boolean }> = [];
    const driver = createParallelRuntimeHarness({
      runCliStream: createAsyncRunCliStreamStub((handlers) => handlers.onExit(0)),
      deps: {
        appendTaskRun: (record, options) => {
          completions.push({ record, notifyCompletion: options?.notifyCompletion });
        },
      },
    });
    await driver.host.runPromptParallel(createPromptInput({
      taskRole: undefined, loopTaskId: undefined, loopRound: undefined, loopSubtaskId: undefined,
      onVibeFinal: () => holdVibeTurn,
    }), createTarget());

    assert.equal(completions.length, 1);
    assert.equal(completions[0].record.status, "end");
    assert.equal(completions[0].notifyCompletion !== false, !holdVibeTurn);
    assert.equal(driver.runStatusEvents.some((event) => event.status === "end"), !holdVibeTurn);
  }
});

test("parallel OpenCode assistant bubbles signal Loop+ startup", async () => {
  const replies: string[] = [];
  const harness = createParallelRuntimeHarness();
  await harness.host.runPromptParallel(createPromptInput({
    onLoopPlusAssistantReply: (content) => replies.push(content),
  }), createTarget());
  assert.deepEqual(replies, ["[final_answer] done\n"]);
});

test("parallel OpenCode hands off the current classic Loop reply after a same-text old reply arrives", async () => {
  const sessionId = "ses_classic_main";
  const content = "[final_answer] completed";
  const oldReplyId = "old-classic-main-reply";
  const replies: Array<ClassicLoopMainReply | null> = [];
  let currentReply: ChatMessage | undefined;
  const harness = createParallelRuntimeHarness({
    parseOpenCodeRunOutput,
    runCliStream: createAsyncRunCliStreamStub((handlers) => {
      handlers.onStdout(`${JSON.stringify({
        type: "text", sessionID: sessionId, part: { type: "text", text: content },
      })}\n`);
      currentReply = harness.messages.find((message) => message.role === "assistant");
      if (currentReply) {
        harness.messages.push({ ...currentReply, id: oldReplyId, createdAt: 1 });
      }
      handlers.onExit(0);
    }),
  });

  await harness.host.runPromptParallel(createPromptInput({
    taskRole: "main",
    loopSubtaskId: undefined,
    onClassicLoopMainReply: (reply) => replies.push(reply),
  }), createTarget({ sessionId }));

  assert.ok(currentReply);
  assert.deepEqual(
    harness.messages.filter((message) => message.role === "assistant").map(({ id, content }) => ({ id, content })),
    [{ id: currentReply.id, content }, { id: oldReplyId, content }],
  );
  assert.deepEqual(replies, [{ messageId: currentReply.id, sessionId, content }]);
});

test("parallel OpenCode projects tool traces and preserves explicit task-list clearing", async () => {
  const harness = createParallelRuntimeHarness({
    runCliStream: (_cli, _prompt, handlers) => {
      setImmediate(() => {
        const tool = { type: "tool_use", part: { type: "tool", tool: "todowrite", state: { input: { todos: [] } } } };
        handlers.onStdout(JSON.stringify(tool) + "\n");
        handlers.onExit(0);
      });
      return { kill: () => true };
    },
  });
  await harness.host.runPromptParallel(createPromptInput(), createTarget());
  const traces = harness.messages.filter((message) => message.role === "trace");
  assert.equal(traces.length, 1);
  assert.deepEqual(
    { content: traces[0].content, kind: traces[0].kind, merge: traces[0].merge },
    { content: "tool todowrite", kind: "tool-use", merge: false },
  );
  assert.deepEqual(harness.panelMessages.filter((message) => message.type === "taskListUpdate" || message.type === "traceSegment"), [
    { type: "taskListUpdate", items: [], source: "parallel-stream", tabId: TAB_ID },
    {
      type: "traceSegment", tabId: TAB_ID, taskListItems: [], id: traces[0].id, createdAt: traces[0].createdAt,
      sequence: traces[0].sequence, content: traces[0].content, kind: traces[0].kind, merge: traces[0].merge,
    },
  ]);
});

for (const disposition of ["completed", "aborted", "timedOut"] as const) {
  test(`parallel human interaction preserves target tab, waiting/echo order and run identity when ${disposition}`, { timeout: 5000 }, async () => {
    const tabId = "tab-human-background";
    const clarification = "[final_answer] 请选择实现范围？\nA. 当前文件\nB. 整个项目";
    const prompts: string[] = [];
    const requests: HumanInteractionRequest[] = [];
    const cancellations: string[] = [];
    const thinkingCalls: Parameters<NonNullable<PromptParallelRuntimeDeps["buildThinkingPrompt"]>>[] = [];
    let notifyRequest!: (request: HumanInteractionRequest) => void;
    let submit!: (value: HumanInteractionSubmission) => void;
    const requested = new Promise<HumanInteractionRequest>((resolve) => { notifyRequest = resolve; });
    const pending = new Promise<HumanInteractionSubmission>((resolve) => { submit = resolve; });
    const harness = createParallelRuntimeHarness({
      runCliStream: (_cli, prompt, handlers) => {
        prompts.push(prompt);
        setImmediate(() => {
          // Returning another question after resumption must not open a second form in this run.
          handlers.onStdout(`${JSON.stringify({ type: "text", part: { type: "text", text: clarification } })}\n`);
          handlers.onExit(0);
        });
        return { kill: () => true };
      },
      parseOpenCodeRunOutput: () => ({
        finalText: clarification, errorText: null, statusText: null, hasStructuredFinalAnswer: true,
      }),
      deps: {
        getGlobalHumanInteractionEnabled: () => true,
        shouldRequireExplicitFinalAnswerForRun: () => true,
        requestHumanInteraction: (request) => {
          requests.push(request);
          notifyRequest(request);
          return pending;
        },
        cancelHumanInteractionForTab: (tab) => { cancellations.push(tab); },
        buildThinkingPrompt: (...args) => { thinkingCalls.push(args); return args[2]; },
      },
    });
    const running = harness.host.runPromptParallel(createPromptInput({
      displayPrompt: "实现范围配置", modelPrompt: "实现范围配置", taskRole: undefined,
      loopTaskId: undefined, loopSubtaskId: undefined,
    }), createTarget({ tabId, sessionId: "ses-human-original" }));
    const request = await requested;
    assert.equal(request.tabId, tabId);
    assert.equal(prompts.length, 1);
    assert.equal(harness.parallelRunsByTabId.has(tabId), true);
    const originalUser = harness.messages.find((message) => message.role === "user");
    assert.ok(originalUser);
    const removed = harness.panelMessages.find((message) => message.type === "removeMessage");
    assert.ok(removed);
    assert.equal(removed.tabId, tabId);
    assert.ok(harness.panelMessages.some((payload) => payload.type === "appendMessage"
      && (payload.message as ChatMessage)?.id === removed.id));
    assert.equal(harness.messages.some((message) => message.content === clarification), false);
    assert.equal(harness.messages.at(-1)?.content, "run.humanInteractionWaiting");
    assert.equal(harness.messages.filter((message) => message.role === "user").length, 1);
    assert.equal(harness.taskRuns.length, 0);
    assert.equal(harness.persistedMessages.length, 0);

    submit({
      interactionId: request.interactionId, tabId, status: disposition === "aborted" ? "aborted" : "completed",
      values: { answer_1: "当前文件" }, ...(disposition === "timedOut" ? { timedOut: true } : {}),
    });
    await running;
    const expectedStatus = disposition === "aborted" ? "stopped" : "end";
    assert.equal(requests.length, 1);
    assert.equal(prompts.length, disposition === "aborted" ? 1 : 2);
    assert.equal(harness.messages.find((message) => message.id === originalUser.id), originalUser);
    const echoIndex = harness.messages.findIndex((message) => message.role === "user" && message.id !== originalUser.id);
    const echo = harness.messages[echoIndex];
    assert.ok(echo);
    assert.equal(echo.merge, false);
    assert.equal(echo.executionModel, "packyapi/claude-sonnet-5");
    assert.ok(echoIndex > harness.messages.findIndex((message) => message.content === "run.humanInteractionWaiting"));
    assert.deepEqual(harness.taskRuns.map((record) => record.status), [expectedStatus]);
    assert.deepEqual(harness.memoryPersistStatuses, [expectedStatus]);
    assert.equal(harness.parallelRunsByTabId.has(tabId), false);
    assert.equal(harness.runStatusEvents.at(-1)?.status, expectedStatus);
    assert.ok(harness.runStatusEvents.every((event) => event.tabId === tabId));
    assert.ok(harness.panelMessages.every((payload) => payload.tabId === tabId));
    const persisted = harness.persistedMessages.at(-1);
    assert.equal(persisted?.tabId, tabId);
    assert.equal(persisted?.sessionId, "ses-human-original");
    assert.ok(persisted?.messages.some((message) => message.id === echo.id));
    if (disposition === "aborted") {
      assert.deepEqual(cancellations, [tabId]);
      assert.equal(echo.content, "用户已拒绝补充信息。");
      assert.ok(harness.messages.findIndex((message) => message.content === "run.humanInteractionRejected") > echoIndex);
    } else {
      assert.deepEqual(cancellations, []);
      assert.ok(prompts[1]?.includes(echo.content));
      assert.match(prompts[1] ?? "", /请根据以上补充信息继续完成原始任务。/);
      const continuation = thinkingCalls.find((args) => args[2].startsWith(echo.content));
      assert.equal(continuation?.[0], "opencode");
      assert.equal(continuation?.[1], "medium");
      assert.deepEqual(continuation?.[3], {
        includePrefix: false, includeSuffix: false, includeFinalAnswerInstruction: true, includeHumanInteractionInstruction: true,
      });
      assert.ok(harness.messages.findIndex((message) => message.content === clarification) > echoIndex);
    }
  });
}

test("parallel runtime propagates the original ENOENT error for task-level automatic repair", async () => {
  const failure = Object.assign(new Error("spawn opencode ENOENT"), { code: "ENOENT" });
  const harness = createParallelRuntimeHarness({
    runCliStream: createAsyncRunCliStreamStub((handlers) => handlers.onError(failure)),
  });
  await assert.rejects(
    harness.host.runPromptParallel(createPromptInput(), createTarget()),
    (error) => error === failure,
  );
  assert.equal(harness.parallelRunsByTabId.has(TAB_ID), false);
  assert.equal(harness.runStatusEvents.at(-1)?.status, "error");
});

test("parallel automatic repair retry has no further transient error retries", async () => {
  let attempts = 0;
  const harness = createParallelRuntimeHarness({
    maxRetries: 3,
    runCliStream: createAsyncRunCliStreamStub((handlers) => {
      attempts += 1;
      handlers.onError(new Error("temporary provider failure"));
    }),
  });
  await harness.host.runPromptParallel(createPromptInput({ cliCommandRepairAttempted: true }), createTarget());
  assert.equal(attempts, 1);
  assert.equal(harness.parallelRunsByTabId.has(TAB_ID), false);
});

for (const [status, message, expectedAttempts] of [
  [402, "unexpected status 402 Payment Required", 1],
  [429, "unexpected status 429 Too Many Requests", 6],
] as const) {
  test(`parallel applies the retry policy to stdout-only OpenCode HTTP ${status}`, async () => {
    const stdout = JSON.stringify({ type: "error", error: { data: { message } } }) + "\n";
    let attempts = 0;
    const harness = createParallelRuntimeHarness({
      maxRetries: HIDDEN_RETRY_MAX_RETRIES,
      parseOpenCodeRunOutput,
      runCliStream: createAsyncRunCliStreamStub((handlers) => {
        attempts += 1;
        handlers.onStdout(stdout);
        handlers.onExit(1);
      }),
    });
    const otherRun = {};
    harness.parallelRunsByTabId.set("another-tab", otherRun);
    await harness.host.runPromptParallel(createPromptInput(), createTarget());
    assert.equal(attempts, expectedAttempts);
    assert.deepEqual(harness.taskRuns.map((record) => record.status), ["error"]);
    const errors = harness.runStatusEvents.filter((event) => event.status === "error");
    assert.equal(errors.length, 1);
    assert.equal(errors[0]?.tabId, TAB_ID);
    assert.ok(errors[0]?.options?.message?.includes(message));
    assert.equal(harness.parallelRunsByTabId.has(TAB_ID), false);
    assert.equal(harness.parallelRunsByTabId.get("another-tab"), otherRun);
  });
}

// Controlled Owner transports publish onExit only when their physical/consumer
// drain is released. These are parser/tab-state tests, not native CLI receipts.
