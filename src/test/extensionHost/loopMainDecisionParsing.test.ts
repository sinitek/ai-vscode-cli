import test = require("node:test");
import assert = require("node:assert/strict");
import { createHash } from "node:crypto";
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import { installVscodeMock } from "../vscodeMock";
import type { LoopMainDecision, LoopTaskRecord } from "../../loopTaskStore";
import { LOOP_BLOCKER_EXAMPLE, buildLoopBlockerSummary } from "../../loopBlocker";
import { validateLoopMainDecisionText } from "../../loopMainDecision";
import { configurePromptRuleIndex } from "../../promptRuleIndex";

installVscodeMock();

test("classic blocked child actions require a current known unique ID and evidence", () => {
  const completed = {
    status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
    finalSummary: "完成", answerConclusion: "已完成",
    blockedSubtaskActions: [{ subtaskId: "blocked-1", action: "complete", evidence: "成功汇报包含交付结果" }],
  };
  assert.ok(validateLoopMainDecisionText(JSON.stringify(completed), { requireCurrentFields: true, blockedSubtaskIds: ["blocked-1"] }).decision);
  assert.equal(validateLoopMainDecisionText(JSON.stringify({ ...completed, blockedSubtaskActions: [] }), { requireCurrentFields: true, blockedSubtaskIds: ["blocked-1"] }).decision, null);
  assert.equal(validateLoopMainDecisionText(JSON.stringify({ ...completed, blockedSubtaskActions: [{ subtaskId: "blocked-1", action: "skip", evidence: "替代待派" }] }), { requireCurrentFields: true, blockedSubtaskIds: ["blocked-1"] }).decision, null);
  assert.equal(validateLoopMainDecisionText(JSON.stringify({ ...completed, blockedSubtaskActions: [{ subtaskId: "unknown", action: "complete", evidence: "evidence" }] }), { requireCurrentFields: true, blockedSubtaskIds: ["blocked-1"] }).decision, null);
  assert.equal(validateLoopMainDecisionText(JSON.stringify({ ...completed, blockedSubtaskActions: [{ subtaskId: "blocked-1", action: "complete" }] }), { requireCurrentFields: true, blockedSubtaskIds: ["blocked-1"] }).decision, null);
  assert.equal(validateLoopMainDecisionText(JSON.stringify({ ...completed, blockedSubtaskActions: [completed.blockedSubtaskActions[0], completed.blockedSubtaskActions[0]] }), { requireCurrentFields: true, blockedSubtaskIds: ["blocked-1"] }).decision, null);
});

const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
const { createLoopOrchestrationHost } = require("../../extensionHost/loopOrchestration") as typeof import("../../extensionHost/loopOrchestration");
const { resolveLoopResumeRound } = require("../../webviewCommandCoordinator") as typeof import("../../webviewCommandCoordinator");

function createRuntimeHost(decisionSubtaskMax?: () => number) {
  const deps: Parameters<typeof createPromptRunRuntimeHost>[0] = {
    decisionSubtaskMax,
    getActiveWorkspaceKey: () => "workspace",
    getConversationTabById: () => null,
    getConversationTabs: () => [],
    createConversationTabId: () => "tab-1",
    persistConversationTabsToWorkspaceSettings: () => undefined,
    postPanelState: async () => undefined,
    loadSessionMessages: () => [],
    persistMessagesForTab: () => undefined,
    getPendingSessionDraft: () => ({ messages: [] }),
    updatePendingSessionDraft: () => undefined,
    sendPanelMessage: () => undefined,
    createMessageId: () => "message-1",
    readTaskStore: () => ({ runs: [] }),
    writeTaskStore: () => undefined,
    appendLoopMainSubChatMainDecision: () => undefined,
    buildLoopGroupChatMessageAction: () => ({ type: "openLoopGroupChat", taskId: "task-1" }),
    runLoopPrompt: async () => undefined,
    isTabRunActive: () => false,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolveConversationTabLoopContext: () => ({}),
    resolveLoopTaskSessionId: () => null,
    isLoopTaskBlockedByMainAiFailureLimit: () => false,
    appendLoopMainSubChatSubtaskFinished: () => undefined,
    closeConversationTabAndRefreshPanel: async () => undefined,
  };
  return createPromptRunRuntimeHost(deps);
}

test("classic blocked decisions preserve diagnostic gaps and render complete structured diagnoses", () => {
  const host = createRuntimeHost();
  const legacy = host.parseLoopMainDecision(JSON.stringify({ status: "blocked", finalSummary: "缺少工具" }));
  assert.equal(legacy, null);
  assert.match(validateLoopMainDecisionText(JSON.stringify({ status: "blocked", finalSummary: "缺少工具" })).diagnostics[0], /缺少 blocker/);
  const complete = host.parseLoopMainDecision(JSON.stringify({
    status: "blocked", blocker: LOOP_BLOCKER_EXAMPLE, finalSummary: "已完成",
  }));
  assert.deepEqual(complete?.blocker, LOOP_BLOCKER_EXAMPLE);
  assert.equal(complete?.finalSummary, buildLoopBlockerSummary(LOOP_BLOCKER_EXAMPLE));
  assert.equal(complete?.blockerIssue, undefined);
  assert.equal(host.parseLoopMainDecision(JSON.stringify({ status: "waiting", finalSummary: "等待组长汇报" }))?.status, "waiting");
});

test("classic Loop main prompt reflects only the configured per-dispatch limit", async () => {
  let maximum = 10;
  const task: LoopTaskRecord = { ...createNeedsReviewTask(), status: "running" };
  let persisted = task;
  const prompts: string[] = [];
  const host = createLoopOrchestrationHost({
    decisionSubtaskMax: () => maximum,
    getLoopCommunicationPaths: () => ({ dir: "comm", mainFile: "main.md", subtasksDir: "subtasks" }),
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: () => [],
    isLoopTaskExecutionInterrupted: () => false,
    readLoopTaskRecord: () => persisted,
    updateLoopTaskRecord: (_taskId, patch) => (persisted = { ...persisted, ...patch }),
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: async (input) => { prompts.push(input.modelPrompt); },
    resolveLoopTaskSessionId: () => null,
    getLoopRoundRunStatus: () => "stopped",
    appendLoopRound: () => null,
    buildLoopRoundSummary: () => "",
  });
  const options = {
    input: { displayPrompt: "完成目标", modelPrompt: "完成目标", contextTags: [] },
    target: { tabId: "tab-limit", cli: "codex" as const, sessionId: null },
    task,
    round: 1,
  };
  const install = path.resolve(__dirname, "../../..");
  configurePromptRuleIndex(install, "full");
  await host.runClassicLoopMainDecision(options);
  const prompt = prompts[0];
  assert.match(prompt, /启动 1~10 个子任务/);
  assert.match(prompt, /普通派发最多 10 个子任务/);
  assert.match(prompt, /数组长度 1~10/);
  assert.match(prompt, /同轮 close 可按释放的名额增加 subtasks/u);
  assert.match(prompt, /可独立推进的工作足够时，必须用满当前可派名额/u);
  assert.match(prompt, /helper 模板和 JSON 示例中的子任务数量只用于展示结构/u);
  assert.match(prompt, /首轮拆分和每次补派都先梳理全部当前可执行的剩余工作/u);
  const helperExamples = prompt.split("\n").filter((line) => line.startsWith('{"status":"'));
  assert.equal(helperExamples.length, 5);
  for (const example of helperExamples) {
    const validation = validateLoopMainDecisionText(example, { subtaskMax: 10, requireCurrentFields: true });
    assert.ok(validation.decision, `${example.slice(0, 80)}: ${validation.diagnostics.join(" ")}`);
  }
  maximum = 1;
  await host.runClassicLoopMainDecision(options);
  const limited = prompts[1];
  assert.match(limited, /普通派发最多 1 个子任务/);
  assert.doesNotMatch(limited, /子任务轮次：|轮次额度已用尽|已用 \d+\/\d+/);
  const examples = limited.split("\n")
    .filter((line) => line.startsWith('{"status":"continue"'))
    .map((line) => JSON.parse(line) as { subtasks: unknown[] });
  assert.equal(examples.length, 2);
  assert.ok(examples.every((example) => example.subtasks.length <= 1));

  const recoveringTask: LoopTaskRecord = {
    ...task,
    status: "running",
    activeSubtaskId: "recovering-child",
    activeSubtaskIds: ["recovering-child"],
    subTasks: [{ id: "recovering-child", title: "恢复中的子任务", status: "blocked" }],
  };
  persisted = recoveringTask;
  await host.runClassicLoopMainDecision({ ...options, task: recoveringTask, round: 2 });
  assert.match(prompts[2], /并发上限 1，当前可派 0 个空闲名额；blocked 项经 complete\/skip 处置后可释放名额，continue 复用原名额/u);

  persisted = task;
  assert.ok(configurePromptRuleIndex(install, "indexed"));
  try {
    await host.runClassicLoopMainDecision(options);
    assert.match(prompts[3], /必读 loop\/main.md/);
    assert.match(prompts[3], /1–1 个自包含子任务/);
    assert.match(prompts[3], /可独立推进的工作足够时，必须用满当前可派名额/u);
    assert.match(prompts[3], /helper 模板和 JSON 示例中的子任务数量只用于展示结构/u);
    assert.match(prompts[3], /补派和继续等待都要按已交付工作重估总体进度/u);
    assert.doesNotMatch(prompts[3], /loop-plus\/review/);
  } finally { configurePromptRuleIndex(install, "full"); }
});

test("classic Loop main prompt exposes the on-demand peer progress API without inlining progress", async () => {
  const task: LoopTaskRecord = {
    ...createNeedsReviewTask(),
    status: "running",
    subTasks: [{
      id: "worker-a", title: "执行子任务", status: "running",
      classicAttemptId: "attempt-current", classicAttemptPhase: "running",
    }],
  };
  const prompts: string[] = [];
  const install = path.resolve(__dirname, "../../..");
  const host = createLoopOrchestrationHost({
    getLoopCommunicationPaths: () => ({ dir: "comm", mainFile: "main.md", subtasksDir: "subtasks" }),
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: () => [],
    isLoopTaskExecutionInterrupted: () => false,
    readLoopTaskRecord: () => task,
    updateLoopTaskRecord: (_taskId, patch) => ({ ...task, ...patch }),
    loadedExtensionInstallPath: () => install,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: async (input, options) => {
      const prompt = options?.prepareModelPrompt ? await options.prepareModelPrompt() : input.modelPrompt;
      if (prompt) prompts.push(prompt);
    },
    resolveLoopTaskSessionId: () => null,
    getLoopRoundRunStatus: () => "stopped",
    appendLoopRound: () => null,
    buildLoopRoundSummary: () => "本轮判断",
  });
  configurePromptRuleIndex(install, "full");
  await host.runClassicLoopMainDecision({
    input: { displayPrompt: task.rootPrompt, modelPrompt: task.rootPrompt, contextTags: [] },
    target: { tabId: "tab-peer-progress", cli: "codex", sessionId: null },
    task,
    round: 2,
  });
  assert.match(prompts[0] ?? "", /running-subtasks argv/u);
  assert.match(prompts[0] ?? "", new RegExp(task.id, "u"));
  assert.doesNotMatch(prompts[0] ?? "", /当前进度已完成接口联调|旧进度不应显示/u);
});

test("classic Loop supplies the installed helper and retries an invalid JSON response without removing the valid decision", async () => {
  let stored: LoopTaskRecord = {
    ...createNeedsReviewTask(),
    status: "running",
    currentRound: 1,
    activeSubtaskId: "active-child",
    activeSubtaskIds: ["active-child"],
    subTasks: [{ id: "active-child", title: "正在执行的子任务", status: "running" }],
  };
  const replies = [
    JSON.stringify({ status: "waiting", estimatedRemainingRounds: 1 }),
    JSON.stringify({
      status: "waiting",
      estimatedRemainingRounds: 1,
      progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 },
      batchDelivery: "none",
      finalSummary: "等待当前子任务完成",
    }),
  ];
  const prompts: string[] = [];
  let replyIndex = 0;
  let removedDecisionCount = 0;
  const host = createLoopOrchestrationHost({
    decisionSubtaskMax: () => 1,
    loadedExtensionInstallPath: () => "/opt/sinitek extension",
    getLoopCommunicationPaths: () => ({ dir: "/tmp/classic-helper", mainFile: "/tmp/classic-helper/main.md", subtasksDir: "/tmp/classic-helper/subtasks" }),
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: () => [],
    isLoopTaskExecutionInterrupted: () => false,
    readLoopTaskRecord: () => stored,
    getActiveLoopSubtaskIds: (task) => task.activeSubtaskIds ?? [],
    updateLoopTaskRecord: (_taskId, patch) => (stored = { ...stored, ...patch }),
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: async (input) => {
      prompts.push(input.modelPrompt);
      replyIndex += 1;
    },
    resolveLoopTaskSessionId: () => null,
    getLoopRoundRunStatus: () => "end",
    appendLoopRound: (_taskId, record) => {
      stored = { ...stored, rounds: [...stored.rounds, record], currentRound: record.round };
    },
    buildLoopRoundSummary: () => "主任务等待",
    getLastLoopAssistantContent: () => replies[replyIndex - 1] ?? null,
    removeLoopMainDecisionMessage: () => { removedDecisionCount += 1; },
    logError: () => undefined,
  });

  const result = await host.runClassicLoopMainDecision({
    input: { displayPrompt: stored.rootPrompt, modelPrompt: stored.rootPrompt, contextTags: [] },
    target: { tabId: "main-tab", cli: "codex", sessionId: null },
    task: stored,
    round: 1,
  });

  assert.equal(result.status, "waiting");
  assert.equal(prompts.length, 2);
  assert.match(prompts[0], /dist\/loopMainDecisionHelper\.js/u);
  assert.match(prompts[1], /Helper \/ 宿主校验错误：[\s\S]*progressEstimate/u);
  assert.match(prompts[1], /重新读取对应 template/u);
  assert.equal(removedDecisionCount, 1, "只移除非法回复，保留修正后的有效 JSON 气泡");
});

