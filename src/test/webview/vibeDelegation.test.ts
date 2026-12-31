import * as assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { getCliDisplayName } from "../../cli/installer";
import { CLI_LIST, type CliName } from "../../cli/types";
import { getVibeDelegationNativePermissionReason } from "../../extensionHost/vibeDelegationNativeOptions";
import { FINAL_ANSWER_TEXT_MARKER } from "../../finalAnswerProtocol";
import {
  LOOP_PLUS_DECISION_SUBTASK_LIMIT,
  LOOP_PLUS_DECISION_SUBTASK_MAX,
  LOOP_PLUS_DECISION_SUBTASK_MIN,
} from "../../loopPlusDecision";
import { inferVibeProposalGrant } from "../../vibeDelegationProtocol";
import type { VibeTurnState } from "../../vibeDelegationRuntime";
import type {
  VibeDelegationGrantInput, VibeDelegationStateMessage,
  VibeDelegationControlRequest,
} from "../../webview/vibeDelegationProtocol";
import { buildWebviewStaticHtml, neutralizeInlineScriptEndTags } from "../../webview/viewContentHtml";
import { getMarkedScript } from "../../webview/markdownAssets";
import { getWebviewStrings } from "../../webview/viewContentStrings";
import { buildWebviewRuntimeScript } from "../../webview/viewContentScript";
import { VIEW_CONTENT_SCRIPT_VIBE_DELEGATION } from "../../webview/viewContentScript/vibeDelegation";
import { WEBVIEW_STYLES } from "../../webview/viewContentStyles";
import { VIBE_DELEGATION_STYLES } from "../../webview/viewContentStyles/vibeDelegation";

const html = buildWebviewStaticHtml({
  cspSource: "vscode-resource://vibe-delegation-test",
  nonce: "vibe-delegation-test",
  i18n: getWebviewStrings(),
  cliOptions: "",
  markedScript: "",
  jsonFormatterScript: "",
  webviewStyles: VIBE_DELEGATION_STYLES,
});

test("Vibe uses the regular prompt input with no separate delegation controls", () => {
  assert.match(html, /id="sendPrompt"/);
  assert.match(html, /id="vibeDelegationManage"[^>]+hidden/);
  assert.doesNotMatch(html, /id="vibeDelegation(?:Toggle|Form|Send|Composer)"|>委派<|委派并发送/);
  assert.doesNotMatch(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /vibeDelegationListClis|vibeDelegationGetOptions/);
});

test("delegation UI attaches proposals to their source message", () => {
  assert.match(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /round\.userMessageId/);
  assert.match(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /effective\.model/);
  assert.match(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /查看提示词/);
  assert.match(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /查看结果与证据/);
  assert.match(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /停止此项/);
  assert.match(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /全部停止/);
  assert.match(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /打开子会话/);
  assert.match(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /补充提示词/);
  assert.match(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /vibeDelegationControl/);
  assert.match(VIEW_CONTENT_SCRIPT_VIBE_DELEGATION, /扩展宿主已重启，本轮授权已失效/u);
});

test("delegation styles remain theme-aware and fit narrow Webview widths", () => {
  assert.match(VIBE_DELEGATION_STYLES, /var\(--vscode-editorWidget-background\)/);
  assert.match(VIBE_DELEGATION_STYLES, /var\(--vscode-input-foreground\)/);
  assert.match(VIBE_DELEGATION_STYLES, /\.vibe-delegation-write-scope/);
  assert.match(VIBE_DELEGATION_STYLES, /var\(--vscode-input-background\)/);
  assert.match(VIBE_DELEGATION_STYLES, /overflow-wrap: anywhere/);
});

type SentPrompt = {
  type: "sendPrompt"; tabId: string; requestId: string; prompt: string; vibeDelegationGrant?: VibeDelegationGrantInput;
};

const playwrightModule = process.env.PLAYWRIGHT_MODULE;

