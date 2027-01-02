import { assertBottomArrowClickCollapsesCurrentBubble } from "./groupChatDisclosureHarness";
import assert = require("node:assert/strict");
import test = require("node:test");
import { loopPlusAcceptanceChecksFixture } from "../loopPlusAcceptFixture";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

// Isolate before importing modules that capture os.homedir() at load time.
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const testHome = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-loop-plus-group-chat-panel-"));
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;
assert.equal(os.homedir(), testHome);
test.after(() => {
  try {
    assert.equal(path.dirname(testHome), path.resolve(os.tmpdir()));
    assert.ok(path.basename(testHome).startsWith("sinitek-loop-plus-group-chat-panel-"));
    fs.rmSync(testHome, { recursive: true, force: true });
    assert.equal(fs.existsSync(testHome), false);
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
  }
});

import { installVscodeMock } from "../vscodeMock";
import {
  buildLoopPlusAcceptanceFeedbackSection,
  LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES,
} from "../../loopPlusAcceptancePlan";
import {
  deriveLoopPlusAcceptanceItemPassed,
  getLoopPlusDefaultAcceptanceCriteria,
  LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
} from "../../loopPlusAcceptancePolicy";
import { buildLoopBlockerSummary, LOOP_BLOCKER_EXAMPLE } from "../../loopBlocker";

installVscodeMock();

const {
  buildLoopGroupChatPanelStateWithDeps,
} = require("../../panelStateBuilder") as typeof import("../../panelStateBuilder");
const {
  LoopGroupChatPanel,
  buildLoopGroupChatPanelHtml,
  buildLoopGroupChatPanelContentPatch,
} = require("../../webview/loopGroupChatPanel") as typeof import("../../webview/loopGroupChatPanel");
const {
  createLoopPlusScheduler,
  buildLoopPlusFinishEventId,
} = require("../../loopPlusScheduler") as typeof import("../../loopPlusScheduler");
const { buildLoopGroupChatAcceptanceMetadata } = require("../../loopGroupChatAcceptance") as typeof import("../../loopGroupChatAcceptance");

type LoopPlusScheduler = ReturnType<typeof createLoopPlusScheduler>;
type LoopTaskRecord = import("../../loopTaskStore").LoopTaskRecord;
type PanelState = ReturnType<typeof buildLoopGroupChatPanelStateWithDeps>;

function spec(subtaskId: string, attemptId: string, title?: string) {
  return {
    subtaskId,
    attemptId,
    ...(title ? { title } : {}),
    writeFiles: [`loop-plus/${subtaskId}-${attemptId}.txt`],
  };
}

function dispatchAndFinish(
  scheduler: LoopPlusScheduler,
  subtaskId: string,
  attemptId: string,
  detail?: string,
): void {
  const dispatched = scheduler.dispatch([spec(subtaskId, attemptId)]);
  assert.equal(dispatched.started.length, 1, subtaskId);
  const finished = scheduler.finish({
    subtaskId,
    attemptId,
    outcome: "completed",
    ...(detail ? { detail } : {}),
  });
  assert.equal(finished.applied, true, subtaskId);
}

function submitV2Review(
  scheduler: LoopPlusScheduler,
  eventId: string,
  acceptance: "passed" | "failed" | "cancelled",
  options: { reason?: string; repairGuidance?: string; repairParts?: import("../../loopPlusRepairAnalysis").LoopPlusRepairPart[] } = {},
): ReturnType<LoopPlusScheduler["submitReviewBatch"]> {
  const review = scheduler.snapshot().currentReview;
  assert.equal(review?.eventId, eventId);
  assert.equal(review?.acceptancePolicyVersion, LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION);
  if (acceptance === "cancelled") {
    return scheduler.submitReviewBatch([eventId], [{
      eventId,
      acceptance,
      acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
      reason: options.reason ?? "用户取消旧需求",
    }]);
  }
  let failedHighCriterionAssigned = false;
  const checks = LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map((name) => {
    const criteria = getLoopPlusDefaultAcceptanceCriteria(name).map((definition) => {
      const passed = acceptance !== "failed" || definition.priority !== "high" || failedHighCriterionAssigned;
      if (acceptance === "failed" && definition.priority === "high" && !failedHighCriterionAssigned) {
        failedHighCriterionAssigned = true;
      }
      return {
        id: definition.id,
        priority: definition.priority,
        passed,
        detail: `已核对${definition.label}的测试证据`,
      };
    });
    return {
      name,
      passed: deriveLoopPlusAcceptanceItemPassed(criteria),
      detail: "已核对该检查项的证据",
      criteria,
    };
  });
  return scheduler.submitReviewBatch([eventId], [{
    eventId,
    acceptance,
    acceptancePolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION,
    acceptanceEvidenceVersion: review.acceptanceEvidenceVersion,
    checks,
    acceptancePlanResults: [],
    expectedAcceptancePlanKeys: [],
    ...(options.repairParts ? { repairParts: options.repairParts } : {}),
    ...(options.reason ? { reason: options.reason } : {}),
    ...(acceptance === "failed" ? { repairGuidance: options.repairGuidance ?? "修复失败的高优先级条件并复验。" } : {}),
  }]);
}

function task(loopPlus: unknown, overrides: Partial<LoopTaskRecord> = {}): LoopTaskRecord {
  return {
    id: "loop-plus-visible-task",
    cli: "codex",
    workspaceKey: "workspace",
    taskStoreFile: "/tmp/loop-plus-tasks.json",
    rootPrompt: "Keep the queue visible <b>raw</b>.",
    schedulingMode: "event_driven",
    status: "running",
    createdAt: 10,
    updatedAt: 20,
    maxRounds: 6,
    currentRound: 4,
    communicationDir: "/tmp/loop-plus-visible",
    mainCommunicationFile: "/tmp/loop-plus-visible/main.md",
    activeSubtaskIds: [],
    subTasks: [
      { id: "A", title: "Alpha", status: "completed", updatedAt: 11 },
      { id: "B", title: "Bravo", status: "completed", updatedAt: 12 },
      { id: "C", title: "Charlie", status: "completed", updatedAt: 13 },
      { id: "D", title: "Delta", status: "running", updatedAt: 14 },
      { id: "E", title: "Echo", status: "pending", updatedAt: 15 },
    ],
    rounds: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
    loopPlus,
    ...overrides,
  };
}

function build(
  loopPlus: unknown,
  overrides: Partial<LoopTaskRecord> = {},
  frozenEventIds?: readonly string[],
): PanelState {
  return buildWithChat(loopPlus, overrides, "# Loop chat\n\nhello\n", frozenEventIds);
}

function buildWithChat(
  loopPlus: unknown,
  overrides: Partial<LoopTaskRecord>,
  chat: string,
  frozenEventIds?: readonly string[],
  runningTaskIds: readonly string[] = ["loop-plus-visible-task"],
  mainModelRunning = false,
  parallelReviewActive = false,
  activeSplitEventId?: string,
  waitingSplitEventIds?: readonly string[],
): PanelState {
  let snapshot = loopPlus;
  let activeReviewEventIds = frozenEventIds ? [...frozenEventIds] : [];
  if (loopPlus && typeof loopPlus === "object") {
    try {
      const rawSnapshot = loopPlus as { currentReview?: unknown };
      if (rawSnapshot.currentReview) {
        const scheduler = createLoopPlusScheduler({ snapshot: loopPlus as any });
        const claimed = scheduler.claimNextReview();
        if (claimed.ok && claimed.item) {
          snapshot = scheduler.snapshot();
          activeReviewEventIds = frozenEventIds
            ? [...frozenEventIds]
            : [claimed.item.eventId];
        }
      }
    } catch {
      // Invalid-snapshot rendering remains covered by the projection tests.
    }
  }
  return buildLoopGroupChatPanelStateWithDeps(task(snapshot, overrides), {
    collectRunningLoopTaskIds: () => new Set(runningTaskIds),
    readTextFileIfNonEmpty: () => chat,
    fileExists: () => true,
    writeTextFileEnsuringDir: () => {
      throw new Error("projection must not write");
    },
    getActiveLoopSubtaskIds: () => [],
    mainModelRunning,
    activeSplitEventId,
    waitingSplitEventIds,
    getActiveReviewEventIds: () => (overrides.status ?? "running") === "running" ? activeReviewEventIds.slice() : [],
    parallelReviewPhase: parallelReviewActive ? "running" : undefined,
    buildLoopCompletedConclusionAndSummaryMarkdown: () => "done",
    t: (key: string) => key,
  });
}

function html(state: PanelState): string {
  return buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
}

test("Loop+ bottom arrow click collapses only its acceptance bubble and restores title focus", () => {
  const chat = [
    "## 验收结果", "**子任务：目标任务**", "**整体验收结果：✅ 通过**", "目标完整报告。",
    "## 验收结果", "**子任务：相邻任务**", "**整体验收结果：❌ 未通过**", "相邻完整报告。",
  ].join("\n\n");
  const snapshot = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const page = html(buildWithChat(snapshot, {}, chat));
  assert.equal((page.match(/data-acceptance-disclosure=/gu) ?? []).length, 2);
  assertBottomArrowClickCollapsesCurrentBubble(page);
});

test("Loop+ folds all reports and labels only an authoritative completed report as completed", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-completed", "Loop+ 完成报告全文");
  const state = buildWithChat(scheduler.snapshot(), {
    subTasks: [
      { id: "A", title: "Alpha", status: "completed", summary: "Loop+ 完成报告全文", updatedAt: 11 },
      { id: "B", title: "Bravo", status: "blocked", summary: "失败说明", updatedAt: 12 },
    ],
  }, [
    "## 子任务发言：【Alpha】", "- 成员 ID：A", "", "Loop+ 完成报告全文",
    "## 子任务发言：【Alpha】", "- 成员 ID：A", "", "普通子任务发言",
    "## 子任务发言：【Bravo】", "- 成员 ID：B", "", "- 运行结果：error\n失败说明",
  ].join("\n"));
  const page = html(state);
  assert.equal((page.match(/data-completion-disclosure=/gu) ?? []).length, 1);
  assert.match(page, /<details class="acceptance-disclosure completion-disclosure" data-completion-disclosure="A"[^>]*>\s*<summary class="acceptance-disclosure-summary completion-disclosure-summary"><span class="member-status-passed">1：Alpha 已完成<\/span><\/summary>[\s\S]*?Loop\+ 完成报告全文/u);
  assert.doesNotMatch(page, /<details[^>]*open(?:=|\s|>)/u);
  assert.match(page, /普通子任务发言/u);
  assert.match(page, /运行结果：error/u);
  assert.equal((page.match(/data-subtask-disclosure=/gu) ?? []).length, 3);
  assert.match(page, /<details class="acceptance-disclosure" id="subtask-disclosure-[^"]+" data-subtask-disclosure="[^"]+">\s*<summary class="acceptance-disclosure-summary">发言内容<\/summary>[\s\S]*?失败说明[\s\S]*?<\/details>/u);
});

test("Loop+ active joined and ordinary turns fold without hiding thinking or other speakers", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([spec("A", "a-active", "Alpha")]);
  const state = buildWithChat(scheduler.snapshot(), {
    subTasks: [{ id: "A", title: "Alpha", status: "running", updatedAt: 11 }],
  }, [
    "## 子任务加入：【Alpha】", "- 成员 ID：A", "- 时间：2026-12-07T00:00:00Z", "加入内容",
    "## 子任务发言：【Alpha】", "- 成员 ID：A", "正在验证边界。",
    "## 主任务发言：第 1 轮", "主任务原文。", "## 补充需求", "用户原文。",
  ].join("\n"));
  const first = buildLoopGroupChatPanelContentPatch(state, 1).timelineHtml;
  const disclosures = first.match(/<details[^]*?<\/details>/gu) ?? [];
  assert.equal(disclosures.length, 2);
  assert.match(disclosures[0], />已加入群聊<\/summary>/u);
  assert.match(disclosures[1], />发言内容<\/summary>/u);
  assert.doesNotMatch(first, /data-completion-disclosure=|<details[^>]*\sopen(?:[\s=>])/u);
  assert.match(first, /datetime="2026-12-07T00:00:00Z"/u);
  for (const article of first.match(/<article[^]*?<\/article>/gu) ?? []) {
    if (/thinking|message main-turn|message user-message/u.test(article)) assert.doesNotMatch(article, /<details/u);
  }
  assert.match(first, /data-thinking-kind="subtask"/u);
  state.chatMarkdown += "\n\n## 主任务发言：第 2 轮\n继续处理。";
  const next = buildLoopGroupChatPanelContentPatch(state, 2).timelineHtml;
  const ids = (value: string) => value.match(/data-subtask-disclosure="[^"]+"/gu);
  assert.deepEqual(ids(next), ids(first));
});

test("Loop+ completion replaces only the completed member's earlier dispatch bubbles", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  assert.equal(scheduler.dispatch([spec("A", "a-1"), spec("B", "b-1")]).started.length, 2);
  const joined = (id: string, marker: string) => `## 子任务加入：【同名任务】\n- 成员 ID：${id}\n\n${marker}\n\n`;
  const transcript = joined("A", "甲派发正文") + joined("B", "乙派发正文");
  const subTasks = [
    { id: "A", title: "同名任务", status: "running" as const, updatedAt: 11 },
    { id: "B", title: "同名任务", status: "running" as const, updatedAt: 12 },
  ];
  assert.match(html(buildWithChat(scheduler.snapshot(), { subTasks }, transcript)), /甲派发正文/u);
  scheduler.finish({ subtaskId: "A", attemptId: "a-1", outcome: "completed", detail: "甲的完成报告全文" });
  const overrides = { subTasks: [{ ...subTasks[0], status: "completed" as const, summary: "甲的完成报告全文" }, subTasks[1]] };
  const timeline = (chat: string) => buildLoopGroupChatPanelContentPatch(buildWithChat(scheduler.snapshot(), overrides, chat), 2).timelineHtml;
  assert.match(timeline(transcript), /甲派发正文/u, "wait for the actual completed report");
  const completion = "## 子任务发言：【同名任务】\n- 成员 ID：A\n\n甲的完成报告全文\n\n";
  const after = timeline(transcript + completion);
  assert.doesNotMatch(after, /甲派发正文/u);
  assert.match(after, /乙派发正文/u, "same-title running member keeps its dispatch");
  assert.match(after, /data-completion-disclosure="A"/u);
  assert.match(after, /同名任务 已完成/u);
  assert.match(after, /甲的完成报告全文/u);
  assert.doesNotMatch(after, /<details[^>]*\sopen(?:[\s=>])/u);
  assert.match(timeline(transcript + completion + joined("A", "甲返修派发")), /甲返修派发/u);
});

