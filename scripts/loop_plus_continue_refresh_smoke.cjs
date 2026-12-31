const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
require("../dist/test/vscodeMock").installVscodeMock();
const { LoopGroupChatPanel, buildLoopGroupChatPanelHtml, buildLoopGroupChatPanelContentPatch } = require("../dist/webview/loopGroupChatPanel");
const { buildLoopGroupChatPanelState } = require("../dist/extensionHost/loopGroupChatPanelCoordinator");
const { supportsLoopPlusCloneReview } = require("../dist/loopplusclonereview");
const { createLoopPlusScheduler } = require("../dist/loopPlusScheduler");
const { loopPlusReviewVerdictFixture } = require("../dist/test/loopPlusAcceptFixture");
const { projectLoopPlusPanel } = require("../dist/loopPlusPanelProjection");
const { buildLoopPlusFinishEventId } = require("../dist/loopPlusScheduler");
const { buildLoopGroupChatAcceptanceMetadata } = require("../dist/loopGroupChatAcceptance");

const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date()).replaceAll("-", "");
const regressionTmp = process.env.LOOP_PLUS_REGRESSION_TMP
  || path.join(os.homedir(), "work", "tmp", localDate, "loop-plus-regression");
fs.mkdirSync(regressionTmp, { recursive: true });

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

let browser;
before(async () => { browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH }); });
after(async () => { await browser?.close(); });

