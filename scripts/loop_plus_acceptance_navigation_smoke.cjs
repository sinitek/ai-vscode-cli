const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const output = path.resolve(root, process.env.LOOP_PLUS_UI_EVIDENCE || ".tmp/loop-plus-acceptance-navigation");
const compiled = path.resolve(root, process.env.LOOP_PLUS_BUILD_DIR || "dist");
const playwrightPath = process.env.PLAYWRIGHT_MODULE || "/tmp/zq-playwright-smoke/node_modules/playwright";
const { chromium } = require(playwrightPath);
require(path.join(compiled, "test/vscodeMock.js")).installVscodeMock();
const { buildLoopGroupChatPanelHtml, buildLoopGroupChatPanelContentPatch } = require(path.join(compiled, "webview/loopGroupChatPanel.js"));
const { appendLoopGroupChatAcceptanceTime } = require(path.join(compiled, "loopGroupChatAcceptance.js"));
const { buildLoopPlusAcceptanceFeedbackSection, LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES } = require(path.join(compiled, "loopPlusAcceptancePlan.js"));
const { buildLoopPlusFinishEventId, createLoopPlusScheduler } = require(path.join(compiled, "loopPlusScheduler.js"));
const { projectLoopPlusPanel } = require(path.join(compiled, "loopPlusPanelProjection.js"));
const { buildLoopSubtaskJoinedChatSection, buildLoopSubtaskFinishedChatSection } = require(path.join(compiled, "loopGroupChat.js"));

const viewport = { width: 280, height: 640 };
const title = "同名交付";
const messageLimit = 8;
const initialHistoryCount = 40;
const retryHistoryCount = 30;
const memberA = { id: "member-a", lastStartedAt: Date.UTC(2026, 10, 20, 8) };
const memberB = { id: "member-b", lastStartedAt: Date.UTC(2026, 10, 20, 9) };
const initialA = { member: memberA, attemptId: "a-1", acceptance: "failed", marker: "甲的初验：契约检查失败" };
const initialB = { member: memberB, attemptId: "b-1", acceptance: "passed", marker: "乙的初验：交付符合契约", withSecurity: true,
  timestamp: new Date(2026, 10, 20, 9, 4, 5), displayTime: "2026-11-20 09:04:05" };
const retryA = { member: memberA, attemptId: "a-2", acceptance: "passed", marker: "甲的复验：修复后边界通过",
  timestamp: new Date(2026, 10, 20, 10, 6, 7), displayTime: "2026-11-20 10:06:07" };
const completionReport = "窄宽与宽宽视图中的完整子任务交付报告。";
const theme = {
  "font-family": "Arial, sans-serif", "font-size": "13px", "editor-background": "#ffffff", "editor-foreground": "#202020",
  foreground: "#202020", descriptionForeground: "#555555", "sideBar-background": "#f3f3f3", "widget-border": "#aaaaaa",
  focusBorder: "#005fb8", "editorWidget-background": "#ffffff", "button-background": "#005fb8", "button-foreground": "#ffffff",
  "button-secondaryBackground": "#dedede", "button-secondaryForeground": "#202020", "button-secondaryHoverBackground": "#cccccc",
  "button-hoverBackground": "#00539f", "badge-background": "#dddddd", "badge-foreground": "#202020", "input-background": "#ffffff",
  "input-foreground": "#202020", "input-border": "#888888", "list-hoverBackground": "#e8e8e8", "toolbar-hoverBackground": "#e8e8e8",
  "textLink-foreground": "#005fb8", "charts-green": "#246b2a", "charts-blue": "#005fb8", "charts-orange": "#854500",
  errorForeground: "#a31515", "icon-foreground": "#202020",
};

function feedback({ member, attemptId, acceptance, marker, withSecurity, timestamp }) {
  const section = buildLoopPlusAcceptanceFeedbackSection({
    subtaskTitles: [title],
    reviews: [{ eventId: buildLoopPlusFinishEventId(member.id, attemptId), acceptance, reason: marker }],
    checks: LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map((name) => ({
      name, passed: acceptance === "passed" || name !== "dispatched work", detail: "按交付证据逐项核对结果。",
    })),
    ...(withSecurity ? {
      snapshot: { id: "secure", name: "加严", checks: ["security"], otherText: "", systemDefault: false },
      planResults: [{ key: "security", passed: true, reason: "输入边界已校验" }],
    } : {}),
  });
  assert.ok(section, `feedback for ${attemptId}`);
  const body = timestamp ? appendLoopGroupChatAcceptanceTime(section.body, timestamp.getTime()) : section.body;
  return `## ${section.heading}\n\n${body}\n\n`;
}

function history(label, count) {
  return Array.from({ length: count }, (_, index) =>
    `## 主任务发言：第 ${index + 1} 轮\n\n${label}消息-${index + 1}。\n\n${"交付上下文与验证记录。\n\n".repeat(24)}`).join("");
}