test("群聊验收方案共享弹窗并将其它及文本域置于最后", () => {
  const state = buildWithChat(createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(), {}, "");
  const page = html(state);
  const checks = [
    'data-acceptance-check="maintainability"',
    'data-acceptance-check="performance"',
    'data-acceptance-check="ui_aesthetics"',
    'data-acceptance-check="security"',
    'data-acceptance-check="other"',
  ];
  assert.match(page, /data-acceptance-check="ui_aesthetics"[\s\S]*?用户体验审查/u);
  assert.ok(checks.every((check, index) => page.indexOf(check) < (checks[index + 1] ? page.indexOf(checks[index + 1]) : Infinity)));
  assert.ok(page.indexOf("acceptancePlanOtherField") > page.indexOf('data-acceptance-check="other"'));
  assert.ok(page.indexOf("acceptancePlanOtherField") > page.indexOf('data-acceptance-check="other"'));
  assert.ok(page.indexOf("acceptancePlanOtherField") < page.indexOf("<div id=\"acceptancePlanError\""));
});

test("群聊刷新回传当前任务验收方案，也显式回传清空后的状态", () => {
  const state = build(createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot());
  const plan = { id: "release", name: "交付", checks: ["other" as const], otherText: "核对窗口", systemDefault: false };
  assert.deepEqual(buildLoopGroupChatPanelContentPatch({ ...state, acceptancePlan: plan }, 2).taskAcceptancePlan, plan);
  assert.equal(buildLoopGroupChatPanelContentPatch({ ...state, acceptancePlan: plan, acceptancePlanReadOnly: true }, 3).taskAcceptancePlan, plan);
  assert.equal(buildLoopGroupChatPanelContentPatch(state, 3).taskAcceptancePlan, null);
});

function countValue(page: string, name: string): string {
  const match = page.match(new RegExp(
    `data-loop-plus-count="${name}">([^<]+)</span>`,
  ));
  assert.ok(match, name);
  return match?.[1]?.match(/(\d+)$/u)?.[1] ?? "";
}

function loopPlusPanel(page: string): string {
  return page.match(/<section class="panel" data-loop-plus-mode="event_driven"[\s\S]*?<\/section>/u)?.[0] ?? "";
}

function assertLoopPlusDetailCardsHidden(page: string): void {
  assert.doesNotMatch(page, /data-loop-plus-list=|data-loop-plus-role=|data-loop-plus-acceptance=/u);
  assert.doesNotMatch(
    page,
    /<h2>(?:当前验收|待验收队列|仍在运行|待启动|验收结果)<\/h2>/u,
  );
}

function parallelSnapshot() {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1", "<script>alert(1)</script>");
  dispatchAndFinish(scheduler, "B", "b-1", "report-B");
  dispatchAndFinish(scheduler, "C", "c-1", "report-C");
  assert.equal(scheduler.dispatch([spec("D", "d-1", "<b>running</b>")]).started[0]?.subtaskId, "D");
  assert.equal(scheduler.dispatch([spec("E", "e-1", "Echo")]).started.length, 0);
  return scheduler.snapshot();
}

test("renders the Loop+ queue and parallel execution", () => {
  const state = build(parallelSnapshot());
  assert.equal(state.task.currentRound, 4);
  {
    const page = html(state);
    assert.match(page, /<h1 id="panelHeading">Loop\+ 群聊<\/h1>/u);
    const patch = buildLoopGroupChatPanelContentPatch(state, 1);
    assert.equal(patch.headingText, "Loop+ 群聊");
    assert.match(loopPlusPanel(page), /<h2>任务状态<\/h2>/u);
    assert.match(patch.taskPanelHtml, /<h2>任务状态<\/h2>/u);
    assert.doesNotMatch(page, /<h2>任务<\/h2>/u);
    assert.doesNotMatch(patch.taskPanelHtml, /<h2>任务<\/h2>/u);
    assert.match(page, /最后启动/u);
    assert.match(page, /子任务 1：Alpha/u);
    assert.doesNotMatch(page, /会话：|Session：|无会话|No session/u);
    assert.equal(countValue(page, "queue"), "2");
    assert.equal(countValue(page, "reviewing"), "1");
    assert.equal(countValue(page, "running"), "1");
    assert.equal(countValue(page, "repairing"), "0");
    assert.equal(countValue(page, "pending"), "1");
    assert.deepEqual([...page.matchAll(/class="loop-plus-status-tag"[^>]*>([^<]+)<\/span>/gu)].map((match) => match[1]), [
      "运行中 1", "修复中 0", "等待返修 0", "验收中 1", "待验收 2", "待启动 1", "验收失败 0", "已阻塞 0", "已完成 0",
    ]);
    assert.match(page, /class="meta-row loop-plus-activity"[^>]*><div class="meta-label">状态<\/div><div class="meta-value">/u);
    assert.doesNotMatch(loopPlusPanel(page), /data-loop-plus-count="visible"|data-loop-plus-field="(?:mode|phase|wake)"|<div class="meta-label">状态<\/div>[\s\S]*?<div class="meta-label">状态<\/div>/u);
    assert.doesNotMatch(page, /依赖\[/u);
    assert.doesNotMatch(page, /data-loop-plus-count="reviewed"/u);
    assertLoopPlusDetailCardsHidden(page);
    assert.doesNotMatch(page, new RegExp(buildLoopPlusFinishEventId("A", "a-1").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.doesNotMatch(page, /<script>alert\(1\)<\/script>|&lt;script&gt;alert\(1\)&lt;\/script&gt;/u);
    assert.doesNotMatch(page, /<b>running<\/b>|&lt;b&gt;running&lt;\/b&gt;/u);
    assert.match(page, /<button[^>]*data-action="stopTask"/u);
    assert.match(page, /<button[^>]*data-action="supplementTask"/u);
    assert.doesNotMatch(page, /<button[^>]*data-action="continueTask"/u);
    assert.doesNotMatch(page, /loopPlus:|claimNextReview|submitReview|resumeParent/u);
    assert.match(page, /data-thinking-kind="subtask" data-thinking-id="D" data-thinking-attempt="d-1"/u);
    assert.match(page, /data-thinking-kind="main" data-thinking-id="main"/u);
    assert.match(page, /typing-dots/u);
    assert.doesNotMatch(page, /data-thinking-kind="moderator"|<b>running<\/b>/u);
    assert.doesNotMatch(page, /<p id="panelSubtitle">[^<]*事件驱动逐项验收/u);
    assert.match(page, /验收中（子任务 1：Alpha）。/u);
    assert.equal((page.match(/<span class="member-status-reviewing">验收中<\/span>/gu) ?? []).length, 2);
    assert.equal((page.match(/<div class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收(?:<\/span>)?<\/div>/gu) ?? []).length, 2);
    assert.match(page, /\.member-status-reviewing,[^}]*--vscode-charts-blue/u);
    assert.doesNotMatch(page, /尝试|已验收尝试/u);
    assert.match(page, /待验收/u);
    assert.doesNotMatch(page, /<div class="meta-label">当前轮次<\/div>/u);
    assert.match(page, /子任务 4：Delta 思考中/u);
    assert.match(page, /主任务 0% 思考中/u);
    assert.doesNotMatch(page, /已全部收口/u);
  }
});

test("shows a valid route wait reason without exposing route identifiers and preserves continue and stop actions", () => {
  const base = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const routeCapabilityHold = {
    reason: "awaiting_route_change",
    code: "PRIVATE_ROUTE_CODE",
    routeFingerprint: "PRIVATE_FINGERPRINT",
    sourceAttemptId: "PRIVATE_ATTEMPT",
  };
  const heldState = build({ ...base, routeCapabilityHold });
  heldState.task.canContinue = true;
  const heldPage = html(heldState);
  assert.match(heldPage, /当前模型\/API 协议无法运行此子任务，请切换可用路由后继续/u);
  assert.match(heldPage, /data-loop-plus-route-hold="awaiting_route_change"/u);
  assert.doesNotMatch(heldPage, /PRIVATE_ROUTE_CODE|PRIVATE_FINGERPRINT|PRIVATE_ATTEMPT/u);
  assert.match(heldPage, /data-action="continueTask"/u);

  const stoppableState = build({ ...base, routeCapabilityHold });
  stoppableState.task.canStop = true;
  assert.match(html(stoppableState), /data-action="stopTask"/u);
});

test("reads legacy snapshots and rejects malformed route wait data", () => {
  const base = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const legacy = build(base);
  assert.ok(legacy.loopPlus?.ok);
  assert.equal(legacy.loopPlus.routeCapabilityHold, undefined);
  assert.doesNotMatch(html(legacy), /当前模型\/API 协议无法运行此子任务/u);

  for (const routeCapabilityHold of [
    { reason: "other", code: "C", routeFingerprint: "F", sourceAttemptId: "A" },
    { reason: "awaiting_route_change", code: "C", routeFingerprint: "F" },
    { reason: "awaiting_route_change", code: "C", routeFingerprint: " ", sourceAttemptId: "A" },
    { reason: "awaiting_route_change", code: 1, routeFingerprint: "F", sourceAttemptId: "A" },
  ]) {
    const state = build({ ...base, routeCapabilityHold });
    assert.equal(state.loopPlus?.ok, false);
    const page = html(state);
    assert.match(page, /快照缺失或损坏/u);
    assert.doesNotMatch(page, /当前模型\/API 协议无法运行此子任务/u);
  }
});

test("shows only unmet dependencies on pending members and refreshes the labels after execution", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  dispatchAndFinish(scheduler, "B", "b-1");
  assert.equal(submitV2Review(scheduler, buildLoopPlusFinishEventId("B", "b-1"), "passed").ok, true);
  assert.equal(scheduler.dispatch([spec("A", "a-1"), spec("C", "c-1")]).started.length, 2);
  assert.equal(scheduler.dispatch([{ ...spec("E", "e-1"), dependsOn: ["C", "B", "A"] }]).started.length, 0);

  const memberStatus = (page: string) => page.match(/子任务 5：Echo<\/div>\s*<div class="member-meta"[^>]*>([^\n]+)<\/div>/u)?.[1];
  const rosterOnRefresh = () => buildLoopGroupChatPanelContentPatch(build(scheduler.snapshot()), 1).rosterPanelHtml;
  const pendingLabel = '<span class="member-status-pending">待启动</span>';
  assert.equal(memberStatus(html(build(scheduler.snapshot()))), `${pendingLabel} 依赖[子任务 3、子任务 1]`);

  assert.equal(scheduler.finish({ subtaskId: "C", attemptId: "c-1", outcome: "completed" }).applied, true);
  assert.equal(memberStatus(rosterOnRefresh()), `${pendingLabel} 依赖[子任务 1]`);

  assert.equal(scheduler.dispatch([spec("D", "d-1")]).started.length, 1);
  assert.equal(scheduler.finish({ subtaskId: "A", attemptId: "a-1", outcome: "completed" }).started[0]?.subtaskId, "E");
  assert.equal(memberStatus(rosterOnRefresh()), '<span class="member-status-running">运行中</span>');
});

test("a split repair retires its original member and never reopens it for integration", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  for (let round = 1; round <= 2; round++) {
    const attempt = "a-" + round;
    dispatchAndFinish(scheduler, "A", attempt);
    assert.ok(submitV2Review(scheduler, buildLoopPlusFinishEventId("A", attempt), "failed").ok);
  }
  dispatchAndFinish(scheduler, "A", "a-3");
  const event = buildLoopPlusFinishEventId("A", "a-3");
  const live = buildWithChat(scheduler.snapshot(), {}, "# chat", []);
  assert.equal(live.rounds[0].participants.find(item => item.id === "A")?.status, "queued_review");
  const queued = buildWithChat(scheduler.snapshot(), {}, "# chat", [], undefined, false, false, undefined, [event]);
  assert.equal(countValue(html(queued), "waiting_split"), "1");
  assert.equal(countValue(html(queued), "queue"), "0");
  const mixed = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  dispatchAndFinish(mixed, "B", "b-1");
  const mixedState = buildWithChat(mixed.snapshot(), {}, "# chat", [event, buildLoopPlusFinishEventId("B", "b-1")], undefined, true, false, event);
  assert.equal(mixedState.rounds[0].participants.find(row => row.id === "B")?.status, "reviewing");
  assert.equal(countValue(html(mixedState), "reviewing"), "1");
  const planning = buildWithChat(scheduler.snapshot(), {}, "# chat", [], undefined, true, false, event);
  assert.equal(planning.loopPlus?.activity, "decomposing");
  assert.match(html(planning), /拆分中<\/span>/u);
  assert.equal(submitV2Review(scheduler, event, "failed").ok, false);
  const repairParts = [
    { title: "解析", prompt: "校验输入格式", verification: "空输入返回错误" },
    { title: "转换", prompt: "处理合法输入", verification: "输出保留顺序" },
  ];
  assert.ok(submitV2Review(scheduler, event, "failed", { repairParts }).ok);
  assert.equal(countValue(html(build(scheduler.snapshot())), "waiting_split"), "1");
  const children = ["B", "C"];
  const group = children.map(id => ({ ...spec(id, id), requiresAcceptance: true }));
  const dispatched = scheduler.dispatch(group, { splitChildren: new Map([["A", children]]) });
  assert.equal(dispatched.decisions.length, 2);
  const restored = createLoopPlusScheduler({ snapshot: scheduler.snapshot() });
  const state = () => build(restored.snapshot());
  const member = () => state().rounds[0].participants.find(item => item.id === "A");
  const roster = () => buildLoopGroupChatPanelContentPatch(state(), 1).rosterPanelHtml;
  assert.equal(member()?.status, "split");
  assert.match(html(state()), /已拆分<\/span>/u);
  assert.doesNotMatch(html(state()), /已拆分<\/span> 依赖/u);
  assert.equal((roster().match(/已拆分/gu) ?? []).length, 1);
  for (const id of children) {
    restored.finish({ subtaskId: id, attemptId: id, outcome: "completed" });
    assert.equal(member()?.status, "split");
    assert.ok(submitV2Review(restored, buildLoopPlusFinishEventId(id, id), "passed").ok);
    restored.promotePending();
  }
  assert.equal(member()?.status, "split");
  assert.equal((roster().match(/已拆分/gu) ?? []).length, 1);
});