async function openGroupChat(context, initialState = state, viewport, options = {}) {
  const page = await browser.newPage({ reducedMotion: "reduce", ...(viewport ? { viewport } : {}) });
  const errors = [];
  context.after(async () => { await page.close(); assert.deepEqual(errors, []); });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("requestfailed", (request) => errors.push(request.url()));
  page.on("response", (response) => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
  const html = buildLoopGroupChatPanelHtml({ cspSource: "'self'" }, initialState, options.askThread, 1);
  await page.route("https://group-chat.test/**", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
  await page.addInitScript((initialStoredState) => {
    let stored = JSON.parse(sessionStorage.getItem("group-chat-state")) ?? initialStoredState;
    window.posted = [];
    window.readStoredState = () => stored;
    window.acquireVsCodeApi = () => ({ getState: () => stored, setState: (value) => {
      stored = value;
      sessionStorage.setItem("group-chat-state", JSON.stringify(value));
    }, postMessage: (message) => window.posted.push(message) });
  }, options.storedState);
  if (options.controlClock) await page.clock.install();
  await page.goto("https://group-chat.test/");
  await page.waitForFunction(() => window.posted.some((message) => message.type === "loopGroupChatChat:domReady"));
  // Freeze between interval ticks before advancing complete refresh cycles.
  if (options.controlClock) await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
  const deliver = (data) => page.evaluate((message) => window.dispatchEvent(new MessageEvent("message", { data: message })), data);
  const refresh = (generation, changes) => deliver(buildLoopGroupChatPanelContentPatch({ ...initialState, task: { ...initialState.task, ...changes } }, generation));
  const requests = () => page.evaluate(() => window.posted.filter((message) => message.type === "loopGroupChatChat:continueTask"));
  return { page, deliver, refresh, requests, button: page.locator('[data-action="continueTask"]'), dialog: page.locator("#continueDialogBackdrop") };
}

for (const mode of ["Loop", "Loop+"]) {
  const liveState = { ...state, task: { ...task, status: "running" }, loopPlus: mode === "Loop+" ? state.loopPlus : undefined };
  for (const width of [260, 1280]) {
    test(`${mode} ${width}px 同伴消息直接显示在群聊时间线气泡中`, async (context) => {
      const scope = { taskId: task.id, workspaceKey: "peer-smoke" };
      const snapshot = { ...scope, messages: [], progress: [] };
      const initialState = {
        ...liveState,
        task: { ...liveState.task, workspaceKey: scope.workspaceKey },
        dispatchLimit: { effective: 2, overridden: false },
        rounds: [{
          key: "peer-round", kind: "execution", label: "群聊", loopRound: 1, status: "running",
          participants: ["api", "test", "docs"].map(id => ({ id, role: "subtask", title: id, status: "running" })),
        }],
        peerCommunication: snapshot,
      };
      const { page, deliver } = await openGroupChat(context, initialState, { width, height: 900 });
      if (width === 260) await page.locator("#sidebarToggle").click();
      const peerBubbles = page.locator("#timelineSlot [data-peer-message-id]");
      const update = (generation, messages) => deliver(buildLoopGroupChatPanelContentPatch({
        ...initialState, peerCommunication: { ...snapshot, messages },
      }, generation));
      const question = { id: "q", fromSubtaskId: "api", toSubtaskIds: ["test"], kind: "question", text: "接口已就绪吗？", createdAt: 1 };
      const reply = { id: "r", fromSubtaskId: "test", toSubtaskIds: ["api"], kind: "reply", questionId: "q", text: "接口已就绪。", createdAt: 2 };
      const notify = { id: "n", fromSubtaskId: "api", toSubtaskIds: ["test", "docs"], kind: "notify", text: "可以开始联调。", createdAt: 3 };

      assert.equal(await peerBubbles.count(), 0);
      assert.equal(await page.locator("#peerCommunicationOpen, #peerCommunicationDialog").count(), 0);
      await update(2, [question]);
      assert.equal(await peerBubbles.count(), 1);
      assert.equal(await page.locator('#timelineSlot [data-peer-message-id="q"] .speaker').innerText(), "api");
      assert.equal(await page.locator('#timelineSlot [data-peer-message-id="q"] .peer-message-recipients').innerText(), "@test");
      assert.equal(await page.locator('#timelineSlot [data-peer-message-id="q"] .message-text').innerText(), "@test\n接口已就绪吗？");
      await update(3, [question, reply, notify, notify]);
      assert.equal(await peerBubbles.count(), 3);
      assert.deepEqual(Array.from(await page.locator("#timelineSlot .peer-message-recipients").allTextContents()), ["@test", "@api", "@test、@docs"]);
      assert.equal(await page.locator("#timelineSlot [data-peer-target]").count(), 0);
      await update(4, []);
      assert.equal(await peerBubbles.count(), 0);
      await update(3, [question, reply, notify]);
      assert.equal(await peerBubbles.count(), 0);
    });
  }
  const thread = { version: 1, dialogOpen: true, running: true, updatedAt: 1, messages: [
    { id: "question", role: "user", content: "恢复前的问题", createdAt: 1 },
    { id: "answer", role: "assistant", content: "恢复前的部分回答", createdAt: 2, streaming: true },
  ] };
  for (const scenario of [
    { name: "宿主打开标记", askThread: thread },
    { name: "空历史打开标记", askThread: { ...thread, running: false, messages: [] }, empty: true },
    { name: "Webview 打开标记", storedState: { askDialog: { open: true, draft: "恢复的草稿" } } },
    { name: "双侧打开标记", askThread: thread, storedState: { askDialog: { open: true, draft: "恢复的草稿" } } },
    { name: "Webview 已关闭", askThread: thread, storedState: { askDialog: { open: false, draft: "关闭时的草稿" } } },
    { name: "旧版提问状态", storedState: { dialog: { open: true, mode: "ask", prompt: "旧版草稿" } } },
    { name: "异步历史宿主打开标记", deferred: true },
    { name: "异步历史 Webview 打开标记", deferred: true, storedState: { askDialog: { open: true, draft: "恢复的草稿" } } },
  ]) {
    test(`${mode} 提问恢复默认关闭弹窗，${scenario.name}`, async (context) => {
      const initialState = { ...liveState, historyLoading: Boolean(scenario.deferred) };
      const { page, deliver } = await openGroupChat(context, initialState, undefined, scenario);
      const dialog = page.locator("#askChatBackdrop");
      const expectedDraft = scenario.storedState?.askDialog?.draft ?? scenario.storedState?.dialog?.prompt ?? "";
      assert.equal(await dialog.isHidden(), true);
      assert.equal(await dialog.getAttribute("aria-hidden"), "true");
      assert.equal(await page.locator("#groupChatLoading").isHidden(), true);
      assert.equal(await page.locator("#askChatInput").inputValue(), expectedDraft);
      assert.equal(await page.evaluate(() => window.readStoredState().askDialog.open), false);
      if (scenario.storedState?.dialog) assert.equal(await page.evaluate(() => window.readStoredState().dialog), undefined);

      const recoveredThread = scenario.empty ? scenario.askThread : thread;
      await deliver({ type: "loopGroupChatChat:askThread", thread: recoveredThread });
      await deliver(buildLoopGroupChatPanelContentPatch(liveState, 2));
      assert.equal(await dialog.isHidden(), true, "history and refresh cannot reopen the dialog");

      for (const close of ["button", "escape", "backdrop"]) {
        await page.getByRole("button", { name: "我要提问", exact: true }).click();
        assert.equal(await dialog.isVisible(), true);
        assert.equal(await page.locator("#askChatInput").inputValue(), expectedDraft);
        if (scenario.empty) assert.match(await page.locator("#askChatMessages").innerText(), /还没有提问/u);
        else assert.match(await page.locator("#askChatMessages").innerText(), /恢复前的问题[\s\S]*恢复前的部分回答/u);
        if (close === "button") await page.locator("#askChatClose").click();
        else if (close === "escape") await page.keyboard.press("Escape");
        else await dialog.click({ position: { x: 2, y: 2 } });
        assert.equal(await dialog.isHidden(), true);
        await deliver({ type: "loopGroupChatChat:askThread", thread: recoveredThread });
        assert.equal(await dialog.isHidden(), true, "reply updates respect the closed dialog");
      }
      assert.equal(await page.evaluate(() => window.posted.some(message => /abortMainModelQuestion|askMainModel$/.test(message.type))), false,
        "recovery and closing do not replay or abort questions");
    });
  }

  for (const width of [260, 1280]) {
    test(`${mode} ${width}px 提问打开后重载和重开默认关闭并保留草稿历史`, async (context) => {
      const { page } = await openGroupChat(context, liveState, { width, height: 900 }, { askThread: thread });
      await page.getByRole("button", { name: "我要提问", exact: true }).click();
      await page.locator("#askChatInput").fill("打开时尚未发送的草稿");
      const storedState = await page.evaluate(() => window.readStoredState());
      assert.equal(storedState.askDialog.open, true);

      // A new document receives the last saved state without requiring an unload event.
      const reopened = await openGroupChat(context, liveState, { width, height: 900 }, { askThread: thread, storedState });
      for (const current of [reopened.page, page]) {
        if (current === page) {
          await current.reload();
          await current.waitForFunction(() => window.posted.some(message => message.type === "loopGroupChatChat:domReady"));
        }
        assert.equal(await current.locator("#askChatBackdrop").isHidden(), true);
        assert.equal(await current.locator("#groupChatLoading").isHidden(), true);
        await current.getByRole("button", { name: "我要提问", exact: true }).click();
        assert.equal(await current.locator("#askChatInput").inputValue(), "打开时尚未发送的草稿");
        assert.match(await current.locator("#askChatMessages").innerText(), /恢复前的问题[\s\S]*恢复前的部分回答/u);
        await current.locator("#askChatClose").click();
        assert.equal(await current.locator("#askChatBackdrop").isHidden(), true);
        assert.equal(await current.evaluate(() => window.posted.some(message => /abortMainModelQuestion|askMainModel$/.test(message.type))), false);
      }
      if (process.env.LOOP_ASK_RECOVERY_EVIDENCE_DIR) {
        fs.mkdirSync(process.env.LOOP_ASK_RECOVERY_EVIDENCE_DIR, { recursive: true });
        await reopened.page.screenshot({ path: path.join(process.env.LOOP_ASK_RECOVERY_EVIDENCE_DIR, `${mode === "Loop+" ? "loop-plus" : "loop"}-${width}-closed.png`) });
      }
    });
  }

  for (const dialogMode of ["supplement", "continue"]) {
    test(`${mode} 提问恢复关闭时仍恢复${dialogMode}弹窗`, async (context) => {
      const { page, deliver } = await openGroupChat(context, liveState, undefined, { askThread: thread, storedState: {
        askDialog: { open: true, draft: "保留提问草稿" },
        dialog: { open: true, mode: dialogMode, prompt: "保留任务说明" },
      } });
      assert.equal(await page.locator("#askChatBackdrop").isHidden(), true);
      assert.equal(await page.locator("#continueDialogBackdrop").isVisible(), true);
      assert.equal(await page.locator("#continueDialogInput").inputValue(), "保留任务说明");
      await deliver(buildLoopGroupChatPanelContentPatch(liveState, 2));
      assert.equal(await page.locator("#continueDialogBackdrop").isVisible(), true);
      assert.equal(await page.locator("#continueDialogInput").inputValue(), "保留任务说明");
      await page.locator("#continueDialogCancel").click();
      await page.getByRole("button", { name: "我要提问", exact: true }).click();
      assert.equal(await page.locator("#askChatInput").inputValue(), "保留提问草稿");
      await page.locator("#askChatClose").click();
    });
  }
}

test("经典 Loop 与 Loop+ 群聊不显示重新连接群聊入口", async (context) => {
  const classicState = { ...state, loopPlus: undefined, task: { ...task, status: "running" } };
  const classic = await openGroupChat(context, classicState);
  assert.equal(await classic.page.getByText("重新连接群聊", { exact: true }).count(), 0);
  assert.equal(await classic.page.locator("#groupChatReconnect").count(), 0);

  const loopPlusState = { ...state, task: { ...task, status: "running" } };
  const loopPlus = await openGroupChat(context, loopPlusState);
  assert.equal(await loopPlus.page.getByText("重新连接群聊", { exact: true }).count(), 0);
  assert.equal(await loopPlus.page.locator("#groupChatReconnect").count(), 0);
});

for (const mode of ["Loop", "Loop+"]) {
  for (const width of [260, 1280]) {
    test(`${mode} ${width}px supplement history tabs preserve drafts and update`, async (context) => {
      const initialState = {
        ...state,
        task: { ...task, status: "running" },
        loopPlus: mode === "Loop+" ? state.loopPlus : undefined,
        chatMarkdown: "## 补充需求\n- 时间：2026-07-10T08:00:00.000Z\n历史需求",
      };
      const { page, deliver } = await openGroupChat(context, initialState, { width, height: 900 });
      await page.evaluate(() => {
        const tokens = {
          foreground: "#d4d4d4", "editor-background": "#1e1e1e", "editor-foreground": "#d4d4d4",
          "sideBar-background": "#252526", "widget-border": "#454545", "panel-border": "#454545",
          "editorWidget-background": "#252526", "editorWidget-border": "#454545", descriptionForeground: "#cccccc",
          "input-background": "#3c3c3c", "input-foreground": "#ffffff", "button-background": "#0e639c",
          "button-foreground": "#ffffff", "button-hoverBackground": "#1177bb", "focusBorder": "#007fd4",
        };
        for (const [name, value] of Object.entries(tokens)) document.body.style.setProperty(`--vscode-${name}`, value);
      });
      await page.locator('[data-action="supplementTask"]').click();
      const input = page.locator("#continueDialogInput");
      const submit = page.locator("#continueDialogConfirm");
      await input.fill("保留的草稿");
      await page.locator("#supplementHistoryTab").click();
      assert.equal(await page.locator("#supplementHistoryPanel time").getAttribute("datetime"), "2026-07-10T08:00:00.000Z");
      assert.match(await page.locator("#supplementHistoryPanel").innerText(), /历史需求/u);
      assert.equal(await submit.isVisible(), false);
      await deliver(buildLoopGroupChatPanelContentPatch({ ...initialState, chatMarkdown: initialState.chatMarkdown + "\n\n## 补充需求\n新需求" }, 2));
      await page.locator("#supplementHistoryPanel").getByText("新需求", { exact: true }).waitFor();
      assert.equal(await page.locator("#supplementHistoryPanel .supplement-history-item").count(), 2);
      if (process.env.LOOP_SUPPLEMENT_HISTORY_EVIDENCE_DIR) {
        fs.mkdirSync(process.env.LOOP_SUPPLEMENT_HISTORY_EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.LOOP_SUPPLEMENT_HISTORY_EVIDENCE_DIR, `${mode === "Loop+" ? "loop-plus" : "loop"}-${width}.png`) });
      }
      await page.locator("#supplementHistoryTab").press("ArrowLeft");
      assert.equal(await input.inputValue(), "保留的草稿");
      assert.equal(await submit.isVisible(), true);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await submit.click();
      assert.equal(await page.evaluate(() => window.posted.filter((message) => message.type === "loopGroupChatChat:supplementTask").at(-1)?.prompt), "保留的草稿");
    });
  }
}

