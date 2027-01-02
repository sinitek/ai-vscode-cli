import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import type { TestContext } from "node:test";
import type { InteractiveTabRun } from "../../extensionHost/promptExecutionShared";
import type { CodexStreamHandlers } from "../../interactive/codexRunner";
import type { InteractiveRunnerManager } from "../../interactive/manager";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { TaskStore } from "../../promptRunState";
import type { PromptRunInput } from "../../promptRunTypes";
import type { ConversationTabRecord } from "../../sessionTabs";
import type { ChatMessage } from "../../webview/types";
import { installVscodeMock } from "../vscodeMock";
import { runLoopMainDecisionHelper } from "../../loopMainDecisionHelper";
import {
  createClassicDecisionContext,
  createClassicDecisionDirectory,
  inspectClassicDecisionSubmission,
  removeClassicDecisionDirectory,
} from "../../loopMainDecisionReceipt";

installVscodeMock();
const home = fs.mkdtempSync(path.join(os.tmpdir(), "classic-main-reply-"));
const mockHome = test.mock.method(os, "homedir", () => home);
test.after(() => {
  mockHome.mock.restore();
  fs.rmSync(home, { recursive: true, force: true });
});

const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
const { createLoopOrchestrationHost } = require("../../extensionHost/loopOrchestration") as typeof import("../../extensionHost/loopOrchestration");
const { createPromptInteractiveRuntimeHost } = require("../../extensionHost/promptInteractiveRuntime") as typeof import("../../extensionHost/promptInteractiveRuntime");
const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
const { appendMessageToStore } = require("../../promptRunState") as typeof import("../../promptRunState");
const { buildLoopRoundSummary, buildLoopSupplementalRequirementsLines } = require("../../webviewCommandCoordinator") as typeof import("../../webviewCommandCoordinator");
const { normalizeLoopContinuePromptForPrompt } = require("../../loopPromptBuilders") as typeof import("../../loopPromptBuilders");

const round = 2;
const noop = () => undefined;
const asyncNoop = async () => undefined;
const completion = (summary: string) => JSON.stringify({
  status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
  answerConclusion: summary, finalSummary: summary,
});

type Turn = { body?: string; redeliver?: readonly ChatMessage[] };

