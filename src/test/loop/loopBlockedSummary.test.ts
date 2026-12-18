import test = require("node:test");
import assert = require("node:assert/strict");
import * as os from "os";
import * as path from "path";
import {
  buildLoopBlockedPauseText,
  LOOP_BLOCKED_SUMMARY_EXAMPLE,
  LOOP_BLOCKED_SUMMARY_INSTRUCTION,
  normalizeLoopBlockedSummary,
} from "../../loopBlockedSummary";
import { buildLoopGroupChatFinalStatusSection } from "../../loopFinalSummary";
import { LOOP_MAIN_AI_FAILURE_LIMIT } from "../../loopMainFailure";
import { buildLoopPlusProtocolPauseSummary } from "../../loopPlusProtocolRepair";
import type { LoopTaskRecord } from "../../loopTaskStore";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { buildLoopTaskNeedsReviewText } = require("../../panelStateBuilder") as typeof import("../../panelStateBuilder");

const impossibleSummary = [
  "### 当前结论",
  "按当前要求无法完成。",
  "### 阻塞原因与未完成事项",
  "要求从未启用且没有备份的审计记录恢复历史事件，现有数据不包含这些事件，无法验证或还原。",
  "### 可行替代方案",
  "无法交付真实的历史事件；可调整范围，为未来事件启用审计记录，但不能补造历史数据。",
].join("\n");

function pausedTask(summary?: string, schedulingMode: LoopTaskRecord["schedulingMode"] = "classic"): LoopTaskRecord {
  return {
    id: "blocked-task", cli: "codex", workspaceKey: "workspace", rootPrompt: "完成任务",
    status: "needs-review", schedulingMode, createdAt: 1, updatedAt: 2, maxRounds: 6, currentRound: 1,
    taskStoreFile: path.join(os.tmpdir(), "blocked-task.json"), communicationDir: os.tmpdir(),
    mainCommunicationFile: path.join(os.tmpdir(), "main-task.md"), subTasks: [], rounds: [],
    finalSummary: summary, completionRoundSummaries: [], completionRequirementCoverage: [],
  };
}

test("shared blocked instructions require only essential actions and prefer one", () => {
  assert.match(LOOP_BLOCKED_SUMMARY_INSTRUCTION, /只列不做就无法继续的事项，一条能说清就只写一条/);
  assert.match(LOOP_BLOCKED_SUMMARY_INSTRUCTION, /不要把备选方案、建议性优化、常规验证或续跑后可做的工作写成前置条件/);
});