for (const [mode, initialState] of [["Loop", { ...state, loopPlus: undefined }], ["Loop+", state]]) {
  for (const width of [260, 1280]) {
    test(`${mode} ${width}px stopped chat exposes only new-task continuation for ask/supplement`, async (context) => {
      const { page } = await openGroupChat(context, initialState, { width, height: 900 });
      const actionBar = page.locator("#panelActions");
      assert.equal(await actionBar.locator('[data-action="askMainModel"]').count(), 0);
      assert.equal(await actionBar.locator('[data-action="supplementTask"]').count(), 0);
      const continuation = actionBar.locator('[data-action="newTaskContinue"]');
      assert.equal(await continuation.isVisible(), true);
      assert.equal(await actionBar.locator("[data-action]").last().getAttribute("data-action"), "newTaskContinue");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "页面没有横向溢出");
      await continuation.click();
      await page.waitForFunction(() => window.posted.some(message => message.type === "loopGroupChatChat:newTaskContinue"));
      assert.equal(await page.evaluate(() => window.posted.filter(message => message.type === "loopGroupChatChat:newTaskContinue").length), 1);
      if (process.env.LOOP_NEW_TASK_CONTINUE_EVIDENCE_DIR) {
        fs.mkdirSync(process.env.LOOP_NEW_TASK_CONTINUE_EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.LOOP_NEW_TASK_CONTINUE_EVIDENCE_DIR, `${mode === "Loop+" ? "loop-plus" : "loop"}-${width}.png`) });
      }
    });
    test(`${mode} ${width}px stopped log export is keyboard accessible and follows state`, async (context) => {
      const { page, deliver, refresh } = await openGroupChat(context, initialState, { width, height: 900 });
      const button = page.getByRole("button", { name: "导出日志", exact: true });
      const requests = () => page.evaluate(() => window.posted.filter((message) => message.type === "loopGroupChatChat:exportLogs"));
      assert.ok(await button.isVisible());
      await button.press("Enter");
      const busy = page.getByRole("button", { name: "正在导出…", exact: true });
      assert.ok(await busy.isDisabled());
      assert.equal((await requests()).length, 1);
      await refresh(2, { updatedAt: 300 });
      assert.ok(await busy.isDisabled());
      await deliver({ type: "loopGroupChatChat:exportLogsSettled", taskId: "other-task" });
      assert.ok(await busy.isDisabled());
      await deliver({ type: "loopGroupChatChat:exportLogsSettled", taskId: initialState.task.id });
      assert.ok(await button.isEnabled());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.LOOP_LOG_EXPORT_EVIDENCE_DIR) {
        const name = mode === "Loop+" ? "loop-plus" : "loop";
        await page.screenshot({ path: path.join(process.env.LOOP_LOG_EXPORT_EVIDENCE_DIR, `${name}-${width}.png`) });
      }
      await button.click();
      assert.equal((await requests()).length, 2);
      await refresh(3, { status: "running" });
      assert.equal(await page.locator('[data-action="exportLogs"]').count(), 0);
      await deliver({ type: "loopGroupChatChat:exportLogsSettled", taskId: initialState.task.id });
      await refresh(4, { status: "completed" });
      assert.equal(await page.locator('[data-action="exportLogs"]').count(), 0);
      await refresh(5, { status: "stopped" });
      assert.ok(await button.isEnabled());
    });
  }
}

for (const mode of ["Loop", "Loop+"]) {
  for (const width of [260, 1280]) {
    test(`${mode} ${width}px main member opens its task tab by mouse and keyboard`, async (context) => {
      const initialState = {
        ...state, loopPlus: mode === "Loop+" ? state.loopPlus : undefined,
        rounds: [{
          key: "main-member-navigation", kind: "execution", loopRound: 1, status: "stopped", startedAt: 1,
          participants: [{
            id: "main", title: "主任务 30%", role: "main", status: "stopped", sessionId: "main-session", updatedAt: 1,
          }],
        }],
      };
      const { page, deliver } = await openGroupChat(context, initialState, { width, height: 900 });
      await page.evaluate(() => {
        const tokens = {
          "font-family": "-apple-system, BlinkMacSystemFont, sans-serif", "font-size": "13px",
          "editor-background": "#1e1e1e", "editor-foreground": "#d4d4d4", "sideBar-background": "#252526",
          "widget-border": "#454545", descriptionForeground: "#cccccc",
          "badge-background": "#4d4d4d", "badge-foreground": "#ffffff",
          "button-background": "#0e639c", "button-foreground": "#ffffff",
          "button-secondaryBackground": "#3a3d41", "button-secondaryForeground": "#ffffff",
          "focusBorder": "#007fd4", "charts-blue": "#75beff", "charts-orange": "#d18616",
          "charts-green": "#89d185", errorForeground: "#f48771",
          "list-hoverBackground": "#2a2d2e", "foreground": "#d4d4d4",
        };
        for (const [name, value] of Object.entries(tokens)) document.body.style.setProperty(`--vscode-${name}`, value);
      });
      const member = page.getByRole("button", { name: "主任务 30%：在 AI 对话面板打开主任务" });
      let generation = 1;
      for (const status of ["running", "waiting", "decomposing", "reviewing", "paused", "needs-review", "error", "stopped", "completed"]) {
        initialState.rounds[0].participants[0].status = status;
        await deliver(buildLoopGroupChatPanelContentPatch(initialState, ++generation));
        if (width === 260) await page.locator("#sidebarToggle").click();
        await member.waitFor({ state: "visible" });
        assert.equal(await member.isEnabled(), true);
        if (status === "running" && process.env.LOOP_MEMBER_NAVIGATION_EVIDENCE_DIR) {
          fs.mkdirSync(process.env.LOOP_MEMBER_NAVIGATION_EVIDENCE_DIR, { recursive: true });
          await member.focus();
          await page.screenshot({ path: path.join(process.env.LOOP_MEMBER_NAVIGATION_EVIDENCE_DIR,
            `${mode === "Loop+" ? "loop-plus" : "loop"}-${width}.png`) });
        }
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "页面没有横向溢出");
        const previousCount = await page.evaluate(() => window.posted.filter(message =>
          message.type === "loopGroupChatChat:openMainConversation").length);
        await member.click();
        await page.waitForFunction(count => window.posted.filter(message =>
          message.type === "loopGroupChatChat:openMainConversation").length === count + 1, previousCount);
        if (width === 260) {
          assert.equal(await page.locator("#panelSidebar").getAttribute("aria-hidden"), "true");
          await page.locator("#sidebarToggle").click();
        }
        await member.focus();
        await page.keyboard.press("Enter");
        await page.waitForFunction(count => window.posted.filter(message =>
          message.type === "loopGroupChatChat:openMainConversation").length === count + 2, previousCount);
        if (width === 260) assert.equal(await page.locator("#panelSidebar").getAttribute("aria-hidden"), "true");
      }
    });
  }
}

test("复杂群聊首屏可交互，先显示最近消息，再按原顺序补齐并定位早期验收", async (context) => {
  const { buildLoopGroupChatAcceptanceMetadata } = require("../dist/loopGroupChatAcceptance");
  const { buildLoopPlusFinishEventId } = require("../dist/loopPlusScheduler");
  const seen = { subtaskId: "first", attemptId: "a1", disposition: "reviewed", acceptance: "passed" };
  const full = {
    ...state, messageLimit: 90,
    rounds: [{ key: "main-sub", loopRound: 1, status: "stopped", startedAt: 1,
      participants: [{ id: "first", role: "subtask", title: "子任务 1：早期任务", status: "completed" }] }],
    loopPlus: { ...state.loopPlus, seenAttempts: [seen] },
    chatMarkdown: ["## 补充需求", "保留早期需求", "## 验收结果", "**整体验收结果：✅ 通过**",
      buildLoopGroupChatAcceptanceMetadata([buildLoopPlusFinishEventId("first", "a1")]),
      ...Array.from({ length: 140 }, (_, i) => "## 任务事件\n消息 " + i)].join("\n\n"),
  };
  const summary = { ...full, historyLoading: true, chatMarkdown: "" };
  const { page, deliver } = await openGroupChat(context, summary);
  assert.equal(await page.locator("#groupChatLoading").isVisible(), false);
  assert.equal(await page.locator("#timelineSlot article").count(), 1);
  await page.locator('[data-action="continueTask"]').click();
  assert.equal(await page.locator("#continueDialogBackdrop").isVisible(), true);
  await page.locator("#continueDialogCancel").click();

  let receive;
  const sent = [];
  const native = {
    webview: { cspSource: "'self'", onDidReceiveMessage: fn => { receive = fn; },
      postMessage: async message => { sent.push(message); return true; } },
    onDidDispose: () => {},
  };
  const host = new LoopGroupChatPanel({}, { onMessage: () => {} });
  const opening = host.showLoading(task.id, true, true, native);
  await receive({ type: "loopGroupChatChat:loadingReady" });
  await opening;
  host.update(summary);
  await receive({ type: "loopGroupChatChat:domReady", generation: 1 });
  host.update(full);
  const patch = sent.at(-1);
  assert.ok(patch.olderMessages > 24);
  await deliver(patch);
  assert.equal(await page.locator("#timelineSlot article").count(), 24);
  assert.match(await page.locator("#timelineSlot article").last().innerText(), /消息 139/);
  const reading = page.locator("#timelineSlot article").filter({ hasText: "消息 130" });
  await reading.evaluate(article => article.scrollIntoView({ block: "center" }));
  const readingTop = await reading.evaluate(article => article.getBoundingClientRect().top);
  let remaining = patch.olderMessages;
  let generation = patch.generation;
  while (remaining > 0) {
    const request = await page.waitForFunction(([count, version]) => window.posted.find(message =>
      message.type === "loopGroupChatChat:olderMessages" && message.remaining === count && message.generation === version), [remaining, generation]);
    await receive(await request.jsonValue());
    const batch = sent.at(-1);
    assert.equal(batch.before, remaining);
    assert.ok(batch.before - batch.remaining > 0 && batch.before - batch.remaining <= 24);
    remaining = batch.remaining;
    await deliver(batch);
    if (generation === patch.generation && batch.before === patch.olderMessages) {
      assert.ok(Math.abs((await reading.evaluate(article => article.getBoundingClientRect().top)) - readingTop) <= 1);
      host.update(full);
      const refreshed = sent.at(-1);
      await deliver(refreshed);
      assert.equal(await page.locator("#timelineSlot article").count(), 24);
      generation = refreshed.generation;
      remaining = refreshed.olderMessages;
      await page.locator('[data-action="jumpToAcceptance"]').click();
    }
  }
  const expectedHtml = buildLoopGroupChatPanelContentPatch(full, 2).timelineHtml;
  const expected = await page.evaluate(html => {
    const template = document.createElement("template");
    template.innerHTML = html;
    return [...template.content.querySelectorAll(".message-text")].map(node => node.textContent.trim());
  }, expectedHtml);
  const bodies = await page.locator("#timelineSlot .message-text").allTextContents();
  assert.equal(bodies.length, expected.length);
  assert.deepEqual(bodies.filter(text => text.trim().startsWith("消息 ")).map(text => text.trim()), expected.filter(text => text.startsWith("消息 ")));
  assert.ok(bodies.some(text => text.includes("保留早期需求")));
  await page.waitForFunction(() => document.activeElement?.id.startsWith("loop-plus-acceptance-"));
  const before = sent.length;
  await receive({ type: "loopGroupChatChat:olderMessages", generation: 1, remaining: patch.olderMessages });
  assert.equal(sent.length, before);
});

