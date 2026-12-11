// Real generated Webview HTML + Chromium; VS Code/storage are explicitly simulated.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const root = path.resolve(__dirname, "..");
const compiled = path.resolve(root, process.env.LOOP_DISPATCH_BUILD_DIR || "dist");
const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
const output = path.resolve(process.env.LOOP_DISPATCH_EVIDENCE_DIR || path.join(os.homedir(), "work/tmp", day, "dispatch-limit-slider"));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "/tmp/zq-playwright-smoke/node_modules/playwright");
require(path.join(compiled, "test/vscodeMock.js")).installVscodeMock();
const { buildLoopGroupChatPanelHtml, buildLoopGroupChatPanelContentPatch } = require(path.join(compiled, "webview/loopGroupChatPanel.js"));
const { createLoopPlusScheduler } = require(path.join(compiled, "loopPlusScheduler.js"));
const { projectLoopPlusPanel } = require(path.join(compiled, "loopPlusPanelProjection.js"));
const theme = { "font-family": "Arial, sans-serif", "font-size": "13px", "editor-background": "#ffffff", "editor-foreground": "#202020",
  foreground: "#202020", descriptionForeground: "#555555", "sideBar-background": "#f3f3f3", "widget-border": "#aaaaaa",
  focusBorder: "#005fb8", "button-background": "#005fb8", "button-foreground": "#ffffff", "button-secondaryBackground": "#dedede",
  "button-secondaryForeground": "#202020", "badge-background": "#dddddd", "badge-foreground": "#202020", "input-background": "#ffffff",
  "input-foreground": "#202020", "list-hoverBackground": "#e8e8e8", "textLink-foreground": "#005fb8", "charts-green": "#246b2a" };