function classicHelperArgv(prompt: string, command: "template" | "build"): string[] {
  const match = new RegExp(`${command} argv：([^\\n]+)`, "u").exec(prompt);
  assert.ok(match, `missing ${command} argv`);
  return JSON.parse(match[1]) as string[];
}

test("classic main accepts the selected real helper receipt through the latest task-state gate", async () => {
  const { runLoopMainDecisionHelper } = require("../../loopMainDecisionHelper") as typeof import("../../loopMainDecisionHelper");
  const { inspectClassicDecisionSubmission } = require("../../loopMainDecisionReceipt") as typeof import("../../loopMainDecisionReceipt");
  let stored: LoopTaskRecord = {
    ...createNeedsReviewTask(), status: "running", currentRound: 1,
    activeSubtaskId: "active-child", activeSubtaskIds: ["active-child"],
    subTasks: [{ id: "active-child", title: "等待中的子任务", status: "running" }],
  };
  let response: string | null = null;
  let runCount = 0;
  let decisionContext: import("../../loopMainDecisionReceipt").ClassicDecisionContext | undefined;
  let submissionStatus: string | undefined;
  let displayedDecision: string | undefined;
  let failureMessage: string | undefined;
  let lastLog: unknown;
  const host = createLoopOrchestrationHost({
    decisionSubtaskMax: () => 1,
    loadedExtensionInstallPath: () => "/opt/sinitek extension",
    getLoopCommunicationPaths: () => ({ dir: os.tmpdir(), mainFile: path.join(os.tmpdir(), "classic-receipt-main.md"), subtasksDir: os.tmpdir() }),
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: () => [],
    isLoopTaskExecutionInterrupted: () => false,
    readLoopTaskRecord: () => stored,
    updateLoopTaskRecord: (_id, patch) => (stored = { ...stored, ...patch }),
    getActiveLoopSubtaskIds: task => task.activeSubtaskIds ?? [],
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: async input => {
      runCount++;
      const contextMatch = /本轮完整校验上下文：([^\n]+)/u.exec(input.modelPrompt);
      assert.ok(contextMatch);
      decisionContext = JSON.parse(contextMatch[1]) as typeof decisionContext;
      const templateArgv = classicHelperArgv(input.modelPrompt, "template");
      templateArgv[4] = "waiting";
      let template = "";
      assert.equal(runLoopMainDecisionHelper({ argv: templateArgv.slice(2), stdout: text => { template += text; }, stderr: text => assert.fail(text) }), 0);
      const buildArgv = classicHelperArgv(input.modelPrompt, "build");
      buildArgv[4] = "waiting";
      const receiptDirectoryIndex = buildArgv.indexOf("--receipt-dir");
      assert.notEqual(receiptDirectoryIndex, -1, JSON.stringify(buildArgv));
      const receiptDirectory = buildArgv[receiptDirectoryIndex + 1];
      let output = "";
      assert.equal(runLoopMainDecisionHelper({
        argv: buildArgv.slice(2), readInput: () => template,
        stdout: text => { output += text; }, stderr: text => assert.fail(text),
      }), 0);
      response = "```json\n" + output.trim() + "\n```";
      const submission = inspectClassicDecisionSubmission(response, decisionContext!, receiptDirectory);
      submissionStatus = submission.decision?.status;
    },
    resolveLoopTaskSessionId: () => null,
    getLoopRoundRunStatus: () => "end",
    appendLoopRound: (_id, record) => { stored = { ...stored, rounds: [...stored.rounds, record] }; },
    buildLoopRoundSummary: () => "主任务等待",
    getLastLoopAssistantContent: () => response,
    removeLoopMainDecisionMessage: () => undefined,
    replaceLoopMainDecisionResponse: (_target, _taskId, _round, _response, replacement) => { displayedDecision = replacement; },
    markLoopTaskInterrupted: (_id, _status, _target, details) => { failureMessage = details?.failureMessage ?? undefined; },
    errorToMessage: error => String(error),
    logError: (_event, payload) => { lastLog = payload; },
  });
  const result = await host.runClassicLoopMainDecision({
    input: { displayPrompt: stored.rootPrompt, modelPrompt: stored.rootPrompt, contextTags: [] },
    target: { tabId: "receipt-main", cli: "codex", sessionId: null }, task: stored, round: 1,
  });
  assert.equal(result.status, "waiting", `${failureMessage ?? JSON.stringify(lastLog)}`);
  assert.equal(runCount, 1, "receipt submission commits once without a model correction");
  assert.ok(decisionContext);
  assert.equal(decisionContext.invocationId.length, 22);
  assert.equal(submissionStatus, "waiting");
  assert.equal(JSON.parse(displayedDecision!).status, "waiting", "replace the receipt bubble with its validated full decision JSON");
});

test("classic Loop reviews every already-reported child together in one main call", async (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "classic-loop-report-bundle-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const reportA = path.join(directory, "worker-a.md");
  const reportB = path.join(directory, "worker-b.md");
  fs.writeFileSync(reportA, "实现 A 已完成，验证结果为通过。", "utf8");
  fs.writeFileSync(reportB, `实现 B 已完成，发现需要主任务评估的遗留项。\n${"后续详细结果；".repeat(800)}\n报告尾部仍需评估。`, "utf8");
  let stored: LoopTaskRecord = {
    ...createNeedsReviewTask(),
    status: "running",
    loopProgressReportAt: 1,
    activeSubtaskId: "worker-c",
    activeSubtaskIds: ["worker-c"],
    subTasks: [
      { id: "worker-a", title: "独立工作 A", status: "completed", progressReportedAt: 2, communicationFile: reportA },
      { id: "worker-b", title: "独立工作 B", status: "completed", progressReportedAt: 3, communicationFile: reportB },
      { id: "worker-c", title: "仍在运行的工作 C", status: "running" },
    ],
  };
  const prompts: string[] = [];
  const waitingDecision: LoopMainDecision = {
    status: "waiting", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 },
    batchDelivery: "none", finalSummary: "等待 C",
  };
  const deps: Parameters<typeof createLoopOrchestrationHost>[0] = {
    decisionSubtaskMax: () => 3,
    getLoopCommunicationPaths: () => ({ dir: directory, mainFile: path.join(directory, "main.md"), subtasksDir: directory }),
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: () => [],
    isLoopTaskExecutionInterrupted: () => false,
    readLoopTaskRecord: () => stored,
    getActiveLoopSubtaskIds: (task) => task.activeSubtaskIds ?? [],
    updateLoopTaskRecord: (_taskId, patch) => (stored = { ...stored, ...patch }),
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: async (input) => { prompts.push(input.modelPrompt); },
    resolveLoopTaskSessionId: () => null,
    getLoopRoundRunStatus: () => "end",
    appendLoopRound: (_taskId, record) => {
      stored = { ...stored, rounds: [...stored.rounds, record], currentRound: record.round };
    },
    buildLoopRoundSummary: () => "主任务等待",
    getLastLoopAssistantContent: () => JSON.stringify(waitingDecision),
  };
  const host = createLoopOrchestrationHost(deps);

  const result = await host.runClassicLoopMainDecision({
    input: { displayPrompt: stored.rootPrompt, modelPrompt: stored.rootPrompt, contextTags: [] },
    target: { tabId: "main-tab", cli: "codex", sessionId: null },
    task: stored,
    round: 4,
  });
  assert.equal(result.status, "waiting");
  assert.equal(prompts.length, 1);
  assert.match(prompts[0] ?? "", /本次主调用开始时已有 2 份尚未核对的子任务汇报/u);
  assert.match(prompts[0] ?? "", /独立工作 A（worker-a）[\s\S]*实现 A 已完成/u);
  assert.match(prompts[0] ?? "", /独立工作 B（worker-b）[\s\S]*实现 B 已完成/u);
  assert.match(prompts[0] ?? "", /需要主任务评估的遗留项/u);
  assert.match(prompts[0] ?? "", /报告尾部仍需评估/u);
  assert.match(prompts[0] ?? "", /不要为每份汇报分别排队发起主任务调用/u);
});

function queuedClassicReportsHarness(overrides: Parameters<typeof createLoopOrchestrationHost>[0] = {}) {
  const { transitionLoopMainDecision } = require("../../extensionHost/loopTaskStateMachine") as typeof import("../../extensionHost/loopTaskStateMachine");
  let stored: LoopTaskRecord = {
    ...createNeedsReviewTask(), status: "running", currentRound: 1, loopProgressReportAt: 1,
    activeSubtaskId: "b", activeSubtaskIds: ["b", "c"],
    subTasks: [
      { id: "a", title: "已汇报 A", status: "completed", progressReportedAt: 2 },
      { id: "b", title: "工作 B", status: "running" },
      { id: "c", title: "工作 C", status: "running" },
    ],
  };
  let reply: unknown = {
    status: "waiting", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "all",
  };
  let onRun: (call: number) => void | Promise<void> = () => undefined;
  let removed = 0;
  const prompts: string[] = [];
  const systemMessages: string[] = [];
  const decisions: LoopMainDecision[] = [];
  const applied: LoopMainDecision[] = [];
  const runningOwners = new Set<string>();
  const host = createLoopOrchestrationHost({
    decisionSubtaskMax: () => 3,
    readLoopTaskRecord: () => stored,
    updateLoopTaskRecord: (_id, patch) => (stored = { ...stored, ...patch }),
    getActiveLoopSubtaskIds: task => task.activeSubtaskIds ?? [],
    isSubtaskRunActive: (_taskId, id) => runningOwners.has(id),
    getLoopCommunicationPaths: () => ({ dir: os.tmpdir(), mainFile: path.join(os.tmpdir(), "queued-classic-main.md"), subtasksDir: os.tmpdir() }),
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: () => [],
    isLoopTaskExecutionInterrupted: () => stored.status === "stopped",
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: async (input, options) => {
      const prompt = options?.prepareModelPrompt ? await options.prepareModelPrompt() : input.modelPrompt;
      if (prompt === null) return;
      prompts.push(prompt);
      await onRun(prompts.length);
    },
    resolveLoopTaskSessionId: () => null,
    getLoopRoundRunStatus: () => "end",
    appendLoopRound: (_id, record) => { stored = { ...stored, rounds: [...stored.rounds, record] }; },
    buildLoopRoundSummary: () => "本轮判断",
    getLastLoopAssistantContent: () => JSON.stringify(reply),
    removeLoopMainDecisionMessage: () => { removed++; },
    appendLoopMainSubChatMainDecision: (_task, decision) => { decisions.push(decision); },
    appendSystemMessageForLoop: (_target, message) => { systemMessages.push(message); },
    applyLoopMainDecision: (_id, decision, progressSnapshot, _existing, options) => {
      applied.push(decision);
      const result = transitionLoopMainDecision({
        task: stored, decision, progressSnapshot, deferTerminalStatus: options?.deferTerminalStatus, now: Date.now(),
      });
      stored = { ...stored, ...result.patch };
      return { status: result.status, task: stored, subtasks: result.subtasks };
    },
    logError: () => undefined,
    ...overrides,
  });
  return {
    host, prompts, systemMessages, decisions, applied, runningOwners, task: () => stored, removed: () => removed,
    patch: (patch: Partial<LoopTaskRecord>) => { stored = { ...stored, ...patch }; },
    reply: (value: unknown) => { reply = value; },
    onRun: (handler: typeof onRun) => { onRun = handler; },
    finish: (id: string, status: "completed" | "blocked" = "completed") => {
      const at = Math.max(stored.loopProgressReportAt ?? 0, ...stored.subTasks.map(item => item.progressReportedAt ?? 0)) + 1;
      stored = { ...stored,
        activeSubtaskIds: stored.activeSubtaskIds?.filter(value => value !== id || status === "blocked"),
        subTasks: stored.subTasks.map(item => item.id === id ? { ...item, status, progressReportedAt: at, summary: `晚到汇报 ${id}` } : item),
      };
    },
    run: (round = 1, blockedReviewSummary?: string) => host.runClassicLoopMainDecision({
      input: { displayPrompt: stored.rootPrompt, modelPrompt: stored.rootPrompt, contextTags: [] },
      target: { tabId: "queued-main", cli: "codex", sessionId: null }, task: stored, round, blockedReviewSummary,
    }),
  };
}