test("keeps continue and stop mutually exclusive when the host no longer owns the Loop+ run", () => {
  const snapshot = parallelSnapshot();
  const page = html(buildWithChat(snapshot, {}, "# chat\n", undefined, []));
  assert.doesNotMatch(page, /<button[^>]*data-action="stopTask"/u);
  assert.match(page, /<button[^>]*data-action="continueTask"/u);
  assert.match(page, /loopGroupChatChat:stopTask/u);
  assert.equal(countValue(page, "running"), "1");
});

test("renders a single review in blue and includes new batch members without marking running work", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  const single = html(build(scheduler.snapshot()));
  assert.match(single, /验收中（子任务 1：Alpha）。/u);
  assert.equal((single.match(/<span class="member-status-reviewing">验收中<\/span>/gu) ?? []).length, 2);

  dispatchAndFinish(scheduler, "B", "b-1");
  assert.equal(scheduler.dispatch([spec("D", "d-1")]).started.length, 1);
  const snapshot = scheduler.snapshot();
  const before = JSON.stringify(snapshot);
  const state = build(snapshot);
  const batch = html(state);
  assert.equal(JSON.stringify(snapshot), before);
  assert.match(batch, /验收中（子任务 1：Alpha）。/u);
  assert.equal((batch.match(/<span class="member-status-reviewing">验收中<\/span>/gu) ?? []).length, 2);
  assert.equal((batch.match(/<div class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收(?:<\/span>)?<\/div>/gu) ?? []).length, 1);
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "D")?.status, "running");
});

test("renders only the frozen review prefix as active while counting the full FIFO queue", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  dispatchAndFinish(scheduler, "B", "b-1");
  dispatchAndFinish(scheduler, "C", "c-1");
  const snapshot = scheduler.snapshot();
  const frozenIds = [snapshot.currentReview?.eventId].filter((id): id is string => Boolean(id));
  assert.deepEqual(frozenIds, [snapshot.currentReview?.eventId]);

  const state = build(snapshot, {}, frozenIds);
  const page = html(state);
  assert.equal(state.loopPlus?.ok && state.loopPlus.reviewQueueCount, 2);
  assert.deepEqual(state.loopPlus?.ok && state.loopPlus.activeReviewEventIds, frozenIds);
  assert.match(page, /验收中（子任务 1：Alpha）。/u);
  assert.doesNotMatch(page, /正在验收/u);
  assert.doesNotMatch(page, /验收中（子任务 [23]：/u);
  assert.equal((page.match(/<div class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收(?:<\/span>)?<\/div>/gu) ?? []).length, 2);
  assert.equal((page.match(/<span class="member-status-reviewing">验收中<\/span>/gu) ?? []).length, 2);
  assert.equal(countValue(page, "queue"), "2");
  assert.equal(countValue(page, "queue"), "2");
  assert.equal(countValue(page, "reviewing"), "1");

  const twoItemBatchIds = [frozenIds[0], snapshot.reviewQueue[0]?.eventId]
    .filter((id): id is string => Boolean(id));
  const twoItemState = build(snapshot, {}, twoItemBatchIds);
  const twoItemBatch = html(twoItemState);
  assert.deepEqual(twoItemBatchIds, [frozenIds[0], snapshot.reviewQueue[0]?.eventId]);
  assert.match(twoItemBatch, /验收中（子任务 1：Alpha、子任务 2：Bravo）。/u);
  assert.doesNotMatch(twoItemBatch, /验收中（子任务 3：Charlie/u);
  assert.equal((twoItemBatch.match(/<span class="member-status-reviewing">验收中<\/span>/gu) ?? []).length, 3);
  assert.equal(countValue(twoItemBatch, "reviewing"), "2");
  assert.equal((twoItemBatch.match(/<div class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收(?:<\/span>)?<\/div>/gu) ?? []).length, 1);
  const patch = buildLoopGroupChatPanelContentPatch(twoItemState, 2);
  assert.equal(countValue(patch.taskPanelHtml, "queue"), "1");
  assert.equal(countValue(patch.taskPanelHtml, "reviewing"), "2");
  assert.equal("statusBarHtml" in patch, false);
  assert.doesNotMatch(twoItemBatch, /statusBarSlot|chat-status-bar|chat-status-item|子任务状态汇总/u);
});

