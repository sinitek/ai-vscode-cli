const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
require("../dist/test/vscodeMock").installVscodeMock();
const { buildLoopGroupChatPanelHtml, buildLoopGroupChatPanelContentPatch } = require("../dist/webview/loopGroupChatPanel");
const { buildLoopGroupChatPanelState } = require("../dist/extensionHost/loopGroupChatPanelCoordinator");
const { supportsLoopPlusCloneReview } = require("../dist/loopplusclonereview");
const { createLoopPlusScheduler } = require("../dist/loopPlusScheduler");
const { LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES } = require("../dist/loopPlusAcceptancePlan");
const { getLoopPlusDefaultAcceptanceCriteria } = require("../dist/loopPlusAcceptancePolicy");

const task = {
  id: "continue-refresh", cli: "codex", status: "stopped", rootPrompt: "验证群聊继续说明。",
  taskStoreFile: "", mainCommunicationFile: "", currentRound: 1, updatedAt: 1,
  canContinue: true, canSupplement: true, canStop: false, progressPercent: 30,
};
const state = {
  task, rounds: [], chatMarkdown: "", loopPlus: {
    ok: true, schedulingMode: "event_driven", activity: "paused", phase: "paused", wakePending: false,
    currentReview: null, reviewQueue: [], currentReviewCount: 0, reviewQueueCount: 0, visibleReviewCount: 0,
    running: [], pending: [], runningCount: 0, pendingCount: 0, seenAttempts: [],
  },
};

function failedV2ReviewVerdict(eventId) {
  const checks = LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map((name) => {
    const criteria = getLoopPlusDefaultAcceptanceCriteria(name).map((criterion) => ({
      ...criterion,
      passed: !(name === "dispatched work" && criterion.id === "required_delivery"),
      detail: `合成验收证据：${criterion.id}`,
    }));
    return {
      name,
      passed: criteria.filter((criterion) => criterion.priority === "high").every((criterion) => criterion.passed),
      detail: "按 V2 高优先级标准计算。",
      criteria,
    };
  });
  return {
    eventId,
    acceptance: "failed",
    acceptancePolicyVersion: 3,
    acceptanceEvidenceVersion: 1,
    repairGuidance: "恢复测试中的交付缺口并复验。",
    checks,
    acceptancePlanResults: [],
    expectedAcceptancePlanKeys: [],
  };
}

let browser;
before(async () => { browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH }); });
after(async () => { await browser?.close(); });