function captureClassicDispatchLogs(context: import("node:test").TestContext) {
  const logger = require("../../logger") as typeof import("../../logger");
  const entries: unknown[] = [];
  context.mock.method(logger, "logInfo", async (event: string, data?: unknown) => {
    if (event === "loop-main-dispatch") entries.push(data);
  });
  return entries;
}

function classicDispatchLogIdentity(env: ReturnType<typeof queuedClassicReportsHarness>, round: number) {
  assert.equal(env.prompts.length, 1, "本次派发只对应一次主调用");
  const context = /本轮完整校验上下文：(\{[^\n]+\})/u.exec(env.prompts[0]);
  assert.ok(context, "主调用提示包含冻结的回执上下文");
  const { invocationId } = JSON.parse(context[1]) as { invocationId: string };
  const key = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 24);
  return { taskKey: key(env.task().id), round, invocationKey: key(invocationId) };
}

test("经典 Loop 的拆解和决策只在匹配的主调用启动后显示，结束时清除", async () => {
  for (const round of [1, 2]) {
    const seen: Array<string | undefined> = [];
    const env = queuedClassicReportsHarness({
      runPrompt: async (input, options) => {
        const taskId = input.loopTaskId!;
        seen.push(env.host.getActiveMainActivity(taskId, "queued-main"));
        options?.onStarted?.();
        seen.push(env.host.getActiveMainActivity(taskId, "queued-main"), env.host.getActiveMainActivity(taskId, "other"));
      },
    });
    if (round === 1) env.patch({ subTasks: [], activeSubtaskIds: [], activeSubtaskId: undefined });
    await env.run(round);
    assert.deepEqual(seen.slice(0, 3), [undefined, round === 1 ? "decomposing" : "deciding", undefined]);
    assert.equal(env.host.getActiveMainActivity(env.task().id, "queued-main"), undefined);
  }
});

test("classic main resumes the same round after an identity lock interrupts admission and receipt writes", async () => {
  const { OrdinaryUpdateIdentityLockBusy } = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
  let currentRun: ReturnType<NonNullable<Parameters<typeof createLoopOrchestrationHost>[0]["getLatestLoopRoundRunRecord"]>> = null;
  const report = (id: string) => ({ id, status: "end" } as NonNullable<typeof currentRun>);
  let locked = false;
  let preparations = 0;
  let invocations = 0;
  let modelCalls = 0;
  let receipts = 0;
  let snapshotReads = 0;
  let retryInspected = false;
  const harness = queuedClassicReportsHarness({
    readLoopTaskRecord: (_id, options) => {
      if (locked) {
        if (options?.throwOnIdentityLock) throw new OrdinaryUpdateIdentityLockBusy("record-read");
        return null;
      }
      snapshotReads++;
      return harness.task();
    },
    updateLoopTaskRecord: (_id, patch, options) => {
      if (options?.throwOnIdentityLock && patch.currentRound === 21 && ++preparations === 1) {
        throw new OrdinaryUpdateIdentityLockBusy("host-route");
      }
      harness.patch(patch);
      return harness.task();
    },
    getLatestLoopRoundRunRecord: () => currentRun,
    runPrompt: async (input, options) => {
      assert.equal(input.loopRound, 21);
      assert.ok(options?.isClassicMainParentInactive);
      if (++invocations === 1) {
        locked = true;
        assert.equal(options.isClassicMainParentInactive(), true);
        locked = false;
        assert.equal(options.isClassicMainParentInactive(), true);
        retryInspected = true;
        return;
      }
      assert.equal(options.isClassicMainParentInactive(), false);
      modelCalls++;
      currentRun = report("new-run");
      locked = true;
      assert.equal(options.isClassicMainParentInactive(), false);
      locked = false;
    },
    appendLoopRound: (_id, record, options) => {
      assert.equal(options?.throwOnIdentityLock, true);
      if (++receipts === 1) throw new OrdinaryUpdateIdentityLockBusy("identity-commit");
      harness.patch({ rounds: [...harness.task().rounds, record] });
    },
    logError: (event) => assert.fail(event),
  });
  currentRun = report("previous-run");
  const result = await harness.run(21);
  assert.equal(result.status, "waiting");
  assert.equal(modelCalls, 1);
  assert.equal(invocations, 2);
  assert.equal(receipts, 2);
  assert.ok(retryInspected && snapshotReads >= 2);
  assert.deepEqual(harness.task().rounds.map(record => [record.round, record.status]), [[21, "end"]]);
});

test("classic main respects a stop saved between retries of a lock-blocked invocation", async () => {
  const { OrdinaryUpdateIdentityLockBusy } = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
  let locked = false;
  let attempts = 0;
  const harness = queuedClassicReportsHarness({
    readLoopTaskRecord: (_id, options) => {
      if (locked && options?.throwOnIdentityLock) throw new OrdinaryUpdateIdentityLockBusy("record-read");
      return harness.task();
    },
    getLatestLoopRoundRunRecord: () => null,
    runPrompt: async (_input, options) => {
      if (++attempts === 1) {
        locked = true;
        assert.equal(options?.isClassicMainParentInactive?.(), true);
        locked = false;
        harness.patch({ status: "stopped", userStopSource: "group-chat" });
      }
      assert.equal(options?.isClassicMainParentInactive?.(), true);
    },
    getLastLoopAssistantContent: () => assert.fail("未启动的轮次不能读取主任务回复"),
    appendLoopRound: () => assert.fail("未启动的轮次不能登记为已执行"),
    logError: (event) => assert.fail(event),
  });
  const result = await harness.run(21);
  assert.equal(result.status, "interrupted");
  assert.equal(result.status === "interrupted" && result.runStatus, "stopped");
  assert.equal(harness.task().status, "stopped");
  assert.equal(harness.decisions.length, 0);
});

test("classic main never accepts an old round result when a new invocation returned before starting", async () => {
  const past = { id: "old-run", status: "end" } as NonNullable<ReturnType<
    NonNullable<Parameters<typeof createLoopOrchestrationHost>[0]["getLatestLoopRoundRunRecord"]>>>;
  const harness = queuedClassicReportsHarness({
    getLatestLoopRoundRunRecord: () => past,
    getLastLoopAssistantContent: () => assert.fail("旧执行记录不能授权读取本轮决策"),
    appendLoopRound: () => assert.fail("未启动的轮次不能登记为已执行"),
    logError: (event) => assert.fail(event),
  });
  const result = await harness.run(21);
  assert.equal(result.status, "interrupted");
  assert.equal(harness.prompts.length, 1);
});


test("classic Loop queues late reports without cancelling or discarding the active decision", async () => {
  const env = queuedClassicReportsHarness();
  env.patch({ activeSubtaskIds: ["b", "c", "d"], subTasks: [...env.task().subTasks, { id: "d", title: "工作 D", status: "running" }] });
  let finishMain!: () => void;
  let started!: () => void;
  const startedMain = new Promise<void>(resolve => { started = resolve; });
  env.onRun(() => new Promise<void>(resolve => { finishMain = resolve; started(); }));
  let returned = false;
  const run = env.run().then(result => { returned = true; return result; });
  await startedMain;
  env.finish("b");
  env.finish("c");
  env.host.wakeClassicLoop(env.task().id);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(returned, false, "晚到汇报不结束或替换正在生成的回复");
  assert.equal(env.prompts.length, 1);
  finishMain();
  assert.equal((await run).status, "waiting");
  assert.equal(env.removed(), 0);
  assert.equal(env.decisions.length, 1);
  assert.equal(env.task().loopProgressReportAt, 2, "仅消费调用开始时的汇报");
  env.onRun(() => undefined);
  assert.equal((await env.run(2)).status, "waiting");
  assert.match(env.prompts[1], /本轮新增汇报：b、c。/);
  assert.equal(env.task().loopProgressReportAt, 4);
});

test("classic Loop cancels an active JSON decision when a supplemental requirement arrives", async () => {
  let release!: () => void;
  let cancelled = false;
  const running = new Promise<void>(resolve => { release = resolve; });
  const env = queuedClassicReportsHarness({
    cancelClassicMainInvocation: () => { cancelled = true; release(); return true; },
    runPrompt: async (input, options) => {
      assert.ok(await options?.prepareModelPrompt?.() ?? input.modelPrompt);
      options?.onStarted?.();
      await running;
    },
  });
  const task = env.task();
  const decision = env.host.runClassicLoopMainDecision({
    input: { displayPrompt: task.rootPrompt, modelPrompt: task.rootPrompt, contextTags: [] },
    target: { tabId: "queued-main", cli: "codex", sessionId: null }, task, round: 1,
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  env.patch({ supplementalRequirements: ["新增要求"] });
  const delivery = env.host.appendSupplementToCurrentMain(task.id, "新增要求", async () => true);
  assert.equal(await delivery, true);
  assert.equal((await decision).status, "pending-requirements");
  assert.equal(cancelled, true);
});

test("经典 Loop 拒绝未经核查的授权假设，复核后直接派发有用工作", async () => {
  const env = queuedClassicReportsHarness();
  env.patch({ activeSubtaskId: null, activeSubtaskIds: [], subTasks: [], loopProgressReportAt: undefined });
  const progress = { estimatedRemainingRounds: 2, progressEstimate: { delivered: 0, implementation: 1, verification: 1, rework: 0 }, batchDelivery: "none" };
  env.reply({ ...progress, status: "blocked", blocker: {
    ...LOOP_BLOCKER_EXAMPLE, externalPrerequisite: undefined,
    cause: "推测要等用户另外批准才能实施已明确要求的本地工作。",
  } });
  env.onRun(call => {
    if (call !== 3) return;
    env.reply({ ...progress, status: "continue", subtasks: [{
      id: "repair", title: "修复已定位的本地实现问题", progressWeightPercent: 100,
      prompt: "按照用户原始要求，在当前工作区排查并修复本地实现问题，复用已有校验逻辑。对照现有事实来源选择实际可行的实现路径，按本项目规则验证受影响的行为，汇报改动范围、验证步骤、观察结果以及仍未完成的事项。",
    }] });
  });
  assert.equal((await env.run()).status, "continue");
  assert.equal(env.prompts.length, 3);
  assert.match(env.prompts[0], /规则未要求另行审批/);
  assert.match(env.prompts[1], /在原执行环境检查前置条件的实际入口/);
  assert.match(env.prompts[2], /externalPrerequisite/);
  assert.deepEqual(env.applied.map(decision => decision.status), ["continue"]);
  assert.equal(env.task().pendingClarification, undefined);
  assert.equal(env.task().loopExternalPrerequisite, undefined);
  assert.deepEqual(env.task().activeSubtaskIds, ["repair"]);
});

test("经典 Loop 自行处理恢复选项并在实际核查后保存外部阻塞", async () => {
  const env = queuedClassicReportsHarness();
  env.patch({ activeSubtaskId: null, activeSubtaskIds: [], subTasks: [] });
  const blocked = { status: "blocked", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 0, verification: 1, rework: 0 }, batchDelivery: "none" };
  env.reply({ ...blocked, blocker: { ...LOOP_BLOCKER_EXAMPLE, recoveryOptions: [
    { label: "检查现有契约", action: "读取已配置环境中已发布的版本。", verification: "确认必填字段。" },
  ] } });
  env.onRun(call => {
    if (call === 2) env.reply({ ...blocked, blocker: LOOP_BLOCKER_EXAMPLE });
  });
  assert.equal((await env.run()).status, "needs-review");
  assert.equal(env.prompts.length, 2);
  assert.match(env.prompts[1], /已配置环境中已发布的版本/);
  assert.deepEqual(env.applied.map(decision => decision.status), ["blocked"]);
  assert.equal(env.task().pendingClarification, undefined);
  assert.deepEqual(env.task().loopExternalPrerequisite, LOOP_BLOCKER_EXAMPLE.externalPrerequisite);
  assert.match(env.task().finalSummary ?? "", /本次前置条件核查/);
});

test("经典 Loop 恢复旧熔断记录后在首次调用就核查原入口", async () => {
  const env = queuedClassicReportsHarness();
  env.patch({ activeSubtaskId: null, activeSubtaskIds: [], subTasks: [] });
  env.reply({ status: "blocked", estimatedRemainingRounds: 1, blocker: LOOP_BLOCKER_EXAMPLE,
    progressEstimate: { delivered: 1, implementation: 0, verification: 1, rework: 0 }, batchDelivery: "none" });
  assert.equal((await env.run(1, "上次怀疑没有兼容登记")).status, "needs-review");
  assert.equal(env.prompts.length, 1);
  assert.match(env.prompts[0], /服务、配置、登记或收件位置/);
  assert.match(env.prompts[0], /上次怀疑没有兼容登记/);
});

test("classic Loop applies completion when its child reports were already in the decision snapshot", async () => {
  const env = queuedClassicReportsHarness();
  env.patch({ activeSubtaskId: null, activeSubtaskIds: [], subTasks: env.task().subTasks.map((item, index) => ({
    ...item, status: "completed", progressReportedAt: 2 + index,
  })) });
  env.reply({ status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
    progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 },
    batchDelivery: "all", finalSummary: "完成", answerConclusion: "完成" });
  env.onRun(() => { env.host.wakeClassicLoop(env.task().id); });
  assert.equal((await env.run()).status, "completed");
  assert.equal(env.task().status, "completed");
  assert.equal(env.applied[0]?.status, "completed");
});