function state(reviews, chatMarkdown) {
  const latest = new Map(reviews.map((review) => [review.member.id, review]));
  return {
    task: { id: "acceptance-navigation-smoke", cli: "codex", status: "completed", rootPrompt: "验证同名成员的验收定位。",
      taskStoreFile: "/fixture/task.json", mainCommunicationFile: "/fixture/main.md", currentRound: 1, updatedAt: 1,
      canSupplement: false, canContinue: false, canStop: false },
    loopPlus: { ok: true, schedulingMode: "event_driven", activity: "completed", phase: "completed", wakePending: false,
      currentReview: null, reviewQueue: [], currentReviewCount: 0, reviewQueueCount: 0, visibleReviewCount: 0,
      running: [], pending: [], runningCount: 0, pendingCount: 0,
      seenAttempts: reviews.map(({ member, attemptId, acceptance }) => ({
        subtaskId: member.id, attemptId, disposition: "reviewed", outcome: "completed", acceptance,
      })) },
    rounds: [{ key: "main-sub", loopRound: 1, status: "completed", startedAt: 1, participants: [
      { id: "main", title: "主任务", role: "main", status: "completed" },
      ...[memberA, memberB].map((member, index) => ({
        ...member, title: "子任务 " + (index + 1) + "：" + title, role: "subtask",
        status: "acceptance_" + latest.get(member.id).acceptance,
        ...(member.id === memberA.id ? { summary: completionReport } : {}),
      })),
    ] }],
    messageLimit,
    chatMarkdown,
  };
}

const writeJson = (name, value) => fs.writeFileSync(path.join(output, name), `${JSON.stringify(value, null, 2)}\n`);
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function completionLifecycleFixture(mode, css) {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch(["member-a", "member-b"].map((subtaskId) => ({ subtaskId, attemptId: `${subtaskId}-1`, writeFiles: [subtaskId] })));
  const section = ({ heading, body }) => `## ${heading}\n${body}\n\n`;
  const joined = (id, marker) => section(buildLoopSubtaskJoinedChatSection({
    subtaskId: id, title: "子任务 1：同名交付", round: 1, communicationFile: `/fixture/${marker}.md`, timestamp: "2026-12-07T00:00:00Z",
  }));
  const report = "完整完成报告：第一行。\n\n第二段保留全文。";
  const transcript = joined("member-a", "甲派发") + joined("member-b", "乙派发") + feedback(initialA) + feedback(initialB);
  const makeState = (completed, chatMarkdown) => ({
    task: { id: `completion-${mode}`, cli: "codex", status: "running", rootPrompt: "验证任务完成前后的派发气泡。",
      taskStoreFile: "/fixture/task.json", mainCommunicationFile: "/fixture/main.md", currentRound: 1, updatedAt: 1,
      canSupplement: true, canContinue: false, canStop: true },
    ...(mode === "loop-plus" ? { loopPlus: projectLoopPlusPanel({ schedulingMode: "event_driven", status: "running", loopPlus: scheduler.snapshot() }) } : {}),
    rounds: [{ key: "main-sub", loopRound: 1, status: "running", startedAt: 1, participants: [
      { id: "main", title: "主任务", role: "main", status: "idle" },
      { id: "member-a", title: "子任务 1：同名交付", role: "subtask", status: completed ? "completed" : "running", ...(completed ? { summary: report } : {}) },
      { id: "member-b", title: "子任务 1：同名交付", role: "subtask", status: "running" },
    ] }], messageLimit: 100, chatMarkdown,
  });
  const ordinary = "## 子任务发言：【子任务 1：同名交付】\n- 成员 ID：member-b\n- 时间：2026-12-07T00:01:00Z\n\n活动发言全文：保留原始内容。\n\n";
  const before = makeState(false, transcript + ordinary + ordinary);
  scheduler.finish({ subtaskId: "member-a", attemptId: "member-a-1", outcome: "completed", detail: report });
  const after = makeState(true, transcript + ordinary + ordinary + section(buildLoopSubtaskFinishedChatSection({
    subtaskId: "member-a", title: "子任务 1：同名交付", runStatus: "end", assistantContent: report,
  })));
  const bubbleWindow = { start: 0 };
  const html = buildLoopGroupChatPanelHtml({ cspSource: "'self'" }, before, undefined, 1, bubbleWindow, { nonce: `completion-${mode}` })
    .replace("<head>", `<head><style>:root{${css}}</style>`);
  const refresh = buildLoopGroupChatPanelContentPatch({ ...before, chatMarkdown: before.chatMarkdown + "## 主任务发言：第 1 轮\n主任务原始反馈。\n" }, 2, bubbleWindow);
  const patch = buildLoopGroupChatPanelContentPatch(after, 4, bubbleWindow);
  let older = [];
  const historyPatch = buildLoopGroupChatPanelContentPatch({ ...after, chatMarkdown: after.chatMarkdown + history("增量", 30) }, 5,
    bubbleWindow, bubbles => { older = bubbles; });
  const historyBatch = { type: "loopGroupChatChat:historyBatch", generation: 5, before: older.length, remaining: 0,
    html: older.map(bubble => bubble.render()).join("") };
  return { mode, html, refresh, patch, historyPatch, historyBatch };
}

