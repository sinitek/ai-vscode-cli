import assert = require("node:assert/strict");
import test = require("node:test");
import * as vm from "node:vm";
import { parseLoopGroupChatTranscript, type LoopGroupChatSegment } from "../../loopGroupChat";
import {
  appendLoopGroupChatAcceptanceTime,
  buildLoopGroupChatAcceptanceAnchors,
  buildLoopGroupChatAcceptanceMetadata,
  stripLoopGroupChatAcceptanceMetadata,
} from "../../loopGroupChatAcceptance";
import { buildLoopPlusAcceptanceFeedbackSection } from "../../loopPlusAcceptancePlan";
import { buildLoopPlusFinishEventId, type LoopPlusSeenAttempt } from "../../loopPlusScheduler";
import type { LoopGroupChatPanelState } from "../../webview/loopGroupChatPanelTypes";
import { installVscodeMock } from "../vscodeMock";
import { loopPlusAcceptanceChecksFixture } from "../loopPlusAcceptFixture";

installVscodeMock();

const { buildLoopGroupChatPanelContentPatch, buildLoopGroupChatPanelHtml } = require("../../webview/loopGroupChatPanel") as typeof import("../../webview/loopGroupChatPanel");

function reviewed(subtaskId: string, attemptId: string, acceptance: "passed" | "failed" = "passed"): LoopPlusSeenAttempt {
  return { subtaskId, attemptId, disposition: "reviewed", outcome: "completed", acceptance };
}

function feedbackSegments(attempts: readonly LoopPlusSeenAttempt[], titles: string[]): LoopGroupChatSegment[] {
  const section = buildLoopPlusAcceptanceFeedbackSection({
    subtaskTitles: titles,
    reviews: attempts.map((attempt) => ({
      eventId: buildLoopPlusFinishEventId(attempt.subtaskId, attempt.attemptId),
      acceptance: attempt.acceptance ?? "passed",
      reason: attempt.acceptance === "failed" ? "契约断言失败" : "回归与交付审查通过",
      checks: loopPlusAcceptanceChecksFixture({
        "dispatched work": { passed: attempt.acceptance !== "failed", detail: attempt.acceptance === "failed" ? "契约断言失败" : "契约核对通过" },
      }),
    })),
  });
  assert.ok(section);
  const segments = parseLoopGroupChatTranscript(`## ${section.heading}\n\n${section.body}\n`).segments;
  assert.ok(segments.length > 0);
  return segments;
}

function feedback(attempts: readonly LoopPlusSeenAttempt[], titles: string[]): LoopGroupChatSegment {
  return feedbackSegments(attempts, titles)[0];
}

function stateWithFeedback(attempts: LoopPlusSeenAttempt[], segments: LoopGroupChatSegment[]): LoopGroupChatPanelState {
  return {
    task: { id: "anchor-task", cli: "codex", status: "completed", rootPrompt: "完成需求", taskStoreFile: "/tmp/task.json", mainCommunicationFile: "/tmp/main.md", currentRound: 1, updatedAt: 1, canSupplement: false, canContinue: false, canStop: false },
    loopPlus: { ok: true, schedulingMode: "event_driven", activity: "completed", phase: "completed", wakePending: false, currentReview: null, reviewQueue: [], currentReviewCount: 0, reviewQueueCount: 0, visibleReviewCount: 0, running: [], pending: [], runningCount: 0, pendingCount: 0, seenAttempts: attempts },
    rounds: [{ key: "main-sub", loopRound: 1, status: "completed", startedAt: 1, participants: [
      { id: "main", title: "主任务", role: "main", status: "completed" },
      ...attempts.map((attempt, index) => ({ id: attempt.subtaskId, title: `子任务 ${index + 1}：任务${attempt.subtaskId}`, role: "subtask", status: `acceptance_${attempt.acceptance}` })),
    ] }],
    chatMarkdown: segments.map((segment) => `## ${segment.heading}\n\n${segment.body}\n`).join("\n"),
  };
}