function createFixture(context: TestContext, taskId: string) {
  const tab: ConversationTabRecord = {
    id: "main-tab", cli: "codex", sessionId: taskId, sessionIdByCli: { codex: taskId }, createdAt: 1,
  };
  const target = { tabId: tab.id, cli: "codex" as const, sessionId: taskId };
  const paths = store.getLoopCommunicationPaths(taskId);
  const task: LoopTaskRecord = {
    id: taskId, cli: target.cli, sessionId: target.sessionId, workspaceKey: "workspace",
    taskStoreFile: store.buildLoopTaskStoreFile(target.cli, "workspace", target.sessionId, taskId),
    rootPrompt: "核对主回复归属", status: "running", schedulingMode: "classic",
    createdAt: Date.now(), updatedAt: Date.now(), currentRound: round, maxRounds: 10,
    communicationDir: paths.dir, mainCommunicationFile: paths.mainFile,
    subTasks: [], rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
  };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });

  let transcript: ChatMessage[] = [];
  const readMessages = () => transcript.map((message) => ({ ...message }));
  const persistMessages = (_cli: string, _session: string | null, _tab: string, messages: ChatMessage[]) => {
    transcript = messages.map((message) => ({ ...message }));
  };
  const panelEvents: Record<string, unknown>[] = [];
  const runs: TaskStore = { runs: [] };
  const activeRunsByTabId = new Map<string, InteractiveTabRun>();
  let messageNumber = 0;
  const createMessageId = () => `message-${++messageNumber}`;
  const sendPanelMessage = (event: Record<string, unknown>) => { panelEvents.push(event); };
  const draft = () => ({ messages: [] });
  const getConversationTabById = (tabId: string) => tabId === tab.id ? tab : null;
  const runtime = createPromptRunRuntimeHost({
    getActiveWorkspaceKey: () => task.workspaceKey, getConversationTabById, getConversationTabs: () => [tab],
    createConversationTabId: () => tab.id, persistConversationTabsToWorkspaceSettings: noop, postPanelState: asyncNoop,
    loadSessionMessages: readMessages, persistMessagesForTab: persistMessages, getPendingSessionDraft: draft,
    updatePendingSessionDraft: noop, sendPanelMessage, createMessageId, readTaskStore: () => runs, writeTaskStore: noop,
    appendLoopMainSubChatMainDecision: noop, buildLoopGroupChatMessageAction: () => ({ type: "openLoopGroupChat", taskId }),
    runLoopPrompt: asyncNoop, isTabRunActive: (id) => id !== null && activeRunsByTabId.has(id),
    refreshOpenLoopGroupChatPanelForTask: noop, resolveConversationTabLoopContext: () => ({ taskRole: "main", loopTaskId: taskId }),
    resolveLoopTaskSessionId: () => target.sessionId, isLoopTaskBlockedByMainAiFailureLimit: () => false,
    appendLoopMainSubChatSubtaskFinished: noop, closeConversationTabAndRefreshPanel: asyncNoop,
  });
  const applyDecision = context.mock.method(runtime, "applyLoopMainDecision");

  let bodyForNextTurn: string | undefined;
  const runner = {
    getThreadId: () => target.sessionId,
    runStreamed: async (_prompt: string, handlers: CodexStreamHandlers) => {
      if (bodyForNextTurn !== undefined) {
        handlers.onAssistantDelta(bodyForNextTurn, { codexFinalAnswer: true });
      }
      handlers.onTurnCompleted?.({ threadId: target.sessionId, turnId: `turn-${runs.runs.length + 1}`, status: "completed" });
    },
  };
  const manager = {
    getCodexRunnerSelection: () => null,
    getOrCreateCodexRunner: () => runner,
  } as unknown as InteractiveRunnerManager;
  const interactive = createPromptInteractiveRuntimeHost({
    AI_TASK_RAW_OUTPUT_MAX_BYTES: 1024, activeRunsByTabId, adoptSessionId: noop, applyProcessTitle: noop,
    applyThinkingWorkspaceFiles: noop, appendTaskRun: (run) => { runs.runs.push(run); },
    buildSubagentProgressLabels: () => ({
      provider: { codex: "Codex", loop: "Loop", opencode: "OpenCode" }, subagent: "子代理",
      status: { running: "运行中", completed: "已完成", failed: "失败", interrupted: "已中断" }, errorPrefix: "错误：",
    }),
    buildTaskRunCompletionText: (status) => status, createMessageId, getActiveConfigIdForCli: () => null,
    getConversationTabById, getEffectiveCliArgs: () => [], getEffectiveThinkingMode: () => "medium",
    getGlobalHumanInteractionEnabled: () => false, getPendingSessionDraft: draft, getSelectedCliModel: () => null,
    getWorkspaceInteractiveMode: () => "coding", getInteractiveRunnerManager: () => manager,
    loadSessionMessages: readMessages, logCliStartup: noop, maybeAutoCompactContextAfterPromptSuccess: asyncNoop,
    maybePersistLongTermMemoryFromRun: noop, migrateLocalSessionToTargetSession: () => true,
    persistMessagesForTab: persistMessages, preparePendingLabel: noop, resolveCodexInteractiveSelection: () => null,
    resolveInteractiveMappedId: () => target.sessionId, resolveInteractiveSessionForResume: async () => target.sessionId,
    resolveWorkspaceCwd: () => home, requestHumanInteraction: async () => assert.fail("合成回合不需要用户交互"),
    cancelHumanInteractionForTab: noop, sendPanelMessage, sendRunStatusForTab: noop,
    shouldAutoCompactContextAfterRunForTarget: () => false, shouldRequireExplicitFinalAnswerForRun: () => false,
    t: (key) => key, updateProcessTitle: noop, upsertInteractiveMapping: noop,
  });

  const input = { displayPrompt: task.rootPrompt, modelPrompt: task.rootPrompt, contextTags: [] };
  async function runTurn(turnInput: PromptRunInput, body?: string, onRunRegistered?: () => void) {
    const before = new Set(transcript.map(({ id }) => id));
    bodyForNextTurn = body;
    await interactive.runPromptInteractive(turnInput, target, { onRunRegistered });
    const replies = transcript.filter((message) => message.role === "assistant" && !before.has(message.id));
    assert.deepEqual(replies.map(({ content }) => content), body === undefined ? [] : [body]);
    assert.equal(runs.runs.at(-1)?.status, "end");
    return replies.at(0);
  }

  return {
    runs: runs.runs, applyDecision, panelEvents, readMessages, runtime,
    async earlierReply(body: string) {
      const reply = await runTurn({ ...input, taskRole: "main", loopTaskId: taskId, loopRound: round }, body);
      assert.ok(reply);
      return reply;
    },
    async decide(plan: (priorReplies: readonly (ChatMessage | undefined)[], modelPrompt: string) => Turn) {
      const replies: Array<ChatMessage | undefined> = [];
      const logs: Array<{ event: string; payload: unknown }> = [];
      const host = createLoopOrchestrationHost({
        ...runtime,
        readLoopTaskRecord: store.readLoopTaskRecord, updateLoopTaskRecord: store.updateLoopTaskRecord,
        bindLoopTaskToSession: store.bindLoopTaskToSession, appendLoopRound: store.appendLoopRound,
        getLoopCommunicationPaths: store.getLoopCommunicationPaths, buildLoopRoundSummary, buildLoopSupplementalRequirementsLines,
        normalizeLoopContinuePromptForPrompt, refreshOpenLoopGroupChatPanelForTask: noop,
        resolveLoopTaskSessionId: () => target.sessionId, resolvePromptRunModelForRole: noop,
        resolvePromptRunThinkingModeForRole: noop, errorToMessage: String,
        loadedExtensionInstallPath: () => path.resolve(__dirname, "../../.."),
        logError: (event, payload) => { logs.push({ event, payload }); },
        runPrompt: async (prompt, options) => {
          const prepared = await options?.prepareModelPrompt?.();
          assert.equal(options?.targetTabId, target.tabId);
          assert.ok(prepared);
          const next = plan(replies, prepared);
          replies.push(await runTurn({ ...prompt, modelPrompt: prepared }, next.body, options?.onStarted));
          // Replay host-created messages at the receive boundary. Their original metadata and IDs travel with them.
          for (const old of next.redeliver ?? []) {
            transcript = transcript.filter(({ id }) => id !== old.id);
            appendMessageToStore(transcript, { ...old, sequence: undefined });
          }
        },
      });
      const result = await host.runClassicLoopMainDecision({ input, target, task, round });
      return { result, replies, logs };
    },
  };
}

