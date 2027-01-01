import test = require("node:test");
import assert = require("node:assert/strict");
import * as path from "node:path";
import { installVscodeMock } from "../vscodeMock";
import { SVG_SUMMARY_PROMPT_INSTRUCTION } from "../../finalAnswerProtocol";
import { configurePromptRuleIndex, promptRuleSupplement } from "../../promptRuleIndex";
import { buildLoopPlusMainModelPrompt, buildLoopPlusSubtaskModelPrompt, type LoopPlusMainPromptContext } from "../../extensionHost/loopPlusPromptBuilders";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler, type LoopPlusReviewItem, type LoopPlusSchedulerView } from "../../loopPlusScheduler";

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

test("单次发送的委派直接附规则正文，普通 Grok 仍使用索引和任务工具", () => {
  assert.ok(configurePromptRuleIndex(root, "indexed"));
  const parent = buildThinkingPrompt("grok", "high", "普通问题");
  assert.match(parent, /必读 vibe\/delegation\.md/);
  assert.match(parent, /RULES_UNREADABLE:[a-f0-9]{16}/);
  assert.match(parent, /todo_write/);
  for (const cli of ["grok", "pi"] as const) {
    const prompt = buildThinkingPrompt(cli, "high", "核对天气样本", { vibeChild: true });
    assert.match(prompt, /核对天气样本/);
    assert.match(prompt, /修改界面时核对信息层级/);
    assert.doesNotMatch(prompt, /RULES_UNREADABLE|规则根目录|todo_write/);
  }
  assert.equal(buildThinkingPrompt("grok", "high", "普通问题"), parent);
});

test("普通 Vibe 主回合内联禁止推断委派授权的规则", () => {
  assert.ok(configurePromptRuleIndex(root, "inline"));
  const prompt = buildThinkingPrompt("codex", "medium", "修复一个普通问题");
  assert.match(prompt, /普通 Vibe 默认直接处理用户当前请求/u);
  assert.match(prompt, /查询选项本身不授权创建子任务/u);
  assert.match(prompt, /任务复杂、需要调查或验证.*都不构成本轮授权/u);
  assert.match(prompt, /没有明确请求时，不调用任何 Vibe 委派工具/u);
});

test("索引在读取正文前就提示配图条件，内联和补发与完整模式使用相同的 SVG 规则", () => {
  for (const mode of ["indexed", "inline"] as const) {
    assert.ok(configurePromptRuleIndex(root, mode));
    const chat = buildThinkingPrompt("codex", "medium", "调整筛选栏");
    const main = buildLoopPlusMainModelPrompt(context());
    for (const prompt of [chat, main]) {
      assert.match(prompt, /topics\/summary-svg\.md — .*前端任务直接用 SVG.*图比文字更清楚时主动用 SVG.*svg 代码围栏.*纯文字/u);
      const marker = prompt.match(/RULES_UNREADABLE:[a-f0-9]{16}/)?.[0];
      const expanded = mode === "inline" ? prompt : promptRuleSupplement(prompt, marker ?? "");
      assert.ok(expanded);
      assert.ok(expanded.replace(/\r\n/g, "\n").includes(SVG_SUMMARY_PROMPT_INSTRUCTION));
      assert.match(expanded, /图示只放在 finalSummary 字符串内/u);
    }
  }
});

test("初轮和纯报告保留冻结契约并满足字符预算", () => {
  const report = context({ kind: "continue", reportOnly: true, reportEventIds: ["r2", "r1"], reportQueue: [review] });
  for (const [input, budget] of [[context(), 4000], [report, 1000]] as const) {
    configurePromptRuleIndex(root, "full");
    const full = buildLoopPlusMainModelPrompt(input);
    assert.equal(configurePromptRuleIndex(root, "indexed"), true);
    const indexed = buildLoopPlusMainModelPrompt(input);
    assert.deepEqual(helpers(indexed), helpers(full));
    assert.match(indexed, /成功只回短回执 JSON/);
    assert.ok(rules(indexed).length < budget);
    assert.ok(indexed.length < full.length / 3);
    assert.match(indexed, /用户补充原文/);
    assert.doesNotMatch(indexed, /LOOP_PLUS_PROTOCOL_EXAMPLE/);
    assert.doesNotMatch(indexed, /(?:department\/|examples\/coordination\.md)/);
    if (input.reportOnly) {
      assert.deepEqual(helpers(indexed).statuses, ["wait"]);
      assert.deepEqual(helpers(indexed).reportEventIds, ["r2", "r1"]);
      assert.doesNotMatch(indexed, /loop-plus\/(review|repair|dispatch)\.md|topics\/summary-svg\.md/);
      assert.doesNotMatch(indexed, /派发或改派时|从首次验收起/);
      assert.match(indexed, /即使无运行项/);
    }
  }
});