async function openGroupChat(context, initialState = state, viewport) {
  const page = await browser.newPage({ reducedMotion: "reduce", ...(viewport ? { viewport } : {}) });
  const errors = [];
  context.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("requestfailed", (request) => errors.push(request.url()));
  const html = buildLoopGroupChatPanelHtml({ cspSource: "'self'" }, initialState, undefined, 1);
  await page.route("https://group-chat.test/**", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
  await page.addInitScript(() => {
    let stored;
    window.posted = [];
    window.acquireVsCodeApi = () => ({ getState: () => stored, setState: (value) => { stored = value; }, postMessage: (message) => window.posted.push(message) });
  });
  await page.goto("https://group-chat.test/");
  await page.waitForFunction(() => window.posted.some((message) => message.type === "loopGroupChatChat:domReady"));
  const deliver = (data) => page.evaluate((message) => window.dispatchEvent(new MessageEvent("message", { data: message })), data);
  const refresh = (generation, changes) => deliver(buildLoopGroupChatPanelContentPatch({ ...state, task: { ...task, ...changes } }, generation));
  const requests = () => page.evaluate(() => window.posted.filter((message) => message.type === "loopGroupChatChat:continueTask"));
  return { page, deliver, refresh, requests, button: page.locator('[data-action="continueTask"]'), dialog: page.locator("#continueDialogBackdrop") };
}

test("waiting for storage is visible while the same reservation is pending", async (context) => {
  const running = [{ subtaskId: "plot", attemptId: "plot-2", title: "绘图", state: "running", waitingForStorage: true }];
  const pending = { ...state, task: { ...task, status: "running" },
    loopPlus: { ...state.loopPlus, activity: "waiting", phase: "awaiting_subtasks", running, runningCount: 1 } };
  const { page } = await openGroupChat(context, pending);
  assert.equal(await page.getByText("等待任务存储确认启动", { exact: true }).isVisible(), true);
});

test("群聊区分主模型能力、并行验收运行和主任务验收", async (context) => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  const subtasks = ["alpha", "bravo"].map(id => ({ subtaskId: id, attemptId: `${id}-1` }));
  scheduler.dispatch(subtasks);
  for (const attempt of subtasks) scheduler.finish({ ...attempt, outcome: "completed" });
  const prepared = scheduler.prepareReviewBatch(4, () => true);
  const record = { ...task, status: "running", schedulingMode: "event_driven", workspaceKey: "smoke", createdAt: 1,
    subTasks: subtasks.map(({ subtaskId }) => ({ id: subtaskId, title: subtaskId, status: "completed" })),
    loopPlus: scheduler.snapshot(), rounds: [], communicationDir: "" };
  let mainCli = "grok";
  let enabled = true;
  let parallelReviewPhase;
  let activeReviewEventIds = [];
  const deps = {
    collectRunningTaskIds: () => new Set([record.id]), getActiveSubtaskIds: () => [],
    readTaskRecord: () => record, getActiveReviewEventIds: () => activeReviewEventIds,
    getParallelReviewPhase: () => parallelReviewPhase,
    parallelReviewEnabled: () => enabled,
    supportsParallelReview: cli => supportsLoopPlusCloneReview(cli),
    resolveMainPromptTarget: () => ({ cli: mainCli, tabId: "main", sessionId: null }), isTabRunActive: () => false,
    readTextFileIfNonEmpty: () => "## 群聊\n", fileExists: () => true,
    getSelectedCliModel: () => null, getActiveConfigIdForCli: () => null, t: key => key,
  };
  const project = () => buildLoopGroupChatPanelState(record, deps);
  const { page, deliver } = await openGroupChat(context, project());
  let generation = 1;
  const update = () => deliver(buildLoopGroupChatPanelContentPatch(project(), ++generation));
  const panel = page.locator("#taskPanelSlot section");
  const capability = panel.locator('[data-loop-plus-field="parallel-review-capability"]');
  const activity = panel.locator('[data-loop-plus-field="activity"] .meta-value');
  const reviewTag = panel.locator('[data-loop-plus-count="reviewing"]');
  const members = page.locator("#rosterPanelSlot .roster-member-row");

  assert.equal(await capability.textContent(), "支持并行验收");
  assert.equal(await panel.locator(":scope > :last-child").textContent(), "支持并行验收");
  assert.match(await activity.textContent(), /当前验收尚未开始/);
  assert.equal(await reviewTag.textContent(), "验收中 0");

  activeReviewEventIds = prepared.items.map(({ eventId }) => eventId);
  parallelReviewPhase = "preparing";
  await update();
  assert.equal(await reviewTag.textContent(), "准备并行验收 2");
  assert.equal(await members.getByText("并行验收中", { exact: true }).count(), 0);

  parallelReviewPhase = "running";
  await update();
  assert.match(await activity.textContent(), /^并行验收中/);
  assert.equal(await reviewTag.textContent(), "并行验收中 2");
  assert.equal(await members.getByText("并行验收中", { exact: true }).count(), 2);
  const mainMember = members.filter({ hasText: "主任务" });
  const mainThinking = page.locator('[data-thinking-kind="main"][data-thinking-id="main"]');
  assert.equal(await mainMember.getByText("等待中", { exact: true }).isVisible(), true);
  assert.equal(await mainThinking.count(), 0);
  assert.equal(await page.locator("#statusBarSlot, .chat-status-bar").count(), 0);

  parallelReviewPhase = "main-verdict";
  await update();
  assert.equal(await reviewTag.textContent(), "验收回执确认 2");
  assert.equal(await mainMember.getByText("验收回执确认", { exact: true }).isVisible(), true);

  parallelReviewPhase = "fallback";
  await update();
  assert.equal(await reviewTag.textContent(), "已转普通验收 2");

  parallelReviewPhase = undefined;
  await update();
  assert.match(await activity.textContent(), /^验收中/);
  assert.equal(await reviewTag.textContent(), "验收中 2");
  assert.equal(await mainMember.getByText("验收中", { exact: true }).isVisible(), true);
  assert.equal(await mainThinking.isVisible(), true);
  assert.equal(await members.getByText("并行验收中", { exact: true }).count(), 0);
  assert.equal(await capability.count(), 1);

  enabled = false;
  await update();
  assert.equal(await capability.count(), 0);
  enabled = true;
  mainCli = "claude";
  await update();
  assert.equal(await capability.textContent(), "当前 CLI 暂不支持并行验收，仍由主任务照常验收。");
});