test("经典 Loop 同轮纠错应用本次回复一次，迟到旧回复不遮蔽或替换本次决定", async (context) => {
  const fixture = createFixture(context, "late-main-reply");
  const json = completion("应用本次纠错的完成决定");
  const fenced = `\`\`\`json\n${json}\n\`\`\``;
  const earlier = await fixture.earlierReply(fenced);
  const invalid = JSON.stringify({ status: "completed", estimatedRemainingRounds: 0 });

  const { result, replies, logs } = await fixture.decide((priorReplies) => {
    if (!priorReplies.length) return { body: invalid };
    const firstReply = priorReplies[0];
    assert.ok(firstReply);
    // The late invalid reply is the tail. The other old reply is byte-for-byte equal to the valid correction.
    return { body: priorReplies.length === 1 ? fenced : undefined, redeliver: [earlier, firstReply] };
  });
  const [first, corrected] = replies;
  assert.ok(first && corrected);
  assert.equal(new Set(fixture.runs.map(({ id }) => id)).size, fixture.runs.length);
  assert.ok(fixture.runs.every((run) => run.loopTaskId === earlier.loopTaskId && run.loopRound === earlier.loopRound && run.taskRole === "main"));

  const finalMessages = fixture.readMessages();
  const mutations = fixture.panelEvents.filter((event) => event.type === "removeMessage" || event.type === "replaceMessage");
  assert.deepEqual({
    status: result.status,
    applications: fixture.applyDecision.mock.calls.map(({ arguments: args }) => args[1].finalSummary),
    invocations: replies.length,
    removals: mutations.filter(({ type }) => type === "removeMessage").map(({ id }) => id),
    replacements: mutations.filter(({ type }) => type === "replaceMessage").map(({ message }) => (message as ChatMessage).id),
    currentBody: finalMessages.find(({ id }) => id === corrected.id)?.content,
    earlierBody: finalMessages.find(({ id }) => id === earlier.id)?.content,
  }, {
    status: "completed", applications: ["应用本次纠错的完成决定"], invocations: 2,
    removals: [first.id], replacements: [corrected.id], currentBody: json, earlierBody: fenced,
  }, result.task.finalSummary ?? JSON.stringify(logs));
});

