import test = require("node:test");
import assert = require("node:assert/strict");
import * as path from "node:path";
import { installVscodeMock } from "../vscodeMock";
import { configurePromptRuleIndex } from "../../promptRuleIndex";
import { buildLoopPlusMainModelPrompt, buildLoopPlusSubtaskModelPrompt, type LoopPlusMainPromptContext } from "../../extensionHost/loopPlusPromptBuilders";
import type { LoopPlusReviewItem } from "../../loopPlusScheduler";

installVscodeMock();
const { buildThinkingPrompt } = require("../../promptRuntime") as typeof import("../../promptRuntime");
const root = path.resolve(__dirname, "../../..");
const review: LoopPlusReviewItem = { eventId: "event-a", attemptId: "attempt-one", subtaskId: "member-a", outcome: "completed", detail: "报告已提交" };

function context(overrides: Partial<LoopPlusMainPromptContext> = {}): LoopPlusMainPromptContext {
  return { taskId: "parent", rootPrompt: "核对交付和补充需求", kind: "initial", taskStoreFile: "任务 记录.json",
    mainCommunicationFile: "main.md", supplementalRequirements: ["用户补充原文"], maxConcurrency: 6, currentEventId: null,
    decisionHelperScriptPath: path.join(root, "dist/loopPlusDecisionHelper.js"),
    view: { seq: 1, wake: true, wakeSeq: 1, phase: "idle", userMessageQueue: [], running: [], pending: [],
      currentReview: null, reviewQueue: [], visibleReviewCount: 0, canComplete: true, blockers: [] }, ...overrides };
}

function helpers(prompt: string) {
  return JSON.parse(prompt.split("LOOP_PLUS_DECISION_HELPER_CONTEXT\n```json\n")[1].split("\n```")[0]);
}

function rules(prompt: string): string {
  return prompt.split("\nRules:\n")[1].split("\nDecision helper:\n")[0];
}

test.afterEach(() => { configurePromptRuleIndex(root, "full"); });

test("初轮和纯报告保留冻结契约并满足字符预算", () => {
  const report = context({ kind: "continue", reportOnly: true, reportEventIds: ["r2", "r1"], reportQueue: [review] });
  for (const [input, budget] of [[context(), 4000], [report, 1000]] as const) {
    configurePromptRuleIndex(root, "full");
    const full = buildLoopPlusMainModelPrompt(input);
    assert.equal(configurePromptRuleIndex(root, "indexed"), true);
    const indexed = buildLoopPlusMainModelPrompt(input);
    assert.deepEqual(helpers(indexed), helpers(full));
    assert.match(indexed, /最后一个 }，保留所有闭合符/);
    assert.ok(rules(indexed).length < budget);
    assert.ok(indexed.length < full.length / 3);
    assert.match(indexed, /用户补充原文/);
    assert.doesNotMatch(indexed, /LOOP_PLUS_PROTOCOL_EXAMPLE/);
    assert.doesNotMatch(indexed, /(?:department\/|examples\/coordination\.md)/);
    if (input.reportOnly) {
      assert.deepEqual(helpers(indexed).statuses, ["wait"]);
      assert.deepEqual(helpers(indexed).reportEventIds, ["r2", "r1"]);
      assert.doesNotMatch(indexed, /loop-plus\/(review|repair|dispatch)\.md/);
      assert.match(indexed, /即使无运行项/);
    }
  }
});

test("各提示模式的 Loop+ 主任务都能读到待验收积压时暂停和恢复新派发的规则", () => {
  for (const mode of ["indexed", "inline", "full"] as const) {
    configurePromptRuleIndex(root, mode);
    const prompt = buildLoopPlusMainModelPrompt(context());
    assert.match(rules(prompt), /待验收总数超过 20 个时，暂停派发新子任务/);
    assert.match(rules(prompt), /降到 5 个或更少时，才恢复正常派发/);
  }
});

