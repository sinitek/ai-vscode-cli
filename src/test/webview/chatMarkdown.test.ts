import test = require("node:test");
import assert = require("node:assert/strict");
import * as vm from "node:vm";
import { loopPlusAcceptanceChecksFixture } from "../loopPlusAcceptFixture";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { CHAT_MARKDOWN_SCRIPT } = require("../../webview/chatMarkdown") as typeof import("../../webview/chatMarkdown");
const { getMarkedScript } = require("../../webview/markdownAssets") as typeof import("../../webview/markdownAssets");
const { getWebviewHtml } = require("../../webview/viewContent") as typeof import("../../webview/viewContent");
const { buildLoopGroupChatPanelHtml } = require("../../webview/loopGroupChatPanel") as typeof import("../../webview/loopGroupChatPanel");
const { neutralizeInlineScriptEndTags } = require("../../webview/viewContentHtml") as typeof import("../../webview/viewContentHtml");
const { getMarkdownStyles, getResponsiveMarkdownTableStyles, MARKDOWN_STYLES } = require("../../webview/viewContentStyles/markdown") as typeof import("../../webview/viewContentStyles/markdown");

function loadRenderer(): (content: string, options?: { collapseJsonTree?: boolean }) => string {
  const source = `${getMarkedScript()}
    function escapeHtml(value) {
      return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }
    ${CHAT_MARKDOWN_SCRIPT}
    renderMarkdown;
  `;
  return vm.runInNewContext(source, { TextEncoder });
}

test("shared renderer formats Markdown, code, SVG and JSON with the bundled parser", () => {
  const render = loadRenderer();
  const markdown = "## 验证结果\n\n**成功**\n\n- 任务完成\n\n| 检查 | 结果 |\n| --- | --- |\n| 构建 | 通过 |\n\n> 验证证据\n\n```ts\nconst result = true;\n```";
  const html = render(markdown);
  for (const tag of ["h2", "strong", "ul", "table", "blockquote", "pre"]) {
    assert.ok(html.includes(`<${tag}`), tag);
  }
  assert.match(html, /<div class="markdown-table-wrap"><table>/u);
  assert.match(html, /<th>检查<\/th>/u);
  assert.match(html, /<td>通过<\/td>/u);
  assert.match(render("| 左 | 右 |\n| :--- | ---: |\n| a | 1 |\n"), /<td align="right">1<\/td>/u);
  const separatedEmphasisHtml = render("**Sizing tooltip for scripts**\n\n**Inspecting tooltip conventions**");
  assert.equal((separatedEmphasisHtml.match(/<strong>/gu) || []).length, 2);
  assert.match(separatedEmphasisHtml, /<\/p>\n<p>/u);
  assert.match(html, /language-ts/u);
  assert.match(render('```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><text y="20">完成</text></svg>\n```'), /chat-image-preview/u);
  assert.match(render('{"任务":"完成","检查":[true]}'), /json-tree-host/u);
  assert.equal(render(""), "");
  assert.doesNotMatch(render('<script>alert("不执行")</script>'), /<script>/u);
  assert.doesNotMatch(render('![图片](javascript:alert(1))'), /<img/u);
  assert.match(render("```svg\n非 SVG 内容\n```"), /language-svg/u);
});