test("群聊气泡不显示复制按钮，选区复制及刷新后保留选区仍可用", async (context) => {
  const { page, deliver } = await openGroupChat(context, { ...state, task: { ...task, rootPrompt: "群聊正文可复制。" } });
  assert.equal(await page.locator("#timelineSlot .copy-chat-bubble").count(), 0);

  await page.locator("#timelineSlot .message-text").first().evaluate((text) => {
    const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    const node = walker.nextNode();
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 3);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await deliver(buildLoopGroupChatPanelContentPatch({
    ...state,
    task: { ...task, rootPrompt: "刷新后的群聊正文。" },
  }, 2));
  assert.equal(await page.evaluate(() => window.getSelection().toString()), "群聊正");
  await page.keyboard.press("Control+C");
  await page.waitForFunction(() => window.posted.filter((message) => message.type === "loopGroupChatChat:copyText").length === 1);
  assert.equal(await page.evaluate(() => window.posted.at(-1).text), "群聊正");
  await page.evaluate(() => window.getSelection().removeAllRanges());
  await page.getByText("刷新后的群聊正文。", { exact: true }).waitFor();
});

for (const mode of ["Loop", "Loop+"]) {
  for (const width of [260, 1280]) {
    test(`${mode} ${width}px 补充需求标题右侧显示提交时间，刷新后保留且没有复制按钮`, async (context) => {
      const { appendLoopGroupChatAcceptanceTime } = require("../dist/loopGroupChatAcceptance");
      const timestamp = "2026-07-10T08:00:00.000Z";
      const chatState = {
        ...state, loopPlus: mode === "Loop+" ? state.loopPlus : undefined,
        rounds: [{ key: "main-sub", loopRound: 1, status: "stopped", startedAt: 1, participants: [] }],
        chatMarkdown: `## 补充需求\n- 时间：${timestamp}\n- 主任务轮次：1\n保留补充需求正文。\n\n## 补充需求\n没有时间的历史需求。\n\n## 验收结果\n${appendLoopGroupChatAcceptanceTime("主任务验收反馈。", Date.parse(timestamp))}`,
      };
      const { page, deliver } = await openGroupChat(context, chatState, { width, height: 900 });
      const verify = async () => {
        assert.equal(await page.locator("#timelineSlot .copy-chat-bubble, #timelineSlot button[title='复制消息']").count(), 0);
        const users = page.locator("#timelineSlot article.user-message");
        const time = users.nth(1).locator(".bubble-header time");
        assert.equal(await time.getAttribute("datetime"), timestamp);
        assert.equal(await time.innerText(), await page.locator("article.acceptance-result time").innerText());
        assert.equal(await users.nth(2).locator("time").count(), 0);
        assert.equal(await users.nth(1).locator(".message-text").innerText(), "保留补充需求正文。");
        assert.ok(await time.evaluate(element => {
          const header = element.parentElement.getBoundingClientRect();
          const speaker = element.previousElementSibling.getBoundingClientRect();
          const time = element.getBoundingClientRect();
          return speaker.right <= time.left && time.right <= header.right && header.right - time.right <= 12;
        }), "提交时间位于标题右侧，且与标题没有重叠");
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "页面没有横向溢出");
      };
      await verify();
      await deliver(buildLoopGroupChatPanelContentPatch({ ...chatState, chatMarkdown: chatState.chatMarkdown + "\n\n## 任务事件\n追加一次刷新。" }, 2));
      await page.getByText("追加一次刷新。", { exact: true }).waitFor();
      await verify();
      if (process.env.LOOP_CHAT_BUBBLE_EVIDENCE_DIR) {
        const fs = require("node:fs");
        const path = require("node:path");
        fs.mkdirSync(process.env.LOOP_CHAT_BUBBLE_EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.LOOP_CHAT_BUBBLE_EVIDENCE_DIR, `${mode === "Loop+" ? "loop-plus" : "loop"}-${width}.png`) });
      }
    });
  }
}

