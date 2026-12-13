import { LOOP_BLOCKER_EXAMPLE } from "../../loopBlocker";
import { buildLoopBlockerSummary } from "../../loopBlocker";
import type { LoopMainDecision } from "../../loopTaskStore";
import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("fs");
import os = require("os");
import path = require("path");

import { CLI_LIST, type CliName } from "../../cli/types";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { PromptRunInput, PromptRunTarget } from "../../promptRunTypes";
import { installVscodeMock } from "../vscodeMock";
import { withLoopPlusAcceptReviews } from "../loopPlusAcceptFixture";
import { buildStructuredSvgSummaryPromptInstruction } from "../../finalAnswerProtocol";
import { LOOP_BLOCKED_SUMMARY_EXAMPLE, LOOP_BLOCKED_SUMMARY_INSTRUCTION } from "../../loopBlockedSummary";
import { LOOP_DIRECT_EXECUTION_RULE_ZH } from "../../loopDirectExecutionPolicy";
import { LOOP_PROGRESS_ESTIMATE_INSTRUCTION } from "../../loopProgressEstimate";
import { buildLoopSubtaskExecutionPlan } from "../../loopParallel";

installVscodeMock();

const { createLoopOrchestrationHost } = require("../../extensionHost/loopOrchestration") as typeof import("../../extensionHost/loopOrchestration");
const {
  createLoopPlusRuntimeFixture,
  waitForLoopPlus,
} = require("./fixtures/loopPlusRuntimeFixture") as typeof import("./fixtures/loopPlusRuntimeFixture");

function loopTask(overrides: Partial<LoopTaskRecord> = {}): LoopTaskRecord {
  return {
    id: "task-1",
    cli: "codex",
    workspaceKey: "workspace",
    taskStoreFile: "/tmp/loop-tasks.json",
    rootPrompt: "ship it",
    schedulingMode: "classic",
    status: "running",
    createdAt: 1,
    updatedAt: 1,
    maxRounds: 3,
    currentRound: 1,
    communicationDir: "/tmp/loop-comm",
    mainCommunicationFile: "/tmp/loop-comm/main.md",
    sessionId: "main-session",
    activeSubtaskId: null,
    activeSubtaskIds: [],
    subTasks: [],
    rounds: [],
    supplementalRequirements: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
    ...overrides,
  };
}

test("classic Loop uses helper diagnostics to correct invalid decisions before applying them", async () => {
  const progressEstimate = { delivered: 1, implementation: 1, verification: 1, rework: 0 };
  const completeBlock: LoopMainDecision = {
    estimatedRemainingRounds: 1,
    progressEstimate,
    batchDelivery: "none",
    status: "blocked", blocker: LOOP_BLOCKER_EXAMPLE,
    finalSummary: buildLoopBlockerSummary(LOOP_BLOCKER_EXAMPLE),
  };
  const continueDecision: LoopMainDecision = {
    status: "continue",
    estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 },
    batchDelivery: "none",
    subtasks: [{
      id: "repair", title: "修复依赖",
      progressWeightPercent: 100,
      prompt: "背景与目标：项目依赖目前无法按预期使用，请在当前工作区检查并修复这一问题。遵循项目现行规则，自主选择实施方式，说明修改文件与原因，并运行本次修改要求的最小相关验证。请在沟通记录中汇报具体修改、验证命令和结果，以及未解决的事项。",
    }],
  };
  const missingBlocker: LoopMainDecision = {
    status: "blocked", estimatedRemainingRounds: 1, progressEstimate, batchDelivery: "none", finalSummary: "还是受阻",
  };
  for (const correction of [completeBlock,
    { ...completeBlock, blocker: { ...LOOP_BLOCKER_EXAMPLE, recoveryOptions: [
      { label: "使用仓库工具", action: "调用已有本地工具。", verification: "在任务环境验证构建。" },
    ] } },
    continueDecision, missingBlocker, null,
  ] as Array<LoopMainDecision | null>) {
    let stored = loopTask();
    const prompts: string[] = [];
    let responseIndex = 0;
    let removed = 0;
    let applied: LoopMainDecision | undefined;
    const correctedResponse = correction ? JSON.stringify(correction) : "not-json";
    const responses = [
      JSON.stringify({ status: "blocked", finalSummary: "缺少工具" }),
      correctedResponse,
      correctedResponse,
      correctedResponse,
    ];
    const host = createLoopOrchestrationHost({
      errorToMessage: (error: unknown) => String(error),
      logError: async () => undefined,
      getLoopCommunicationPaths: () => ({ dir: "comm", mainFile: "main.md", subtasksDir: "subtasks" }),
      normalizeLoopContinuePromptForPrompt: () => null,
      buildLoopSupplementalRequirementsLines: () => [],
      buildLoopMainSubChatTranscriptFile: () => "chat.md",
      isLoopTaskExecutionInterrupted: () => false,
      readLoopTaskRecord: () => stored,
      getActiveLoopSubtaskIds: (record: LoopTaskRecord) => record.activeSubtaskIds ?? [],
      updateLoopTaskRecord: (_id: string, patch: Partial<LoopTaskRecord>) => (stored = { ...stored, ...patch }),
      refreshOpenLoopGroupChatPanelForTask: () => undefined,
      resolvePromptRunModelForRole: () => undefined,
      resolvePromptRunThinkingModeForRole: () => undefined,
      runPrompt: async (input: PromptRunInput) => { prompts.push(input.modelPrompt); responseIndex += 1; },
      resolveLoopTaskSessionId: () => null,
      getLoopRoundRunStatus: () => "end",
      appendLoopRound: () => undefined,
      buildLoopRoundSummary: () => "调用已结束",
      getLastLoopAssistantContent: () => responses[responseIndex - 1] ?? null,
      removeLoopMainDecisionMessage: () => { removed += 1; },
      applyLoopMainDecision: (_id: string, decision: LoopMainDecision) => {
        applied = decision;
        stored = { ...stored, status: decision.status === "blocked" ? "needs-review" : "running", finalSummary: decision.finalSummary };
        return { status: decision.status, task: stored, subtasks: decision.subtasks };
      },
    } as never);
    const result = await host.runClassicLoopMainDecision({
      input: { displayPrompt: stored.rootPrompt, modelPrompt: stored.rootPrompt, contextTags: [] },
      target: { tabId: "main-tab", cli: "codex", sessionId: null }, task: stored, round: 1,
    });
    const corrected = correction !== null && correction !== missingBlocker;
    assert.equal(prompts.length, corrected ? 2 : 4, `correction response: ${JSON.stringify(correction)}`);
    assert.equal(removed, prompts.length - 1, "每次纠错前移除上一条无效回复，只保留最后的有效决策");
    assert.match(prompts[1], /Helper \/ 宿主校验错误/u);
    assert.match(prompts[1], /blocker/u);
    assert.notEqual(stored.status, "completed");
    if (correction?.status === "continue") {
      assert.equal(result.status, "continue");
      assert.equal(applied?.subtasks?.[0].id, "repair");
    } else if (correction?.blocker?.recoveryOptions) {
      assert.equal(result.status, "awaiting-input");
      assert.equal(applied?.clarification?.formFields[0]?.options?.[0]?.label, "使用仓库工具");
      assert.equal(stored.status, "running");
    } else if (correction?.blocker) {
      assert.equal(result.status, "needs-review");
      assert.equal(applied?.finalSummary, completeBlock.finalSummary);
    } else {
      assert.equal(result.status, "needs-review");
      assert.match(stored.finalSummary ?? "", /主任务经历 3 次纠错后仍无法提交有效决策/u);
      assert.match(stored.finalSummary ?? "", /失败阶段：决策内容校验/u);
      assert.match(stored.finalSummary ?? "", /恢复条件：/u);
    }
  }
});

for (const correctionResponse of [
  JSON.stringify({ status: "completed", estimatedRemainingRounds: 0, progressPercent: 100, finalSummary: "旧需求已完成" }),
  "not-json",
]) {
  test(`classic Loop discards the ${correctionResponse === "not-json" ? "invalid" : "valid"} correction when a new requirement arrives`, async () => {
    let stored = loopTask();
    const prompts: string[] = [];
    const responses = [
      "not-json",
      correctionResponse,
      JSON.stringify({ status: "completed", estimatedRemainingRounds: 0, progressPercent: 100, finalSummary: "新需求已完成" }),
    ];
    let responseIndex = 0;
    let removed = 0;
    let applied = 0;
    const host = createLoopOrchestrationHost({
      errorToMessage: (error: unknown) => String(error),
      logError: async () => undefined,
      getLoopCommunicationPaths: () => ({ dir: stored.communicationDir, mainFile: stored.mainCommunicationFile, subtasksDir: "/tmp/loop-comm/subtasks" }),
      normalizeLoopContinuePromptForPrompt: () => null,
      buildLoopSupplementalRequirementsLines: (record: LoopTaskRecord) => record.supplementalRequirements ?? [],
      buildLoopMainSubChatTranscriptFile: () => "/tmp/loop-comm/chat.md",
      isLoopTaskExecutionInterrupted: () => false,
      readLoopTaskRecord: () => stored,
      getActiveLoopSubtaskIds: (record: LoopTaskRecord) => record.activeSubtaskIds ?? [],
      updateLoopTaskRecord: (_taskId: string, patch: Partial<LoopTaskRecord>) => (stored = { ...stored, ...patch }),
      refreshOpenLoopGroupChatPanelForTask: () => undefined,
      resolvePromptRunModelForRole: () => undefined,
      resolvePromptRunThinkingModeForRole: () => undefined,
      runPrompt: async (input: PromptRunInput) => {
        prompts.push(input.modelPrompt);
        responseIndex += 1;
        if (responseIndex === 2) {
          stored = { ...stored, supplementalRequirements: ["纠错期间新增的需求"] };
        }
      },
      resolveLoopTaskSessionId: () => null,
      getLoopRoundRunStatus: () => "end",
      appendLoopRound: () => undefined,
      buildLoopRoundSummary: () => "主模型已回答",
      getLastLoopAssistantContent: () => responses[responseIndex - 1] ?? null,
      removeLoopMainDecisionMessage: () => { removed += 1; },
      applyLoopMainDecision: (_taskId: string, decision: LoopMainDecision) => {
        applied += 1;
        stored = { ...stored, status: "completed", finalSummary: decision.finalSummary };
        return { status: "completed", task: stored, subtasks: decision.subtasks };
      },
    } as never);
    const options = {
      input: { displayPrompt: stored.rootPrompt, modelPrompt: stored.rootPrompt, contextTags: [] },
      target: { tabId: "main-tab", cli: "codex" as const, sessionId: null },
      task: stored,
      round: 1,
    };

    const stale = await host.runClassicLoopMainDecision(options);
    assert.equal(stale.status, "pending-requirements");
    assert.equal(stored.status, "running");
    assert.equal(prompts.length, 2, "a changed input interrupts further helper corrections");
    assert.equal(removed, 2, "remove the initial invalid reply and the response made stale during correction");
    assert.equal(applied, 0, "do not apply a decision made before the new requirement");

    const current = await host.runClassicLoopMainDecision({ ...options, task: stale.task });
    assert.equal(current.status, "completed");
    assert.equal(applied, 1);
    assert.equal(prompts.length, 3);
    assert.match(prompts[2], /纠错期间新增的需求/u);
    assert.equal(removed, 2, "the current decision is retained");
  });
}

