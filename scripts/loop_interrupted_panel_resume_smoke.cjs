// Render the shipped Webview and send its messages through the current extension
// closures/coordinator to real classic/Loop+ launch pipelines with a counted CLI stand-in.
// LOOP_INTERRUPTED_BUILD_DIR permits isolated tsc output without touching shared dist.
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { test, before, after } = require("node:test");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const build = path.resolve(process.env.LOOP_INTERRUPTED_BUILD_DIR || "dist");
const { createInterruptedPanelFixture } = require(path.join(build, "test/extensionHost/fixtures/loopInterruptedPanelFixture"));
const { waitForLoopPlus } = require(path.join(build, "test/extensionHost/fixtures/loopPlusRuntimeFixture"));
let browser;
before(async () => { browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH }); });
after(async () => { await browser?.close(); });

for (const mode of ["classic", "plus"]) {
  for (const [width, theme] of [[260, "dark"], [1280, "light"]]) {
    test(`${mode} ${width}px ${theme}: keyboard/click, duplicate, failed-write retry reach only the selected original session`, async context => {
      const env = await createInterruptedPanelFixture(mode);
      context.after(() => env.dispose());
      const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
      context.after(() => page.close());
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const baseline = env.runtime?.attemptCalls.length || 0;
      const mainBaseline = env.runtime?.mainCalls.length || 0;
      const hostReplies = [];
      let hold;
      let release;
      await page.exposeFunction("sendToHost", async message => {
        if (message.type === "loopGroupChatChat:resumeInterruptedSubtask") await hold;
        const start = env.posted.length;
        await env.send(message);
        const replies = env.posted.slice(start);
        hostReplies.push(...replies);
        return replies;
      });
      await page.addInitScript(() => {
        let state;
        window.posted = [];
        window.pendingHost = 0;
        window.sendTestMessage = message => {
          window.posted.push(message);
          window.pendingHost++;
          return window.sendToHost(message).then(messages => {
            for (const data of messages) window.dispatchEvent(new MessageEvent("message", { data }));
          }).finally(() => { window.pendingHost--; });
        };
        window.acquireVsCodeApi = () => ({ getState: () => state, setState: value => { state = value; },
          postMessage: message => window.sendTestMessage(message),
        });
      });
      await page.route("https://interrupted-panel.test/**", route => route.fulfill({ contentType: "text/html; charset=utf-8", body: env.html() }));
      await page.goto("https://interrupted-panel.test/");
      await page.waitForFunction(() => window.posted.some(message => message.type === "loopGroupChatChat:domReady"));
      await page.addStyleTag({ content: `:root {
        --vscode-editor-background: ${theme === "dark" ? "#1e1e1e" : "#ffffff"};
        --vscode-editor-foreground: ${theme === "dark" ? "#cccccc" : "#333333"};
        --vscode-foreground: ${theme === "dark" ? "#cccccc" : "#333333"};
        --vscode-sideBar-background: ${theme === "dark" ? "#252526" : "#f3f3f3"};
        --vscode-editorWidget-background: ${theme === "dark" ? "#252526" : "#f3f3f3"};
        --vscode-widget-border: ${theme === "dark" ? "#454545" : "#cecece"};
        --vscode-font-family: -apple-system, BlinkMacSystemFont, sans-serif;
        --vscode-font-size: 13px;
        --vscode-button-secondaryHoverBackground: ${theme === "dark" ? "#45494e" : "#d0d0d0"};
        --vscode-button-background: ${theme === "dark" ? "#0e639c" : "#007acc"};
        --vscode-button-foreground: #ffffff;
        --vscode-charts-blue: ${theme === "dark" ? "#75beff" : "#005a9e"};
        --vscode-descriptionForeground: ${theme === "dark" ? "#cccccc" : "#555555"};
        --vscode-focusBorder: ${theme === "dark" ? "#007fd4" : "#0066b8"};
        --vscode-button-secondaryBackground: ${theme === "dark" ? "#3a3d41" : "#e0e0e0"};
        --vscode-button-secondaryForeground: ${theme === "dark" ? "#ffffff" : "#222222"};
      }` });
      if (width < 720) await page.locator("#sidebarToggle").click();
      const button = page.locator('.member-resume-button[data-subtask-id="repair"]');
      assert.equal(await button.count(), 1);
      assert.match(await button.getAttribute("aria-label"), /续跑此子任务/);
      const layout = await button.evaluate(element => {
        const status = element.previousElementSibling;
        const rect = element.getBoundingClientRect();
        const sibling = status.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { width: rect.width, height: rect.height, gap: rect.left - sibling.right,
          sameLine: Math.abs(rect.top - sibling.top) < 6, label: status.textContent,
          fontSize: getComputedStyle(status).fontSize, color: getComputedStyle(status).color,
          background: style.backgroundColor, foreground: style.color,
          overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(layout.width, 20);
      assert.equal(layout.gap, 4);
      assert.equal(layout.sameLine, true);
      assert.equal(layout.label, "已中断，等待续跑");
      assert.equal(layout.overflow, false);
      await button.hover();
      const hover = await button.evaluate(element => getComputedStyle(element).backgroundColor);
      assert.notEqual(hover, layout.background);
      const screenshot = async stage => {
        if (!process.env.LOOP_INTERRUPTED_EVIDENCE_DIR) return;
        fs.mkdirSync(process.env.LOOP_INTERRUPTED_EVIDENCE_DIR, { recursive: true });
        await page.screenshot({ path: path.join(process.env.LOOP_INTERRUPTED_EVIDENCE_DIR, `${mode}-${width}-${theme}-${stage}.png`), fullPage: true });
      };
      await screenshot("ready");
      // Real keyboard traversal must reach the native mini button and show a focus ring.
      await button.focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      assert.equal(await button.evaluate(element => document.activeElement === element), true);
      assert.equal(await button.evaluate(element => element.matches(":focus-visible")), true);
      assert.equal(await button.evaluate(element => getComputedStyle(element).outlineStyle), "solid");
      hold = new Promise(resolve => { release = resolve; });
      env.failWrites(true);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector('.member-resume-button[data-subtask-id="repair"]').disabled);
      assert.equal(await button.innerText(), "…");
      assert.equal(await button.getAttribute("aria-label"), "正在续跑此子任务");
      await button.evaluate(element => { element.click(); element.click(); });
      assert.equal(await page.evaluate(() => window.posted.filter(message => message.type === "loopGroupChatChat:resumeInterruptedSubtask").length), 1);
      await screenshot("pending");
      release();
      await page.waitForFunction(() => window.pendingHost === 0);
      assert.equal(env.runtime?.attemptCalls.length ?? env.classicCalls.length, baseline);
      assert.ok(env.notices.some(message => message.includes("当前无法续跑")));
      assert.equal(await button.isEnabled(), true);
      assert.equal(await button.innerText(), "↻");
      const focusAfterFailure = await button.evaluate(element => document.activeElement === element);
      assert.equal(focusAfterFailure, true, "failed resume restores keyboard focus after the refreshed roster is rendered");
      assert.equal(await button.evaluate(element => element.matches(":focus-visible")), true);
      assert.ok(hostReplies.some(message => message.type === "loopGroupChatChat:resumeInterruptedSubtaskSettled" && message.result === "failed"));
      // Retry by keyboard only after the failure settlement and refreshed roster.
      env.failWrites(false);
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => window.pendingHost === 0);
      await waitForLoopPlus(() => mode === "plus" ? env.runtime.attemptCalls.length === baseline + 1 : env.classicCalls.length === 1, "one resumed runner");
      assert.ok(hostReplies.some(message => message.type === "loopGroupChatChat:resumeInterruptedSubtaskSettled" && message.result === "accepted"));
      assert.equal(await page.evaluate(() => document.activeElement?.matches(".member-resume-button") ?? false), false,
        "accepted resume does not focus an obsolete resume button after the refreshed state removes it");
      const sent = await page.evaluate(() => window.posted.filter(message => message.type === "loopGroupChatChat:resumeInterruptedSubtask"));
      assert.equal(sent.length, 2);
      assert.deepEqual(sent[1], sent[0], "retry preserves the exact target identity");
      if (env.runtime) {
        assert.equal(env.runtime.attemptCalls.at(-1).loopAttemptId, sent[0].attemptId);
        assert.equal(env.runtime.createdSubtaskTargets.at(-1).sessionId, "original-repair-session");
        assert.equal(env.runtime.attemptCalls.filter(input => input.loopSubtaskId === "sibling").length, 1);
        assert.equal(env.runtime.mainCalls.length, mainBaseline);
      } else {
        assert.equal(env.classicCalls[0].input.loopRound, 3);
        assert.equal(env.classicCalls[0].sessionId, "original-repair-session");
      }
      // A stale session request is rejected through the real host bridge; the refreshed member status receives focus.
      await page.evaluate(message => window.sendTestMessage(message), { ...sent[0], sessionToken: "expired-token" });
      await page.waitForFunction(() => window.pendingHost === 0);
      assert.ok(hostReplies.some(message => message.type === "loopGroupChatChat:resumeInterruptedSubtaskSettled" && message.result === "failed"));
      assert.equal(await page.evaluate(() => {
        const active = document.activeElement;
        const meta = active?.closest(".member-meta");
        return active?.matches('[class^="member-status-"]') && meta?.getAttribute("data-resume-subtask-id") === "repair";
      }), true, "stale-session rejection focuses readable status for the same member");
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ mode, width, theme, layout, messages: sent.length, resumed: 1, siblingRestarts: 0, notices: env.notices, hover, focusAfterFailure, errors }));
      await screenshot("resumed");
    });
  }
}