for (const [mode, loopPlus] of [["Loop", undefined], ["Loop+", state.loopPlus]]) {
  for (const width of [260, 1280]) test(`${mode} ${width}px supplemental prompt uploads pasted attachments and ignores stale receipts`, async (context) => {
    const active = { ...state, task: { ...task, status: "running", canContinue: false, canSupplement: true, canStop: true }, loopPlus };
    const { page, deliver } = await openGroupChat(context, active, { width, height: 900 });
    await page.locator('[data-action="supplementTask"]').click();
    const dialog = page.locator("#continueDialogBackdrop");
    const input = page.locator("#continueDialogInput");
    const confirm = page.locator("#continueDialogConfirm");
    await input.fill("检查截图 ");
    if (process.env.LOOP_SUPPLEMENT_ATTACHMENT_EVIDENCE_DIR) {
      const fs = require("node:fs");
      const path = require("node:path");
      fs.mkdirSync(process.env.LOOP_SUPPLEMENT_ATTACHMENT_EVIDENCE_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.LOOP_SUPPLEMENT_ATTACHMENT_EVIDENCE_DIR, `${mode === "Loop+" ? "loop-plus" : "loop"}-${width}-ready.png`) });
    }

    const pasteFile = async (name = "clipboard.png") => {
      const previousUploadCount = await page.evaluate(() => window.posted.filter(message => message.type === "loopGroupChatChat:uploadFiles").length);
      const pasteResult = await page.evaluate((fileName) => {
        const file = new File(["sample image bytes"], fileName, { type: "image/png" });
        const event = new Event("paste", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "clipboardData", { value: { items: [{ kind: "file", getAsFile: () => file }] } });
        const prevented = !document.getElementById("continueDialogInput").dispatchEvent(event);
        return { prevented, size: file.size };
      }, name);
      await page.waitForFunction(count => window.posted.filter(message => message.type === "loopGroupChatChat:uploadFiles").length > count, previousUploadCount);
      return { ...pasteResult, upload: await page.evaluate(() => window.posted.findLast(message => message.type === "loopGroupChatChat:uploadFiles")) };
    };
    const paste = await pasteFile();
    assert.equal(paste.prevented, true);
    assert.equal(await page.locator("#supplementUploadStatus").textContent(), "正在上传附件（1）…");
    assert.equal(await confirm.isDisabled(), true);
    assert.equal(await page.locator("#continueDialogInput").getAttribute("aria-busy"), "true");
    if (process.env.LOOP_SUPPLEMENT_ATTACHMENT_EVIDENCE_DIR) {
      const fs = require("node:fs");
      const path = require("node:path");
      await page.screenshot({ path: path.join(process.env.LOOP_SUPPLEMENT_ATTACHMENT_EVIDENCE_DIR, `${mode === "Loop+" ? "loop-plus" : "loop"}-${width}-uploading.png`) });
    }
    const upload = paste.upload;
    assert.equal(upload.taskId, task.id);
    assert.equal(upload.files[0].name, "clipboard.png");
    assert.match(upload.files[0].dataUrl, /^data:image\/png;base64,/u);

    const ordinaryPastePrevented = await page.evaluate(() => {
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { items: [] } });
      document.getElementById("continueDialogInput").dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(ordinaryPastePrevented, false, "ordinary text paste should retain the native behavior");

    await input.evaluate(element => element.setSelectionRange(2, 2));
    await deliver({ type: "loopGroupChatChat:uploadResult", requestId: upload.requestId, taskId: task.id, paths: ["/tmp/屏幕 截图.png"] });
    assert.equal(await input.inputValue(), '检查@"/tmp/屏幕 截图.png" 截图 ');
    assert.equal(await confirm.isEnabled(), true);
    assert.equal(await page.locator("#supplementUploadStatus").textContent(), "附件路径已添加到需求中。");

    const { upload: failedUpload } = await pasteFile("failed.png");
    await deliver({ type: "loopGroupChatChat:uploadResult", requestId: failedUpload.requestId, taskId: task.id, paths: [], error: "上传失败，请重试。" });
    assert.equal(await input.inputValue(), '检查@"/tmp/屏幕 截图.png" 截图 ');
    assert.equal(await page.locator("#supplementUploadStatus").textContent(), "上传失败，请重试。");
    assert.equal(await confirm.isEnabled(), true);

    const { upload: cancelledUpload } = await pasteFile("cancelled.png");
    await page.locator("#continueDialogCancel").click();
    await page.locator('[data-action="supplementTask"]').click();
    await input.fill("新弹窗草稿");
    await deliver({ type: "loopGroupChatChat:uploadResult", requestId: cancelledUpload.requestId, taskId: task.id, paths: ["/tmp/stale.png"] });
    assert.equal(await input.inputValue(), "新弹窗草稿");
    assert.equal(await dialog.isVisible(), true);
    assert.equal(await page.evaluate(() => window.posted.filter(message => message.type === "loopGroupChatChat:supplementTask").length), 0);

    const tooLargePrevented = await page.evaluate(() => {
      const file = { name: "large.png", size: 20 * 1024 * 1024 + 1 };
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { items: [{ kind: "file", getAsFile: () => file }] } });
      document.getElementById("continueDialogInput").dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(tooLargePrevented, true);
    assert.match(await page.locator("#supplementUploadStatus").textContent(), /超过单文件大小限制（20 MiB）/u);
    assert.equal(await input.inputValue(), "新弹窗草稿");

    const tooManyPrevented = await page.evaluate(() => {
      const items = Array.from({ length: 11 }, (_, index) => ({ kind: "file", getAsFile: () => ({ name: `image-${index}.png`, size: 1 }) }));
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { items } });
      document.getElementById("continueDialogInput").dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(tooManyPrevented, true);
    assert.equal(await page.locator("#supplementUploadStatus").textContent(), "附件数量过多：最多 10 个。");
    assert.equal(await input.inputValue(), "新弹窗草稿");

    await input.fill("提交补充需求");
    await confirm.click();
    const submitted = await page.evaluate(() => window.posted.findLast(message => message.type === "loopGroupChatChat:supplementTask"));
    assert.equal(submitted.prompt, "提交补充需求");
  });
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
  const prepared = scheduler.prepareReviewBatch(9, true);
  const record = { ...task, status: "running", schedulingMode: "event_driven", workspaceKey: "smoke", createdAt: 1,
    subTasks: subtasks.map(({ subtaskId }) => ({ id: subtaskId, title: subtaskId, status: "completed" })),
    loopPlus: scheduler.snapshot(), rounds: [], communicationDir: "" };
  let mainCli = "grok";
  let enabled = true;
  let parallelReviewPhase;
  let mainRunning = false;
  let parallelReviewProgress;
  let activeReviewEventIds = [];
  const deps = {
    collectRunningTaskIds: () => new Set([record.id]), getActiveSubtaskIds: () => [],
    readTaskRecord: () => record, getActiveReviewEventIds: () => activeReviewEventIds,
    getParallelReviewPhase: () => parallelReviewPhase,
    getParallelReviewProgress: () => parallelReviewProgress,
    parallelReviewEnabled: () => enabled,
    supportsParallelReview: cli => supportsLoopPlusCloneReview(cli),
    resolveMainPromptTarget: () => ({ cli: mainCli, tabId: "main", sessionId: null }), isTabRunActive: () => mainRunning,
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

  const reviewSwitch = panel.getByRole("switch", { name: "并行验收" });
  assert.equal(await reviewSwitch.isChecked(), true);
  assert.equal(await capability.count(), 0);
  assert.match(await activity.textContent(), /当前验收尚未开始/);
  assert.equal(await reviewTag.textContent(), "验收中 0");

  activeReviewEventIds = prepared.items.map(({ eventId }) => eventId);
  parallelReviewPhase = "preparing";
  await update();
  assert.equal(await reviewTag.textContent(), "验收中 0");
  assert.equal(await members.getByText("并行验收", { exact: true }).count(), 0);

  parallelReviewPhase = "running";
  await update();
  assert.match(await activity.textContent(), /^并行验收/);
  assert.equal(await panel.locator('[data-loop-plus-count="parallel_reviewing"]').textContent(), "并行验收 2");
  assert.equal(await members.getByText("并行验收", { exact: true }).count(), 2);
  const mainMember = members.filter({ hasText: "主任务" });
  const mainThinking = page.locator('[data-thinking-kind="main"][data-thinking-id="main"]');
  assert.equal(await mainMember.getByText("等待中", { exact: true }).isVisible(), true);
  assert.equal(await mainThinking.count(), 0);
  assert.equal(await page.locator("#statusBarSlot, .chat-status-bar").count(), 0);

  mainRunning = true;
  parallelReviewProgress = { deliveries: 10, slots: 3, started: 3, startedEventIds: activeReviewEventIds,
    fallback: [], batches: 2, activeSlots: 3, waitingSlots: 1 };
  await update();
  assert.equal(await mainMember.getByText("运行中", { exact: true }).isVisible(), true);
  const pipelineProgress = panel.locator('[data-loop-plus-field="review-progress"]');
  assert.match(await pipelineProgress.textContent(), /2 批在途，共享 3 个验收席位，3 个使用中/);
  assert.match(await pipelineProgress.textContent(), /1 个验收会话等待空闲席位/);
  parallelReviewProgress = { ...parallelReviewProgress, activeSlots: 1, waitingSlots: 0, waitingForCommit: true };
  await update();
  assert.match(await pipelineProgress.textContent(), /后批报告已保存，等待前批提交/);
  await page.screenshot({ path: path.join(regressionTmp, "loop-plus-review-pipeline.png") });
  mainRunning = false;
  parallelReviewProgress = undefined;

  parallelReviewPhase = "main-verdict";
  activeReviewEventIds = [];
  await update();
  assert.equal(await reviewTag.textContent(), "验收中 0");
  assert.equal(await activity.textContent(), "补充需求");
  assert.equal(await members.filter({ hasNotText: "主任务" }).getByText("待验收", { exact: true }).count(), 2);
  activeReviewEventIds = prepared.items.map(({ eventId }) => eventId);
  await update();
  assert.equal(await panel.locator('[data-loop-plus-count="parallel_reviewing"]').textContent(), "并行验收 2");
  assert.equal(await members.filter({ hasNotText: "主任务" }).getByText("并行验收", { exact: true }).count(), 2);
  assert.equal(await mainMember.getByText("补充需求", { exact: true }).isVisible(), true);

  parallelReviewPhase = "fallback";
  await update();
  assert.equal(await reviewTag.textContent(), "验收中 2");
  assert.equal(await members.getByText("验收中", { exact: true }).count(), 3);

  parallelReviewPhase = undefined;
  await update();
  assert.match(await activity.textContent(), /^验收中/);
  assert.equal(await reviewTag.textContent(), "验收中 2");
  assert.equal(await mainMember.getByText("验收中", { exact: true }).isVisible(), true);
  assert.equal(await mainThinking.isVisible(), true);
  assert.equal(await members.getByText("并行验收", { exact: true }).count(), 0);
  assert.equal(await reviewSwitch.isChecked(), true);

  enabled = false;
  await update();
  assert.equal(await capability.count(), 0);
  assert.equal(await reviewSwitch.isChecked(), false);
  enabled = true;
  mainCli = "claude";
  await update();
  assert.equal(await reviewSwitch.count(), 0);
  assert.equal(await capability.count(), 0);
  assert.equal(await panel.getByText("当前 CLI 暂不支持并行验收", { exact: false }).count(), 0);
  assert.match(await activity.textContent(), /^验收中/);

  mainCli = "codex";
  await update();
  assert.equal(await reviewSwitch.isChecked(), true);
});