test("经典 Loop 同轮新主调用没有正文时不应用、不删除上次有效决定", async (context) => {
  const fixture = createFixture(context, "missing-current-main-reply");
  const earlier = await fixture.earlierReply(completion("这份旧决定不能应用到新的主调用"));
  const { result, replies } = await fixture.decide(() => ({}));
  assert.ok(replies.length > 0 && replies.every((reply) => reply === undefined));
  assert.ok(fixture.runs.every((run) => run.status === "end"));
  const earlierAfter = fixture.readMessages().find(({ id }) => id === earlier.id);
  const earlierMutations = fixture.panelEvents.filter((event) =>
    (event.type === "removeMessage" && event.id === earlier.id)
    || (event.type === "replaceMessage" && (event.message as ChatMessage).id === earlier.id));
  assert.deepEqual({
    status: result.status,
    applications: fixture.applyDecision.mock.calls.length,
    earlierAfter,
    earlierMutations,
  }, { status: "needs-review", applications: 0, earlierAfter: earlier, earlierMutations: [] }, result.task.finalSummary);
  assert.match(result.task.finalSummary ?? "", /ClassicDecisionBodyMissing/u);
});

function buildShortReceipt(argv: string[], decision: string): string {
  let stdout = "";
  let stderr = "";
  const exitCode = runLoopMainDecisionHelper({
    argv, readInput: () => decision,
    stdout: (value) => { stdout += value; }, stderr: (value) => { stderr += value; },
  });
  assert.equal(exitCode, 0, stderr);
  const receipt = JSON.parse(stdout);
  assert.deepEqual(Object.keys(receipt), ["classicDecisionReceipt"]);
  assert.equal(typeof receipt.classicDecisionReceipt, "string");
  return stdout.trim();
}

function earlierReceipt(context: TestContext): string {
  const invocation = createClassicDecisionContext({
    subtaskMax: 1, blockedSubtaskIds: [], resumableSubtaskIds: [], controllableSubtaskIds: [],
  });
  const directory = createClassicDecisionDirectory(invocation);
  context.after(() => removeClassicDecisionDirectory(directory));
  const receipt = buildShortReceipt([
    "build", "--status", "completed", "--max-subtasks", "1",
    "--context", JSON.stringify(invocation), "--receipt-dir", directory,
  ], completion("上次主调用的有效决定"));
  assert.equal(inspectClassicDecisionSubmission(receipt, invocation, directory).decision?.status, "completed");
  return receipt;
}

test("经典 Loop 同轮迟到旧回执时只应用本次派发并替换本次消息", async (context) => {
  const fixture = createFixture(context, "late-main-receipt");
  const earlier = await fixture.earlierReply(earlierReceipt(context));
  const child = {
    id: "current-dispatch", title: "核对合成输入", progressWeightPercent: 100,
    prompt: "请在独立工作区核对合成输入与预期结果是否一一对应，检查每个输入有独立标识及明确归属，并逐项记录验证操作、观察到的输出和任何尚未覆盖的情形。完成后在沟通文件中记录复核结论及供主任务引用的证据。",
  };
  const dispatch = JSON.stringify({
    status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 0, implementation: 1, verification: 1, rework: 0 },
    batchDelivery: "none", subtasks: [child],
  });

  const { result, replies, logs } = await fixture.decide((_priorReplies, modelPrompt) => {
    const match = /build argv：([^\n]+)/u.exec(modelPrompt);
    assert.ok(match, "实际主调用提示必须包含 helper build 参数");
    const argv = (JSON.parse(match[1]) as string[]).slice(2);
    const statusIndex = argv.indexOf("--status") + 1;
    assert.equal(argv[statusIndex], "STATUS");
    argv[statusIndex] = "continue";
    assert.ok(argv.includes("--context-file") && argv.includes("--receipt-dir"));
    return { body: "```json\n" + buildShortReceipt(argv, dispatch).trim() + "\n```", redeliver: [earlier] };
  });

  assert.equal(result.status, "continue", result.task.finalSummary ?? JSON.stringify(logs));
  assert.deepEqual(result.subtasks.map(({ id }) => id), [child.id]);
  assert.equal(replies.length, 1);
  const [current] = replies;
  assert.ok(current && current.id !== earlier.id && current.content !== earlier.content);
  assert.equal(current.loopTaskId, earlier.loopTaskId);
  assert.equal(current.loopRound, earlier.loopRound);
  assert.equal(fixture.applyDecision.mock.calls.length, 1);
  const [application] = fixture.applyDecision.mock.calls;
  const persisted = fixture.readMessages();
  const expectedBody = JSON.stringify(application.arguments[1]);
  assert.deepEqual(persisted.filter(({ role }) => role === "assistant").map(({ id, content }) => ({ id, content })), [
    { id: current.id, content: expectedBody },
    { id: earlier.id, content: earlier.content },
  ]);
  assert.deepEqual(fixture.panelEvents.filter(({ type }) => type === "removeMessage" || type === "replaceMessage"), [
    { type: "replaceMessage", message: persisted.find(({ id }) => id === current.id), tabId: "main-tab" },
  ]);
});