test("各提示模式的 Loop+ 主任务都能读到返修及就绪验收优先于新派发的规则", () => {
  for (const mode of ["indexed", "inline", "full"] as const) {
    configurePromptRuleIndex(root, mode);
    const prompt = buildLoopPlusMainModelPrompt(context());
    assert.match(rules(prompt), /拆分、自动返修、就绪验收、派发新任务/);
    assert.match(rules(prompt), /就绪验收处理完且有空槽后启动/);
  }
});

test("派发、旧派单自检和首次普通验收在各提示模式下保留逐项要求", () => {
  const firstReview = context({ kind: "review", currentEventId: review.eventId, acceptanceEventIds: [review.eventId],
    acceptancePolicyVersion: 5, view: { ...context().view, currentReview: review, visibleReviewCount: 1 } });
  for (const mode of ["indexed", "inline", "full"] as const) {
    configurePromptRuleIndex(root, mode);
    const initial = buildLoopPlusMainModelPrompt(context());
    assert.match(initial, /prompt 内按需求 ID.*R1-A1、R1-A2.*预期结果/);
    assert.doesNotMatch(initial, /从首次验收起/);
    const attempt = buildLoopPlusSubtaskModelPrompt({ communicationFile: "",
      subtask: { title: "核对报告", prompt: "查明测试覆盖范围", taskType: "general" } });
    assert.match(attempt, /旧派单无编号时按原要求核对/);
    assert.match(attempt, /自检状态与证据/);
    assert.match(attempt, /本轮未提供报告路径/);
    const prompt = buildLoopPlusMainModelPrompt(firstReview);
    assert.match(prompt, /缺少编号或自检表本身不判失败/);
    assert.match(prompt, /范围外阻断写明影响和复验条件，不要求本子任务越界修复/);
    assert.match(prompt, /遇到阻断仍核对.*实现缺陷、验证缺口和外部阻断/);
    assert.match(prompt, /repairGuidance.*原目标与范围限制.*须保留的已通过行为.*最小复验/);
    assert.deepEqual(helpers(prompt).reviews.map((row: { eventId: string }) => row.eventId), [review.eventId]);
  }
});