for (const width of [260, 1280]) {
  test(`${width}px 父任务阶段不泄漏到各子任务状态和计数`, async (context) => {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
    for (const id of ["parallel", "fallback", "ordinary", "queued"]) {
      const attempt = { subtaskId: id, attemptId: `${id}-1` };
      scheduler.dispatch([attempt]);
      scheduler.finish({ ...attempt, outcome: "completed" });
    }
    scheduler.dispatch([{ subtaskId: "executing", attemptId: "executing-1" }, { subtaskId: "pending", attemptId: "pending-1" }]);
    const ids = scheduler.prepareReviewBatch(4, true).items.map(item => item.eventId);
    const record = { ...task, status: "running", schedulingMode: "event_driven", workspaceKey: "status-smoke", createdAt: 1,
      subTasks: ["parallel", "fallback", "ordinary", "queued", "executing", "pending"].map(id => ({ id, title: id, status: "completed" })),
      loopPlus: scheduler.snapshot(), rounds: [], communicationDir: "" };
    let phase = "verifying";
    let active = ids.slice(0, 3);
    const deps = {
      collectRunningTaskIds: () => new Set([record.id]), getActiveSubtaskIds: () => [], readTaskRecord: () => record,
      getActiveReviewEventIds: () => active, getParallelReviewPhase: () => phase,
      getParallelReviewProgress: () => ({ deliveries: 4, slots: 2, started: 2, startedEventIds: [ids[0], ids[1], ids[3]],
        fallback: [{ eventIds: [ids[1]], reason: "timeout" }] }),
      resolveMainPromptTarget: () => ({ cli: "codex", tabId: "main", sessionId: null }), isTabRunActive: () => false,
      readTextFileIfNonEmpty: () => "## 群聊\n", fileExists: () => true,
      getSelectedCliModel: () => null, getActiveConfigIdForCli: () => null, t: key => key,
    };
    const project = () => buildLoopGroupChatPanelState(record, deps);
    const { page, deliver } = await openGroupChat(context, project(), { width, height: 1000 });
    // Chromium has no VS Code host; supply its standard dark theme variables for visual evidence.
    await page.evaluate(() => {
      const tokens = {
        "font-family": "-apple-system, BlinkMacSystemFont, sans-serif", "font-size": "13px",
        "editor-background": "#1e1e1e", "editor-foreground": "#d4d4d4", "sideBar-background": "#252526",
        "widget-border": "#454545", descriptionForeground: "#cccccc", "badge-background": "#4d4d4d", "badge-foreground": "#ffffff",
        "button-background": "#0e639c", "button-foreground": "#ffffff", "button-secondaryBackground": "#3a3d41",
        "button-secondaryForeground": "#ffffff", "focusBorder": "#007fd4", "charts-blue": "#75beff",
        "charts-orange": "#d18616", "charts-green": "#89d185", errorForeground: "#f48771",
      };
      for (const [name, value] of Object.entries(tokens)) document.body.style.setProperty(`--vscode-${name}`, value);
    });
    if (width === 260) await page.locator("#sidebarToggle").click();
    const activity = page.locator('[data-loop-plus-field="activity"] .meta-value');
    const summary = page.locator(".loop-plus-status-summary");
    const observations = [];
    const verify = async (expectedParent, expectedChildren, expectedReviewCount, expectedQueueCount, parallelCount) => {
      assert.match(await activity.textContent(), new RegExp(`^${expectedParent}`));
      const rows = page.locator("#rosterPanelSlot .roster-member-row");
      assert.equal(await rows.filter({ has: page.locator(".member-name").filter({ hasText: /^主任务/ }) })
        .locator(".member-meta:not([data-member-last-started])").innerText(), active.length ? expectedParent : "待验收");
      for (const [index, id] of ["parallel", "fallback", "ordinary", "queued", "executing", "pending"].entries()) {
        const row = rows.filter({ has: page.getByText(`子任务 ${index + 1}：${id}`, { exact: true }) });
        assert.equal(await row.locator(".member-meta[data-resume-subtask-id]").innerText(), expectedChildren[index]);
        assert.equal(await row.getByText(expectedChildren[index], { exact: true }).isVisible(), true);
      }
      assert.equal(await summary.locator('[data-loop-plus-count="reviewing"]').textContent(), `验收中 ${expectedReviewCount}`);
      assert.equal(await summary.locator('[data-loop-plus-count="queue"]').textContent(), `待验收 ${expectedQueueCount}`);
      const parallelTag = summary.locator('[data-loop-plus-count="parallel_reviewing"]');
      if (parallelCount) assert.equal(await parallelTag.textContent(), `并行验收 ${parallelCount}`);
      else assert.equal(await parallelTag.count(), 0);
      assert.doesNotMatch(await summary.innerText(), /补充需求/);
      const overflow = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, width: innerWidth,
        sidebarOverflow: document.querySelector(".sidebar").scrollWidth > document.querySelector(".sidebar").clientWidth + 1 }));
      assert.ok(overflow.scrollWidth <= overflow.width, JSON.stringify(overflow));
      assert.equal(overflow.sidebarOverflow, false);
      observations.push({ phase, active, activity: await activity.textContent(), children: expectedChildren, summary: await summary.innerText(), overflow });
      await page.screenshot({ path: path.join(regressionTmp, `participant-status-${width}-${phase}-${active.length}.png`), fullPage: true });
    };
    const mixed = ["并行验收", "验收中", "验收中", "待验收", "运行中", "待启动"];
    await verify("并行验收", mixed, 2, 1, 1);
    phase = "main-verdict";
    await deliver(buildLoopGroupChatPanelContentPatch(project(), 2));
    await verify("补充需求", mixed, 2, 1, 1);
    active = [];
    await deliver(buildLoopGroupChatPanelContentPatch(project(), 3));
    await verify("补充需求", ["待验收", "待验收", "待验收", "待验收", "运行中", "待启动"], 0, 4, 0);
    phase = "fallback";
    active = ids.slice(0, 3);
    await deliver(buildLoopGroupChatPanelContentPatch(project(), 4));
    await verify("验收中", ["验收中", "验收中", "验收中", "待验收", "运行中", "待启动"], 3, 1, 0);
    fs.writeFileSync(path.join(regressionTmp, `participant-status-${width}.json`), JSON.stringify(observations, null, 2));
  });
}