for (const status of ["completed", "blocked"] as const) {
  test(`classic Loop commits a terminal decision before waking for a child report received during JSON generation (${status})`, async () => {
    const env = queuedClassicReportsHarness();
    env.patch({
      clarificationCount: 3,
      activeSubtaskId: "b",
      activeSubtaskIds: ["b"],
      subTasks: env.task().subTasks.filter(item => item.id !== "c"),
    });
    env.reply(status === "completed"
      ? { status, estimatedRemainingRounds: 0, progressPercent: 100, answerConclusion: "完成", finalSummary: "完成" }
      : { status, estimatedRemainingRounds: 1, blocker: LOOP_BLOCKER_EXAMPLE,
        progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 },
        batchDelivery: "all", finalSummary: "阻塞" });
    const observer = env.host.observeClassicLoop(env.task().id);
    const revision = observer.revision();
    env.onRun(() => {
      env.finish("b");
      env.host.wakeClassicLoop(env.task().id);
    });
    try {
      const result = await env.run();
      assert.equal(result.status, "waiting");
      assert.equal(env.applied[0]?.status, status, "当前 JSON 决策先完成状态应用");
      assert.equal(env.task().status, "running", "应用终态后保留主任务继续处理未读报告");
      assert.equal(env.task().loopProgressReportAt, 2, "只确认生成当前决策时已读取的汇报");
      assert.equal(env.task().subTasks.find(item => item.id === "b")?.progressReportedAt, 3);
      assert.equal(env.removed(), 0, "保留主任务本轮的决策 JSON");
      assert.ok(observer.revision() > revision, "待处理的子任务报告会唤醒原主控制器");
    } finally {
      observer.dispose();
    }

    env.reply({ status: "waiting", estimatedRemainingRounds: 1,
      progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "all" });
    env.onRun(() => undefined);
    assert.equal((await env.run(2)).status, "needs-review");
    assert.match(env.prompts[1] ?? "", /本轮新增汇报：b。/);
    assert.doesNotMatch(env.prompts[1] ?? "", /本轮新增汇报：a、b。/);
    assert.equal(env.task().loopProgressReportAt, 3, "下一次决策确认处理晚到的子任务汇报");
  });
}

for (const arrivalCall of [1, 2]) {
  test(`classic Loop preserves frozen reports when a sibling becomes blocked during call ${arrivalCall} of JSON correction`, async () => {
    const env = queuedClassicReportsHarness();
    env.reply({ status: "waiting" });
    env.onRun(call => {
      if (call === arrivalCall) env.finish("b", "blocked");
      if (call === 2) {
        env.reply({ status: "waiting", estimatedRemainingRounds: 1,
          progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "all" });
      }
    });
    assert.equal((await env.run()).status, "waiting");
    assert.equal(env.prompts.length, 2, "只纠正非法 JSON，不因晚到 blocked 汇报重问");
    assert.match(env.prompts[1], /本轮新增汇报：a。/);
    assert.match(env.prompts[1], /当前没有 blocked 子任务。/);
    assert.equal(env.removed(), 1, "保留纠正后的有效回复");
    assert.equal(env.task().loopProgressReportAt, 2);
    assert.equal(env.task().subTasks.find(item => item.id === "b")?.status, "blocked");
  });
}

for (const status of ["waiting", "completed", "blocked"] as const) {
  test(`classic Loop ${status} defers closing until the last late report is processed and keeps the wake`, async () => {
    const env = queuedClassicReportsHarness();
    env.patch({ activeSubtaskId: "b", activeSubtaskIds: ["b"], subTasks: env.task().subTasks.filter(item => item.id !== "c") });
    if (status === "completed") env.reply({ status, estimatedRemainingRounds: 0, progressPercent: 100, answerConclusion: "已完成", finalSummary: "已完成" });
    if (status === "blocked") env.reply({ status, estimatedRemainingRounds: 1, blocker: LOOP_BLOCKER_EXAMPLE,
      progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "all" });
    const observer = env.host.observeClassicLoop(env.task().id);
    const revision = observer.revision();
    env.onRun(() => {
      env.finish("b");
      env.patch({ activeSubtaskId: null });
    });
    try {
      assert.equal((await env.run()).status, "waiting");
      assert.equal(env.task().status, "running");
      assert.equal(env.task().loopProgressReportAt, 2);
      assert.equal(env.removed(), 0);
      assert.ok(observer.revision() > revision, "复用当前控制器，已到达的汇报不会丢失唤醒");
      await observer.wait(revision);
    } finally { observer.dispose(); }
  });
}

test("classic Loop queues an executor exit without changing the current blocked-action obligation", async () => {
  const env = queuedClassicReportsHarness();
  env.patch({ subTasks: env.task().subTasks.map(item => item.id === "b" ? { ...item, status: "blocked" } : item) });
  env.runningOwners.add("b");
  env.onRun(() => {
    env.finish("b", "blocked");
    env.runningOwners.delete("b");
  });
  assert.equal((await env.run()).status, "waiting");
  assert.equal(env.prompts.length, 1, "新退出的 blocked 成员留给下一次调用处置");
  assert.equal(env.removed(), 0);
  assert.equal(env.task().loopProgressReportAt, 2);
});

test("classic Loop commits independent dispatch while leaving late reports for the next decision", async () => {
  const env = queuedClassicReportsHarness();
  env.reply({ status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 2, verification: 0, rework: 0 }, batchDelivery: "all",
    subtasks: [{ id: "new", title: "独立工作", prompt: "独立完成当前交付并汇报结果。".repeat(60), progressWeightPercent: 10, writeFiles: ["src/new.ts"] }],
  });
  env.onRun(() => env.finish("b"));
  const result = await env.run();
  assert.equal(result.status, "continue");
  assert.equal("subtasks" in result && result.subtasks[0].id, "new");
  assert.equal(env.task().loopProgressReportAt, 2);
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.progressReportedAt, 3);
  assert.equal(env.removed(), 0);
});

test("classic Loop does not overwrite an unread late report when the decision reuses its ID", async () => {
  const env = queuedClassicReportsHarness();
  env.reply({ status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 2, verification: 0, rework: 0 }, batchDelivery: "all",
    subtasks: [{ id: "b", title: "继续工作 B", prompt: "沿原任务继续完成交付并汇报结果。".repeat(60), progressWeightPercent: 10 }],
  });
  env.onRun(() => env.finish("b"));
  assert.equal((await env.run()).status, "waiting");
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.status, "completed");
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.progressReportedAt, 3);
  assert.equal(env.task().loopProgressReportAt, 2);
});

for (const unrelatedLateReport of [false, true]) {
  const title = unrelatedLateReport
    ? "classic Loop logs 11 pending candidates when a late report is unrelated to the batch"
    : "classic Loop applies 11 independent candidates at capacity 21 while retaining 10 active members";
  test(title, async (context) => {
    const logs = captureClassicDispatchLogs(context);
    const { runLoopMainDecisionHelper } = require("../../loopMainDecisionHelper") as typeof import("../../loopMainDecisionHelper");
    const promptMarker = "SYNTHETIC_PRIVATE_ROOT_PROMPT";
    const bodyMarker = "SYNTHETIC_PRIVATE_DECISION_BODY";
    const writePath = "src/synthetic-private-path";
    const env = queuedClassicReportsHarness({
      decisionSubtaskMax: () => 21,
      loadedExtensionInstallPath: () => path.resolve(__dirname, "../../.."),
    });
    const activeIds = ["b", "c", ...Array.from({ length: 8 }, (_, index) => `active-${index + 1}`)];
    env.patch({
      rootPrompt: promptMarker,
      activeSubtaskId: activeIds[0],
      activeSubtaskIds: activeIds,
      subTasks: [
        ...env.task().subTasks,
        ...activeIds.slice(2).map(id => ({ id, title: `在途 ${id}`, status: "running" as const })),
      ],
    });
    const candidateIds = Array.from({ length: 11 }, (_, index) => `candidate-${index + 1}`);
    const decision = { status: "continue", estimatedRemainingRounds: 1, parallelReason: bodyMarker,
      progressEstimate: { delivered: 1, implementation: 11, verification: 0, rework: 0 }, batchDelivery: "all",
      subtasks: candidateIds.map((id, index) => ({
        id, title: `独立候选 ${index + 1}`, prompt: "独立完成当前交付并汇报结果。".repeat(60),
        progressWeightPercent: 1, writeFiles: [`${writePath}-${index + 1}.ts`],
      })),
    };
    let receipt = "";
    let receiptDirectory = "";
    env.onRun(call => {
      assert.equal(call, 1);
      const argv = classicHelperArgv(env.prompts[0], "build");
      argv[4] = "continue";
      const directoryIndex = argv.indexOf("--receipt-dir");
      assert.notEqual(directoryIndex, -1);
      receiptDirectory = argv[directoryIndex + 1];
      assert.equal(runLoopMainDecisionHelper({
        argv: argv.slice(2), readInput: () => JSON.stringify(decision),
        stdout: text => { receipt += text; }, stderr: text => assert.fail(text),
      }), 0);
      env.reply(JSON.parse(receipt));
      if (unrelatedLateReport) env.finish("b");
    });

    const result = await env.run(4);

    assert.equal(result.status, "continue");
    assert.deepEqual(result.subtasks.map(item => item.id), candidateIds, "11 个无冲突候选按决策原序进入待启动批次");
    const retainedIds = unrelatedLateReport ? activeIds.slice(1) : activeIds;
    assert.deepEqual(env.task().activeSubtaskIds, [...retainedIds, ...candidateIds]);
    assert.equal(env.applied.length, 1);
    assert.equal(env.applied[0].parallelReason, bodyMarker);
    assert.ok(env.prompts[0].includes(promptMarker));
    const pending = env.task().subTasks.filter(item => candidateIds.includes(item.id) && item.status === "pending");
    assert.equal(pending.length, 11);
    assert.ok(pending.every(item => item.classicAttemptPhase === undefined && item.lastStartedAt === undefined));
    const memberB = env.task().subTasks.find(item => item.id === "b");
    assert.equal(memberB?.status, unrelatedLateReport ? "completed" : "running");
    assert.equal(memberB?.summary, unrelatedLateReport ? "晚到汇报 b" : undefined);
    assert.equal(env.task().loopProgressReportAt, 2, "无关汇报留给下一次主调用");

    const identity = classicDispatchLogIdentity(env, 4);
    const counts = {
      candidateCount: 11, capacity: 21, activeCount: retainedIds.length, remaining: 21 - retainedIds.length,
      lateUnreadReportCount: unrelatedLateReport ? 1 : 0, lateUnreadCandidateCount: 0, activeCandidateCount: 0,
    };
    assert.deepEqual(logs, [
      { ...identity, ...counts, stage: "review", result: "validated", invocationLimit: 11,
        validationBaseLimit: counts.remaining, plannedCloseCount: 0 },
      { ...identity, ...counts, stage: "outcome", result: "committed", capacityDeferredCount: 0,
        admittedCandidateCount: 11, enqueuedCount: pending.length },
    ]);
    const serialized = JSON.stringify(logs);
    const receiptRef = JSON.parse(receipt).classicDecisionReceipt as string;
    assert.ok(receiptRef && receiptDirectory);
    for (const marker of [promptMarker, bodyMarker, writePath, receiptRef, receiptDirectory]) {
      assert.equal(serialized.includes(marker), false, "派发诊断不应包含合成私密数据");
    }
  });
}

test("classic Loop rechecks live dispatch capacity after reading a fenced receipt", async (context) => {
  const logs = captureClassicDispatchLogs(context);
  const { runLoopMainDecisionHelper } = require("../../loopMainDecisionHelper") as typeof import("../../loopMainDecisionHelper");
  const progress = {
    estimatedRemainingRounds: 1, progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 },
    batchDelivery: "all",
  };
  let limit = 3;
  let reply = "";
  const env = queuedClassicReportsHarness({
    decisionSubtaskMax: () => limit,
    loadedExtensionInstallPath: () => path.resolve(__dirname, "../../.."),
    getLastLoopAssistantContent: () => reply,
  });
  env.onRun(call => {
    if (call > 1) {
      reply = JSON.stringify({ status: "waiting", ...progress });
      return;
    }
    const argv = classicHelperArgv(env.prompts[0], "build");
    argv[4] = "continue";
    const dispatch = {
      status: "continue", ...progress,
      subtasks: [{
        id: "next", title: "下一项工作", prompt: "请核对工作区中的合成输入并逐项记录执行情况和验证结果。".repeat(8),
        progressWeightPercent: 100,
      }],
    };
    let stdout = "";
    assert.equal(runLoopMainDecisionHelper({
      argv: argv.slice(2), readInput: () => JSON.stringify(dispatch),
      stdout: text => { stdout += text; }, stderr: text => assert.fail(text),
    }), 0);
    reply = "```json\n" + stdout.trim() + "\n```";
    limit = 2;
  });
  assert.equal((await env.run()).status, "waiting");
  assert.equal(env.prompts.length, 2);
  assert.deepEqual(env.applied, []);
  assert.ok(logs.some(entry => (entry as { result?: string }).result === "rejected_capacity"));
  assert.equal(env.task().subTasks.some(member => member.id === "next"), false);
});