test("renders waiting, a non-empty queue with zero running work, and a damaged snapshot", () => {
  const waitingScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(waitingScheduler.dispatch([spec("D", "d-1")]).started.length, 1);
  const waiting = html(build(waitingScheduler.snapshot()));
  assert.match(waiting, /data-loop-plus-status="waiting"/u);
  assert.match(waiting, /class="meta-value">等待子任务<\/div>/u);
  assert.equal(countValue(waiting, "running"), "1");
  assert.equal(countValue(waiting, "reviewing"), "0");
  assert.match(waiting, /data-thinking-kind="subtask" data-thinking-id="D" data-thinking-attempt="d-1"/u);
  assert.match(waiting, /子任务 4：Delta 思考中/u);
  assert.match(waiting, /typing-dots/u);
  assert.doesNotMatch(waiting, /data-thinking-kind="main"|主任务 0% 思考中|已全部收口|member-status-reviewing">验收中|验收中（/u);
  const mainRunning = buildWithChat(waitingScheduler.snapshot(), {}, "# Loop chat\n", undefined, undefined, true);
  assert.equal(countValue(buildLoopGroupChatPanelContentPatch(mainRunning, 1).taskPanelHtml, "running"), "2");

  const queuedScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(queuedScheduler, "A", "a-1");
  dispatchAndFinish(queuedScheduler, "B", "b-1");
  dispatchAndFinish(queuedScheduler, "C", "c-1");
  const current = queuedScheduler.snapshot().currentReview;
  assert.ok(current);
  assert.equal(queuedScheduler.submitReview(current.eventId).ok, true);
  const queued = html(build(queuedScheduler.snapshot()));
  assert.match(queued, /data-loop-plus-phase="review_ready"/u);
  assert.match(queued, /data-loop-plus-status="review_pending"/u);
  assert.equal(countValue(queued, "running"), "0");
  assert.equal(countValue(queued, "queue"), "2");
  assert.equal(countValue(queued, "reviewing"), "0");
  assertLoopPlusDetailCardsHidden(queued);
  assert.match(queued, /已有子任务排队等待验收，当前验收尚未开始。任务不能视为已完成。/u);
  assert.doesNotMatch(queued, /已全部收口|member-status-reviewing">验收中|验收中（/u);

  const missing = html(build(undefined));
  assert.match(missing, /data-loop-plus-status="invalid"/u);
  assert.match(loopPlusPanel(missing), /<h2>任务状态<\/h2>/u);
  assert.doesNotMatch(missing, /<h2>任务<\/h2>/u);
  assert.match(missing, /快照缺失或损坏（missing）/u);
  assert.match(missing, /不能把该任务显示成空队列或已完成/u);
  assert.doesNotMatch(missing, /data-loop-plus-count=/u);
  assert.doesNotMatch(missing, /没有排队等待验收的项|已全部收口|member-status-reviewing">验收中|验收中（/u);

  const damaged = html(build({ version: 1 }));
  assert.match(damaged, /data-loop-plus-status="invalid"/u);
  assert.match(damaged, /快照缺失或损坏/u);
  assert.match(damaged, /不能把该任务显示成空队列或已完成/u);
  assert.doesNotMatch(damaged, /data-loop-plus-count=|已全部收口|member-status-reviewing">验收中|验收中（/u);
  assert.equal("statusBarHtml" in buildLoopGroupChatPanelContentPatch(build({ version: 1 }), 1), false);
  assert.doesNotMatch(damaged, /statusBarSlot|chat-status-bar/u);
});

test("renders the Loop+ status tags and keeps continuation waiting out of active counts", () => {
  const state = build(createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(), {
    subTasks: [
      { id: "A", title: "Alpha", status: "running", updatedAt: 11 },
      { id: "B", title: "Bravo", status: "completed", updatedAt: 12 },
      { id: "C", title: "Charlie", status: "blocked", updatedAt: 13 },
      { id: "D", title: "Delta", status: "completed", updatedAt: 14 },
      { id: "E", title: "Echo", status: "completed", updatedAt: 15 },
    ],
  });
  state.rounds[0].participants = [
    { id: "A", title: "子任务 1：Alpha", role: "subtask", status: "running" },
    { id: "B", title: "子任务 2：Bravo", role: "subtask", status: "reviewing" },
    { id: "C", title: "子任务 3：Charlie", role: "subtask", status: "blocked" },
    { id: "D", title: "子任务 4：Delta", role: "subtask", status: "acceptance_failed" },
    { id: "E", title: "子任务 5：Echo", role: "subtask", status: "no_acceptance" },
  ];
  const page = html(state);
  assert.deepEqual([...page.matchAll(/class="loop-plus-status-tag"[^>]*>([^<]+)<\/span>/gu)].map((match) => match[1]), [
    "运行中 1", "修复中 0", "等待返修 0", "验收中 1", "待验收 0", "待启动 0", "验收失败 1", "已阻塞 1", "已完成 1",
  ]);
  assert.match(page, /class="member-status-pending">已阻塞<\/span>/u);

  const failed = state.rounds[0].participants[3];
  const main = { id: "main", title: "主任务", role: "main" as const, status: "running" };
  state.rounds[0].participants.unshift(main);
  const latestRound = {
    ...state.rounds[0],
    participants: [{ ...main, status: "reviewing" }, { ...failed, status: "repairing" }],
  };
  state.rounds.push(latestRound);
  const repairing = html(state);
  assert.equal(countValue(repairing, "running"), "1");
  assert.equal(countValue(repairing, "reviewing"), "1");
  assert.equal(countValue(repairing, "repairing"), "1");
  assert.equal(countValue(repairing, "completed"), "1");
  assert.match(repairing, /data-loop-plus-tone="empty" data-loop-plus-count="acceptance_failed">验收失败 0<\/span>/u);

  latestRound.participants[1].status = "acceptance_passed";
  const passed = html(state);
  assert.equal(countValue(passed, "repairing"), "0");
  assert.equal(countValue(passed, "acceptance_failed"), "0");
  assert.equal(countValue(passed, "completed"), "2");
});

test("counts the paused main task together with a blocked subtask only after confirmed blockage", () => {
  const snapshot = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const finalSummary = buildLoopBlockerSummary(LOOP_BLOCKER_EXAMPLE);
  const state = build(snapshot, {
    status: "needs-review",
    loopPlusBlockReview: { state: "reviewed" },
    finalSummary,
    subTasks: [{ id: "main", title: "Blocked subtask", status: "blocked", updatedAt: 21 }],
  });
  assert.match(html(state), /aria-label="任务状态汇总"/u);
  assert.equal(countValue(html(state), "blocked"), "2");

  for (const overrides of [
    { status: "needs-review", loopPlusBlockReview: { state: "pending" }, finalSummary },
    { status: "needs-review", loopPlusBlockReview: { state: "reviewed" }, finalSummary: "协议错误" },
    { status: "error", loopPlusBlockReview: { state: "reviewed" }, finalSummary },
    { status: "running", loopPlusBlockReview: { state: "reviewed" }, finalSummary },
  ] satisfies Array<Partial<LoopTaskRecord>>) {
    assert.equal(countValue(html(build(snapshot, overrides)), "blocked"), "0");
  }
});

test("a deferred failed review shows the same member waiting for main dispatch after restoring the snapshot", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  const event = scheduler.snapshot().currentReview!;
  assert.ok(submitV2Review(scheduler, event.eventId, "failed").ok);
  const snapshot = scheduler.snapshot();
  snapshot.seenAttempts[0].repairDispatch = "main";
  const state = build(createLoopPlusScheduler({ snapshot }).snapshot(), {
    subTasks: [{ id: "A", title: "Alpha", status: "blocked", updatedAt: 22 }],
  });
  assert.equal(state.rounds[0].participants.find(item => item.id === "A")?.status, "waiting_repair");
  const page = html(state);
  assert.match(page, /<span class="member-status-pending">等待返修<\/span>/u);
  assert.equal(countValue(page, "waiting_repair"), "1");
  assert.equal(countValue(page, "repairing"), "0");
  assert.equal(countValue(page, "acceptance_failed"), "0");

  const restored = createLoopPlusScheduler({ snapshot });
  assert.ok(restored.applyControls([{ action: "close", subtaskId: "A",
    waitingRepair: { attemptId: "a-1", reason: "修复范围已被替代" } }]).ok);
  const discarded = build(restored.snapshot(), {
    subTasks: [{ id: "A", title: "Alpha", status: "blocked", updatedAt: 23 }],
  });
  assert.equal(discarded.rounds[0].participants.find(item => item.id === "A")?.status, "closed");
  assert.equal(countValue(html(discarded), "waiting_repair"), "0");
});

test("shows an in-place failed-acceptance repair without creating another member", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  const review = scheduler.snapshot().currentReview;
  assert.ok(review);
  assert.equal(submitV2Review(scheduler, review.eventId, "failed").ok, true);
  assert.equal(scheduler.dispatch([spec("A", "a-2", "Alpha repair")]).started.length, 1);
  const state = build(scheduler.snapshot(), {
    subTasks: [{ id: "A", title: "Alpha", status: "running", updatedAt: 22 }],
  });
  const participant = state.rounds[0].participants.filter((item) => item.role === "subtask");
  assert.equal(participant.length, 1);
  assert.equal(participant[0].id, "A");
  assert.equal(participant[0].status, "repairing");
  const page = html(state);
  assert.match(page, /<span class="member-status-repairing">修复中<\/span>/u);
  assert.match(page, /class="loop-plus-status-tag" data-loop-plus-count="repairing">修复中 1<\/span>/u);
  assert.match(page, /class="loop-plus-status-tag" data-loop-plus-tone="empty" data-loop-plus-count="running">运行中 0<\/span>/u);
  assert.equal(countValue(page, "repairing"), "1");
  assert.equal(countValue(page, "running"), "0");
  assert.match(page, /data-action="openSubtaskConversation" data-subtask-id="A"/u);
  assert.match(page, /\.member-status-repairing[\s\S]*--vscode-editorWarning-foreground/u);
  assert.ok(state.loopPlus?.ok);
  state.loopPlus.running[0].repairing = false;
  const staleRepairProjectionPage = html(state);
  assert.match(staleRepairProjectionPage, /data-action="openSubtaskConversation" data-subtask-id="A"/u);
  const waiting = build(scheduler.snapshot(), {
    subTasks: [{ id: "A", title: "Alpha", status: "running", updatedAt: 22, launchReservation: { attemptId: "a-2", state: "waiting" } }],
  });
  assert.equal(waiting.rounds[0].participants.find(item => item.id === "A")?.status, "pending");
  assert.ok(waiting.loopPlus?.ok && waiting.loopPlus.runningCount === 0 && waiting.loopPlus.pendingCount === 1);
  assert.equal(countValue(html(waiting), "repairing"), "0");
  const orphan = scheduler.finish({ subtaskId: "A", attemptId: "a-2", outcome: "unconfirmed", orphaned: true });
  assert.equal(orphan.applied, true);
  const queued = build(scheduler.snapshot(), { status: "stopped", subTasks: [{ id: "A", title: "Alpha", status: "blocked", updatedAt: 23 }] });
  assert.equal(queued.rounds[0].participants.find(item => item.id === "A")?.status, "queued_review");
  assert.ok(queued.loopPlus?.ok && queued.loopPlus.visibleReviewCount === 1);
  assert.match(html(queued), /子任务 1：Alpha<\/div>\s*<div class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收/u);
});

test("shows active repair reviews and resolves each failed state", () => {
  const queuedScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(queuedScheduler, "A", "a-1");
  const failedReview = queuedScheduler.snapshot().currentReview;
  assert.ok(failedReview);
  assert.equal(submitV2Review(queuedScheduler, failedReview.eventId, "failed").ok, true);
  assert.equal(queuedScheduler.dispatch([spec("B", "b-1")]).started.length, 1);
  queuedScheduler.dispatch([{ ...spec("A", "a-2"), writeFiles: spec("B", "b-1").writeFiles }]);
  assert.equal(queuedScheduler.snapshot().pending.length, 1);
  const queuedPage = html(build(queuedScheduler.snapshot()));
  assert.match(queuedPage, /子任务 1：Alpha[\s\S]*?<span class="member-status-pending">等待返修<\/span>/u);
  assert.equal(countValue(queuedPage, "repairing"), "0");
  assert.doesNotMatch(queuedPage, /data-action="openSubtaskConversation" data-subtask-id="A"/u);

  const completedScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(completedScheduler, "A", "a-1");
  const current = completedScheduler.snapshot().currentReview;
  assert.ok(current);
  const beforeLegacyNoRepair = completedScheduler.snapshot();
  assert.equal(completedScheduler.submitReviewBatch([current.eventId], [{
    eventId: current.eventId,
    acceptance: "failed",
    noRepairReason: "替代目标已经交付",
  }]).ok, false);
  assert.equal(completedScheduler.snapshot().currentReview?.eventId, current.eventId);
  assert.equal(completedScheduler.snapshot().seenAttempts.at(-1)?.acceptance, undefined);
  assert.equal(completedScheduler.snapshot().seenAttempts.at(-1)?.noRepairReason, undefined);
  assert.deepEqual(completedScheduler.snapshot(), beforeLegacyNoRepair);
  assert.equal(submitV2Review(completedScheduler, current.eventId, "failed", {
    reason: "替代目标尚未完成",
    repairGuidance: "继续同一子任务，补齐交付并复验。",
  }).ok, true);
  const completedPage = html(build(completedScheduler.snapshot()));
  assert.match(completedPage, /<span class="member-status-pending">等待返修<\/span>/u);
  assert.equal(countValue(completedPage, "completed"), "0");
  assert.equal(countValue(completedPage, "waiting_repair"), "1");
  assert.equal(completedScheduler.snapshot().seenAttempts.at(-1)?.acceptance, "failed");
  assert.equal(completedScheduler.snapshot().seenAttempts.at(-1)?.repairGuidance, "继续同一子任务，补齐交付并复验。");

  const successfulRepairScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(successfulRepairScheduler, "A", "a-1");
  const initialSuccessRepairReview = successfulRepairScheduler.snapshot().currentReview;
  assert.ok(initialSuccessRepairReview);
  assert.equal(submitV2Review(successfulRepairScheduler, initialSuccessRepairReview.eventId, "failed").ok, true);
  assert.equal(successfulRepairScheduler.dispatch([spec("A", "a-2", "Alpha repair")]).started.length, 1);
  successfulRepairScheduler.finish({ subtaskId: "A", attemptId: "a-2", outcome: "completed", detail: "修复完成" });
  const successfulRepairReview = successfulRepairScheduler.snapshot().currentReview;
  assert.ok(successfulRepairReview);
  const revalidatingPage = html(build(successfulRepairScheduler.snapshot()));
  assert.equal((revalidatingPage.match(/<span class="member-status-reviewing">验收中<\/span>/gu) ?? []).length, 2);
  assert.equal(submitV2Review(successfulRepairScheduler, successfulRepairReview.eventId, "passed").ok, true);
  const successfulRepairPage = html(build(successfulRepairScheduler.snapshot()));
  assert.match(successfulRepairPage, /<span class="member-status-passed">验收成功<\/span>/u);
  assert.equal(countValue(successfulRepairPage, "repairing"), "0");
  assert.equal(countValue(successfulRepairPage, "acceptance_failed"), "0");
  assert.equal(countValue(successfulRepairPage, "completed"), "1");

  const failedRepairScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(failedRepairScheduler, "A", "a-1");
  const initialReview = failedRepairScheduler.snapshot().currentReview;
  assert.ok(initialReview);
  assert.equal(submitV2Review(failedRepairScheduler, initialReview.eventId, "failed").ok, true);
  assert.equal(failedRepairScheduler.dispatch([spec("A", "a-2", "Alpha repair")]).started.length, 1);
  failedRepairScheduler.finish({ subtaskId: "A", attemptId: "a-2", outcome: "failed", detail: "repair failed" });
  const repairReview = failedRepairScheduler.snapshot().currentReview;
  assert.ok(repairReview);
  const awaitingRepairReview = html(build(failedRepairScheduler.snapshot()));
  assert.equal((awaitingRepairReview.match(/<span class="member-status-reviewing">验收中<\/span>/gu) ?? []).length, 2);
  assert.equal(submitV2Review(failedRepairScheduler, repairReview.eventId, "failed").ok, true);
  const failedRepairPage = html(build(failedRepairScheduler.snapshot()));
  assert.match(failedRepairPage, /<span class="member-status-pending">等待返修<\/span>/u);
  assert.equal(countValue(failedRepairPage, "waiting_repair"), "1");
  assert.equal(countValue(failedRepairPage, "acceptance_failed"), "0");
  assert.equal(failedRepairScheduler.snapshot().seenAttempts.at(-1)?.acceptance, "failed");
  assert.equal(countValue(failedRepairPage, "completed"), "0");
});

test("moves a repeated repair into the review count only for its active batch", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const rejectCurrentReview = () => {
    const review = scheduler.snapshot().currentReview;
    assert.equal(review?.subtaskId, "A");
    assert.ok(review);
    assert.equal(submitV2Review(scheduler, review.eventId, "failed").ok, true);
  };
  const assertRepairLabel = (label: string) => {
    const state = build(scheduler.snapshot());
    assert.equal(state.rounds[0].participants.find((participant) => participant.id === "A")?.status, "repairing");
    const patch = buildLoopGroupChatPanelContentPatch(state, 1);
    assert.deepEqual([...patch.rosterPanelHtml.matchAll(/class="member-status-repairing">([^<]+)<\/span>/gu)]
      .map((match) => match[1]), [label]);
    assert.match(patch.taskPanelHtml, /data-loop-plus-count="repairing">修复中 1<\/span>/u);
  };
  const assertQueuedRepairLabel = (label: string) => {
    const state = build(scheduler.snapshot());
    assert.equal(state.rounds[0].participants.find((participant) => participant.id === "A")?.status, "queued_review");
    const patch = buildLoopGroupChatPanelContentPatch(state, 1);
    assert.match(patch.rosterPanelHtml, new RegExp(`class="member-meta"[^>]*>(?:<span class="member-status-pending">)?${label}(?:<\\/span>)?<\\/div>`, "u"));
    assert.match(patch.taskPanelHtml, /data-loop-plus-count="queue">待验收 1<\/span>/u);
    assert.match(patch.taskPanelHtml, /data-loop-plus-count="repairing">修复中 0<\/span>/u);
  };

  dispatchAndFinish(scheduler, "A", "initial");
  rejectCurrentReview();
  dispatchAndFinish(scheduler, "A", "first-repair");
  rejectCurrentReview();

  dispatchAndFinish(scheduler, "C", "other-review");
  assert.equal(scheduler.dispatch([{ ...spec("B", "unrelated"), requiresAcceptance: false }]).started.length, 1);
  scheduler.dispatch([{ ...spec("A", "second-repair"), writeFiles: spec("B", "unrelated").writeFiles }]);
  assert.equal(scheduler.snapshot().pending[0]?.attemptId, "second-repair");
  const pendingRepair = build(scheduler.snapshot());
  assert.equal(pendingRepair.rounds[0].participants.find((participant) => participant.id === "A")?.status, "waiting_repair");
  const pendingPatch = buildLoopGroupChatPanelContentPatch(pendingRepair, 1);
  assert.match(pendingPatch.rosterPanelHtml, /class="member-status-pending">等待返修<\/span>/u);
  assert.match(pendingPatch.taskPanelHtml, /data-loop-plus-count="repairing">修复中 0<\/span>/u);
  assert.equal(scheduler.finish({ subtaskId: "B", attemptId: "unrelated", outcome: "completed" }).applied, true);
  assert.equal(scheduler.snapshot().running[0]?.attemptId, "second-repair");
  assertRepairLabel("修复中 x2");
  assert.equal(scheduler.finish({ subtaskId: "A", attemptId: "second-repair", outcome: "completed" }).applied, true);
  assertQueuedRepairLabel("待验收 x2");

  const snapshot = scheduler.snapshot();
  assert.ok(snapshot.currentReview);
  assert.equal(snapshot.currentReview.subtaskId, "C");
  assert.equal(snapshot.reviewQueue[0]?.subtaskId, "A");
  const bothReviews = build(snapshot, {}, [snapshot.currentReview.eventId, snapshot.reviewQueue[0].eventId]);
  const patch = buildLoopGroupChatPanelContentPatch(bothReviews, 2);
  assert.match(patch.rosterPanelHtml, /class="member-status-reviewing">验收中 x2<\/span>/u);
  assert.match(patch.taskPanelHtml, /data-loop-plus-count="reviewing">验收中 2<\/span>/u);
  assert.match(patch.taskPanelHtml, /data-loop-plus-count="repairing">修复中 0<\/span>/u);

  assert.equal(submitV2Review(scheduler, snapshot.currentReview.eventId, "passed").ok, true);
  assert.equal(scheduler.claimNextReview().item?.eventId, snapshot.reviewQueue[0].eventId);
  const splitEvent = scheduler.snapshot().currentReview!.eventId;
  assert.equal(submitV2Review(scheduler, splitEvent, "failed").ok, false);
  assert.equal(submitV2Review(scheduler, splitEvent, "failed", { repairParts: [
    { title: "解析", prompt: "校验输入", verification: "空输入报错" },
    { title: "转换", prompt: "转换数据", verification: "输出保序" },
  ] }).ok, true);
  const splitState = build(scheduler.snapshot());
  assert.equal(splitState.rounds[0].participants.find(participant => participant.id === "A")?.status, "waiting_split");
  assert.equal(countValue(html(splitState), "repairing"), "0");
  assert.equal(countValue(html(splitState), "waiting_split"), "1");

  // A previously persisted third repair can still be displayed after upgrading.
  dispatchAndFinish(scheduler, "D", "review-ahead-of-third-repair");
  const legacy = scheduler.snapshot();
  const failed = legacy.seenAttempts.find(item => item.attemptId === "second-repair")!;
  delete failed.repairParts;
  delete failed.repairRequired;
  legacy.running.push({ ...spec("A", "third-repair"), title: null, conflictGroup: null, state: "running" });
  legacy.seenAttempts.push({ subtaskId: "A", attemptId: "third-repair", disposition: "open", repairOfAttemptId: "second-repair" });
  const restored = createLoopPlusScheduler({ snapshot: legacy });
  const runningLegacy = build(restored.snapshot());
  assert.equal(runningLegacy.rounds[0].participants.find(participant => participant.id === "A")?.status, "repairing");
  assert.match(buildLoopGroupChatPanelContentPatch(runningLegacy, 3).rosterPanelHtml, /class="member-status-repairing">修复中 x3<\/span>/u);
  assert.equal(countValue(html(runningLegacy), "repairing"), "1");

  assert.equal(restored.finish({ subtaskId: "A", attemptId: "third-repair", outcome: "completed" }).applied, true);
  const queuedLegacy = restored.snapshot();
  assert.equal(queuedLegacy.currentReview?.subtaskId, "D");
  assert.equal(queuedLegacy.reviewQueue[0]?.subtaskId, "A");
  const queuedLegacyState = build(queuedLegacy, {}, [queuedLegacy.currentReview!.eventId]);
  assert.equal(queuedLegacyState.rounds[0].participants.find(participant => participant.id === "A")?.status, "queued_review");
  const legacyPatch = buildLoopGroupChatPanelContentPatch(queuedLegacyState, 3);
  assert.match(legacyPatch.rosterPanelHtml, /class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收 x3(?:<\/span>)?<\/div>/u);
  assert.match(legacyPatch.taskPanelHtml, /data-loop-plus-count="queue">待验收 1<\/span>/u);
  assert.match(legacyPatch.taskPanelHtml, /data-loop-plus-count="repairing">修复中 0<\/span>/u);
});

test("renders stopped and resumed Loop+ snapshots in the group chat", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  dispatchAndFinish(scheduler, "B", "b-1");
  assert.equal(scheduler.stopParent().reason, "stopped");
  const stoppedState = build(scheduler.snapshot(), { status: "stopped", userStopSource: "group-chat" });
  stoppedState.task.canSupplement = true;
  const stoppedPage = html(stoppedState);
  assert.match(stoppedPage, /data-loop-plus-status="stopped"/u);
  assert.match(stoppedPage, /用户已中止主任务。待验收项已保留/u);
  assertLoopPlusDetailCardsHidden(stoppedPage);
  assert.equal((stoppedPage.match(/<div class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收(?:<\/span>)?<\/div>/gu) ?? []).length, 2);
  assert.doesNotMatch(stoppedPage, /验收已暂停|member-status-reviewing">验收中|验收中（|思考中/u);
  const actionBar = stoppedPage.match(/<div class="actions" id="panelActions">([\s\S]*?)<\/div>\s*<\/header>/u)?.[1] ?? "";
  const actions = Array.from(actionBar.matchAll(/data-action="([^"]+)"/gu), match => match[1]);
  assert.doesNotMatch(actionBar, /data-action="(?:askMainModel|supplementTask)"/u);
  assert.match(actionBar, /data-action="newTaskContinue"[^>]*>新任务继续<\/button>/u);
  assert.equal(actions.at(-1), "newTaskContinue");
  assert.match(stoppedPage, /<button[^>]*data-action="continueTask"/u);
  assert.doesNotMatch(stoppedPage, /<button[^>]*data-action="stopTask"/u);

  const resumedResult = scheduler.resumeParent();
  assert.equal(resumedResult.reason, "resumed");
  const resumedPage = html(build(scheduler.snapshot()));
  assert.match(resumedPage, /data-loop-plus-phase="review_ready"/u);
  assert.match(resumedPage, /data-loop-plus-status="review_pending"/u);
  assert.doesNotMatch(loopPlusPanel(resumedPage), /data-loop-plus-field="(?:mode|phase|wake)"/u);
  assertLoopPlusDetailCardsHidden(resumedPage);
  assert.match(resumedPage, /已有子任务排队等待验收，当前验收尚未开始。任务不能视为已完成。/u);
  assert.equal((resumedPage.match(/<div class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收(?:<\/span>)?<\/div>/gu) ?? []).length, 3);
  assert.doesNotMatch(resumedPage, /member-status-reviewing">验收中|验收中（|已全部收口|思考中/u);
});

test("shows the Loop+ main reviewer animation in the shared group chat", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "B", "b-1");
  const state = buildLoopGroupChatPanelStateWithDeps(task(scheduler.snapshot(), {
    status: "running",
  }), {
    collectRunningLoopTaskIds: () => new Set<string>(),
    readTextFileIfNonEmpty: () => "# Loop+ 群聊\n",
    fileExists: () => false,
    writeTextFileEnsuringDir: () => false,
    getActiveLoopSubtaskIds: () => [],
    getActiveReviewEventIds: () => [scheduler.snapshot().currentReview?.eventId ?? ""].filter(Boolean),
    buildLoopCompletedConclusionAndSummaryMarkdown: () => "done",
    t: (key: string) => key,
  });
  const page = html(state);
  assert.match(page, /<h1 id="panelHeading">Loop\+ 群聊<\/h1>/u);
  assertLoopPlusDetailCardsHidden(page);
  assert.match(page, /data-thinking-kind="main" data-thinking-id="main"/u);
  assert.match(page, /主任务 0% 思考中/u);
  assert.doesNotMatch(page, /data-thinking-kind="moderator"|裁判主持人 思考中|红蓝辩论群聊/u);
  assert.doesNotMatch(page, /<p id="panelSubtitle">[^<]*事件驱动逐项验收/u);
});