test("main retry attempts and reasons render as system chat bubbles", async (context) => {
  const initialState = { ...state, rounds: [{ key: "execution-1", loopRound: 1, status: "running", startedAt: 1, participants: [] }],
    chatMarkdown: "## 群聊规则\n先核对当前任务状态。\n" };
  const { page, deliver } = await openGroupChat(context, initialState);
  const bubble = page.locator(".message.task-event");
  assert.equal(await bubble.count(), 0);
  const retryState = { ...initialState,
    chatMarkdown: initialState.chatMarkdown + "\n## 主任务重试第 2 次\n重试原因：上一次主任务调用意外退出，正在原会话续跑。\n" };
  await deliver(buildLoopGroupChatPanelContentPatch(retryState, 2));
  assert.equal(await bubble.locator(".speaker").textContent(), "主任务重试第 2 次");
  assert.equal(await bubble.locator(".message-text").innerText(), "重试原因：上一次主任务调用意外退出，正在原会话续跑。");
  assert.equal(await bubble.count(), 1);
});

for (const [width, colorScheme, badgeBackground, badgeForeground, errorForeground] of [
  [1440, "dark", "#484848", "#ffffff", "#f14c4c"],
  [280, "light", "#e0e0e0", "#222222", "#a1260d"],
]) {
  test(`群聊验收失败标签在 ${width}px ${colorScheme} 下原位更新`, async (context) => {
    const participant = (id, status) => ({ id, title: id, role: "subtask", status });
    const project = (status) => ({ ...state, rounds: [{ round: 1,
      participants: [participant("reviewed", status), participant("blocked", "blocked")],
    }] });
    const { page, deliver } = await openGroupChat(context, project("acceptance_passed"), { width, height: 740 });
    await page.emulateMedia({ colorScheme });
    await page.evaluate(({ badgeBackground, badgeForeground, errorForeground }) => {
      document.documentElement.dataset.statusSmoke = "original";
      document.body.style.setProperty("--vscode-badge-background", badgeBackground);
      document.body.style.setProperty("--vscode-badge-foreground", badgeForeground);
      document.body.style.setProperty("--vscode-errorForeground", errorForeground);
    }, { badgeBackground, badgeForeground, errorForeground });
    const summary = page.locator(".loop-plus-status-summary");
    const failed = summary.locator('[data-loop-plus-count="acceptance_failed"]');
    const background = (tag) => tag.evaluate((element) => getComputedStyle(element).backgroundColor);
    if (width <= 400) await page.locator("#sidebarToggle").click();
    assert.equal(await failed.textContent(), "验收失败 0");
    const emptyBackground = await background(failed);
    await deliver(buildLoopGroupChatPanelContentPatch(project("acceptance_failed"), 2));
    await page.waitForFunction(() => document.querySelector('.loop-plus-status-tag[data-loop-plus-count="acceptance_failed"]')?.textContent === "验收失败 1");
    const style = await failed.evaluate((tag) => {
      const blocked = tag.nextElementSibling;
      const metrics = (element) => {
        const computed = getComputedStyle(element);
        return [computed.backgroundColor, computed.color, computed.fontSize, computed.borderRadius, computed.padding];
      };
      return { tagName: tag.tagName, tabIndex: tag.tabIndex, previous: tag.previousElementSibling.dataset.loopPlusCount,
        next: blocked.dataset.loopPlusCount, failed: metrics(tag), blocked: metrics(blocked) };
    });
    assert.deepEqual([style.tagName, style.tabIndex, style.previous, style.next], ["SPAN", -1, "pending", "blocked"]);
    assert.deepEqual(style.failed, style.blocked);
    assert.notEqual(style.failed[0], emptyBackground);
    const layout = await summary.evaluate((element) => ({ wrap: getComputedStyle(element).flexWrap,
      rows: new Set([...element.children].map((child) => child.offsetTop)).size,
      scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
    assert.equal(layout.wrap, "wrap");
    if (width === 280) assert.ok(layout.rows > 1);
    assert.ok(layout.scrollWidth <= layout.clientWidth + 1, JSON.stringify(layout));
    await deliver(buildLoopGroupChatPanelContentPatch(project("acceptance_passed"), 3));
    await page.waitForFunction(() => document.querySelector('.loop-plus-status-tag[data-loop-plus-count="acceptance_failed"]')?.textContent === "验收失败 0");
    assert.equal(await background(failed), emptyBackground);
    await deliver(buildLoopGroupChatPanelContentPatch(project("waiting_repair"), 4));
    await page.waitForFunction(() => document.querySelector('[data-loop-plus-count="waiting_repair"]')?.textContent === "等待返修 1");
    assert.equal(await page.locator(".member-status-pending").filter({ hasText: "等待返修" }).count(), 1);
    await deliver(buildLoopGroupChatPanelContentPatch(project("repairing"), 5));
    await page.waitForFunction(() => document.querySelector('[data-loop-plus-count="repairing"]')?.textContent === "修复中 1");
    assert.equal(await summary.locator('[data-loop-plus-count="waiting_repair"]').textContent(), "等待返修 0");
    assert.equal(await page.locator("html").getAttribute("data-status-smoke"), "original");
  });
}

test("a native click spanning a progress refresh opens the Loop+ continuation dialog", async (context) => {
  const { page, button, dialog, refresh, requests } = await openGroupChat(context);
  const bounds = await button.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await refresh(2, { progressPercent: 31 });
  await page.mouse.up();
  assert.equal(await dialog.isVisible(), true, "releasing the button should open the dialog");
  const input = page.locator("#continueDialogInput");
  await input.fill("从上次暂停处继续");
  await refresh(3, { progressPercent: 32 });
  assert.equal(await input.inputValue(), "从上次暂停处继续");
  assert.equal(await input.evaluate((element) => document.activeElement === element), true);
  await input.press("Escape");
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await button.evaluate((element) => document.activeElement === element), true);
  await button.press("Space");
  assert.equal(await dialog.isVisible(), true);
  await input.press("Escape");
  await page.mouse.down();
  await refresh(4, { canContinue: false, canStop: true, status: "running" });
  await page.mouse.up();
  assert.equal(await button.count(), 0);
  assert.equal(await page.locator('[data-action="stopTask"]').count(), 1);
  assert.equal(await dialog.isVisible(), false);
  assert.deepEqual(await requests(), []);
});

const clarification = (interactionId) => ({
  interactionId, title: "主模型需要确认", instruction: "请说明范围", submitLabel: "提交", cancelLabel: "拒绝",
  formFields: [{ id: "scope", label: "范围", type: "textarea" }],
});

for (const [mode, initialState] of [["Loop", { ...state, loopPlus: undefined }], ["Loop+", state]]) {
  test(`${mode} 补充需求编辑中消息照常到达，关闭后显示最新澄清`, async (context) => {
    const { page, deliver } = await openGroupChat(context, initialState);
    const opener = page.getByRole("button", { name: "补充需求" });
    const input = page.locator("#continueDialogInput");
    await opener.click();
    const draft = "先保留这段草稿\n再补充验收条件";
    await input.fill(draft);
    const original = await input.elementHandle();
    await original.evaluate(element => element.setSelectionRange(2, 6, "backward"));
    for (const generation of [2, 3]) {
      const text = `执行进度更新 ${generation}`;
      await deliver(buildLoopGroupChatPanelContentPatch({ ...initialState,
        task: { ...task, progressPercent: 40 + generation },
        rounds: [{ key: "execution-1", loopRound: 1, status: "running", participants: [] }],
        chatMarkdown: `## 补充需求\n\n${text}\n`,
        clarification: clarification(`request-${generation}`),
      }, generation));
      assert.equal(await page.locator("#timelineSlot").getByText(text, { exact: true }).count(), 1);
      assert.deepEqual(await original.evaluate(element => {
        const rect = element.getBoundingClientRect();
        return [element.isConnected, document.activeElement === element, document.elementFromPoint(rect.x + 4, rect.y + 4) === element,
          element.value, element.selectionStart, element.selectionEnd, element.selectionDirection];
      }), [true, true, true, draft, 2, 6, "backward"]);
    }
    await page.locator("#continueDialogConfirm").click();
    await page.locator('[data-interaction-id="request-3"]:visible [data-clarify-field]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.posted.filter(message => message.type === "loopGroupChatChat:supplementTask").map(message => message.prompt)), [draft]);
  });
}

test("提问期间收到答复和定时刷新，已撤回的澄清不会在关闭后弹出", async (context) => {
  const { page, deliver } = await openGroupChat(context);
  await page.getByRole("button", { name: "我要提问" }).click();
  const input = page.locator("#askChatInput");
  await input.fill("还在写的下一问");
  const original = await input.elementHandle();
  const pending = buildLoopGroupChatPanelContentPatch({ ...state, clarification: clarification("withdrawn") }, 2);
  await deliver(pending);
  await deliver({ type: "loopGroupChatChat:askThread", thread: { messages: [{ id: "reply", role: "assistant", content: "先前问题的答复" }] } });
  await page.locator("#askChatMessages").getByText("先前问题的答复", { exact: true }).waitFor();
  await page.waitForFunction(() => window.posted.some(message => message.type === "loopGroupChatChat:refresh"), undefined, { timeout: 8000 });
  await deliver(buildLoopGroupChatPanelContentPatch(state, 3));
  await deliver(pending);
  assert.deepEqual(await original.evaluate(element => [document.activeElement === element, element.value]), [true, "还在写的下一问"]);
  await page.locator("#askChatClose").click();
  assert.equal(await page.locator("#clarificationSlot").locator("[data-interaction-id]").count(), 0);
});

test("同一条澄清在消息更新期间保留原表单并只提交一次", async (context) => {
  const initialState = { ...state, clarification: clarification("active") };
  const { page, deliver } = await openGroupChat(context, initialState);
  const field = page.locator("#clarificationDialogForm [data-clarify-field]");
  await field.fill("本次只改群聊");
  const original = await field.elementHandle();
  await page.waitForFunction(() => window.posted.some(message => message.type === "loopGroupChatChat:refresh"), undefined, { timeout: 8000 });
  await deliver(buildLoopGroupChatPanelContentPatch({ ...initialState, task: { ...task, progressPercent: 79 } }, 2));
  assert.equal(await page.getByRole("progressbar").getAttribute("aria-valuenow"), "79");
  assert.deepEqual(await original.evaluate(element => [element.isConnected, document.activeElement === element, element.value]), [true, true, "本次只改群聊"]);
  await page.locator("#clarificationDialogSubmit").click();
  assert.deepEqual(await page.evaluate(() => window.posted.filter(message => message.type === "loopGroupChatChat:submitClarification")), [
    { type: "loopGroupChatChat:submitClarification", interactionId: "active", values: { scope: "本次只改群聊" } },
  ]);
});

test("点击补充需求的过程中进度更新仍可打开弹窗", async (context) => {
  const { page, refresh, dialog } = await openGroupChat(context);
  const opener = page.getByRole("button", { name: "补充需求" });
  const bounds = await opener.boundingBox();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await refresh(2, { progressPercent: 31 });
  await page.mouse.up();
  assert.equal(await dialog.isVisible(), true);
  await page.locator("#continueDialogInput").press("Escape");
  assert.equal(await opener.evaluate(element => element === document.activeElement), true);
});

test("群聊消息更新保留正在操作的模型选择控件", async (context) => {
  const options = ["first", "second"].map(value => ({ value, label: value }));
  const initialState = { ...state, modelSwitch: { fields: [{ role: "main", label: "主模型", cli: "codex", model: "first", options }] } };
  const { page, deliver } = await openGroupChat(context, initialState);
  await page.getByRole("button", { name: "切模型" }).click();
  const select = page.locator("#modelSwitch-main");
  await select.selectOption("second");
  const original = await select.elementHandle();
  await deliver(buildLoopGroupChatPanelContentPatch({ ...initialState, chatMarkdown: "## 主任务发言\n\n已有新消息\n" }, 2));
  assert.deepEqual(await original.evaluate(element => [element.isConnected, document.activeElement === element, element.value]), [true, true, "second"]);
  const changedField = { ...initialState.modelSwitch.fields[0], options: [options[0]] };
  await deliver(buildLoopGroupChatPanelContentPatch({ ...initialState, modelSwitch: { fields: [changedField] } }, 3));
  assert.equal(await select.inputValue(), "first");
  assert.equal(await select.evaluate(element => document.activeElement === element), true);
});

test("a resumable patch restores a settled button even when the toolbar markup repeats", async (context) => {
  const { page, button, dialog, deliver, refresh, requests } = await openGroupChat(context);
  await refresh(2, {});
  await button.click();
  await page.locator("#continueDialogInput").fill("继续验证");
  await page.locator("#continueDialogConfirm").click();
  const [request] = await requests();
  assert.equal(request.prompt, "继续验证");
  await refresh(3, {});
  assert.equal(await button.isDisabled(), true);
  await deliver({ type: "loopGroupChatChat:continueTaskSettled", requestId: request.requestId, canContinue: false });
  assert.equal(await button.isDisabled(), true);
  await refresh(4, {});
  assert.equal(await button.isEnabled(), true, "a fresh resumable snapshot should enable the button");
  await button.click();
  assert.equal(await dialog.isVisible(), true);
  assert.equal((await requests()).length, 1);
});

test("a returning page can reconcile a missed continuation receipt without submitting again", async (context) => {
  const { page, button, dialog, deliver, refresh, requests } = await openGroupChat(context);
  await button.click();
  await page.locator("#continueDialogConfirm").click();
  const [{ requestId }] = await requests();
  await refresh(2, { canContinue: false, canStop: false, status: "running" });
  assert.equal(await button.getAttribute("aria-busy"), "true");
  await refresh(3, {});
  await deliver({ type: "loopGroupChatChat:continueTaskSettled", requestId: "obsolete", canContinue: true });
  assert.equal(await button.isDisabled(), true);
  const request = await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    return window.posted.at(-1);
  });
  assert.deepEqual(request, { type: "loopGroupChatChat:refresh", continueRequestId: requestId });
  await deliver({ type: "loopGroupChatChat:continueTaskSettled", requestId: request.continueRequestId, canContinue: true });
  await button.click();
  assert.equal(await dialog.isVisible(), true);
  assert.equal((await requests()).length, 1);
});

test("removes a pending continue button when a refresh makes stop available", async (context) => {
  const { page, button, refresh, requests } = await openGroupChat(context);
  await button.click();
  await page.locator("#continueDialogConfirm").click();
  assert.equal(await button.getAttribute("aria-busy"), "true");

  await refresh(2, { canContinue: false, canStop: true, status: "running" });

  assert.equal(await button.count(), 0);
  assert.equal(await page.locator('[data-action="stopTask"]').count(), 1);
  assert.equal((await requests()).length, 1);
});

test("同一群聊页面随子任务续跑、再次中断和待验收更新成员及汇总", async (context) => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  scheduler.dispatch([{ subtaskId: "repair", attemptId: "repair-1" }]);
  scheduler.finish({ subtaskId: "repair", attemptId: "repair-1", outcome: "completed" });
  const firstReview = scheduler.snapshot().currentReview;
  assert.ok(firstReview);
  assert.equal(scheduler.submitReviewBatch([firstReview.eventId], [failedV2ReviewVerdict(firstReview.eventId)]).ok, true);
  scheduler.dispatch([{ subtaskId: "repair", attemptId: "repair-2" }, { subtaskId: "plain", attemptId: "plain-1" }]);
  const record = { ...task, status: "running", schedulingMode: "event_driven", workspaceKey: "smoke", createdAt: 1,
    subTasks: ["repair", "plain"].map(id => ({ id, title: id, status: "blocked" })), rounds: [], communicationDir: "" };
  const live = [];
  const activeReviews = [];
  const deps = { getLiveSubtaskRuns: () => live, collectRunningTaskIds: () => new Set([record.id]), getActiveSubtaskIds: () => [],
    readTaskRecord: taskId => taskId === record.id ? record : null,
    getActiveReviewEventIds: () => activeReviews,
    resolveMainPromptTarget: () => null, readTextFileIfNonEmpty: () => "## 群聊\n", fileExists: () => true,
    getSelectedCliModel: () => null, getActiveConfigIdForCli: () => null, t: key => key };
  const project = () => buildLoopGroupChatPanelState({ ...record, loopPlus: scheduler.snapshot() }, deps);
  const { page, deliver } = await openGroupChat(context, project());
  let generation = 1;
  const update = () => deliver(buildLoopGroupChatPanelContentPatch(project(), ++generation));
  const roster = page.locator("#rosterPanelSlot .roster-member-row");
  const member = (id, status) => roster.filter({ hasText: id }).getByText(status, { exact: true }).waitFor({ state: "visible" });
  const count = field => page.locator(`#taskPanelSlot [data-loop-plus-count="${field}"]`).textContent();
  await member("repair", "已中断，等待续跑");
  await member("plain", "已中断，等待续跑");
  const run = (id, attempt) => ({ taskRole: "subtask", loopTaskId: record.id, loopRound: 1, loopSubtaskId: id, loopAttemptId: attempt, startedAt: 2 });
  live.push(run("plain", "plain-1"), run("repair", "repair-2"));
  await update();
  await member("plain", "运行中");
  await member("repair", "修复中");
  assert.equal(await count("running"), "运行中 1");
  assert.equal(await count("repairing"), "修复中 1");
  live.pop();
  await update();
  await member("repair", "已中断，等待续跑");
  assert.equal(await count("repairing"), "修复中 0");
  scheduler.finish({ subtaskId: "plain", attemptId: "plain-1", outcome: "unconfirmed", detail: "定时检查发现子任务已失联" });
  live.pop();
  await update();
  await member("plain", "待验收");
  assert.equal(await count("running"), "运行中 0");
  scheduler.finish({ subtaskId: "repair", attemptId: "repair-2", outcome: "unconfirmed", detail: "恢复原报告待验收" });
  await update();
  await member("repair", "待验收");
  const snapshot = scheduler.snapshot();
  activeReviews.push(...[snapshot.currentReview, ...snapshot.reviewQueue].map(item => item.eventId));
  for (let refresh = 0; refresh < 2; refresh++) {
    await update();
    await member("plain", "验收中");
    await member("repair", "验收中");
    assert.equal(await count("running"), "运行中 0");
    assert.equal(await count("repairing"), "修复中 0");
    assert.equal(await roster.getByText("已中断，等待续跑", { exact: true }).count(), 0);
  }
});