test("both modes show the actual blocker and a single concise recovery prerequisite", () => {
  for (const schedulingMode of [undefined, "classic", "event_driven"] as const) {
    const text = buildLoopBlockedPauseText({ schedulingMode, finalSummary: LOOP_BLOCKED_SUMMARY_EXAMPLE });
    assert.ok(text.startsWith(`${schedulingMode === "event_driven" ? "Loop+" : "Loop"} 已熔断`));
    assert.match(text, /外部前置条件尚未满足/);
    assert.match(text, /### 熔断原因与未完成事项/);
    assert.ok(text.includes(LOOP_BLOCKED_SUMMARY_EXAMPLE));
    assert.match(text, /### 继续前需要解决的事项\n接口负责人：确认接口必填请求字段。\n\n### 恢复条件/);
    assert.match(text, /仅点击继续不会解决触发熔断的问题/);
  }
});

test("evidence-backed impossibility never receives a misleading retry or continue footer", () => {
  for (const schedulingMode of ["classic", "event_driven"] as const) {
    const text = buildLoopBlockedPauseText({ schedulingMode, finalSummary: impossibleSummary });
    assert.ok(text.endsWith(impossibleSummary));
    assert.doesNotMatch(text, /继续执行|补充上述所需证据|### 如何继续/);
  }
});

test("missing summaries explain the uncertainty without inventing a cause or asking users to diagnose it", () => {
  for (const summary of [undefined, null, "", " \n "]) {
    const text = normalizeLoopBlockedSummary(summary);
    assert.match(text, /无法判断问题能否恢复/);
    assert.match(text, /未提供具体熔断原因/);
    assert.ok(text.endsWith("### 继续前需要解决的事项\n请用“向主模型提问”确认卡点和继续所需的条件。"));
  }
  assert.equal(normalizeLoopBlockedSummary("  接口返回 403，联调权限不足。\n"), "接口返回 403，联调权限不足。");
});

test("classic review bubbles include the supplied reason rather than only a task id and record path", () => {
  const task = pausedTask(LOOP_BLOCKED_SUMMARY_EXAMPLE);
  const text = buildLoopTaskNeedsReviewText(task, () => false);
  assert.ok(text.includes(LOOP_BLOCKED_SUMMARY_EXAMPLE));
  assert.ok(text.includes(task.taskStoreFile));
  assert.match(text, /Loop 任务：blocked-task/);
  assert.doesNotMatch(text, /AI 调用已连续失败/);

  const failed = buildLoopTaskNeedsReviewText({ ...task, mainAiFailureCount: 3 }, () => true);
  assert.ok(failed.includes(`主任务 AI 调用已连续失败 3/${LOOP_MAIN_AI_FAILURE_LIMIT} 次`));
  assert.match(buildLoopTaskNeedsReviewText(pausedTask(" "), () => false), /未提供具体熔断原因/);
  assert.doesNotMatch(buildLoopTaskNeedsReviewText(pausedTask(impossibleSummary), () => false), /继续执行/);
});

test("group interruption summaries preserve impossibility and avoid promising continuation", () => {
  const section = buildLoopGroupChatFinalStatusSection(pausedTask(impossibleSummary));
  assert.equal(section?.terminalStatus, "interrupted");
  const businessBlock = buildLoopGroupChatFinalStatusSection(pausedTask(LOOP_BLOCKED_SUMMARY_EXAMPLE));
  assert.match(businessBlock?.body ?? "", /外部前置条件尚未满足/);
  assert.ok(section?.body.includes(impossibleSummary));
  assert.doesNotMatch(section?.body ?? "", /需要人工复核或继续|继续执行/);
  const missing = buildLoopGroupChatFinalStatusSection(pausedTask());
  assert.match(missing?.body ?? "", /未提供具体熔断原因/);
});

test("两种模式显示实际核查后的外部等待原因和恢复条件", () => {
  for (const schedulingMode of ["classic", "event_driven"] as const) {
    const task: LoopTaskRecord = {
      ...pausedTask(LOOP_BLOCKED_SUMMARY_EXAMPLE, schedulingMode),
      loopExternalPrerequisite: { kind: "external_input", check: "查询目标接口契约。", observed: "仍无必填字段定义。" },
    };
    const text = buildLoopBlockedPauseText(task);
    assert.match(text, /因外部前置条件暂停/);
    assert.match(text, /本次前置条件核查/);
    const section = buildLoopGroupChatFinalStatusSection(task);
    assert.match(section?.body ?? "", /当前交付受外部前置条件限制/);
    assert.match(section?.body ?? "", /恢复条件/);
    assert.doesNotMatch(section?.body ?? "", /十分钟巡检/);
    assert.doesNotMatch(buildLoopGroupChatFinalStatusSection({ ...task, finalSummary: impossibleSummary })?.body ?? "", /继续执行/);
  }
});

test("legacy main failure pauses rebuild the actual error for group and chat instead of a generic summary", () => {
  const task = { ...pausedTask("过期业务摘要"), mainAiFailureCount: 5, mainAiFailureLimitReached: true,
    mainAiLastFailureMessage: "Codex 会话交接失败：等待会话关闭确认超时。" };
  for (const text of [buildLoopBlockedPauseText(task), buildLoopTaskNeedsReviewText(task, () => true),
    buildLoopGroupChatFinalStatusSection(task)?.body ?? ""]) {
    assert.match(text, /5\/5/);
    assert.match(text, /等待会话关闭确认超时/);
    assert.match(text, /不等于模型服务故障/);
    assert.doesNotMatch(text, /过期业务摘要|未提供具体熔断原因|子任务多次|已熔断/);
  }
  const group = buildLoopGroupChatFinalStatusSection({ ...task, schedulingMode: "event_driven", currentRound: 0 });
  assert.match(group?.body ?? "", /Loop\+ 事件驱动/);
  assert.doesNotMatch(group?.body ?? "", /当前主任务轮次：0/);

  const protocol = { ...pausedTask(buildLoopPlusProtocolPauseSummary("缺少验收结果", "continuation-rejected"), "event_driven") };
  const protocolGroup = buildLoopGroupChatFinalStatusSection(protocol);
  assert.match(protocolGroup?.body ?? "", /缺少验收结果/);
  assert.doesNotMatch(protocolGroup?.body ?? "", /子任务多次|已熔断/);
  const invalidClassicDecision = buildLoopBlockedPauseText({ finalSummary: "Main task did not return a valid loop decision JSON." });
  assert.match(invalidClassicDecision, /已暂停/);
  assert.doesNotMatch(invalidClassicDecision, /子任务多次|已熔断/);
});