test("classic Loop logs late unread deferral before an active conflict in the same batch", async (context) => {
  const logs = captureClassicDispatchLogs(context);
  const env = queuedClassicReportsHarness({ decisionSubtaskMax: () => 21 });
  const activeIds = ["b", "c", ...Array.from({ length: 8 }, (_, index) => `active-${index + 1}`)];
  env.patch({
    activeSubtaskId: activeIds[0],
    activeSubtaskIds: activeIds,
    subTasks: [
      ...env.task().subTasks,
      ...activeIds.slice(2).map(id => ({ id, title: `在途 ${id}`, status: "running" as const })),
    ],
  });
  const candidateIds = ["c", "b", ...Array.from({ length: 9 }, (_, index) => `candidate-${index + 1}`)];
  env.reply({ status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 11, verification: 0, rework: 0 }, batchDelivery: "all",
    subtasks: candidateIds.map((id, index) => ({
      id, title: `混合批次候选 ${index + 1}`, prompt: "独立完成当前交付并汇报结果。".repeat(60),
      progressWeightPercent: 1, writeFiles: [`src/mixed-${index + 1}.ts`],
    })),
  });
  env.onRun(() => env.finish("b"));
  const result = await env.run(5);

  assert.equal(result.status, "waiting", "同 ID 未读汇报冲突时暂缓整批候选");
  assert.equal(env.applied.length, 0, "冲突批次没有提交应用");
  assert.equal("subtasks" in result ? result.subtasks : undefined, undefined, "waiting 结果不向调度方交付候选任务");
  assert.deepEqual(env.task().subTasks.filter(item => candidateIds.slice(2).includes(item.id)), [], "不写入或派发批次中的新候选");
  assert.deepEqual(env.task().activeSubtaskIds, activeIds.slice(1));
  assert.equal(env.task().subTasks.find(item => item.id === "c")?.status, "running");
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.status, "completed", "迟到汇报的完成状态保留");
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.summary, "晚到汇报 b", "迟到汇报内容保留");
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.progressReportedAt, 3);
  assert.equal(env.task().loopProgressReportAt, 2);
  assert.ok(env.systemMessages.some(message => /暂缓|留待|重新评估/u.test(message) && /\bb\b/u.test(message)),
    "宿主应说明本批暂缓并指出冲突的已汇报成员 ID");
  const identity = classicDispatchLogIdentity(env, 5);
  const counts = {
    candidateCount: 11, capacity: 21, activeCount: 9, remaining: 12,
    lateUnreadReportCount: 1, lateUnreadCandidateCount: 1, activeCandidateCount: 1,
  };
  assert.deepEqual(logs, [
    { ...identity, ...counts, stage: "review", result: "validated", invocationLimit: 11,
      validationBaseLimit: 12, plannedCloseCount: 0 },
    { ...identity, ...counts, stage: "outcome", result: "deferred_late_unread",
      capacityDeferredCount: 0, firstLateUnreadPosition: 2, enqueuedCount: 0 },
  ]);

  env.onRun(() => undefined);
  env.reply({ status: "waiting", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "partial" });
  assert.equal((await env.run(6)).status, "waiting", "保留的汇报仍可由后续主决策评估");
  assert.match(env.prompts[1], /本轮新增汇报：b/u);
  assert.equal(env.task().loopProgressReportAt, 3);
});

test("classic Loop blocked settlement does not consume a late sibling report", async () => {
  const env = queuedClassicReportsHarness();
  env.patch({ subTasks: env.task().subTasks.map(item => item.id === "c" ? { ...item, status: "blocked" } : item) });
  env.reply({ status: "waiting", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "all",
    blockedSubtaskActions: [{ subtaskId: "c", action: "complete", evidence: "已读取 C 的成功交付汇报" }],
  });
  env.onRun(() => env.finish("b"));
  assert.equal((await env.run()).status, "waiting");
  assert.equal(env.task().subTasks.find(item => item.id === "c")?.status, "completed");
  assert.equal(env.task().loopProgressReportAt, 2);
  env.onRun(() => undefined);
  env.reply({ status: "completed", estimatedRemainingRounds: 0, progressPercent: 100, answerConclusion: "已完成", finalSummary: "已读完全部汇报" });
  assert.equal((await env.run(2)).status, "completed");
  assert.match(env.prompts[1], /本轮新增汇报：b、c。/);
});

test("classic Loop still invalidates a reply for new requirements and respects user stop", async () => {
  for (const cause of ["requirements", "stop"] as const) {
    const env = queuedClassicReportsHarness();
    env.onRun(() => {
      env.finish("b");
      env.patch(cause === "stop" ? { status: "stopped", userStopSource: "group-chat" }
        : { supplementalRequirements: ["新增交付范围"] });
    });
    assert.equal((await env.run()).status, cause === "stop" ? "interrupted" : "pending-requirements");
    assert.equal(env.task().loopProgressReportAt, 1);
    assert.equal(env.decisions.length, 0);
  }
});

test("classic Loop refreshes requirements, reports and helper capacity after preparation waits", async () => {
  let releasePreparation!: () => void;
  const preparation = new Promise<void>(resolve => { releasePreparation = resolve; });
  let enteredPreparation!: () => void;
  const entered = new Promise<void>(resolve => { enteredPreparation = resolve; });
  let dispatchedPrompt = "";
  const env = queuedClassicReportsHarness({
    buildLoopSupplementalRequirementsLines: task => task.supplementalRequirements ?? [],
    runPrompt: async (input, options) => {
      assert.doesNotMatch(input.modelPrompt, /更正为大写 JAVA_HOME/);
      enteredPreparation();
      await preparation;
      assert.ok(options?.prepareModelPrompt);
      dispatchedPrompt = await options.prepareModelPrompt() ?? "";
    },
  });
  env.patch({ supplementalRequirements: ["启动包使用 java_home"] });
  env.reply({ status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 2, verification: 0, rework: 0 }, batchDelivery: "all",
    subtasks: [{ id: "new", title: "独立工作", prompt: "根据最新 JAVA_HOME 要求完成交付并汇报结果。".repeat(30), progressWeightPercent: 10, writeFiles: ["src/new.ts"] }],
  });
  const run = env.run();
  await entered;
  env.patch({ supplementalRequirements: ["启动包使用 java_home", "更正为大写 JAVA_HOME"] });
  env.finish("b");
  releasePreparation();
  const result = await run;
  assert.equal(result.status, "continue");
  assert.equal("subtasks" in result && result.subtasks[0].id, "new");
  assert.match(dispatchedPrompt, /更正为大写 JAVA_HOME/);
  assert.match(dispatchedPrompt, /本轮新增汇报：a、b。/);
  const context = JSON.parse(/本轮完整校验上下文：(\{[^\n]+\})/u.exec(dispatchedPrompt)![1]);
  assert.equal(context.subtaskMax, 2);
  assert.deepEqual(context.controllableSubtaskIds, ["c"]);
  assert.equal(env.task().loopProgressReportAt, 3);
  assert.equal(env.removed(), 0);
});

test("classic Loop abandons a correction when new requirements arrive during preparation", async () => {
  let calls = 0;
  let correctionsDispatched = 0;
  const env = queuedClassicReportsHarness({
    runPrompt: async (_input, options) => {
      if (++calls === 2) env.patch({ supplementalRequirements: ["更正为大写 JAVA_HOME"] });
      const prompt = await options?.prepareModelPrompt?.();
      if (calls === 2 && prompt !== null) correctionsDispatched++;
    },
  });
  env.reply({ status: "waiting" });
  assert.equal((await env.run()).status, "pending-requirements");
  assert.equal(calls, 2);
  assert.equal(correctionsDispatched, 0);
  assert.equal(env.task().loopProgressReportAt, 1);
  assert.equal(env.decisions.length, 0);
});

test("classic blocked-only recovery settles by evidence and then completes the parent", async () => {
  let liveSubtask = true;
  let stored: LoopTaskRecord = {
    ...createNeedsReviewTask(), status: "running", currentRound: 3,
    activeSubtaskId: "blocked-1", activeSubtaskIds: ["blocked-1"],
    subTasks: [{ id: "blocked-1", title: "恢复子任务", prompt: "原始工作", status: "blocked", summary: "上次中断", executionFailure: "CLI 退出" }],
  };
  const completedDecision = {
    status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
    answerConclusion: "交付已确认", finalSummary: "按成功汇报证据结算。",
    blockedSubtaskActions: [{ subtaskId: "blocked-1", action: "complete", evidence: "沟通报告中记录了目标产物及成功验证。" }],
  };
  const host = createLoopOrchestrationHost({
    decisionSubtaskMax: () => 2,
    applyLoopMainDecision: (taskId, decision, progressSnapshot) => {
      const transition = require("../../extensionHost/loopTaskStateMachine").transitionLoopMainDecision({ task: stored, decision, progressSnapshot, now: Date.now() });
      stored = { ...stored, ...transition.patch };
      return { status: transition.status, task: stored, subtasks: transition.subtasks };
    },
    getLoopCommunicationPaths: () => ({ dir: stored.communicationDir, mainFile: stored.mainCommunicationFile, subtasksDir: stored.communicationDir }),
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: () => [],
    isLoopTaskExecutionInterrupted: () => false,
    readLoopTaskRecord: () => stored,
    getActiveLoopSubtaskIds: task => task.activeSubtaskIds ?? [],
    isSubtaskRunActive: () => liveSubtask,
    updateLoopTaskRecord: (_id, patch) => (stored = { ...stored, ...patch }),
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: async () => undefined,
    resolveLoopTaskSessionId: () => null,
    getLoopRoundRunStatus: () => "end",
    appendLoopRound: (_id, round) => { stored = { ...stored, rounds: [...stored.rounds, round], currentRound: round.round }; },
    buildLoopRoundSummary: () => "主任务完成",
    getLastLoopAssistantContent: () => JSON.stringify(completedDecision),
  });
  const options = {
    input: { displayPrompt: stored.rootPrompt, modelPrompt: stored.rootPrompt, contextTags: [] },
    target: { tabId: "main", cli: "codex" as const, sessionId: null }, task: stored, round: 3,
  };
  const whileRunning = await host.runClassicLoopMainDecision(options);
  assert.equal(whileRunning.status, "waiting", "live execution prevents evidence-only settlement");
  assert.equal(stored.subTasks[0].status, "blocked");
  liveSubtask = false;
  const result = await host.runClassicLoopMainDecision({ ...options, task: stored, round: 4 });
  assert.equal(result.status, "completed");
  assert.equal(stored.subTasks[0].status, "completed");
  assert.equal(stored.subTasks[0].executionFailure, "CLI 退出");
  assert.deepEqual(stored.activeSubtaskIds, []);
});

test("classic Loop rejects a historical department task before invoking its model", async () => {
  let promptCalls = 0;
  const host = createLoopOrchestrationHost({
    runPrompt: async () => { promptCalls++; },
  });
  const task = Object.assign(createNeedsReviewTask(), { department: { role: "director" } });
  await assert.rejects(host.runClassicLoopMainDecision({
    input: { displayPrompt: "继续", modelPrompt: "继续", contextTags: [] },
    target: { tabId: "legacy", cli: "codex", sessionId: null },
    task,
    round: 1,
  }), /历史部门任务不能作为普通 Loop 执行/u);
  assert.equal(promptCalls, 0);
});

test("classic Loop uses the configured dispatch limit instead of a fixed six-task cap", () => {
  let maximum = 10;
  const host = createRuntimeHost(() => maximum);
  const subtasks = Array.from({ length: 21 }, (_, index) => ({
    id: `task-${index}`,
    title: `独立任务 ${index}`,
    prompt: "完成当前独立交付，遵循项目既有规则并汇报实际修改和执行结果。".repeat(5),
  }));
  const parseBatch = (count: number) => host.parseLoopMainDecision(JSON.stringify({
    status: "continue",
    subtasks: subtasks.slice(0, count),
  }));
  assert.equal(parseBatch(10)?.subtasks?.length, 10);
  assert.equal(parseBatch(11), null);
  maximum = 2;
  assert.equal(parseBatch(2)?.subtasks?.length, 2);
  assert.equal(parseBatch(3), null);
  maximum = 99;
  assert.equal(parseBatch(20)?.subtasks?.length, 20);
  assert.equal(parseBatch(21), null);
  const defaults = createRuntimeHost();
  assert.equal(defaults.normalizeLoopSubtaskDecisions({ subtasks: subtasks.slice(0, 6) })?.length, 6);
  assert.equal(defaults.normalizeLoopSubtaskDecisions({ subtasks: subtasks.slice(0, 7) }), null);
});