for (const acceptance of ["passed", "failed"] as const) {
  test(`links ${acceptance} feedback by exact event identity, not member title`, () => {
    const attempt = reviewed("成员-->", "attempt:%<>&", acceptance);
    const segment = feedback([attempt], ["原始任务标题"]);
    const anchors = buildLoopGroupChatAcceptanceAnchors([segment], [{ id: attempt.subtaskId, title: "子任务 1：不同的显示标题" }], [attempt]);
    assert.equal(anchors.byParticipantId.get(attempt.subtaskId), "loop-plus-acceptance-0");
    const patch = buildLoopGroupChatPanelContentPatch(stateWithFeedback([attempt], [segment]), 1);
    assert.match(patch.rosterPanelHtml, /<button class="member member-acceptance-link"[^>]+data-acceptance-target="loop-plus-acceptance-0"/u);
    assert.match(patch.timelineHtml, /class="message main-turn with-avatar acceptance-result acceptance-anchor" id="loop-plus-acceptance-0" tabindex="-1"/u);
    assert.doesNotMatch(patch.timelineHtml, /loop-plus-acceptance:|attempt:%/u);
    assert.match(patch.timelineHtml, acceptance === "passed" ? /回归与交付审查通过/u : /契约断言失败/u);
  });
}

test("batch review feedback keeps distinct exact-event anchors with duplicate titles", () => {
  const attempts = [reviewed("A", "a-1"), reviewed("B", "b-1", "failed")];
  const segments = feedbackSegments(attempts, ["同名", "同名"]);
  const anchors = buildLoopGroupChatAcceptanceAnchors(segments, [
    { id: "A", title: "子任务 1：同名" }, { id: "B", title: "子任务 2：同名" },
  ], attempts);
  assert.notEqual(anchors.byParticipantId.get("A"), anchors.byParticipantId.get("B"));
  assert.equal(anchors.byParticipantId.size, 2);
  assert.deepEqual([...anchors.bySegmentEntryIndex.get(0)!.values()], [anchors.byParticipantId.get("A"), anchors.byParticipantId.get("B")]);
  const patch = buildLoopGroupChatPanelContentPatch(stateWithFeedback(attempts, segments), 1);
  assert.match(patch.rosterPanelHtml, new RegExp(`data-acceptance-target="${anchors.byParticipantId.get("A")}"`, "u"));
  assert.match(patch.rosterPanelHtml, new RegExp(`data-acceptance-target="${anchors.byParticipantId.get("B")}"`, "u"));
  assert.match(patch.timelineHtml, new RegExp(`id="${anchors.byParticipantId.get("A")}" tabindex="-1"`, "u"));
  assert.match(patch.timelineHtml, new RegExp(`id="${anchors.byParticipantId.get("B")}" tabindex="-1"`, "u"));
  assert.equal((patch.timelineHtml.match(/data-markdown-source="\*\*同名\*\*/gu) ?? []).length, 2);
  assert.doesNotMatch(patch.timelineHtml, /\*\*子任务：/u);
  assert.match(patch.timelineHtml, /<details class="acceptance-disclosure"/u);
  assert.match(patch.timelineHtml, /class="member-status-failed">验收失败<\/span>/u);
});

test("folds single and batch feedback with a passing overall verdict and lists the subtask titles", () => {
  const attempts = [reviewed("A", "a-1"), reviewed("B", "b-1")];
  const single = feedback([attempts[0]], ["前端 *检查*"]);
  const batch = feedback(attempts, ["前端 *检查*", "后端 <边界>"]);
  const state = stateWithFeedback(attempts, [single, batch]);
  for (const html of [
    buildLoopGroupChatPanelHtml({ cspSource: "self" } as never, state),
    buildLoopGroupChatPanelContentPatch(state, 2).timelineHtml,
  ]) {
    assert.equal((html.match(/<details class="acceptance-disclosure" data-acceptance-disclosure="\d+">/gu) ?? []).length, 2);
    assert.match(html, /验收通过<\/span> 前端 \*检查\*<\/summary>/u);
    assert.match(html, /验收通过<\/span> 1：任务A、2：任务B<\/summary>/u);
    assert.match(html, /id="loop-plus-acceptance-1-item-1" tabindex="-1"/u);
    assert.match(html, /\| 审查内容 \| 审查结果 \|/u);
  }
});

test("folds failed single and batch feedback on open and refresh without losing repair guidance", () => {
  const attempts = [reviewed("A", "a-1", "failed"), reviewed("B", "b-1", "failed")];
  const single = feedback([attempts[0]], ["前端 <检查>"]);
  single.body += "\n\n修复指导：补充空值处理并重新验证。";
  const batch = feedback(attempts, ["前端 <检查>", "后端 *边界*"]);
  const state = stateWithFeedback(attempts, [single, batch]);
  for (const html of [
    buildLoopGroupChatPanelHtml({ cspSource: "self" } as never, state),
    buildLoopGroupChatPanelContentPatch(state, 2).timelineHtml,
  ]) {
    assert.equal((html.match(/<details class="acceptance-disclosure" data-acceptance-disclosure="\d+">/gu) ?? []).length, 2);
    assert.match(html, /class="member-status-failed">验收失败<\/span> 前端 &lt;检查&gt;<\/summary>/u);
    assert.match(html, /验收失败<\/span> 1：任务A、2：任务B<\/summary>/u);
    assert.match(html, /修复指导：补充空值处理并重新验证。/u);
    assert.match(html, /id="loop-plus-acceptance-1-item-1" tabindex="-1"/u);
    assert.match(html, /\| 审查内容 \| 审查结果 \|/u);
  }
});

test("keeps feedback expanded for cancellation, missing verdict, missing titles or classic Loop", () => {
  const success = reviewed("A", "a-1");
  const failed = reviewed("A", "a-2", "failed");
  const cancelled = { ...reviewed("A", "a-3"), acceptance: "cancelled" as const };
  const passed = feedback([success], ["任务A"]);
  const missing = { ...passed, body: passed.body.replace("**整体验收结果：✅ 通过**", "") };
  const noTitle = feedback([failed], []);
  noTitle.body = stripLoopGroupChatAcceptanceMetadata(noTitle.body);
  const state = stateWithFeedback([success, cancelled], [
    feedback([cancelled], ["任务A"]), feedback([success, cancelled], ["任务A", "任务B"]), missing, noTitle,
  ]);
  assert.doesNotMatch(buildLoopGroupChatPanelContentPatch(state, 1).timelineHtml, /<details class="acceptance-disclosure"/u);
  const classic = { ...stateWithFeedback([success, failed], [passed, feedback([failed], ["任务A"])]), loopPlus: undefined };
  assert.doesNotMatch(buildLoopGroupChatPanelContentPatch(classic, 1).timelineHtml, /<details class="acceptance-disclosure"/u);
});

test("only valid stored acceptance times appear in the header on open and refresh", () => {
  const attempt = reviewed("A", "a-1");
  const segment = feedback([attempt], ["任务A"]);
  const at = new Date(2026, 11, 1, 0, 3, 5);
  const state = stateWithFeedback([attempt], [
    { ...segment, body: appendLoopGroupChatAcceptanceTime(segment.body, at.getTime()) },
    segment,
    { ...segment, body: `${segment.body}\n\n<!-- loop-plus-acceptance-at:2026-02-30T08:00:00.000Z -->` },
  ]);
  const expected = `<time class="tag" datetime="${at.toISOString()}">2026-12-01 00:03:05</time>`;
  for (const html of [
    buildLoopGroupChatPanelHtml({ cspSource: "self" } as never, state),
    buildLoopGroupChatPanelContentPatch(state, 2).timelineHtml,
  ]) {
    assert.deepEqual(html.match(/<time class="tag"[^>]*>[^<]+<\/time>/gu), [expected]);
    assert.match(html, /<header class="bubble-header">\s*<span class="speaker">主任务<\/span>\s*<time/u);
    assert.doesNotMatch(html, /loop-plus-acceptance-at:|\*\*子任务：/u);
  }
});

test("a retried member points only to the latest reviewed attempt", () => {
  const oldAttempt = reviewed("A", "a-1", "failed");
  const latestAttempt = reviewed("A", "a-2");
  const anchors = buildLoopGroupChatAcceptanceAnchors([
    feedback([oldAttempt], ["任务A"]), feedback([latestAttempt], ["任务A"]), feedback([oldAttempt], ["任务A"]),
  ], [{ id: "A", title: "子任务 1：任务A" }], [oldAttempt, latestAttempt]);
  assert.equal(anchors.byParticipantId.get("A"), "loop-plus-acceptance-1");
  assert.deepEqual([...anchors.bySegmentIndex.keys()], [1]);
  const missingLatest = buildLoopGroupChatAcceptanceAnchors([feedback([oldAttempt], ["任务A"])], [{ id: "A", title: "任务A" }], [oldAttempt, latestAttempt]);
  assert.equal(missingLatest.byParticipantId.size, 0);
});

test("legacy feedback uses the latest unique exact title and unescapes markdown", () => {
  const attempt = reviewed("A", "a-1");
  const segment = feedback([attempt], ["表单 *检查* | API <边界>"]);
  segment.body = stripLoopGroupChatAcceptanceMetadata(segment.body);
  const participants = [{ id: "A", title: "子任务 1：表单 *检查* | API <边界>" }];
  const anchors = buildLoopGroupChatAcceptanceAnchors([segment, segment], participants, [attempt]);
  assert.equal(anchors.byParticipantId.get("A"), "loop-plus-acceptance-1");
  assert.equal(buildLoopGroupChatAcceptanceAnchors([segment], [participants[0], { ...participants[0], id: "B" }], [attempt, reviewed("B", "b-1")]).byParticipantId.size, 0);
  assert.equal(buildLoopGroupChatAcceptanceAnchors([segment], [{ id: "A", title: "表单" }], [attempt]).byParticipantId.size, 0);
});

test("legacy batch feedback links each uniquely named reviewed member", () => {
  const attempts = [reviewed("A", "a-1"), reviewed("B", "b-1", "failed")];
  const segments = feedbackSegments(attempts, ["前端", "后端"]).map((segment) => ({
    ...segment,
    body: stripLoopGroupChatAcceptanceMetadata(segment.body),
  }));
  const anchors = buildLoopGroupChatAcceptanceAnchors(segments, [{ id: "A", title: "子任务 1：前端" }, { id: "B", title: "子任务 2：后端" }], attempts);
  assert.equal(anchors.byParticipantId.size, 2);
  assert.notEqual(anchors.byParticipantId.get("A"), anchors.byParticipantId.get("B"));
  assert.equal(anchors.bySegmentEntryIndex.get(0)?.size, 2);
});

test("a stored six-row conclusion keeps its original evidence and member link", () => {
  const names = ["实现完整性", "契约一致性", "测试验证", "产物可运行性", "改动合理性", "回归与边界检查"];
  const originalRows = names.map((name) => `| 默认验收·${name} | ✅ 历史记录中的${name}证据 |`);
  const transcript = ["## 验收结果", "", "**子任务：任务A**", "", "**整体验收结果：✅ 通过**", "",
    "| 审查内容 | 审查结果 |", "| --- | --- |", ...originalRows].join("\n");
  const stored = parseLoopGroupChatTranscript(transcript).segments;
  const patch = buildLoopGroupChatPanelContentPatch(stateWithFeedback([reviewed("A", "a-1")], stored), 1);
  for (const row of originalRows) assert.ok(patch.timelineHtml.includes(row));
  assert.match(patch.rosterPanelHtml, /data-acceptance-target="loop-plus-acceptance-0"/u);
  assert.match(patch.timelineHtml, /data-markdown-source="\*\*任务A\*\*/u);
  assert.match(patch.timelineHtml, /验收通过<\/span> 1：任务A<\/summary>/u);
  assert.doesNotMatch(patch.timelineHtml, /<time class="tag"|\*\*子任务：/u);
});

test("malformed metadata, unreviewed members and non-feedback text never produce anchors", () => {
  const attempt = reviewed("A", "a-1");
  const participants = [{ id: "A", title: "任务A" }];
  for (const metadata of ["%broken", encodeURIComponent(JSON.stringify([123])), encodeURIComponent(JSON.stringify({ event: "A" }))]) {
    const segment: LoopGroupChatSegment = { kind: "main-turn", heading: "验收结果", body: `**子任务：任务A**\n\n<!-- loop-plus-acceptance:${metadata} -->` };
    assert.equal(buildLoopGroupChatAcceptanceAnchors([segment], participants, [attempt]).byParticipantId.size, 0);
  }
  const segment = feedback([attempt], ["任务A"]);
  assert.equal(buildLoopGroupChatAcceptanceAnchors([segment], participants).byParticipantId.size, 0);
  assert.equal(buildLoopGroupChatAcceptanceAnchors([segment], participants, [{ ...attempt, disposition: "finished" }]).byParticipantId.size, 0);
  assert.equal(buildLoopGroupChatAcceptanceAnchors([{ ...segment, kind: "user-message" }], participants, [attempt]).byParticipantId.size, 0);
  const metadata = buildLoopGroupChatAcceptanceMetadata(['id-->\n<script>"%']);
  assert.equal(metadata.slice(0, -3).includes("-->"), false);
  assert.equal(stripLoopGroupChatAcceptanceMetadata(`正文\n\n${metadata}`), "正文");
});

test("message cleanup and incremental patches keep every clickable acceptance target mounted", () => {
  const attempt = reviewed("A", "a-1");
  const segments = [feedback([attempt], ["任务A"]), ...Array.from({ length: 20 }, (_, index): LoopGroupChatSegment => ({ kind: "main-turn", heading: `主任务发言：第 ${index + 1} 轮`, body: `普通消息${index}` }))];
  const state = stateWithFeedback([attempt], segments);
  state.messageLimit = 4;
  const window = { start: 0 };
  for (const generation of [1, 2]) {
    const patch = buildLoopGroupChatPanelContentPatch(state, generation, window);
    assert.match(patch.rosterPanelHtml, /data-acceptance-target="loop-plus-acceptance-0"/u);
    assert.match(patch.timelineHtml, /id="loop-plus-acceptance-0"/u);
    assert.doesNotMatch(patch.timelineHtml, /data-markdown-source="普通消息0"/u);
    assert.ok(window.start > 0);
    state.chatMarkdown += "\n## 主任务发言：第 30 轮\n\n新消息\n";
  }
});

test("classic Loop, load errors and missing feedback have no clickable members", () => {
  const attempt = reviewed("A", "a-1");
  const state = stateWithFeedback([attempt], [feedback([attempt], ["任务A"])]);
  for (const overrides of [{ loopPlus: undefined }, { error: "读取失败" }, { chatMarkdown: "" }]) {
    const patch = buildLoopGroupChatPanelContentPatch({ ...state, ...overrides }, 1);
    assert.doesNotMatch(patch.rosterPanelHtml, /data-action="jumpToAcceptance"/u);
  }
});

test("the member action focuses and scrolls its target, closes the drawer and honors reduced motion", () => {
  const page = buildLoopGroupChatPanelHtml({ cspSource: "self" } as never, stateWithFeedback([], []));
  const start = page.indexOf('if (action === "jumpToAcceptance")');
  const focus = page.slice(page.indexOf("function focusPendingAcceptance"), page.indexOf("function requestOlderMessages"));
  const source = focus + page.slice(start, page.indexOf('if (action === "continueTask")', start));
  assert.ok(start > 0);
  for (const reducedMotion of [true, false]) {
    const events: unknown[] = [];
    const disclosure = { open: false };
    const anchor = {
      closest: () => reducedMotion ? disclosure : null,
      querySelector: () => reducedMotion ? null : disclosure,
      querySelectorAll: () => reducedMotion ? [] : [disclosure],
      matches: () => false,
      focus: (options: unknown) => {
        assert.equal(disclosure.open, true);
        events.push(["focus", options]);
      },
      scrollIntoView: (options: unknown) => events.push(["scroll", options]),
    };
    const context = {
      olderMessages: 0, action: "jumpToAcceptance", target: { getAttribute: () => "target" },
      document: { getElementById: () => anchor }, mainElement: { contains: () => true },
      setSidebarOpen: (open: boolean) => events.push(["sidebar", open]),
      window: { matchMedia: () => ({ matches: reducedMotion }) },
    };
    vm.runInNewContext(`(function () { ${source} })();`, context);
    assert.equal(JSON.stringify(events), JSON.stringify([["sidebar", false], ["focus", { preventScroll: true }], ["scroll", { behavior: reducedMotion ? "auto" : "smooth", block: "center" }]]));
    events.length = 0;
    context.mainElement.contains = () => false;
    vm.runInNewContext(`(function () { ${source} })();`, context);
    assert.equal(events.length, 0);
  }
});

for (const loopPlus of [true, false]) {
  test(`running members open conversations with escaped identities in ${loopPlus ? "Loop+" : "Loop"} HTML and patches`, () => {
    const attempt = reviewed('A"<>&', "a-1");
    const state = stateWithFeedback([attempt], [feedback([attempt], ["任务A"])]);
    state.task.status = "running";
    state.rounds[0].participants[0].status = "running";
    state.rounds[0].participants[1].status = "running";
    if (!loopPlus) state.loopPlus = undefined;
    for (const html of [buildLoopGroupChatPanelHtml({ cspSource: "self" } as never, state), buildLoopGroupChatPanelContentPatch(state, 1).rosterPanelHtml]) {
      assert.match(html, /<button class="member member-conversation-link"[^>]+data-action="openSubtaskConversation"[^>]+data-subtask-id="A&quot;&lt;&gt;&amp;"/u);
      assert.match(html, /aria-label="[^"]+：在 AI 对话面板打开此子任务"/u);
      assert.doesNotMatch(html, /data-action="jumpToAcceptance"/u);
      assert.doesNotMatch(html, /data-action="cancelSubtask"/u);
      assert.equal((html.match(/data-action="openSubtaskConversation"/gu) ?? []).length, 1);
    }
    for (const status of ["pending", "completed", "stopped", "interrupted", "failed", "blocked", "waiting_continuation", "error"]) {
      state.rounds[0].participants[1].status = status;
      assert.doesNotMatch(buildLoopGroupChatPanelContentPatch(state, 2).rosterPanelHtml, /data-action="(?:openSubtaskConversation|cancelSubtask)"/u);
    }
  });
}

test("opening a running member saves reading position and sends only its identity", () => {
  const page = buildLoopGroupChatPanelHtml({ cspSource: "self" } as never, stateWithFeedback([], []));
  const start = page.indexOf('if (action === "openSubtaskConversation")');
  assert.ok(start > 0);
  const source = page.slice(start, page.indexOf('if (action === "jumpToAcceptance")', start));
  const events: unknown[] = [];
  const context = {
    action: "openSubtaskConversation", target: { getAttribute: () => 'A"<>&' },
    saveScrollState: () => events.push("save"),
    setSidebarOpen: (open: boolean) => events.push(["sidebar", open]),
    vscode: { postMessage: (message: unknown) => events.push(message) },
  };
  vm.runInNewContext(`(function () { ${source} })();`, context);
  assert.equal(JSON.stringify(events), JSON.stringify(["save", ["sidebar", false], {
    type: "loopGroupChatChat:openSubtaskConversation", subtaskId: 'A"<>&',
  }]));
  events.length = 0;
  context.target.getAttribute = () => "";
  vm.runInNewContext(`(function () { ${source} })();`, context);
  assert.deepEqual(events, []);
});