async function verifyCompletionLifecycle(browser, baseUrl, fixtures, errors, results) {
  for (const fixture of fixtures) {
    for (const width of [280, 1080]) {
      const page = await browser.newPage({ viewport: { width, height: 760 }, colorScheme: "light", reducedMotion: "reduce" });
      page.on("pageerror", error => errors.page.push(error.message));
      page.on("console", message => { if (message.type() === "error") errors.console.push(message.text()); });
      page.on("response", response => { if (response.status() >= 400) errors.http.push(`${response.status()} ${response.url()}`); });
      page.on("requestfailed", request => errors.requestFailed.push(`${request.url()} ${request.failure()?.errorText}`));
      try {
        await page.addInitScript(() => { window.acquireVsCodeApi = () => ({ getState: () => ({}), setState: () => {}, postMessage: () => {} }); });
        await page.goto(`${baseUrl}/completion-${fixture.mode}`);
        await page.locator("#groupChatLoading").waitFor({ state: "hidden" });
        const timeline = page.locator("#timelineSlot");
        // Both panel modes must exercise the real footer button at both viewport widths.
        const collapsible = timeline.locator(fixture.mode === "classic"
          ? "details[data-subtask-disclosure]" : "details[data-acceptance-disclosure]");
        assert.equal(await collapsible.count(), fixture.mode === "classic" ? 4 : 2);
        const target = collapsible.first();
        const adjacent = collapsible.nth(1);
        const targetSummary = target.locator("summary");
        const arrow = target.getByRole("button", { name: "收起此消息", exact: true });
        for (const siblingOpen of [false, true]) {
          assert.equal(await target.evaluate(element => element.open), false, "target bubble starts collapsed");
          if (siblingOpen) await adjacent.locator("summary").click();
          await targetSummary.click();
          assert.equal(await target.evaluate(element => element.open), true, "title click opens current bubble");
          assert.equal(await arrow.isVisible(), true, "bottom arrow is visible at this width");
          assert.ok(await arrow.evaluate(element => element === element.parentElement.lastElementChild), "arrow follows the full body");
          await arrow.scrollIntoViewIfNeeded();
          const geometry = await arrow.evaluate(element => {
            const rect = element.getBoundingClientRect();
            const body = element.closest("details");
            return { fits: rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight,
              overflow: body.scrollWidth > body.clientWidth || document.documentElement.scrollWidth > innerWidth };
          });
          assert.deepEqual(geometry, { fits: true, overflow: false });
          await page.screenshot({ path: path.join(output, `${fixture.mode}-${width}-bottom-arrow-${siblingOpen}.png`) });
          await arrow.click();
          assert.equal(await target.evaluate(element => element.open), false, "direct bottom-arrow click closes current bubble");
          assert.equal(await adjacent.evaluate(element => element.open), siblingOpen, "adjacent bubble state is unchanged");
          assert.ok(await targetSummary.evaluate(element => document.activeElement === element), "click restores title focus");
          await page.keyboard.press("Space");
          assert.equal(await target.evaluate(element => element.open), true, "Space opens bubble from restored title focus");
          await arrow.focus();
          assert.ok(await arrow.evaluate(element => element.matches(":focus-visible") && getComputedStyle(element).outlineStyle !== "none"), "keyboard arrow focus has a visible outline");
          await page.keyboard.press("Enter");
          assert.equal(await target.evaluate(element => element.open), false, "Enter on bottom arrow closes bubble");
          assert.ok(await targetSummary.evaluate(element => document.activeElement === element && element.matches(":focus-visible")), "keyboard collapse restores visible title focus");
          assert.equal(await adjacent.evaluate(element => element.open), siblingOpen);
          if (siblingOpen) await adjacent.locator("summary").click();
        }
        const dispatches = timeline.locator("article.subtask-joined");
        assert.equal(await dispatches.count(), 2);
        assert.equal(await dispatches.filter({ hasText: "甲派发" }).count(), 1);
        assert.equal(await dispatches.filter({ hasText: "乙派发" }).count(), 1);
        assert.equal(await timeline.locator("details[data-completion-disclosure]").count(), 0);
        const all = timeline.locator("details[data-subtask-disclosure]");
        assert.equal(await all.count(), 4, "joined and ordinary turns are disclosures");
        const ids = await all.evaluateAll(elements => elements.map(element => element.id));
        assert.equal(new Set(ids).size, 4, "duplicate messages have unique disclosure IDs");
        const joinedDisclosures = dispatches.locator("details[data-subtask-disclosure]");
        assert.equal(await joinedDisclosures.count(), 2, `${fixture.mode}/${width}: fixture has adjacent joined bubbles`);
        const joinedTarget = joinedDisclosures.nth(0);
        const joinedSibling = joinedDisclosures.nth(1);
        const joinedSummary = joinedTarget.locator("summary");
        await joinedSummary.click();
        await joinedSibling.locator("summary").click();
        assert.equal(await joinedTarget.evaluate(element => element.open), true);
        assert.equal(await joinedSibling.evaluate(element => element.open), true);
        const joinedArrow = joinedTarget.getByRole("button", { name: "收起此消息", exact: true });
        assert.equal(await joinedArrow.isVisible(), true);
        await joinedArrow.click();
        assert.equal(await joinedTarget.evaluate(element => element.open), false,
          `${fixture.mode}/${width}: bottom arrow collapses its joined bubble`);
        assert.equal(await joinedSibling.evaluate(element => element.open), true,
          `${fixture.mode}/${width}: bottom arrow leaves its adjacent bubble unchanged`);
        assert.ok(await joinedSummary.evaluate(element => document.activeElement === element),
          `${fixture.mode}/${width}: bottom arrow returns focus to its summary`);
        await joinedSibling.locator("summary").click();
        results.push({ mode: fixture.mode, width, joinedBubbleBottomArrow: true, adjacentBubbleUnchanged: true,
          focusReturnsToSummary: true });
        for (const disclosure of await all.all()) {
          assert.equal(await disclosure.evaluate(element => element.open), false);
          assert.ok(await disclosure.locator("summary").evaluate(element => element.scrollWidth <= element.clientWidth));
        }
        const joined = dispatches.filter({ hasText: "乙派发" }).locator("details");
        assert.equal(await joined.locator("summary").innerText(), "已加入群聊");
        const ordinary = timeline.locator("article.subtask-turn:not(.thinking) details").first();
        assert.equal(await ordinary.locator("summary").innerText(), "发言内容");
        assert.ok(!(await ordinary.innerText()).includes("活动发言全文"));
        assert.equal(await timeline.locator("article.subtask-turn.thinking details").count(), 0);
        assert.equal(await timeline.locator("article.user-message details, article.main-turn:not(.acceptance-result) details").count(), 0);
        assert.equal(await dispatches.filter({ hasText: "乙派发" }).locator("header time").getAttribute("datetime"), "2026-12-07T00:00:00Z");
        const ordinarySummary = ordinary.locator("summary");
        await dispatches.first().scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(output, `${fixture.mode}-${width}-default-closed.png`) });
        await ordinarySummary.click();
        assert.equal(await ordinary.evaluate(element => element.open), true);
        assert.match(await ordinary.innerText(), /活动发言全文：保留原始内容。/u);
        await ordinarySummary.click();
        assert.equal(await ordinary.evaluate(element => element.open), false);
        await joined.locator("summary").focus();
        await page.keyboard.press("Space");
        assert.equal(await joined.evaluate(element => element.open), true);
        assert.match(await joined.innerText(), /乙派发/u);
        await ordinarySummary.focus();
        await page.keyboard.press("Enter");
        assert.equal(await ordinary.evaluate(element => element.open), true);
        await page.evaluate(patch => window.dispatchEvent(new MessageEvent("message", { data: patch })), fixture.refresh);
        assert.deepEqual(await all.evaluateAll(elements => elements.map(element => element.id)), ids);
        assert.equal(await joined.evaluate(element => element.open), true, "joined expanded state survives incremental refresh");
        assert.equal(await ordinary.evaluate(element => element.open), true, "ordinary expanded state survives incremental refresh");
        assert.ok(await ordinarySummary.evaluate(element => document.activeElement === element && element.matches(":focus-visible")));
        await page.keyboard.press("Enter");
        assert.equal(await ordinary.evaluate(element => element.open), false);
        await page.evaluate(patch => window.dispatchEvent(new MessageEvent("message", { data: patch })), { ...fixture.refresh, generation: 3,
          timelineHtml: fixture.refresh.timelineHtml.replace("主任务原始反馈。", "主任务刷新反馈。") });
        assert.equal(await ordinary.evaluate(element => element.open), false, "closed state survives refresh");
        assert.ok(await ordinarySummary.evaluate(element => document.activeElement === element));
        // Exercise the received acceptance-target path with a subtask disclosure ID.
        await page.evaluate(id => {
          const button = document.createElement("button");
          button.dataset.action = "jumpToAcceptance";
          button.dataset.acceptanceTarget = id;
          document.body.append(button);
          button.click();
          button.remove();
        }, ids[2]);
        assert.equal(await ordinary.evaluate(element => element.open), true, "acceptance target unfolds subtask before focus/scroll");
        assert.ok(await ordinarySummary.evaluate(element => document.activeElement === element));
        await page.screenshot({ path: path.join(output, `${fixture.mode}-${width}-before.png`) });
        await page.evaluate(patch => window.dispatchEvent(new MessageEvent("message", { data: patch })), fixture.patch);
        const details = timeline.locator('details[data-completion-disclosure="member-a"]');
        await details.waitFor();
        assert.equal(await dispatches.count(), 1);
        assert.equal(await dispatches.filter({ hasText: "甲派发" }).count(), 0);
        assert.equal(await dispatches.filter({ hasText: "乙派发" }).count(), 1);
        assert.equal(await details.evaluate(element => element.open), false);
        const summary = details.locator("summary");
        assert.equal((await summary.innerText()).trim(), "1：同名交付 已完成");
        assert.ok(await summary.evaluate(element => element.clientWidth > 0 && element.scrollWidth <= element.clientWidth));
        await summary.focus();
        assert.ok(await summary.evaluate(element => document.activeElement === element && element.matches(":focus-visible")));
        await page.screenshot({ path: path.join(output, `${fixture.mode}-${width}-collapsed.png`) });
        await page.keyboard.press("Enter");
        assert.equal(await details.evaluate(element => element.open), true);
        assert.match(await details.innerText(), /完整完成报告：第一行。/u);
        assert.match(await details.innerText(), /第二段保留全文。/u);
        await page.screenshot({ path: path.join(output, `${fixture.mode}-${width}-expanded.png`) });
        await page.keyboard.press("Enter");
        assert.equal(await details.evaluate(element => element.open), false);
        assert.equal(await joined.evaluate(element => element.open), true);
        assert.equal(await ordinary.evaluate(element => element.open), true);
        await ordinarySummary.focus();
        await page.evaluate(patch => window.dispatchEvent(new MessageEvent("message", { data: patch })), fixture.historyPatch);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.evaluate(batch => window.dispatchEvent(new MessageEvent("message", { data: batch })), fixture.historyBatch);
        await ordinary.waitFor();
        assert.equal(await joined.evaluate(element => element.open), true, "history prepend restores expanded joined state");
        assert.equal(await ordinary.evaluate(element => element.open), true, "history prepend restores expanded turn state");
        assert.ok(await ordinarySummary.evaluate(element => document.activeElement === element), "history prepend restores summary focus");
        assert.equal(await all.count(), 4, "history prepend does not duplicate disclosures");
        const pendingTargetId = ids[3];
        await page.evaluate(patch => window.dispatchEvent(new MessageEvent("message", { data: patch })), { ...fixture.historyPatch, generation: 6 });
        await page.evaluate(id => {
          const button = document.createElement("button");
          button.dataset.action = "jumpToAcceptance";
          button.dataset.acceptanceTarget = id;
          document.body.append(button);
          button.click();
          button.remove();
        }, pendingTargetId);
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await page.evaluate(batch => window.dispatchEvent(new MessageEvent("message", { data: batch })), { ...fixture.historyBatch, generation: 6 });
        const pendingTarget = page.locator(`[id="${pendingTargetId}"]`);
        await pendingTarget.waitFor();
        assert.equal(await pendingTarget.evaluate(element => element.open), true, "pending navigation expands the target after history arrives");
        assert.ok(await pendingTarget.locator("summary").evaluate(element => document.activeElement === element), "pending history target receives focus");
        assert.equal(await all.count(), 4);
        const overflow = await page.evaluate(() => ({ page: document.documentElement.scrollWidth > innerWidth,
          disclosures: [...document.querySelectorAll("details[data-subtask-disclosure]")].some(element => element.scrollWidth > element.clientWidth) }));
        assert.deepEqual(overflow, { page: false, disclosures: false });
        results.push({ mode: fixture.mode, width, beforeDispatches: 2, afterDispatches: 1,
          completedDispatchRemoved: true, otherSameTitleDispatchPreserved: true, defaultCollapsed: true,
          summaryFits: true, fullReportReadable: true, keyboardToggleAndFocus: true,
          bottomArrowClick: true, adjacentOpenAndClosedPreserved: true,
          bottomArrowKeyboardAndFocus: true, accessibleArrowName: "收起此消息", bottomArrowFitsWithoutOverflow: true,
          joinedAndOrdinaryDefaultClosed: true, mouseEnterSpace: true, refreshOpenClosedFocus: true,
          subtaskAcceptanceTarget: true, historyPrependOpenFocus: true, pendingHistoryTarget: true, overflow });
      } finally {
        await page.close();
      }
    }
  }
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  const errors = { page: [], console: [], http: [], requestFailed: [] };
  const result = { scope: "ordinary Loop+ generated webview and simulated VS Code API", viewport, messageLimit,
    historyCount: [initialHistoryCount, retryHistoryCount], phases: [], jumps: [], errors, outcome: "failed" };
  let browser, server, page;
  try {
    const initialTranscript = feedback(initialA) + feedback(initialB) + history("初验历史", initialHistoryCount)
      + `## 子任务发言：【子任务 1：${title}】\n- 成员 ID：${memberA.id}\n\n${completionReport}\n\n`;
    const initial = state([initialA, initialB], initialTranscript);
    const retry = state([initialA, initialB, retryA], initialTranscript + feedback(retryA) + history("复验历史", retryHistoryCount));
    const bubbleWindow = { start: 0 };
    const css = Object.entries(theme).map(([key, value]) => `--vscode-${key}:${value}`).join(";");
    const completionFixtures = ["classic", "loop-plus"].map(mode => completionLifecycleFixture(mode, css));
    const html = buildLoopGroupChatPanelHtml({ cspSource: "'self'" }, initial, undefined, 1, bubbleWindow, { nonce: "fixture-loop-plus-navigation" })
      .replace("<head>", `<head><style>:root{${css}}</style>`);
    const initialWindowStart = bubbleWindow.start;
    const refreshPatch = buildLoopGroupChatPanelContentPatch(initial, 2, { start: initialWindowStart, limit: messageLimit });
    const patch = buildLoopGroupChatPanelContentPatch(retry, 3, bubbleWindow);
    assert.ok(initialWindowStart > 0 && bubbleWindow.start > initialWindowStart,
      `production retention window advances across the patch: ${initialWindowStart} -> ${bubbleWindow.start}`);
    const files = [__filename, ...["webview/loopGroupChatPanel", "webview/loopGroupChatPanelRenderer", "webview/loopGroupChatPanelStyles",
      "webview/loopGroupChatBubbleRetention", "loopGroupChat", "loopGroupChatAcceptance", "loopPlusAcceptancePlan", "loopPlusScheduler",
      "test/vscodeMock"].map((file) => path.join(compiled, `${file}.js`))];
    writeJson("inputs.json", {
      node: process.version, platform: `${process.platform}/${process.arch}`, playwright: require(`${playwrightPath}/package.json`).version,
      chromium: process.env.CHROMIUM_PATH || chromium.executablePath(), fixtureSha256: sha256(JSON.stringify({ initial, retry })),
      htmlSha256: sha256(html), patchSha256: sha256(JSON.stringify(patch)), bubbleWindowStarts: [initialWindowStart, bubbleWindow.start],
      files: files.map((file) => ({ file: path.relative(root, file), sha256: sha256(fs.readFileSync(file)) })),
    });

    browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}) });
    result.chromiumVersion = browser.version();
    page = await browser.newPage({ viewport, colorScheme: "light", reducedMotion: "reduce" });
    page.setDefaultTimeout(6000);
    page.on("pageerror", (error) => errors.page.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.console.push(message.text()); });
    page.on("response", (response) => { if (response.status() >= 400) errors.http.push(`${response.status()} ${response.url()}`); });
    page.on("requestfailed", (request) => errors.requestFailed.push(`${request.url()} ${request.failure()?.errorText}`));
    await page.addInitScript(() => {
      let stored = { scroll: { stickToBottom: true } };
      window.fixtureHostMessages = [];
      window.acquireVsCodeApi = () => ({
        getState: () => stored,
        setState: (state) => { stored = state; },
        postMessage: (message) => window.fixtureHostMessages.push({ message, event: window.event?.type ?? null }),
      });
    });
    server = http.createServer((request, response) => {
      if (request.url === "/favicon.ico") return response.writeHead(204).end();
      const fixture = completionFixtures.find(fixture => request.url === `/completion-${fixture.mode}`);
      if (request.url !== "/" && !fixture) return response.writeHead(404).end();
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(fixture?.html || html);
    });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.fixtureHostMessages.some(({ message }) => message.type === "loopGroupChatChat:domReady"));
    const environment = await page.evaluate(() => ({ width: innerWidth, light: matchMedia("(prefers-color-scheme: light)").matches,
      reduce: matchMedia("(prefers-reduced-motion: reduce)").matches, background: getComputedStyle(document.body).backgroundColor }));
    assert.deepEqual(environment, { width: viewport.width, light: true, reduce: true, background: "rgb(255, 255, 255)" });
    result.environment = environment;

    const timeline = page.locator("main #timelineSlot");
    const completion = timeline.locator('details[data-completion-disclosure="member-a"]');
    const anchors = timeline.locator("article.acceptance-anchor");
    const drawer = page.locator("#panelSidebar");
    const toggle = page.locator("#sidebarToggle");
    const buttons = drawer.locator('button[data-action="jumpToAcceptance"]');
    const screenshot = (name) => page.screenshot({ path: path.join(output, `${name}.png`) });
    const assertAcceptanceHeader = async (anchor, { timestamp, displayTime }) => {
      assert.equal((await anchor.locator(".message-text strong").first().textContent())?.trim(), title);
      assert.doesNotMatch(await anchor.innerText(), /子任务：|loop-plus-acceptance-at:/u);
      const time = anchor.locator(".bubble-header time");
      if (!timestamp) {
        assert.equal(await time.count(), 0);
        return;
      }
      assert.equal(await time.innerText(), displayTime);
      assert.equal(await time.getAttribute("datetime"), timestamp.toISOString());
      const fits = await time.evaluate((element) => {
        const header = element.parentElement.getBoundingClientRect();
        const speaker = element.previousElementSibling.getBoundingClientRect();
        const time = element.getBoundingClientRect();
        return speaker.right <= time.left && header.right - time.right >= 0 && header.right - time.right <= 12;
      });
      assert.ok(fits, "timestamp fits at the right edge without overlapping the speaker");
    };
    const assertDrawer = async (open) => {
      assert.equal(await toggle.getAttribute("aria-expanded"), String(open));
      assert.equal(await drawer.getAttribute("aria-hidden"), String(!open));
      assert.equal(await drawer.evaluate((element) => element.inert), !open);
      assert.equal(await page.locator("#sidebarBackdrop").isVisible(), open);
      assert.equal(await page.locator(".layout").evaluate((element) => element.classList.contains("sidebar-open")), open);
    };
    const assertTrimmed = async (name, missing, retained, expected, expanded = []) => {
      const count = await timeline.locator("article.message").count();
      const text = await timeline.innerText();
      result.phases.push({ name, count, missing: missing.filter((marker) => !text.includes(marker)), anchors: await anchors.count() });
      assert.ok(count < messageLimit, `${name}: trimmed timeline (${count} articles)`);
      for (const marker of missing) assert.ok(!text.includes(marker), `${name}: trimmed ${marker}`);
      assert.ok(text.includes(retained), `${name}: latest ordinary message remains`);
      assert.equal(await anchors.count(), expected.length, `${name}: exact anchor count`);
      assert.equal(await buttons.count(), expected.length, `${name}: exact button count`);
      assert.deepEqual((await buttons.locator(".member-name").allTextContents()).sort(),
        expected.map((review) => "子任务 " + (review.member.id === memberA.id ? 1 : 2) + "：" + title).sort());
      for (const review of expected) {
        const { marker, acceptance, withSecurity } = review;
        const anchor = anchors.filter({ hasText: marker });
        assert.equal(await anchor.count(), 1, `${name}: preserved ${marker}`);
        await assertAcceptanceHeader(anchor, review);
        const disclosure = anchor.locator("details[data-acceptance-disclosure]");
        assert.equal(await disclosure.count(), 1, `${name}: ${acceptance} feedback has a disclosure`);
        assert.equal(await disclosure.evaluate((element) => element.open), expanded.includes(marker),
          `${name}: ${acceptance} feedback disclosure state`);
        const summary = await disclosure.locator("summary").innerText();
        assert.ok(summary.includes(title));
        assert.ok(summary.includes(acceptance === "passed" ? "验收通过" : "验收失败"));
        assert.equal(await disclosure.locator("table").isVisible(), expanded.includes(marker));
        const table = anchor.locator("table");
        assert.equal(await table.count(), 1);
        const rows = table.locator("tbody tr");
        assert.deepEqual(await rows.locator("td:first-child").allTextContents(), [
          "实现完整性", "测试验证", ...(withSecurity ? ["附加审查：安全审查"] : []),
        ]);
        assert.match(await rows.first().locator("td").last().textContent(), acceptance === "failed" ? /^❌/u : /^✅/u);
        if (withSecurity) assert.equal(await rows.last().locator("td").last().textContent(), "✅ 输入边界已校验");
      }
    };
    const inspectAnchor = (anchor) => anchor.evaluate((element) => {
      const main = element.closest("main");
      const mainRect = main.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      const body = element.querySelector(".message-text").getBoundingClientRect();
      const overlap = (bounds) => ({
        width: Math.max(0, Math.min(bounds.right, mainRect.right, innerWidth) - Math.max(bounds.left, mainRect.left, 0)),
        height: Math.max(0, Math.min(bounds.bottom, mainRect.bottom, innerHeight) - Math.max(bounds.top, mainRect.top, 0)),
      });
      return { id: element.id, activeId: document.activeElement.id, focused: document.activeElement === element && document.hasFocus(),
        tabIndex: element.tabIndex, scrollTop: main.scrollTop, overlap: overlap(rect), bodyOverlap: overlap(body),
        anchorRect: rect.toJSON(), mainRect: mainRect.toJSON() };
    });
    const jump = async (review, name, { mustScroll = false, scrollToBottom = false } = {}) => {
      await assertDrawer(true);
      if (scrollToBottom) {
        await page.locator("main").evaluate((element) => { element.scrollTop = element.scrollHeight; });
      }
      const { member, marker } = review;
      const started = new Date(member.lastStartedAt).toLocaleString("zh-CN");
      const button = buttons.filter({ has: page.locator(`[data-member-last-started=${JSON.stringify(started)}]`) });
      assert.equal(await button.count(), 1, `${name}: identify member independently of acceptance target and title`);
      const anchor = anchors.filter({ has: page.locator(".message-text", { hasText: marker }) });
      assert.equal(await anchor.count(), 1, `${name}: locate expected event body`);
      const before = await inspectAnchor(anchor);
      const linkedId = await button.getAttribute("data-acceptance-target");
      const check = { name, memberId: member.id, eventId: buildLoopPlusFinishEventId(member.id, review.attemptId), before, linkedId };
      result.jumps.push(check);
      assert.equal(linkedId, before.id, `${name}: button links to own latest reviewed event`);
      assert.equal(await page.locator(`[id=${JSON.stringify(linkedId)}]`).count(), 1, `${name}: target id is unique`);
      if (mustScroll) assert.equal(before.overlap.height, 0, `${name}: target starts outside visible timeline`);
      await button.click();
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const disclosure = anchor.locator("details[data-acceptance-disclosure]");
      assert.equal(await disclosure.evaluate((element) => element.open), true, `${name}: member navigation expands ${review.acceptance} feedback`);
      const after = check.after = await inspectAnchor(anchor);
      assert.equal(after.focused, true, `${name}: native focus is on the acceptance article`);
      assert.equal(after.tabIndex, -1, `${name}: anchor is programmatically focusable`);
      assert.ok(after.bodyOverlap.width > 0 && after.bodyOverlap.height > 0, `${name}: focused message body is inside the clipped viewport`);
      if (mustScroll) assert.notEqual(after.scrollTop, before.scrollTop, `${name}: timeline scrolled into view`);
      await assertDrawer(false);
    };

    const assertDisclosureInteraction = async (review) => {
      const anchor = anchors.filter({ hasText: review.marker });
      const disclosure = anchor.locator("details[data-acceptance-disclosure]");
      const summary = disclosure.locator("summary");
      await disclosure.evaluate((element) => { element.open = false; });
      await summary.click();
      assert.equal(await disclosure.evaluate((element) => element.open), true, "clicking the summary expands the passed feedback");
      assert.equal(await disclosure.locator("table").isVisible(), true);
      await summary.click();
      assert.equal(await disclosure.evaluate((element) => element.open), false, "clicking the summary again collapses the passed feedback");
      await summary.focus();
      await page.keyboard.press("Enter");
      assert.equal(await disclosure.evaluate((element) => element.open), true, "keyboard activation expands the passed feedback");
      const currentDisclosureId = await disclosure.getAttribute("data-acceptance-disclosure");
      const sibling = timeline.locator(`details[data-acceptance-disclosure]:not([data-acceptance-disclosure="${currentDisclosureId}"])`).first();
      assert.equal(await sibling.count(), 1, "fixture has a distinct adjacent acceptance disclosure");
      assert.notEqual(await sibling.getAttribute("data-acceptance-disclosure"), currentDisclosureId);
      await sibling.locator("summary").click();
      assert.equal(await sibling.evaluate((element) => element.open), true);
      const collapseButton = disclosure.locator('button[data-action="collapseDisclosure"]');
      assert.equal(await collapseButton.count(), 1, "expanded feedback exposes its bottom collapse arrow");
      await collapseButton.click();
      assert.equal(await disclosure.evaluate((element) => element.open), false, "clicking the bottom arrow collapses the current feedback");
      assert.ok(await summary.evaluate((element) => document.activeElement === element), "collapse returns keyboard focus to the summary");
      assert.equal(await sibling.evaluate((element) => element.open), true, "bottom arrow leaves adjacent disclosures unchanged");
      await sibling.locator("summary").click();
      await summary.focus();
      await page.keyboard.press("Space");
      assert.equal(await disclosure.evaluate((element) => element.open), true, "Space expands the passed feedback");
      await page.keyboard.press("Enter");
      assert.equal(await disclosure.evaluate((element) => element.open), false, "keyboard activation collapses the passed feedback");
    };

    await assertDrawer(false);
    assert.equal(await completion.count(), 1, "completed report disclosure is rendered");
    assert.equal(await completion.evaluate((element) => element.open), false, "completed report is collapsed by default");
    const completionSummary = completion.locator("summary");
    assert.equal((await completionSummary.innerText()).trim(), "1：同名交付 已完成");
    const completionNarrow = await completionSummary.evaluate((element) => ({
      clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
      wraps: getComputedStyle(element).overflowWrap === "anywhere",
    }));
    assert.ok(completionNarrow.clientWidth > 0 && completionNarrow.scrollWidth <= completionNarrow.clientWidth,
      "completion summary remains readable without horizontal overflow at 280px");
    result.completionDisclosure = { defaultOpen: false, summary: await completionSummary.innerText(), focusVisible: false,
      narrow: completionNarrow, viewports: [viewport.width, 1080], bodyVisibleWhenExpanded: true };
    assert.ok(!(await completion.innerText()).includes(completionReport), "collapsed summary does not repeat the report body");
    await completionSummary.focus();
    assert.equal(await completionSummary.evaluate((element) => document.activeElement === element), true, "native summary receives keyboard focus");
    const focusVisible = await completionSummary.evaluate((element) => element.matches(":focus-visible"));
    assert.ok(focusVisible, "keyboard focus has a visible focus state");
    await page.keyboard.press("Enter");
    assert.equal(await completion.evaluate((element) => element.open), true, "Enter expands completed report");
    assert.ok((await completion.innerText()).includes(completionReport), "expanded disclosure retains full report");
    await page.keyboard.press("Enter");
    assert.equal(await completion.evaluate((element) => element.open), false, "Enter collapses completed report");
    result.completionDisclosure.focusVisible = focusVisible;
    await screenshot("completion-collapsed-narrow");
    await page.setViewportSize({ width: 1080, height: 760 });
    await completion.scrollIntoViewIfNeeded();
    const completionWide = await completion.locator("summary").evaluate((element) => {
      return { clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
        wraps: getComputedStyle(element).overflowWrap === "anywhere" };
    });
    assert.ok(completionWide.clientWidth > 0 && completionWide.scrollWidth <= completionWide.clientWidth,
      "completion summary remains readable without horizontal overflow at 1080px");
    result.completionDisclosure.wide = completionWide;
    await page.setViewportSize(viewport);
    await assertTrimmed("initial", ["初验历史消息-1。"], `初验历史消息-${initialHistoryCount}。`, [initialA, initialB]);
    await timeline.locator("details[data-acceptance-disclosure]").first().scrollIntoViewIfNeeded();
    await screenshot("initial-collapsed");
    await assertDisclosureInteraction(initialA);
    await assertDisclosureInteraction(initialB);
    await toggle.click();
    await jump(initialA, "initial-a", { mustScroll: true, scrollToBottom: true });
    await screenshot("initial-a-focused");
    await toggle.click();
    await jump(initialB, "initial-b");
    await page.evaluate((data) => window.dispatchEvent(new MessageEvent("message", { data })), refreshPatch);
    await assertTrimmed("refresh", ["初验历史消息-1。"], `初验历史消息-${initialHistoryCount}。`,
      [initialA, initialB], [initialA.marker, initialB.marker]);
    await toggle.click();
    await assertDrawer(true);
    await page.evaluate((data) => {
      window.fixtureOriginalMain = document.querySelector("main");
      window.dispatchEvent(new MessageEvent("message", { data }));
    }, patch);
    assert.ok(await page.evaluate(() => window.fixtureOriginalMain === document.querySelector("main")), "contentPatch keeps the same document and main container");
    await assertDrawer(true);
    await assertTrimmed("retry", [initialA.marker, `初验历史消息-${initialHistoryCount}。`, "复验历史消息-1。"],
      `复验历史消息-${retryHistoryCount}。`, [initialB, retryA], [initialB.marker]);
    assert.equal(await anchors.filter({ hasText: initialB.marker }).locator("details").evaluate((element) => element.open), true,
      "contentPatch preserves the expanded state of an existing passed feedback");
    await screenshot("retry-drawer-open");
    await jump(retryA, "retry-a");
    await screenshot("retry-a-focused");
    await toggle.click();
    await jump(initialB, "retry-b", { mustScroll: true, scrollToBottom: true });
    await screenshot("retry-b-focused");
    await page.setViewportSize({ width: 1080, height: 760 });
    const wideAnchor = anchors.filter({ hasText: retryA.marker });
    await wideAnchor.scrollIntoViewIfNeeded();
    await assertAcceptanceHeader(wideAnchor, retryA);
    await screenshot("retry-a-wide");

    result.hostMessages = await page.evaluate(() => window.fixtureHostMessages);
    const isBackgroundRefresh = ({ message, event }) => message.type === "loopGroupChatChat:refresh" && (event === null || event === "visibilitychange");
    result.backgroundRefreshCount = result.hostMessages.filter(isBackgroundRefresh).length;
    assert.deepEqual(result.hostMessages.filter((entry) => !isBackgroundRefresh(entry)).map(({ message }) => message),
      [{ type: "loopGroupChatChat:domReady", generation: 1 }], "only initial handshake; drawer, patch and acceptance navigation send no host action");
    result.completionLifecycle = [];
    await verifyCompletionLifecycle(browser, `http://127.0.0.1:${server.address().port}`, completionFixtures, errors, result.completionLifecycle);
    assert.equal(Object.values(errors).flat().length, 0, JSON.stringify(errors));
    result.outcome = "passed";
  } catch (error) {
    result.failure = error.stack || String(error);
    if (page) {
      result.hostMessages = await page.evaluate(() => window.fixtureHostMessages).catch(() => []);
      await page.screenshot({ path: path.join(output, "failure.png"), timeout: 2000 }).catch(() => {});
    }
    throw error;
  } finally {
    result.errorCounts = Object.fromEntries(Object.entries(errors).map(([type, entries]) => [type, entries.length]));
    writeJson("result.json", result);
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  }
  console.log(`PASS 280px / 1080px Loop/Loop+ subtask disclosures and Loop+ acceptance navigation: ${result.jumps.length} jumps, keyboard disclosure passed, no browser errors; ${output}`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