test("parses classic Loop progress without requiring acceptance and rejects invalid percentages", () => {
  const host = createRuntimeHost();
  const decision = { status: "continue", subtasks: [{ title: "下一批次", prompt: "继续完成剩余工作，遵循项目规则并汇报实际结果。".repeat(8) }] };
  for (const progressPercent of [0, 20, 55, 99]) {
    const parsed = host.parseLoopMainDecision(JSON.stringify({ ...decision, progressPercent }));
    assert.equal(parsed?.progressPercent, progressPercent);
    assert.equal(parsed?.acceptance, undefined);
  }
  for (const progressPercent of [null, "20", -1, 20.5, 100, 101]) {
    assert.equal(host.parseLoopMainDecision(JSON.stringify({ ...decision, progressPercent })), null);
  }
  assert.equal(host.parseLoopMainDecision(JSON.stringify(decision))?.progressPercent, undefined);
  const estimate = { delivered: 3, implementation: 0, verification: 2, rework: 3 };
  const parseEstimate = (progressEstimate: unknown) => host.parseLoopMainDecision(JSON.stringify({ ...decision, progressPercent: 95, progressEstimate }));
  for (const batchDelivery of ["none", "partial", "all"]) {
    assert.equal(host.parseLoopMainDecision(JSON.stringify({ ...decision, batchDelivery, progressEstimate: estimate }))?.batchDelivery, batchDelivery);
  }
  assert.equal(host.parseLoopMainDecision(JSON.stringify({ ...decision, batchDelivery: true, progressEstimate: estimate })), null);
  assert.equal(parseEstimate(estimate)?.progressPercent, 37);
  assert.equal(parseEstimate({ ...estimate, implementation: 2 })?.progressPercent, 30);
  assert.equal(parseEstimate({ ...estimate, delivered: 0 })?.progressPercent, 0);
  assert.equal(parseEstimate({ ...estimate, verification: 0, rework: 0 })?.progressPercent, 99);
  for (const invalid of [null, [], {}, { ...estimate, extra: 1 }, { ...estimate, rework: -1 }, { ...estimate, delivered: 0.1 }, { ...estimate, verification: "2" }, { ...estimate, delivered: Number.MAX_SAFE_INTEGER }, { delivered: 0, implementation: 0, verification: 0, rework: 0 }]) {
    assert.equal(parseEstimate(invalid), null);
  }
  assert.equal(host.parseLoopMainDecision(JSON.stringify({
    status: "blocked", progressPercent: 55, blocker: LOOP_BLOCKER_EXAMPLE, finalSummary: "等待外部依赖",
  }))?.progressPercent, 55);
  assert.equal(host.parseLoopMainDecision(JSON.stringify({
    status: "completed", progressPercent: 100, finalSummary: "根据汇报确认完成",
  }))?.progressPercent, 100);
});

test("classic Loop ignores retired department fields without affecting normal decisions", () => {
  const host = createRuntimeHost();
  const subtask = { title: "模块", prompt: "完成模块目标并向主任务汇报实际结果。".repeat(8) };
  const dispatch = { status: "continue", progressPercent: 42, subtasks: [subtask] };
  const parsedDispatch = host.parseLoopMainDecision(JSON.stringify(dispatch));
  assert.equal(parsedDispatch?.status, "continue");
  assert.equal(host.parseLoopMainDecision(JSON.stringify({ ...dispatch,
    subtasks: [{ ...subtask, progressWeightPercent: 24.5 }],
  }))?.subtasks?.[0]?.progressWeightPercent, 24.5);
  for (const progressWeightPercent of [0, "invalid"]) {
    assert.deepEqual(host.parseLoopMainDecision(JSON.stringify({
      ...dispatch,
      subtasks: [{ ...subtask, progressWeightPercent }],
      directorProgressWeights: "invalid",
    })), null);
  }
  const waiting = { status: "waiting", finalSummary: "等待子任务汇报" };
  const parsedWaiting = host.parseLoopMainDecision(JSON.stringify(waiting));
  assert.equal(parsedWaiting?.status, "waiting");
  assert.deepEqual(host.parseLoopMainDecision(JSON.stringify({
    ...waiting,
    directorCollaborations: [{ id: "collaboration", action: "deliver" }],
    directorLeaderRecovery: { leaderTaskId: "leader", generation: 1, instructions: "继续执行" },
  })), parsedWaiting);
});


function createNeedsReviewTask(): LoopTaskRecord {
  return {
    id: "task-needs-review",
    cli: "codex",
    workspaceKey: "workspace",
    taskStoreFile: "/tmp/task-needs-review/loop-tasks.json",
    rootPrompt: "Finished review.",
    status: "needs-review",
    createdAt: 1,
    updatedAt: 2,
    maxRounds: 20,
    currentRound: 24,
    communicationDir: "/tmp/task-needs-review",
    mainCommunicationFile: "/tmp/task-needs-review/main-task.md",
    sessionId: "codex-session",
    activeSubtaskId: null,
    activeSubtaskIds: [],
    subTasks: [],
    rounds: [],
    supplementalRequirements: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
  };
}

test("classic Loop resumes at the recorded round even past legacy maxRounds", () => {
  assert.equal(resolveLoopResumeRound(createNeedsReviewTask()), 24);
});

function missingMainTabFixture() {
  const tabs: import("../../sessionTabs").ConversationTabRecord[] = [];
  const messages: import("../../webview/types").ChatMessage[] = [];
  const deps: Parameters<typeof createPromptRunRuntimeHost>[0] = {
    getActiveWorkspaceKey: () => "workspace",
    getConversationTabById: (tabId) => tabs.find((tab) => tab.id === tabId) ?? null,
    getConversationTabs: () => tabs,
    createConversationTabId: () => "reopened-tab",
    persistConversationTabsToWorkspaceSettings: () => undefined,
    postPanelState: async () => undefined,
    loadSessionMessages: () => messages,
    persistMessagesForTab: () => undefined,
    getPendingSessionDraft: () => ({ messages: [] }),
    updatePendingSessionDraft: () => undefined,
    sendPanelMessage: () => undefined,
    createMessageId: () => "message-1",
    readTaskStore: () => ({ runs: [] }),
    writeTaskStore: () => undefined,
    appendLoopMainSubChatMainDecision: () => undefined,
    buildLoopGroupChatMessageAction: () => ({ type: "openLoopGroupChat", taskId: "task-needs-review" }),
    runLoopPrompt: async () => undefined,
    isTabRunActive: () => false,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolveConversationTabLoopContext: () => ({}),
    resolveLoopTaskSessionId: () => null,
    isLoopTaskBlockedByMainAiFailureLimit: () => false,
    appendLoopMainSubChatSubtaskFinished: () => undefined,
    closeConversationTabAndRefreshPanel: async () => undefined,
  };
  return { tabs, deps, messages };
}

test("terminal Loop tasks do not regain a main tab unless continuation explicitly creates one", () => {
  const { tabs, deps, messages } = missingMainTabFixture();
  const host = createPromptRunRuntimeHost(deps);
  const task = createNeedsReviewTask();
  messages.push({ id: "main-message", role: "user", content: task.rootPrompt, taskRole: "main", loopTaskId: task.id });

  assert.equal(host.resolveLoopMainPromptTarget(task), null);
  assert.equal(tabs.length, 0);

  const created = host.resolveLoopMainPromptTarget(task, { createIfMissing: true });
  assert.equal(created?.tabId, "reopened-tab");
  assert.equal(tabs.length, 1);
});

test("explicit main-member navigation restores the existing task session in every task status", () => {
  for (const status of ["running", "needs-review", "error", "stopped", "completed"] as const) {
    const { tabs, deps, messages } = missingMainTabFixture();
    const host = createPromptRunRuntimeHost(deps);
    const task = { ...createNeedsReviewTask(), status };
    messages.push({ id: "main-message", role: "user", content: task.rootPrompt, taskRole: "main", loopTaskId: task.id });

    const target = host.resolveLoopMainPromptTarget(task, { createIfMissing: true });
    assert.equal(target?.tabId, "reopened-tab");
    assert.equal(target?.cli, task.cli);
    assert.equal(target?.sessionId, task.sessionId);
    assert.equal(tabs.length, 1);
    assert.equal(tabs[0].sessionId, task.sessionId);
    assert.equal(tabs[0].pendingLoopMainTaskId, undefined);
    assert.deepEqual(host.resolveLoopMainPromptTarget(task, { createIfMissing: true }), target);
    assert.equal(tabs.length, 1);
    tabs.splice(0);
    assert.deepEqual(host.resolveLoopMainPromptTarget(task, { createIfMissing: true }), target);
    assert.equal(tabs.length, 1);
  }
});

test("共享会话中的历史主消息不能覆盖其他任务占用或不明的最新身份", () => {
  const task = { ...createNeedsReviewTask(), status: "stopped" as const, sessionId: "original-session" };
  const cases: Array<{
    name: string;
    tabOwnership?: string;
    latestMessage: import("../../webview/types").ChatMessage;
  }> = [
    {
      name: "另一任务的主消息在末尾且标签仍由另一任务占用",
      tabOwnership: "newer-loop",
      latestMessage: { id: "newer-main-message", role: "user", content: "较新 Loop 主任务", taskRole: "main", loopTaskId: "newer-loop" },
    },
    {
      name: "最新普通消息没有可确认的任务身份",
      latestMessage: { id: "unattributed-message", role: "user", content: "未标记来源的消息" },
    },
    {
      name: "同一任务 ID 的子角色消息不能证明主会话身份",
      latestMessage: { id: "same-id-subtask-message", role: "user", content: "同 ID 子任务消息", taskRole: "subtask", loopTaskId: task.id },
    },
  ];

  for (const scenario of cases) {
    const { tabs, deps, messages } = missingMainTabFixture();
    const tab = { id: "restored-tab", cli: task.cli, sessionId: task.sessionId,
      sessionIdByCli: { [task.cli]: task.sessionId }, createdAt: 1,
      ...(scenario.tabOwnership ? { loopTaskId: scenario.tabOwnership } : {}) };
    tabs.push(tab);
    messages.push(
      { id: "original-main-message", role: "user", content: task.rootPrompt, taskRole: "main", loopTaskId: task.id },
      scenario.latestMessage,
    );
    const host = createPromptRunRuntimeHost(deps);

    assert.equal(host.prepareLoopOriginContinuationTarget(task), null, scenario.name);
    assert.equal(host.resolveLoopMainPromptTarget(task, { createIfMissing: true }), null, scenario.name);
    assert.deepEqual(tabs, [tab], `${scenario.name}: 拒绝接管时不应创建重复标签`);
  }
});

test("旧任务丢失主标签和会话字段时，根据同一主执行及消息恢复", () => {
  const task = { ...createNeedsReviewTask(), sessionId: null };
  const { tabs, deps, messages } = missingMainTabFixture();
  const host = createPromptRunRuntimeHost({
    ...deps,
    getActiveWorkspaceKey: () => task.workspaceKey,
    readTaskStore: () => ({ runs: [{ id: "main-run", prompt: "继续", status: "stopped", endedAt: task.createdAt + 1, durationMs: 1,
      loopTaskId: task.id, taskRole: "main", cli: task.cli, sessionId: "original-native", startedAt: task.createdAt }] }),
  });
  assert.equal(host.resolveLoopMainPromptTarget(task, { createIfMissing: true }), null);
  assert.equal(tabs.length, 0);
  messages.push({ id: "message", role: "user", content: "继续", taskRole: "main", loopTaskId: task.id });
  assert.equal(host.resolveLoopMainPromptTarget(task, { createIfMissing: true })?.sessionId, "original-native");
  tabs[0].loopSubtaskId = "other-subtask";
  assert.equal(host.resolveLoopMainPromptTarget(task, { createIfMissing: true }), null);
  assert.equal(tabs.length, 1);
});

function buildContinueDecision() {
  return {
    status: "continue",
    estimatedRemainingRounds: 2,
    acceptance: {
      passed: false,
      summary: "仍需派发业务规则子任务。",
      checks: [
        { name: "补充需求覆盖", passed: false, detail: "业务规则子任务尚未执行。" },
      ],
    },
    parallelReason: "子任务写入范围互不重叠，可以并发。",
    subtasks: [
      {
        id: "design-ontology-business-rules",
        title: "补充本体业务规则设计",
        conflictGroup: "docs-ontology-business-rules",
        writeFiles: ["docs/ontology.md"],
        prompt: [
          "背景目标：补充本体业务规则设计，保留 AI 友好的 JSON DSL，并写入执行报告。",
          "示例规则必须写进 prompt，且不能干扰外层 LoopMainDecision 解析。",
          "```json",
          "{",
          "  \"id\": \"customer-credit-limit-requires-owner\",",
          "  \"when\": { \"subject\": \"node\", \"operator\": \"gt\", \"value\": 100 },",
          "  \"then\": { \"effect\": \"require_property\", \"propertyPath\": \"properties.owner\" }",
          "}",
          "```",
          "验收标准：设计文档覆盖 operator、selector、effect、安全点路径、版本化和权限边界。",
        ].join("\n"),
      },
    ],
  };
}