test("final answer tables fit the bubble and wrap cell content", () => {
  const styles = getResponsiveMarkdownTableStyles(".message.assistant.message-final-summary .bubble");
  assert.match(styles, /\.markdown-table-wrap \{\s*overflow: visible;/u);
  assert.match(styles, /\.markdown-table-wrap > table \{\s*width: 100%;\s*table-layout: fixed;/u);
  assert.match(styles, /\.bubble th,\s*\.message\.assistant\.message-final-summary \.bubble td \{[^}]*overflow-wrap: anywhere;/u);
  assert.ok(getWebviewHtml({ cspSource: "self" }).includes(styles));
});

test("collapses only decision JSON trees to their root object row", () => {
  const render = loadRenderer();
  const json = '{"status":"dispatch","subtasks":[{"id":"a"}]}';
  assert.match(render(json, { collapseJsonTree: true }), /class="json-tree-host" data-json-tree-open="0"/u);
  assert.match(render(json), /class="json-tree-host" data-json-tree-open="2"/u);

  const mountedDepths: number[] = [];
  function JSONFormatterStub(this: { render: () => object }, _value: unknown, openDepth: number) {
    mountedDepths.push(openDepth);
    this.render = () => ({ nodeType: 1 });
  }
  const mountSource = `${CHAT_MARKDOWN_SCRIPT}\nmountJsonTreeHosts;`;
  const mountJsonTreeHosts = vm.runInNewContext(mountSource, {
    TextEncoder,
    JSONFormatter: JSONFormatterStub,
    document: { createElement: () => ({}) },
  }) as (root: unknown) => void;
  const mountHost = (openDepth: "0" | "2") => {
    const attributes = new Map<string, string>([["data-json-tree-open", openDepth]]);
    return {
      getAttribute: (name: string) => attributes.get(name) ?? null,
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      querySelector: () => ({ textContent: json }),
      querySelectorAll: () => [],
      style: { setProperty: () => undefined },
      appendChild: () => undefined,
    };
  };
  mountJsonTreeHosts({ querySelectorAll: () => [mountHost("0"), mountHost("2")] });
  assert.deepEqual(mountedDepths, [0, 2]);
});

test("self-closing SVG animation tags with a following end tag still render as images", () => {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40">',
    '  <animate attributeName="opacity" values="0;1"/>',
    "  </animate>",
    '  <text y="20">完成</text>',
    "</svg>",
  ].join("\n");
  const render = loadRenderer();
  const html = render("```svg\n" + svg + "\n```");
  assert.match(html, /<img src="data:image\/svg\+xml,/u);
  assert.match(html, /chat-image-preview/u);
  assert.match(html, /下载 SVG/u);
  assert.doesNotMatch(html, /<pre/u);
  assert.match(render(svg), /chat-image-preview/u);
  assert.match(render("```svg\n非 SVG 内容\n```"), /language-svg/u);
});

test("standalone raw SVG bubbles render exactly like SVG fences without changing the source", () => {
  const render = loadRenderer();
  for (const svg of [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><text y="20">完成</text></svg>',
    '<svg viewBox="0 0 120 40">\n<text y="20">完成</text>\n</svg>',
    '<svg\nviewBox="0 0 120 40">\r\n<text y="20">完成</text>\r\n</svg>',
  ]) {
    const fenced = "```svg\n" + svg + "\n```";
    const expected = render(fenced);
    assert.match(expected, /chat-image-preview/u);
    assert.match(expected, /下载 SVG/u);
    assert.equal(render(svg), expected);
    assert.equal(render("\uFEFF \r\n" + svg + "\r\n "), expected);
    assert.equal(render(fenced), expected);
  }
});

test("raw SVG compatibility leaves mixed, incomplete and non-SVG bubbles unconverted", () => {
  const render = loadRenderer();
  const svg = '<svg viewBox="0 0 120 40"><text y="20">完成</text></svg>';
  for (const content of [
    "说明\n" + svg,
    svg + "\n说明",
    '<svg viewBox="0 0 120 40"><text y="20">完成</text>',
    '<svg-preview>不是 SVG</svg>',
    '<div>不是 SVG</div>',
    "```xml\n" + svg + "\n```",
    "```text\n" + svg + "\n```",
  ]) {
    const html = render(content);
    assert.doesNotMatch(html, /chat-image-preview/u, content);
    assert.doesNotMatch(html, /<svg[\s>]/iu, content);
  }
});

test("raw SVG compatibility preserves image size and entity validation", () => {
  const render = loadRenderer();
  for (const svg of [
    '<svg><!ENTITY unsafe "不执行"></svg>',
    "<svg>" + "x".repeat(256 * 1024) + "</svg>",
  ]) {
    const html = render(svg);
    assert.doesNotMatch(html, /chat-image-preview/u);
    assert.match(html, /language-svg/u);
  }
});

test("Loop+ acceptance feedback renders as a two-column review table", () => {
  const { buildLoopPlusAcceptanceFeedbackSection } = require("../../loopPlusAcceptancePlan") as typeof import("../../loopPlusAcceptancePlan");
  const render = loadRenderer();
  const checks = loopPlusAcceptanceChecksFixture({ "dispatched work": { detail: "报告已写入，含范围与验证命令" } });
  const section = buildLoopPlusAcceptanceFeedbackSection({
    subtaskTitles: ["重构规则表"],
    reviews: [{ eventId: "event-a", acceptance: "passed", reason: "报告完整，代码核对四处重复规则" }],
    checks,
  });
  assert.ok(section);
  const html = render(section.body);
  assert.match(html, /<th>审查内容<\/th>/u);
  assert.match(html, /<th>审查结果<\/th>/u);
  assert.match(html, /<p><strong>子任务：重构规则表<\/strong><\/p>\s*<p><strong>整体验收结果：✅ 通过<\/strong><\/p>\s*<p>✅ 报告完整，代码核对四处重复规则<\/p>\s*<div class="markdown-table-wrap"><table>/u);
  assert.match(html, /<td>实现完整性<\/td>\s*<td>✅ 报告已写入，含范围与验证命令<\/td>/u);
  const nonBlockingSuggestions = checks.reduce((total, check) => total
    + (check.criteria?.filter((criterion) => !criterion.passed && criterion.priority !== "high").length ?? 0), 0);
  assert.equal((html.match(/<tr>/gu) ?? []).length, 1 + checks.length + nonBlockingSuggestions);
  assert.doesNotMatch(html, /<td>(?:验收事件|整体验收结果)/u);
  assert.doesNotMatch(html, /<ul>|<li>/u);
  const pipedChecks = loopPlusAcceptanceChecksFixture({ tests: { passed: false, detail: "断言含 | 竖线" } }, 5);
  const piped = buildLoopPlusAcceptanceFeedbackSection({ checks: pipedChecks });
  assert.ok(piped);
  const pipedHtml = render(piped.body);
  const pipedSuggestions = pipedChecks.reduce((total, check) => total
    + (check.criteria?.filter((criterion) => !criterion.passed && criterion.priority !== "high").length ?? 0), 0);
  assert.equal((pipedHtml.match(/<td>/gu) ?? []).length, 2 * (pipedChecks.length + pipedSuggestions));
  assert.match(pipedHtml, /<td>测试验证<\/td>\s*<td>❌ 断言含 \| 竖线<\/td>/u);
});

test("Loop and Loop+ embed the same renderer as AI chat for initial and patched bubbles", () => {
  const shared = neutralizeInlineScriptEndTags(CHAT_MARKDOWN_SCRIPT);
  assert.ok(getWebviewHtml({ cspSource: "self" }).includes(shared));
  for (const schedulingMode of ["classic", "event_driven"] as const) {
    const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as never, {
      task: {
        id: "md-task", cli: "codex", status: "running", rootPrompt: "验证 Markdown",
        taskStoreFile: "/tmp/md-task.json", mainCommunicationFile: "/tmp/md-task/main.md",
        currentRound: 1, updatedAt: 1, canSupplement: true, canContinue: false, canStop: true,
      },
      loopPlus: schedulingMode === "event_driven" ? { ok: false, schedulingMode, activity: "invalid", phase: "invalid", error: "验证空态" } : undefined,
      rounds: [{ key: "execution-1", kind: "execution", loopRound: 1, status: "running", startedAt: 1, participants: [] }],
      chatMarkdown: "# 群聊\n\n## 补充需求\n\n**必须验证**\n\n<script>不会执行</script>",
    });
    assert.ok(html.includes(shared));
    assert.match(html, /data-markdown-source=/u);
    assert.ok(html.includes("&lt;script&gt;不会执行&lt;/script&gt;"));
    assert.ok(html.includes('mountGroupChatMarkdown(document, finishInitialRender)'));
    assert.ok(html.includes('mountGroupChatMarkdown(slot)'));
    assert.match(html, /ask-chat-bubble markdown-body" data-markdown-source=/u);
    assert.match(html, /img-src self https: http: data:/u);
    assert.ok(getMarkdownStyles(".markdown-body").includes(".markdown-body .chat-image-preview img"));
    const markdownStyles = getMarkdownStyles(".markdown-body");
    assert.match(markdownStyles, /\.markdown-body table \{[^}]*border:\s*1px solid color-mix\(in srgb, var\(--vscode-foreground\) 32%, transparent\)/u);
    assert.match(markdownStyles, /\.markdown-body th,\s*\.markdown-body td \{[^}]*border:\s*1px solid color-mix\(in srgb, var\(--vscode-foreground\) 32%, transparent\)/u);
    assert.match(MARKDOWN_STYLES, /\.message\.assistant \.bubble table \{[^}]*border:\s*1px solid color-mix\(in srgb, var\(--vscode-foreground\) 32%, transparent\)/u);
    assert.match(MARKDOWN_STYLES, /\.message\.assistant \.bubble th,\s*\.message\.assistant \.bubble td \{[^}]*border:\s*1px solid color-mix\(in srgb, var\(--vscode-foreground\) 32%, transparent\)/u);
  }
});