test("群聊把宿主保存的 helper 单项及多项并行验收回执显示为并行验收", async (context) => {
  const fixture = fs.mkdtempSync(path.join(regressionTmp, "decision-receipt-"));
  context.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const home = path.join(fixture, "home");
  fs.mkdirSync(path.join(home, ".sinitek_cli"), { recursive: true });
  fs.writeFileSync(path.join(home, ".sinitek_cli", "settings.json"), JSON.stringify({ historyRetentionDays: 1 }));
  const receiptDirectory = path.join(fixture, "sinitek-loop-plus-decision-receipts");
  fs.mkdirSync(receiptDirectory);

  const { readLoopPlusDecisionReceipt } = require("../dist/loopPlusDecisionReceipt");
  const { parseLoopGroupChatTranscript } = require("../dist/loopGroupChat");
  const buildAndReadReceipt = (status, eventIds = []) => {
    const reviews = eventIds.map(eventId => ({ eventId, subtaskId: eventId.replace("event", "task"), outcome: "completed" }));
    const input = {
      context: {
        v: 1, statuses: [status], reviews, reportEventIds: [], subtaskMax: 1,
        acceptancePlanKeys: [], allowDirectCompletion: false, allowParallelReview: true,
        requireProgressPercent: true, requireProgressEstimate: true, requireProgressWeightPercent: true,
        frozenReviewEventIds: eventIds,
        frozenReviewSubtasks: reviews.map(({ eventId, subtaskId }) => ({ eventId, subtaskId })),
      },
      fields: status === "parallel_review"
        ? { reviewEventIds: eventIds, progressEstimate: { delivered: 1, implementation: 3, verification: 1, rework: 0 } }
        : { estimatedRemainingRounds: 1, progressEstimate: { delivered: 1, implementation: 3, verification: 1, rework: 0 } },
    };
    const result = spawnSync(process.execPath, [
      path.join(__dirname, "../dist/loopPlusDecisionHelper.js"), "build", "--status", status, "--receipt-dir", receiptDirectory,
    ], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } });
    assert.equal(result.status, 0, result.stderr);
    const helperReply = result.stdout.trim();
    assert.match(helperReply, /^\{"loopPlusDecisionRef":"[A-Za-z0-9_-]{22}"\}$/u);
    const savedDecision = readLoopPlusDecisionReceipt(receiptDirectory, helperReply);
    assert.ok(savedDecision);
    assert.notEqual(savedDecision, helperReply, "宿主读取的是已保存的决策正文，不是 helper 的短回执");
    return savedDecision;
  };

  const oneEventDecision = buildAndReadReceipt("parallel_review", ["event-1"]);
  const multipleEventDecision = buildAndReadReceipt("parallel_review", ["event-2", "event-3"]);
  const ordinaryDecision = buildAndReadReceipt("wait");
  assert.equal(JSON.parse(oneEventDecision).status, "parallel_review");
  assert.equal(JSON.parse(oneEventDecision).reviewEventId, "event-1");
  assert.deepEqual(JSON.parse(multipleEventDecision).reviewEventIds, ["event-2", "event-3"]);
  assert.equal(JSON.parse(ordinaryDecision).status, "wait");

  const observed = [];
  for (const [decision, expectedSpeaker, expectedIds] of [
    [oneEventDecision, "并行验收", ["event-1"]],
    [multipleEventDecision, "并行验收", ["event-2", "event-3"]],
    [ordinaryDecision, "主任务", []],
  ]) {
    const chatMarkdown = `## 主任务发言：第 1 轮\n${decision}`;
    const projected = parseLoopGroupChatTranscript(chatMarkdown);
    assert.equal(projected.segments[0]?.kind, "main-turn");
    assert.equal(projected.segments[0]?.body, decision, "生产 transcript 投影保留宿主替换后的实际正文");
    if (expectedIds.length) {
      const projectedDecision = JSON.parse(projected.segments[0].body);
      assert.deepEqual(projectedDecision.reviewEventIds ?? [projectedDecision.reviewEventId], expectedIds);
    }
    for (const width of [260, 1280]) {
      const { page } = await openGroupChat(context, {
        ...state,
        rounds: [{ key: "main-sub", loopRound: 1, status: "running", startedAt: 1, participants: [] }],
        chatMarkdown,
      }, { width, height: 900 });
      const bubble = page.locator("#timelineSlot article.message.main-turn").first();
      const speaker = bubble.locator(".speaker");
      const actualSpeaker = await speaker.innerText();
      observed.push({ width, expectedSpeaker, actualSpeaker });
      assert.ok(await speaker.isVisible(), `${width}px 标题可见`);
      assert.ok(await speaker.evaluate(element => element.scrollWidth <= element.clientWidth), `${width}px 标题没有裁切`);
      assert.equal(await bubble.locator(".avatar").innerText(), actualSpeaker.slice(0, 1));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}px 无横向溢出`);
    }
  }
  assert.deepEqual(observed, [
    { width: 260, expectedSpeaker: "并行验收", actualSpeaker: "并行验收" },
    { width: 1280, expectedSpeaker: "并行验收", actualSpeaker: "并行验收" },
    { width: 260, expectedSpeaker: "并行验收", actualSpeaker: "并行验收" },
    { width: 1280, expectedSpeaker: "并行验收", actualSpeaker: "并行验收" },
    { width: 260, expectedSpeaker: "主任务", actualSpeaker: "主任务" },
    { width: 1280, expectedSpeaker: "主任务", actualSpeaker: "主任务" },
  ]);
});

test("已结束验收结果使用持久 attempt 元数据区分并行验收和主任务，历史加载与刷新一致", async (context) => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  const attempts = [
    { subtaskId: "parallel-task", attemptId: "parallel-attempt", parallelReviewed: true },
    { subtaskId: "ordinary-task", attemptId: "ordinary-attempt", parallelReviewed: false },
  ];
  const snapshot = scheduler.snapshot();
  snapshot.seenAttempts = attempts.map(attempt => ({
    subtaskId: attempt.subtaskId,
    attemptId: attempt.attemptId,
    disposition: "reviewed",
    outcome: "completed",
    acceptance: "passed",
    ...(attempt.parallelReviewed ? { parallelReviewed: true } : {}),
  }));
  const projection = projectLoopPlusPanel({
    schedulingMode: "event_driven", loopPlus: snapshot, status: "completed", subTasks: [],
  });
  assert.equal(projection?.ok, true, "使用生产投影入口把 scheduler 持久状态投影给群聊");
  const parallelId = buildLoopPlusFinishEventId("parallel-task", "parallel-attempt");
  const ordinaryId = buildLoopPlusFinishEventId("ordinary-task", "ordinary-attempt");
  const { parseLoopGroupChatTranscript } = require("../dist/loopGroupChat");
  const chatMarkdown = [
    "## 验收结果", `**子任务：并行验收结果**\n**整体验收结果：✅ 通过**\n\n| 审查内容 | 审查结果 |\n| --- | --- |\n| 匿名并行夹具 | 并行结果正文。 |\n\n${buildLoopGroupChatAcceptanceMetadata([parallelId])}`,
    "## 验收结果", `**子任务：普通主审结果**\n**整体验收结果：✅ 通过**\n\n| 审查内容 | 审查结果 |\n| --- | --- |\n| 匿名普通夹具 | 普通结果正文。 |\n\n${buildLoopGroupChatAcceptanceMetadata([ordinaryId])}`,
  ].join("\n\n");
  const transcript = parseLoopGroupChatTranscript(chatMarkdown);
  assert.deepEqual(transcript.segments.map(segment => [segment.kind, segment.heading]), [
    ["main-turn", "验收结果"], ["main-turn", "验收结果"],
  ], "使用生产 transcript 解析器处理带事件元数据的验收记录");
  const completed = {
    ...state,
    rounds: [{ key: "main-sub", loopRound: 1, status: "completed", startedAt: 1, participants: [] }],
    loopPlus: projection,
    chatMarkdown,
  };
  const expected = ["并行验收", "主任务"];
  const verify = async page => {
    const bubbles = page.locator("#timelineSlot article.acceptance-result");
    await bubbles.nth(1).waitFor();
    assert.equal(await bubbles.count(), 2);
    assert.deepEqual(await bubbles.locator(".speaker").allTextContents(), expected);
    const parallelDetails = bubbles.nth(0).locator(".acceptance-disclosure");
    assert.equal(await parallelDetails.count(), 1, "已通过结果保留可展开的验收依据");
    if (!(await parallelDetails.evaluate(element => element.open))) await parallelDetails.locator("summary").click();
    const ordinaryDetails = bubbles.nth(1).locator(".acceptance-disclosure");
    assert.equal(await ordinaryDetails.count(), 1, "普通主审结果保留可展开的验收依据");
    if (!(await ordinaryDetails.evaluate(element => element.open))) await ordinaryDetails.locator("summary").click();
    assert.match(await bubbles.nth(0).innerText(), /并行结果正文。/u);
    assert.match(await bubbles.nth(1).innerText(), /普通结果正文。/u);
    for (const bubble of await bubbles.all()) {
      const title = bubble.locator(".speaker");
      assert.ok(await title.isVisible());
      assert.ok(await title.evaluate(element => element.scrollWidth <= element.clientWidth), "验收标题完整可读");
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "页面没有横向溢出");
  };
  for (const width of [260, 1280]) {
    const { page, deliver } = await openGroupChat(context, completed, { width, height: 900 });
    await deliver(buildLoopGroupChatPanelContentPatch(completed, 2));
    await verify(page);
    const refreshed = { ...completed, chatMarkdown: `${chatMarkdown}\n\n## 任务事件\n刷新后仍保留验收结果。` };
    await deliver(buildLoopGroupChatPanelContentPatch(refreshed, 3));
    await page.getByText("刷新后仍保留验收结果。", { exact: true }).waitFor();
    await verify(page);

    const loading = { ...completed, chatMarkdown: "", historyLoading: true };
    const reopened = await openGroupChat(context, loading, { width, height: 900 });
    assert.equal(await reopened.page.locator("#groupChatLoading").isVisible(), false);
    assert.equal(await reopened.page.locator("#timelineSlot article.acceptance-result").count(), 0);
    await reopened.deliver(buildLoopGroupChatPanelContentPatch({ ...completed, historyLoading: false }, 4));
    await verify(reopened.page);
  }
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
    const longTitle = "reviewed：这是一个较长的任务标题，用来验证窄屏成员列表会换行显示";
    const project = (status) => ({ ...state, rounds: [{ round: 1,
      participants: [{ ...participant("reviewed", status), title: longTitle }, participant("blocked", "blocked")],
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
    const roster = page.locator("#rosterPanelSlot");
    const groupMembers = (name) => roster.locator(".roster-group")
      .filter({ has: page.getByRole("heading", { name, exact: true }) }).locator(".member-name").allTextContents();
    assert.deepEqual(await roster.getByRole("heading", { level: 3 }).allTextContents(), ["活动任务", "完结任务"]);
    assert.deepEqual(await groupMembers("活动任务"), ["blocked"]);
    assert.deepEqual(await groupMembers("完结任务"), [longTitle]);
    if (width === 280) {
      const rosterSize = await roster.locator(".roster").evaluate(element => ({
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        sidebarWidth: element.closest(".sidebar").clientWidth,
      }));
      const titleLines = await roster.getByText(longTitle, { exact: true }).evaluate(element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return new Set(Array.from(range.getClientRects(), rect => rect.top)).size;
      });
      assert.ok(rosterSize.scrollWidth <= rosterSize.clientWidth + 1, JSON.stringify(rosterSize));
      assert.ok(titleLines > 1, `长标题应在 ${rosterSize.sidebarWidth}px 的窄屏抽屉内换行`);
    }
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
    await deliver(buildLoopGroupChatPanelContentPatch(project("waiting_split"), 6));
    await page.locator("#rosterPanelSlot").getByText("等待拆分", { exact: true }).waitFor({ state: "visible" });
    assert.equal(await summary.locator('[data-loop-plus-count="waiting_split"]').textContent(), "等待拆分 1");
    assert.equal(await summary.locator('[data-loop-plus-count="waiting_repair"]').textContent(), "等待返修 0");
    await deliver(buildLoopGroupChatPanelContentPatch(project("splitting"), 7));
    await page.locator("#rosterPanelSlot").getByText("拆分中", { exact: true }).waitFor({ state: "visible" });
    assert.deepEqual(await groupMembers("活动任务"), ["blocked", longTitle]);
    assert.equal(await roster.getByRole("heading", { name: "完结任务" }).count(), 0);
    assert.equal(await summary.locator('[data-loop-plus-count="splitting"]').textContent(), "拆分中 1");
    assert.equal(await summary.locator('[data-loop-plus-count="waiting_split"]').count(), 0);
    await deliver(buildLoopGroupChatPanelContentPatch(project("split"), 8));
    await page.locator("#rosterPanelSlot").getByText("已拆分", { exact: true }).waitFor({ state: "visible" });
    assert.deepEqual(await groupMembers("完结任务"), [longTitle]);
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
    const liveState = { ...initialState, task: { ...initialState.task, status: "running" } };
    const { page, deliver } = await openGroupChat(context, liveState);
    const opener = page.getByRole("button", { name: "补充需求" });
    const input = page.locator("#continueDialogInput");
    await opener.click();
    const draft = "先保留这段草稿\n再补充验收条件";
    await input.fill(draft);
    const original = await input.elementHandle();
    await original.evaluate(element => element.setSelectionRange(2, 6, "backward"));
    for (const generation of [2, 3]) {
      const text = `执行进度更新 ${generation}`;
      await deliver(buildLoopGroupChatPanelContentPatch({ ...liveState,
        task: { ...liveState.task, progressPercent: 40 + generation },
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
  const liveState = { ...state, task: { ...task, status: "running" } };
  const { page, deliver } = await openGroupChat(context, liveState);
  await page.getByRole("button", { name: "我要提问" }).click();
  const input = page.locator("#askChatInput");
  await input.fill("还在写的下一问");
  const original = await input.elementHandle();
  const pending = buildLoopGroupChatPanelContentPatch({ ...liveState, clarification: clarification("withdrawn") }, 2);
  await deliver(pending);
  await deliver({ type: "loopGroupChatChat:askThread", thread: { messages: [{ id: "reply", role: "assistant", content: "先前问题的答复" }] } });
  await page.locator("#askChatMessages").getByText("先前问题的答复", { exact: true }).waitFor();
  await page.waitForFunction(() => window.posted.some(message => message.type === "loopGroupChatChat:refresh"), undefined, { timeout: 8000 });
  await deliver(buildLoopGroupChatPanelContentPatch(liveState, 3));
  await deliver(pending);
  assert.deepEqual(await original.evaluate(element => [document.activeElement === element, element.value]), [true, "还在写的下一问"]);
  await page.locator("#askChatClose").click();
  assert.equal(await page.locator("#clarificationSlot").locator("[data-interaction-id]").count(), 0);
});

test("向主模型提问的表格随气泡缩放并完整换行", async (context) => {
  const liveState = { ...state, task: { ...task, status: "running" } };
  const { page, deliver } = await openGroupChat(context, liveState, { width: 960, height: 900 });
  const longText = "UnbrokenTableContent".repeat(8);
  const markdown = [
    `| ${longText} | 文件路径 | 说明 |`,
    "| --- | --- | --- |",
    `| [${longText}](https://example.test/) | \`${longText}\` | ${"在气泡内自动换行".repeat(12)} |`,
  ].join("\n");
  await page.getByRole("button", { name: "我要提问" }).click();
  await deliver({
    type: "loopGroupChatChat:askThread",
    thread: {
      messages: [
        { id: "question-table", role: "user", content: markdown },
        { id: "answer-table", role: "assistant", content: markdown },
      ],
    },
  });

  const log = page.locator("#askChatMessages");
  for (const width of [960, 360]) {
    await page.setViewportSize({ width, height: 900 });
    for (const role of ["user", "assistant"]) {
      const table = log.locator(`.${role} table`);
      await table.waitFor();
      await table.evaluate((element, context) => {
        const wrap = element.parentElement;
        const chatLog = element.closest(".ask-chat-log");
        const tableWidth = element.getBoundingClientRect().width;
        const wrapWidth = wrap.getBoundingClientRect().width;
        if (Math.abs(tableWidth - wrapWidth) > 1 || wrap.scrollWidth > wrap.clientWidth || chatLog.scrollWidth > chatLog.clientWidth) {
          throw new Error(`${context}的表格溢出，表格宽 ${tableWidth}px，容器宽 ${wrapWidth}px`);
        }
        for (const cell of element.querySelectorAll("thead th:first-child, tbody td")) {
          const range = document.createRange();
          range.selectNodeContents(cell.firstElementChild ?? cell);
          const lines = new Set(Array.from(range.getClientRects(), (rect) => rect.top));
          if (lines.size < 2 || cell.scrollWidth > cell.clientWidth) {
            throw new Error(`${context}的单元格没有完整换行：${cell.textContent}`);
          }
        }
      }, `${width}px ${role} 气泡`);
    }
  }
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
  const liveState = { ...state, task: { ...task, status: "running" } };
  const { page, refresh, dialog } = await openGroupChat(context, liveState);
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

test("继续执行进入禁用、悬停并恢复时使用对应主题色", async (context) => {
  const { page, button, deliver, requests } = await openGroupChat(context);
  const background = () => button.evaluate(element => getComputedStyle(element).backgroundColor);
  for (const [foreground, surface] of [["#cccccc", "#1f1f1f"], ["#3b3b3b", "#ffffff"]]) {
    const theme = await page.addStyleTag({ content: `:root {
      --vscode-editor-foreground: ${foreground}; --vscode-editor-background: ${surface};
      --vscode-button-background: #0078d4; --vscode-button-hoverBackground: #005fb8;
    }` });
    await page.mouse.move(0, 0);
    assert.equal(await background(), "rgb(0, 120, 212)");
    await button.click();
    await page.locator("#continueDialogConfirm").click();
    assert.equal(await button.isDisabled(), true);
    assert.equal(await button.getAttribute("aria-busy"), "true");
    const neutral = await button.evaluate(element => {
      const probe = element.ownerDocument.createElement("span");
      probe.style.backgroundColor = "color-mix(in srgb, var(--vscode-editor-foreground) 5%, var(--vscode-editor-background))";
      element.after(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    assert.equal(await background(), neutral);
    await button.hover({ force: true });
    assert.equal(await background(), neutral);
    const { requestId } = (await requests()).at(-1);
    await deliver({ type: "loopGroupChatChat:continueTaskSettled", requestId, canContinue: true });
    await page.mouse.move(0, 0);
    assert.equal(await button.isEnabled(), true);
    assert.equal(await background(), "rgb(0, 120, 212)");
    await theme.evaluate(element => element.remove());
  }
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
  const verdict = loopPlusReviewVerdictFixture(firstReview.eventId, "failed", "合成交付缺少必需字段。");
  assert.equal(scheduler.submitReviewBatch([firstReview.eventId], [verdict]).ok, true);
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


for (const width of [260, 1280]) {
  test(`${width}px 并行验收开关支持点击、键盘、刷新及保存失败恢复`, async context => {
    const initial = { ...state, task: { ...task, status: "running" }, loopPlus: { ...state.loopPlus,
      activity: "reviewing", phase: "reviewing", parallelReviewPhase: "running", parallelReviewSupported: true } };
    const { page, deliver } = await openGroupChat(context, initial, { width, height: 900 });
    await page.evaluate(() => {
      const tokens = {
        "editor-background": "#1e1e1e", "editor-foreground": "#d4d4d4", "sideBar-background": "#252526",
        foreground: "#d4d4d4", descriptionForeground: "#cccccc", "widget-border": "#454545",
        "checkbox-background": "#3c3c3c", "checkbox-foreground": "#f0f0f0", focusBorder: "#007fd4",
        "badge-background": "#4d4d4d", "badge-foreground": "#ffffff",
      };
      for (const [name, value] of Object.entries(tokens)) document.body.style.setProperty(`--vscode-${name}`, value);
    });
    if (width === 260) await page.locator("#sidebarToggle").click();
    const control = page.getByRole("switch", { name: "并行验收" });
    assert.equal(await control.isChecked(), true);
    await control.click();
    assert.equal(await control.isChecked(), false);
    assert.deepEqual(await page.evaluate(() => window.posted.filter(message =>
      message.type === "loopGroupChatChat:setParallelReviewEnabled")), [{ type: "loopGroupChatChat:setParallelReviewEnabled", value: false }]);
    const off = { ...initial, loopPlus: { ...initial.loopPlus, parallelReviewEnabled: false } };
    await deliver(buildLoopGroupChatPanelContentPatch(off, 2));
    assert.equal(await control.isChecked(), false);
    assert.match(await page.locator('[data-loop-plus-field="activity"]').textContent(), /并行验收/);
    await control.focus();
    await control.press("Space");
    assert.equal(await control.isChecked(), true);
    await deliver({ type: "loopGroupChatChat:parallelReviewEnabledSettled", taskId: "another-task", value: false });
    assert.equal(await control.isChecked(), true);
    await deliver({ type: "loopGroupChatChat:parallelReviewEnabledSettled", taskId: task.id, value: false });
    assert.equal(await control.isChecked(), false);
    await deliver(buildLoopGroupChatPanelContentPatch(off, 3));
    assert.equal(await control.isChecked(), false);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.LOOP_REVIEW_TOGGLE_EVIDENCE_DIR) {
      fs.mkdirSync(process.env.LOOP_REVIEW_TOGGLE_EVIDENCE_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.LOOP_REVIEW_TOGGLE_EVIDENCE_DIR, `review-toggle-${width}.png`) });
    }
  });
}