test("shows parallel acceptance in the active Loop+ review status and summary", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "B", "b-1");
  const state = buildWithChat(scheduler.snapshot(), { status: "running" }, "# Loop+ 群聊\n", undefined, [], false, true);
  const page = html(state);

  assert.equal(state.loopPlus?.ok && state.loopPlus.parallelReviewPhase, "running");
  assert.match(page, /data-loop-plus-field="activity"[^]*?并行验收/u);
  assert.match(page, /data-loop-plus-count="parallel_reviewing">并行验收 1/u);
  assert.match(page, /<div class="member-name">子任务 2：Bravo<\/div>\s*<div class="member-meta"[^>]*><span class="member-status-reviewing">并行验收<\/span><\/div>/u);
});

test("shows all three subtask deliveries in one parallel reviewer batch as active", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  dispatchAndFinish(scheduler, "B", "b-1");
  dispatchAndFinish(scheduler, "C", "c-1");
  const snapshot = scheduler.snapshot();
  const frozenEventIds = [snapshot.currentReview, ...snapshot.reviewQueue]
    .flatMap((item) => item ? [item.eventId] : []);
  const state = buildWithChat(snapshot, { status: "running" }, "# Loop+ 群聊\n", frozenEventIds, [], false, true);
  const page = html(state);

  assert.deepEqual(state.loopPlus?.ok && state.loopPlus.activeReviewEventIds, frozenEventIds);
  assert.match(page, /并行验收（子任务 1：Alpha、子任务 2：Bravo、子任务 3：Charlie）。/u);
  assert.equal((page.match(/<span class="member-status-reviewing">并行验收<\/span>/gu) ?? []).length, 3);
  assert.equal(countValue(page, "parallel_reviewing"), "3");
  assert.equal(countValue(page, "queue"), "0");
});

test("activity, summary and members distinguish verified receipt handoff from fallback", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "B", "b-1");
  const state = buildWithChat(scheduler.snapshot(), { status: "running" }, "# Loop+ 群聊\n");
  assert.ok(state.loopPlus?.ok);
  for (const [phase, parentLabel, childLabel, countKey] of [
    ["verifying", "并行验收", "并行验收", "parallel_reviewing"],
    ["main-verdict", "补充需求", "并行验收", "parallel_reviewing"],
    ["fallback", "验收中", "验收中", "reviewing"],
  ] as const) {
    state.loopPlus.parallelReviewPhase = phase;
    for (const page of [html(state), buildLoopGroupChatPanelContentPatch(state, 2).taskPanelHtml]) {
      assert.ok(page.includes(`class="meta-value">${parentLabel}（子任务 2：Bravo）。`));
      assert.ok(page.includes(`data-loop-plus-count="${countKey}">${childLabel} 1`));
      assert.doesNotMatch(page, /data-loop-plus-count="[^"]+">补充需求/u);
    }
    const roster = buildLoopGroupChatPanelContentPatch(state, 2).rosterPanelHtml;
    assert.match(roster, new RegExp(`<div class="member-name">子任务 2：Bravo</div>\\s*<div class="member-meta"[^>]*><span class="member-status-reviewing">${childLabel}</span>`));
  }
});

test("child review labels and counts follow each active event's source through receipt and fallback phases", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  for (const id of ["A", "B", "C", "D"]) dispatchAndFinish(scheduler, id, `${id}-1`);
  scheduler.dispatch([spec("E", "E-1"), spec("F", "F-1")]);
  const snapshot = scheduler.snapshot();
  const ids = [snapshot.currentReview, ...snapshot.reviewQueue].flatMap((item) => item ? [item.eventId] : []);
  const state = buildWithChat(snapshot, {
    subTasks: ["A", "B", "C", "D", "E", "F"].map((id) => ({ id, title: id, status: "completed" })),
  }, "# Loop+ 群聊\n", ids.slice(0, 3));
  assert.ok(state.loopPlus?.ok);
  state.loopPlus.parallelReviewProgress = {
    deliveries: 4, slots: 2, started: 2, startedEventIds: [ids[0], ids[1], ids[3]],
    fallback: [{ eventIds: [ids[1]], reason: "timeout" }],
  };
  // Old roster rows must not add another delivery to the current counts.
  state.rounds.unshift({ ...state.rounds[0], participants: [{ id: "A", role: "subtask", title: "old A", status: "running" }] });
  for (const [phase, parentLabel] of [["verifying", "并行验收"], ["main-verdict", "补充需求"], ["fallback", "验收中"]] as const) {
    state.loopPlus.parallelReviewPhase = phase;
    const expected = [phase === "fallback" ? "验收中" : "并行验收", "验收中", "验收中", "待验收", "运行中", "待启动"];
    const patch = buildLoopGroupChatPanelContentPatch(state, 2);
    for (const page of [html(state), patch.taskPanelHtml]) {
      assert.ok(page.includes(`class="meta-value">${parentLabel}（`));
      assert.equal(countValue(page, "reviewing"), phase === "fallback" ? "3" : "2");
      if (phase !== "fallback") assert.equal(countValue(page, "parallel_reviewing"), "1");
      assert.equal(countValue(page, "queue"), "1");
      assert.equal(countValue(page, "running"), "1");
      assert.equal(countValue(page, "pending"), "1");
      assert.doesNotMatch(page, /data-loop-plus-count="[^"]+">补充需求/u);
    }
    for (const roster of [html(state), patch.rosterPanelHtml]) {
      expected.forEach((label, index) => {
        assert.match(roster, new RegExp(`子任务 ${index + 1}：${"ABCDEF"[index]}</div>\\s*<div class="member-meta"[^>]*><span class="member-status-[^"]+">${label}</span>`));
      });
    }
  }
});

test("a preparing parallel batch stays queued until reviewer sessions actually start", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  const eventId = scheduler.snapshot().currentReview?.eventId;
  assert.ok(eventId);
  const state = buildWithChat(scheduler.snapshot(), { status: "running" }, "# Loop+ 群聊\n", [], [], false);
  assert.ok(state.loopPlus?.ok);
  state.loopPlus.parallelReviewPhase = "preparing";
  state.loopPlus.parallelReviewProgress = { deliveries: 1, slots: 1, started: 0, startedEventIds: [], fallback: [] };

  const page = html(state);
  assert.equal(state.loopPlus.activeReviewEventIds?.length, 0);
  assert.match(page, /data-loop-plus-status="review_pending"/u);
  assert.match(page, /data-loop-plus-field="activity"[^]*?class="meta-value">并行验收<\/div>/u);
  assert.equal(countValue(page, "reviewing"), "0");
  assert.equal(countValue(page, "queue"), "1");
  assert.match(page, /<div class="member-name">子任务 1：Alpha<\/div>\s*<div class="member-meta"[^>]*><span class="member-status-pending">待验收<\/span><\/div>/u);
  assert.match(page, /1 项交付，0\/1 个验收会话已启动/u);
});

test("only started reviewer deliveries are counted when a running batch has gaps", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  for (const [id, attempt] of [["A", "a-1"], ["B", "b-1"], ["C", "c-1"]]) dispatchAndFinish(scheduler, id, attempt);
  const snapshot = scheduler.snapshot();
  const ids = [snapshot.currentReview, ...snapshot.reviewQueue].flatMap(item => item ? [item.eventId] : []);
  const state = buildWithChat(snapshot, { status: "running" }, "# Loop+ 群聊\n", [ids[2]], [], false, true);
  const page = html(state);

  assert.deepEqual(state.loopPlus?.ok && state.loopPlus.activeReviewEventIds, [ids[2]]);
  assert.equal(countValue(page, "parallel_reviewing"), "1");
  assert.equal(countValue(page, "queue"), "2");
  assert.match(page, /并行验收（子任务 3：Charlie）。/u);
  assert.doesNotMatch(page, /并行验收（子任务 1：Alpha/u);
  assert.doesNotMatch(page, /并行验收（子任务 2：Bravo/u);
});

test("a nine-event fallback batch reports zero active parallel reviewers", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  for (let index = 0; index < 9; index += 1) {
    dispatchAndFinish(scheduler, `delivery-${index}`, `attempt-${index}`);
  }
  const snapshot = scheduler.snapshot();
  const eventIds = [snapshot.currentReview, ...snapshot.reviewQueue]
    .flatMap(item => item ? [item.eventId] : []);
  assert.equal(eventIds.length, 9);

  const state = buildWithChat(snapshot, { status: "running" }, "# Loop+ 群聊\n", [], [], false, true);
  assert.ok(state.loopPlus?.ok);
  state.loopPlus.parallelReviewPhase = "fallback";
  state.loopPlus.parallelReviewProgress = {
    deliveries: eventIds.length,
    slots: 3,
    started: 0,
    startedEventIds: [],
    fallback: [],
  };

  const page = html(state);
  assert.equal(state.loopPlus.visibleReviewCount, 9);
  assert.deepEqual(state.loopPlus.activeReviewEventIds, []);
  assert.equal(countValue(page, "reviewing"), "0");
  assert.match(page, /验收中/u);
  assert.doesNotMatch(page, /验收中（子任务/u);
});

test("ordinary review after a nine-delivery fallback shows four active members and five waiting", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const subTasks = Array.from({ length: 9 }, (_, index) => {
    const id = `delivery-${index}`;
    dispatchAndFinish(scheduler, id, `attempt-${index}`);
    return { id, title: id, status: "completed" as const };
  });
  const events = scheduler.prepareReviewBatch(9, true).items.map(item => item.eventId);
  const active = scheduler.fallbackToMainReview(events);
  assert.deepEqual(active, events.slice(0, 4));
  const state = build(scheduler.snapshot(), { subTasks }, active);
  assert.ok(state.loopPlus?.ok);
  state.loopPlus.parallelReviewPhase = "fallback";
  const page = html(state);
  assert.equal(countValue(page, "reviewing"), "4");
  assert.equal(countValue(page, "queue"), "5");
});