test("parses a LoopMainDecision JSON object whose subtask prompt contains fenced JSON examples", () => {
  const host = createRuntimeHost();
  const content = JSON.stringify(buildContinueDecision());

  assert.equal(host.extractJsonObjectText(content), content);

  const parsed = host.parseLoopMainDecision(content);
  assert.equal(parsed?.status, "continue");
  assert.equal(parsed?.subtasks?.length, 1);
  assert.equal(parsed?.subtasks?.[0].id, "design-ontology-business-rules");
  assert.match(parsed?.subtasks?.[0].prompt ?? "", /```json/);
});

test("continues scanning after non-decision JSON objects and accepts a later LoopMainDecision", () => {
  const host = createRuntimeHost();
  const content = [
    "示例：",
    "```json",
    JSON.stringify({ id: "example-rule", enabled: true }),
    "```",
    "最终决策：",
    "```json",
    JSON.stringify(buildContinueDecision()),
    "```",
  ].join("\n");

  const candidates = host.extractJsonObjectTexts(content);
  assert.equal(candidates.length, 2);
  assert.deepEqual(JSON.parse(candidates[0]), { id: "example-rule", enabled: true });

  const parsed = host.parseLoopMainDecision(content);
  assert.equal(parsed?.status, "continue");
  assert.equal(parsed?.subtasks?.[0].title, "补充本体业务规则设计");
});

test("accepts a Loop clarify decision only when the form can be shown", () => {
  const host = createRuntimeHost();
  const parsed = host.parseLoopMainDecision(JSON.stringify({
    status: "clarify",
    estimatedRemainingRounds: 2,
    finalSummary: "需要用户确认范围后再拆分",
    clarification: {
      title: "需要确认需求",
      instruction: "请选择本次范围",
      formFields: [{
        id: "scope",
        label: "范围",
        type: "radio",
        required: true,
        options: [
          { label: "只改接口", value: "api" },
          { label: "接口和调用方", value: "all" },
        ],
      }],
    },
  }));
  assert.equal(parsed?.status, "clarify");
  assert.equal(parsed?.clarification?.formFields[0]?.id, "scope");
  assert.equal(parsed?.clarification?.formFields[0]?.options?.length, 2);
  assert.equal(parsed?.subtasks, undefined);

  assert.equal(host.parseLoopMainDecision(JSON.stringify({
    status: "clarify",
    clarification: { formFields: [] },
  })), null);
  assert.equal(host.parseLoopMainDecision(JSON.stringify({
    status: "clarify",
    formFields: [{ id: "scope", label: "范围", type: "radio", required: true }],
  })), null);
});

test("classic Loop completes from a reported summary without acceptance or coverage gates", () => {
  const host = createRuntimeHost();
  const parsed = host.parseLoopMainDecision(JSON.stringify({
    status: "completed",
    finalSummary: " 子任务汇报目标已经完成。 ",
  }));
  assert.deepEqual(parsed, {
    status: "completed",
    finalSummary: "子任务汇报目标已经完成。",
    estimatedRemainingRounds: 0,
  });
});

test("classic Loop preserves optional legacy acceptance fields without making them completion gates", () => {
  const host = createRuntimeHost();
  for (const passed of [true, false]) {
    const acceptance = { passed, summary: "历史验收字段", checks: [{ name: "历史检查", passed, detail: "历史结果" }] };
    const requirementCoverage = [{ name: "历史需求", passed, detail: "历史记录" }];
    const roundSummaries = [{ round: 1, subtaskId: "implementation", title: "实施", summary: "子任务执行完毕" }];
    const parsed = host.parseLoopMainDecision(JSON.stringify({
      status: "completed",
      finalSummary: "根据汇报完成",
      answerConclusion: " 已完成 ",
      acceptance,
      requirementCoverage,
      roundSummaries,
    }));
    assert.equal(parsed?.status, "completed");
    assert.equal(parsed?.answerConclusion, "已完成");
    assert.deepEqual(parsed?.acceptance, acceptance);
    assert.deepEqual(parsed?.requirementCoverage, requirementCoverage);
    assert.deepEqual(parsed?.roundSummaries, roundSummaries);
  }
});

test("classic Loop normalizes mixed completion summaries and acceptance checks", () => {
  const host = createRuntimeHost();
  const checks = [
    null,
    "invalid",
    { name: " coverage ", passed: true, detail: " evidence " },
    { name: " ", passed: "true", detail: " missing name " },
    { passed: 1, detail: 42 },
  ];
  const expectedChecks = [
    { name: "coverage", passed: true, detail: " evidence " },
    { name: "acceptance", passed: false, detail: " missing name " },
    { name: "acceptance", passed: false, detail: undefined },
  ];
  const parsed = host.parseLoopMainDecision(JSON.stringify({
    status: "completed",
    finalSummary: "Summary",
    estimatedRemainingRounds: 30,
    roundSummaries: [
      null,
      { round: 0, title: "Bad round", summary: "Ignored" },
      { round: 1.9, title: " Summary title ", summary: " Summary text ", subtaskId: " subtask " },
      { round: 2, title: "", summary: "Ignored" },
      { round: 3, title: "Ignored", summary: "" },
      { round: 4, title: 123, summary: 456 },
    ],
    requirementCoverage: checks,
    acceptance: { passed: "true", summary: " evidence ", checks },
  }));
  assert.equal(parsed?.estimatedRemainingRounds, 0);
  assert.deepEqual(parsed?.roundSummaries, [{
    round: 1,
    subtaskId: "subtask",
    title: "Summary title",
    summary: "Summary text",
  }]);
  assert.deepEqual(parsed?.requirementCoverage, expectedChecks);
  assert.deepEqual(parsed?.acceptance, { passed: false, summary: " evidence ", checks: expectedChecks });
});

test("classic Loop completion preserves explicit empty summaries and omits absent or malformed ones", () => {
  const host = createRuntimeHost();
  for (const entries of [undefined, null, {}, []]) {
    const parsed = host.parseLoopMainDecision(JSON.stringify({
      status: "completed",
      finalSummary: "Summary",
      roundSummaries: entries,
      requirementCoverage: entries,
    }));
    assert.deepEqual(parsed, {
      status: "completed",
      finalSummary: "Summary",
      estimatedRemainingRounds: 0,
      ...(Array.isArray(entries) ? { roundSummaries: [] } : {}),
    });
  }
});

test("classic Loop decisions normalize finite round estimates and reject invalid estimates", () => {
  const host = createRuntimeHost();
  const cases = [
    [undefined, undefined], [null, undefined], [false, undefined],
    [" ", undefined], ["NaN", undefined], ["Infinity", undefined],
    [7.9, 7], [" 7.9 ", 7], [-0.1, 0], ["-1", 0], [0, 0],
    [100, 100], ["101.8", 100], [101.8, 100],
  ] as const;
  for (const [input, expected] of cases) {
    const parsed = host.parseLoopMainDecision(JSON.stringify({
      ...buildContinueDecision(),
      estimatedRemainingRounds: input,
    }));
    assert.equal(parsed?.status, "continue");
    assert.equal(parsed.estimatedRemainingRounds, expected, String(input));
  }
});

test("classic Loop still rejects completion without a non-empty summary", () => {
  const host = createRuntimeHost();
  for (const finalSummary of [undefined, "", "   "]) {
    assert.equal(host.parseLoopMainDecision(JSON.stringify({ status: "completed", finalSummary })), null);
  }
});

test("classic Loop continues without inventing a failed acceptance record", () => {
  const host = createRuntimeHost();
  const { acceptance: _acceptance, ...decision } = buildContinueDecision();
  const parsed = host.parseLoopMainDecision(JSON.stringify(decision));
  assert.equal(parsed?.status, "continue");
  assert.equal(parsed?.subtasks?.length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed ?? {}, "acceptance"), false);
});

test("classic Loop preserves explicit continuation sources and rejects malformed sources", () => {
  const host = createRuntimeHost();
  const subtask = buildContinueDecision().subtasks[0];
  assert.equal(host.normalizeSingleLoopSubtaskDecision({ ...subtask, continueFromSubtaskId: " previous " })?.continueFromSubtaskId, "previous");
  for (const value of [false, {}, 1, " "]) {
    assert.equal(host.normalizeSingleLoopSubtaskDecision({ ...subtask, continueFromSubtaskId: value }), null);
  }
});