for (const mutateInPlace of [false, true]) {
  test(`classic Loop rechecks supplements arriving during completion (${mutateInPlace ? "mutable" : "immutable"} record)`, async () => {
    const task = loopTask();
    let stored = task;
    const prompts: string[] = [];
    let applied = 0;
    const host = createLoopOrchestrationHost({
      getLoopCommunicationPaths: () => ({ dir: task.communicationDir, mainFile: task.mainCommunicationFile, subtasksDir: "/tmp/loop-comm/subtasks" }),
      normalizeLoopContinuePromptForPrompt: () => null,
      buildLoopSupplementalRequirementsLines: (record: LoopTaskRecord) => record.supplementalRequirements ?? [],
      buildLoopMainSubChatTranscriptFile: () => "/tmp/loop-comm/chat.md",
      isLoopTaskExecutionInterrupted: () => false,
      readLoopTaskRecord: () => stored,
      getActiveLoopSubtaskIds: (record: LoopTaskRecord) => record.activeSubtaskIds ?? [],
      updateLoopTaskRecord: (_taskId: string, patch: Partial<LoopTaskRecord>) => {
        stored = mutateInPlace ? Object.assign(stored, patch) : { ...stored, ...patch };
        return stored;
      },
      refreshOpenLoopGroupChatPanelForTask: () => undefined,
      resolvePromptRunModelForRole: () => undefined,
      resolvePromptRunThinkingModeForRole: () => undefined,
      runPrompt: async (input: PromptRunInput) => {
        prompts.push(input.modelPrompt);
        if (prompts.length === 1) {
          const requirements = ["主模型忙碌期间追加的需求"];
          if (mutateInPlace) {
            stored.supplementalRequirements?.push(...requirements);
          } else {
            stored = { ...stored, supplementalRequirements: requirements };
          }
        }
      },
      resolveLoopTaskSessionId: () => null,
      getLoopRoundRunStatus: () => "end",
      appendLoopRound: () => undefined,
      buildLoopRoundSummary: () => "主模型已回答",
      getLastLoopAssistantContent: () => JSON.stringify({
        status: "completed", estimatedRemainingRounds: 0, progressPercent: 100, finalSummary: "完成",
      }),
      applyLoopMainDecision: () => {
        applied += 1;
        stored = { ...stored, status: "completed" };
        return { status: "completed", task: stored };
      },
    } as never);
    const options = {
      input: { displayPrompt: task.rootPrompt, modelPrompt: task.rootPrompt, contextTags: [] },
      target: { tabId: "main-tab", cli: "codex" as const, sessionId: null },
      task,
      round: 1,
    };

    const pending = await host.runClassicLoopMainDecision(options);
    assert.equal(pending.status, "pending-requirements");
    assert.equal(stored.status, "running");
    assert.equal(applied, 0);

    const completed = await host.runClassicLoopMainDecision({ ...options, task: pending.task });
    assert.equal(completed.status, "completed");
    assert.equal(applied, 1);
    assert.match(prompts[1], /主模型忙碌期间追加的需求/u);
  });
}

test("classic Loop reuses reported verification, delegates only gaps or explicit independent checks and keeps optional SVG guidance", async () => {
  const task = loopTask();
  const prompts: string[] = [];
  const host = createLoopOrchestrationHost({
    getLoopCommunicationPaths: () => ({ dir: task.communicationDir, mainFile: task.mainCommunicationFile, subtasksDir: "/tmp/loop-comm/subtasks" }),
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: () => [],
    buildLoopMainSubChatTranscriptFile: () => "/tmp/loop-comm/chat.md",
    isLoopTaskExecutionInterrupted: () => false,
    readLoopTaskRecord: () => task,
    updateLoopTaskRecord: () => task,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    runPrompt: async (input: PromptRunInput) => { prompts.push(input.modelPrompt); },
    resolveLoopTaskSessionId: () => null,
    getLoopRoundRunStatus: () => "stopped",
    appendLoopRound: () => undefined,
    buildLoopRoundSummary: () => "已中断",
  } as never);

  for (const round of [1, 2, 5]) {
    const result = await host.runClassicLoopMainDecision({
      input: { displayPrompt: task.rootPrompt, modelPrompt: task.rootPrompt, contextTags: [] },
      target: { tabId: "main-tab", cli: "codex", sessionId: null },
      task,
      round,
    });
    assert.equal(result.status, "interrupted");
    assert.equal(result.runStatus, "stopped");
  }
  assert.equal(prompts.length, 3);
  for (const prompt of prompts) {
    assert.ok(prompt.includes(LOOP_DIRECT_EXECUTION_RULE_ZH));
    assert.match(prompt, /包括首次需求、补充需求、继续指令和收尾事项/);
    assert.match(prompt, /不使用文件数、行数、标题关键词或扩展名作为机械白名单/);
    assert.match(prompt, /独立的简单补充事项可在本轮直接完成/);
    assert.doesNotMatch(prompt, /主任务不要直接执行具体代码\/文件修改/);
    assert.ok(prompt.includes(buildStructuredSvgSummaryPromptInstruction("finalSummary")));
    assert.ok(prompt.includes(LOOP_BLOCKED_SUMMARY_INSTRUCTION));
    const blockedExample = prompt.split("\n").find((line) => line.startsWith('{"status":"blocked"'));
    assert.ok(blockedExample);
    assert.deepEqual(JSON.parse(blockedExample), {
      status: "blocked",
      estimatedRemainingRounds: 1,
      progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 },
      batchDelivery: "none",
      blocker: LOOP_BLOCKER_EXAMPLE,
      finalSummary: LOOP_BLOCKED_SUMMARY_EXAMPLE,
    });
    assert.doesNotMatch(prompt, /\[final_answer\]/u);
    assert.match(prompt, /相信子任务汇报的结果/u);
    assert.match(prompt, /当前总体进度：0%/u);
    assert.ok(prompt.includes(LOOP_PROGRESS_ESTIMATE_INSTRUCTION));
    assert.match(prompt, /补派和继续等待都要按已交付工作重估总体进度/u);
    assert.match(prompt, /子任务已明确汇报通过且覆盖当前改动的验证，直接采信并复用，不再另派重复验证任务/u);
    assert.match(prompt, /用户明确要求或项目既有规则要求的验证必须完成/u);
    assert.match(prompt, /子任务已明确汇报通过且覆盖当前改动的验证，直接采信并复用，不再另派重复验证任务/u);
    assert.match(prompt, /两者都未要求时默认不做/u);
    assert.match(prompt, /部分覆盖时只补缺失或失败项，后续改动使原结果失效时只补受影响项，不无理由重跑整套验证/u);
    assert.match(prompt, /汇报不清时优先续接来源子任务补充验证范围、命令或操作及结果说明，不因缺少报告细节直接要求重测/u);
    assert.match(prompt, /只有用户或项目规则明确要求独立验收或交叉复核，且尚无满足该独立要求的有效汇报时，才必须另派相应子任务/u);
    assert.match(prompt, /已有符合独立要求且仍有效的结果也直接复用/u);
    assert.match(prompt, /实现后集成验证若未被现有有效结果覆盖，仅补该缺口/u);
    assert.match(prompt, /历史沟通模板或旧派发提示中的默认独立验证要求，不算用户或项目明确要求/u);
    assert.match(prompt, /要求测试、构建不等于要求独立验证/u);
    assert.match(prompt, /用户未提但项目规则要求的验证不能遗漏/u);
    assert.match(prompt, /原始目标以及用户或项目规则要求的验证均已完成，且现有结果仍覆盖当前改动时，返回 completed/u);
    assert.match(prompt, /需要补充验证时，在 prompt 中说明要求来源、已有验证结果、剩余缺口和本次范围/u);
    assert.match(prompt, /不要把已覆盖且仍有效的验证重复派发/u);
    assert.match(prompt, /明确要求的独立验收或交叉复核仍须完成，不因复用普通测试结果而省略/u);
    assert.doesNotMatch(prompt, /验收、测试必须单独派发子任务|任务完成后测试同样必须独立派发|必需的独立验收、测试任务/u);
    assert.match(prompt, /子任务遵循项目既有规则自主完成工作/u);
    assert.match(prompt, /不要求 acceptance、requirementCoverage 或 roundSummaries/u);
    assert.doesNotMatch(prompt, /主模型必须先把可执行界面设计写进 prompt|派发时禁止只给粗粒度目标/u);
  }
});

for (const mainCli of CLI_LIST) {
test(`Loop+ ${mainCli} directly handles initial and supplemental work without child sessions`, { timeout: 5000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture({ cli: mainCli });
  const firstFile = path.join(fixture.rootDir, "direct-first.txt");
  const supplementalFile = path.join(fixture.rootDir, "direct-supplemental.txt");
  let taskId: string | undefined;
  try {
    fixture.queueMain(async (input, tabId) => {
      await new Promise((resolve) => setImmediate(resolve));
      taskId = input.loopTaskId;
      assert.equal(input.taskRole, "main");
      assert.match(input.modelPrompt, /Direct completion available: yes/);
      fs.writeFileSync(firstFile, "首次事项已完成", "utf8");
      assert.equal(fixture.adapter.host().submitUserMessage(taskId ?? "", "处理一个独立简单补充事项"), true);
      fixture.publish(input, tabId, {
        status: "end",
        content: JSON.stringify({ status: "completed", directCompletion: true, progressEstimate: { delivered: 1, implementation: 0, verification: 0, rework: 0 }, answerConclusion: "首次完成", finalSummary: "首次事项已直接处理" }),
      });
    });
    fixture.queueMain((input, tabId) => {
      assert.match(input.modelPrompt, /处理一个独立简单补充事项/);
      assert.match(input.modelPrompt, /Direct completion available: yes/);
      fs.writeFileSync(supplementalFile, "补充事项已完成", "utf8");
      fixture.publish(input, tabId, {
        status: "end",
        content: JSON.stringify({ status: "completed", directCompletion: true, progressEstimate: { delivered: 1, implementation: 0, verification: 0, rework: 0 }, answerConclusion: "全部完成", finalSummary: "首次和补充事项均直接完成，未派发子任务" }),
      });
    });
    assert.equal(await fixture.adapter.runEventDriven({
      displayPrompt: "处理一个明确、低风险的简单事项",
      modelPrompt: "处理一个明确、低风险的简单事项",
      contextTags: [], loopSubtaskMode: "fullstack",
    }, { schedulingMode: "event_driven" }, fixture.target), true);
    assert.equal(fs.readFileSync(firstFile, "utf8"), "首次事项已完成");
    assert.equal(fs.readFileSync(supplementalFile, "utf8"), "补充事项已完成");
    assert.equal(fixture.readTask(taskId ?? "")?.status, "completed");
    assert.equal(fixture.readTask(taskId ?? "")?.answerConclusion, "全部完成");
    assert.equal(fixture.mainCalls.length, 2);
    assert.equal(fixture.attemptCalls.length, 0);
    assert.equal(fixture.createdSubtaskTargets.length, 0);
    assert.equal(fixture.completionMessages.length, 1);
  } finally {
    fixture.dispose();
  }
});
}