test("the active roster shows session counts and the reason for a material fallback", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "B", "b-1");
  const state = buildWithChat(scheduler.snapshot(), { status: "running" }, "# Loop+ 群聊\n", undefined, [], false, true);
  assert.ok(state.loopPlus?.ok);
  state.loopPlus.parallelReviewProgress = { deliveries: 1, started: 0, slots: 1, startedEventIds: [], fallback: [] };
  assert.match(html(state), /1 项交付，0\/1 个验收会话已启动/u);
  const id = state.loopPlus.activeReviewEventIds![0];
  state.loopPlus.parallelReviewPhase = "fallback";
  state.loopPlus.parallelReviewProgress = { deliveries: 1, started: 0, slots: 0, startedEventIds: [],
    fallback: [{ eventIds: [id], reason: "material-declaration-invalid" }] };
  assert.match(html(state), /1 项转主审（交付路径超出可验收范围，material-declaration-invalid）/u);
});

test("reports whether the parallel-review status reached the group-chat Webview", async () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "B", "b-1");
  const state = buildWithChat(scheduler.snapshot(), { status: "running" }, "# Loop+ 群聊\n", undefined, [], false, true);
  const vscode = require("vscode") as typeof import("vscode");
  const previousCreate = vscode.window.createWebviewPanel;
  const deliveries: string[] = [];
  let receiveMessage: ((message: unknown) => void) | undefined;
  const postedMessages: unknown[] = [];
  vscode.window.createWebviewPanel = (() => ({
    title: "",
    webview: {
      cspSource: "self",
      html: "",
      postMessage: async (message: unknown) => { postedMessages.push(message); return true; },
      onDidReceiveMessage: (listener: (message: unknown) => void) => {
        receiveMessage = listener;
        return { dispose: () => undefined };
      },
    },
    reveal: () => undefined,
    onDidDispose: () => ({ dispose: () => undefined }),
  })) as unknown as typeof vscode.window.createWebviewPanel;
  try {
    const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, {
      onMessage: () => undefined,
      onLoopPlusReviewPanelUpdate: (_state, delivery) => deliveries.push(delivery),
    });
    panel.show(state);
    panel.update(state);
    assert.deepEqual(deliveries, ["html-installed", "waiting-dom-ready"]);
    receiveMessage?.({ type: "loopGroupChatChat:domReady", generation: 1 });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(deliveries, ["html-installed", "waiting-dom-ready", "content-patch-sent"]);
    const contentPatch = postedMessages.find((message): message is { type: string; taskPanelHtml: string } => (
      typeof message === "object" && message !== null
      && (message as { type?: unknown }).type === "loopGroupChatChat:contentPatch"
    ));
    assert.ok(contentPatch, "Webview should receive a content patch after DOM readiness");
    assert.match(contentPatch.taskPanelHtml, /data-loop-plus-count="parallel_reviewing">并行验收 1<\/span>/u);
  } finally {
    vscode.window.createWebviewPanel = previousCreate;
  }
});

test("renders a paused Loop+ review separately from active review and restores it after continue", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1", "report-A");
  dispatchAndFinish(scheduler, "B", "b-1", "report-B");
  assert.equal(scheduler.dispatch([spec("D", "d-1")]).started[0]?.subtaskId, "D");
  assert.equal(scheduler.dispatch([spec("E", "e-1")]).started.length, 0);
  const snapshot = scheduler.snapshot();
  const before = JSON.stringify(snapshot);
  const held = build(snapshot, { status: "needs-review", activeSubtaskIds: [] });
  assert.equal(JSON.stringify(snapshot), before);
  assert.equal(held.loopPlus?.ok, true);
  if (!held.loopPlus?.ok) {
    return;
  }
  assert.equal(held.loopPlus.activity, "paused");
  assert.equal(held.loopPlus.phase, "reviewing");
  const heldPage = html(held);
  assert.match(heldPage, /data-loop-plus-status="paused"/u);
  assert.match(heldPage, /data-loop-plus-phase="reviewing"/u);
  assert.match(heldPage, /任务已暂停。十分钟巡检仅在 AI 助手中主任务标签仍打开且中断不超过一小时时自动恢复/u);
  const erroredPage = html(build(snapshot, { status: "error" }));
  assert.match(erroredPage, /data-loop-plus-status="paused"/u);
  assert.match(erroredPage, /data-loop-plus-phase="reviewing"/u);
  assert.match(erroredPage, /上次执行遇到错误。十分钟巡检/u);
  for (const page of [heldPage, erroredPage]) {
  assert.match(page, /<div class="member-name">子任务 1：Alpha<\/div>\s*<div class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收(?:<\/span>)?<\/div>/u);
  assert.match(page, /<div class="member-name">子任务 2：Bravo<\/div>\s*<div class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收(?:<\/span>)?<\/div>/u);
    assert.doesNotMatch(page, /<div class="member-meta"[^>]*>验收已暂停<\/div>|member-status-reviewing">验收中|验收中（/u);
  }
  assert.equal(countValue(heldPage, "queue"), "2");
  assert.equal(countValue(heldPage, "reviewing"), "0");
  assert.equal(countValue(heldPage, "running"), "1");
  assert.equal(countValue(heldPage, "pending"), "1");
  assertLoopPlusDetailCardsHidden(heldPage);
  assert.match(heldPage, /任务已暂停/u);
  assert.match(heldPage, /data-thinking-kind="subtask" data-thinking-id="D" data-thinking-attempt="d-1"/u);
  assert.match(heldPage, /子任务 4：Delta 思考中/u);
  assert.doesNotMatch(heldPage, /data-thinking-kind="main"|主任务 0% 思考中|member-status-reviewing">验收中|验收中（|已全部收口/u);
  assert.match(heldPage, /<button[^>]*data-action="continueTask"/u);
  assert.doesNotMatch(heldPage, /<button[^>]*data-action="stopTask"/u);

  const resumedPage = html(build(snapshot, { status: "running", activeSubtaskIds: [] }));
  assert.equal(JSON.stringify(snapshot), before);
  assert.match(resumedPage, /data-loop-plus-status="reviewing"/u);
  assert.match(resumedPage, /data-loop-plus-phase="reviewing"/u);
  assert.match(resumedPage, /验收中（子任务 1：Alpha）。/u);
  assert.match(resumedPage, /<div class="member-name">子任务 1：Alpha<\/div>\s*<div class="member-meta"[^>]*><span class="member-status-reviewing">验收中<\/span><\/div>/u);
  assert.match(resumedPage, /<div class="member-name">子任务 2：Bravo<\/div>\s*<div class="member-meta"[^>]*>(?:<span class="member-status-pending">)?待验收(?:<\/span>)?<\/div>/u);
  assert.doesNotMatch(resumedPage, /尝试|已验收尝试/u);
  assertLoopPlusDetailCardsHidden(resumedPage);
  assert.match(resumedPage, /子任务 4：Delta 思考中/u);
  assert.match(resumedPage, /主任务 0% 思考中/u);
  assert.doesNotMatch(resumedPage, /自动验收已暂停/u);
  assert.match(resumedPage, /<button[^>]*data-action="stopTask"/u);
  assert.doesNotMatch(resumedPage, /<button[^>]*data-action="continueTask"/u);

  const queueScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(queueScheduler, "A", "a-1");
  dispatchAndFinish(queueScheduler, "B", "b-1");
  const current = queueScheduler.snapshot().currentReview;
  assert.ok(current);
  assert.equal(queueScheduler.submitReview(current.eventId).ok, true);
  const queueSnapshot = queueScheduler.snapshot();
  const queueBefore = JSON.stringify(queueSnapshot);
  const queuedPage = html(build(queueSnapshot, { status: "error", activeSubtaskIds: [] }));
  assert.equal(JSON.stringify(queueSnapshot), queueBefore);
  assert.match(queuedPage, /data-loop-plus-status="paused"/u);
  assert.match(queuedPage, /data-loop-plus-phase="review_ready"/u);
  assert.match(queuedPage, /上次执行遇到错误。十分钟巡检/u);
  assert.equal(countValue(queuedPage, "queue"), "1");
  assert.equal(countValue(queuedPage, "reviewing"), "0");
  assertLoopPlusDetailCardsHidden(queuedPage);
  assert.doesNotMatch(queuedPage, /member-status-reviewing">验收中|验收中（|思考中|已全部收口/u);
  assert.match(queuedPage, /<button[^>]*data-action="continueTask"/u);

  const queueResumedPage = html(build(queueSnapshot, { status: "running", activeSubtaskIds: [] }));
  assert.equal(JSON.stringify(queueSnapshot), queueBefore);
  assert.match(queueResumedPage, /data-loop-plus-status="review_pending"/u);
  assert.match(queueResumedPage, /data-loop-plus-phase="review_ready"/u);
  assert.match(queueResumedPage, /已有子任务排队等待验收，当前验收尚未开始。任务不能视为已完成。/u);
  assert.doesNotMatch(queueResumedPage, /自动验收已暂停|member-status-reviewing">验收中|验收中（|思考中/u);

  assert.equal(scheduler.stopParent().reason, "stopped");
  const stoppedPage = html(build(scheduler.snapshot(), { status: "needs-review" }));
  assert.match(stoppedPage, /data-loop-plus-status="stopped"/u);
  assert.match(stoppedPage, /data-loop-plus-phase="stopped"/u);
  assertLoopPlusDetailCardsHidden(stoppedPage);
  assert.match(stoppedPage, /data-thinking-kind="subtask" data-thinking-id="D"/u);
  assert.match(stoppedPage, /子任务 4：Delta 思考中/u);
  assert.doesNotMatch(stoppedPage, /data-thinking-kind="main"|自动验收已暂停|member-status-reviewing">验收中|验收中（|主任务 0% 思考中/u);

  const completedScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(completedScheduler.complete().ok, true);
  const completedPage = html(build(completedScheduler.snapshot(), { status: "error" }));
  assert.match(completedPage, /data-loop-plus-status="completed"/u);
  assert.equal(countValue(completedPage, "completed"), "1");
  assert.match(completedPage, /Loop\+ 已全部收口。/u);
  assert.doesNotMatch(completedPage, /自动验收已暂停|member-status-reviewing">验收中|验收中（/u);

  const missingPage = html(build(undefined, { status: "needs-review" }));
  assert.match(missingPage, /data-loop-plus-status="invalid"/u);
  assert.match(missingPage, /快照缺失或损坏（missing）/u);
  assert.doesNotMatch(missingPage, /自动验收已暂停|member-status-reviewing">验收中|验收中（|data-loop-plus-count=/u);
});

test("renders an interrupted idle Loop+ task as paused with explicit continuation", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const state = buildWithChat(scheduler.snapshot(), {
    status: "stopped",
    runtimeInterrupted: true,
    loopPlusProgressPercent: 92,
    subTasks: [],
  }, "# Loop chat\n\nhello\n", undefined, []);

  assert.equal(state.task.progressPercent, 92);
  assert.equal(state.task.canContinue, true);
  const page = html(state);
  assert.match(page, /data-loop-plus-status="paused"/u);
  assert.match(page, /data-loop-plus-phase="idle"/u);
  assert.match(page, /任务已暂停。十分钟巡检仅在 AI 助手中主任务标签仍打开且中断不超过一小时时自动恢复/u);
  assert.match(page, /<button[^>]*data-action="continueTask"/u);
  assert.doesNotMatch(page, /<button[^>]*data-action="stopTask"/u);
});

test("shows one execution animation for every running Loop+ subtask without pretending the waiting main task is generating", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  const dispatched = scheduler.dispatch([spec("D", "d-1"), spec("E", "e-1")]);
  assert.deepEqual(dispatched.started.map((item) => item.subtaskId), ["D", "E"]);
  const page = html(build(scheduler.snapshot()));
  assert.match(page, /data-loop-plus-status="waiting"/u);
  assert.match(page, /class="meta-value">等待子任务<\/div>/u);
  const delta = page.indexOf('data-thinking-kind="subtask" data-thinking-id="D" data-thinking-attempt="d-1"');
  const echo = page.indexOf('data-thinking-kind="subtask" data-thinking-id="E" data-thinking-attempt="e-1"');
  assert.ok(delta >= 0 && echo > delta);
  assert.match(page, /子任务 4：Delta 思考中/u);
  assert.match(page, /子任务 5：Echo 思考中/u);
  assert.equal(page.match(/data-thinking-kind="subtask"/gu)?.length, 2);
  assert.equal(page.match(/data-thinking-kind="subtask"[^>]*>[\s\S]*?<span class="typing-dots"/gu)?.length, 2);
  assert.doesNotMatch(page, /data-thinking-kind="main"|主任务 0% 思考中|member-status-reviewing">验收中|验收中（/u);
});

test("renders short default and optional acceptance reasons in the group chat bubble", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const section = buildLoopPlusAcceptanceFeedbackSection({
    subtaskTitles: ["修复空值分支"],
    checks: loopPlusAcceptanceChecksFixture({ "dispatched work": { passed: false, detail: "新增断言失败，需要修复空值分支" } }),
    snapshot: { id: "plan-a", name: "安全加严", checks: ["security"], otherText: "", systemDefault: false },
    planResults: [{ key: "security", passed: true, reason: "输入边界已校验，日志不含令牌" }],
  });
  assert.ok(section);
  const page = html(buildWithChat(scheduler.snapshot(), {}, `# Loop+ chat\n\n## ${section.heading}\n\n${section.body}\n`));
  assert.match(page, /\| 审查内容 \| 审查结果 \|/u);
  assert.match(page, /\*\*修复空值分支\*\*[\s\S]*\*\*整体验收结果：❌ 未通过\*\*[\s\S]*\| 审查内容/u);
  assert.doesNotMatch(page, /\*\*子任务：修复空值分支\*\*/u);
  assert.doesNotMatch(page, /\| 验收事件|\| 整体验收结果/u);
  assert.match(page, /\| 实现完整性 \| ❌ 新增断言失败，需要修复空值分支 \|/u);
  assert.match(page, /\| 附加审查：安全审查 \| ✅ 输入边界已校验，日志不含令牌 \|/u);
  assert.doesNotMatch(page, /\*\*附加审查\*\*/u);
});

test("shows acceptance passed or failed instead of reviewed attempts", () => {
  const passedScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(passedScheduler, "A", "a-1");
  const passedCurrent = passedScheduler.snapshot().currentReview;
  assert.ok(passedCurrent);
  assert.equal(passedScheduler.submitReview(passedCurrent.eventId).ok, true);
  const passedPage = html(build(passedScheduler.snapshot()));
  assertLoopPlusDetailCardsHidden(passedPage);
  assert.match(passedPage, /子任务 1：Alpha/u);
  assert.match(passedPage, /<span class="member-status-passed">验收成功<\/span>/u);
  assert.equal(countValue(passedPage, "completed"), "1");
  assert.doesNotMatch(passedPage, /子任务 1：Alpha · 验收成功/u);
  assert.doesNotMatch(passedPage, /尝试|已验收尝试/u);

  const failedScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(failedScheduler.dispatch([spec("B", "b-1")]).started.length, 1);
  const failedFinish = failedScheduler.finish({
    subtaskId: "B",
    attemptId: "b-1",
    outcome: "failed",
    detail: "boom",
  });
  assert.equal(failedFinish.applied, true);
  const failedCurrent = failedScheduler.snapshot().currentReview;
  assert.ok(failedCurrent);
  assert.equal(failedScheduler.submitReview(failedCurrent.eventId).ok, true);
  const failedPage = html(build(failedScheduler.snapshot()));
  assertLoopPlusDetailCardsHidden(failedPage);
  assert.match(failedPage, /子任务 2：Bravo/u);
  assert.match(failedPage, /<span class="member-status-failed">验收失败<\/span>/u);
  assert.equal(countValue(failedPage, "acceptance_failed"), "1");
  assert.doesNotMatch(failedPage, /子任务 2：Bravo · 验收失败/u);
  assert.doesNotMatch(failedPage, /验收成功|尝试/u);

  const stoppedScheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(stoppedScheduler.dispatch([spec("C", "c-1")]).started.length, 1);
  assert.equal(stoppedScheduler.finish({
    subtaskId: "C",
    attemptId: "c-1",
    outcome: "stopped",
  }).applied, true);
  const stoppedCurrent = stoppedScheduler.snapshot().currentReview;
  assert.ok(stoppedCurrent);
  assert.equal(stoppedScheduler.submitReview(stoppedCurrent.eventId).ok, true);
  const stoppedPage = html(build(stoppedScheduler.snapshot()));
  assertLoopPlusDetailCardsHidden(stoppedPage);
  assert.match(stoppedPage, /子任务 3：Charlie/u);
  assert.match(stoppedPage, /<span class="member-status-failed">验收失败<\/span>/u);
  assert.doesNotMatch(stoppedPage, /子任务 3：Charlie · 验收失败/u);
  assert.doesNotMatch(stoppedPage, /尝试|已验收尝试/u);

  const legacy = passedScheduler.snapshot();
  const seen = legacy.seenAttempts.find((item) => item.attemptId === "a-1");
  assert.ok(seen);
  delete seen.outcome;
  const legacyFailed = html(build(legacy, {
    subTasks: [{ id: "A", title: "Alpha", status: "blocked", updatedAt: 11 }],
  }));
  assertLoopPlusDetailCardsHidden(legacyFailed);
  assert.match(legacyFailed, /子任务 1：Alpha/u);
  assert.match(legacyFailed, /验收失败/u);
  assert.doesNotMatch(legacyFailed, /验收成功|子任务 1：Alpha · 验收失败/u);
  const legacyPassed = html(build(legacy, {
    subTasks: [{ id: "A", title: "Alpha", status: "completed", updatedAt: 11 }],
  }));
  assertLoopPlusDetailCardsHidden(legacyPassed);
  assert.match(legacyPassed, /子任务 1：Alpha/u);
  assert.match(legacyPassed, /验收成功/u);
  assert.doesNotMatch(legacyPassed, /子任务 1：Alpha · 验收成功/u);
});

test("shows no-acceptance status as soon as a marked successful attempt finishes", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ ...spec("report-only", "report-only-1"), requiresAcceptance: false }]);
  const finished = scheduler.finish({
    subtaskId: "report-only",
    attemptId: "report-only-1",
    outcome: "completed",
    detail: "命令 npm test 已通过，未覆盖集成场景",
  });
  assert.equal(finished.applied, true);
  assert.equal(finished.view.reportQueue?.length, 1);
  const page = html(build(scheduler.snapshot(), {
    subTasks: [{ id: "report-only", title: "测试报告", status: "completed", updatedAt: 21 }],
  }));
  assert.match(page, /<span class="member-status-inactive">无需验收<\/span>/u);
  assert.equal(countValue(page, "completed"), "1");
  assert.doesNotMatch(page, /验收成功/u);
});