test("混合验收、验收前窗口和新消息使用相同冻结输入", () => {
  const failed: LoopPlusReviewItem = { eventId: "event-b", attemptId: "attempt-two", subtaskId: "member-b", outcome: "failed", detail: "验证未通过" };
  const input = context({ kind: "review", currentEventId: review.eventId, acceptanceEventIds: [review.eventId, failed.eventId],
    pendingUserMessages: ["新需求"], acceptancePlan: { id: "custom", name: "自定义", systemDefault: false, checks: ["other"], otherText: "必须逐项核对交接负责人" },
    view: { ...context().view, currentReview: review, reviewQueue: [failed], visibleReviewCount: 2, userMessageQueue: ["新需求"] } });
  configurePromptRuleIndex(root, "indexed");
  for (const open of [false, true]) {
    const prompt = buildLoopPlusMainModelPrompt({ ...input, allowDispatchBeforeReview: open });
    const frozen = helpers(prompt);
    assert.equal(frozen.statuses.includes("dispatch"), open);
    assert.deepEqual(frozen.reviews.map((item: { eventId: string }) => item.eventId), ["event-a", "event-b"]);
    for (const id of ["review", "repair"]) assert.ok(prompt.includes(`必读 loop-plus/${id}.md`));
    assert.match(prompt, /独立交付用 independentSubtaskIds/);
    assert.match(prompt, /全撤销省略 acceptance 和 acceptancePlanResults/);
    assert.match(prompt, /inapplicable baseline check, set passed=true and cite the scope evidence/);
    assert.match(prompt, /failed or unverified applicable check is passed=false/);
    assert.match(prompt, /必须逐项核对交接负责人/);
    assert.ok(rules(prompt).length < 8000);
  }
  const retry = buildLoopPlusMainModelPrompt({ ...input, inlineRules: true });
  assert.match(retry, /批内其他事件的不适用不能抵消失败/);
  assert.ok(retry.includes("LOOP_PLUS_PROTOCOL_EXAMPLE accept"));
  assert.ok(!retry.includes("RULES_UNREADABLE:"));
  assert.deepEqual(helpers(retry), helpers(buildLoopPlusMainModelPrompt(input)));
  const success = buildLoopPlusMainModelPrompt({ ...input, acceptanceEventIds: [review.eventId] });
  assert.match(success, /按需 loop-plus\/repair.md/);
});

test("局部直办和整个任务收尾分别受当前快照约束", () => {
  configurePromptRuleIndex(root, "inline");
  const snapshot = context();
  const prompt = buildLoopPlusMainModelPrompt({ ...snapshot, supplementalRequirements: ["修正一个已知错字"],
    view: { ...snapshot.view, phase: "waiting", canComplete: false, blockers: ["running"], running: [
      { subtaskId: "existing", attemptId: "existing-attempt", state: "running", writeFiles: ["api.ts"], title: "实现接口", conflictGroup: null },
    ] } });
  assert.ok(!helpers(prompt).statuses.includes("completed"));
  assert.match(prompt, /独立小事直办后，仍有其它工作时按当前状态派发、等待或验收/u);
  assert.match(prompt, /其余实现、验证及有实质风险的事项派发/u);
});

test("两种主提示与决策助手将中断项交给主任务处置，满槽也能接替", () => {
  const running = ["live", "interrupted"].map(subtaskId => ({ subtaskId, attemptId: `${subtaskId}-1`, state: "running" as const,
    title: subtaskId, writeFiles: [], conflictGroup: null }));
  const input = context({ maxConcurrency: 2, interruptedSubtaskIds: ["interrupted"],
    view: { ...context().view, running, phase: "waiting", canComplete: false, blockers: ["running"] } });
  for (const mode of ["indexed", "full"] as const) {
    configurePromptRuleIndex(root, mode);
    const prompt = buildLoopPlusMainModelPrompt(input);
    const { statuses } = helpers(prompt);
    assert.ok(statuses.includes("steer") && statuses.includes("dispatch"));
    assert.ok(!statuses.includes("wait") && !statuses.includes("completed"));
    assert.match(prompt, /主任务须主动处置的异常/);
    assert.match(prompt, /中断待处置 \[\{"subtaskId":"interrupted","attemptId":"interrupted-1"\}\]/);
    assert.doesNotMatch(prompt, /- interrupted attempt=interrupted-1 state=running/);
    if (mode === "indexed") assert.match(prompt, /必读 loop-plus\/controls.md/);
    else assert.match(prompt, /Still running count: 1/);
    const reportOnly = buildLoopPlusMainModelPrompt({ ...input, reportOnly: true, reportEventIds: ["report-1"] });
    assert.deepEqual(helpers(reportOnly).statuses, ["wait"]);
  }
});