for (const subtaskCli of CLI_LIST) {
for (const mainCli of [subtaskCli, subtaskCli === "codex" ? "grok" : "codex"] as const) {
  const sameCli = subtaskCli === mainCli;
const focusScenarios = subtaskCli === "codex" && mainCli === "codex"
  ? ["background", "switch-before-subtask", "switch-during-subtask", "parallel-switch-during-subtask", "foreground"] as const
  : ["background", "switch-before-subtask", "switch-during-subtask", "foreground"] as const;
for (const focusScenario of focusScenarios) {
for (const reuseSession of focusScenario === "parallel-switch-during-subtask" ? [false] : [false, true]) {
test(`classic Loop ${focusScenario} focus while ${reuseSession ? "restoring a continuous task session" : "creating a fresh task session"} from ${mainCli} on ${subtaskCli}`, async () => {
  const created: PromptRunTarget[] = [];
  const systemMessages: Array<{ tabId: string; content: string }> = [];
  const prompts: Array<{ input: PromptRunInput; targetTabId?: string }> = [];
  const visibleTabSwitches: string[] = [];
  let activeTabId = focusScenario === "background" ? "other-main-tab" : "main-tab";
  const parent: PromptRunTarget = { tabId: "main-tab", cli: mainCli, sessionId: "main-session" };
  const task = loopTask({
    cli: mainCli,
    modelRouting: {
      main: { model: "gpt-main" },
      subtask: { cli: subtaskCli, model: "gpt-6.1-terra", ...(sameCli ? {} : { configId: "claude-config" }) },
    },
    originProfile: { configId: "codex-config", subtaskThinkingMode: "high" },
    subTasks: reuseSession ? [{ id: "previous", title: "此前任务", status: "completed", executionSession: { cli: subtaskCli, configId: "claude-config", sessionId: "claude-previous" } }] : [],
  });
  const host = createLoopOrchestrationHost({
    getActiveConfigIdForCli: () => "claude-config",
    t: (key: string) => key,
    appendSystemMessageForLoop: (target: PromptRunTarget, content: string) => {
      systemMessages.push({ tabId: target.tabId, content });
    },
    createMessageId: () => "message-1",
    getLoopMessagesForTarget: () => [],
    appendMessageToStore: (messages: unknown[], message: unknown) => { (messages as unknown[]).push(message); },
    persistLoopMessagesForTarget: () => undefined,
    sendPanelMessage: () => undefined,
    buildSubagentProgressLabels: () => ({ title: "subtask", waiting: "waiting", completed: "done", failed: "failed", interrupted: "stopped" }),
    createSubagentProgressController: () => ({ getMessage: () => null, update: () => undefined }),
    createLoopSubtaskProgressMonitor: () => ({ start: () => undefined, sync: () => undefined, finish: () => undefined }),
    createLoopSubtaskRunTarget: (cli: CliName, options?: { sessionId?: string | null }) => {
      const target = { tabId: `sub-${cli}`, cli, sessionId: options?.sessionId ?? null };
      created.push(target);
      return target;
    },
    prepareLoopSubtaskCommunicationFile: () => {
      if (focusScenario === "switch-before-subtask") activeTabId = "other-main-tab";
      return "/tmp/loop-comm/sub.md";
    },
    buildLoopSubtaskStartedText: () => "started",
    appendLoopMainSubChatSubtaskStarted: () => undefined,
    getLoopSubtaskDisplayTitle: (_index: number, subtask: { title?: string }) => subtask.title ?? "subtask",
    getLoopMainSubChatMainTitle: () => "Loop",
    buildLoopSubtaskExecutionPlan,
    buildLoopSubtaskBatchStartedText: () => "batch started",
    buildLoopSubtaskBatchCompletedText: () => "batch completed",
    formatLoopGroupChatMemberName: (title: string) => title,
    ensureLoopMainSubChatTranscript: () => "/tmp/loop-comm/main.md",
    appendTextFileEnsuringDir: () => undefined,
    getLastLoopAssistantContent: () => "done",
    mapLoopRunStatusToSubagentStatus: () => "completed",
    getActiveConversationTabId: () => activeTabId,
    switchVisibleConversationTabForLoop: async (tabId: string) => {
      activeTabId = tabId;
      visibleTabSwitches.push(tabId);
      return { cli: mainCli, sessionId: "main-session" };
    },
    isLoopTaskExecutionInterrupted: () => false,
    readLoopTaskRecord: () => task,
    getActiveLoopSubtaskIds: () => [],
    updateLoopTaskRecord: () => task,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolvePromptRunModelForRole: (input: PromptRunInput) => input.loopSubtaskModel ?? input.model,
    resolvePromptRunThinkingModeForRole: (input: PromptRunInput) => input.loopSubtaskThinkingMode,
    runPrompt: async (input: PromptRunInput, options: { targetTabId?: string }) => {
      prompts.push({ input, targetTabId: options.targetTabId });
      if (focusScenario === "switch-during-subtask" || focusScenario === "parallel-switch-during-subtask") {
        activeTabId = "other-main-tab";
      }
    },
    getLoopRoundRunStatus: () => "end",
    appendLoopRound: () => undefined,
    buildLoopRoundSummary: () => "summary",
    finalizeLoopSubtaskRun: async () => "committed",
    resolvePromptRunTargetSessionId: () => null,
  } as never);

  const subtask = { ...(reuseSession ? { continueFromSubtaskId: "previous" } : {}), id: "sub-1", title: "Implement", prompt: "do the work", status: "pending" as const };
  const subtasks = focusScenario === "parallel-switch-during-subtask"
    ? [subtask, { ...subtask, id: "sub-2", title: "Review" }]
    : [subtask];
  const runOptions: Parameters<typeof host.runLoopSubtasksBatchWithRetry>[0] = {
    input: { displayPrompt: "ship it", modelPrompt: "ship it", contextTags: [], model: "gpt-6.1-sol", loopSubtaskModel: "stale-subtask-model", loopSubtaskThinkingMode: "low", preloadedUserMessageId: "main-user-message" },
    target: parent,
    task,
    round: 1,
    subtasks,
  };
  const pending = host.runLoopSubtasksBatchWithRetry(runOptions);
  assert.equal(host.isSubtaskRunning(task.id, subtask.id), true);
  const duplicate = host.runLoopSubtaskWithRetry({ ...runOptions, subtask });
  const [status, resumedStatus] = await Promise.all([pending, duplicate]);

  assert.equal(status[0]?.status, "end");
  assert.equal(resumedStatus, "end");
  assert.equal(host.isSubtaskRunning(task.id, subtask.id), false);
  assert.equal(prompts.length, subtasks.length);
  assert.equal(runOptions.input.preloadedUserMessageId, "main-user-message");
  for (const prompt of prompts) {
    assert.equal(prompt.input.preloadedUserMessageId, undefined, "子任务必须在自身 Tab 创建携带执行身份的首条消息");
    assert.ok(prompt.input.loopAttemptId);
  }
  assert.equal(parent.cli, mainCli);
  assert.equal(parent.sessionId, "main-session");
  assert.equal(created.length, subtasks.length);
  const expectedTabSwitches = focusScenario === "foreground"
    ? [`sub-${subtaskCli}`, "main-tab"]
    : focusScenario === "switch-during-subtask" ? [`sub-${subtaskCli}`] : [];
  assert.equal(activeTabId, focusScenario === "foreground" ? "main-tab" : "other-main-tab");
  assert.deepEqual(visibleTabSwitches, expectedTabSwitches);
  assert.equal(created[0]?.cli, subtaskCli);
  assert.equal(created[0]?.sessionId, reuseSession ? "claude-previous" : null);
  assert.equal(created[0]?.tabId, `sub-${subtaskCli}`);
  assert.notEqual(prompts[0]?.targetTabId, parent.tabId);
  assert.equal(prompts[0]?.input.loopSubtaskCli, subtaskCli);
  assert.equal(prompts[0]?.input.loopSubtaskConfigId, "claude-config");
  assert.equal(prompts[0]?.input.loopSubtaskModel, "gpt-6.1-terra");
  assert.equal(prompts[0]?.input.model, "gpt-6.1-terra");
  assert.equal(prompts[0]?.input.loopSubtaskThinkingMode, "high");
  assert.equal(prompts[0]?.input.thinkingModeOverride, "high");
  assert.equal(prompts[0]?.input.taskRole, "subtask");
  assert.equal(prompts[0]?.input.loopSubtaskId, "sub-1");
  assert.match(prompts[0]?.input.modelPrompt ?? "", /遵循用户要求和项目既有规则，自主选择完成任务的方法/u);
  assert.match(prompts[0]?.input.modelPrompt ?? "", /主任务将信任你的汇报判断整体进度/u);
  assert.match(prompts[0]?.input.modelPrompt ?? "", /可在本次实现中一并完成用户或项目规则要求的测试、构建等验证/u);
  assert.match(prompts[0]?.input.modelPrompt ?? "", /已执行的验证请汇报覆盖范围、命令或操作、结果及未完成项，便于主任务复用/u);
  assert.match(prompts[0]?.input.modelPrompt ?? "", /只有明确要求独立验收或交叉复核的部分，才报告给主任务另行安排/u);
  assert.match(prompts[0]?.input.modelPrompt ?? "", /尚未覆盖的实现后集成验证也须说明/u);
  assert.match(prompts[0]?.input.modelPrompt ?? "", /若本次就是补充验证任务，复用已有有效结果，只完成指定缺口或受影响项/u);
  assert.match(prompts[0]?.input.modelPrompt ?? "", /若本次被明确派为独立验收或交叉复核任务，仍按独立要求执行并如实汇报，不能用实现任务的自测替代/u);
  assert.match(prompts[0]?.input.modelPrompt ?? "", /没有相关要求时不额外增加验收或测试/u);
  assert.doesNotMatch(prompts[0]?.input.modelPrompt ?? "", /验收、测试由主任务另行安排独立子任务|否则报告相关要求，供主任务安排/u);
  assert.doesNotMatch(prompts[0]?.input.modelPrompt ?? "", /如果当前子任务写了界面设计，按该设计实现/u);
  assert.ok(systemMessages.some((message) => message.tabId === parent.tabId && message.content === "started"));
  assert.equal(systemMessages.some((message) => message.tabId === created[0]?.tabId), false);
});

}
}
}
}