test("shows a failed attempt as waiting for its automatic repair when the review starts a repair", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  dispatchAndFinish(scheduler, "A", "a-1");
  const current = scheduler.snapshot().currentReview;
  assert.ok(current);
  assert.equal(submitV2Review(scheduler, current.eventId, "failed").ok, true);
  assert.equal(scheduler.dispatch([spec("B", "b-1")]).started.length, 1);
  const page = html(build(scheduler.snapshot()));
  assert.match(page, /<span class="member-status-pending">等待返修<\/span>/u);
  assert.doesNotMatch(page, /<span class="member-status-passed">验收成功<\/span>/u);
  assert.match(page, /\.member-status-passed\s*\{[^}]*--vscode-charts-green/u);
  assert.match(page, /\.member-status-failed\s*\{[^}]*--vscode-charts-orange/u);
  assert.doesNotMatch(page, /member-status-passed[\s\S]{0,180}#[0-9a-fA-F]{3,8}/u);
  assert.doesNotMatch(page, /member-status-failed[\s\S]{0,180}#[0-9a-fA-F]{3,8}/u);
});

function memberLastStartedStamp(page: string, title: string): string {
  const match = page.match(new RegExp(
    `class="member-name">${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?data-member-last-started="([^"]*)"`,
  ));
  assert.ok(match, title);
  return match?.[1] ?? "";
}

test("shows each subtask's own last execution start instead of a shared update time", () => {
  const sharedUpdatedAt = Date.UTC(2026, 8, 29, 12, 0, 0);
  const alphaStartedAt = Date.UTC(2026, 8, 29, 8, 0, 0);
  const bravoStartedAt = Date.UTC(2026, 8, 29, 9, 30, 0);
  const deltaStartedAt = Date.UTC(2026, 8, 29, 7, 0, 0);
  const state = build(undefined, {
    schedulingMode: "classic",
    updatedAt: sharedUpdatedAt,
    subTasks: [
      { id: "A", title: "Alpha", status: "running", updatedAt: sharedUpdatedAt, lastStartedAt: alphaStartedAt },
      { id: "B", title: "Bravo", status: "completed", updatedAt: sharedUpdatedAt, lastStartedAt: bravoStartedAt },
      { id: "C", title: "Charlie", status: "pending", updatedAt: sharedUpdatedAt },
      { id: "D", title: "Delta", status: "running", updatedAt: sharedUpdatedAt },
    ],
    rounds: [{
      round: 1,
      role: "subtask",
      subtaskId: "D",
      status: "end",
      startedAt: deltaStartedAt,
      endedAt: Date.UTC(2026, 8, 29, 7, 5, 0),
    }],
  });
  const execution = state.rounds.find((round) => round.kind === "execution");
  assert.ok(execution);
  const startedAtById = new Map(execution.participants.map((item) => [item.id, item.lastStartedAt]));
  assert.equal(startedAtById.get("A"), alphaStartedAt);
  assert.equal(startedAtById.get("B"), bravoStartedAt);
  assert.equal(startedAtById.get("C"), null);
  assert.equal(startedAtById.get("D"), deltaStartedAt);
  const page = html(state);
  const alpha = memberLastStartedStamp(page, "子任务 1：Alpha");
  const bravo = memberLastStartedStamp(page, "子任务 2：Bravo");
  const charlie = memberLastStartedStamp(page, "子任务 3：Charlie");
  const delta = memberLastStartedStamp(page, "子任务 4：Delta");
  assert.notEqual(alpha, "");
  assert.notEqual(bravo, "");
  assert.notEqual(alpha, bravo);
  assert.notEqual(delta, alpha);
  assert.equal(charlie, "");
  assert.match(page, /子任务 3：Charlie[\s\S]*最后启动：未启动/u);
});

test("only Loop+ recovers historical start times from subtask join events", () => {
  const sharedUpdatedAt = Date.UTC(2026, 8, 29, 10, 58, 54);
  const alphaStartedAt = Date.parse("2026-09-29T05:59:34.578Z");
  const bravoRestartedAt = Date.parse("2026-09-29T07:27:25.803Z");
  const echoRoundStartedAt = Date.parse("2026-09-29T04:15:00.000Z");
  const deltaRecordedAt = Date.parse("2026-09-29T03:05:00.000Z");
  const chat = [
    "# Loop 主从群聊记录",
    "## 子任务加入：【子任务 1：Alpha】",
    "- 成员 ID：A",
    "- 时间：2026-09-29T05:59:34.578Z",
    "## 子任务加入：【子任务 2：Bravo】",
    "- 成员 ID：B",
    "- 时间：2026-09-29T06:10:00.000Z",
    "## 子任务加入：【子任务 2：Bravo】",
    "- 成员 ID：B",
    "- 时间：2026-09-29T07:27:25.803Z",
    "## 子任务发言：【子任务 3：Charlie】",
    "- 成员 ID：C",
    "- 时间：2026-09-29T08:00:00.000Z",
    "## 子任务加入：【子任务 4：Delta】",
    "- 成员 ID：D",
    "- 时间：2026-09-29T09:00:00.000Z",
  ].join("\n");
  const subTasks = [
    { id: "A", title: "Alpha", status: "completed" as const, updatedAt: sharedUpdatedAt },
    { id: "B", title: "Bravo", status: "completed" as const, updatedAt: sharedUpdatedAt },
    { id: "C", title: "Charlie", status: "completed" as const, updatedAt: sharedUpdatedAt },
    { id: "D", title: "Delta", status: "completed" as const, updatedAt: sharedUpdatedAt, lastStartedAt: deltaRecordedAt },
    { id: "E", title: "Echo", status: "completed" as const, updatedAt: sharedUpdatedAt },
  ];
  const rounds = [{
    round: 1,
    role: "subtask" as const,
    subtaskId: "E",
    status: "end" as const,
    startedAt: echoRoundStartedAt,
    endedAt: echoRoundStartedAt + 1_000,
  }];
  for (const loopPlus of [parallelSnapshot(), undefined]) {
    const state = buildWithChat(loopPlus, {
      ...(loopPlus ? { schedulingMode: "event_driven" as const } : { schedulingMode: "classic" as const, loopPlus: undefined }),
      updatedAt: sharedUpdatedAt,
      subTasks,
      rounds,
    }, chat);
    const execution = state.rounds.find((round) => round.kind === "execution");
    assert.ok(execution);
    const startedAtById = new Map(execution.participants.map((item) => [item.id, item.lastStartedAt]));
    assert.equal(startedAtById.get("A"), loopPlus ? alphaStartedAt : null);
    assert.equal(startedAtById.get("B"), loopPlus ? bravoRestartedAt : null);
    assert.equal(startedAtById.get("C"), null);
    assert.equal(startedAtById.get("D"), deltaRecordedAt);
    assert.equal(startedAtById.get("E"), echoRoundStartedAt);
    assert.notEqual(startedAtById.get("A"), sharedUpdatedAt);
    assert.notEqual(startedAtById.get("B"), sharedUpdatedAt);
  }
});

test("Loop 与 Loop+ 的主任务阶段在状态行和成员行同步更新，汇总仍按运行中计数", () => {
  const snapshot = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  for (const schedulingMode of ["classic", "event_driven"] as const) {
    const plus = schedulingMode === "event_driven";
    const state = buildWithChat(plus ? snapshot : undefined, { schedulingMode, subTasks: [] }, "# 群聊\n", [], undefined, true);
    const initial = html({ ...state, mainActivity: "decomposing" });
    assert.match(initial, /class="meta-value">拆解子任务<\/div>/u);
    assert.match(initial, /class="member-status-running">拆解子任务<\/span>/u);
    for (const [mainActivity, label] of [
      ["deciding", "决策中"], ["processing_reports", "处理子任务汇报"], ["processing_supplement", "处理补充需求"],
      ["closing", "收尾中"], ["correcting", "修正决策"], ["compacting", "压缩上下文"], [undefined, "运行中"],
    ] as const) {
      const patch = buildLoopGroupChatPanelContentPatch({ ...state, mainActivity }, 2);
      assert.ok(patch.taskPanelHtml.includes(`class="meta-value">${label}</div>`));
      assert.ok(patch.rosterPanelHtml.includes(`class="member-status-running">${label}</span>`));
      assert.ok(patch.taskPanelHtml.includes(`data-loop${plus ? "-plus" : ""}-count="running">运行中 1</span>`));
      assert.match(patch.timelineHtml, /data-thinking-kind="main"/u);
    }
  }
});

test("shows the main task as decomposing subtasks while Loop+ is just starting", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const snapshot = scheduler.snapshot();
  const before = JSON.stringify(snapshot);
  const initial: Partial<LoopTaskRecord> = {
    subTasks: [],
    activeSubtaskIds: [],
    currentRound: 0,
    loopPlusMainPhase: "decomposing",
  };
  const starting = html(buildWithChat(snapshot, initial, "# Loop chat\n", [], undefined, true));
  assert.equal(JSON.stringify(snapshot), before);
  assert.match(starting, /data-loop-plus-status="decomposing"/u);
  assert.match(starting, /data-loop-plus-phase="idle"/u);
  assert.match(starting, /class="meta-value">拆解子任务<\/div>/u);
  assert.match(starting, /<div class="member-name">主任务 0%<\/div>\s*<div class="member-meta"[^>]*>拆解子任务<\/div>/u);
  assert.match(starting, /data-thinking-kind="main" data-thinking-id="main"/u);
  assert.match(starting, /主任务 0% 思考中/u);
  assert.equal(countValue(starting, "running"), "1");
  const beforeStart = html(buildWithChat(snapshot, initial, "# Loop chat\n", []));
  assert.match(beforeStart, /data-loop-plus-status="idle"/u);
  assert.doesNotMatch(beforeStart, /拆解子任务|data-thinking-kind="main"/u);
  const interrupted = html(buildWithChat(snapshot, { ...initial, status: "stopped", runtimeInterrupted: true }, "# Loop chat\n", []));
  assert.match(interrupted, /data-loop-plus-status="paused"/u);

  const idle = html(build(snapshot, {
    subTasks: [],
    activeSubtaskIds: [],
    currentRound: 0,
  }));
  assert.match(idle, /data-loop-plus-status="idle"/u);
  assert.match(idle, /<div class="member-name">主任务 0%<\/div>\s*<div class="member-meta"[^>]*>空闲<\/div>/u);
  assert.equal(countValue(idle, "running"), "0");
  assert.doesNotMatch(idle, /拆解子任务|data-thinking-kind="main"|主任务 0% 思考中/u);

  const stale = html(build(snapshot, { loopPlusMainPhase: "decomposing" }));
  assert.match(stale, /data-loop-plus-status="idle"/u);
  assert.doesNotMatch(stale, /拆解子任务|data-thinking-kind="main"/u);
});