test("generated Vibe Webview uses ordinary sends and manages tasks on the parent card", {
  skip: !playwrightModule && "set PLAYWRIGHT_MODULE to run the generated Webview in Chromium",
}, async (t) => {
  const { chromium } = require(playwrightModule!);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
  t.after(() => browser.close());
  const i18n = getWebviewStrings();
  const staticHtml = buildWebviewStaticHtml({
    cspSource: "'self'",
    nonce: "vibe-delegation-submit",
    i18n,
    cliOptions: CLI_LIST.map((cli) => `<option value="${cli}">${getCliDisplayName(cli)}</option>`).join(""),
    markedScript: getMarkedScript(),
    webviewStyles: WEBVIEW_STYLES,
  });
  const runtime = buildWebviewRuntimeScript({
    i18n,
    cliList: CLI_LIST,
    loopPlusDecisionSubtaskMaxDefault: LOOP_PLUS_DECISION_SUBTASK_MAX,
    loopPlusDecisionSubtaskMaxMin: LOOP_PLUS_DECISION_SUBTASK_MIN,
    loopPlusDecisionSubtaskMaxLimit: LOOP_PLUS_DECISION_SUBTASK_LIMIT,
    finalAnswerTextMarker: FINAL_ANSWER_TEXT_MARKER,
  });
  const tabId = "vibe-parent";

  async function openPanel(context: TestContext) {
    const page = await browser.newPage({ viewport: { width: 400, height: 760 } });
    const errors: string[] = [];
    context.after(() => page.close());
    page.on("pageerror", (error: Error) => errors.push(error.message));
    page.on("console", (message: { type(): string; text(): string }) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.addInitScript(`
      window.hostMessages = [];
      window.acquireVsCodeApi = () => ({
        getState: () => undefined, setState: () => {},
        postMessage: (message) => window.hostMessages.push(message),
      });
    `);
    await page.goto("about:blank");
    await page.setContent(`${staticHtml}${neutralizeInlineScriptEndTags(runtime)}</script></body></html>`);
    await page.waitForFunction(() => (globalThis as any).hostMessages.some((message: { type: string }) => message.type === "requestState"));

    async function deliver(data: object) {
      await page.evaluate((value: unknown) => {
        const browser = globalThis as any;
        browser.dispatchEvent(new browser.MessageEvent("message", { data: value }));
      }, data);
    }

    async function messages<M>(type: string): Promise<M[]> {
      return page.evaluate((value: string) => (globalThis as any).hostMessages.filter((message: { type: string }) => message.type === value), type);
    }

    await deliver({
      type: "state",
      payload: {
        currentCli: "codex",
        sessionState: { currentSessionId: "session", sessions: [] },
        conversationTabs: { activeTabId: tabId, tabs: [{ id: tabId, cli: "codex", sessionId: "session" }] },
        configState: { activeConfigId: "profile", configs: [{ id: "profile", name: "测试档案" }] },
        interactive: { supported: true, enabled: true },
        interactiveMode: "coding",
      },
    });
    async function submit(prompt: string) {
      await page.locator("#promptInput").fill(prompt);
      await page.locator("#sendPrompt").click();
      const prompts = await messages<SentPrompt>("sendPrompt");
      assert.equal(prompts.length, 1);
      assert.equal(prompts[0].tabId, tabId);
      assert.equal(prompts[0].prompt, prompt);
      assert.ok(prompts[0].requestId);
      assert.equal(prompts[0].vibeDelegationGrant, undefined);
      assert.deepEqual(await messages("vibeDelegationListClis"), []);
      assert.deepEqual(await messages("vibeDelegationGetOptions"), []);
      assert.deepEqual(errors, []);
      return prompts[0];
    }

    async function trackSubmission(prompt: string) {
      const submission = await submit(prompt);
      const grant = inferVibeProposalGrant(submission.prompt);
      assert.ok(grant);
      await deliver({
        type: "appendMessage", tabId,
        message: { id: submission.requestId, role: "user", content: submission.prompt, createdAt: Date.now(), merge: false },
      });
      const card = page.locator(`[data-message-id="${submission.requestId}"] .vibe-delegation-card`);
      async function publish(state: Pick<VibeDelegationStateMessage, "sequence" | "revoked" | "tasks" | "error" | "recovery" | "proposal">
        & Pick<VibeTurnState, "rejectedCalls">) {
        const message = {
          type: "vibeDelegationState", tabId, turnId: "turn", userMessageId: submission.requestId,
          sessionId: "session", grant, ...state,
        } satisfies VibeDelegationStateMessage & Pick<VibeTurnState, "rejectedCalls">;
        await deliver(message);
        assert.deepEqual(errors, []);
      }
      return { card, publish, grant, submission };
    }

    return { page, errors, deliver, messages, submit, trackSubmission };
  }

  await t.test("委派请求按目标呈现并保护用户引用、示例和内部标识", async context => {
    const { page, errors, deliver, messages } = await openPanel(context);
    await page.setViewportSize({ width: 320, height: 760 });
    const request = "[vibe_tool_calls:example-id]\n" + JSON.stringify(["grok", "pi"].map(cli => ({
      callId: "opts-" + cli, tool: "vibe_get_options", input: { cli },
    }))) + "\n[/vibe_tool_calls]";
    const append = (id: string, content: string, role = "assistant") => deliver({
      type: "appendMessage", tabId, message: { id, role, content, createdAt: Date.now(), merge: false, codexFinalAnswer: role === "assistant" },
    });
    await append("pasted", request, "user");
    await append("tool", "[final_answer]\n" + request);
    const bubble = page.locator('[data-message-id="tool"] .bubble');
    assert.equal(await bubble.locator(".vibe-request li").count(), 2);
    assert.deepEqual(await bubble.locator(".vibe-request-target").allTextContents(), ["grok", "pi"].map(v => getCliDisplayName(v as CliName)));
    assert.match(await bubble.textContent(), /查询模型与思考力度/);
    assert.doesNotMatch(await bubble.textContent(), /example-id|callId|vibe_tool_calls|opts-|任务已完成/);
    assert.equal(await bubble.locator(".assistant-message-content-final").count(), 0);
    assert.ok(await bubble.evaluate((el: { scrollWidth: number; clientWidth: number }) => el.scrollWidth <= el.clientWidth + 1));
    assert.match(await page.locator('[data-message-id="pasted"]').textContent(), /example-id/);
    await deliver({ type: "setMessages", tabId, messages: [
      { id: "tool", role: "assistant", content: request, createdAt: 100, codexFinalAnswer: true },
      { id: "history", role: "assistant", content: request, createdAt: 101 },
    ] });
    await append("quoted", "这是示例\n" + request);
    await append("invalid", "[vibe_tool_calls:bad]\n[<img src=x>]\n[/vibe_tool_calls]");
    assert.equal(await page.locator(".vibe-request").count(), 2);
    assert.match(await page.locator('[data-message-id="quoted"]').textContent(), /example-id/);
    assert.match(await page.locator('[data-message-id="invalid"]').textContent(), /格式不完整/);
    const delta = (content: string) => deliver({ type: "assistantDelta", tabId, id: "partial", content, codexFinalAnswer: true });
    await delta("[final_answer]\n" + request.slice(0, 32));
    assert.equal(await page.getByText("正在接收委派请求…").count(), 1);
    await delta(request.slice(32));
    await page.locator(".vibe-request").nth(2).waitFor({ state: "attached", timeout: 2000 });
    assert.doesNotMatch(await page.locator(".vibe-request").last().textContent(), /example-id|callId/);
    assert.deepEqual(await messages("vibeDelegationGrant"), []);
    assert.deepEqual(errors, []);
  });

  await t.test("混合正文按序显示多组委派，提示词去重，历史与流式均不执行", async context => {
    const { page, errors, deliver, messages } = await openPanel(context);
    await page.setViewportSize({ width: 320, height: 820 });
    const prompt = '上海天气与出行建议。\\n请区分实测和预报，保留括号 [ ] { } 及引号 "。<img src=x>';
    const calls = ["grok", "pi"].map(cli => ({
      callId: "run-" + cli, tool: "vibe_run", input: { cli, prompt, revision: "private-version", model: "demo/" + cli + "-model" },
    }));
    const frame = (body: string) => "[vibe_tool_calls:round-id]\n" + body + "\n[/vibe_tool_calls]";
    const first = frame(JSON.stringify(calls));
    const last = frame(JSON.stringify([{ callId: "wait-1", tool: "vibe_wait", input: { taskId: "private-task", timeoutMs: 30000 } }]));
    const content = "**上海白天阴。**\n\n[final_answer]\n" + first + "\n查询结果\n" + last + "\n结束。";
    const set = (value: string) => deliver({ type: "setMessages", tabId, messages: [
      { id: "mixed", role: "assistant", content: value, codexFinalAnswer: true, createdAt: 100 },
    ] });
    await set(content);
    const bubble = page.locator('[data-message-id="mixed"] .bubble');
    assert.equal(await bubble.locator(".vibe-request").count(), 2);
    assert.equal(await bubble.locator("strong").first().textContent({ timeout: 1500 }), "上海白天阴。");
    assert.match(await bubble.textContent(), /上海白天阴。.*委派请求.*共用提示词.*查询结果.*等待子任务结果.*30 秒.*结束。/s);
    assert.doesNotMatch(await bubble.textContent(), /round-id|callId|vibe_tool_calls|private-|final_answer/);
    assert.deepEqual(await bubble.locator('[data-vibe-request="run"] .vibe-request-model').allTextContents(), ["demo/grok-model", "demo/pi-model"]);
    assert.equal(await bubble.locator("details").count(), 1);
    await bubble.locator("summary").click();
    assert.equal(await bubble.locator("details > div").innerText(), prompt);
    assert.equal(await bubble.locator("img").count(), 0);
    assert.ok(await bubble.evaluate((el: { scrollWidth: number; clientWidth: number }) => el.scrollWidth <= el.clientWidth + 1));
    await set("前文" + frame("bad") + "中间" + frame(calls.map(c => JSON.stringify(c)).join("\n")) + "尾文");
    assert.equal(await bubble.locator(".vibe-request li").count(), 2);
    assert.match(await bubble.textContent(), /前文.*格式不完整.*中间.*委派请求.*尾文/s);
    await set(first.slice(0, first.indexOf("[/vibe_tool_calls]")) + "保留后文" + last);
    assert.match(await bubble.textContent(), /格式不完整.*保留后文.*等待子任务结果/s);
    await set("前文" + JSON.stringify(calls) + "行间" + JSON.stringify(calls[0]) + "尾文");
    assert.equal(await bubble.locator(".vibe-request").count(), 2);
    await set(JSON.stringify(calls[0]) + '{"ordinary":true}' + JSON.stringify(calls[1]));
    assert.equal(await bubble.locator(".vibe-request").count(), 2);
    assert.match(await bubble.textContent(), /ordinary/);
    await set(frame(JSON.stringify([{ ...calls[0], input: { cli: "grok", prompt: "保留 [/vibe_tool_calls] 和括号 ]" } }])));
    assert.equal(await bubble.locator(".vibe-request").count(), 1);
    assert.match(await bubble.locator("details").textContent(), /保留 .* 和括号/);
    await set("正文\n" + String.fromCharCode(96).repeat(3) + "\n" + first + "\n" + String.fromCharCode(96).repeat(3));
    assert.equal(await bubble.locator(".vibe-request").count(), 0);
    assert.match(await bubble.textContent(), /round-id/);
    assert.equal(await bubble.locator(".assistant-message-content-final").count(), 1);
    const delta = (value: string) => deliver({ type: "assistantDelta", tabId, id: "live", content: value, codexFinalAnswer: true });
    await delta("开头");
    await delta(first + "中间" + last.slice(0, 24));
    await page.locator(".vibe-request-note").waitFor({ timeout: 2500 });
    assert.equal(await page.locator(".vibe-request").count(), 1);
    await delta(last.slice(24) + "结尾");
    await page.locator(".vibe-request").nth(1).waitFor({ timeout: 2500 });
    assert.equal(await page.locator(".vibe-request-note").count(), 0);
    assert.deepEqual(await messages("vibeDelegationGrant"), []);
    assert.deepEqual(errors, []);
  });

  await t.test("提案、进度、完成卡位于所属发起请求下方，回放时不被后续等待和其他轮次带走", async context => {
    const { page, errors, deliver, messages } = await openPanel(context);
    const request = (tool: string) => "[vibe_tool_calls:demo]\n" + JSON.stringify([{
      callId: "display", tool, input: { cli: "pi", prompt: "复核天气数据" },
    }]) + "\n[/vibe_tool_calls]";
    const history = [
      { id: "origin", role: "user", content: "让 Pi 复核天气数据，先确认。" },
      { id: "options", role: "assistant", content: request("vibe_get_options") },
      { id: "return", role: "user", content: "Vibe 委派工具回传" },
      { id: "request", role: "assistant", content: "说明\n" + request("vibe_run") },
      { id: "wait", role: "assistant", content: request("vibe_wait") },
      { id: "other", role: "user", content: "另一轮" },
      { id: "other-run", role: "assistant", content: request("vibe_run") },
    ].map((m, i) => ({ ...m, createdAt: i + 1, merge: false }));
    const grant = { targets: ["pi"], maxCalls: 1, permission: "read", scope: history[0].content };
    const state = { type: "vibeDelegationState", tabId, sessionId: "session", turnId: "test-turn", userMessageId: "origin" };
    await deliver({ type: "setMessages", tabId, messages: history.slice(0, 3) });
    await deliver({ ...state, sequence: 1, proposal: { id: "p", grant, tasks: [
      { cli: "pi", prompt: "复核天气数据", callId: "run-pi" },
    ] }, tasks: [], revoked: false });
    await deliver({ type: "appendMessage", tabId, message: history[3] });
    const card = page.locator('[data-message-id="request"] .vibe-delegation-card');
    await card.waitFor({ timeout: 2000 });
    assert.equal(await card.getAttribute("data-vibe-user-message-id"), "origin");
    assert.ok(await card.evaluate((node: any) => node.getBoundingClientRect().top >=
      node.parentElement.querySelector(".vibe-request").getBoundingClientRect().bottom));
    await card.getByRole("button", { name: "本轮委派" }).click();
    assert.deepEqual(await messages("vibeDelegationGrant"), [{ type: "vibeDelegationGrant", tabId, turnId: "test-turn", proposalId: "p" }]);
    await deliver({ ...state, sequence: 2, grant, tasks: [
      { cli: "pi", prompt: "复核天气数据", taskId: "t", tabClosed: true, status: "completed", summary: "保留结论" },
    ], revoked: true });
    await deliver({ type: "setMessages", tabId, messages: history });
    assert.equal(await page.locator(".vibe-delegation-card").count(), 1);
    assert.match(await card.textContent(), /已完成.*保留结论/s);
    assert.doesNotMatch(await card.textContent(), /本轮待确认委派|打开子会话|关闭子会话/);
    assert.deepEqual(errors, []);
  });

  await t.test("普通发送保留多行委派请求，空闲输入区不留按钮或占位", async context => {
    const { page, submit, deliver, messages } = await openPanel(context);
    for (const width of [320, 640]) {
      await page.setViewportSize({ width, height: 760 });
      assert.equal(await page.getByRole("button", { name: "委派", exact: true }).count(), 0);
      assert.equal(await page.locator("#vibeDelegationManage").isVisible(), false);
      assert.equal(await page.locator("#promptInput").isVisible(), true);
      assert.equal(await page.locator("#sendPrompt").isVisible(), true);
      const space = await page.evaluate(`(() => {
        const input = document.querySelector(".input-box");
        const footer = document.querySelector(".input-footer");
        const siblings = [...input.parentElement.children];
        return siblings.slice(siblings.indexOf(input) + 1, siblings.indexOf(footer))
          .filter(el => el.getClientRects().length).map(el => el.id);
      })()`);
      assert.deepEqual(space, []);
    }
    await deliver({ type: "vibeDelegationOptions", tabId, requestId: "stale", cli: "grok" });
    const sent = await submit("让 Grok 和 Pi 同时查询上海天气。\n比较两份结果。");
    assert.deepEqual(inferVibeProposalGrant(sent.prompt)?.targets, ["grok", "pi"]);
    assert.deepEqual(await messages("vibeDelegationGrant"), []);
  });

  await t.test("binds each explicitly entered write scope to its proposed call ID", async (context) => {
    const panel = await openPanel(context);
    const { card, publish, grant } = await panel.trackSubmission("选择两个模型修改两个目录。");
    await publish({
      sequence: 1,
      revoked: false,
      tasks: [],
      proposal: {
        id: "proposal-write-scopes",
        grant,
        tasks: [
          { callId: "call-dsh", cli: "dsh", revision: "dsh-r1", prompt: "检查第一目录。" },
          { callId: "call-claude", cli: "claude", revision: "claude-r2", prompt: "检查第二目录。" },
        ],
      },
    });

    const first = card.locator('[data-vibe-write-scope="call-dsh"]');
    const second = card.locator('[data-vibe-write-scope="call-claude"]');
    await card.getByRole("button", { name: "本轮委派" }).click();
    assert.deepEqual(await panel.messages("vibeDelegationGrant"), []);
    await first.fill("src/one\nsrc/shared");
    await second.fill("packages/worker");
    await card.getByRole("button", { name: "本轮委派" }).click();
    assert.deepEqual(await panel.messages("vibeDelegationGrant"), [{
      type: "vibeDelegationGrant", tabId, turnId: "turn", proposalId: "proposal-write-scopes",
      writeScopes: { "call-dsh": ["src/one", "src/shared"], "call-claude": ["packages/worker"] },
    }]);
    assert.deepEqual(panel.errors, []);
  });

  await t.test("keeps read-only proposal approval unchanged", async (context) => {
    const panel = await openPanel(context);
    const { card, publish, grant } = await panel.trackSubmission("请让 DSH 先给我看方案，确认后只读检查。");
    await publish({
      sequence: 1,
      revoked: false,
      tasks: [],
      proposal: {
        id: "proposal-read-only",
        grant,
        tasks: [{ callId: "call-read", cli: "dsh", revision: "dsh-active", prompt: "只读检查。" }],
      },
    });
    assert.equal(await card.locator("[data-vibe-write-scope]").count(), 0);
    await card.getByRole("button", { name: "本轮委派" }).click();
    assert.deepEqual(await panel.messages("vibeDelegationGrant"), [{
      type: "vibeDelegationGrant", tabId, turnId: "turn", proposalId: "proposal-read-only",
    }]);
    assert.deepEqual(panel.errors, []);
  });

  await t.test("keeps the existing parent-level permission error for a named grant", async (context) => {
    const panel = await openPanel(context);
    const { card, publish } = await panel.trackSubmission("请让 Kimi Code 只读核对。");
    const reason = "无法确认当前工作区允许的文件写入范围。";
    await publish({
      sequence: 1, revoked: true, tasks: [],
      error: { code: "PERMISSION_UNAVAILABLE", message: reason },
    });
    assert.equal(await card.getByRole("status").textContent(),
      `${getCliDisplayName("kimi-code")} · 发送前被拒绝 · ${reason}（PERMISSION_UNAVAILABLE）`);
    assert.equal(await card.locator(".vibe-delegation-task").count(), 0);
    assert.equal(await card.getByRole("button").count(), 0);
    assert.doesNotMatch(await card.textContent(), /排队中|运行中|已完成|本轮委派已取消/);
  });

  await t.test("keeps other auto-assigned tasks and their controls when a target is rejected before sending", async (context) => {
    const panel = await openPanel(context);
    const { card, publish } = await panel.trackSubmission("选择四个模型只读复核。");
    const queued = { taskId: "open", cli: "opencode", prompt: "检查测试。", childTabId: "released-child" } as const;
    const siblings: VibeDelegationStateMessage["tasks"] = [
      { taskId: "dsh", cli: "dsh", prompt: "检查源代码。", status: "running", startedAt: 1,
        effective: { model: "fixture/dsh", thinkingMode: "low" }, childTabId: "running-child",
        availableControls: ["reprompt", "stop"] },
      { taskId: "codex", cli: "codex", prompt: "核对文档。", status: "completed", startedAt: 1, finishedAt: 10,
        summary: "文档已核对。", evidence: ["README.md"], sessionId: "completed-session" },
    ];
    await publish({ sequence: 1, revoked: false, tasks: [...siblings, { ...queued, status: "queued" }] });
    const task = (cli: CliName) => card.locator(".vibe-delegation-task").filter({ hasText: getCliDisplayName(cli) });
    const openCode = task("opencode");
    assert.equal(await openCode.locator(".vibe-delegation-status").textContent(), "排队中");
    await task("codex").getByText("查看结果与证据").click();
    assert.match(await task("codex").innerText(), /文档已核对。.*证据.*README.md/s);
    assert.doesNotMatch(await task("codex").innerText(), /"summary"|"unresolved"/);

    // The managed endpoint refusal passes through child validationFailure before becoming task.error.
    const reason = "目标 CLI 当前无法强制执行本次委派所需的读写权限。";
    const tasks: VibeDelegationStateMessage["tasks"] = [...siblings, {
      ...queued, status: "failed", finishedAt: 11,
      error: { code: "PERMISSION_UNAVAILABLE", message: reason },
    }];
    await publish({ sequence: 2, revoked: false, tasks });
    assert.equal(await openCode.locator(".vibe-delegation-status").textContent(), "发送前被拒绝");
    assert.equal(await openCode.getByRole("status").textContent(), `${reason}（PERMISSION_UNAVAILABLE）`);
    assert.equal(await openCode.getByRole("button").count(), 0);
    assert.doesNotMatch(await openCode.textContent(), /实际模型|耗时|运行中|已完成|已停止/);

    const rejectedCalls = (["kimi-code", "zcode", "pi"] as const).map(cli => ({
      callId: `review-${cli}`, cli,
      error: { code: "PERMISSION_UNAVAILABLE", message: getVibeDelegationNativePermissionReason(cli) },
    }));
    const rejected = card.locator("[data-vibe-rejected-call]");
    for (let count = 1; count <= rejectedCalls.length; count++) {
      await publish({ sequence: count + 2, revoked: false, tasks, rejectedCalls: rejectedCalls.slice(0, count) });
      assert.equal(await rejected.count(), count);
      assert.equal(await task("dsh").locator(".vibe-delegation-status").textContent(), "运行中");
      assert.equal(await task("dsh").getByRole("button", { name: "停止此项" }).isEnabled(), true);
      assert.equal(await card.getByRole("button", { name: "全部停止" }).isEnabled(), true);
      assert.equal(await task("codex").locator(".vibe-delegation-status").textContent(), "已完成");
      const result = task("codex").locator("details[open] pre");
      assert.equal(await result.isVisible(), true);
      assert.match(await result.textContent(), /文档已核对。.*README\.md/s);
    }
    for (const { callId, cli, error } of rejectedCalls) {
      const row = card.locator(`[data-vibe-rejected-call="${callId}"]`);
      assert.equal(await row.locator("strong").textContent(), getCliDisplayName(cli));
      assert.equal(await row.locator(".vibe-delegation-status").textContent(), "登记前被拒绝");
      assert.equal(await row.getByRole("status").textContent(), `${error.message}（${error.code}）`);
      assert.equal(await row.locator("button, details").count(), 0);
    }
    assert.deepEqual(await card.locator(".vibe-delegation-task").locator("button").allTextContents(),
      ["停止此项", "发送补充", "打开子会话"]);
    await task("codex").getByRole("button", { name: "打开子会话" }).click();
    assert.deepEqual(await panel.messages("vibeDelegationOpenTask"), [
      { type: "vibeDelegationOpenTask", tabId, turnId: "turn", taskId: "codex" },
    ]);

    const terminal = {
      sequence: 7, revoked: true, rejectedCalls,
      tasks: tasks.map(item => item.taskId === "dsh"
        ? { ...item, status: "completed" as const, finishedAt: 12, summary: "源代码已检查。" } : item),
    };
    await publish(terminal);
    const firstRow = await rejected.first().elementHandle();
    assert.ok(firstRow);
    await publish(terminal);
    await publish({ sequence: 3, revoked: false, tasks, rejectedCalls: rejectedCalls.slice(0, 1) });
    assert.equal(await rejected.first().evaluate((element: unknown, previous: unknown) => element === previous, firstRow), true);
    assert.equal(await rejected.count(), rejectedCalls.length);
    assert.equal(await task("dsh").locator(".vibe-delegation-status").textContent(), "已完成");
    assert.equal(await task("codex").locator("details[open] pre").isVisible(), true);
    assert.equal(await card.getByRole("button", { name: /停止/ }).count(), 0);
    assert.doesNotMatch(await card.textContent(), /本轮委派已取消|等待分工/);
  });

  await t.test("anchors inferred refusals to their own user message without decorating ordinary turns", async (context) => {
    const { page, errors, deliver } = await openPanel(context);
    const appendUser = (id: string, content: string) => deliver({
      type: "appendMessage", tabId, message: { id, role: "user", content, createdAt: Date.now(), merge: false },
    });
    const base = { type: "vibeDelegationState", tabId, sessionId: "session", sequence: 1, revoked: false, tasks: [] } as const;
    await appendUser("ordinary-message", "解释一下这段代码。");
    await deliver({ ...base, turnId: "ordinary", userMessageId: "ordinary-message", revoked: true });
    assert.equal(await page.locator(".vibe-delegation-card").count(), 0);

    const refusal = {
      ...base, turnId: "inferred", userMessageId: "delegate-message",
      rejectedCalls: [{ callId: "review", cli: "pi", error: { code: "TARGET_UNAVAILABLE", message: "无法读取档案。" } }],
    };
    await deliver(refusal);
    assert.equal(await page.locator(".vibe-delegation-card").count(), 0);
    await appendUser("delegate-message", "请委派 Pi 检查档案。");
    const card = page.locator('[data-message-id="delegate-message"] .vibe-delegation-card');
    assert.equal(await card.count(), 1);
    assert.equal(await card.locator("[data-vibe-rejected-call]").count(), 1);
    assert.equal(await card.locator("[data-vibe-rejected-call] .vibe-delegation-error").textContent(),
      "无法读取档案。（TARGET_UNAVAILABLE）");
    assert.equal(await card.getByRole("button").count(), 0);

    await appendUser("later-message", "请委派 ZCode 检查测试。");
    await deliver({
      ...base, turnId: "later", userMessageId: "later-message",
      rejectedCalls: [{ callId: "review", cli: "zcode", error: { code: "INVALID_OPTION", message: "所选力度不可用。" } }],
    });
    await deliver({ ...refusal, sequence: 2, revoked: true });
    await deliver({
      ...refusal, sequence: 3, userMessageId: "ordinary-message",
      rejectedCalls: [{ callId: "other-turn", cli: "codex", error: { code: "STALE_OPTIONS", message: "另一回合的档案已变化。" } }],
    });
    assert.equal(await page.locator("#vibeDelegationUnanchored .vibe-delegation-card").count(), 0);
    assert.equal(await page.locator('[data-message-id="ordinary-message"] .vibe-delegation-card').count(), 0);
    assert.equal(await card.locator("[data-vibe-rejected-call]").count(), 1);
    assert.equal(await card.locator("li strong").textContent(), getCliDisplayName("pi"));
    const later = page.locator('[data-message-id="later-message"] .vibe-delegation-card');
    assert.equal(await later.locator("li strong").textContent(), getCliDisplayName("zcode"));
    assert.doesNotMatch(await card.textContent(), /本轮委派已取消|等待分工/);
    assert.deepEqual(errors, []);
  });

  await t.test("renders restart recovery as unknown without restoring authorization or stop controls", async (context) => {
    const panel = await openPanel(context);
    const { card, publish, submission } = await panel.trackSubmission("选择三个模型只读检查。");
    await publish({
      sequence: 4,
      revoked: true,
      recovery: "restarted",
      tasks: [
        { taskId: "running-task", cli: "dsh", prompt: "核对运行中的改动。", status: "unknown",
          startedAt: 10, childTabId: "verified-child", sessionId: "verified-session",
          error: { code: "RESTART_STATE_UNKNOWN", message: "扩展宿主重启后无法确认此任务是否结束，请在子会话中核对。" } },
        { taskId: "completed-task", cli: "codex", prompt: "核对已完成文档。", status: "completed",
          startedAt: 1, finishedAt: 5, summary: "检查已完成。" },
        { taskId: "cancelled-task", cli: "pi", prompt: "核对已取消任务。", status: "cancelled",
          finishedAt: 8 },
      ],
    });
    await publish({
      sequence: 4,
      revoked: true,
      recovery: "restarted",
      tasks: [
        { taskId: "running-task", cli: "dsh", prompt: "核对运行中的改动。", status: "unknown",
          startedAt: 10, childTabId: "verified-child", sessionId: "verified-session",
          error: { code: "RESTART_STATE_UNKNOWN", message: "扩展宿主重启后无法确认此任务是否结束，请在子会话中核对。" } },
        { taskId: "completed-task", cli: "codex", prompt: "核对已完成文档。", status: "completed",
          startedAt: 1, finishedAt: 5, summary: "检查已完成。" },
        { taskId: "cancelled-task", cli: "pi", prompt: "核对已取消任务。", status: "cancelled",
          finishedAt: 8 },
      ],
    });
    assert.equal(await panel.page.locator('[data-message-id="' + submission.requestId + '"] .vibe-delegation-card').count(), 1);
    assert.match(await card.textContent(), /扩展宿主已重启，本轮授权已失效。未完成任务的状态需要核对，不会自动重发。/u);
    const unknown = card.locator(".vibe-delegation-task").filter({ hasText: "DSH" });
    assert.equal(await unknown.locator(".vibe-delegation-status").textContent(), "状态未知");
    assert.equal(await unknown.getByRole("button", { name: "打开子会话" }).count(), 0);
    assert.equal(await unknown.getByRole("button", { name: "停止此项" }).count(), 0);
    assert.equal(await card.getByRole("button", { name: "全部停止" }).count(), 0);
    assert.equal(await card.getByRole("button", { name: "本轮委派" }).count(), 0);
    assert.equal(await card.getByRole("button", { name: "取消" }).count(), 0);
    assert.equal(await card.locator(".vibe-delegation-task").filter({ hasText: "Codex" })
      .locator(".vibe-delegation-status").textContent(), "已完成");
    assert.equal(await card.locator(".vibe-delegation-task").filter({ hasText: getCliDisplayName("pi") })
      .locator(".vibe-delegation-status").textContent(), "已停止");
  });

  await t.test("binds child management actions and star tabs to host-owned task identity", async (context) => {
    const panel = await openPanel(context);
    await panel.submit("请让 DSH 只读检查测试。");
    const childTabId = "host-bound-vibe-child";
    const childSessionId = "host-child-session";
    await panel.deliver({
      type: "state",
      payload: {
        currentCli: "codex",
        sessionState: { currentSessionId: "session", sessions: [] },
        conversationTabs: { activeTabId: tabId, tabs: [
          { id: tabId, cli: "codex", sessionId: "session" },
          { id: childTabId, cli: "dsh", sessionId: childSessionId, vibeDelegationChild: true },
          { id: "ordinary-dsh-tab", cli: "dsh", sessionId: "other-session" },
        ] },
        interactive: { supported: true, enabled: true },
        interactiveMode: "coding",
      },
    });
    await panel.deliver({
      type: "appendMessage", tabId,
      message: { id: "managed-parent-message", role: "user", content: "检查本次改动。", createdAt: Date.now(), merge: false },
    });
    const card = panel.page.locator('[data-message-id="managed-parent-message"] .vibe-delegation-card');
    await panel.deliver({
      type: "vibeDelegationState", tabId, turnId: "managed-turn", userMessageId: "managed-parent-message",
      sessionId: "session", sequence: 1, revoked: false, tasks: [
        { taskId: "managed-task", cli: "dsh", prompt: "检查测试。", status: "running",
          childTabId, sessionId: childSessionId, startedAt: 1, availableControls: ["reprompt", "stop", "close"] },
      ],
    });
    const tab = panel.page.locator('[data-conversation-tab-id="' + childTabId + '"]');
    assert.match(await tab.getAttribute("aria-label"), /^⭐️ /u);
    assert.doesNotMatch(await panel.page.locator('[data-conversation-tab-id="ordinary-dsh-tab"]').getAttribute("aria-label"), /⭐️/u);
    const task = card.locator('[data-vibe-task-id="managed-task"]');
    const openChild = task.getByRole("button", { name: "打开子会话" });
    assert.equal(await openChild.isEnabled(), true, "a running task with its host-bound child tab remains openable");
    await openChild.click();
    assert.deepEqual(await panel.messages("vibeDelegationOpenTask"), [
      { type: "vibeDelegationOpenTask", tabId, turnId: "managed-turn", taskId: "managed-task" },
    ]);

    // Follow the real host sequence. Opening the child activates its starred tab,
    // then returning to the parent remounts the same original message card.
    await panel.deliver({
      type: "state",
      payload: {
        currentCli: "dsh",
        sessionState: { currentSessionId: childSessionId, sessions: [] },
        conversationTabs: { activeTabId: childTabId, tabs: [
          { id: tabId, cli: "codex", sessionId: "session" },
          { id: childTabId, cli: "dsh", sessionId: childSessionId, vibeDelegationChild: true },
          { id: "ordinary-dsh-tab", cli: "dsh", sessionId: "other-session" },
        ] },
        interactive: { supported: true, enabled: true },
        interactiveMode: "coding",
      },
    });
    assert.equal(await card.count(), 0, "the parent card is not mounted while its child tab is active");
    await panel.deliver({
      type: "state",
      payload: {
        currentCli: "codex",
        sessionState: { currentSessionId: "session", sessions: [] },
        conversationTabs: { activeTabId: tabId, tabs: [
          { id: tabId, cli: "codex", sessionId: "session" },
          { id: childTabId, cli: "dsh", sessionId: childSessionId, vibeDelegationChild: true },
          { id: "ordinary-dsh-tab", cli: "dsh", sessionId: "other-session" },
        ] },
        interactive: { supported: true, enabled: true },
        interactiveMode: "coding",
      },
    });
    await card.waitFor();
    assert.equal(await panel.page.locator("#vibeDelegationManage").isVisible(), true);
    await panel.page.locator("#vibeDelegationManage").click();
    assert.equal(await card.evaluate((element: unknown) => element === (globalThis as any).document.activeElement), true);

    await panel.deliver({
      type: "state",
      payload: {
        currentCli: "codex",
        sessionState: { currentSessionId: "session", sessions: [] },
        conversationTabs: { activeTabId: tabId, tabs: [
          { id: tabId, cli: "codex", sessionId: "session" },
          { id: childTabId, cli: "dsh", sessionId: childSessionId, vibeDelegationChild: true },
          { id: "ordinary-dsh-tab", cli: "dsh", sessionId: "other-session" },
        ] },
        interactive: { supported: true, enabled: true },
        interactiveMode: "coding",
      },
    });
    assert.equal(await card.evaluate((element: unknown) => element === (globalThis as any).document.activeElement), true,
      "a parent panel-state refresh keeps management focus on the original card");

    // A host snapshot can redraw the card after the user moves focus to it.
    // The same card must retain focus instead of forcing focus to the tab bar.
    await panel.deliver({
      type: "vibeDelegationState", tabId, turnId: "managed-turn", userMessageId: "managed-parent-message",
      sessionId: "session", sequence: 2, revoked: false, tasks: [
        { taskId: "managed-task", cli: "dsh", prompt: "检查测试。", status: "running",
          childTabId, sessionId: childSessionId, startedAt: 1, availableControls: ["reprompt", "stop", "close"] },
      ],
    });
    assert.equal(await card.evaluate((element: unknown) => element === (globalThis as any).document.activeElement), true,
      "a parent-card redraw keeps management focus on the original card");

    await task.getByText("补充提示词").click();
    const input = task.locator('[data-vibe-reprompt="managed-task"]');
    await input.fill("补充核对测试覆盖和失败路径。");
    const repromptPending = panel.page.waitForFunction(() =>
      (globalThis as any).hostMessages.some((message: any) =>
        message.type === "vibeDelegationControl" && message.action === "reprompt"));
    await task.getByRole("button", { name: "发送补充" }).click();
    await repromptPending;
    const reprompt = (await panel.messages<any>("vibeDelegationControl"))[0];
    assert.deepEqual(reprompt, {
      type: "vibeDelegationControl", tabId, turnId: "managed-turn", taskId: "managed-task",
      requestId: reprompt.requestId, action: "reprompt", prompt: "补充核对测试覆盖和失败路径。",
    });
    const { type: _requestType, ...acceptedReprompt } = reprompt;
    await panel.deliver({ type: "vibeDelegationControlResult", ...acceptedReprompt });
    assert.equal(await task.locator('[data-vibe-reprompt]').inputValue(), "");
    assert.equal((await panel.messages("sendPrompt")).length, 1);

    await task.getByRole("button", { name: "关闭子会话" }).click();
    const close = (await panel.messages<any>("vibeDelegationControl")).find((message) => message.action === "close");
    assert.equal(close?.taskId, "managed-task");
    assert.equal(close?.turnId, "managed-turn");
    await panel.deliver({
      type: "vibeDelegationControlResult", tabId, turnId: "managed-turn", taskId: "managed-task",
      requestId: close.requestId, action: "close",
      result: { ok: false, taskId: "managed-task", action: "close", code: "CONTROL_UNAVAILABLE" },
    });
    assert.match(await task.textContent(), /子任务的当前状态不允许此操作。/u);

    await task.getByRole("button", { name: "停止此项" }).click();
    const stop = (await panel.messages<any>("vibeDelegationControl")).find((message) => message.action === "stop");
    assert.equal(stop?.taskId, "managed-task");
    assert.equal(stop?.turnId, "managed-turn");
    assert.deepEqual(await panel.messages("vibeDelegationCancel"), []);

    await panel.deliver({
      type: "vibeDelegationState", tabId, turnId: "managed-turn", userMessageId: "managed-parent-message",
      sessionId: "session", sequence: 3, revoked: true, recovery: "restarted", tasks: [
        { taskId: "managed-task", cli: "dsh", prompt: "检查测试。", status: "unknown" },
      ],
    });
    assert.equal(await card.locator('[data-vibe-reprompt]').count(), 0);
    assert.equal(await card.getByRole("button", { name: "关闭子会话" }).count(), 0);
    assert.equal(await card.getByRole("button", { name: "停止此项" }).count(), 0);
    assert.deepEqual(panel.errors, []);
  });

  await t.test("closes a cancelled child from its original card only with a live host close grant", async (context) => {
    const panel = await openPanel(context);
    const { card, publish } = await panel.trackSubmission("选择一个模型只读检查。");
    const childTab = { id: "cancelled-child", cli: "dsh", sessionId: "child-session", vibeDelegationChild: true };
    const siblingTab = { id: "unrelated-child", cli: "dsh", sessionId: "other-session", vibeDelegationChild: true };
    const task = {
      taskId: "cancelled-task", cli: "dsh", prompt: "检查测试。", status: "cancelled",
      childTabId: childTab.id, sessionId: childTab.sessionId,
    } as const;
    const permittedTask = { ...task, availableControls: ["close"] } satisfies VibeDelegationStateMessage["tasks"][number];
    const close = card.getByRole("button", { name: "关闭子会话" });
    const requests = () => panel.messages<VibeDelegationControlRequest>("vibeDelegationControl");

    async function showChildTab(child?: typeof childTab) {
      await panel.deliver({
        type: "state",
        payload: {
          currentCli: "codex",
          sessionState: { currentSessionId: "session", sessions: [] },
          conversationTabs: { activeTabId: tabId, tabs: [
            { id: tabId, cli: "codex", sessionId: "session" },
            ...(child ? [child] : []),
            siblingTab,
          ] },
          interactive: { supported: true, enabled: true },
          interactiveMode: "coding",
        },
      });
    }

    await showChildTab(childTab);
    await publish({ sequence: 1, revoked: true, tasks: [{ ...task, availableControls: [] }] });
    assert.equal(await close.count(), 0, "an empty control list leaves the original card read-only");
    await publish({ sequence: 2, revoked: true, recovery: "restarted", tasks: [permittedTask] });
    assert.equal(await close.count(), 0, "a recovery snapshot cannot grant close");

    await showChildTab({ ...childTab, sessionId: "different-session" });
    await publish({ sequence: 3, revoked: true, tasks: [permittedTask] });
    assert.equal(await close.count(), 0, "a child tab bound to another session cannot be closed");
    await showChildTab({ ...childTab, vibeDelegationChild: false });
    assert.equal(await close.count(), 0, "a regular tab cannot be closed by a delegation card");
    await showChildTab();
    assert.equal(await close.count(), 0, "a missing child tab cannot be closed");
    await showChildTab(childTab);

    assert.equal(await close.isEnabled(), true);
    assert.equal(await card.count(), 1);
    assert.equal(await card.locator(".vibe-delegation-status").textContent(), "已停止");
    assert.equal(await card.getByRole("button", { name: "停止此项" }).count(), 0);
    assert.equal(await card.getByRole("button", { name: "全部停止" }).count(), 0);
    assert.equal(await card.locator("[data-vibe-reprompt]").count(), 0);
    assert.deepEqual(await requests(), []);

    await close.click();
    const [request] = await requests();
    assert.ok(request?.requestId);
    assert.deepEqual(await requests(), [{
      type: "vibeDelegationControl", action: "close", tabId, turnId: "turn", taskId: task.taskId,
      requestId: request.requestId,
    }]);
    assert.equal(await close.isEnabled(), false);
    await panel.deliver({
      ...request, type: "vibeDelegationControlResult",
      result: { ok: true, taskId: task.taskId, action: "close", status: "accepted" },
    });
    await publish({ sequence: 4, revoked: true, tasks: [permittedTask] });
    assert.equal(await close.count(), 0, "accepted close cannot reappear while tab removal is pending");
    await panel.deliver({ type: "conversationTabClosed", tabId: childTab.id, activeTabId: tabId });
    assert.equal(await panel.page.locator('[data-conversation-tab-id="' + childTab.id + '"]').count(), 0);
    assert.equal(await panel.page.locator('[data-conversation-tab-id="' + siblingTab.id + '"]').count(), 1);
    assert.equal(await card.count(), 1);
    assert.match(await card.textContent(), /已停止/u);
    assert.equal(await close.count(), 0);
    assert.deepEqual(await requests(), [request]);
    assert.deepEqual(await panel.messages("closeConversationTab"), []);
    assert.deepEqual(await panel.messages("vibeDelegationCancel"), []);
    assert.equal((await panel.messages("sendPrompt")).length, 1);
    assert.deepEqual(panel.errors, []);
  });

  await t.test("restores an explicitly retriable close after a release failure without replaying the old request", async (context) => {
    const panel = await openPanel(context);
    const { card, publish } = await panel.trackSubmission("选择一个模型只读检查。");
    const childTabId = "retryable-close-child";
    const childSessionId = "retryable-close-session";
    const close = card.getByRole("button", { name: "关闭子会话" });

    await panel.deliver({
      type: "state",
      payload: {
        currentCli: "codex",
        sessionState: { currentSessionId: "session", sessions: [] },
        conversationTabs: { activeTabId: tabId, tabs: [
          { id: tabId, cli: "codex", sessionId: "session" },
          { id: childTabId, cli: "dsh", sessionId: childSessionId, vibeDelegationChild: true },
        ] },
        interactive: { supported: true, enabled: true },
        interactiveMode: "coding",
      },
    });
    const task: VibeDelegationStateMessage["tasks"][number] = {
      taskId: "retryable-close-task", cli: "dsh", prompt: "检查释放失败后的重试。", status: "running",
      childTabId, sessionId: childSessionId, startedAt: 1, availableControls: ["close"],
    };
    await publish({ sequence: 1, revoked: false, tasks: [task] });
    await close.click();
    const requests = () => panel.messages<VibeDelegationControlRequest>("vibeDelegationControl");
    const [firstRequest] = await requests();
    assert.ok(firstRequest?.requestId);
    assert.equal(firstRequest.action, "close");

    await publish({
      sequence: 2,
      revoked: false,
      tasks: [{ ...task, status: "cancelled", finishedAt: 2, availableControls: [] }],
    });
    await panel.deliver({
      type: "vibeDelegationControlResult", tabId, turnId: "turn", taskId: task.taskId,
      requestId: firstRequest.requestId, action: "close",
      result: { ok: false, taskId: task.taskId, action: "close", code: "CONTROL_UNAVAILABLE" },
    });
    assert.equal(await close.count(), 0, "the failed release cannot create close permission");
    assert.match(await card.textContent(), /子任务的当前状态不允许此操作。/u);
    assert.deepEqual(await requests(), [firstRequest], "a state update and failure reply do not automatically retry");

    await publish({
      sequence: 3,
      revoked: false,
      tasks: [{ ...task, status: "cancelled", finishedAt: 2, availableControls: ["close"] }],
    });
    assert.equal(await close.isEnabled(), true, "only the newer live host projection restores the close action");
    assert.deepEqual(await requests(), [firstRequest]);
    await close.click();
    const [first, second] = await requests();
    assert.notEqual(second.requestId, first.requestId);
    assert.deepEqual(second, {
      type: "vibeDelegationControl", action: "close", tabId, turnId: "turn", taskId: task.taskId,
      requestId: second.requestId,
    });

    await panel.deliver({
      type: "vibeDelegationControlResult", tabId, turnId: "turn", taskId: task.taskId,
      requestId: first.requestId, action: "close",
      result: { ok: false, taskId: task.taskId, action: "close", code: "CONTROL_UNAVAILABLE" },
    });
    assert.equal(await close.isEnabled(), false, "a stale result cannot settle the newer close request");
    assert.match(await card.textContent(), /正在处理子任务操作/u);
    assert.deepEqual(await requests(), [firstRequest, second]);
    await panel.deliver({
      type: "vibeDelegationControlResult", tabId, turnId: "turn", taskId: task.taskId,
      requestId: second.requestId, action: "close",
      result: { ok: true, taskId: task.taskId, action: "close", status: "accepted" },
    });
    assert.equal(await close.count(), 0);
    assert.deepEqual(panel.errors, []);
  });
});