test("classic Loop refills the configured capacity on individual completion and waits for remaining work", async (context) => {
  const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
  const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
  const logger = require("../../logger") as typeof import("../../logger");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "classic-loop-live-dispatch-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  context.mock.method(logger, "logInfo", async () => undefined);

  let stored = loopTask({
    taskStoreFile: path.join(directory, "loop-tasks.json"),
    communicationDir: directory,
    mainCommunicationFile: path.join(directory, "main.md"),
    maxRounds: 4,
    loopProgressReportAt: 5,
    subTasks: [{ id: "a", title: "Previous A", status: "completed", summary: "old A", progressReportedAt: 5 }],
  });
  const readTask: typeof store.readLoopTaskRecord = (taskId) => taskId === stored.id ? stored : null;
  const updateTask: typeof store.updateLoopTaskRecord = (taskId, patch, options) => {
    assert.equal(taskId, stored.id);
    return (stored = store.mergeLoopTaskRecordPatch(stored, patch, options));
  };
  context.mock.method(store, "readLoopTaskRecord", readTask);
  context.mock.method(store, "updateLoopTaskRecord", updateTask);

  function signal() {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => { release = resolve; });
    return { promise, release };
  }
  const events: string[] = [];
  const errors: unknown[] = [];
  const logError = (event: string, detail?: unknown): void => { errors.push({ event, detail }); };
  context.mock.method(logger, "logError", async (event: string, detail?: unknown) => logError(event, detail));
  const workers = new Map(["a", "b", "c"].map((id) => [id, { started: signal(), exit: signal(), settled: signal() }]));
  const runningTabs = new Set<string>();
  const replies = new Map<string, string>();
  const settlements: Array<[string, string, string | null]> = [];
  let progressRefreshes = 0;
  const runtime = createPromptRunRuntimeHost({
    getActiveWorkspaceKey: () => stored.workspaceKey,
    appendLoopMainSubChatMainDecision: () => undefined,
    appendLoopMainSubChatSubtaskFinished: (_task, subtask, status, content) => {
      settlements.push([subtask.id, status, content]);
      events.push(`settled:${subtask.id}`);
      workers.get(subtask.id)?.settled.release();
    },
    closeConversationTabAndRefreshPanel: async (tabId) => { replies.delete(tabId); },
    refreshOpenLoopGroupChatPanelForTask: () => { progressRefreshes += 1; },
  } as Partial<Parameters<typeof createPromptRunRuntimeHost>[0]> as Parameters<typeof createPromptRunRuntimeHost>[0]);

  const subtask = (id: string) => ({
    id,
    title: `Worker ${id}`,
    prompt: `Implement the independent change in ${id}.ts, verify the affected behavior locally, and report the result in the assigned communication file.`,
    progressWeightPercent: 20,
    writeFiles: [`src/${id}.ts`],
  });
  const completed: LoopMainDecision = {
    status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
    finalSummary: "All three results accounted for.",
  };
  const decisions = [
    { status: "continue", estimatedRemainingRounds: 2,
      progressEstimate: { delivered: 0, implementation: 2, verification: 1, rework: 0 }, batchDelivery: "none",
      subtasks: [subtask("a"), subtask("b")] },
    { status: "waiting", estimatedRemainingRounds: 1,
      progressEstimate: { delivered: 0, implementation: 2, verification: 1, rework: 0 }, batchDelivery: "none" },
    { status: "continue", estimatedRemainingRounds: 1, progressEstimate: { delivered: 4, implementation: 4, verification: 2, rework: 0 },
      batchDelivery: "all", subtasks: [subtask("c")] },
    completed,
    { status: "waiting", estimatedRemainingRounds: 1,
      progressEstimate: { delivered: 7, implementation: 2, verification: 1, rework: 0 }, batchDelivery: "all" },
    completed,
  ];
  const evaluatingWait = signal();
  const returnWait = signal();
  const prompts: string[] = [];
  const target: PromptRunTarget = { tabId: "main-tab", cli: "codex", sessionId: "main-session" };
  const input: PromptRunInput = { displayPrompt: stored.rootPrompt, modelPrompt: stored.rootPrompt, contextTags: [] };
  const host = createLoopOrchestrationHost({
    decisionSubtaskMax: () => 2,
    getRunningSubtaskTabs: (taskId) => taskId === stored.id ? [...runningTabs].map((tabId) => {
      const subtaskId = tabId.replace(/^worker-/u, "");
      return { tabId, subtaskId, attemptId: stored.subTasks.find(item => item.id === subtaskId)?.classicAttemptId };
    }) : [],
    applyLoopMainDecision: runtime.applyLoopMainDecision,
    finalizeLoopSubtaskRun: runtime.finalizeLoopSubtaskRun,
    getActiveLoopSubtaskIds: runtime.getActiveLoopSubtaskIds,
    isLoopTaskExecutionInterrupted: runtime.isLoopTaskExecutionInterrupted,
    readLoopTaskRecord: readTask,
    updateLoopTaskRecord: updateTask,
    appendLoopRound: (taskId, record) => {
      assert.equal(taskId, stored.id);
      stored = store.mergeLoopTaskRound(stored, record);
    },
    buildLoopSubtaskExecutionPlan,
    getLoopCommunicationPaths: () => ({ dir: directory, mainFile: stored.mainCommunicationFile, subtasksDir: directory }),
    prepareLoopSubtaskCommunicationFile: (_task, item) => path.join(directory, `${item.id}.md`),
    buildLoopRoundSummary: (_round, role, id) => role === "subtask" ? `result:${id}` : "main decision",
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: (task) => task.supplementalRequirements ?? [],
    getLastLoopAssistantContent: (runTarget) => replies.get(runTarget.tabId) ?? null,
    getLoopRoundRunStatus: () => "end",
    createLoopSubtaskRunTarget: (cli, options) => ({ tabId: `worker-${options?.loopSubtaskId}`, cli, sessionId: null }),
    isTabRunActive: (tabId) => runningTabs.has(tabId ?? ""),
    runPrompt: async (prompt, options) => {
      const tabId = options?.targetTabId;
      assert.ok(tabId);
      if (prompt.taskRole === "main") {
        const decision = decisions.shift();
        assert.ok(decision, "unexpected main invocation");
        events.push(`decision:${prompt.loopRound}`);
        prompts.push(prompt.modelPrompt);
        if (prompt.loopRound === 5 && decision.status === "waiting") {
          evaluatingWait.release();
          await returnWait.promise;
        }
        replies.set(tabId, JSON.stringify(decision));
        return;
      }
      const id = prompt.loopSubtaskId;
      const worker = id && workers.get(id);
      assert.ok(worker, `unexpected worker ${id}`);
      events.push(`started:${id}`);
      runningTabs.add(tabId);
      options.onStarted?.();
      worker.started.release();
      try {
        await worker.exit.promise;
        events.push(`exited:${id}`);
        replies.set(tabId, `result:${id}`);
      } finally {
        runningTabs.delete(tabId);
      }
    },
    appendSystemMessageForLoop: () => undefined,
    buildLoopSubtaskStartedText: () => "started",
    buildLoopSubtaskBatchStartedText: () => "batch started",
    buildLoopSubtaskBatchCompletedText: () => "batch completed",
    getLoopSubtaskDisplayTitle: (_index, item) => item.title,
    formatLoopGroupChatMemberName: (title) => title ?? "worker",
    ensureLoopMainSubChatTranscript: () => path.join(directory, "chat.md"),
    createSubagentProgressController: () => ({ getMessage: () => null, update: () => undefined, finishRunning: () => undefined }),
    buildSubagentProgressLabels: () => ({
      provider: { loop: "Loop", codex: "Codex", claude: "Claude", opencode: "OpenCode" },
      subagent: "worker",
      status: { running: "running", completed: "done", failed: "failed", interrupted: "stopped" },
      errorPrefix: "error",
    }),
    createLoopSubtaskProgressMonitor: () => ({ start: () => undefined, sync: () => undefined, finish: () => undefined, dispose: () => undefined }),
    getActiveConfigIdForCli: () => null,
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    resolveLoopTaskSessionId: () => null,
    resolvePromptRunTargetSessionId: () => null,
    switchVisibleConversationTabForLoop: async () => target,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    sendPanelMessage: () => undefined,
    mapLoopRunStatusToSubagentStatus: () => "completed",
    t: (key) => key,
    errorToMessage: String,
    logError,
  });

  const observation = host.observeClassicLoop(stored.id);
  const batches: Array<ReturnType<typeof host.runLoopSubtasksBatchWithRetry>> = [];
  const decide = (round: number) => host.runClassicLoopMainDecision({ input, target, task: stored, round });
  function dispatch(round: number, decision: Awaited<ReturnType<typeof decide>>) {
    assert.equal(decision.status, "continue");
    const batch = host.runLoopSubtasksBatchWithRetry({ input, target, round, task: decision.task, subtasks: decision.subtasks })
      .finally(() => {
        events.push(`batch-settled:${round}`);
        host.wakeClassicLoop(stored.id);
      });
    batches.push(batch);
    void batch.catch(() => undefined);
    return batch;
  }
  async function checkpoint<Value>(pending: Promise<Value>, stage: string): Promise<Value> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([pending, new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${stage} did not finish. Events: ${events.join(", ")}. Errors: ${JSON.stringify(errors)}`)), 5_000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  function assertActive(ids: string[]) {
    assert.deepEqual(stored.activeSubtaskIds, ids);
    assert.equal(stored.activeSubtaskId, ids[0] ?? null);
  }

  const alpha = workers.get("a")!;
  const beta = workers.get("b")!;
  const gamma = workers.get("c")!;
  let finished = false;
  try {
    const firstDecision = await decide(1);
    const redispatched = stored.subTasks.find(item => item.id === "a");
    assert.equal(redispatched?.status, "pending");
    assert.equal(redispatched?.summary, undefined);
    assert.equal(redispatched?.progressReportedAt, undefined);
    const first = dispatch(1, firstDecision);
    await checkpoint(alpha.started.promise, "start A");
    assert.ok(!runningTabs.has("worker-b"), "B is admitted but still waiting for its staggered launch");
    const supplementAt = observation.revision();
    updateTask(stored.id, { supplementalRequirements: host.appendLoopSupplementalRequirement([], "Also update C.") });
    host.wakeClassicLoop(stored.id);
    await checkpoint(observation.wait(supplementAt), "wake for the supplement");
    assert.equal((await decide(2)).status, "waiting");
    assert.equal(stored.loopProgressPercent ?? 0, 0);
    assert.match(prompts[1], /当前可派 0 个/u);
    assert.match(prompts[1], /实际执行中的子任务 Tab[\s\S]*worker-a[\s\S]*attemptId/u);
    await checkpoint(beta.started.promise, "start B");
    const revision = observation.revision();
    assertActive(["a", "b"]);

    beta.exit.release();
    await checkpoint(beta.settled.promise, "settle B while A runs");
    assertActive(["a"]);
    assert.deepEqual(settlements, [["b", "end", "result:b"]]);
    assert.equal(stored.loopProgressPercent, 0, "child completion alone does not add its dispatch-time weight");
    assert.equal(stored.subTasks.find(item => item.id === "b")?.progressCredited, true);
    assert.equal(progressRefreshes, 1, "the committed progress is pushed to the open group chat immediately");
    assert.equal(stored.status, "running");
    const alphaRecord = stored.subTasks.find((item) => item.id === "a");
    assert.equal(alphaRecord?.status, "running");

    await checkpoint(observation.wait(revision), "B completion wakes the main decision while A still runs");
    const second = dispatch(3, await decide(3));
    assert.match(prompts[2], /当前可派 1 个/u);
    await checkpoint(gamma.started.promise, "start C before A exits");
    assert.equal(stored.loopProgressPercent, 40, "主任务的最新整体估算保持有效，不按子任务完成权重累加");
    assert.match(prompts[2], /本轮新增汇报：b。/u);
    assertActive(["a", "c"]);
    assert.deepEqual(stored.subTasks.find((item) => item.id === "a"), alphaRecord);
    assert.ok(runningTabs.has("worker-a"));
    assert.deepEqual(events, ["decision:1", "started:a", "decision:2", "started:b", "exited:b", "settled:b", "decision:3", "started:c"]);

    gamma.exit.release();
    const secondResults = await checkpoint(second, "settle C before A");
    assert.deepEqual(secondResults.map(({ subtask: item, status }) => [item.id, status]), [["c", "end"]]);
    assertActive(["a"]);
    assert.equal(stored.loopProgressPercent, 40);
    assert.deepEqual(settlements, [["b", "end", "result:b"], ["c", "end", "result:c"]]);
    assert.deepEqual(events.slice(-3), ["exited:c", "settled:c", "batch-settled:3"]);
    const waitingAt = observation.revision();
    assert.equal((await decide(4)).status, "waiting", "cannot complete while A runs");
    assert.equal(observation.revision(), waitingAt, "waiting does not wake itself");
    assert.equal(stored.status, "running");
    assertActive(["a"]);
    assert.equal(stored.loopProgressPercent, 40);

    host.wakeClassicLoop(stored.id);
    const beforeWait = observation.revision();
    const waiting = decide(5);
    await checkpoint(evaluatingWait.promise, "main considering wait");
    alpha.exit.release();
    const firstResults = await checkpoint(first, "settle the first batch after A exits");
    assert.deepEqual(firstResults.map(({ subtask: item, status }) => [item.id, status]), [["a", "end"], ["b", "end"]]);
    returnWait.release();
    const waitResult = await waiting;
    assert.equal(waitResult.status, "waiting", "A finished during the decision and stays queued for the next call");
    assert.equal(waitResult.task.loopProgressPercent, 70, "the valid decision commits its estimate from the frozen C report");
    assert.equal(stored.loopProgressReportAt, stored.subTasks.find(item => item.id === "c")?.progressReportedAt);
    assert.ok(stored.loopProgressReportAt! < stored.subTasks.find(item => item.id === "a")!.progressReportedAt!);
    assert.match(prompts[4], /本轮新增汇报：c。/u);
    await checkpoint(observation.wait(beforeWait), "consume completion during the main decision");
    assertActive([]);
    assert.equal(stored.status, "running");
    assert.equal(stored.loopProgressPercent, 70, "the late A report waits for the next whole-task estimate");
    assert.deepEqual(settlements, [["b", "end", "result:b"], ["c", "end", "result:c"], ["a", "end", "result:a"]]);
    assert.deepEqual(stored.subTasks.map(({ id, status, summary }) => [id, status, summary]), [
      ["a", "completed", "result:a"], ["b", "completed", "result:b"], ["c", "completed", "result:c"],
    ]);
    assert.deepEqual(stored.rounds.filter(({ role }) => role === "subtask").map(({ round, subtaskId }) => [round, subtaskId]), [
      [1, "b"], [3, "c"], [1, "a"],
    ]);
    assert.equal((await decide(6)).status, "completed");
    assert.match(prompts[5], /本轮新增汇报：a。/u);
    assert.equal(stored.loopProgressPercent, 100);
    assert.equal(stored.status, "completed");
    assert.equal(stored.finalSummary, completed.finalSummary);
    assertActive([]);
    assert.equal(runningTabs.size, 0);
    assert.deepEqual(events.slice(-4), ["exited:a", "settled:a", "batch-settled:1", "decision:6"]);
    assert.deepEqual(errors, []);
    finished = true;
  } finally {
    returnWait.release();
    for (const worker of workers.values()) worker.exit.release();
    if (!finished) {
      runtime.markLoopTaskStopped(stored.id);
      host.checkWaitingTasks();
    }
    observation.dispose();
    await Promise.allSettled(batches);
  }
});

test("classic resolution and main steering drain live execution before replacing a child", async () => {
  const { transitionLoopMainDecision } = require("../../extensionHost/loopTaskStateMachine") as typeof import("../../extensionHost/loopTaskStateMachine");
  function signal() {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => { release = resolve; });
    return { promise, release };
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "classic-blocked-drain-"));
  try {
    const drained = signal();
    const replacementDrained = signal();
    const stagedBatchDrained = signal();
    const started = signal();
    const stagedBatchStarted = signal();
    const steeredStarted = signal();
    const steeredStopped = signal();
    const steeredDrained = signal();
    const replies = new Map<string, string>();
    const activeTabs = new Set<string>();
    const events: string[] = [];
    const createdTargets: PromptRunTarget[] = [];
    let stored = loopTask({
      taskStoreFile: path.join(directory, "loop-tasks.json"), communicationDir: directory,
      mainCommunicationFile: path.join(directory, "main.md"), currentRound: 4, loopProgressPercent: 42,
      activeSubtaskId: "blocked-old", activeSubtaskIds: ["blocked-old"],
      subTasks: [{ id: "blocked-old", title: "原任务", prompt: "请继续完成原目标中的剩余实现和验证，遵循项目已有规则并如实记录实际修改及结果。", status: "running", executionFailure: "首次 attempt 失败" }],
      rounds: [{ round: 3, role: "subtask", subtaskId: "blocked-old", summary: "失败 attempt 保留" } as never],
    });
    const replacement = { id: "replacement-1", title: "替代任务", prompt: "请补做旧任务尚未完成的交付，遵循项目规则完成相关实现和验证，并把实际修改文件、执行命令、结果与未完成事项写入本子任务沟通记录。请持续推进授权范围内的剩余工作，避免把未完成的旧结果报告为成功。", progressWeightPercent: 100, status: "pending" as const };
    const decisions: unknown[] = [
      { status: "continue", estimatedRemainingRounds: 1,
        progressEstimate: { delivered: 2, implementation: 2, verification: 1, rework: 0 }, batchDelivery: "partial",
        blockedSubtaskActions: [{ subtaskId: "blocked-old", action: "skip", evidence: "失败 attempt 无成功产物，旧工作未完成" }],
        subtasks: [replacement] },
      { status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
        finalSummary: "替代任务已完成并核对其报告。" },
      { status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
        finalSummary: "替代任务已完成并核对其报告。" },
      { status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
        finalSummary: "替代任务已完成并核对其报告。" },
      { status: "waiting", estimatedRemainingRounds: 1,
        progressEstimate: { delivered: 3, implementation: 2, verification: 1, rework: 0 }, batchDelivery: "partial",
        blockedSubtaskActions: [{ subtaskId: "blocked-continue", action: "continue" }] },
      { status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
        finalSummary: "所有批次结果都已读取并核对。" },
      { status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
        finalSummary: "所有批次结果都已读取并核对。" },
    ];
    const hostDeps: Parameters<typeof createLoopOrchestrationHost>[0] = {
      decisionSubtaskMax: () => 2,
      applyLoopMainDecision: (_taskId, decision, progressSnapshot) => {
        const transition = transitionLoopMainDecision({ task: stored, decision, progressSnapshot, now: Date.now() });
        stored = { ...stored, ...transition.patch };
        return { status: transition.status, task: stored, subtasks: transition.subtasks };
      },
      readLoopTaskRecord: () => stored,
      getActiveLoopSubtaskIds: task => task.activeSubtaskIds ?? [],
      updateLoopTaskRecord: (_id, patch) => (stored = { ...stored, ...patch }),
      getLoopCommunicationPaths: () => ({ dir: directory, mainFile: stored.mainCommunicationFile, subtasksDir: directory }),
      normalizeLoopContinuePromptForPrompt: () => null,
      buildLoopSupplementalRequirementsLines: () => [],
      isLoopTaskExecutionInterrupted: () => stored.status !== "running",
      refreshOpenLoopGroupChatPanelForTask: () => undefined,
      resolvePromptRunModelForRole: () => undefined,
      resolvePromptRunThinkingModeForRole: () => undefined,
      resolveLoopTaskSessionId: () => null,
      getLoopRoundRunStatus: (_id, round, role) => round === 187 && role === "subtask" ? "stopped" : "end",
      getLastLoopAssistantContent: (target: PromptRunTarget) => replies.get(target.tabId) ?? null,
      appendLoopRound: (_id, round) => { stored = { ...stored, rounds: [...stored.rounds, round], currentRound: round.round }; },
      buildLoopRoundSummary: (_round, role, id) => role === "subtask" ? `report:${id}` : "main decision",
      buildLoopSubtaskExecutionPlan,
      createLoopSubtaskRunTarget: (_cli, options) => {
        const target = { tabId: `worker-${options?.loopSubtaskId}`, cli: "codex" as const, sessionId: options?.sessionId ?? null };
        createdTargets.push(target);
        return target;
      },
      prepareLoopSubtaskCommunicationFile: (_task, item) => path.join(directory, `${item.id}.md`),
      isTabRunActive: tabId => activeTabs.has(tabId ?? ""),
      cancelSubtaskInvocation: tabId => {
        events.push(`cancel:${tabId}`);
        if (tabId === "worker-live-steer") steeredStopped.release();
        return true;
      },
      closeControlledSubtaskTab: async (_taskId, id, tabId, attemptId) => {
        assert.equal(id, "live-steer");
        assert.ok(attemptId);
        assert.equal(activeTabs.has(tabId), false);
        events.push(`close:${tabId}`);
      },
      runPrompt: async (input, options) => {
        const tabId = options?.targetTabId;
        assert.ok(tabId);
        if (input.taskRole === "main") {
          events.push(`main:${input.loopRound}`);
          const decision = decisions.shift();
          assert.ok(decision);
          replies.set(tabId, JSON.stringify(decision));
          return;
        }
        events.push(`start:${input.loopSubtaskId}`);
        activeTabs.add(tabId);
        options?.onStarted?.();
        if (input.loopSubtaskId === "blocked-old") started.release();
        try {
          if (input.loopSubtaskId === "live-steer" && input.loopRound === 13) {
            steeredStarted.release();
            await steeredDrained.promise;
            assert.equal(options.isAborted?.(), true);
          }
          if (input.loopSubtaskId === "live-steer" && input.loopRound === 14) {
            assert.match(input.modelPrompt, new RegExp(replacement.prompt, "u"));
          }
          if (input.loopSubtaskId === "batch-a") {
            stagedBatchStarted.release();
            await stagedBatchDrained.promise;
          }
          await (input.loopSubtaskId === "blocked-old" ? drained.promise : replacementDrained.promise);
          replies.set(tabId, "replacement report: completed successfully");
        } finally {
          activeTabs.delete(tabId);
          events.push(`drain:${input.loopSubtaskId}`);
        }
      },
      appendSystemMessageForLoop: () => undefined,
      sendPanelMessage: () => undefined,
      buildLoopSubtaskStartedText: () => "started",
      buildLoopSubtaskBatchStartedText: () => "batch started",
      buildLoopSubtaskBatchCompletedText: () => "batch completed",
      getLoopSubtaskDisplayTitle: (_index, item) => item.title,
      formatLoopGroupChatMemberName: title => title ?? "worker",
      ensureLoopMainSubChatTranscript: () => path.join(directory, "chat.md"),
      createSubagentProgressController: () => ({ getMessage: () => null, update: () => undefined, finishRunning: () => undefined }),
      buildSubagentProgressLabels: () => ({ provider: { loop: "Loop", codex: "Codex", claude: "Claude", opencode: "OpenCode" }, subagent: "worker", status: { running: "running", completed: "done", failed: "failed", interrupted: "stopped" }, errorPrefix: "error" }),
      createLoopSubtaskProgressMonitor: () => ({ start: () => undefined, sync: () => undefined, finish: () => undefined, dispose: () => undefined }),
      switchVisibleConversationTabForLoop: async () => ({ tabId: "main-tab", cli: "codex", sessionId: "parent-session" }),
      mapLoopRunStatusToSubagentStatus: () => "completed",
      finalizeLoopSubtaskRun: async result => {
        const ids = (stored.activeSubtaskIds ?? []).filter(id => result.runStatus !== "end" || id !== result.subtaskId);
        stored = { ...stored, activeSubtaskId: ids[0] ?? null, activeSubtaskIds: ids,
          subTasks: stored.subTasks.map(item => item.id === result.subtaskId ? { ...item,
            status: result.runStatus === "end" ? "completed" : "blocked", summary: result.assistantContent ?? "替代报告已完成",
            classicAttemptId: result.attemptId, progressReportedAt: Date.now(), updatedAt: Date.now() } : item) };
        return "committed";
      },
      resolvePromptRunTargetSessionId: () => null,
      t: key => key,
      errorToMessage: String,
      logError: (event, payload) => { events.push(`error:${event}:${JSON.stringify(payload)}`); },
      markLoopTaskInterrupted: () => null,
    };
    const host = createLoopOrchestrationHost(hostDeps);
    const input: PromptRunInput = { displayPrompt: stored.rootPrompt, modelPrompt: stored.rootPrompt, contextTags: [] };
    const target: PromptRunTarget = { tabId: "main-tab", cli: "codex", sessionId: "parent-session" };

    // Simulate an execution that failed into blocked while its underlying runner is still draining.
    const oldRun = host.runLoopSubtasksBatchWithRetry({ input, target, task: stored, round: 3,
      subtasks: [{ id: "blocked-old", title: "原任务", prompt: "继续原目标", status: "pending" }] });
    await started.promise;
    stored = { ...stored, activeSubtaskId: "blocked-old", activeSubtaskIds: ["blocked-old"],
      subTasks: stored.subTasks.map(item => ({ ...item, status: "blocked", summary: "原 attempt 失败", executionFailure: "CLI 中断" })) };
    const decisionPromise = host.runClassicLoopMainDecision({ input, target, task: stored, round: 4 });
    const decisionCheckpoint = await Promise.race([decisionPromise.then(result => ({ result })), new Promise<{ pending: true }>(resolve => setTimeout(() => resolve({ pending: true }), 20))]);
    assert.deepEqual(events.slice(-2), ["main:4", "cancel:worker-blocked-old"], `${events.join(",")} decision=${JSON.stringify(decisionCheckpoint)}`);
    assert.equal(stored.subTasks[0]?.status, "blocked", "skip cannot persist until the runner drains");
    assert.equal(stored.status, "running", "parent cannot complete while cancellation waits for drain");
    // A concurrent receipt arriving during abort must survive cancellation's re-read and settlement.
    stored = { ...stored, loopProgressPercent: 61, finalSummary: "并发回执摘要", rounds: [...stored.rounds,
      { round: 4, role: "subtask", subtaskId: "blocked-old", summary: "并发 attempt 回执" } as never] };
    drained.release();
    await oldRun;
    const decision = await decisionPromise;
    assert.equal(decision.status, "continue");
    assert.equal(events.at(-1), "drain:blocked-old", "old execution drains before replacement dispatch begins");
    assert.equal(stored.subTasks.find(item => item.id === "blocked-old")?.status, "skipped");
    assert.equal(stored.subTasks.find(item => item.id === "blocked-old")?.executionFailure, "CLI 中断");
    assert.ok(stored.rounds.some(item => item.summary === "失败 attempt 保留"));
    assert.ok(stored.rounds.some(item => item.summary === "并发 attempt 回执"));
    assert.equal(stored.finalSummary, "并发回执摘要");
    assert.equal(stored.loopProgressPercent, 40, "fresh main estimate is retained after the concurrent receipt is consumed");
    assert.deepEqual(stored.activeSubtaskIds, ["replacement-1"]);

    const pendingOnly = await host.runClassicLoopMainDecision({ input, target, task: stored, round: 5 });
    assert.equal(pendingOnly.status, "waiting", "a pending child blocks completion before any runner starts");
    assert.equal(stored.status, "running");
    assert.equal(activeTabs.size, 0);

    const replacementBatch = host.runLoopSubtasksBatchWithRetry({ input, target, task: stored, round: 4,
      subtasks: decision.subtasks ?? [] });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(events.slice(-2), ["main:5", "start:replacement-1"]);
    const premature = await host.runClassicLoopMainDecision({ input, target, task: stored, round: 6 });
    assert.equal(premature.status, "waiting", "a running replacement blocks parent completion");
    assert.equal(stored.status, "running");
    replacementDrained.release();
    await replacementBatch;
    // The completion reply is consumed only after the replacement batch and active ids settle.
    const completed = await host.runClassicLoopMainDecision({ input, target, task: stored, round: 7 });
    assert.equal(completed.status, "completed", JSON.stringify({ result: completed.status, taskStatus: stored.status, events }));
    assert.equal(stored.subTasks.find(item => item.id === "replacement-1")?.status, "completed");

    stored = { ...stored, status: "running", currentRound: 8, activeSubtaskId: "blocked-continue", activeSubtaskIds: ["blocked-continue"],
      subTasks: [...stored.subTasks, { id: "blocked-continue", title: "续接原任务", prompt: "继续原目标", status: "blocked",
        executionSession: { cli: "codex", configId: null, sessionId: "source-session" } }] };
    const continued = await host.runClassicLoopMainDecision({ input, target, task: stored, round: 8 });
    assert.equal(continued.status, "continue");
    assert.equal(continued.subtasks?.[0]?.id, "blocked-continue");
    assert.equal(continued.subtasks?.[0]?.continueFromSubtaskId, "blocked-continue");
    const continuationBatch = await host.runLoopSubtasksBatchWithRetry({ input, target, task: continued.task, round: 8,
      subtasks: continued.subtasks ?? [] });
    assert.equal(continuationBatch[0]?.status, "end");
    assert.equal(createdTargets.at(-1)?.sessionId, "source-session", "blocked continue resumes the compatible source session");
    assert.equal(createdTargets.at(-1)?.tabId, "worker-blocked-continue");

    // Replay the installed host's self-conflict: a stopped child retains its ID
    // and the main model requests a normal dispatch with id === continueFromSubtaskId.
    const child = stored.subTasks.find(item => item.id === "blocked-continue")!;
    const interrupted = await host.runLoopSubtasksBatchWithRetry({ input, target, task: stored, round: 187, subtasks: [child] });
    assert.equal(interrupted[0]?.interruptionReported, true);
    assert.deepEqual(stored.activeSubtaskIds, [child.id]);
    assert.equal(stored.subTasks.find(item => item.id === child.id)?.status, "blocked");
    host.checkWaitingTasks();
    assert.equal(stored.status, "running");
    const estimate = { estimatedRemainingRounds: 1, progressEstimate: { delivered: 2, implementation: 1, verification: 1, rework: 0 }, batchDelivery: "partial" };
    decisions.unshift({ status: "waiting", ...estimate }, { status: "continue", ...estimate,
      subtasks: [{ ...replacement, id: child.id, title: child.title, continueFromSubtaskId: child.id }] });
    const resume = await host.runClassicLoopMainDecision({ input, target, task: stored, round: 188 });
    assert.equal(resume.status, "continue");
    assert.equal(resume.subtasks?.length, 1);
    assert.equal(resume.subtasks?.[0]?.prompt, replacement.prompt);
    assert.equal(resume.subtasks?.[0]?.id, child.id);
    const before = createdTargets.length;
    const resumed = await host.runLoopSubtasksBatchWithRetry({ input, target, task: resume.task, round: 188, subtasks: resume.subtasks ?? [] });
    assert.equal(resumed[0]?.status, "end");
    assert.equal(createdTargets.length, before + 1);
    assert.equal(createdTargets.at(-1)?.sessionId, "source-session");

    stored = { ...stored, status: "running", activeSubtaskId: "batch-a", activeSubtaskIds: ["batch-a", "batch-b"],
      subTasks: [...stored.subTasks,
        { id: "batch-a", title: "先行工作", prompt: "执行并汇报先行工作", status: "pending" },
        { id: "batch-b", title: "待启动兄弟工作", prompt: "执行并汇报兄弟工作", status: "pending" }] };
    const stagedBatch = host.runLoopSubtasksBatchWithRetry({ input, target, task: stored, round: 11,
      subtasks: [
        { id: "batch-a", title: "先行工作", prompt: "执行并汇报先行工作", status: "pending" },
        { id: "batch-b", title: "待启动兄弟工作", prompt: "执行并汇报兄弟工作", status: "pending" },
      ] });
    await stagedBatchStarted.promise;
    stagedBatchDrained.release();
    for (let attempt = 0; attempt < 100 && (activeTabs.size > 0 || stored.subTasks.find(item => item.id === "batch-a")?.status !== "completed"); attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(stored.subTasks.find(item => item.id === "batch-a")?.status, "completed");
    assert.equal(stored.subTasks.find(item => item.id === "batch-b")?.status, "pending");
    assert.equal(activeTabs.size, 0, "the first runner exited while the real batch waits before launching its sibling");
    stored = { ...stored, activeSubtaskId: null, activeSubtaskIds: [] };
    const waitingBatchGate = await host.runClassicLoopMainDecision({ input, target, task: stored, round: 11 });
    assert.equal(waitingBatchGate.status, "waiting", "an unsettled real batch prevents completion in the launch gap");
    assert.equal(stored.status, "running");
    const stagedResults = await stagedBatch;
    assert.deepEqual(stagedResults.map(item => [item.subtask.id, item.status]), [["batch-a", "end"], ["batch-b", "end"]]);
    const afterBatch = await host.runClassicLoopMainDecision({ input, target, task: stored, round: 12 });
    assert.equal(afterBatch.status, "completed");
    assert.equal(stored.status, "completed");

    // A full classic batch can accept a control while its old invocation is still live.
    const live = { id: "live-steer", title: "运行中的旧指令", prompt: "旧的任务范围", status: "running" as const,
      executionSession: { cli: "codex" as const, configId: null, sessionId: "live-steer-session" }, writeFiles: ["src/worker.ts"] };
    const sibling = { id: "queued-close", title: "尚未启动的任务", prompt: "原本要执行的工作", status: "pending" as const };
    stored = { ...stored, status: "running", activeSubtaskId: live.id, activeSubtaskIds: [live.id, sibling.id],
      subTasks: [...stored.subTasks, live, sibling] };
    decisions.push({
      ...estimate, status: "steer", controls: [
        { id: sibling.id, action: "close", reason: "该工作已不再需要" },
        { id: live.id, action: "reprompt", title: "改按新要求执行", prompt: replacement.prompt },
      ],
    });
    const drainingBatch = host.runLoopSubtasksBatchWithRetry({ input, target, task: stored, round: 13, subtasks: [live, sibling] });
    try {
      await steeredStarted.promise;
      const decision = host.runClassicLoopMainDecision({ input, target, task: stored, round: 14 });
      const checkpoint = await Promise.race([steeredStopped.promise.then(() => "stopping"), decision.then(value => value.status)]);
      assert.equal(checkpoint, "stopping", "the host must stop the old invocation before returning a replacement");
      assert.equal(stored.subTasks.find(item => item.id === live.id)?.prompt, live.prompt);
      assert.equal(stored.subTasks.find(item => item.id === sibling.id)?.status, "skipped");
      steeredDrained.release();
      const revised = await decision;
      assert.equal(revised.status, "continue");
      assert.deepEqual(events.slice(-2), ["drain:live-steer", "close:worker-live-steer"]);
      assert.equal(revised.subtasks.length, 1);
      assert.equal(revised.subtasks[0].title, "改按新要求执行");
      const restarted = await host.runLoopSubtasksBatchWithRetry({ input, target, task: revised.task, round: 14, subtasks: revised.subtasks });
      assert.equal(restarted[0]?.status, "end");
      assert.equal(createdTargets.at(-1)?.sessionId, "live-steer-session");
      assert.deepEqual((await drainingBatch).map(result => [result.subtask.id, result.skipped]), [[live.id, true], [sibling.id, true]]);
      assert.ok(!events.includes("start:queued-close"));
    } finally {
      steeredDrained.release();
      await drainingBatch;
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("classic Loop commits a missing cross-CLI config against the real pending dispatch", async context => {
  const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
  const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
  const created: CliName[] = [];
  let task = loopTask({
    updatedAt: 10,
    activeSubtaskId: "sub-1",
    activeSubtaskIds: ["sub-1"],
    modelRouting: {
      main: { model: "gpt-main" },
      subtask: { cli: "grok" },
    },
    subTasks: [{ id: "sub-1", title: "Implement", prompt: "do the work", status: "pending", updatedAt: 10 }],
  });
  const messages: string[] = [];
  context.mock.method(store, "readLoopTaskRecord", (taskId: string) => taskId === task.id ? task : null);
  const updateTask: typeof store.updateLoopTaskRecord = (taskId, patch, options) => {
    if (taskId !== task.id) return null;
    const expected = options?.expectedOrdinaryRun;
    if (expected && (expected.taskStoreFile !== task.taskStoreFile || expected.updatedAt !== task.updatedAt
      || task.status !== (expected.retainedStatus ?? "running"))) return null;
    task = store.mergeLoopTaskRecordPatch(task, patch, options);
    return task;
  };
  context.mock.method(store, "updateLoopTaskRecord", updateTask);
  const runtime = createPromptRunRuntimeHost({
    getActiveWorkspaceKey: () => task.workspaceKey,
    appendLoopMainSubChatSubtaskFinished: () => undefined,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
  } as Partial<Parameters<typeof createPromptRunRuntimeHost>[0]> as Parameters<typeof createPromptRunRuntimeHost>[0]);
  const host = createLoopOrchestrationHost({
    appendSystemMessageForLoop: (_target: PromptRunTarget, message: string) => { messages.push(message); },
    readLoopTaskRecord: () => task,
    updateLoopTaskRecord: updateTask,
    getActiveLoopSubtaskIds: runtime.getActiveLoopSubtaskIds,
    markLoopSubtaskRunFinished: runtime.markLoopSubtaskRunFinished,
    getActiveConfigIdForCli: () => null,
    createLoopSubtaskRunTarget: (cli: CliName) => {
      created.push(cli);
      return { tabId: "should-not-run", cli, sessionId: null };
    },
  } as never);
  const status = await host.runLoopSubtasksBatchWithRetry({
    input: { displayPrompt: "ship it", modelPrompt: "ship it", contextTags: [] },
    target: { tabId: "main-tab", cli: "codex", sessionId: "main-session" },
    task,
    round: 1,
    subtasks: [{ id: "sub-1", title: "Implement", prompt: "do the work", status: "pending", updatedAt: 10 }],
  });
  assert.equal(status[0]?.status, "error");
  assert.deepEqual(created, []);
  assert.equal(messages.includes("目标 CLI 没有可用配置，不能派发子任务。"), true);
  const failed = task.subTasks[0];
  assert.equal(failed?.status, "blocked");
  assert.match(failed?.executionFailure ?? "", /配置|CLI/u);
  assert.ok(typeof failed?.progressReportedAt === "number");
  assert.deepEqual(task.activeSubtaskIds, ["sub-1"]);
});

test("Loop+ attempt target uses the bound sub CLI while the main target stays unchanged", async () => {
  const fixture = createLoopPlusRuntimeFixture();
  try {
    fixture.queueMain(async (input, tabId) => {
      fixture.publish(input, tabId, {
        status: "end",
        content: JSON.stringify(withLoopPlusAcceptReviews({
          status: "dispatch",
          acceptance: { passed: false, checks: [] },
          subtasks: [{
            id: "A",
            title: "A",
            progressWeightPercent: 100,
            prompt: "Implement A without editing the parent task record or scheduler snapshot. Write scope: src/a.ts. Report only the attempt result.",
            writeFiles: ["src/a.ts"],
          }],
        })),
      });
    });
    const running = fixture.adapter.runEventDriven({
      displayPrompt: "ship it",
      modelPrompt: "ship it",
      contextTags: [],
      model: "main-model",
      loopMainModel: "main-model",
      loopSubtaskCli: "claude",
      loopSubtaskConfigId: "claude-config",
      loopSubtaskThinkingMode: "high",
    }, { schedulingMode: "event_driven" }, fixture.target);
    await waitForLoopPlus(() => fixture.createdSubtaskTargets.length === 1, "cross-cli attempt");
    assert.equal(fixture.target.cli, "codex");
    assert.equal(fixture.target.sessionId, "session");
    assert.equal(fixture.createdSubtaskTargets[0]?.cli, "claude");
    assert.notEqual(fixture.createdSubtaskTargets[0]?.tabId, fixture.target.tabId);
    const attempt = fixture.attemptCalls[0];
    assert.equal(attempt?.loopSubtaskCli, "claude");
    assert.equal(attempt?.loopSubtaskConfigId, "claude-config");
    assert.equal(attempt?.loopSubtaskModel, undefined);
    assert.equal(attempt?.taskRole, "subtask");
    assert.equal(fixture.mainCalls[0]?.taskRole, "main");
    assert.equal(fixture.mainCalls[0]?.loopSubtaskCli, "claude");
    running.catch(() => undefined);
  } finally {
    fixture.dispose();
  }
});

test("classic terminal report revalidates after a version conflict and keeps sibling progress", async context => {
  const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
  const logger = require("../../logger") as typeof import("../../logger");
  const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
  let stored = loopTask({
    updatedAt: 20,
    activeSubtaskIds: ["worker", "sibling"],
    activeSubtaskId: "worker",
    loopProgressReportAt: 10,
    subTasks: [
      { id: "worker", title: "Worker", status: "running", classicAttemptId: "attempt-current", classicAttemptPhase: "finishing",
        progressWeightPercent: 40, progressReportedAt: 11, updatedAt: 20 },
      { id: "sibling", title: "Sibling", status: "running", classicAttemptId: "sibling-attempt", updatedAt: 20 },
    ],
  });
  let injectSiblingWrite = true;
  let rejectWrites = false;
  let appendCount = 0;
  let refreshCount = 0;
  const reports: unknown[] = [];
  context.mock.method(store, "readLoopTaskRecord", (taskId: string) => taskId === stored.id ? stored : null);
  context.mock.method(store, "updateLoopTaskRecord", (taskId: string, patch: Partial<LoopTaskRecord>, options?: Parameters<typeof store.updateLoopTaskRecord>[2]) => {
    assert.equal(taskId, stored.id);
    if (injectSiblingWrite) {
      injectSiblingWrite = false;
      stored = { ...stored, updatedAt: stored.updatedAt + 1,
        subTasks: stored.subTasks.map(item => item.id === "sibling" ? { ...item, status: "completed", summary: "sibling committed" } : item) };
      return null;
    }
    if (rejectWrites || options?.expectedOrdinaryRun?.taskStoreFile !== stored.taskStoreFile
      || options?.expectedOrdinaryRun?.updatedAt !== stored.updatedAt) return null;
    stored = store.mergeLoopTaskRecordPatch(stored, patch, options);
    return stored;
  });
  context.mock.method(logger, "logError", async (event: string, data?: unknown) => { reports.push({ event, data }); });
  const runtime = createPromptRunRuntimeHost({
    getActiveWorkspaceKey: () => stored.workspaceKey,
    appendLoopMainSubChatSubtaskFinished: () => { appendCount += 1; },
    refreshOpenLoopGroupChatPanelForTask: () => { refreshCount += 1; },
  } as Partial<Parameters<typeof createPromptRunRuntimeHost>[0]> as Parameters<typeof createPromptRunRuntimeHost>[0]);
  const identity = { taskId: stored.id, subtaskId: "worker", round: 3, attemptId: "attempt-current", source: "automatic" as const };

  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "end", "worker complete", undefined, identity), "committed");
  assert.equal(stored.subTasks.find(item => item.id === "sibling")?.summary, "sibling committed");
  assert.equal(stored.subTasks.find(item => item.id === "worker")?.classicAttemptId, "attempt-current");
  assert.deepEqual(stored.activeSubtaskIds, ["sibling"]);
  const waterline = stored.subTasks.find(item => item.id === "worker")?.progressReportedAt;
  const reportCountAfterCommit = reports.length;
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "end", "duplicate", undefined, identity), "replayed");
  assert.equal(stored.subTasks.find(item => item.id === "worker")?.progressReportedAt, waterline);
  assert.equal(reports.length, reportCountAfterCommit);
  assert.equal(appendCount, 1);
  assert.equal(refreshCount, 1);

  stored = { ...stored, updatedAt: stored.updatedAt + 1, subTasks: stored.subTasks.map(item => item.id === "worker"
    ? { ...item, status: "running", classicAttemptId: "attempt-new", classicAttemptPhase: "running" } : item) };
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "end", "late", undefined, identity), "replaced");
  assert.equal(appendCount, 1);
  assert.equal(refreshCount, 1);

  stored = { ...stored, status: "stopped", runtimeInterrupted: true, userStopSource: undefined,
    updatedAt: stored.updatedAt + 1, subTasks: stored.subTasks.map(item => item.id === "worker"
      ? { ...item, status: "blocked", classicAttemptId: "resume-attempt", classicAttemptPhase: undefined } : item),
    activeSubtaskIds: ["worker", "sibling"], activeSubtaskId: "worker" };
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "end", "resumed", undefined, {
    ...identity, attemptId: "resume-attempt", source: "continuation",
  }), "committed");
  assert.equal(stored.status, "stopped");
  assert.equal(stored.subTasks.find(item => item.id === "worker")?.status, "completed");

  stored = { ...stored, status: "running", runtimeInterrupted: undefined, updatedAt: stored.updatedAt + 1,
    subTasks: stored.subTasks.map(item => item.id === "worker"
      ? { ...item, status: "pending", classicAttemptId: undefined, classicAttemptPhase: undefined, lastStartedAt: undefined } : item),
    activeSubtaskIds: ["worker", "sibling"], activeSubtaskId: "worker" };
  const launchSnapshot = stored.subTasks.find(item => item.id === "worker")!.updatedAt;
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "error", null, "session admission failed", {
    taskId: stored.id, subtaskId: "worker", round: 5, attemptId: "allocated-before-start", source: "automatic",
    expectedSubtaskUpdatedAt: launchSnapshot,
  }), "committed");
  assert.equal(stored.subTasks.find(item => item.id === "worker")?.classicAttemptId, "allocated-before-start");
  assert.equal(stored.subTasks.find(item => item.id === "worker")?.status, "blocked");

  stored = { ...stored, updatedAt: stored.updatedAt + 1, activeSubtaskId: "worker", activeSubtaskIds: ["worker"],
    subTasks: stored.subTasks.map(item => item.id === "worker"
      ? { ...item, status: "pending", classicAttemptId: "registered-before-start", classicAttemptPhase: "launching",
        executionFailure: undefined, updatedAt: stored.updatedAt + 1 } : item) };
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "error", null, "runner admission failed", {
    taskId: stored.id, subtaskId: "worker", round: 6, attemptId: "registered-before-start", source: "automatic",
  }), "committed");
  assert.equal(stored.subTasks.find(item => item.id === "worker")?.classicAttemptId, "registered-before-start");
  assert.equal(stored.subTasks.find(item => item.id === "worker")?.classicAttemptPhase, undefined);
  assert.match(stored.subTasks.find(item => item.id === "worker")?.executionFailure ?? "", /runner admission failed/u);

  stored = { ...stored, updatedAt: stored.updatedAt + 1,
    subTasks: stored.subTasks.map(item => item.id === "worker"
      ? { ...item, status: "pending", classicAttemptId: undefined, classicAttemptPhase: undefined, updatedAt: stored.updatedAt + 1 } : item) };
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "error", null, "missing config", {
    taskId: stored.id, subtaskId: "worker", round: 4, source: "preflight",
    expectedSubtaskUpdatedAt: stored.subTasks.find(item => item.id === "worker")?.updatedAt,
  }), "committed");
  assert.equal(stored.subTasks.find(item => item.id === "worker")?.executionFailure, "missing config");
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "error", null, "stale preflight", {
    taskId: stored.id, subtaskId: "worker", round: 4, source: "preflight",
  }), "replaced");
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "end", "legacy", undefined,
    undefined), "unconfirmed");
  const appendCountBeforeUnconfirmed = appendCount;
  const refreshCountBeforeUnconfirmed = refreshCount;

  stored = { ...stored, updatedAt: stored.updatedAt + 1, subTasks: stored.subTasks.map(item => item.id === "worker"
    ? { ...item, status: "running", classicAttemptId: "attempt-new", classicAttemptPhase: "running" } : item) };
  rejectWrites = true;
  const current = stored;
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "end", "uncertain", undefined,
    { ...identity, attemptId: "attempt-new" }), "unconfirmed");
  assert.equal(stored, current);
  assert.equal(appendCount, appendCountBeforeUnconfirmed);
  assert.equal(refreshCount, refreshCountBeforeUnconfirmed);
});

test("classic terminal recovery accepts only a current report after the finishing member leaves its active list", context => {
  const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
  const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
  const root = path.join(os.homedir(), "work/tmp/20261213");
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, "classic-detached-report-"));
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const reportFile = path.join(dir, "report.md");
  fs.writeFileSync(reportFile, "# 子任务沟通文件\n## 执行报告\n\n### 完成情况\n当前 attempt 的实际工作已经完成。\n## 待主任务确认\n- 当前状态：无\n");
  const startedAt = fs.statSync(reportFile).mtimeMs - 1;
  let stored = loopTask({ updatedAt: 20, activeSubtaskId: null, activeSubtaskIds: [],
    subTasks: [{ id: "worker", title: "Worker", status: "running", classicAttemptId: "attempt-current",
      classicAttemptPhase: "finishing", communicationFile: reportFile, lastStartedAt: startedAt, updatedAt: 20 }] });
  let notifications = 0;
  context.mock.method(store, "readLoopTaskRecord", (taskId: string) => taskId === stored.id ? stored : null);
  context.mock.method(store, "updateLoopTaskRecord", (taskId: string, patch: Partial<LoopTaskRecord>, options?: Parameters<typeof store.updateLoopTaskRecord>[2]) => {
    if (taskId !== stored.id || options?.expectedOrdinaryRun?.updatedAt !== stored.updatedAt) return null;
    stored = store.mergeLoopTaskRecordPatch(stored, { ...patch, updatedAt: stored.updatedAt + 1 }, options);
    return stored;
  });
  const runtime = createPromptRunRuntimeHost({
    getActiveWorkspaceKey: () => stored.workspaceKey,
    appendLoopMainSubChatSubtaskFinished: () => { notifications++; },
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
  } as Partial<Parameters<typeof createPromptRunRuntimeHost>[0]> as Parameters<typeof createPromptRunRuntimeHost>[0]);
  const identity = { taskId: stored.id, subtaskId: "worker", round: 3, attemptId: "attempt-current", source: "automatic" as const };

  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "end", "completed", undefined, identity), "committed");
  assert.equal(stored.subTasks[0]?.status, "completed");
  assert.deepEqual(stored.activeSubtaskIds, []);
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "end", "duplicate", undefined, identity), "replayed");
  assert.equal(notifications, 1);

  stored = { ...stored, updatedAt: stored.updatedAt + 1, subTasks: stored.subTasks.map(item => ({
    ...item, status: "running", classicAttemptId: "attempt-without-report", classicAttemptPhase: "finishing",
    communicationFile: path.join(dir, "missing.md"), lastStartedAt: startedAt,
  })) };
  assert.equal(runtime.markLoopSubtaskRunFinished(stored.id, "worker", "end", "must resume", undefined, {
    ...identity, attemptId: "attempt-without-report",
  }), "replaced");
  assert.equal(stored.subTasks[0]?.status, "running");
  assert.equal(notifications, 1);
});

for (const attemptId of ["attempt-old", undefined]) {
  test(`manual continuation with ${attemptId ? "a UUID" : "a legacy receipt"} rechecks its member after asynchronous tab cleanup`, async context => {
    const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
    const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
    let stored = loopTask({
      currentRound: attemptId ? 8 : 3,
      updatedAt: 20,
      activeSubtaskId: "worker",
      activeSubtaskIds: ["worker"],
      sessionId: "parent-session",
      subTasks: [{ id: "worker", title: "Worker", status: "running", classicAttemptId: attemptId,
        classicAttemptPhase: attemptId ? "finishing" : undefined, updatedAt: 20 }],
    });
    const parentTab = { id: "main-tab", cli: "codex" as const, sessionId: "parent-session", sessionIdByCli: {}, createdAt: 1 };
    const childTab = { id: "child-tab", cli: "codex" as const, sessionId: "child-session", sessionIdByCli: { codex: "child-session" }, createdAt: 2 };
    let finishClose!: () => void;
    let closeStarted!: () => void;
    const closeStartedPromise = new Promise<void>(resolve => { closeStarted = resolve; });
    const closePromise = new Promise<void>(resolve => { finishClose = resolve; });
    let mainWakes = 0;
    let reports = 0;
    let refreshes = 0;
    let closes = 0;
    let receiptAttemptId = attemptId;
    let receiptSessionId = "child-session";
    let childRunning = false;
    const handoffs: unknown[][] = [];
    context.mock.method(store, "readLoopTaskRecord", (taskId: string) => taskId === stored.id ? stored : null);
    context.mock.method(store, "updateLoopTaskRecord", (taskId: string, patch: Partial<LoopTaskRecord>, options?: Parameters<typeof store.updateLoopTaskRecord>[2]) => {
      if (taskId !== stored.id) return null;
      const expected = options?.expectedOrdinaryRun;
      if (expected && (expected.taskStoreFile !== stored.taskStoreFile || expected.updatedAt !== stored.updatedAt
        || stored.status !== (expected.retainedStatus ?? "running"))) return null;
      stored = store.mergeLoopTaskRecordPatch(stored, patch, options);
      return stored;
    });
    const host = createPromptRunRuntimeHost({
      getActiveWorkspaceKey: () => stored.workspaceKey,
      getConversationTabById: (id: string) => id === childTab.id ? childTab : id === parentTab.id ? parentTab : null,
      getConversationTabs: () => [parentTab, childTab],
      createConversationTabId: () => "unused-tab",
      persistConversationTabsToWorkspaceSettings: () => undefined,
      postPanelState: async () => undefined,
      loadSessionMessages: () => [{ id: "child-message", role: "assistant", content: "done", taskRole: "subtask",
        loopTaskId: stored.id, loopRound: 3, loopSubtaskId: "worker", loopAttemptId: attemptId }],
      persistMessagesForTab: () => undefined,
      getPendingSessionDraft: () => ({ messages: [] }),
      resolveLoopTaskSessionId: (target: PromptRunTarget) => target.sessionId ?? null,
      readTaskStore: () => ({ runs: [{ id: "run", cli: "codex", sessionId: receiptSessionId, prompt: "done", startedAt: 10,
        endedAt: 30, durationMs: 20, status: "end", taskRole: "subtask", loopTaskId: stored.id, loopRound: 3,
        loopSubtaskId: "worker", loopAttemptId: receiptAttemptId }] }),
      updatePendingSessionDraft: () => undefined,
      appendLoopMainSubChatSubtaskFinished: () => { reports += 1; },
      appendLoopMainSubChatMainDecision: () => undefined,
      buildLoopGroupChatMessageAction: () => ({ type: "openLoopGroupChat", taskId: stored.id }),
      runLoopPrompt: async () => { mainWakes += 1; },
      isTabRunActive: () => childRunning,
      refreshOpenLoopGroupChatPanelForTask: () => { refreshes += 1; },
      resolveConversationTabLoopContext: () => ({}),
      isLoopTaskBlockedByMainAiFailureLimit: () => false,
      closeConversationTabAndRefreshPanel: async () => undefined,
      prepareSubtaskTabClose: () => async () => { closes += 1; closeStarted(); await closePromise; },
      resumeWaitingClassicBatch: (...args: unknown[]) => { handoffs.push(args); return true; },
    } as unknown as Parameters<typeof createPromptRunRuntimeHost>[0]);

    const finish = () => host.maybeWakeLoopMainAfterSubtaskContinuation({
      taskId: stored.id, subtaskId: "worker", round: 3, attemptId,
    }, { tabId: "child-tab", previousRunEndedAt: 5 });
    if (!attemptId) {
      const initial = stored;
      receiptAttemptId = "modern-receipt";
      await finish();
      assert.deepEqual(stored, initial);
      receiptAttemptId = undefined;
      stored = { ...initial, subTasks: initial.subTasks.map(item => ({ ...item, classicAttemptId: "modern-member" })) };
      const modernMember = stored;
      await finish();
      assert.deepEqual(stored, modernMember);
      stored = initial;
      receiptSessionId = "other-session";
      await finish();
      assert.deepEqual(stored, initial);
      receiptSessionId = "child-session";
      childRunning = true;
      await finish();
      assert.deepEqual(stored, initial);
      childRunning = false;
      for (const patch of [
        { currentRound: 4 },
        { status: "stopped", userStopSource: "group-chat" },
        { pendingClarification: { interactionId: "ask", title: "澄清", instruction: "补充", formFields: [], submitLabel: "提交", cancelLabel: "取消" } },
        { mainAiFailureCount: 5 },
      ] satisfies Partial<LoopTaskRecord>[]) {
        const ineligible = { ...initial, ...patch };
        stored = ineligible;
        await finish();
        assert.deepEqual(stored, ineligible);
      }
      assert.deepEqual([reports, refreshes, closes, handoffs.length, mainWakes], [0, 0, 0, 0, 0]);
      stored = initial;
    }
    const continuation = finish();
    await closeStartedPromise;
    assert.equal(stored.subTasks[0]?.status, "completed");
    const committed = stored;
    await finish();
    assert.deepEqual(stored, committed);
    stored = { ...stored, updatedAt: stored.updatedAt + 1, activeSubtaskId: null, activeSubtaskIds: [],
      subTasks: stored.subTasks.map(item => ({ ...item, classicAttemptId: attemptId ? "attempt-new" : undefined,
        updatedAt: (item.updatedAt ?? 0) + 1 })) };
    const replacement = stored;
    finishClose();
    await continuation;
    assert.deepEqual(stored, replacement);
    assert.deepEqual([reports, refreshes, closes, handoffs.length, mainWakes], [1, 1, 1, 0, 0]);

    stored = { ...stored, activeSubtaskId: "worker", activeSubtaskIds: ["worker", "sibling"],
      subTasks: [{ ...stored.subTasks[0], status: "running", classicAttemptId: attemptId },
        { id: "sibling", title: "Sibling", status: "running" }] };
    await finish();
    assert.deepEqual(handoffs, [attemptId
      ? [stored.id, "worker", attemptId]
      : [stored.id, "worker", undefined, { round: 3, updatedAt: stored.subTasks[0]?.updatedAt }]]);
    const handedOff = stored;
    if (!attemptId) {
      await finish();
      assert.deepEqual(stored, handedOff);
      assert.deepEqual([reports, refreshes, closes, handoffs.length, mainWakes], [2, 2, 2, 1, 0]);
    }
  });
}

for (const attemptId of ["alpha-attempt", undefined]) {
  for (const keepChildTab of [false, true]) {
    for (const hasController of [false, true]) {
      const label = [attemptId ? "UUID" : "legacy", keepChildTab ? "retained tab" : "removed tab",
        hasController ? "controller takes first handoff" : "no controller"].join(", ");
      test(`classic manual continuation ignores serial replay (${label})`, async context => {
        const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
        const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
        let stored = loopTask({
          activeSubtaskId: "alpha",
          activeSubtaskIds: ["alpha"],
          subTasks: [
            { id: "alpha", title: "Alpha", status: "running", classicAttemptId: attemptId, updatedAt: 10 },
            { id: "beta", title: "Beta", status: "completed", progressReportedAt: 9 },
          ],
        });
        const mainTab = { id: "main-tab", cli: "codex" as const, sessionId: "main-session", sessionIdByCli: { codex: "main-session" }, createdAt: 1 };
        const childTab = { id: "alpha-tab", cli: "codex" as const, sessionId: "alpha-session", sessionIdByCli: { codex: "alpha-session" }, createdAt: 2 };
        let tabs = [mainTab, childTab];
        const reports: string[] = [];
        const closes: string[] = [];
        const handoffs: string[] = [];
        const wakes: string[] = [];
        const receipt = { id: "alpha-run", cli: childTab.cli, sessionId: childTab.sessionId, prompt: "继续", startedAt: 20,
          endedAt: 30, durationMs: 10, status: "end" as const, taskRole: "subtask" as const, loopTaskId: stored.id,
          loopRound: 1, loopSubtaskId: "alpha", loopAttemptId: attemptId };
        context.mock.method(store, "readLoopTaskRecord", (taskId: string) => taskId === stored.id ? stored : null);
        context.mock.method(store, "updateLoopTaskRecord", (taskId: string, patch: Partial<LoopTaskRecord>, options?: Parameters<typeof store.updateLoopTaskRecord>[2]) => {
          assert.equal(taskId, stored.id);
          assert.equal(options?.expectedOrdinaryRun?.updatedAt, stored.updatedAt);
          stored = store.mergeLoopTaskRecordPatch(stored, patch, options);
          return stored;
        });
        const host = createPromptRunRuntimeHost({
          getActiveWorkspaceKey: () => stored.workspaceKey,
          getConversationTabs: () => tabs,
          getConversationTabById: id => tabs.find(tab => tab.id === id) ?? null,
          createConversationTabId: () => "restored-main",
          persistConversationTabsToWorkspaceSettings: () => undefined,
          postPanelState: async () => undefined,
          loadSessionMessages: (_cli, sessionId) => sessionId === childTab.sessionId
            ? [{ ...receipt, role: "assistant", content: "done" }] : [],
          persistMessagesForTab: () => undefined,
          getPendingSessionDraft: () => ({ messages: [] }),
          updatePendingSessionDraft: () => undefined,
          sendPanelMessage: () => undefined,
          createMessageId: () => "resume-notice",
          readTaskStore: () => ({ runs: [receipt] }),
          writeTaskStore: () => undefined,
          appendLoopMainSubChatMainDecision: () => undefined,
          buildLoopGroupChatMessageAction: () => ({ type: "openLoopGroupChat", taskId: stored.id }),
          runLoopPrompt: async (_input, options) => { wakes.push(options?.resumeTaskId ?? ""); },
          isTabRunActive: () => false,
          refreshOpenLoopGroupChatPanelForTask: () => undefined,
          resolveConversationTabLoopContext: tab => tab.id === mainTab.id ? { taskRole: "main", loopTaskId: stored.id } : {},
          resolveLoopTaskSessionId: target => target.sessionId,
          isLoopTaskBlockedByMainAiFailureLimit: () => false,
          appendLoopMainSubChatSubtaskFinished: (_task, member) => { reports.push(member.id); },
          closeConversationTabAndRefreshPanel: async tabId => {
            closes.push(tabId);
            if (!keepChildTab) tabs = tabs.filter(tab => tab.id !== tabId);
          },
          ...(hasController ? { resumeWaitingClassicBatch: (_taskId, subtaskId) => handoffs.push(subtaskId) === 1 } : {}),
        });

        const finish = () => host.maybeWakeLoopMainAfterSubtaskContinuation({
          taskId: stored.id, subtaskId: "alpha", round: 1, attemptId,
        }, { tabId: childTab.id, previousRunEndedAt: 0 });
        await finish();
        const committed = stored;
        const reportAt = committed.subTasks[0]?.progressReportedAt;
        assert.ok(reportAt);
        assert.deepEqual(committed.activeSubtaskIds, []);
        assert.deepEqual([reports.length, closes.length, handoffs.length, wakes.length],
          [1, 1, hasController ? 1 : 0, hasController ? 0 : 1]);

        await finish();
        assert.deepEqual(stored, committed);
        assert.equal(stored.subTasks[0]?.progressReportedAt, reportAt);
        assert.deepEqual({ reports, closes, handoffs, wakes }, {
          reports: ["alpha"],
          closes: [childTab.id],
          handoffs: hasController ? ["alpha"] : [],
          wakes: hasController ? [] : [stored.id],
        });
      });
    }
  }
}