test("Vibe 和 Loop+ 执行保留普通规则，不选择已移除的部门规则", () => {
  assert.equal(configurePromptRuleIndex(root, "indexed"), true);
  const chat = buildThinkingPrompt("codex", "off", "如何运行？", { includeHumanInteractionInstruction: true });
  assert.match(chat, /vibe\/interaction\.md/);
  assert.match(chat, /Tasklist:/);
  assert.match(chat, /\[final_answer\]/);
  const bare = buildThinkingPrompt("claude", "off", "test", { includeTaskListInstruction: false });
  assert.doesNotMatch(bare, /vibe\/interaction|vibe\/progress/);

  const main = buildLoopPlusMainModelPrompt(context());
  assert.match(main, /按需 loop-plus\/dispatch\.md/);
  assert.doesNotMatch(main, /department\/|examples\/coordination\.md/);

  const subtask = { title: "调查", prompt: "核对交付" };
  const communicationFile = "report.md";
  const worker = buildLoopPlusSubtaskModelPrompt({ subtask, communicationFile, loopSubtaskMode: "fullstack" });
  assert.match(worker, /必读 loop-plus\/attempt\.md/);
  assert.match(worker, /fullstack sub-model/);
  assert.match(worker, /按需 topics\/git-delivery\.md/);
  assert.match(worker, /按需 topics\/ui-handoff\.md/);
  assert.doesNotMatch(worker, /department\/|examples\/coordination\.md/);

  const reader = buildLoopPlusSubtaskModelPrompt({ subtask: { ...subtask, taskType: "general" }, communicationFile });
  for (const prompt of [worker, reader]) {
    assert.match(prompt, /Attempt report file: report\.md/);
    assert.match(prompt, /最终回复简述本次结论/);
    assert.doesNotMatch(prompt, /sha-?256|十六进制摘要/iu);
  }
  assert.match(reader, /必读 loop-plus\/attempt\.md/);
  assert.match(reader, /\(read only\)/);
  assert.doesNotMatch(reader, /department\/|examples\/coordination\.md|topics\/git-delivery\.md|topics\/ui-handoff\.md/);
  const wrapped = buildThinkingPrompt("codex", "off", reader, { includeFinalAnswerInstruction: false });
  assert.equal(wrapped.match(/规则索引 /g)?.length, 1);
});

test("普通 Loop+ 执行内联正文；安装缺件时主任务回退完整协议", () => {
  assert.equal(configurePromptRuleIndex(root, "inline"), true);
  const inline = buildLoopPlusSubtaskModelPrompt({ subtask: { title: "调查", prompt: "核对交付" }, communicationFile: "report.md" });
  assert.match(inline, /正常入口实际启动/);
  assert.match(inline, /最终回复简述本次结论/);
  assert.doesNotMatch(inline, /sha-?256|十六进制摘要/iu);
  assert.doesNotMatch(inline, /规则根目录/);

  assert.equal(configurePromptRuleIndex(path.join(root, "dist", "prompt-rule-version.json"), "indexed"), false);
  const fallback = buildLoopPlusMainModelPrompt(context());
  assert.match(fallback, /Valid protocol examples follow/);
  assert.doesNotMatch(fallback, /RULES_UNREADABLE:/);
});