test("经典 Loop 同轮新主调用提交旧回执时拒绝跨调用应用并保留旧消息", async (context) => {
  const fixture = createFixture(context, "foreign-main-receipt");
  const earlier = await fixture.earlierReply(earlierReceipt(context));
  const { result, replies } = await fixture.decide(() => ({ body: earlier.content }));

  assert.equal(result.status, "needs-review");
  assert.match(result.task.finalSummary ?? "", /ClassicReceiptExpired/u);
  assert.equal(fixture.applyDecision.mock.calls.length, 0);
  assert.ok(replies.length > 1, "旧回执必须进入协议纠错");
  const currentIds = replies.map((reply) => {
    assert.ok(reply && reply.id !== earlier.id);
    assert.equal(reply.content, earlier.content);
    return reply.id;
  });
  assert.deepEqual(fixture.readMessages().find(({ id }) => id === earlier.id), earlier);
  assert.deepEqual(fixture.panelEvents.filter(({ type }) => type === "removeMessage" || type === "replaceMessage"),
    currentIds.slice(0, -1).map((id) => ({ type: "removeMessage", id, tabId: "main-tab" })));
});

test("经典 Loop 拒绝围栏外说明，只记录受控诊断并使用新调用纠错", async (context) => {
  const fixture = createFixture(context, "wrapped-receipt-extra-text");
  const marker = "SYNTHETIC_PRIVATE_EXTRA_TEXT";
  const { result, replies, logs } = await fixture.decide((prior, modelPrompt) => {
    const match = /build argv：([^\n]+)/u.exec(modelPrompt);
    assert.ok(match);
    const argv = (JSON.parse(match[1]) as string[]).slice(2);
    argv[argv.indexOf("--status") + 1] = "completed";
    const receipt = buildShortReceipt(argv, completion("依据原决策收尾"));
    if (!prior.length) return { body: marker + "\n```json\n" + receipt.trim() + "\n```" };
    assert.match(modelPrompt, /extra_text/u);
    assert.match(modelPrompt, /请保留原决策/u);
    assert.doesNotMatch(modelPrompt, new RegExp(marker, "u"));
    return { body: receipt };
  });
  assert.equal(result.status, "completed");
  assert.equal(replies.length, 2);
  assert.equal(fixture.applyDecision.mock.calls.length, 1);
  assert.deepEqual(logs.filter(({ event }) => event === "loop-main-decision-invalid").map(({ payload }) => payload), [{
    correction: 1, failureStage: "receipt", failureCode: "ClassicReceiptInvalidEnvelope", envelopeShape: "extra_text", candidateCount: 1,
  }]);
});

test("经典 Loop 结算保存执行回执的结构化失败，兼容旧记录并拒绝迟到的旧 attempt", async (context) => {
  const taskId = "classic-structured-failure";
  const fixture = createFixture(context, taskId);
  const attemptId = "current";
  store.updateLoopTaskRecord(taskId, { subTasks: [
    { id: "child", title: "子任务", status: "running", classicAttemptId: attemptId },
    { id: "legacy", title: "旧子任务", status: "blocked", executionFailure: "旧错误 GROK_RESPONSES_STREAM_INCOMPATIBLE" },
  ] });
  const { createLoopSubtaskFailure } = require("../../loopSubtaskFailure") as typeof import("../../loopSubtaskFailure");
  const detail = "服务拒绝当前事件，token=syntheticsecret";
  const failure = createLoopSubtaskFailure({ code: "GROK_RESPONSES_STREAM_INCOMPATIBLE", message: detail });
  assert.equal(fixture.runtime.markLoopSubtaskRunFinished(taskId, "child", "error", null, detail, "stale", failure), "unconfirmed");
  assert.equal(store.readLoopTaskRecord(taskId)?.subTasks[0].failure, undefined);
  await fixture.runtime.finalizeLoopSubtaskRun({
    taskId, subtaskId: "child", round, attemptId, runStatus: "error", assistantContent: null, failureDetail: detail, failure, tabId: null,
  });
  const [current, legacy] = store.readLoopTaskRecord(taskId)?.subTasks ?? [];
  assert.equal(current.status, "blocked");
  assert.deepEqual(current.failure, failure);
  assert.equal(current.executionFailure, "服务拒绝当前事件，token=[redacted]");
  assert.equal(legacy.failure, undefined);
  assert.match(legacy.executionFailure ?? "", /旧错误/u);
  assert.equal(store.startClassicLoopSubtask(current, Date.now()).failure, undefined);
});