test("labels historical acceptance results by exact attempt attribution from the Loop+ projection", () => {
  const snapshot = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const attempts = [
    { subtaskId: "A", attemptId: "a-old", disposition: "reviewed", requiresAcceptance: true, outcome: "completed", acceptance: "passed", parallelReviewed: true },
    { subtaskId: "A", attemptId: "a-new", disposition: "reviewed", requiresAcceptance: true, outcome: "completed", acceptance: "passed" },
    { subtaskId: "B", attemptId: "b-failed", disposition: "reviewed", requiresAcceptance: true, outcome: "failed", acceptance: "failed", parallelReviewed: true },
    { subtaskId: "C", attemptId: "c-old", disposition: "reviewed", requiresAcceptance: true, outcome: "completed", acceptance: "passed", parallelReviewed: true },
    { subtaskId: "D", attemptId: "d-old", disposition: "reviewed", requiresAcceptance: true, outcome: "completed", acceptance: "passed" },
  ];
  const event = (subtaskId: string, attemptId: string) => buildLoopPlusFinishEventId(subtaskId, attemptId);
  const result = (ids: string[], verdict: string) => `**整体验收结果：${verdict}**\n\n${buildLoopGroupChatAcceptanceMetadata(ids)}`;
  const chat = [
    `## 验收结果\n\n${result([event("A", "a-old")], "✅ 通过")}`,
    `## 验收结果\n\n${result([event("A", "a-new")], "✅ 通过")}`,
    `## 验收结果\n\n${result([event("B", "b-failed")], "❌ 未通过")}`,
    `## 验收结果\n\n${result([event("C", "c-old"), event("D", "d-old")], "✅ 通过")}`,
    `## 验收结果\n\n${result(["unknown-event"], "✅ 通过")}`,
  ].join("\n\n");
  const state = buildWithChat({ ...snapshot, phase: "completed", completed: true, seenAttempts: attempts } as any,
    { status: "completed", subTasks: ["A", "B", "C", "D"].map((id) => ({ id, title: id, status: "completed" as const })) }, chat);
  const articles = Array.from(html(state).matchAll(/<article class="message ([^"]*)"[^>]*>[\s\S]*?<header class="bubble-header">\s*<span class="speaker">([^<]+)<\/span>[\s\S]*?<\/article>/gu));
  const results = articles.filter((article) => article[1]?.includes("acceptance-result"));
  assert.deepEqual(results.map((article) => article[2]), ["并行验收", "主任务", "并行验收", "主任务", "主任务"]);
  assert.match(html(state), /<details class="acceptance-disclosure"/u);
  assert.match(html(state), /<button class="disclosure-collapse" type="button" data-action="collapseDisclosure" aria-label="收起此消息"/u);
  assert.match(html(state), /acceptance-anchor" id="loop-plus-acceptance-/u);
});

test("pause evidence is visible while persistence metadata stays out of rendered messages", () => {
  const snapshot = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const reason = "真实联调未完成，需要补充隔离证据。";
  const chat = [
    "# Loop 群聊",
    "## 主任务暂停",
    "<!-- loop-plus-pause:task:2:loop-plus-blocked -->",
    "- 时间：2026-11-05T01:00:00.000Z",
    "",
    "Loop+ 已暂停，整体任务尚未完成。",
    "",
    "### 暂停原因与未完成事项",
    reason,
    "",
    "### 如何继续",
    "补充证据后点击继续执行，不会自动移除安全门槛。",
  ].join("\n");
  const rendered = html(buildWithChat(snapshot, { status: "needs-review", finalSummary: reason, subTasks: [] }, chat));
  assert.match(rendered, /Loop\+ 已暂停，整体任务尚未完成。/);
  assert.match(rendered, /真实联调未完成，需要补充隔离证据。/);
  assert.match(rendered, /不会自动移除安全门槛/);
  assert.doesNotMatch(rendered, /loop-plus-pause:|\[object Object\]/);
  assert.doesNotMatch(rendered, /Loop\+ 全部任务已完成/);
});

test("interrupted open subtasks wait for continuation without thinking bubbles or review counts", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 6 });
  scheduler.dispatch([spec("D", "D-1", "Delta")]);
  const state = build(scheduler.snapshot(), {
    subTasks: [{ id: "D", title: "Delta", status: "blocked", updatedAt: 20 }],
  });
  assert.ok(state.loopPlus?.ok);
  assert.equal(state.loopPlus.running[0]?.interrupted, true);
  assert.equal(state.loopPlus.runningCount, 0);
  assert.equal(state.loopPlus.visibleReviewCount, 0);
  const rendered = html(state);
  assert.match(rendered, /已中断，等待续跑/);
  assert.match(rendered, /十分钟巡检会把失去执行 Tab 的子任务交给主任务验收/);
  assert.doesNotMatch(rendered, /data-thinking-id=/);
  assert.doesNotMatch(rendered, /data-loop-plus-count="reviewed"/u);
  assert.equal(countValue(rendered, "running"), "0");
  assert.equal(countValue(rendered, "blocked"), "0");
  assert.match(rendered, /class="member-status-inactive">已中断，等待续跑<\/span>/u);

  scheduler.finish({ subtaskId: "D", attemptId: "D-1", outcome: "completed" });
  scheduler.claimNextReview();
  const resumed = html(build(scheduler.snapshot(), {
    subTasks: [{ id: "D", title: "Delta", status: "completed", updatedAt: 21 }],
  }));
  assert.match(resumed, /member-status-reviewing">验收中/);
  assert.match(resumed, /data-thinking-kind="main" data-thinking-id="main"/);
  assert.doesNotMatch(resumed, /已中断，等待续跑/);
});

test("群聊显示验收已撤销和已关闭，并可定位撤销原因", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  dispatchAndFinish(scheduler, "A", "a-1");
  const eventId = scheduler.snapshot().currentReview!.eventId;
  assert.equal(submitV2Review(scheduler, eventId, "cancelled").ok, true);
  scheduler.dispatch([spec("B", "b-1")]);
  scheduler.applyControls([{ subtaskId: "B", action: "close" }]);
  const section = buildLoopPlusAcceptanceFeedbackSection({
    subtaskTitles: ["Alpha"], reviews: [{ eventId, acceptance: "cancelled", reason: "用户取消旧需求" }],
  });
  assert.ok(section);
  const state = buildWithChat(scheduler.snapshot(), {}, `# Loop chat\n\n## ${section.heading}\n\n${section.body}\n`);
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  assert.match(html, /验收已撤销/u);
  assert.doesNotMatch(html, /statusBarSlot|chat-status-bar/u);
  assert.match(html, /已关闭/u);
  assert.match(html, /用户取消旧需求/u);
  assert.match(html, /data-action="jumpToAcceptance"/u);
  assert.doesNotMatch(html, /❌ 未通过/u);
});

test("counts a reprompted repair only while that replacement is running", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 10 });
  const subTasks = [
    { id: "A", title: "Alpha", status: "running" as const, updatedAt: 11 },
    { id: "B", title: "Bravo", status: "running" as const, updatedAt: 12 },
  ];
  dispatchAndFinish(scheduler, "A", "a-1");
  const failed = scheduler.snapshot().currentReview;
  assert.ok(failed);
  assert.equal(submitV2Review(scheduler, failed.eventId, "failed").ok, true);
  assert.equal(scheduler.dispatch([spec("B", "b-1")]).started.length, 1);
  assert.equal(scheduler.dispatch([{ ...spec("A", "a-2"), writeFiles: spec("B", "b-1").writeFiles }]).started.length, 0);
  const conflictOnly = html(build(scheduler.snapshot(), { subTasks }));
  assert.match(conflictOnly, /class="member-status-pending">等待返修<\/span><\/div>/u);
  assert.equal(scheduler.applyControls([{
    subtaskId: "A",
    action: "reprompt",
    replacement: { ...spec("A", "a-3"), dependsOn: ["B"] },
  }]).ok, true);
  const queued = build(scheduler.snapshot(), { subTasks });
  const waitingLabel = /class="member-status-pending">等待返修<\/span> 依赖\[子任务 2\]<\/div>/u;
  assert.equal(countValue(html(queued), "repairing"), "0");
  assert.match(html(queued), waitingLabel);
  assert.match(buildLoopGroupChatPanelContentPatch(queued, 1).rosterPanelHtml, waitingLabel);

  const finished = scheduler.finish({ subtaskId: "B", attemptId: "b-1", outcome: "completed" });
  assert.deepEqual(finished.started.map(item => item.attemptId), ["a-3"]);
  const running = build(scheduler.snapshot(), { subTasks }, []);
  assert.equal(countValue(html(running), "repairing"), "1");
  assert.match(buildLoopGroupChatPanelContentPatch(running, 2).rosterPanelHtml, /class="member-status-repairing">修复中<\/span><\/div>/u);

  const interrupted = html(build(scheduler.snapshot(), {
    subTasks: subTasks.map((item) => item.id === "A" ? { ...item, status: "blocked" as const } : item),
  }));
  assert.equal(countValue(interrupted, "repairing"), "0");

  const bravo = scheduler.snapshot().currentReview;
  assert.equal(bravo?.attemptId, "b-1");
  assert.ok(bravo);
  assert.equal(submitV2Review(scheduler, bravo.eventId, "passed").ok, true);
  assert.equal(scheduler.finish({ subtaskId: "A", attemptId: "a-3", outcome: "completed" }).applied, true);
  const held = scheduler.snapshot().currentReview;
  assert.equal(held?.attemptId, "a-3");
  assert.ok(held);
  assert.equal(submitV2Review(scheduler, held.eventId, "failed").ok, true);
  assert.equal(scheduler.dispatch([spec("A", "a-4")]).started.length, 1);
  assert.equal(scheduler.applyControls([{
    subtaskId: "A",
    action: "reprompt",
    replacement: spec("A", "a-5"),
  }]).ok, true);
  const second = html(build(scheduler.snapshot(), { subTasks }));
  assert.equal(countValue(second, "repairing"), "1");
  assert.match(second, /class="member-status-repairing">修复中 x2<\/span>/u);
  assert.equal(scheduler.finish({ subtaskId: "A", attemptId: "a-5", outcome: "completed" }).applied, true);
  const recheck = html(build(scheduler.snapshot(), { subTasks }, []));
  assert.equal(countValue(recheck, "repairing"), "0");
  assert.match(recheck, /待验收 x2/u);

  const ordinary = createLoopPlusScheduler({ maxConcurrency: 1 });
  assert.equal(ordinary.dispatch([spec("C", "c-1")]).started.length, 1);
  assert.equal(ordinary.applyControls([{
    subtaskId: "C",
    action: "reprompt",
    replacement: spec("C", "c-2"),
  }]).ok, true);
  const ordinaryPage = html(build(ordinary.snapshot(), {
    subTasks: [{ id: "C", title: "Charlie", status: "running", updatedAt: 13 }],
  }));
  assert.equal(countValue(ordinaryPage, "repairing"), "0");
  assert.match(ordinaryPage, /class="member-status-running">运行中<\/span>/u);
});


test("Loop+ shares the native task dispatch limit and authoritative inherited value", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 4 });
  for (const effective of [1, 12, 30]) {
    const state = { ...build(scheduler.snapshot()), dispatchLimit: { effective, overridden: effective !== 12 } };
    const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
    const patch = buildLoopGroupChatPanelContentPatch(state, 2);
    for (const source of [html, patch.rosterPanelHtml]) {
      assert.match(source, new RegExp(`type="range" min="1" max="30" step="1"[^>]*value="${effective}"`));
      assert.match(source, /<label for="taskDispatchLimit">子任务并行上限<\/label>/u);
      assert.match(source, /aria-label="子任务并行上限"/u);
      assert.match(source, effective === 12 ? /继承全局设置/u : /当前任务设置/u);
      assert.ok(source.indexOf('class="member-name"') < source.indexOf('class="dispatch-limit-control"'));
    }
  }
});

test("Loop+ keeps same-attempt business progress through acceptance and drops it on a new attempt", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const progress = { subtaskId: "A", attemptId: "A-1", updatedAt: 20, text: "回滚验证完成" };
  const render = (generation: number) => {
    const state = build(scheduler.snapshot());
    state.peerCommunication = { workspaceKey: "workspace", taskId: state.task.id, progress: [progress], messages: [] };
    return buildLoopGroupChatPanelContentPatch(state, generation);
  };
  dispatchAndFinish(scheduler, "A", "A-1", "交付等待验收");
  const waiting = render(1);
  assert.match(waiting.rosterPanelHtml, /末次业务进度：<span>回滚验证完成/u);
  assert.doesNotMatch(waiting.timelineHtml, /回滚验证完成/u);
  const eventId = buildLoopPlusFinishEventId("A", "A-1");
  assert.ok(submitV2Review(scheduler, eventId, "failed").ok);
  assert.match(render(2).rosterPanelHtml, /回滚验证完成/u);
  assert.equal(scheduler.dispatch([spec("A", "A-2")]).started.length, 1);
  assert.doesNotMatch(render(3).rosterPanelHtml, /回滚验证完成/u);
});