test("混合验收和新消息使用相同冻结输入", () => {
  const failed: LoopPlusReviewItem = { eventId: "event-b", attemptId: "attempt-two", subtaskId: "member-b", outcome: "failed", detail: "验证未通过" };
  const input = context({ kind: "review", currentEventId: review.eventId, acceptanceEventIds: [review.eventId, failed.eventId],
    pendingUserMessages: ["新需求"], acceptancePlan: { id: "custom", name: "自定义", systemDefault: false, checks: ["other"], otherText: "必须逐项核对交接负责人" },
    view: { ...context().view, currentReview: review, reviewQueue: [failed], visibleReviewCount: 2, userMessageQueue: ["新需求"] } });
  configurePromptRuleIndex(root, "indexed");
  const prompt = buildLoopPlusMainModelPrompt(input);
  const frozen = helpers(prompt);
  assert.equal(frozen.statuses.includes("dispatch"), false);
  assert.deepEqual(frozen.reviews.map((item: { eventId: string }) => item.eventId), ["event-a", "event-b"]);
  for (const id of ["review", "repair"]) assert.ok(prompt.includes(`必读 loop-plus/${id}.md`));
  assert.match(prompt, /独立交付用 independentSubtaskIds/);
  assert.match(prompt, /全撤销省略 acceptance 和 acceptancePlanResults/);
  assert.match(prompt, /inapplicable baseline check, set passed=true and cite the scope evidence/);
  assert.match(prompt, /failed or unverified applicable check is passed=false/);
  assert.match(prompt, /必须逐项核对交接负责人/);
  assert.ok(rules(prompt).length < 8000);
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

function dependencyPrompts(view: LoopPlusSchedulerView, evidence = "用户补充原文"): string[] {
  const prompts: string[] = [];
  for (const mode of ["indexed", "inline"] as const) {
    assert.equal(configurePromptRuleIndex(root, mode), true);
    for (const kind of ["initial", "continue"] as const) {
      const input = context({ kind, view, supplementalRequirements: [evidence], loopSubtaskMode: "fullstack" });
      const prompt = buildLoopPlusMainModelPrompt(input);
      assert.match(prompt, /必读 loop-plus\/dependencies\.md/);
      assert.ok(prompt.includes(JSON.stringify(view.dependencyBlocks)));
      assert.match(prompt, /任务记录 任务 记录\.json/);
      if (mode === "indexed") {
        const marker = prompt.match(/RULES_UNREADABLE:[a-f0-9]+/)![0];
        prompts.push(promptRuleSupplement(prompt, marker)!);
        const recovery = buildLoopPlusMainModelPrompt({ ...input, inlineRules: true });
        assert.doesNotMatch(recovery, /RULES_UNREADABLE:/);
        assert.deepEqual(helpers(recovery), helpers(prompt));
        prompts.push(recovery);
      } else prompts.push(prompt);
    }
  }
  for (const prompt of prompts) {
    // These are model decision prerequisites, not a new host status gate.
    assert.ok(prompt.includes(evidence));
    assert.match(prompt, /只有能指出所需的必要外部决定，且确认无独立工作或活跃前置可推进时，才按既有 clarify \/ blocked 规则处理/);
    assert.match(prompt, /单独“无安全推进路径”不足以进入 clarify \/ blocked/);
    assert.match(prompt, /Use the existing clarify \/ blocked protocols only when you can identify a necessary external decision and confirm that no independent work or active prerequisite can advance/);
    assert.match(prompt, /A claim of "no safe path" alone is insufficient/);
    assert.doesNotMatch(prompt, /缺少必要外部决定或确无安全推进路径|use the existing blocked protocol when no safe work remains/);
  }
  return prompts;
}

test("普通关闭 A 的真实待启动后继在普通、继续及内联恢复提示中获得合法处置路径", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([{ subtaskId: "A", attemptId: "A-1" }, { subtaskId: "B", attemptId: "B-1", dependsOn: ["A"] }]);
  assert.ok(scheduler.applyControls([{ subtaskId: "A", action: "close" }]).ok);
  for (const prompt of dependencyPrompts(scheduler.prepareReviewBatch(4).view, "仅声称无安全推进路径，尚未指出必要外部决定。")) {
    assert.match(prompt, /B attempt=B-1 state=pending dependsOn=\["A"\]/);
    assert.match(prompt, /普通关闭的前置：.*受影响的待启动后继及各自仍需要的产物.*关闭原因/);
    assert.match(prompt, /通过 dispatch 沿原逻辑 ID 重新派发/);
    assert.match(prompt, /新 ID 必须先由宿主登记.*后续决策.*controls\.reprompt/);
    assert.match(prompt, /保留其余有效依赖/);
    assert.match(prompt, /同名或新 ID 都不能被假定已替代/);
    assert.match(prompt, /关闭本身不代表执行成功或验收通过/);
    assert.ok(helpers(prompt).statuses.includes("dispatch"));
    assert.ok(helpers(prompt).statuses.includes("steer"));
    assert.ok(!helpers(prompt).statuses.includes("wait"));
    assert.ok(!helpers(prompt).statuses.includes("completed"));
  }
});

test("已拆分 A 的后继保留源依赖，提示追踪实际叶项并区分活跃工作与死等", () => {
  let scheduler = createLoopPlusScheduler({ maxConcurrency: 3 });
  scheduler.dispatch([{ subtaskId: "A", attemptId: "A-1" }, { subtaskId: "B", attemptId: "B-1", dependsOn: ["A"] }]);
  scheduler.finish({ subtaskId: "A", attemptId: "A-1", outcome: "failed" });
  const seed = scheduler.snapshot();
  seed.seenAttempts.unshift(...Array.from({ length: 4 }, (_, i) => ({ subtaskId: "A", attemptId: `prior-${i}`,
    disposition: "reviewed" as const, acceptance: "failed" as const, outcome: "completed" as const })));
  scheduler = createLoopPlusScheduler({ snapshot: seed });
  assert.ok(scheduler.resolveColdSplit(buildLoopPlusFinishEventId("A", "A-1"), { repairParts: [
    { title: "输入", prompt: "修复输入", verification: "输入可用" },
    { title: "输出", prompt: "修复输出", verification: "输出可用" },
  ] }));
  assert.equal(scheduler.dispatch(["input", "output"].map(id => ({ subtaskId: id, attemptId: `${id}-1`, requiresAcceptance: true })),
    { splitChildren: new Map([["A", ["input", "output"]]]) }).decisions.length, 2);
  scheduler = createLoopPlusScheduler({ snapshot: JSON.parse(JSON.stringify(scheduler.snapshot())) });
  for (const stage of ["running", "closed", "independent"] as const) {
    if (stage === "closed") assert.ok(scheduler.applyControls(["input", "output"].map(subtaskId => ({ subtaskId, action: "close" as const }))).ok);
    if (stage === "independent") assert.equal(scheduler.dispatch([{ subtaskId: "independent", attemptId: "independent-1" }]).started.length, 1);
    const view = scheduler.prepareReviewBatch(4).view;
    assert.deepEqual(view.pending[0]?.dependsOn, ["A"]);
    assert.deepEqual(view.dependencyBlocks?.map(block => block.dependencyId), ["input", "output"]);
    const evidence = stage === "closed"
      ? "需要用户决定是否继续交付输入产物，当前无独立工作或活跃前置可推进。"
      : "现有活跃工作可以继续推进。";
    for (const prompt of dependencyPrompts(view, evidence)) {
      assert.match(prompt, /已拆分的前置：源 ID 已退役，保留后继到源 ID 的 dependsOn/);
      assert.match(prompt, /splitInto.*最新 attempt（含嵌套拆分）/);
      assert.match(prompt, /所有拆分项全部验收通过后，由宿主既有门禁放行/);
      assert.match(prompt, /不重开退役 ID，不清空依赖提前执行/);
      assert.match(prompt, /已关闭或无法推进的叶项.*受影响的后继/);
      assert.match(prompt, /保持拆分整体的验收义务/);
      assert.match(prompt, /有安全独立工作就继续派发或验收/);
      assert.match(prompt, /没有活跃工作的死等/);
      assert.match(prompt, /既有 clarify \/ blocked 规则/);
      assert.match(prompt, /不扩成全局验收门槛/);
      assert.equal(helpers(prompt).statuses.includes("wait"), stage !== "closed");
      assert.ok(helpers(prompt).statuses.includes("dispatch"));
      if (stage === "independent") {
        assert.match(prompt, /independent attempt=independent-1 state=running/);
        assert.match(prompt, /有安全独立工作就继续派发或验收/);
      } else if (stage === "closed") {
        // With no live work, clarify/blocked still requires the external-decision evidence above.
        assert.equal(view.running.length, 0);
        assert.ok(helpers(prompt).statuses.includes("clarify"));
        assert.ok(helpers(prompt).statuses.includes("blocked"));
      }
      assert.ok(!helpers(prompt).statuses.includes("completed"));
    }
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
  assert.match(inline, /测试与构建留到整体回归/);
  assert.match(inline, /最终回复简述本次结论/);
  assert.doesNotMatch(inline, /sha-?256|十六进制摘要/iu);
  assert.doesNotMatch(inline, /规则根目录/);

  assert.equal(configurePromptRuleIndex(path.join(root, "dist", "prompt-rule-version.json"), "indexed"), false);
  const fallback = buildLoopPlusMainModelPrompt(context());
  assert.match(fallback, /Valid protocol examples follow/);
  assert.doesNotMatch(fallback, /RULES_UNREADABLE:/);
});