const css = Object.entries(theme).map(([key, value]) => `--vscode-${key}:${value}`).join(";");
function fixture(mode, effective = 7, overridden = false, taskId = mode + "-task-a") {
  const task = { id: taskId, cli: "codex", status: "running", rootPrompt: "验证任务派发上限（模拟宿主）", currentRound: 1,
    updatedAt: 1, canContinue: false, canSupplement: true, canStop: true, taskStoreFile: "/fixture/tasks.json", mainCommunicationFile: "/fixture/main.md" };
  return { task, dispatchLimit: { effective, overridden },
    ...(mode === "plus" ? { loopPlus: projectLoopPlusPanel({ ...task, schedulingMode: "event_driven", subTasks: [], rounds: [], loopPlus: createLoopPlusScheduler({ maxConcurrency: 4 }).snapshot() }) } : {}),
    rounds: [{ key: "main-sub", kind: "execution", loopRound: 1, status: "running", startedAt: 1, participants: [
      { id: "main", title: "主任务", role: "main", status: "running" },
      { id: "child", title: "子任务 1：滑块验证", role: "subtask", status: "running" },
    ] }], chatMarkdown: "## 主任务发言：第 1 轮\n\n保留聊天节点与阅读位置。" };
}
function html(state) {
  return buildLoopGroupChatPanelHtml({ cspSource: "'self'" }, state, undefined, 1, undefined, { nonce: "dispatch-fixture" })
    .replace("<head>", `<head><style>:root{${css}}</style>`);
}
async function main() {
  fs.mkdirSync(output, { recursive: true });
  const served = new Map(["classic", "plus"].map(mode => [mode, fixture(mode)]));
  const server = http.createServer((req, res) => {
    const state = served.get(req.url.slice(1));
    res.writeHead(state ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    res.end(state ? html(state) : "missing fixture");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  const results = [];
  const errors = [];
  try {
    for (const mode of ["classic", "plus"]) {
      const page = await browser.newPage({ viewport: { width: 1080, height: 760 }, reducedMotion: "reduce" });
      page.on("pageerror", error => errors.push(`${mode}: ${error.message}`));
      page.on("console", message => { if (message.type() === "error") errors.push(`${mode}: ${message.text()}`); });
      await page.addInitScript(() => {
        window.hostMessages = [];
        window.acquireVsCodeApi = () => ({ getState: () => ({}), setState: () => {}, postMessage: message => window.hostMessages.push(message) });
      });
      let current = fixture(mode);
      let generation = 1;
      const patch = async (state, version = ++generation) => {
        await page.evaluate(message => window.dispatchEvent(new MessageEvent("message", { data: message })), buildLoopGroupChatPanelContentPatch(state, version));
      };
      const messages = () => page.evaluate(() => window.hostMessages.filter(message => message.type === "loopGroupChatChat:setDispatchLimit"));
      const ack = async (value, request = null, overridden = true) => {
        current = { ...current, dispatchLimit: { effective: value, overridden } };
        await patch(current);
        const pending = request || (await messages()).at(-1);
        if (pending?.requestId) await page.evaluate(message => window.dispatchEvent(new MessageEvent("message", { data: message })),
          { type: "loopGroupChatChat:dispatchLimitSettled", taskId: current.task.id, requestId: pending.requestId, effective: value, overridden });
      };
      const slider = page.locator("#taskDispatchLimit");
      const value = () => slider.inputValue();
      await page.goto(`http://127.0.0.1:${server.address().port}/${mode}`);
      await page.locator("#groupChatLoading").waitFor({ state: "hidden" });
      await page.clock.install();
      await page.clock.pauseAt(new Date(Date.now() + 1000));
      assert.equal(await page.getByRole("slider", { name: "子任务并行上限", exact: true }).count(), 1);
      assert.equal(await page.locator('label[for="taskDispatchLimit"]').textContent(), "子任务并行上限");
      assert.equal(await value(), "7");
      assert.equal(await page.locator("#taskDispatchLimitValue").textContent(), "7");
      assert.equal(await page.locator("#taskDispatchLimitSource").textContent(), "继承全局设置");
      assert.equal(await slider.getAttribute("min"), "1");
      assert.equal(await slider.getAttribute("max"), "30");
      assert.equal(await slider.getAttribute("step"), "1");
      await page.evaluate(() => { window.originalRange = document.getElementById("taskDispatchLimit"); window.originalTimeline = document.getElementById("timelineSlot").firstElementChild; });
      await slider.focus();
      for (const [key, expected] of [["Home", 1], ["End", 30], ["Home", 1], ["ArrowRight", 2], ["ArrowLeft", 1]]) {
        const before = (await messages()).length;
        await page.keyboard.press(key);
        assert.equal(await value(), String(expected));
        assert.equal(await page.locator("#taskDispatchLimitSource").textContent(), "等待保存…");
        await page.clock.runFor(1999);
        assert.equal((await messages()).length, before, "keyboard input waits two full seconds");
        await page.clock.runFor(1);
        const sent = (await messages()).at(-1);
        assert.deepEqual({ ...sent, requestId: undefined }, { type: "loopGroupChatChat:setDispatchLimit", value: expected, requestId: undefined });
        assert.equal(typeof sent.requestId, "string");
        await ack(expected, sent);
      }
      const keyMessages = await messages();
      const count = keyMessages.length;
      await slider.dispatchEvent("input");
      assert.equal((await messages()).length, count, "same value is not resent");
      await page.keyboard.press("End");
      await page.clock.runFor(2000);
      const earlierRequest = (await messages()).at(-1);
      await page.keyboard.press("ArrowLeft");
      await page.clock.runFor(1999);
      await patch(current);
      assert.equal(await value(), "29", "ordinary refresh preserves the unsent value after key release");
      await page.keyboard.press("ArrowLeft");
      assert.equal(await value(), "28");
      await ack(30, earlierRequest);
      assert.equal(await value(), "28", "earlier settlement cannot overwrite an unsent draft");
      await page.clock.runFor(1999);
      assert.equal((await messages()).length, count + 1, "a changed value restarts the delay");
      await page.clock.runFor(1);
      assert.equal((await messages()).length, count + 2, "rapid keyboard changes produce one final save");
      assert.equal((await messages()).at(-1).value, 28);
      await ack(28);
      const stale = buildLoopGroupChatPanelContentPatch(fixture(mode, 3, true), generation - 1);
      await page.evaluate(message => window.dispatchEvent(new MessageEvent("message", { data: message })), stale);
      assert.equal(await value(), "28", "older generation is ignored");
      const beforeDragMessages = (await messages()).length;
      const box = await slider.boundingBox();
      await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.56, box.y + box.height / 2, { steps: 16 });
      const midpoint = Number(await value());
      assert.ok(midpoint >= 15 && midpoint <= 18, "real pointer drag reaches middle integer");
      const activeBefore = await value();
      const changedRoster = structuredClone(current);
      changedRoster.rounds[0].participants[1].title = "子任务 1：刷新后的成员";
      await patch(changedRoster);
      assert.equal(await value(), activeBefore, "refresh during drag keeps latest value");
      assert.equal(await page.evaluate(() => window.originalRange === document.getElementById("taskDispatchLimit")), true, "range node remains attached across roster refresh");
      await page.mouse.move(box.x + box.width * 0.62, box.y + box.height / 2, { steps: 3 });
      await page.mouse.up();
      const dragged = Number(await value());
      await patch(changedRoster);
      assert.equal(await value(), String(dragged), "refresh after release preserves the unsent drag value");
      await page.clock.runFor(1999);
      assert.equal((await messages()).length, beforeDragMessages, "pointer drag and release do not save early");
      await page.clock.runFor(1);
      const dragMessages = (await messages()).slice(beforeDragMessages);
      assert.equal(dragMessages.length, 1, "real pointer drag saves only its final value");
      for (const dragMessage of dragMessages) await ack(dragged, dragMessage);
      assert.equal(await value(), String(dragged));
      await slider.focus();
      await patch(changedRoster);
      assert.equal(await slider.evaluate(element => element === document.activeElement), true);
      assert.equal(await page.evaluate(() => window.originalTimeline === document.getElementById("timelineSlot").firstElementChild), true);
      current = { ...current, dispatchLimit: { effective: 17, overridden: true } };
      await patch(current);
      assert.equal(await value(), "17");
      await slider.focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await value(), "18");
      await page.clock.runFor(2000);
      const failedSave = (await messages()).at(-1);
      // Ordinary refresh carries the pre-save value but no request correlation.
      current = { ...current, dispatchLimit: { effective: 17, overridden: true } };
      await patch(current);
      assert.equal(await value(), "18", "ordinary old-value refresh cannot revert pending input");
      // Simulated save failure: runtime's existing warning is outside the Webview.
      await page.evaluate(message => window.dispatchEvent(new MessageEvent("message", { data: message })),
        { type: "loopGroupChatChat:dispatchLimitSettled", taskId: current.task.id,
          requestId: failedSave.requestId, effective: 17, overridden: true });
      assert.equal(await value(), "17", "failed save restores authoritative value");
      assert.equal(await page.locator("#taskDispatchLimitValue").textContent(), "17");
      assert.equal(await slider.evaluate(element => element === document.activeElement), true);
      const taskA = current;
      await slider.focus();
      await page.keyboard.press("ArrowRight");
      await page.clock.runFor(2000);
      const taskARequest = (await messages()).at(-1);
      assert.equal(await value(), "18", "task A has an unresolved optimistic update before switching");
      const sentBeforeReload = await messages();
      const taskB = fixture(mode, 9, false, mode + "-task-b");
      current = taskB;
      await patch(taskB);
      assert.equal(await value(), "9", "task switch consumes its own inherited value");
      await slider.focus();
      await page.keyboard.press("ArrowRight");
      await page.clock.runFor(2000);
      const taskBRequest = (await messages()).at(-1);
      assert.equal(await value(), "10");
      assert.match(taskBRequest.requestId, new RegExp(`^${taskB.task.id}:[0-9]+$`));
      const previousSequence = Number(sentBeforeReload.at(-1).requestId.split(":").at(-1));
      const nextSequence = Number(taskBRequest.requestId.split(":").at(-1));
      assert.ok(nextSequence > previousSequence, "request sequence remains monotonic across task switches");
      await ack(12, taskBRequest, false);
      assert.equal(await value(), "12", "task B authoritative settlement is applied while task A still has an open request");
      assert.equal(await page.locator("#taskDispatchLimitValue").textContent(), "12");
      assert.equal(await page.locator("#taskDispatchLimitSource").textContent(), "继承全局设置");
      await page.evaluate(message => window.dispatchEvent(new MessageEvent("message", { data: message })),
        { type: "loopGroupChatChat:dispatchLimitSettled", taskId: taskA.task.id,
          requestId: taskARequest.requestId, effective: 18, overridden: true });
      assert.equal(await value(), "12", "late task A receipt cannot overwrite task B's settled value");
      assert.equal(await page.locator("#taskDispatchLimitValue").textContent(), "12");
      assert.equal(await page.locator("#taskDispatchLimitSource").textContent(), "继承全局设置");
      const beforeCancellation = (await messages()).length;
      await page.keyboard.press("ArrowRight");
      await page.clock.runFor(1999);
      await patch(taskA);
      assert.equal(await value(), "17");
      await page.clock.runFor(2000);
      assert.equal((await messages()).length, beforeCancellation, "task switch cancels an unsent save");
      await slider.focus();
      await page.keyboard.press("ArrowRight");
      await page.clock.runFor(1999);
      await patch({ ...taskA, error: "模拟刷新失败，验证重试会取消待保存调整。" });
      await page.locator('[data-action="refresh"]').click();
      await patch(taskA);
      await page.clock.runFor(2000);
      assert.equal((await messages()).length, beforeCancellation, "manual refresh cancels an unsent save");
      assert.equal(await value(), "17");
      current = taskA;
      served.set(mode, current);
      await page.clock.resume();
      await page.reload();
      await page.locator("#groupChatLoading").waitFor({ state: "hidden" });
      assert.equal(await value(), "17", "reopen reads simulated persisted authoritative value");
      for (const width of [1080, 280]) {
        await page.setViewportSize({ width, height: 760 });
        if (width < 780) await page.locator("#sidebarToggle").click();
        await slider.scrollIntoViewIfNeeded();
        const geometry = await slider.evaluate(element => {
          const control = element.closest(".dispatch-limit-control");
          const main = control.previousElementSibling;
          const rect = element.getBoundingClientRect();
          return { inSidebar: !!control.closest(".sidebar"), immediatelyAfterMain: !!main?.textContent.includes("主任务"),
            visible: rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth,
            noOverflow: document.documentElement.scrollWidth <= innerWidth };
        });
        assert.deepEqual(geometry, { inSidebar: true, immediatelyAfterMain: true, visible: true, noOverflow: true });
        await slider.focus();
        await page.screenshot({ path: path.join(output, `${mode}-${width}.png`), fullPage: true });
        if (width < 780) {
          await page.keyboard.press("Escape");
          assert.equal(await slider.evaluate(element => !!element.closest("[inert]")), true);
          assert.equal(await page.locator("#sidebarToggle").evaluate(element => element === document.activeElement), true);
        }
      }
      const absent = { ...current, dispatchLimit: undefined };
      served.set(mode, absent);
      await page.reload();
      await page.locator("#groupChatLoading").waitFor({ state: "hidden" });
      assert.equal(await page.locator("#taskDispatchLimit").isDisabled(), true);
      await patch(current);
      assert.equal(await page.locator("#taskDispatchLimit").isDisabled(), false);
      assert.equal(await value(), "17");
      results.push({ mode, host: "simulated", inherited: 7, boundaries: [1, 30], middle: 17, keyMessages,
        pointerMiddle: midpoint, pointerFinal: dragged, pointerMessages: sentBeforeReload.slice(keyMessages.length), totalMessagesBeforeReload: sentBeforeReload.length,
        checks: ["native keyboard", "pointer drag", "2000ms trailing debounce", "delay reset on value change", "unsent draft survives ordinary refresh",
          "task switch and manual refresh cancel unsent saves", "same-value dedup", "incremental roster during drag", "focus/node retention", "unchanged timeline node",
          "intermediate echoes", "stale generation", "simulated failure rollback", "task switch and monotonic request sequence",
          "task B authoritative settlement with task A pending", "late task A receipt isolation",
          "simulated persisted reload", "280px drawer", "contract loading"] });
      await page.close();
    }
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(output, "results.json"), JSON.stringify({ results, errors, limitation: "No actual extension host, global setting read, disk write, scheduling or VS Code warning toast was exercised. Concurrent uncorrelated same-task refresh vs failure cannot be distinguished by the supplied contract." }, null, 2));
    console.log(JSON.stringify({ output, results, errors }, null, 2));
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