for (const schedulingMode of [undefined, "classic", "event_driven"] as const) {
  test(`Loop ${schedulingMode ?? "legacy"} completion logs preserve mode-specific verification policy`, () => {
    const communicationDir = fs.mkdtempSync(path.join(os.tmpdir(), "loop-completion-log-"));
    try {
      const task: LoopTaskRecord = { ...createNeedsReviewTask(), schedulingMode, communicationDir };
      const communicationFile = path.join(communicationDir, "subtask.md");
      createRuntimeHost().appendLoopSubtaskCompletionAutoLog(task, {
        id: "implementation",
        title: "完成实施",
        status: "completed",
        communicationFile,
      }, "end", "子任务已汇报完成", "已按项目规则完成实施。");
      const content = fs.readFileSync(communicationFile, "utf8");
      assert.match(content, /运行状态：completed/);
      assert.match(content, /输出摘要：子任务已汇报完成/);
      if (schedulingMode === "event_driven") {
        assert.match(content, /主任务复核时需重点确认/);
        assert.doesNotMatch(content, /另派独立子任务/);
      } else {
        assert.match(content, /仅当用户或项目规则要求时，另派独立子任务完成相关验证/);
        assert.doesNotMatch(content, /主任务复核时需重点确认/);
      }
    } finally {
      fs.rmSync(communicationDir, { recursive: true, force: true });
    }
  });

  test(`Loop ${schedulingMode ?? "legacy"} main logs use mode-specific decision headings`, () => {
    const communicationDir = fs.mkdtempSync(path.join(os.tmpdir(), "loop-main-log-"));
    try {
      const mainCommunicationFile = path.join(communicationDir, "main-task.md");
      const task: LoopTaskRecord = { ...createNeedsReviewTask(), schedulingMode, communicationDir, mainCommunicationFile };
      const host = createRuntimeHost();
      host.appendLoopMainDecisionSummary(task, { status: "completed", finalSummary: "根据汇报完成" });
      const continueDecision = host.normalizeLoopMainDecision(buildContinueDecision());
      assert.ok(continueDecision);
      host.appendLoopMainDecisionSummary(task, continueDecision);
      const content = fs.readFileSync(mainCommunicationFile, "utf8");
      if (schedulingMode === "event_driven") {
        assert.match(content, /## 主任务最终验收/);
        assert.match(content, /## 主任务复核结论/);
      } else {
        assert.match(content, /## 主任务完成结论/);
        assert.match(content, /## 主任务进度判断/);
        assert.doesNotMatch(content, /## 主任务(?:最终验收|复核结论)/);
      }
    } finally {
      fs.rmSync(communicationDir, { recursive: true, force: true });
    }
  });
}

for (const limit of [1, 21, 30]) {
  test(`classic production orchestration uses task limit ${limit} for prompt, parse and commit across task IDs`, async () => {
    const { resolveEffectiveLoopTaskDispatchLimit } = require("../../loopDispatchLimit") as typeof import("../../loopDispatchLimit");
    const records = new Map<string, LoopTaskRecord>(["first", "second"].map(id => [id, {
      ...createNeedsReviewTask(), id, status: "running", currentRound: 0,
      ...(id === "first" ? { dispatchLimit: limit } : {}),
    }]));
    let global = 6;
    let currentId = "first";
    let count = limit;
    let shrinkDuringCall = false;
    let calls = 0;
    const prompts: string[] = [];
    const host = createLoopOrchestrationHost({
      decisionSubtaskMax: id => resolveEffectiveLoopTaskDispatchLimit(records.get(id ?? "")?.dispatchLimit, global),
      readLoopTaskRecord: id => records.get(id) ?? null,
      updateLoopTaskRecord: (id, patch) => { const next = { ...records.get(id)!, ...patch }; records.set(id, next); return next; },
      getActiveLoopSubtaskIds: task => task.activeSubtaskIds ?? [],
        applyLoopMainDecision: (id, decision, progressSnapshot) => {
        const transition = require("../../extensionHost/loopTaskStateMachine").transitionLoopMainDecision({ task: records.get(id), decision, progressSnapshot, now: Date.now() });
        const saved = { ...records.get(id)!, ...transition.patch }; records.set(id, saved);
        return { status: transition.status, task: saved, subtasks: transition.subtasks };
      },
      getLoopCommunicationPaths: () => ({ dir: "comm", mainFile: "main.md", subtasksDir: "subtasks" }),
      appendSystemMessageForLoop: () => undefined,
      normalizeLoopContinuePromptForPrompt: () => null,
      buildLoopSupplementalRequirementsLines: () => [],
      isLoopTaskExecutionInterrupted: () => false,
      refreshOpenLoopGroupChatPanelForTask: () => undefined,
      resolvePromptRunModelForRole: () => undefined,
      resolvePromptRunThinkingModeForRole: () => undefined,
      runPrompt: async input => {
        prompts.push(input.modelPrompt); calls++;
        if (shrinkDuringCall && calls === 1) records.get(currentId)!.dispatchLimit = 1;
        if (shrinkDuringCall && calls > 1) count = 1;
      },
      resolveLoopTaskSessionId: () => null,
      getLoopRoundRunStatus: () => "end",
      appendLoopRound: () => null,
      buildLoopRoundSummary: () => "",
      getLastLoopAssistantContent: () => JSON.stringify({ status: "continue", estimatedRemainingRounds: 1,
        progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "none",
        subtasks: Array.from({ length: count }, (_, i) => ({ title: `工作-${i}`, progressWeightPercent: 1, prompt: "独立完成当前任务并汇报结果。".repeat(60), writeFiles: [`src/item-${i}.ts`] })),
      }),
      removeLoopMainDecisionMessage: () => undefined,
      logError: () => undefined,
    });
    const run = () => host.runClassicLoopMainDecision({ input: { displayPrompt: "目标", modelPrompt: "目标", contextTags: [] }, target: { tabId: currentId, cli: "codex", sessionId: null }, task: records.get(currentId)!, round: 1 });
    const first = await run();
    assert.equal(first.status, "continue", first.task.finalSummary);
    assert.equal(first.subtasks?.length, limit);
    assert.match(prompts[0], new RegExp(`并发上限 ${limit}，`));
    assert.equal(records.get("second")!.dispatchLimit, undefined);
    currentId = "second"; global = 9; count = 9;
    const inherited = await run();
    assert.equal("subtasks" in inherited ? inherited.subtasks?.length : undefined, 9, "inherit the current global value without copying into record");
    assert.equal(records.get("second")!.dispatchLimit, undefined);
    // Simulate a new decision after resetting child activity; a late oversized response is rejected.
    records.set("second", { ...records.get("second")!, activeSubtaskId: null, activeSubtaskIds: [], subTasks: [] });
    count = 9; calls = 0; shrinkDuringCall = true;
    const shrunk = await run();
    assert.equal("subtasks" in shrunk ? shrunk.subtasks?.length : undefined, 1);
    assert.equal(calls, 2, "revalidate after the user lowers the task limit while the main call is pending");
    assert.match(prompts.at(-1)!, /并发上限 1，/);
  });
}

test("classic Loop waiting must account for exited blocked members", () => {
  const waiting = {
    status: "waiting",
    estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 },
    batchDelivery: "partial",
  };
  const options = { requireCurrentFields: true, blockedSubtaskIds: ["blocked-1"], resumableSubtaskIds: ["blocked-1"] };
  assert.equal(validateLoopMainDecisionText(JSON.stringify(waiting), options).decision, null);
  assert.equal(validateLoopMainDecisionText(JSON.stringify({
    ...waiting,
    blockedSubtaskActions: [{ subtaskId: "blocked-1", action: "continue" }],
  }), options).decision?.status, "waiting");
});

test("classic main can close and reprompt active children at the dispatch limit", async () => {
  const env = queuedClassicReportsHarness({ decisionSubtaskMax: () => 2 });
  const revised = "改按最新需求处理子任务。先保留已有工作，再完成更新后的实现和必要验证，并汇报当前结果和实际证据。".repeat(3);
  const task = env.task();
  env.patch({ subTasks: task.subTasks.map(item => item.id === "b" ? { ...item, status: "pending" }
    : item.id === "c" ? { ...item, executionSession: { cli: "codex", configId: null, sessionId: "existing-session" },
      writeFiles: ["src/existing.ts"], conflictGroup: "existing" } : item) });
  env.reply({
    status: "steer", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "all",
    controls: [{ id: "b", action: "close", reason: "该工作已从范围移除" }, { id: "c", action: "reprompt", title: "调整后的 C", prompt: revised }],
  });
  const result = await env.run();
  assert.match(env.prompts[0]!, /当前可控制的 ID：b、c/u);
  assert.match(env.prompts[0]!, /status=steer/u);
  assert.equal(result.status, "continue");
  assert.equal(result.subtasks[0]?.id, "c");
  assert.equal(result.subtasks[0]?.prompt, revised);
  assert.equal(result.subtasks[0]?.title, "调整后的 C");
  assert.equal(result.subtasks[0]?.continueFromSubtaskId, "c");
  assert.equal(result.subtasks[0]?.executionSession?.sessionId, "existing-session");
  assert.deepEqual(result.subtasks[0]?.writeFiles, ["src/existing.ts"]);
  assert.equal(result.subtasks[0]?.conflictGroup, "existing");
  assert.deepEqual(env.task().activeSubtaskIds, ["c"]);
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.status, "skipped");
  assert.equal(env.task().subTasks.find(item => item.id === "a")?.status, "completed");
  assert.equal(env.decisions[0]?.controls?.length, 2);
});

test("classic main reconsiders after a close and keeps a report that arrived during the decision", async () => {
  const env = queuedClassicReportsHarness();
  env.reply({
    status: "steer", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "all",
    controls: [{ id: "b", action: "close", reason: "原任务已替换" }, { id: "c", action: "close", reason: "已不需要在途工作" }],
  });
  env.onRun(() => env.finish("b"));
  assert.equal((await env.run()).status, "reconsider");
  assert.equal(env.task().status, "running");
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.status, "completed");
  assert.equal(env.task().subTasks.find(item => item.id === "c")?.status, "skipped");
  assert.deepEqual(env.decisions[0]?.controls?.map(control => control.id), ["c"]);
  env.onRun(() => undefined);
  env.reply({ status: "completed", estimatedRemainingRounds: 0, progressPercent: 100, finalSummary: "已读取子任务报告。" });
  assert.equal((await env.run(2)).status, "completed");
  assert.match(env.prompts[1]!, /晚到汇报 b/u);
});

const replacementPrompt = "独立完成当前子任务的实现及必要验证。保存实际证据，并汇报完成情况和未解决的问题。".repeat(4);

test("classic continue waits for the canceled CLI before reusing its capacity and write scope", { timeout: 5000 }, async () => {
  let cancellationRequested = () => {};
  const canceled = new Promise<void>(resolve => { cancellationRequested = resolve; });
  let tabActive = true;
  const closed: string[] = [];
  const env = queuedClassicReportsHarness({
    decisionSubtaskMax: () => 3,
    resolveRunningSubtaskTabId: (_task, id) => id === "b" ? "b-tab" : null,
    isTabRunActive: tab => tab === "b-tab" && tabActive,
    cancelSubtaskInvocation: tab => {
      assert.equal(tab, "b-tab");
      cancellationRequested();
      return true;
    },
    closeControlledSubtaskTab: async (_task, id) => { closed.push(id); },
  });
  env.patch({ subTasks: env.task().subTasks.map(item => item.id === "b"
    ? { ...item, classicAttemptId: "b-attempt", writeFiles: ["src/replacement.ts"] } : item) });
  env.reply({
    status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 2, verification: 0, rework: 0 }, batchDelivery: "all",
    controls: [{ id: "b", action: "close", reason: "拆成独立交付" }],
    subtasks: [
      { id: "d", title: "替代工作", prompt: replacementPrompt, progressWeightPercent: 10, writeFiles: ["src/replacement.ts"] },
      { id: "e", title: "独立工作", prompt: replacementPrompt, progressWeightPercent: 10, writeFiles: ["src/independent.ts"] },
    ],
  });
  const run = env.run();
  try {
    await canceled;
    assert.equal(env.applied.length, 0);
    assert.equal(env.task().subTasks.find(item => item.id === "b")?.status, "running");
  } finally {
    tabActive = false;
  }
  const result = await run;
  assert.equal(result.status, "continue");
  assert.deepEqual(result.subtasks.map(item => item.id), ["d", "e"]);
  assert.deepEqual(closed, ["b"]);
  assert.deepEqual(env.task().activeSubtaskIds, ["c", "d", "e"]);
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.status, "skipped");
  assert.equal(env.task().subTasks.find(item => item.id === "c")?.status, "running");
  assert.deepEqual(env.applied[0]?.controls?.map(control => control.id), ["b"]);
});

test("classic continue does not count a failed cancellation as a released slot", async (context) => {
  const logs = captureClassicDispatchLogs(context);
  const env = queuedClassicReportsHarness({
    decisionSubtaskMax: () => 2,
    resolveRunningSubtaskTabId: () => "live-tab",
    isTabRunActive: () => true,
    cancelSubtaskInvocation: () => false,
  });
  env.reply({
    status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "all",
    controls: [{ id: "b", action: "close", reason: "替换工作" }],
    subtasks: [{ id: "d", title: "替代工作", prompt: replacementPrompt, progressWeightPercent: 10 }],
  });
  assert.equal((await env.run()).status, "waiting");
  assert.equal(env.applied.length, 0);
  assert.equal(env.decisions[0]?.controls, undefined);
  assert.deepEqual(env.task().activeSubtaskIds, ["b", "c"]);
  assert.equal(env.task().subTasks.some(item => item.id === "d"), false);
  const identity = classicDispatchLogIdentity(env, 1);
  const counts = {
    candidateCount: 1, capacity: 2, activeCount: 2, remaining: 0,
    lateUnreadReportCount: 0, lateUnreadCandidateCount: 0, activeCandidateCount: 0,
  };
  assert.deepEqual(logs, [
    { ...identity, ...counts, stage: "review", result: "validated", invocationLimit: 0,
      validationBaseLimit: 0, plannedCloseCount: 1 },
    { ...identity, ...counts, stage: "outcome", result: "deferred_capacity", capacityDeferredCount: 1, enqueuedCount: 0 },
  ]);
});

test("classic blocked continuation keeps the original live invocation and dispatches independent work", async () => {
  const env = queuedClassicReportsHarness();
  env.patch({ subTasks: env.task().subTasks.map(item => item.id === "b"
    ? { ...item, status: "blocked", classicAttemptId: "b-attempt", writeFiles: ["src/b.ts"] } : item) });
  env.runningOwners.add("b");
  env.reply({
    status: "continue", estimatedRemainingRounds: 3, progressPercent: 78,
    progressEstimate: { delivered: 82, implementation: 10, verification: 8, rework: 4 }, batchDelivery: "none",
    blockedSubtaskActions: [{ subtaskId: "b", action: "continue" }],
    subtasks: [
      { id: "b", continueFromSubtaskId: "b", title: "续接工作", prompt: replacementPrompt, progressWeightPercent: 2.5 },
      { id: "d", title: "独立工作", prompt: replacementPrompt, progressWeightPercent: 2.5, writeFiles: ["src/d.ts"] },
    ],
  });
  const result = await env.run();
  assert.equal(result.status, "continue");
  assert.deepEqual(result.subtasks.map(item => item.id), ["d"]);
  assert.deepEqual(env.task().activeSubtaskIds, ["b", "c", "d"]);
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.classicAttemptId, "b-attempt");
});

test("classic continue can skip a live blocked member before dispatching its replacement", async () => {
  let tabActive = true;
  const env = queuedClassicReportsHarness({
    decisionSubtaskMax: () => 2,
    resolveRunningSubtaskTabId: (_task, id) => id === "b" ? "blocked-tab" : null,
    isTabRunActive: () => tabActive,
    cancelSubtaskInvocation: tab => {
      assert.equal(tab, "blocked-tab");
      tabActive = false;
      return true;
    },
  });
  env.patch({ subTasks: env.task().subTasks.map(item => item.id === "b" ? { ...item, status: "blocked" } : item) });
  env.runningOwners.add("b");
  env.reply({
    status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "all",
    blockedSubtaskActions: [{ subtaskId: "b", action: "skip", evidence: "原工作改为独立交付" }],
    subtasks: [{ id: "d", title: "替代工作", prompt: replacementPrompt, progressWeightPercent: 10 }],
  });
  const result = await env.run();
  assert.equal(result.status, "continue");
  assert.deepEqual(result.subtasks.map(item => item.id), ["d"]);
  assert.deepEqual(env.task().activeSubtaskIds, ["c", "d"]);
  assert.match(env.task().subTasks.find(item => item.id === "b")?.summary ?? "", /原工作改为独立交付/u);
});

test("classic continue preserves a natural completion that races its control and dispatches into the free slot", async () => {
  const env = queuedClassicReportsHarness({
    decisionSubtaskMax: () => 2,
    cancelSubtaskInvocation: () => assert.fail("already completed"),
  });
  env.reply({
    status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 0, rework: 0 }, batchDelivery: "all",
    controls: [{ id: "b", action: "close", reason: "目标已调整" }],
    subtasks: [{ id: "d", title: "独立工作", prompt: replacementPrompt, progressWeightPercent: 10 }],
  });
  env.onRun(() => env.finish("b"));
  const result = await env.run();
  assert.equal(result.status, "continue");
  assert.deepEqual(result.subtasks.map(item => item.id), ["d"]);
  assert.equal(env.applied[0]?.controls, undefined);
  assert.equal(env.task().subTasks.find(item => item.id === "b")?.status, "completed");
  assert.ok(env.task().loopProgressReportAt! < env.task().subTasks.find(item => item.id === "b")!.progressReportedAt!);
});
