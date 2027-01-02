import { assertBottomArrowClickCollapsesCurrentBubble } from "./groupChatDisclosureHarness";
import test = require("node:test");
import assert = require("node:assert/strict");
import * as vm from "node:vm";

import { buildLoopPlusFinishEventId, createLoopPlusScheduler } from "../../loopPlusScheduler";
import { CLONE_REVIEW_EVENT_MAX } from "../../loopplusclonereview";
import { projectLoopPlusPanel } from "../../loopPlusPanelProjection";
import { buildLoopMainSubChatTranscriptFile } from "../../loopGroupChat";
import { buildLoopGroupChatAcceptanceMetadata } from "../../loopGroupChatAcceptance";
import type { LoopTaskRecord } from "../../loopTaskStore";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const {
  buildLoopGroupChatPanelHtml: buildLoopGroupChatPanelHtmlImpl,
  buildLoopGroupChatPanelContentPatch,
  LoopGroupChatPanel,
} = require("../../webview/loopGroupChatPanel") as typeof import("../../webview/loopGroupChatPanel");
const {
  buildLoopGroupChatPanelTitle,
  getStrings,
} = require("../../webview/loopGroupChatPanelRenderer") as typeof import("../../webview/loopGroupChatPanelRenderer");
function buildLoopGroupChatPanelHtml(
  webview: Parameters<typeof buildLoopGroupChatPanelHtmlImpl>[0],
  state: Parameters<typeof buildLoopGroupChatPanelHtmlImpl>[1],
  askThread?: unknown,
): string {
  return buildLoopGroupChatPanelHtmlImpl(webview, state, askThread as never);
}

test("renders the Loop task prompt before submitted supplemental requirements", () => {
  const html = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    {
      task: {
        id: "task-1",
        cli: "codex",
        status: "running",
        rootPrompt: "完成任务",
        taskStoreFile: "/tmp/loop-tasks.json",
        mainCommunicationFile: "/tmp/main-task.md",
        currentRound: 2,
        updatedAt: Date.now(),
        canSupplement: true,
        canContinue: false,
        canStop: true,
      },
      rounds: [{
        key: "execution-2",
        kind: "execution",
        loopRound: 2,
        status: "running",
        startedAt: Date.now(),
        participants: [],
      }],
      chatMarkdown: [
        "# Loop 主从群聊记录",
        "",
        "## 补充需求",
        "- 时间：2026-07-10T08:00:00.000Z",
        "- 主任务轮次：2",
        "请补充提交失败场景。",
      ].join("\n"),
    },
  );

  assert.match(html, /data-action="supplementTask"[^>]*>补充需求<\/button>/u);
  assert.match(html, /data-action="askMainModel"[^>]*>我要提问<\/button>/u);
  assert.doesNotMatch(html, /data-action="acceptancePlan"/u);
  assert.ok(html.indexOf('data-action="supplementTask"') < html.indexOf('data-action="askMainModel"'));
  assert.match(html, /class="message user-message no-avatar"/u);
  assert.match(html, /\.message\.user-message \.bubble \{[^}]*border-color: var\(--vscode-charts-green/u);
  assert.match(html, /<span class="speaker">我<\/span>/u);
  assert.match(html, /<span class="speaker">我<\/span>\s*<time class="tag" datetime="2026-07-10T08:00:00.000Z">[^<]+<\/time>/u);
  assert.match(html, /<div class="message-text markdown-body" data-markdown-source="完成任务">完成任务<\/div>/u);
  assert.match(html, /<div class="message-text markdown-body" data-markdown-source="请补充提交失败场景。">请补充提交失败场景。<\/div>/u);
  assert.doesNotMatch(html, /copy-chat-bubble|复制消息/u);
  assert.match(html, /loopGroupChatChat:copyText/u);
  assert.ok(
    html.indexOf('data-markdown-source="完成任务">完成任务</div>')
      < html.indexOf('data-markdown-source="请补充提交失败场景。">请补充提交失败场景。</div>'),
  );
  assert.doesNotMatch(html, /data-markdown-source="[^"]*主任务轮次/u);
});

test("Loop and Loop+ show supplemental submission times in initial HTML and content patches", () => {
  for (const loopPlus of [undefined, { ok: false as const, schedulingMode: "event_driven" as const, error: "invalid" }]) {
    const state = createState({
      loopPlus,
      chatMarkdown: [
        "## 补充需求\n- 时间：2026-07-10T08:00:00.000Z\n- 主任务轮次：2\n第一条需求。",
        "## 补充需求\n- 时间：2026-07-10T08:01:00.000Z\n- 主任务轮次：2\n第二条需求。",
        "## 补充需求\n- 时间：无效时间\n历史需求。",
        "## 补充需求\n没有时间的需求。",
      ].join("\n\n"),
    });
    for (const content of [
      buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state),
      buildLoopGroupChatPanelContentPatch(state, 2).timelineHtml,
    ]) {
      const bubbles = content.match(/<article class="message user-message[^]*?<\/article>/gu) ?? [];
      assert.equal(bubbles.length, 5);
      assert.match(bubbles[1], /<span class="speaker">我<\/span>\s*<time class="tag" datetime="2026-07-10T08:00:00.000Z">[^<]+<\/time>/u);
      assert.match(bubbles[2], /datetime="2026-07-10T08:01:00.000Z"/u);
      assert.doesNotMatch(bubbles[3] + bubbles[4], /<time/u);
      assert.doesNotMatch(content, /copy-chat-bubble|复制消息/u);
      assert.doesNotMatch(bubbles.join(""), /主任务轮次|无效时间/u);
    }
  }
});

test("supplement history shows all current-task entries newest first and handles loading and empty states", () => {
  for (const loopPlus of [undefined, { ok: false as const, schedulingMode: "event_driven" as const, error: "invalid" }]) {
    const state = createState({ loopPlus, chatMarkdown: [
      "## 补充需求\n- 时间：2026-07-10T08:00:00.000Z\n第一条 <需求>",
      "## 主任务发言：第 1 轮\n主任务内容",
      "## 补充需求\n旧格式需求\n第二行",
    ].join("\n\n") });
    const patch = buildLoopGroupChatPanelContentPatch(state, 1, { start: 100 });
    assert.ok(patch.supplementHistoryHtml.indexOf("旧格式需求") < patch.supplementHistoryHtml.indexOf("第一条 &lt;需求&gt;"));
    assert.match(patch.supplementHistoryHtml, /datetime="2026-07-10T08:00:00.000Z"/u);
    assert.doesNotMatch(patch.supplementHistoryHtml, /主任务内容/u);
    const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
    assert.match(html, /role="tab" aria-selected="true" aria-controls="supplementSubmitPanel"/u);
    assert.match(html, /role="tab" aria-selected="false" aria-controls="supplementHistoryPanel"/u);
    assert.match(html, /旧格式需求/u);
  }
  assert.match(buildLoopGroupChatPanelContentPatch(createState({ chatMarkdown: "" }), 1).supplementHistoryHtml, /暂无补充需求/u);
  assert.match(buildLoopGroupChatPanelContentPatch(createState({ historyLoading: true }), 1).supplementHistoryHtml, /正在加载/u);
  assert.match(buildLoopGroupChatPanelContentPatch(createState({ error: "读取失败 <错误>" }), 1).supplementHistoryHtml, /读取失败 &lt;错误&gt;/u);
});

test("completed Loop and Loop+ tasks expose a safely rendered completion report", () => {
  const loopPlusStates = [
    undefined,
    { ok: false as const, schedulingMode: "event_driven" as const, activity: "invalid" as const, phase: "invalid" as const, error: "invalid" },
  ];
  const report = "### 问题回答结论\n\n已完成 `<检查>`。";
  for (const loopPlus of loopPlusStates) {
    const baseTask = createState().task;
    const state = createState({
      task: { ...baseTask, status: "completed", canContinue: false, canSupplement: false, canStop: false },
      loopPlus,
      completionReportMarkdown: report,
    });
    const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
    const patch = buildLoopGroupChatPanelContentPatch(state, 1);

    assert.match(html, /data-action="viewCompletionReport"[^>]*>查看完成报告<\/button>/u);
    assert.match(html, /id="completionReportBackdrop"[^]*aria-labelledby="completionReportTitle"/u);
    assert.ok(html.includes(patch.completionReportHtml));
    assert.ok(patch.completionReportHtml.includes('data-markdown-source="### 问题回答结论\n\n已完成 &#96;&lt;检查&gt;&#96;。"'));
    assert.doesNotMatch(patch.actionsHtml, /supplementTask|askMainModel|acceptancePlan|switchModels/u);
  }

  const running = createState({ completionReportMarkdown: report });
  const runningPatch = buildLoopGroupChatPanelContentPatch(running, 2);
  assert.doesNotMatch(runningPatch.actionsHtml, /viewCompletionReport/u);
  assert.equal(runningPatch.completionReportHtml, "");
});

test("renders the Loop task prompt before chat records exist", () => {
  const html = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    {
      task: {
        id: "task-2",
        cli: "codex",
        status: "running",
        rootPrompt: "请先完成任务初始化。",
        taskStoreFile: "/tmp/loop-tasks.json",
        mainCommunicationFile: "/tmp/main-task.md",
        currentRound: 0,
        updatedAt: Date.now(),
        canSupplement: true,
        canContinue: false,
        canStop: true,
      },
      rounds: [],
      chatMarkdown: "",
    },
  );

  assert.doesNotMatch(html, /copy-chat-bubble|复制消息/u);
  assert.match(html, /data-markdown-source="请先完成任务初始化。">请先完成任务初始化。<\/div>/u);
  assert.match(html, /暂无群聊记录。/u);
  assert.ok(
    html.indexOf('data-markdown-source="请先完成任务初始化。">请先完成任务初始化。</div>')
      < html.indexOf("暂无群聊记录。"),
  );
});

test("does not render removed automatic wake controls for review tasks", () => {
  const html = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    {
      task: {
        id: "task-review",
        cli: "codex",
        status: "needs-review",
        rootPrompt: "Wait for the external deployment and verify it.",
        taskStoreFile: "/tmp/loop-tasks.json",
        mainCommunicationFile: "/tmp/main-task.md",
        currentRound: 3,
        updatedAt: Date.now(),
        canSupplement: true,
        canContinue: true,
        canStop: false,
      },
      rounds: [{
        key: "execution-3",
        kind: "execution",
        loopRound: 3,
        status: "consensus",
        startedAt: Date.now(),
        participants: [],
      }],
      chatMarkdown: "# Loop chat\n\n## 任务事件\n等待人工复核。",
    },
  );

  assert.doesNotMatch(html, /class="auto-wake-banner"|id="autoWakeCountdown"|AUTO_WAKE_AT/u);
  assert.doesNotMatch(html, /Automatic sleep|Scheduled wake|window\.setInterval\(updateAutoWakeCountdown/u);
  assert.doesNotMatch(html, /<button[^>]*data-action="stopTask"/u);
  assert.match(html, /<button[^>]*data-action="continueTask"/u);
  assert.match(html, /data-action="switchModels"[^>]*>切模型<\/button>/u);
  assert.doesNotMatch(html, /name="continueModelSource"/u);
  assert.match(html, /loopGroupChatChat:continueTask", prompt, requestId: continueRequestId \}/u);
});

test("hides the continue model choice when speaking in Loop and Loop+ group chat", () => {
  const html = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    {
      task: {
        id: "task-speak",
        cli: "codex",
        status: "running",
        rootPrompt: "继续补充需求。",
        taskStoreFile: "/tmp/loop-tasks.json",
        mainCommunicationFile: "/tmp/main-task.md",
        currentRound: 1,
        updatedAt: Date.now(),
        canSupplement: true,
        canContinue: true,
        canStop: false,
      },
      rounds: [],
      chatMarkdown: "",
    },
  );

  assert.match(html, /\[hidden\],\s*\.model-choice\[hidden\] \{\s*display: none !important;\s*\}/);
  const supplementDialog = html.slice(
    html.indexOf("function openSupplementDialog"),
    html.indexOf("function restoreDialogState"),
  );
  const continueDialog = html.slice(
    html.indexOf("function openContinueDialog"),
    html.indexOf("function closeContinueDialog"),
  );
  assert.doesNotMatch(supplementDialog, /continueModelSource/);
  assert.doesNotMatch(supplementDialog, /setContinueModelChoiceVisible\(true\)/);
  assert.doesNotMatch(continueDialog, /continueModelSource/);
  assert.match(html, /loopGroupChatChat:supplementTask", prompt \}/);
  assert.doesNotMatch(html, /loopGroupChatChat:supplementTask", prompt, modelSource/);
  const askDialog = html.slice(
    html.indexOf("function openAskDialog"),
    html.indexOf("function closeAskDialog"),
  );
  assert.doesNotMatch(askDialog, /setContinueModelChoiceVisible\(/);
  assert.match(html, /loopGroupChatChat:askMainModel", prompt: prompt, requestId \}/);
  assert.match(html, /id="askChatBackdrop"/);
  assert.match(html, /loopGroupChatChat:abortMainModelQuestion/);
  assert.match(html, /ask-chat-message waiting/);
  assert.match(html, /ask-chat-waiting/);
  assert.doesNotMatch(html, /ask-chat-message thinking/);
  assert.match(html, /loopGroupChatChat:continueTask", prompt, requestId: continueRequestId \}/);
});

test("restores the supplement dialog before a main-task refresh can mark it closed", () => {
  const html = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    {
      task: {
        id: "task-dialog-refresh",
        cli: "codex",
        status: "running",
        rootPrompt: "主任务刷新时不要关掉补充需求。",
        taskStoreFile: "/tmp/loop-tasks.json",
        mainCommunicationFile: "/tmp/main-task.md",
        currentRound: 1,
        updatedAt: Date.now(),
        canSupplement: true,
        canContinue: false,
        canStop: true,
      },
      rounds: [],
      chatMarkdown: "",
    },
  );

  const saveDialog = html.slice(html.indexOf("function saveDialogState"), html.indexOf("function clearDialogState"));
  const restoreDialog = html.slice(html.indexOf("function restoreDialogState"), html.indexOf("function submitAskDialog"));
  const synchronousRestore = html.indexOf("restoreDialogState();");
  const visibilityListener = html.indexOf('addEventListener("visibilitychange"');
  const unloadListener = html.indexOf('addEventListener("beforeunload"');
  const animationFrame = html.slice(html.lastIndexOf("window.requestAnimationFrame(() => {"), html.indexOf("startAutoRefresh"));

  assert.match(saveDialog, /if \(!dialogStateRestored\)/);
  assert.match(restoreDialog, /dialogStateRestored = true/);
  assert.match(restoreDialog, /openSupplementDialog\(preservedPrompt, false\)/);
  assert.match(restoreDialog, /openContinueDialog\(preservedPrompt, false\)/);
  const patcher = html.slice(html.indexOf("function applyContentPatch"), html.indexOf("function startAutoRefresh"));
  assert.doesNotMatch(patcher, /continueDialogInput\.value/);
  assert.match(patcher, /timelineSlot/);
  assert.match(html, /loopGroupChatChat:domReady/);
  assert.ok(synchronousRestore > html.indexOf("function restoreDialogState"));
  assert.ok(synchronousRestore < visibilityListener);
  assert.ok(synchronousRestore < unloadListener);
  assert.doesNotMatch(animationFrame, /restoreDialogState\(\)/);
});

for (const roles of [["main", "subtask"], ["main", "fullstack"], ["main", "subtask", "frontend"]] as const) {
  test(`renders independent model switching fields for ${roles.join("/")}`, () => {
    const state = createState({
      modelSwitch: { fields: roles.map((role) => ({
        role, label: role === "main" ? "主模型" : "子模型", cli: "codex", configId: "current-config",
        model: `${role}-old`, options: [{ value: `${role}-new`, label: `${role} 新模型` }],
      })) },
    });
    const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
    assert.match(html, /data-action="switchModels"[^>]*>切模型<\/button>/u);
    assert.doesNotMatch(html, /name="continueModelSource"|恢复原分组和配置|使用新配置的主子模型/u);
    for (const role of roles) {
      assert.ok(html.includes(`data-model-role="${role}"`));
      assert.ok(html.includes(`data-thinking-role="${role}"`));
      assert.ok(html.includes(`value="${role}-new"`));
    }
    const patch = buildLoopGroupChatPanelContentPatch(state, 2);
    assert.ok(patch.modelSwitchHtml.includes('data-config-id="current-config"'));
    assert.match(html, /选择模型和思考力度/u);
    assert.match(html, /下一次主、子模型执行使用新设置/u);
  });
}

function createSidebarHarness(narrow = true) {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const source = html.slice(html.indexOf("function setSidebarOpen"), html.indexOf('sidebarToggle.addEventListener("click"'));
  const attributes = new Map<string, string>();
  const classes = new Set<string>();
  const focusTargets: string[] = [];
  const sidebarElement = {
    inert: false,
    setAttribute: (name: string, value: string) => attributes.set(`sidebar:${name}`, value),
    focus: () => focusTargets.push("sidebar"),
    contains: (element: unknown): boolean => element === sidebarElement,
  };
  const sidebarToggle = {
    title: "",
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    focus: () => focusTargets.push("toggle"),
  };
  const context = {
    sidebarElement,
    sidebarToggle,
    sidebarBackdrop: { hidden: true },
    narrowSidebarQuery: { matches: narrow },
    sidebarOpen: false,
    layoutElement: { classList: { toggle: (name: string, enabled: boolean) => enabled ? classes.add(name) : classes.delete(name) } },
    document: { activeElement: null as unknown, querySelector: () => null as unknown },
  };
  const actions = vm.runInNewContext(`${source}\n({ setSidebarOpen, syncSidebarMode, handleSidebarKeydown })`, context) as {
    setSidebarOpen: (open: boolean, restoreFocus?: boolean) => void;
    syncSidebarMode: () => void;
    handleSidebarKeydown: (event: { key: string; defaultPrevented?: boolean; preventDefault: () => void }) => void;
  };
  actions.syncSidebarMode();
  return { ...actions, context, attributes, classes, focusTargets, html };
}

test("narrow group chat starts with an inaccessible collapsed sidebar and opens it above chat", () => {
  const harness = createSidebarHarness();
  assert.equal(harness.context.sidebarElement.inert, true);
  assert.equal(harness.attributes.get("sidebar:aria-hidden"), "true");
  assert.equal(harness.attributes.get("aria-expanded"), "false");
  assert.match(harness.html, /id="sidebarToggle"[^>]*aria-controls="panelSidebar"/u);
  assert.match(harness.html, /\.sidebar\s*\{\s*position: absolute;/u);
  assert.doesNotMatch(harness.html, /max-height: 45vh/u);

  harness.setSidebarOpen(true);
  assert.ok(harness.classes.has("sidebar-open"));
  assert.equal(harness.context.sidebarElement.inert, false);
  assert.equal(harness.context.sidebarBackdrop.hidden, false);
  assert.equal(harness.attributes.get("aria-expanded"), "true");
  assert.equal(harness.attributes.get("aria-label"), "收起任务信息");
  assert.deepEqual(harness.focusTargets, ["sidebar"]);

  harness.setSidebarOpen(false, true);
  assert.equal(harness.context.sidebarElement.inert, true);
  assert.equal(harness.context.sidebarBackdrop.hidden, true);
  assert.equal(harness.attributes.get("aria-label"), "展开任务信息");
  assert.deepEqual(harness.focusTargets, ["sidebar", "toggle"]);
});

test("sidebar toggle border and icon share the theme primary color and 2px strokes", () => {
  const { html } = createSidebarHarness();
  const toggleStyles = /\.sidebar-toggle\s*\{([^}]+)\}/u.exec(html)?.[1];
  assert.ok(toggleStyles);
  assert.match(toggleStyles, /border: 2px solid currentColor;/u);
  assert.match(toggleStyles, /color: var\(--vscode-button-background, var\(--vscode-focusBorder\)\);/u);
  assert.match(html, /id="sidebarToggle"[^>]*>\s*<svg[^>]*fill="none"[^>]*stroke="currentColor"[^>]*stroke-width="2"/u);
});

test("sidebar toggle is 30 percent narrower with a theme-aware shadow", () => {
  const { html } = createSidebarHarness();
  const toggleStyles = /\.sidebar-toggle\s*\{([^}]+)\}/u.exec(html)?.[1];
  assert.ok(toggleStyles);
  assert.match(toggleStyles, /width: 19\.6px;/u);
  assert.match(toggleStyles, /box-shadow: 2px 2px 6px var\(--vscode-widget-shadow,/u);
});

test("sidebar Escape closes only the drawer and defers to existing dialogs", () => {
  const harness = createSidebarHarness();
  let prevented = 0;
  const event = { key: "Escape", preventDefault: () => { prevented += 1; } };
  harness.setSidebarOpen(true);
  harness.handleSidebarKeydown({ ...event, key: "Enter" });
  assert.equal(harness.context.sidebarOpen, true);
  harness.context.document.querySelector = () => ({});
  harness.handleSidebarKeydown(event);
  assert.equal(harness.context.sidebarOpen, true);
  harness.context.document.querySelector = () => null;
  harness.handleSidebarKeydown({ ...event, defaultPrevented: true });
  assert.equal(harness.context.sidebarOpen, true);
  harness.handleSidebarKeydown(event);
  assert.equal(harness.context.sidebarOpen, false);
  assert.equal(prevented, 1);
  assert.equal(harness.focusTargets.at(-1), "toggle");
});

test("resizing restores the desktop sidebar and collapses it on reentering narrow mode", () => {
  const harness = createSidebarHarness(false);
  assert.equal(harness.context.sidebarElement.inert, false);
  harness.setSidebarOpen(true);
  assert.equal(harness.context.sidebarOpen, false);
  assert.equal(harness.context.sidebarBackdrop.hidden, true);

  harness.context.document.activeElement = harness.context.sidebarElement;
  harness.context.narrowSidebarQuery.matches = true;
  harness.syncSidebarMode();
  assert.equal(harness.context.sidebarElement.inert, true);
  assert.equal(harness.focusTargets.at(-1), "toggle");
  harness.setSidebarOpen(true);
  harness.context.narrowSidebarQuery.matches = false;
  harness.syncSidebarMode();
  assert.equal(harness.context.sidebarOpen, false);
  assert.equal(harness.context.sidebarElement.inert, false);
  assert.equal(harness.context.sidebarBackdrop.hidden, true);
  harness.context.narrowSidebarQuery.matches = true;
  harness.syncSidebarMode();
  assert.equal(harness.context.sidebarOpen, false);
  assert.equal(harness.context.sidebarElement.inert, true);
});

function createSupplementDialogHarness() {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const source = html.slice(html.indexOf("function closeContinueDialog"), html.indexOf("const ASK_WAITING_LABEL"));
  const spinner = { hidden: true };
  const button = {
    disabled: false,
    querySelector: () => spinner,
    setAttribute: () => undefined,
    hasAttribute: () => false,
    removeAttribute: () => undefined,
  };
  const input = { value: "", focus: () => undefined, select: () => undefined, removeAttribute: () => undefined };
  const messages: { type: string; prompt: string; requestId?: string }[] = [];
  const errors: string[] = [];
  const context: any = {
    continueDialogBackdrop: { classList: { add: () => undefined, remove: () => undefined }, setAttribute: () => undefined },
    continueDialogInput: input,
    continueDialogConfirm: { dataset: {}, disabled: false, setAttribute: () => undefined, removeAttribute: () => undefined },
    continueDialogOpen: false,
    continueRequestPending: false,
    continueRequestId: null,
    continueActionSlot: {},
    continueAction: { html: "继续执行", canContinue: true },
    replaceHtml: () => undefined,
    requestSessionId: "session",
    requestSequence: 0,
    continueDialogMode: undefined as string | undefined,
    supplementDialogGeneration: 0,
    pendingSupplementUploads: new Map(),
    supplementUploadsInProgress: 0,
    supplementUploadError: "",
    supplementUploadStatus: { textContent: "", hidden: true, setAttribute: () => undefined },
    setSupplementUploadStatus: () => undefined,
    syncSupplementUploadState: () => undefined,
    continueDialogOpener: null as { isConnected?: boolean; focus?: () => void } | null,
    setContinueDialogError: (error: string) => errors.push(error),
    setContinueModelChoiceVisible: () => undefined,
    saveDialogState: () => undefined,
    clearDialogState: () => undefined,
    readContinueModelSource: () => "original",
    actionButton: () => button,
    document: { activeElement: null as unknown, getElementById: () => null, querySelector: () => null },
    window: { setTimeout: () => undefined } as any,
    vscode: { postMessage: (message: { type: string; prompt: string }) => messages.push(message) },
  };
  const actions = vm.runInNewContext(`${source}\n({ openSupplementDialog, submitSupplementDialog, closeContinueDialog, submitContinueDialog, applyContinueTaskSettled });`, context) as {
    openSupplementDialog: (prompt?: string, focusInput?: boolean) => void;
    submitSupplementDialog: () => void;
    closeContinueDialog: () => void;
    submitContinueDialog: () => void;
    applyContinueTaskSettled: (message: { type: string; requestId?: string; canContinue?: boolean }) => void;
  };
  return { ...actions, button, spinner, input, messages, errors, context };
}

test("continuation settlement restores a locally disabled button even when the action HTML is unchanged", () => {
  const harness = createSupplementDialogHarness();
  harness.context.continueDialogOpen = true;
  harness.context.continueDialogMode = "continue";
  harness.input.value = "继续原任务";
  harness.submitContinueDialog();
  assert.equal(harness.button.disabled, true);
  assert.equal(harness.spinner.hidden, false);
  assert.equal(harness.context.continueRequestPending, true);
  harness.submitContinueDialog();
  assert.equal(harness.messages.length, 1);
  harness.applyContinueTaskSettled({ type: "loopGroupChatChat:continueTaskSettled", requestId: "other", canContinue: true });
  assert.equal(harness.spinner.hidden, false);
  harness.applyContinueTaskSettled({ type: "loopGroupChatChat:continueTaskSettled", requestId: harness.messages[0].requestId, canContinue: true });
  assert.equal(harness.button.disabled, false);
  assert.equal(harness.spinner.hidden, true);
  assert.equal(harness.context.continueRequestPending, false);
  harness.context.continueDialogOpen = true;
  harness.context.continueDialogMode = "continue";
  harness.submitContinueDialog();
  assert.equal(harness.messages.length, 2);
  harness.applyContinueTaskSettled({ type: "loopGroupChatChat:continueTaskStarted", requestId: harness.messages[1].requestId });
  assert.equal(harness.button.disabled, true);
  assert.equal(harness.spinner.hidden, true);
});

test("ignores continuation confirmation while its dialog is closed or showing supplemental requirements", () => {
  const harness = createSupplementDialogHarness();
  harness.input.value = "继续原任务";
  harness.submitContinueDialog();
  harness.openSupplementDialog("补充要求");
  harness.submitContinueDialog();
  assert.equal(harness.messages.length, 0);
  assert.equal(harness.button.disabled, false);
});

test("keeps the supplement entry enabled for consecutive submissions without waiting for a patch", () => {
  const harness = createSupplementDialogHarness();
  for (const prompt of ["  补充第一个要求  ", "补充第二个要求", "补充第三个要求"]) {
    harness.openSupplementDialog(prompt);
    harness.submitSupplementDialog();
    assert.equal(harness.button.disabled, false);
    assert.equal(harness.context.continueDialogOpen, false);
  }
  assert.deepEqual(harness.messages.map((message) => message.prompt), ["补充第一个要求", "补充第二个要求", "补充第三个要求"]);
  assert.ok(harness.messages.every((message) => message.type === "loopGroupChatChat:supplementTask"));
});

test("ignores duplicate supplement confirmation after the dialog closes", () => {
  const harness = createSupplementDialogHarness();
  harness.openSupplementDialog("只发送一次");
  harness.submitSupplementDialog();
  harness.submitSupplementDialog();
  assert.equal(harness.messages.length, 1);
  harness.openSupplementDialog("取消的需求");
  harness.closeContinueDialog();
  harness.submitSupplementDialog();
  assert.equal(harness.messages.length, 1);
});

test("ask, file preview and model switch dialogs restore focus without department lifecycle hooks", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const openAsk = html.slice(html.indexOf("function openAskDialog"), html.indexOf("function submitAskChat"));
  assert.match(openAsk, /const dialogOpener = focusInput \? document\.activeElement : null/u);
  assert.match(openAsk, /showAskDialog\(\);[\s\S]*askChatInput\.focus\(\)/u);
  assert.match(openAsk, /hideAskDialog\(\);[\s\S]*askDialogOpener\?\.isConnected\) askDialogOpener\.focus\(\{ preventScroll: true \}\)/u);
  assert.doesNotMatch(openAsk, /department|lifecycleManaged/u);
  const restoreAsk = html.slice(html.indexOf("function restoreAskDialogState"), html.indexOf("function restoreDialogState"));
  assert.match(restoreAsk, /hideAskDialog\(\)/u);
  assert.doesNotMatch(restoreAsk, /showAskDialog\(\)/u);
  assert.doesNotMatch(restoreAsk, /department|\.focus\(/u,
    "restored ask state does not register an opener or take focus");

  const preview = html.slice(html.indexOf("function openCommunicationFilePreview"), html.indexOf("function applyCommunicationFilePreview"));
  assert.match(preview, /focusClose !== false\)[\s\S]*communicationPreviewOpener = document\.activeElement/u);
  assert.match(preview, /function restoreCommunicationFilePreview\(\)[\s\S]*openCommunicationFilePreview\(stored\.path, false\)/u,
    "restoring a stored preview does not register or focus an opener");
  assert.match(preview, /setAttribute\("aria-hidden", "true"\);[\s\S]*communicationPreviewOpener\?\.isConnected\) communicationPreviewOpener\.focus\(\{ preventScroll: true \}\)/u);
  assert.doesNotMatch(preview, /department|lifecycleManaged/u);

  const modelScript = html.slice(html.indexOf("function close(restoreFocus = true)"), html.indexOf("function updateError()"));
  assert.match(modelScript, /if \(restoreFocus\)[\s\S]*if \(opener && opener\.isConnected\) opener\.focus\(\)/u);
  assert.doesNotMatch(modelScript, /department|lifecycleManaged/u);
  assert.match(html, /if \(message\.ok\) close\(false\)/u, "an asynchronous settled reply closes without restoring focus");
  assert.doesNotMatch(html, /departmentDialog|departmentGroupChat/u);
});

test("keeps empty supplement input editable and does not submit a continue dialog as a supplement", () => {
  const harness = createSupplementDialogHarness();
  harness.openSupplementDialog("   ");
  harness.submitSupplementDialog();
  assert.equal(harness.messages.length, 0);
  assert.equal(harness.context.continueDialogOpen, true);
  assert.equal(harness.errors.at(-1), "请输入需求内容。");
  vm.runInNewContext('continueDialogMode = "continue";', harness.context);
  harness.input.value = "继续执行";
  harness.submitSupplementDialog();
  assert.equal(harness.messages.length, 0);
});

test("refreshes the current runtime configuration immediately when the continue dialog opens", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const openDialog = html.slice(html.indexOf("function openContinueDialog"), html.indexOf("function closeContinueDialog"));
  const calls: string[] = [];
  let focusCalls = 0;
  const input = { value: "", focus: () => { focusCalls += 1; }, select: () => undefined };
  const context = {
    continueDialogBackdrop: { classList: { add: () => undefined }, setAttribute: () => undefined },
    continueDialogInput: input,
    continueDialogConfirm: { dataset: {} },
    continueDialogOpen: false,
    continueDialogMode: undefined,
    continueRequestPending: false,
    setContinueDialogError: () => undefined,
    setContinueModelChoiceVisible: () => undefined,
    setSupplementTab: () => undefined,
    saveDialogState: () => calls.push("save"),
    requestRefresh: () => calls.push("refresh"),
    document: { activeElement: null },
    window: { setTimeout: () => undefined },
  };

  vm.runInNewContext(`${openDialog}\nopenContinueDialog("保留继续说明");`, context);

  assert.deepEqual(calls, ["save", "refresh"]);
  assert.equal(input.value, "保留继续说明");
  assert.equal(context.continueDialogOpen, true);
  assert.equal(context.continueDialogMode, "continue");
  assert.equal(focusCalls, 1, "an explicit dialog open focuses synchronously");
  vm.runInNewContext(`\nopenContinueDialog("恢复的说明", false);`, context);
  assert.equal(focusCalls, 1, "restoring a dialog does not take focus without user activation");
});

function createPanelHarness() {
  const vscode = require("vscode") as any;
  const harness: any = {
    createCalls: [],
    messages: [],
    disposed: 0,
    panel: {
      title: "",
      webview: {
        cspSource: "self",
        html: "",
        options: {},
        postMessage(message: unknown) {
          harness.messages.push(message);
        },
        onDidReceiveMessage(handler: (message: unknown) => void) {
          harness.messageHandler = handler;
          return { dispose: () => undefined };
        },
      },
      reveal(column: unknown, preserveFocus?: boolean) {
        harness.reveal = { column, preserveFocus };
      },
      onDidDispose(handler: () => void) {
        harness.disposeHandler = handler;
        return { dispose: () => undefined };
      },
    },
  };
  vscode.window.createWebviewPanel = (...args: unknown[]) => {
    harness.createCalls.push(args);
    const { retainContextWhenHidden, ...options } = args[3] as import("vscode").WebviewPanelOptions & import("vscode").WebviewOptions;
    harness.panel.webview.options = options;
    return harness.panel;
  };
  return harness;
}

test("classic and Loop+ group chats do not render a reconnect link", async () => {
  const harness = createPanelHarness();
  const token = "credential-for-this-editor";
  const state = createState();
  const received: unknown[] = [];
  const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, {
    onMessage: (message) => { received.push(message); },
  }, { taskId: state.task.id, workspaceKey: "workspace", cli: "codex", sessionId: "original-session" }, token);
  panel.show(state);
  assert.equal(harness.panel.webview.html.includes("重新连接群聊"), false);
  assert.equal(harness.panel.webview.html.includes("groupChatReconnect"), false);
  const refresh = { type: "loopGroupChatChat:refresh" };
  await harness.messageHandler(refresh);
  assert.deepEqual(harness.messages, []);
  assert.deepEqual(received, [refresh]);
  const ordinary = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  const loopPlus = buildLoopGroupChatPanelHtmlImpl({ cspSource: "self" } as any, createState({
    loopPlus: { ok: false, schedulingMode: "event_driven", activity: "invalid", phase: "invalid", error: "missing" },
  }), undefined, 0);
  for (const html of [ordinary, loopPlus]) assert.doesNotMatch(html, /重新连接群聊|groupChatReconnect/u);
});

test("classic group chat keeps its committed binding when delivery fails and resends it on DOM ready", async (context) => {
  const harness = createPanelHarness();
  const state = createState();
  const binding = { taskId: state.task.id, workspaceKey: "workspace", cli: "codex" as const, sessionId: null };
  const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, { onMessage: () => undefined }, binding);
  panel.show(state);
  const sessionId = "native-session";
  for (const previous of [
    { ...binding, taskId: "other-task" },
    { ...binding, workspaceKey: "other-workspace" },
    { ...binding, cli: "dsh" as const },
  ]) {
    assert.equal(panel.updateSessionBinding(previous, sessionId), false);
  }
  assert.equal(panel.binding, binding);
  assert.deepEqual(harness.messages, []);

  context.mock.method(harness.panel.webview, "postMessage", async (message: unknown) => {
    harness.messages.push(message);
    if (harness.messages.length === 1) throw new Error("document no longer available");
    return true;
  });
  const committedBinding = { ...binding, sessionId };
  assert.equal(panel.updateSessionBinding(binding, sessionId), true);
  assert.equal(panel.updateSessionBinding(committedBinding, sessionId), false);
  assert.deepEqual(panel.binding, committedBinding);
  const publication = { type: "loopGroupChatChat:sessionBinding", binding: committedBinding };
  assert.deepEqual(harness.messages, [publication]);

  await new Promise<void>((resolve) => setImmediate(resolve));
  await harness.messageHandler({ type: "loopGroupChatChat:domReady", generation: 1 });
  assert.deepEqual(harness.messages.filter((message: { type: string }) => message.type === publication.type), [
    publication, publication,
  ]);
});

test("classic group chat revokes reconnect authorization when saving its credential fails", async (context) => {
  const vscode = require("vscode") as typeof import("vscode");
  const { createLoopGroupChatPanelCoordinator } = require("../../extensionHost/loopGroupChatPanelCoordinator") as
    typeof import("../../extensionHost/loopGroupChatPanelCoordinator");
  const originalCreate = vscode.window.createWebviewPanel;
  const originalRegister = vscode.commands.registerCommand;
  context.after(() => {
    vscode.window.createWebviewPanel = originalCreate;
    vscode.commands.registerCommand = originalRegister;
  });
  const harness = createPanelHarness();
  vscode.commands.registerCommand = () => ({ dispose: () => undefined });

  const extensionUri = vscode.Uri.file("/extension");
  const task: LoopTaskRecord = {
    id: "task-credential-failure", workspaceKey: "workspace", cli: "codex", sessionId: "original-session",
    rootPrompt: "凭据写入失败后仍加载原群聊", status: "stopped", schedulingMode: "classic",
    taskStoreFile: "/tmp/loop-tasks.json", communicationDir: "/tmp/group-chat",
    mainCommunicationFile: "/tmp/group-chat/main.md",
    createdAt: 1, updatedAt: 2, maxRounds: 20, currentRound: 1,
    activeSubtaskId: null, subTasks: [], rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
  };
  const binding = { taskId: task.id, workspaceKey: task.workspaceKey, cli: task.cli, sessionId: task.sessionId };
  const chatFile = buildLoopMainSubChatTranscriptFile(task.communicationDir);
  const transcript = "# Loop 主从群聊记录\n\n## 补充需求\n- 时间：2026-12-16T10:00:00.000Z\n\n保留原有群聊消息";
  const panelsByTaskId = new Map<string, InstanceType<typeof LoopGroupChatPanel>>();
  const coordinator = createLoopGroupChatPanelCoordinator({
    panelsByTaskId,
    getExtensionUri: () => extensionUri,
    groupChatRecovery: { workspaceKey: () => task.workspaceKey, confirm: async () => false },
    normalizeTaskId: (value) => typeof value === "string" ? value : null,
    normalizeSupplementalRequirement: () => null,
    appendSupplementalRequirement: (existing) => [...(existing ?? [])],
    appendSupplementalRequirementToCommunication: () => undefined,
    recordPromptHistory: () => undefined,
    readTaskRecord: (id) => id === task.id ? task : null,
    updateTaskRecord: () => assert.fail("opening the group chat must not update the task"),
    listTaskStoreFiles: () => [],
    readTaskStoreTasks: () => [],
    collectRunningTaskIds: () => new Set(),
    readTextFileIfNonEmpty: (file) => file === chatFile ? transcript : null,
    fileExists: (file) => file === chatFile,
    writeTextFileEnsuringDir: () => assert.fail("opening the group chat must not write its transcript"),
    getActiveSubtaskIds: () => [],
    buildCompletedConclusionAndSummaryMarkdown: () => "",
    resolveMainPromptTarget: () => null,
    revealPanelView: async () => undefined,
    switchVisibleConversationTabForLoop: async () => undefined,
    isTabRunActive: () => false,
    getActiveConfigIdForCli: () => null,
    getSelectedCliModel: () => null,
    runLoopPrompt: async () => assert.fail("opening the group chat must not resume execution"),
    stopRunsForTask: () => undefined,
    markTaskStoppedByUser: () => null,
    postPanelState: async () => undefined,
    getActiveConversationTaskId: () => null,
    showInformationMessage: (message) => assert.fail(message),
    showWarningMessage: (message) => assert.fail(message),
    pickTask: async () => null,
    t: (key) => key,
  });
  let rejectSave!: (reason: Error) => void;
  const save = new Promise<void>((_, reject) => { rejectSave = reject; });
  const attempted: Array<{ key: string; entry: unknown }> = [];
  const registration = coordinator.registerReconnectCommand({
    get: <T>(_key: string, fallback?: T) => fallback as T,
    keys: () => [],
    update: (key, entry) => { attempted.push({ key, entry }); return save; },
  });
  context.after(() => registration.dispose());

  const opening = coordinator.open(task.id);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(attempted.length, 1);
  assert.equal(attempted[0].key, `classicLoopGroupChat.reconnect.${task.id}`);
  const entry = attempted[0].entry as { token: string; loopGroupChat: typeof binding };
  assert.ok(entry.token);
  assert.deepEqual(entry.loopGroupChat, binding);
  assert.match(harness.panel.webview.html, /正在加载群聊/u);
  assert.doesNotMatch(harness.panel.webview.html, /id="groupChatReconnect"/u);

  rejectSave(new Error("workspace state write failed"));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(harness.panel.webview.options.enableScripts, true);
  assert.deepEqual(harness.panel.webview.options.localResourceRoots, [extensionUri]);
  await harness.messageHandler({ type: "loopGroupChatChat:loadingReady" });
  await opening;

  assert.equal(harness.createCalls.length, 1);
  assert.deepEqual(panelsByTaskId.get(task.id)?.binding, binding);
  assert.equal(panelsByTaskId.get(task.id)?.getState()?.task.id, task.id);
  assert.match(harness.panel.webview.html, /保留原有群聊消息/u);
  assert.doesNotMatch(harness.panel.webview.html, /id="groupChatReconnect"/u);
  assert.equal(harness.panel.webview.html.includes("重新连接群聊"), false);
});

test("Loop 群聊的粘贴附件请求复用普通上传保存并返回带任务身份的路径", async (context) => {
  const harness = createPanelHarness();
  const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, { onMessage: () => undefined });
  const originalSaveUploadedFiles = require("../../webview/panelFileActions").saveUploadedFiles;
  const received: unknown[] = [];
  require("../../webview/panelFileActions").saveUploadedFiles = async (files: unknown[]) => {
    received.push(files);
    return { paths: ["/tmp/图片 路径.png"] };
  };
  context.after(() => {
    require("../../webview/panelFileActions").saveUploadedFiles = originalSaveUploadedFiles;
  });

  panel.show(createState());
  await harness.messageHandler({
    type: "loopGroupChatChat:uploadFiles",
    requestId: "upload-1",
    taskId: "task-123456789abcdef",
    files: [{ name: "image.png", type: "image/png", dataUrl: "data:image/png;base64,YQ==" }],
  });

  assert.equal(received.length, 1);
  assert.deepEqual(received[0], [{ name: "image.png", type: "image/png", dataUrl: "data:image/png;base64,YQ==" }]);
  assert.deepEqual(harness.messages.at(-1), {
    type: "loopGroupChatChat:uploadResult",
    requestId: "upload-1",
    taskId: "task-123456789abcdef",
    paths: ["/tmp/图片 路径.png"],
  });

  await harness.messageHandler({
    type: "loopGroupChatChat:uploadFiles",
    requestId: "upload-stale-task",
    taskId: "another-task",
    files: [],
  });
  assert.equal(received.length, 1, "stale-task files must not be saved");
  assert.deepEqual(harness.messages.at(-1), {
    type: "loopGroupChatChat:uploadResult",
    requestId: "upload-stale-task",
    taskId: "another-task",
    paths: [],
    error: "任务已切换，请重新粘贴附件。",
  });
});

type ScrollElementHarness = {
  tagName: string;
  scrollTop: number;
  scrollLeft: number;
  parentElement?: ScrollElementHarness;
  children: ScrollElementHarness[];
};

function createScrollElement(tagName: string, children: ScrollElementHarness[] = []): ScrollElementHarness {
  const element: ScrollElementHarness = { tagName, scrollTop: 0, scrollLeft: 0, children };
  children.forEach((child) => { child.parentElement = element; });
  return element;
}

function createScrollPatchHarness(normalizeHtml: (value: string) => string = (value) => value) {
  const page = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const source = page.slice(page.indexOf("function captureNestedScrollState"), page.indexOf("function applyClarificationPatch"));
  const slot = createScrollElement("DIV", [createScrollElement("ARTICLE", [
    createScrollElement("PRE"),
    createScrollElement("DIV", [createScrollElement("TABLE")]),
  ])]);
  let replacements = 0;
  let mounts = 0;
  let html = "initial";
  let nextChildren = slot.children;
  Object.defineProperty(slot, "innerHTML", {
    get: () => html,
    set: (value: string) => {
      html = value;
      slot.children = nextChildren;
      slot.children.forEach((child) => { child.parentElement = slot; });
      replacements += 1;
    },
  });
  const descendants = (element: ScrollElementHarness): ScrollElementHarness[] =>
    element.children.flatMap((child) => [child, ...descendants(child)]);
  Object.assign(slot, { querySelectorAll: () => descendants(slot) });
  const context = vm.createContext({
    renderedSlotHtml: new WeakMap([[slot, { initial: html }]]),
    deferredChatCopySlots: new Map(),
    document: { createElement: () => {
      let value = "";
      return {
        get innerHTML() { return value; },
        set innerHTML(html: string) { value = normalizeHtml(html); },
      };
    } },
    mountGroupChatMarkdown: () => { mounts += 1; },
  });
  vm.runInContext(source, context);
  return {
    slot,
    replace: (value: unknown, children: ScrollElementHarness[], target: unknown = slot) => {
      nextChildren = children;
      context.slot = target;
      context.html = value;
      vm.runInContext("replaceHtml(slot, html);", context);
    },
    get replacements() { return replacements; },
    get mounts() { return mounts; },
  };
}

test("keeps unchanged group chat bubbles mounted, including their nested scroll state", () => {
  const harness = createScrollPatchHarness();
  const original = harness.slot.children[0];
  original.children[0].scrollLeft = 240;
  original.children[0].scrollTop = 180;

  harness.replace("initial", []);

  assert.equal(harness.replacements, 0);
  assert.equal(harness.mounts, 0);
  assert.equal(harness.slot.children[0], original);
  assert.equal(original.children[0].scrollLeft, 240);
  assert.equal(original.children[0].scrollTop, 180);
});

test("normalizes the first content patch before comparing it with browser-serialized HTML", () => {
  let normalizations = 0;
  const harness = createScrollPatchHarness((value) => {
    normalizations += 1;
    return value === "initial-serialized-differently" ? "initial" : value;
  });

  harness.replace("initial-serialized-differently", []);
  harness.replace("initial-serialized-differently", []);

  assert.equal(harness.replacements, 0);
  assert.equal(harness.mounts, 0);
  assert.equal(normalizations, 1);
});

test("restores independent horizontal and vertical bubble scroll positions when new messages arrive", () => {
  const harness = createScrollPatchHarness();
  const original = harness.slot.children[0];
  original.children[0].scrollLeft = 240;
  original.children[0].scrollTop = 180;
  original.children[1].scrollLeft = 90;
  original.children[1].children[0].scrollTop = 35;
  const next = createScrollElement("ARTICLE", [
    createScrollElement("PRE"),
    createScrollElement("DIV", [createScrollElement("TABLE")]),
  ]);

  harness.replace("updated", [next, createScrollElement("ARTICLE")]);

  assert.equal(harness.replacements, 1);
  assert.equal(harness.mounts, 1);
  assert.equal(next.children[0].scrollLeft, 240);
  assert.equal(next.children[0].scrollTop, 180);
  assert.equal(next.children[1].scrollLeft, 90);
  assert.equal(next.children[1].children[0].scrollTop, 35);
  next.children[0].scrollLeft = 320;
  harness.replace("updated", []);
  assert.equal(harness.replacements, 1);
  assert.equal(next.children[0].scrollLeft, 320);
});

test("ignores removed or changed scroll containers instead of restoring into unrelated elements", () => {
  const harness = createScrollPatchHarness();
  harness.slot.children[0].children[0].scrollLeft = 240;
  harness.slot.children[0].children[1].children[0].scrollTop = 35;
  const next = createScrollElement("ARTICLE", [createScrollElement("P")]);

  assert.doesNotThrow(() => harness.replace("shortened", [next]));
  assert.equal(next.children[0].scrollLeft, 0);
  assert.doesNotThrow(() => harness.replace("", []));
  assert.equal(harness.slot.children.length, 0);
});

test("rejects missing slots and non-string group chat patches without touching the DOM", () => {
  const harness = createScrollPatchHarness();
  harness.replace(undefined, []);
  harness.replace(null, []);
  harness.replace("updated", [], null);
  assert.equal(harness.replacements, 0);
  assert.equal(harness.mounts, 0);
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("group chat handles shared image messages without forwarding them to Loop orchestration", async () => {
  const { ChatImageHost } = require("../../webview/chatImageHost") as typeof import("../../webview/chatImageHost");
  const original = ChatImageHost.prototype.handleMessage;
  const handled: unknown[] = [];
  const forwarded: unknown[] = [];
  ChatImageHost.prototype.handleMessage = async (message) => { handled.push(message); };
  try {
    const harness = createPanelHarness();
    const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, { onMessage: (message) => forwarded.push(message) });
    panel.show(createState());
    for (const type of ["resolveChatImage", "previewChatImage", "downloadChatImage"] as const) {
      await harness.messageHandler({ type, source: "/tmp/图示.svg", alt: "SVG 图示" });
    }
    await harness.messageHandler({ type: "loopGroupChatChat:refresh" });
    assert.equal(handled.length, 3);
    assert.deepEqual(forwarded, [{ type: "loopGroupChatChat:refresh" }]);
  } finally {
    ChatImageHost.prototype.handleMessage = original;
  }
});

test("group chat copies message text through the VS Code host clipboard", async () => {
  const vscode = require("vscode") as any;
  const previousClipboard = vscode.env.clipboard;
  const copied: string[] = [];
  vscode.env.clipboard = { writeText: async (text: string) => { copied.push(text); } };
  try {
    const harness = createPanelHarness();
    const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, { onMessage: () => undefined });
    panel.show(createState());
    await harness.messageHandler({ type: "loopGroupChatChat:copyText", text: "完整消息原文" });
    await harness.messageHandler({ type: "loopGroupChatChat:copyText", text: "   " });
    assert.deepEqual(copied, ["完整消息原文"]);
  } finally {
    vscode.env.clipboard = previousClipboard;
  }
});

function createState(overrides: any = {}) {
  return {
    task: {
      id: "task-123456789abcdef",
      cli: "codex",
      status: "running",
      rootPrompt: "Review the implementation & escape <tags>.",
      taskStoreFile: "/tmp/loop-tasks.json",
      mainCommunicationFile: "/tmp/main-task.md",
      currentRound: 2,
      updatedAt: Date.UTC(2026, 6, 15, 10, 0, 0),
      canSupplement: true,
      canContinue: true,
      canStop: false,
    },
    rounds: [
      {
        key: "execution-2",
        kind: "execution",
        label: "主从群聊",
        loopRound: 2,
        status: "running",
        activeSpeaker: { kind: "main", id: "main", title: "主任务" },
        startedAt: Date.UTC(2026, 6, 15, 9, 0, 0),
        participants: [
          { id: "main", title: "主任务", role: "main", status: "running", sessionId: "main-session", updatedAt: 1 },
          { id: "subtask-1", title: "子任务 1", role: "subtask", status: "running", sessionId: null, updatedAt: 2 },
        ],
      },
    ],
    chatMarkdown: [
      "# Loop 主从群聊记录",
      "",
      "## 主任务决策",
      "已创建子任务。",
      "",
      "## 子任务加入：【子任务 1】",
      "子任务已加入。",
      "",
      "## 子任务发言：【子任务 1】",
      "子任务已完成。",
      "",
      "## 任务成功完成",
      "完成。",
      "",
      "## 任务中断",
      "中断。",
      "",
      "## 主持人停止说明",
      "停止。",
      "",
      "## 发言：空发言（empty-speaker）",
      "",
    ].join("\n"),
    ...overrides,
  };
}

test("stopped group chats hide ask and supplement and place new-task continuation last", () => {
  const stopped = createState();
  stopped.task.status = "stopped";
  stopped.task.canSupplement = true;
  stopped.task.canContinue = true;
  const stoppedHtml = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, stopped);
  const actionBar = stoppedHtml.match(/<div class="actions" id="panelActions">([\s\S]*?)<\/div>\s*<\/header>/u)?.[1] ?? "";
  const actions = Array.from(actionBar.matchAll(/data-action="([^"]+)"/gu), match => match[1]);

  assert.doesNotMatch(actionBar, /data-action="supplementTask"/u);
  assert.doesNotMatch(actionBar, /data-action="askMainModel"/u);
  assert.match(actionBar, /data-action="newTaskContinue"[^>]*>新任务继续<\/button>/u);
  assert.equal(actions.at(-1), "newTaskContinue");
  assert.match(stoppedHtml, /vscode\.postMessage\(\{ type: "loopGroupChatChat:newTaskContinue" \}\)/u);

  const runningHtml = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  assert.match(runningHtml, /data-action="supplementTask"/u);
  assert.match(runningHtml, /data-action="askMainModel"/u);
  assert.doesNotMatch(runningHtml, /data-action="newTaskContinue"/u);
});

test("classic bottom arrow click collapses only its subtask bubble and restores title focus", () => {
  const chatMarkdown = [
    "## 子任务发言：【子任务 1】", "- 成员 ID：subtask-1", "目标完整报告。",
    "## 子任务发言：【子任务 2】", "- 成员 ID：subtask-2", "相邻完整报告。",
  ].join("\n\n");
  const page = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState({ chatMarkdown }));
  assert.equal((page.match(/data-subtask-disclosure=/gu) ?? []).length, 2);
  assertBottomArrowClickCollapsesCurrentBubble(page);
});

test("all classic subtask reports fold while only the authoritative completion says completed", () => {
  const state = createState();
  state.rounds[0].participants[1].status = "completed";
  state.rounds[0].participants[1].summary = "权威完成报告全文";
  state.chatMarkdown = [
    "## 子任务发言：【子任务 1】", "- 成员 ID：subtask-1", "", "权威完成报告全文",
    "## 子任务发言：【子任务 1】", "- 成员 ID：subtask-1", "", "普通子任务发言",
    "## 子任务发言：【子任务 1】", "- 成员 ID：subtask-1", "", "- 运行结果：error\n失败报告",
  ].join("\n");
  const page = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  assert.equal((page.match(/data-completion-disclosure=/gu) ?? []).length, 1);
  assert.match(page, /<details class="acceptance-disclosure completion-disclosure" data-completion-disclosure="subtask-1"[^>]*>\s*<summary class="acceptance-disclosure-summary completion-disclosure-summary"><span class="member-status-passed">子任务 1 已完成<\/span><\/summary>[\s\S]*?权威完成报告全文/u);
  assert.doesNotMatch(page, /<details[^>]*open(?:=|\s|>)/u);
  assert.match(page, /普通子任务发言/u);
  assert.match(page, /运行结果：error/u);
  assert.match(page, /<details class="acceptance-disclosure" id="subtask-disclosure-[^"]+" data-subtask-disclosure="[^"]+">\s*<summary class="acceptance-disclosure-summary">发言内容<\/summary>[\s\S]*?失败报告[\s\S]*?<\/details>/u);
  assert.equal((page.match(/class="acceptance-disclosure completion-disclosure"/gu) ?? []).length, 1);

  const running = createState();
  running.rounds[0].participants[1].summary = "权威完成报告全文";
  running.chatMarkdown = "## 子任务发言：【子任务 1】\n- 成员 ID：subtask-1\n\n权威完成报告全文";
  assert.doesNotMatch(buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, running), /data-completion-disclosure=/u);
});

test("classic persistent subtask bubbles fold with stable unique IDs across append and retention", () => {
  const joined = "## 子任务加入：【子任务 1】\n- 成员 ID：subtask-1\n- 时间：2026-12-07T00:00:00Z\n加入正文\n\n";
  const turn = "## 子任务发言：【子任务 1】\n- 成员 ID：subtask-1\n普通活动发言\n\n";
  const state = createState({ messageLimit: 100, chatMarkdown: joined + turn + turn
    + "## 主任务发言：第 1 轮\n主任务正文\n\n## 补充需求\n用户正文\n" });
  state.rounds[0].activeSpeaker = { kind: "subtask", id: "subtask-1", title: "子任务 1" };
  const first = buildLoopGroupChatPanelContentPatch(state, 1).timelineHtml;
  const ids = (html: string) => Array.from(html.matchAll(/data-subtask-disclosure="([^"]+)"/gu), (match) => match[1]);
  assert.equal(ids(first).length, 3);
  assert.equal(new Set(ids(first)).size, 3, "identical messages have distinct IDs");
  assert.match(first, /<summary class="acceptance-disclosure-summary">已加入群聊<\/summary>/u);
  assert.match(first, /<button class="disclosure-collapse" type="button" data-action="collapseDisclosure" aria-label="收起此消息"/u);
  assert.equal((first.match(/>发言内容<\/summary>/gu) ?? []).length, 2);
  assert.match(first, /<span class="speaker">子任务 1<\/span>\s*<time class="tag" datetime="2026-12-07T00:00:00Z">/u);
  assert.doesNotMatch(first, /<details[^>]*\sopen(?:[\s=>])/u);
  for (const article of first.match(/<article[^]*?<\/article>/gu) ?? []) {
    if (/class="message (?:subtask-joined|subtask-turn) /u.test(article) && !/ thinking /u.test(article)) {
      assert.match(article, /data-subtask-disclosure=/u);
    } else assert.doesNotMatch(article, /<details/u, "ordinary non-subtask bubbles remain expanded");
  }
  state.chatMarkdown += turn;
  const appended = buildLoopGroupChatPanelContentPatch(state, 2).timelineHtml;
  assert.deepEqual(ids(appended).slice(0, 3), ids(first));
  const retained = buildLoopGroupChatPanelContentPatch({ ...state, messageLimit: 3 }, 3).timelineHtml;
  assert.ok(ids(retained).every((id) => ids(appended).includes(id)), "retention does not renumber IDs");
  const thinking = appended.match(/<article class="message subtask-turn thinking[^]*?<\/article>/u)?.[0];
  assert.ok(thinking);
  assert.doesNotMatch(thinking, /<details/u);
});

test("disclosure restoration keeps open and closed summary focus, including prepended history", () => {
  const page = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const source = page.slice(page.indexOf("const timelineDisclosureStates ="), page.indexOf("function replaceHtml"));
  const body = {};
  const document = { body, activeElement: body as object };
  const context = vm.createContext({ document });
  vm.runInContext(source, context);
  for (const open of [false, true]) {
    let focused = false;
    const details = { id: "subtask-stable", dataset: {}, open: false,
      firstElementChild: { focus: () => { focused = true; } } };
    context.details = details;
    context.open = open;
    vm.runInContext('timelineDisclosureStates.set("subtask-stable", { open, focused: true }); restoreTimelineDisclosure(details);', context);
    assert.equal(details.open, open);
    assert.equal(focused, true);
  }
  assert.match(page, /disclosures\.forEach\(restoreTimelineDisclosure\)/u);
  assert.match(page, /anchor\.querySelectorAll\(disclosureSelector\)/u);
});

test("subtask disclosures reuse accessible acceptance styles and wrap at narrow widths", () => {
  const page = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  assert.match(page, /\.acceptance-disclosure-summary\s*\{[^}]*cursor:\s*pointer;[^}]*overflow-wrap:\s*anywhere;/u);
  assert.match(page, /\.acceptance-disclosure-summary:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--vscode-focusBorder\)/u);
  assert.match(page, /\.message-text\s*\{[^}]*min-width:\s*0;[^}]*overflow-wrap:\s*anywhere;/u);
  assert.match(page, /@media \(max-width: 780px\)[\s\S]*?\.layout\s*\{[^}]*grid-template-columns:\s*1fr;/u);
});

test("acceptance target opens the subtask and nested acceptance before focus and scroll", () => {
  const page = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const source = page.slice(page.indexOf("function focusPendingAcceptance()"), page.indexOf("function requestOlderMessages()"));
  const calls: string[] = [];
  const nested = { open: false };
  const target = { open: false, parentElement: undefined,
    closest: () => target,
    querySelectorAll: () => [nested],
    matches: () => true,
    firstElementChild: { focus: () => {
      assert.equal(target.open, true);
      assert.equal(nested.open, true);
      calls.push("focus");
    } },
    scrollIntoView: () => { calls.push("scroll"); },
  };
  const context = vm.createContext({
    pendingAcceptanceTarget: "subtask-target", olderMessages: 0,
    document: { getElementById: () => target },
    mainElement: { contains: () => true },
    setSidebarOpen: () => { calls.push("close drawer"); },
    window: { matchMedia: () => ({ matches: true }) },
  });
  vm.runInContext(source + "focusPendingAcceptance();", context);
  assert.deepEqual(calls, ["close drawer", "focus", "scroll"]);
  assert.equal(context.pendingAcceptanceTarget, "");
});

test("classic completion replaces earlier dispatches by ID and preserves other or later dispatches", () => {
  const state = createState({ messageLimit: 100 });
  const member = state.rounds[0].participants[1];
  member.status = "completed";
  member.summary = "权威完成报告全文";
  state.rounds[0].participants.push({ ...member, id: "subtask-2", status: "running", summary: undefined });
  const joined = (id: string, marker: string) => `## 子任务加入：【子任务 1】\n- 成员 ID：${id}\n\n${marker}\n\n`;
  const completed = "## 子任务发言：【子任务 1】\n- 成员 ID：subtask-1\n\n权威完成报告全文\n\n";
  state.chatMarkdown = joined("subtask-1", "第一项旧派发") + joined("subtask-2", "同名第二项派发");
  const timeline = () => buildLoopGroupChatPanelContentPatch(state, 1).timelineHtml;
  assert.match(timeline(), /第一项旧派发/u, "status alone does not remove dispatch without a completion bubble");
  state.chatMarkdown += "## 子任务发言：【子任务 1】\n- 成员 ID：subtask-1\n\n普通发言\n\n";
  assert.match(timeline(), /第一项旧派发/u, "an unmatched report does not remove dispatch");
  state.chatMarkdown += completed;
  const after = timeline();
  assert.doesNotMatch(after, /第一项旧派发/u);
  assert.match(after, /同名第二项派发/u);
  assert.match(after, /data-completion-disclosure="subtask-1"/u);
  assert.match(after, /子任务 1 已完成/u);
  assert.match(after, /权威完成报告全文/u);
  assert.doesNotMatch(after, /<details[^>]*\sopen(?:[\s=>])/u);
  state.chatMarkdown += joined("subtask-1", "第一项后续派发");
  assert.match(timeline(), /第一项后续派发/u, "a later retry is not hidden by an older completion");
  assert.match(timeline(), /普通发言/u);
});

test("omits the Loop+ review switch and hint when the CLI lacks parallel review", () => {
  const projection = projectLoopPlusPanel({
    schedulingMode: "event_driven", loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(), status: "running",
  });
  assert.ok(projection);
  const state = createState({ loopPlus: projection });
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  const patch = buildLoopGroupChatPanelContentPatch(state, 2);

  for (const source of [html, patch.taskPanelHtml]) {
    assert.doesNotMatch(source, /role="switch" data-parallel-review-toggle/u);
    assert.doesNotMatch(source, /当前 CLI 暂不支持并行验收/u);
  }
});

test("projects only a valid persisted route hold marker into Loop+ panel state", () => {
  const base = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const project = (routeCapabilityHold: unknown) => projectLoopPlusPanel({
    schedulingMode: "event_driven",
    loopPlus: { ...base, routeCapabilityHold } as any,
    status: "running",
  });
  const valid = project({
    reason: "awaiting_route_change", code: "CODE", routeFingerprint: "FINGERPRINT", sourceAttemptId: "ATTEMPT",
  });
  assert.ok(valid?.ok);
  assert.deepEqual(valid.routeCapabilityHold, { reason: "awaiting_route_change" });
  const invalid = project({ reason: "awaiting_route_change", code: "", routeFingerprint: "F", sourceAttemptId: "A" });
  assert.equal(invalid?.ok, false);
  assert.match(invalid.error, /snapshot: routeCapabilityHold/u);
});

test("Classic route hold is shown with the existing continue and stop controls", () => {
  const hold = {
    reason: "awaiting_route_change",
    code: "PRIVATE_CODE",
    routeFingerprint: "PRIVATE_FINGERPRINT",
    sourceAttemptId: "PRIVATE_ATTEMPT",
  };
  const state = createState({ loopPlus: undefined, routeCapabilityHold: hold });
  const page = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  assert.match(page, /当前模型\/API 协议无法运行此子任务，请切换可用路由后继续/u);
  assert.match(page, /data-action="continueTask"/u);
  assert.doesNotMatch(page, /PRIVATE_CODE|PRIVATE_FINGERPRINT|PRIVATE_ATTEMPT/u);

  state.task.canContinue = false;
  state.task.canStop = true;
  assert.match(buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state), /data-action="stopTask"/u);
});

test("labels only valid Loop+ parallel-review decision bubbles as parallel review", () => {
  const parallelReviewSingle = JSON.stringify({ status: "parallel_review", reviewEventId: "event-1" });
  const parallelReviewBatch = JSON.stringify({ status: "parallel_review", reviewEventIds: ["event-1", "event-2"] });
  const parallelReviewWithEstimate = JSON.stringify({
    status: "parallel_review", reviewEventIds: ["event-3"], estimatedRemainingRounds: 1,
  });
  const ordinaryDecision = JSON.stringify({ status: "accept", reviewEventId: "event-1" });
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState({
    loopPlus: projectLoopPlusPanel({ schedulingMode: "event_driven", loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(), status: "running" }),
    chatMarkdown: [
      "## 主任务发言：第 1 轮", parallelReviewSingle,
      "## 主任务发言：第 2 轮", parallelReviewBatch,
      "## 主任务发言：第 3 轮", parallelReviewWithEstimate,
      "## 主任务发言：第 4 轮", ordinaryDecision,
      "## 主任务发言：第 5 轮", JSON.stringify({ status: "wait" }),
      "## 主任务发言：第 6 轮", "{\"status\":\"parallel_review\"",
      "## 主任务发言：第 7 轮", "普通回复中提到 parallel_review 但不是决策。",
      "## 主任务发言：第 8 轮", JSON.stringify({ status: "parallel_review", reviewEventId: "event-1", reviewEventIds: ["event-1"] }),
      "## 验收结果", parallelReviewSingle,
      "## 主任务决策", parallelReviewSingle,
    ].join("\n\n"),
  }));
  const headers = Array.from(html.matchAll(/<article class="message ([^"]*)"[\s\S]*?<header class="bubble-header">\s*<span class="speaker">([^<]+)<\/span>/gu))
    .filter((match) => match[1]?.includes("main-turn") && !match[1]?.includes("thinking"));
  assert.deepEqual(headers.map((header) => header[2]), [
    "并行验收", "并行验收", "并行验收", "主任务", "主任务", "主任务", "主任务", "主任务", "主任务",
  ]);
  const classicHtml = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState({
    loopPlus: undefined,
    chatMarkdown: `## 主任务发言：第 1 轮\n${parallelReviewSingle}`,
  }));
  assert.match(classicHtml, /<span class="speaker">主任务<\/span>/u);
});

test("summarizes nonzero decision counts and marks Loop and Loop+ JSON roots for collapse", () => {
  const loopPlusProjection = projectLoopPlusPanel({
    schedulingMode: "event_driven", loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(), status: "running",
  });
  assert.ok(loopPlusProjection);
  const cases = [
    {
      state: createState({
        loopPlus: undefined,
        chatMarkdown: `## 主任务决策\n${JSON.stringify({
          status: "continue",
          subtasks: [{ id: "a" }, { id: "b" }, { id: "c" }],
          blockedSubtaskActions: [{ action: "continue" }, { action: "skip" }],
        })}`,
      }),
      expected: ["子任务派发 3", "续接阻塞任务 1", "跳过阻塞任务 1"],
    },
    {
      state: createState({
        loopPlus: loopPlusProjection,
        chatMarkdown: `## 主任务发言：第 1 轮\n${JSON.stringify({
          status: "dispatch",
          subtasks: [{ id: "a" }, { id: "b" }, { id: "c" }],
          parallelReview: true,
          reviewEventIds: ["review-a"],
          controls: [{ action: "close" }, { action: "reprompt" }],
          repairSubtaskIds: [],
          reportEventIds: [],
        })}`,
      }),
      expected: ["子任务派发 3", "并行验收 1", "关闭子任务 1", "重派子任务 1"],
    },
  ];

  for (const { state, expected } of cases) {
    const page = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
    const article = Array.from(page.matchAll(/<article class="message [^>]+>[\s\S]*?<\/article>/gu))
      .map((match) => match[0])
      .find((candidate) => candidate.includes("decision-json")) ?? "";
    assert.match(article, /decision-json/u);
    const summaryIndex = article.indexOf('class="decision-json-summary"');
    const bodyIndex = article.indexOf('class="message-text markdown-body"');
    assert.ok(summaryIndex >= 0 && summaryIndex < bodyIndex, "statistics appear above the decision JSON");
    for (const item of expected) assert.ok(article.includes(item), item);
    assert.doesNotMatch(article, /(?:验收回执|子任务返工|报告确认) 0/u);
    assert.match(page, /renderMarkdown\(source, \{ collapseJsonTree: decisionJson \}\)/u);
  }

  const emptySummary = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState({
    loopPlus: undefined,
    chatMarkdown: `## 主任务决策\n${JSON.stringify({ status: "waiting", subtasks: [], reportEventIds: [] })}`,
  }));
  assert.match(emptySummary, /class="message section no-avatar decision-json"/u);
  assert.doesNotMatch(emptySummary, /<div class="decision-json-summary"/u);

  const ordinaryJson = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState({
    loopPlus: undefined,
    chatMarkdown: `## 补充需求\n${JSON.stringify({ visible: true })}`,
  }));
  assert.doesNotMatch(ordinaryJson, /<div class="decision-json-summary"/u);
});

test("labels four- and nine-event main decisions, but leaves over-limit decisions with the main task", () => {
  const projection = projectLoopPlusPanel({
    schedulingMode: "event_driven", loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(), status: "running",
  });
  assert.ok(projection);
  const renderTitles = (count: number): string[] => {
    const decision = JSON.stringify({
      status: "parallel_review",
      reviewEventIds: Array.from({ length: count }, (_, index) => `event-${index + 1}`),
    });
    const state = createState({
      loopPlus: projection,
      chatMarkdown: `## 主任务发言：第 1 轮\n${decision}`,
    });
    const speaker = (html: string) => html.match(/<article class="message [^"]*main-turn[^"]*"[\s\S]*?<span class="speaker">([^<]+)<\/span>/u)?.[1] ?? "";
    return [
      speaker(buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state)),
      speaker(buildLoopGroupChatPanelContentPatch(state, count).timelineHtml),
    ];
  };
  assert.deepEqual(renderTitles(4), ["并行验收", "并行验收"]);
  assert.deepEqual(renderTitles(CLONE_REVIEW_EVENT_MAX), ["并行验收", "并行验收"]);
  assert.deepEqual(renderTitles(CLONE_REVIEW_EVENT_MAX + 1), ["主任务", "主任务"]);
});

test("acceptance-result title follows persisted attempt identity for the complete tagged result", () => {
  const parallelEvent = buildLoopPlusFinishEventId("same-subtask", "parallel-attempt");
  const ordinaryEvent = buildLoopPlusFinishEventId("same-subtask", "ordinary-attempt");
  const state = createState({
    loopPlus: {
      ...projectLoopPlusPanel({ schedulingMode: "event_driven", loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(), status: "running" })!,
      seenAttempts: [
        { subtaskId: "same-subtask", attemptId: "parallel-attempt", disposition: "reviewed", parallelReviewed: true, acceptanceEventId: parallelEvent },
        { subtaskId: "same-subtask", attemptId: "ordinary-attempt", disposition: "reviewed", acceptanceEventId: ordinaryEvent },
      ],
    },
    chatMarkdown: [
      "## 验收结果", `**子任务：同一子任务旧 attempt**\n**整体验收结果：✅ 通过**\n并行 attempt 正文。\n\n${buildLoopGroupChatAcceptanceMetadata([parallelEvent])}\n\n<!-- loop-plus-acceptance-at:2026-12-06T12:00:00.000Z -->`,
      "## 验收结果", `**子任务：同一子任务新 attempt**\n**整体验收结果：❌ 未通过**\n普通 attempt 正文。\n\n${buildLoopGroupChatAcceptanceMetadata([ordinaryEvent])}\n\n<!-- loop-plus-acceptance-at:2026-12-06T12:01:00.000Z -->`,
      "## 验收结果", `**子任务：混合事件**\n**整体验收结果：✅ 通过**\n混合正文。\n\n${buildLoopGroupChatAcceptanceMetadata([parallelEvent, ordinaryEvent])}`,
      "## 验收结果", `**子任务：缺少身份**\n**整体验收结果：✅ 通过**\n无元数据正文。`,
      "## 验收结果", `**子任务：决策形正文**\n**整体验收结果：✅ 通过**\n${JSON.stringify({ status: "parallel_review", reviewEventId: parallelEvent })}`,
      "## 验收结果", `**子任务：仅第一项有身份**\n**整体验收结果：✅ 通过**\n第一项有身份。\n\n${buildLoopGroupChatAcceptanceMetadata([parallelEvent])}\n\n**子任务：第二项缺少身份**\n第二项没有身份。`,
    ].join("\n\n"),
  });
  const initialHtml = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  const patchHtml = buildLoopGroupChatPanelContentPatch(state, 2).timelineHtml;
  const reopenedHtml = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  const loadingPatch = buildLoopGroupChatPanelContentPatch({ ...state, chatMarkdown: "", historyLoading: true }, 3).timelineHtml;
  const delayedHistoryPatch = buildLoopGroupChatPanelContentPatch({ ...state, historyLoading: false }, 4).timelineHtml;
  assert.doesNotMatch(loadingPatch, /<span class="speaker">并行验收<\/span>/u);
  for (const html of [initialHtml, reopenedHtml, patchHtml, delayedHistoryPatch]) {
    const speakers = Array.from(html.matchAll(/<article class="message [^"]*acceptance-result[^"]*"[\s\S]*?<span class="speaker">([^<]+)<\/span>/gu))
      .map((match) => match[1]);
    assert.deepEqual(speakers, ["并行验收", "主任务", "主任务", "主任务", "主任务", "主任务"]);
    assert.match(html, /并行 attempt 正文/u);
    assert.match(html, /普通 attempt 正文/u);
    assert.match(html, /datetime="2026-12-06T12:00:00.000Z"/u);
    assert.match(html, /datetime="2026-12-06T12:01:00.000Z"/u);
    assert.match(html, /acceptance-disclosure/u);
  }
});

test("acceptance-result title includes preamble event identities when every entry is parallel reviewed", () => {
  const firstEvent = buildLoopPlusFinishEventId("first", "parallel-attempt");
  const secondEvent = buildLoopPlusFinishEventId("second", "parallel-attempt");
  const ordinaryEvent = buildLoopPlusFinishEventId("ordinary", "main-attempt");
  const projection = projectLoopPlusPanel({
    schedulingMode: "event_driven", loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(), status: "running",
  })!;
  const state = createState({
    loopPlus: {
      ...projection,
      seenAttempts: [
        { subtaskId: "first", attemptId: "parallel-attempt", disposition: "reviewed", parallelReviewed: true, acceptanceEventId: firstEvent },
        { subtaskId: "second", attemptId: "parallel-attempt", disposition: "reviewed", parallelReviewed: true, acceptanceEventId: secondEvent },
        { subtaskId: "ordinary", attemptId: "main-attempt", disposition: "reviewed", acceptanceEventId: ordinaryEvent },
      ],
    },
    chatMarkdown: [
      "## 验收结果",
      `**整体验收结果：✅ 通过**\n${buildLoopGroupChatAcceptanceMetadata([ordinaryEvent])}\n\n**子任务：第一项**\n${buildLoopGroupChatAcceptanceMetadata([firstEvent])}\n\n**子任务：第二项**\n${buildLoopGroupChatAcceptanceMetadata([secondEvent])}`,
      "## 验收结果",
      `**整体验收结果：✅ 通过**\n${buildLoopGroupChatAcceptanceMetadata(["unknown-event"])}\n\n**子任务：第一项**\n${buildLoopGroupChatAcceptanceMetadata([firstEvent])}\n\n**子任务：第二项**\n${buildLoopGroupChatAcceptanceMetadata([secondEvent])}`,
      "## 验收结果",
      `**整体验收结果：✅ 通过**\n<!-- loop-plus-acceptance:%%% -->\n\n**子任务：第一项**\n${buildLoopGroupChatAcceptanceMetadata([firstEvent])}\n\n**子任务：第二项**\n${buildLoopGroupChatAcceptanceMetadata([secondEvent])}`,
      "## 验收结果",
      `**整体验收结果：✅ 通过**\n\n**子任务：第一项**\n${buildLoopGroupChatAcceptanceMetadata([firstEvent])}\n\n**子任务：第二项**\n${buildLoopGroupChatAcceptanceMetadata([secondEvent])}`,
    ].join("\n\n"),
  });
  const speakerTitles = (html: string) => Array.from(html.matchAll(
    /<article class="message [^"]*acceptance-result[^"]*"[\s\S]*?<span class="speaker">([^<]+)<\/span>/gu,
  ), (match) => match[1]);
  for (const html of [
    buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state),
    buildLoopGroupChatPanelContentPatch(state, 2).timelineHtml,
  ]) {
    assert.deepEqual(speakerTitles(html), ["主任务", "主任务", "主任务", "并行验收"]);
  }
});

test("loading shell waits for the first paint handshake and reveals existing content immediately", async () => {
  const harness = createPanelHarness();
  const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, { onMessage: () => undefined });
  let ready = false;
  const loading = panel.showLoading("task-1", true).then((value) => { ready = value; });
  assert.match(harness.panel.webview.html, /Loop\+ 群聊/u);
  assert.match(harness.panel.webview.html, /正在加载群聊/u);
  assert.doesNotMatch(harness.panel.webview.html, /data-markdown-source|marked\.parse/u);
  await Promise.resolve();
  assert.equal(ready, false);
  await harness.messageHandler({ type: "loopGroupChatChat:loadingReady" });
  await loading;
  assert.equal(ready, true);
  panel.show(createState());
  const html = harness.panel.webview.html;
  assert.equal(await panel.showLoading("task-1", true), true);
  assert.equal(harness.panel.webview.html, html);
  assert.deepEqual(harness.reveal, { column: -1, preserveFocus: true });
  assert.equal(await panel.showLoading("task-1", true, false), true);
  assert.deepEqual(harness.reveal, { column: -1, preserveFocus: false });
});

test("closing a loading shell releases the waiter and ignores an old page after reopening", async () => {
  const harness = createPanelHarness();
  const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, { onMessage: () => undefined });
  const loading = panel.showLoading("task-1", false);
  const oldMessageHandler = harness.messageHandler;
  harness.disposeHandler();
  assert.equal(await loading, false);
  // The harness normally reuses its fake panel; use a distinct identity for this lifecycle check.
  harness.panel = { ...harness.panel };
  const reopened = panel.showLoading("task-1", false);
  let settled = false;
  void reopened.then(() => { settled = true; });
  await oldMessageHandler({ type: "loopGroupChatChat:loadingReady" });
  assert.equal(settled, false);
  await harness.messageHandler({ type: "loopGroupChatChat:loadingReady" });
  assert.equal(await reopened, true);
  panel.showLoadingError(new Error("读取失败"));
  assert.deepEqual(harness.messages.at(-1), { type: "loopGroupChatChat:loadingError", error: "读取失败" });
});

test("initial Markdown mounting yields between batches and completes every connected bubble", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const source = html.slice(html.indexOf("function mountGroupChatMarkdown("));
  // Only execute the mounting function; following helpers are unrelated to this regression.
  const end = source.indexOf("            mountBatch();") + "            mountBatch();\n          }".length;
  const queued: Array<() => void> = [];
  let now = 0;
  let completed = 0;
  let mounted = 0;
  const elements = Array.from({ length: 30 }, (_, index) => ({
    isConnected: index !== 10,
    innerHTML: "",
    querySelectorAll: () => [],
    getAttribute: () => `内容${index}`,
    removeAttribute: () => undefined,
  }));
  const mount = new Function("window", "performance", "renderMarkdown", "mountJsonTreeHosts", "chatMarkdownSources", `${source.slice(0, end)}; return mountGroupChatMarkdown;`)(
    { setTimeout: (callback: () => void) => queued.push(callback) },
    { now: () => now++ },
    (text: string) => text,
    () => { mounted += 1; },
    new WeakMap(),
  );
  mount({ querySelectorAll: () => elements }, () => { completed += 1; });
  assert.ok(mounted > 0 && mounted < 29);
  assert.equal(completed, 0);
  while (queued.length) queued.shift()!();
  assert.equal(mounted, 29);
  assert.equal(completed, 1);
  mount({ querySelectorAll: () => [] }, () => { completed += 1; });
  assert.equal(completed, 2);
});

for (const { status, label, statusClass } of [
  { status: "running", label: "运行中", statusClass: "member-status-running" },
  { status: "waiting", label: "等待中", statusClass: "member-status-pending" },
  { status: "awaiting_patrol", label: "等待中", statusClass: "member-status-pending" },
  { status: "pending", label: "待启动", statusClass: "member-status-pending" },
  { status: "completed", label: "已完成", statusClass: "member-status-passed" },
  { status: "skipped", label: "已跳过", statusClass: "member-status-inactive" },
  { status: "blocked", label: "已阻塞", statusClass: "member-status-pending" },
  { status: "needs-review", label: "待复核", statusClass: "member-status-pending" },
  { status: "error", label: "执行失败", statusClass: "member-status-failed" },
  { status: "failed", label: "执行失败", statusClass: "member-status-failed" },
  { status: "stopped", label: "已停止", statusClass: "member-status-inactive" },
]) {
  test(`localizes and colors classic Loop member status ${status} in initial HTML and patches`, () => {
    const state = createState();
    for (const participant of state.rounds[0].participants) {
      participant.status = status;
    }
    const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
    const patch = buildLoopGroupChatPanelContentPatch(state, 1);

    for (const content of [html, patch.rosterPanelHtml]) {
      const statusPattern = new RegExp(`<span class="${statusClass}">${label}</span>`, "gu");
      assert.equal((content.match(statusPattern) ?? []).length, 2);
      assert.doesNotMatch(content, new RegExp(`<div class="member-meta"[^>]*>${status}</div>`, "u"));
    }
  });
}

test("interrupted member resume affordance stays adjacent, keyboard-operable, and compact", () => {
  const state = createState();
  const member = state.rounds[0].participants[1];
  member.status = "waiting_continuation";
  member.resumeTarget = { round: 2, sessionToken: "opaque-host-token" };
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  const roster = buildLoopGroupChatPanelContentPatch(state, 1).rosterPanelHtml;
  for (const content of [html, roster]) {
    assert.match(content, /<span class="member-status-line"><span class="member-status-inactive">已中断，等待续跑<\/span><button class="member-resume-button" type="button"[^>]*title="续跑此子任务" aria-label="子任务 1：续跑此子任务">↻<\/button><\/span>/u);
    assert.doesNotMatch(content, /<button class="member-resume-button"[^>]*>[^<]*<button/u);
  }
  assert.match(html, /\.member-resume-button:focus-visible\s*\{[^}]*outline: 1px solid var\(--vscode-focusBorder\)/u);
  assert.match(html, /\.member-status-line\s*\{[^}]*display: inline-flex;[^}]*gap: 4px/u);
  assert.match(html, /\.member-resume-button\s*\{[^}]*width: 20px;[^}]*height: 18px/u);
  assert.match(html, /target\.disabled = true;[\s\S]*target\.textContent = "…";[\s\S]*aria-label", "正在续跑此子任务"/u);
  assert.match(html, /resumeInterruptedSubtaskSettled[\s\S]*message\.result !== "failed"[\s\S]*button\.disabled = false[\s\S]*data-resume-aria-label[\s\S]*\.focus\(\{ preventScroll: true \}\)/u);
  assert.match(html, /<div class="member-meta"[^>]*data-resume-task-id="task-123456789abcdef"[^>]*data-resume-subtask-id="subtask-1"[^>]*tabindex="-1"/u);
});

test("interrupted member without a host-confirmed resumable session has no resume affordance", () => {
  const state = createState();
  state.rounds[0].participants[1].status = "waiting_continuation";
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  assert.doesNotMatch(html, /data-action="resumeInterruptedSubtask"/u);
});

for (const mode of ["Loop", "Loop+"] as const) {
  test(`${mode}: roster pins the main task and orders active and finished subtasks by descending number`, () => {
    const state: Parameters<typeof buildLoopGroupChatPanelContentPatch>[0] = createState(mode === "Loop+" ? {
      loopPlus: projectLoopPlusPanel({
        schedulingMode: "event_driven", status: "running", loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(),
      }),
    } : {});
    const participants = state.rounds[0].participants;
    const statuses = mode === "Loop+"
      ? ["queued_review", "acceptance_passed", "waiting_split", "split", "repairing", "acceptance_cancelled", "waiting_repair", "no_acceptance", "execution_completed", "closed"]
      : ["running", "completed", "pending", "skipped", "blocked", "completed", "waiting_continuation", "skipped", "pending", "completed"];
    participants.splice(1);
    const labels = (html: string) => Array.from(
      html.matchAll(/(?:<h3>|<div class="member-name">)([^<]+)/gu), match => match[1],
    );
    assert.deepEqual(labels(buildLoopGroupChatPanelContentPatch(state, 0).rosterPanelHtml), ["主任务"]);
    for (const [index, status] of statuses.entries()) {
      participants.push({ id: `task-${index + 1}`, title: `子任务 ${index + 1}`, role: "subtask", status });
    }
    const initialRoster = buildLoopGroupChatPanelContentPatch(state, 1).rosterPanelHtml;
    const activeLabels = ["子任务 9", "子任务 7", "子任务 5", "子任务 3", "子任务 1"];
    const finishedLabels = ["子任务 10", "子任务 8", "子任务 6", "子任务 4", "子任务 2"];
    assert.deepEqual(labels(initialRoster), ["主任务", "活动任务", ...activeLabels, "完结任务", ...finishedLabels]);
    assert.ok(buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state).includes(initialRoster));

    participants[5].status = mode === "Loop+" ? "acceptance_passed" : "completed";
    participants[9].status = mode === "Loop+" ? "acceptance_passed" : "completed";
    assert.deepEqual(labels(buildLoopGroupChatPanelContentPatch(state, 2).rosterPanelHtml), [
      "主任务", "活动任务", "子任务 7", "子任务 3", "子任务 1",
      "完结任务", "子任务 10", "子任务 9", "子任务 8", "子任务 6", "子任务 5", "子任务 4", "子任务 2",
    ]);
    assert.deepEqual(participants.slice(1).map(member => member.id), statuses.map((_, index) => `task-${index + 1}`));
  });
}

test("aligns clickable and static roster members with shared spacing and centered avatars", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const memberStyles = html.match(/\.member \{([^}]+)\}/u)?.[1] ?? "";
  const clickableStyles = html.match(/\.member-acceptance-link \{([^}]+)\}/u)?.[1] ?? "";

  assert.match(memberStyles, /display: grid;/u);
  assert.match(memberStyles, /grid-template-columns: 28px minmax\(0, 1fr\);/u);
  assert.match(memberStyles, /align-items: center;/u);
  assert.match(memberStyles, /width: 100%;/u);
  assert.match(memberStyles, /padding: 4px;/u);
  assert.doesNotMatch(clickableStyles, /(?:padding|margin|gap|align-items|grid-template-columns):/u);
  assert.match(clickableStyles, /border: 0;/u);
  assert.match(clickableStyles, /text-align: left;/u);
});

test("uses theme colors for member statuses and preserves the Loop+ completion label", () => {
  const state = createState({
    loopPlus: { ok: false, schedulingMode: "event_driven", activity: "invalid", phase: "invalid", error: "missing" },
  });
  state.rounds[0].participants[0].status = "completed";
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);

  assert.match(html, /<span class="member-status-passed">已收口<\/span>/u);
  assert.match(html, /\.member-status-running,[^}]*--vscode-charts-blue/u);
  assert.match(html, /\.member-status-passed\s*\{[^}]*--vscode-charts-green/u);
  assert.match(html, /\.member-status-pending,[^}]*--vscode-charts-orange/u);
  assert.match(html, /\.member-status-inactive\s*\{[^}]*--vscode-descriptionForeground/u);
});

test("escapes unknown member statuses and omits an empty roster", () => {
  const state = createState();
  state.rounds[0].participants[0].status = "<custom-status>";
  const patch = buildLoopGroupChatPanelContentPatch(state, 1);

  assert.match(patch.rosterPanelHtml, /&lt;custom-status&gt;/u);
  assert.doesNotMatch(patch.rosterPanelHtml, /<custom-status>/u);
  assert.equal(buildLoopGroupChatPanelContentPatch(createState({ rounds: [] }), 1).rosterPanelHtml, "");
});

test("omits the bottom status bar while preserving classic Loop roster updates", () => {
  const state = createState();
  const [round] = state.rounds;
  round.participants.push(
    { id: "pending", role: "subtask", title: "待启动任务", status: "pending", blockingDependencyLabels: ["前置子任务"] },
    { id: "blocked", role: "subtask", title: "阻塞任务", status: "blocked" },
  );
  const patch = buildLoopGroupChatPanelContentPatch(state, 1);
  assert.match(patch.taskPanelHtml, /<h2>任务状态<\/h2>/u);
  assert.match(patch.taskPanelHtml, /data-loop-count="pending">待启动 1<\/span>/u);
  assert.match(patch.taskPanelHtml, /data-loop-count="blocked">已阻塞 1<\/span>/u);
  assert.match(patch.rosterPanelHtml, /依赖\[前置子任务\]/u);
  assert.equal("statusBarHtml" in patch, false);
  assert.match(patch.rosterPanelHtml, /member-status-running/u);
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  assert.doesNotMatch(html, /<h2>任务<\/h2>/u);
  assert.doesNotMatch(html, /statusBarSlot|chat-status-bar|chat-status-item|子任务状态汇总/u);

  state.rounds.push({
    ...round,
    key: "execution-3",
    participants: [{ ...round.participants[1], status: "completed", updatedAt: 3 }],
  });
  const updated = buildLoopGroupChatPanelContentPatch(state, 2);
  assert.match(updated.rosterPanelHtml, /member-name">子任务 1<\/div>\s*<div class="member-meta"[^>]*><span class="member-status-passed">已完成<\/span>/u);
  assert.match(updated.rosterPanelHtml, /member-status-passed/u);
  assert.match(updated.taskPanelHtml, /data-loop-count="completed">已完成 1<\/span>/u);
  assert.doesNotMatch(buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, { ...state, error: "加载失败" }), /statusBarSlot|chat-status-bar/u);
});

test("classic Loop task status appears above members and uses their latest status once", () => {
  const state = createState();
  const [round] = state.rounds;
  round.participants.push(
    { id: "pending", role: "subtask", title: "待启动", status: "pending" },
    { id: "skipped", role: "subtask", title: "已跳过", status: "skipped" },
    { id: "other", role: "observer", title: "观察者", status: "running" },
  );
  state.rounds.push({ ...round, key: "latest", participants: [
    { ...round.participants[1], status: "completed", updatedAt: 20 },
  ] });
  state.rounds.push({ ...round, key: "older", participants: [
    { ...round.participants[1], status: "running", updatedAt: 10 },
  ] });
  const patch = buildLoopGroupChatPanelContentPatch(state, 1);
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  assert.ok(html.includes(patch.taskPanelHtml));
  assert.ok(html.indexOf(patch.taskPanelHtml) < html.indexOf(patch.rosterPanelHtml));
  for (const [status, count] of Object.entries({ running: 1, pending: 1, blocked: 0, completed: 1, skipped: 1 })) {
    assert.match(patch.taskPanelHtml, new RegExp(`data-loop-count="${status}">[^<]+ ${count}</span>`));
  }
  assert.match(patch.taskPanelHtml, /data-loop-mode="classic" data-loop-status="running"/u);
  assert.match(patch.taskPanelHtml, /data-loop-field="activity">[\s\S]*?meta-value">运行中<\/div>/u);
  assert.doesNotMatch(patch.taskPanelHtml, /验收|修复中|等待返修|拆分|data-loop-plus-(?:mode|count|field)/u);
  assert.match(patch.taskPanelHtml, /data-loop-plus-tone="empty" data-loop-count="blocked"/u);
});

test("classic Loop empty task keeps zero counts and safely renders unknown task statuses", () => {
  const state = createState({ rounds: [] });
  state.task.status = '<unknown-status>';
  const panel = buildLoopGroupChatPanelContentPatch(state, 1).taskPanelHtml;
  assert.equal((panel.match(/data-loop-count=/gu) ?? []).length, 5);
  assert.equal((panel.match(/data-loop-plus-tone="empty"/gu) ?? []).length, 5);
  assert.match(panel, /meta-value">&lt;unknown-status&gt;<\/div>/u);
  assert.doesNotMatch(panel, /<unknown-status>|验收/u);
});

test("classic Loop status patch reflects interruption, review, failure, stop and completion", () => {
  const state = createState();
  const [main, subtask] = state.rounds[0].participants;
  for (const [status, label] of [
    ["needs-review", "待复核"], ["error", "执行失败"], ["stopped", "已停止"], ["completed", "已完成"],
  ]) {
    state.task.status = main.status = status;
    subtask.status = status === "completed" ? "completed" : "waiting_continuation";
    const panel = buildLoopGroupChatPanelContentPatch(state, 2).taskPanelHtml;
    assert.match(panel, new RegExp(`meta-value">${label}</div>`));
    assert.match(panel, new RegExp(`data-loop-count="${status}">${label} ${status === "completed" ? 2 : 1}</span>`));
    if (status !== "completed") {
      assert.match(panel, /data-loop-count="waiting_continuation">已中断，等待续跑 1<\/span>/u);
      assert.match(panel, /data-loop-count="completed">已完成 0<\/span>/u);
    } else {
      assert.doesNotMatch(panel, /data-loop-count="(?:waiting_continuation|needs-review|error|stopped)"/u);
    }
  }
  main.status = "error";
  subtask.status = "failed";
  assert.match(buildLoopGroupChatPanelContentPatch(state, 3).taskPanelHtml, /data-loop-count="error">执行失败 2<\/span>/u);
});

function createLongChatState(count: number, overrides: any = {}) {
  const state = createState(overrides);
  return {
    ...state,
    task: { ...state.task, status: "completed" },
    chatMarkdown: Array.from({ length: count }, (_, index) => `## 主任务发言：第 ${index + 1} 轮\n群聊消息编号${String(index + 1).padStart(4, "0")}\n`).join("\n"),
  };
}

test("group chat initial HTML and content patches render only the newest bounded batch", () => {
  const state = createLongChatState(499);
  const patch = buildLoopGroupChatPanelContentPatch(state, 1);
  assert.equal((patch.timelineHtml.match(/<article class="message /g) ?? []).length, 375);
  assert.doesNotMatch(patch.timelineHtml, /class="tag"/u);
  assert.doesNotMatch(patch.timelineHtml, /copy-chat-bubble|复制消息/u);
  assert.doesNotMatch(patch.timelineHtml, /群聊消息编号0125/u);
  assert.match(patch.timelineHtml, /群聊消息编号0126/u);
  assert.match(patch.timelineHtml, /群聊消息编号0499/u);
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  assert.equal((html.match(/<article class="message /g) ?? []).length, 375);
  assert.match(html, /data-markdown-source="Review the implementation &amp; escape &lt;tags&gt;\./u);
  assert.equal((buildLoopGroupChatPanelContentPatch(createLongChatState(498), 1).timelineHtml.match(/<article class="message /g) ?? []).length, 499);
  assert.equal((buildLoopGroupChatPanelContentPatch(createLongChatState(1000), 1).timelineHtml.match(/<article class="message /g) ?? []).length, 376);
  assert.equal(state.chatMarkdown.match(/## 主任务发言/g)?.length, 499);
});

test("group chat counts live thinking bubbles and does not restore the pruned prefix when they finish", () => {
  const state = createLongChatState(198, { messageLimit: 200 });
  state.task.status = "running";
  const window = { start: 0 };
  const running = buildLoopGroupChatPanelContentPatch(state, 1, window);
  assert.equal((running.timelineHtml.match(/<article class="message /g) ?? []).length, 150);
  assert.match(running.timelineHtml, /data-markdown-source="Review the implementation &amp; escape &lt;tags&gt;\./u);
  assert.match(running.timelineHtml, /data-thinking-kind="main"/u);
  state.task.status = "completed";
  const completed = buildLoopGroupChatPanelContentPatch(state, 2, window);
  assert.equal((completed.timelineHtml.match(/<article class="message /g) ?? []).length, 149);
  assert.match(completed.timelineHtml, /data-markdown-source="Review the implementation &amp; escape &lt;tags&gt;\./u);
  assert.doesNotMatch(completed.timelineHtml, /群聊消息编号0049/u);
  state.messageLimit = 400;
  assert.match(buildLoopGroupChatPanelContentPatch(state, 3, window).timelineHtml, /群聊消息编号0001/u);
});

test("group chat applies custom and minimum limits to Loop+ as well as classic Loop", () => {
  const loopPlus = { ok: false, schedulingMode: "event_driven", error: "invalid" };
  for (const projection of [undefined, loopPlus]) {
    const state = createLongChatState(9, { messageLimit: 10, loopPlus: projection });
    const patch = buildLoopGroupChatPanelContentPatch(state, 1);
    assert.equal((patch.timelineHtml.match(/<article class="message /g) ?? []).length, 7);
    state.messageLimit = 1;
    const minimum = buildLoopGroupChatPanelContentPatch(state, 2);
    assert.equal((minimum.timelineHtml.match(/<article class="message /g) ?? []).length, 2);
    assert.doesNotMatch(minimum.timelineHtml, /class="tag"/u);
    assert.doesNotMatch(minimum.timelineHtml, /copy-chat-bubble|复制消息/u);
    assert.match(minimum.timelineHtml, /群聊消息编号0009/u);
  }
});

test("panel instances retain the cursor across patches and reset it for a different task or setting", () => {
  const harness = createPanelHarness();
  const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, { onMessage: () => undefined });
  panel.show(createLongChatState(199, { messageLimit: 200 }));
  assert.equal((harness.panel.webview.html.match(/<article class="message /g) ?? []).length, 150);
  harness.messageHandler({ type: "loopGroupChatChat:domReady", generation: 1 });
  const next = createLongChatState(198, { messageLimit: 200 });
  panel.update(next);
  assert.equal((harness.messages.at(-1).timelineHtml.match(/<article class="message /g) ?? []).length, 149);
  panel.update({ ...next, messageLimit: 400 });
  assert.equal((harness.messages.at(-1).timelineHtml.match(/<article class="message /g) ?? []).length, 199);
  panel.update(createLongChatState(249, { messageLimit: 200 }));
  assert.doesNotMatch(harness.messages.at(-1).timelineHtml, /群聊消息编号0099/u);
  panel.update({ ...next, task: { ...next.task, id: "other-task" } });
  assert.match(harness.messages.at(-1).timelineHtml, /群聊消息编号0001/u);
  harness.disposeHandler();
  panel.show(next);
  assert.match(harness.panel.webview.html, /群聊消息编号0001/u);
});

test("Loop and Loop+ preserve supplemental requirements in initial HTML and incremental cleanup", () => {
  const loopPlus = { ok: false, schedulingMode: "event_driven", error: "invalid" };
  for (const projection of [undefined, loopPlus]) {
    const state = createLongChatState(9, { messageLimit: 10, loopPlus: projection });
    const appendRequirements = (chatMarkdown: string) => `## 补充需求\n请保留早期补充需求。\n\n${chatMarkdown}\n\n## 补充需求\n请保留最新补充需求。\n`;
    state.chatMarkdown = appendRequirements(state.chatMarkdown);
    const window = { start: 0 };
    const patch = buildLoopGroupChatPanelContentPatch(state, 1, window);
    const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);

    for (const content of [html, patch.timelineHtml]) {
      assert.match(content, /data-markdown-source="Review the implementation &amp; escape &lt;tags&gt;\./u);
      assert.match(content, /请保留早期补充需求。/u);
      assert.match(content, /请保留最新补充需求。/u);
      assert.doesNotMatch(content, /群聊消息编号0002/u);
      assert.ok(content.indexOf('data-markdown-source="请保留早期补充需求。"') < content.indexOf('data-markdown-source="群聊消息编号0004"'));
      assert.equal((content.match(/<article class="message /g) ?? []).length, 9);
    }

    const refreshed = buildLoopGroupChatPanelContentPatch(state, 2, window);
    assert.equal(refreshed.timelineHtml, patch.timelineHtml);
    state.chatMarkdown = appendRequirements(createLongChatState(12).chatMarkdown);
    const next = buildLoopGroupChatPanelContentPatch(state, 3, window);
    assert.match(next.timelineHtml, /请保留早期补充需求。/u);
    assert.match(next.timelineHtml, /请保留最新补充需求。/u);
    assert.match(next.timelineHtml, /群聊消息编号0012/u);
    assert.doesNotMatch(next.timelineHtml, /群聊消息编号0005/u);
    assert.equal((next.timelineHtml.match(/<article class="message /g) ?? []).length, 9);

    state.messageLimit = 1;
    const minimum = buildLoopGroupChatPanelContentPatch(state, 4, window);
    assert.match(minimum.timelineHtml, /请保留早期补充需求。/u);
    assert.match(minimum.timelineHtml, /请保留最新补充需求。/u);
    assert.match(minimum.timelineHtml, /data-markdown-source="Review the implementation &amp; escape &lt;tags&gt;\./u);
    assert.equal((minimum.timelineHtml.match(/<article class="message /g) ?? []).length, 3);
    assert.doesNotMatch(minimum.timelineHtml, /群聊消息编号/u);
  }
});

test("renders five progress bands beside stop and keeps subtitles limited to the task ID", () => {
  for (const loopPlus of [undefined, { ok: false, schedulingMode: "event_driven", error: "invalid" }]) {
    for (const progressPercent of [0, 19, 20, 39, 40, 59, 60, 79, 80, 99, 100]) {
      const state = createState({ loopPlus });
      state.task.progressPercent = progressPercent;
      state.task.canContinue = false;
      state.task.canStop = true;
      const band = Math.min(4, Math.floor(progressPercent / 20));
      const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
      const patch = buildLoopGroupChatPanelContentPatch(state, progressPercent);
      assert.equal(patch.subtitleText, state.task.id);
      assert.ok(html.includes(`<p id="panelSubtitle">${state.task.id}</p>`));
      const badge = `data-progress-band="${band}" role="progressbar" aria-label="总体进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progressPercent}">${progressPercent}%</span>`;
      assert.ok(patch.progressControlsHtml.includes(badge));
      assert.ok(html.includes(patch.progressControlsHtml));
      assert.match(patch.progressControlsHtml, /class="progress-controls"><span[^>]+>\d+%<\/span><button[^>]+data-action="stopTask"[^>]*>中止<\/button><\/div>/u);
      assert.equal(patch.actionsHtml, buildLoopGroupChatPanelContentPatch({ ...state, task: { ...state.task, progressPercent: 5 } }, 101).actionsHtml);
    }
  }
  const state = createState();
  assert.match(buildLoopGroupChatPanelContentPatch(state, 0).progressControlsHtml, /aria-valuenow="0">0%/u);
  assert.doesNotMatch(buildLoopGroupChatPanelContentPatch(state, 0).progressControlsHtml, /data-action="stopTask"/u);
});

test("shows the stop action beside continuation when main compaction can be cancelled", () => {
  const state = createState();
  state.task.canContinue = true;
  const continuationOnly = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  assert.match(continuationOnly, /data-action="continueTask"/u);
  assert.doesNotMatch(continuationOnly, /data-action="stopTask"/u);

  state.task.canStopMainCompaction = true;
  const bothActions = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  assert.match(bothActions, /data-action="continueTask"/u);
  assert.match(bothActions, /data-action="stopTask"/u);
});

test("shows Loop-style execution animation for Loop+ runtime work without reusing a classic active speaker", () => {
  const loopPlus = {
    ok: true as const,
    schedulingMode: "event_driven" as const,
    activity: "reviewing" as const,
    phase: "reviewing" as const,
    wakePending: false,
    currentReview: {
      eventId: "loop-plus-finish#1:A3:a-1",
      subtaskId: "A",
      attemptId: "a-1",
      outcome: "completed" as const,
      detail: "<i>report</i>",
    },
    activeReviewEventIds: ["loop-plus-finish#1:A3:a-1"],
    reviewQueue: [{
      eventId: "loop-plus-finish#1:B3:b-1",
      subtaskId: "B",
      attemptId: "b-1",
      outcome: "failed" as const,
      detail: null,
    }],
    currentReviewCount: 1,
    reviewQueueCount: 1,
    visibleReviewCount: 2,
    running: [{ subtaskId: "D", attemptId: "d-1", title: null, state: "running" as const }],
    pending: [{ subtaskId: "E", attemptId: "e-1", title: "Echo", state: "pending" as const }],
    runningCount: 1,
    pendingCount: 1,
    seenAttempts: [],
  };
  {
    const page = buildLoopGroupChatPanelHtml(
      { cspSource: "self" } as any,
      createState({
        loopPlus,
        task: { ...createState().task, status: "running", currentRound: 9, canStop: true, canContinue: false },
        rounds: [{
          key: "execution-1",
          kind: "execution",
          loopRound: 9,
            status: "running",
          startedAt: Date.now(),
          activeSpeaker: { kind: "main", id: "main", title: "Main task" },
          participants: [
            { id: "main", title: "Main task", role: "main", status: "reviewing" },
            { id: "D", title: "Delta", role: "subtask", status: "running" },
          ],
        }],
        chatMarkdown: "# Loop chat\n",
      }),
    );
    assert.match(page, /<h1 id="panelHeading">Loop\+ 群聊<\/h1>/u);
    assert.doesNotMatch(page, /data-loop-plus-list=|data-loop-plus-role=/u);
    const loopPlusPanel = page.match(/<section class="panel" data-loop-plus-mode="event_driven"[\s\S]*?<\/section>/u)?.[0] ?? "";
    assert.match(loopPlusPanel, /data-loop-plus-field="activity"/u);
    assert.doesNotMatch(loopPlusPanel, /data-loop-plus-count="(?:current|reviewed)"|>当前项<|>验收结果<|data-loop-plus-activity=/u);
    assert.match(loopPlusPanel, /验收中（A）。/u);
    assert.doesNotMatch(page, /<h2>(?:当前验收|待验收队列|仍在运行|待启动|验收结果)<\/h2>/u);
    assert.doesNotMatch(page, /<i>report<\/i>|&lt;i&gt;report&lt;\/i&gt;/u);
    assert.match(page, /data-thinking-kind="subtask" data-thinking-id="D" data-thinking-attempt="d-1"/u);
    assert.match(page, /data-thinking-kind="main" data-thinking-id="main"/u);
    assert.match(page, /typing-dots/u);
    assert.match(page, /Delta 思考中[\s\S]*Main task 思考中/u);
    assert.doesNotMatch(page, /<div class="meta-label">当前轮次<\/div>/u);
    assert.match(page, /<button[^>]*data-action="stopTask"/u);
    assert.doesNotMatch(page, /<button[^>]*data-action="continueTask"/u);
    assert.match(page, /data-action="acceptancePlan"[^>]*>验收方案<\/button>/u);
    const completedPage = buildLoopGroupChatPanelHtml(
      { cspSource: "self" } as any,
      createState({
        loopPlus,
        task: { ...createState().task, status: "completed", currentRound: 9, canStop: false, canContinue: false },
      }),
    );
    assert.doesNotMatch(completedPage, /<button[^>]*data-action="acceptancePlan"/u);
    assert.match(page, /id="acceptancePlanOverlay"/u);
    assert.match(page, /id="confirmAcceptancePlan"[^>]*>保存到当前任务<\/button>/u);
    assert.match(page, /id="saveAcceptancePlan"[^>]*>保存模板并应用<\/button>/u);
    assert.match(page, /id="acceptancePlanBaselineCheck"[^>]*disabled/u);
    assert.match(page, /loopGroupChatChat:updateAcceptancePlan/u);
  }
});

test("keeps a paused Loop+ review from looking active while a running subtask still animates", () => {
  const loopPlus = {
    ok: true as const,
    schedulingMode: "event_driven" as const,
    activity: "paused" as const,
    phase: "reviewing" as const,
    wakePending: false,
    currentReview: {
      eventId: "loop-plus-finish#1:A3:a-1",
      subtaskId: "A",
      attemptId: "a-1",
      outcome: "completed" as const,
      detail: null,
    },
    reviewQueue: [{
      eventId: "loop-plus-finish#1:B3:b-1",
      subtaskId: "B",
      attemptId: "b-1",
      outcome: "failed" as const,
      detail: null,
    }],
    currentReviewCount: 1,
    reviewQueueCount: 1,
    visibleReviewCount: 2,
    running: [{ subtaskId: "D", attemptId: "d-1", title: "Delta", state: "running" as const }],
    pending: [{ subtaskId: "E", attemptId: "e-1", title: "Echo", state: "pending" as const }],
    runningCount: 1,
    pendingCount: 1,
    seenAttempts: [],
  };
  {
    const page = buildLoopGroupChatPanelHtml(
      { cspSource: "self" } as any,
      createState({
        loopPlus,
        task: { ...createState().task, status: "needs-review", canContinue: true, canStop: false },
        rounds: [{
          key: "execution-1",
          kind: "execution",
          loopRound: 4,
            status: "reviewing",
          startedAt: Date.now(),
          activeSpeaker: { kind: "main", id: "main", title: "Main task" },
          participants: [
            { id: "main", title: "Main task", role: "main", status: "paused" },
            { id: "A", title: "Alpha", role: "subtask", status: "held_review" },
          ],
        }],
        chatMarkdown: "# Loop chat\n",
      }),
    );
    assert.match(page, /data-loop-plus-status="paused"/u);
    assert.match(page, /data-loop-plus-phase="reviewing"/u);
    assert.doesNotMatch(page, /data-loop-plus-list=|data-loop-plus-role=/u);
    assert.doesNotMatch(page, /<h2>(?:当前验收|待验收队列|仍在运行|待启动|验收结果)<\/h2>/u);
    assert.match(page, /data-thinking-kind="subtask" data-thinking-id="D" data-thinking-attempt="d-1"/u);
    assert.match(page, /Delta 思考中/u);
    assert.doesNotMatch(page, /data-thinking-kind="main"|Main task 思考中|member-status-reviewing">验收中|验收中（/u);
    assert.match(page, /<button[^>]*data-action="continueTask"/u);
    assert.doesNotMatch(page, /<button[^>]*data-action="stopTask"/u);
    assert.match(page, /任务已暂停。十分钟巡检仅在 AI 助手中主任务标签仍打开且中断不超过一小时时自动恢复/u);
    assert.match(page, /任务已暂停，未完成/u);
  }
});

test("renders actual Loop+ main-model activity beside a running subtask", () => {
  const page = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    createState({
      loopPlus: {
        ok: true,
        schedulingMode: "event_driven",
        activity: "running",
        phase: "running",
        wakePending: false,
        currentReview: null,
        reviewQueue: [],
        currentReviewCount: 0,
        reviewQueueCount: 0,
        visibleReviewCount: 0,
        running: [{ subtaskId: "D", attemptId: "d-1", title: "Delta", state: "running" }],
        pending: [],
        runningCount: 1,
        pendingCount: 0,
        seenAttempts: [],
      },
      rounds: [{
        key: "execution-1",
        kind: "execution",
        loopRound: 2,
        status: "running",
        startedAt: Date.now(),
        participants: [
          { id: "main", title: "主任务", role: "main", status: "running" },
          { id: "D", title: "Delta", role: "subtask", status: "running" },
        ],
      }],
    }),
  );

  assert.match(page, /data-loop-plus-status="running"/u);
  assert.match(page, /data-loop-plus-field="activity">[^\n]*class="meta-value">运行中<\/div>/u);
  assert.match(page, /data-thinking-kind="main" data-thinking-id="main"/u);
  assert.match(page, /data-thinking-kind="subtask" data-thinking-id="D" data-thinking-attempt="d-1"/u);
  assert.match(page, /Delta 思考中[\s\S]*主任务 思考中/u);
});

test("renders communication file paths as preview links and posts markdown preview results", () => {
  const filePath = "/Users/demo/.sinitek_cli/loop-communications/task-1/subtasks/round-1-demo.md";
  const html = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    createState({
      chatMarkdown: [
        "# Loop 主从群聊记录",
        "",
        "## 子任务加入：【子任务 4】",
        [
          "- 成员 ID：chain-scenario-architecture",
          `- 沟通文件：${filePath}`,
          "- 说明：<b>keep</b>",
        ].join("\n"),
      ].join("\n"),
    }),
  );
  assert.match(html, new RegExp(`data-action="openCommunicationFile"[^>]*data-file-path="${escapeRegExp(filePath)}"`));
  const previewStart = html.indexOf('<div id="filePreviewBackdrop"');
  assert.ok(previewStart >= 0);
  const preview = html.slice(previewStart, html.indexOf('<div class="layout">', previewStart));
  assert.match(preview, /class="dialog-header"[\s\S]*id="filePreviewClose"[^>]*aria-label="关闭"><svg/u);
  assert.equal([...preview.matchAll(/<button\b/gu)].length, 1);
  assert.doesNotMatch(preview, /class="dialog-actions"/u);
  assert.match(html, /查看沟通文件/u);
  assert.match(html, /loopGroupChatChat:openCommunicationFile/u);
  assert.match(html, /&lt;b&gt;keep&lt;\/b&gt;/u);

  const harness = createPanelHarness();
  const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, { onMessage: () => undefined });
  panel.postCommunicationFilePreview({
    type: "loopGroupChatChat:communicationFile",
    requestId: "early",
    path: filePath,
    ok: false,
    error: "missing",
  });
  panel.show(createState());
  panel.postCommunicationFilePreview({
    type: "loopGroupChatChat:communicationFile",
    requestId: "req-1",
    path: filePath,
    ok: true,
    html: "<h1>标题</h1>",
  });
  assert.deepEqual(harness.messages, [{
    type: "loopGroupChatChat:communicationFile",
    requestId: "req-1",
    path: filePath,
    ok: true,
    html: "<h1>标题</h1>",
  }]);
});

test("renders the main-task clarification form for the group chat", () => {
  const clarification = {
    interactionId: "clarify-loop",
    title: "需要确认需求",
    instruction: "请选择本次范围",
    submitLabel: "提交",
    cancelLabel: "拒绝",
    formFields: [{
      id: "scope",
      label: "范围",
      type: "radio",
      required: true,
      options: [
        { label: "只改接口", value: "api" },
        { label: "接口和调用方", value: "all" },
      ],
    }],
  };
  const html = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    createState({ clarification }),
  );
  assert.match(html, /id="clarificationDialogBackdrop"/);
  assert.match(html, /需要确认需求/);
  assert.match(html, /data-submit-type="loopGroupChatChat:submitClarification"/);
  assert.match(html, /data-reject-type="loopGroupChatChat:rejectClarification"/);
  assert.match(html, /id="clarificationDialogReject"[^>]*aria-label="拒绝"><svg/);
  assert.match(html, /请先填写\{label\}/);
  assert.match(html, /clarificationDialogBackdrop/);
  assert.match(html, /var\(--vscode-input-background\)/);
  const styles = Array.from(html.matchAll(/<style>([\s\S]*?)<\/style>/g), (match) => match[1]).join("\n");
  assert.doesNotMatch(styles, /#[0-9a-fA-F]{3,8}/);

  const hidden = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    createState(),
  );
  assert.doesNotMatch(hidden, /id="clarificationDialogBackdrop"/);
});

test("shows the queue notice and keeps sending enabled while the main model is busy", () => {
  const state = createState({ mainModelBusy: true });
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  assert.match(html, /id="askChatBusy" class="ask-chat-busy" role="status">主模型正在处理，你的问题会放入队列。<\/span>/u);
  assert.match(html, /id="askChatBusy"[^>]*>[^<]*<\/span><button id="askChatAbort"/u);
  assert.doesNotMatch(html, /id="askChatSend"[^>]*disabled/u);
  assert.doesNotMatch(html, /id="askChatInput"[^>]*disabled/u);
  assert.match(html, /\.ask-chat-busy\s*\{[^}]*color: var\(--vscode-errorForeground\)/u);
  assert.equal(buildLoopGroupChatPanelContentPatch(state, 1).mainModelBusy, true);
  assert.equal(buildLoopGroupChatPanelContentPatch(createState(), 2).mainModelBusy, false);
});

test("does not show the busy notice for a submitted question awaiting dispatch", () => {
  for (const mainModelBusy of [false, true]) {
    const html = buildLoopGroupChatPanelHtml(
      { cspSource: "self" } as any,
      createState({ mainModelBusy }),
      { version: 1, messages: [], running: true, queued: true, dialogOpen: true, updatedAt: 0 },
    );
    assert.match(html, /id="askChatBusy"[^>]*hidden/u);
    assert.doesNotMatch(html, /id="askChatSend"[^>]*aria-describedby/u);
    assert.doesNotMatch(html, /id="askChatAbort"[^>]*hidden/u);
  }
});

test("keeps Markdown bubble edges compact without preserving generated HTML newlines", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  assert.match(html, /\.ask-chat-message\.user \.ask-chat-bubble\s*\{[^}]*white-space: normal/u);
  assert.match(html, /\.ask-chat-bubble\.markdown-body > :first-child\s*\{\s*margin-top: 0;/u);
  assert.match(html, /\.ask-chat-bubble\.markdown-body > :last-child\s*\{\s*margin-bottom: 0;/u);
});

test("mounts ask bubbles through the shared group chat Markdown renderer", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const source = html.slice(html.indexOf("function askEscape"), html.indexOf("function renderAskWaiting"));
  const { CHAT_MARKDOWN_SCRIPT } = require("../../webview/chatMarkdown");
  const { getMarkedScript } = require("../../webview/markdownAssets");
  const chatMarkdownSources = new WeakMap();
  const context = vm.createContext({ TextEncoder, chatMarkdownSources });
  vm.runInContext(`${getMarkedScript()}\n${source}\nconst escapeHtml = askEscape;\n${CHAT_MARKDOWN_SCRIPT}`, context);
  const content = '## 回答\n\n**成功**\n\n- 第一项\n\n| 检查 | 结果 |\n| --- | --- |\n| 构建 | 通过 |\n\n> 说明\n\n```ts\nconst value = "<安全>";\n```';
  for (const role of ["user", "assistant", "system"]) {
    context.message = { role, content };
    const bubble = vm.runInContext("renderAskBubble(message)", context);
    assert.match(bubble, /class="ask-chat-bubble markdown-body" data-markdown-source="/u);
    assert.doesNotMatch(bubble, /copy-chat-bubble/u);
    assert.match(bubble, /&quot;&lt;安全&gt;&quot;/u);
    assert.doesNotMatch(bubble, /<h2>|<安全>/u);
    let removedSource = false;
    const element = {
      innerHTML: "",
      querySelectorAll: () => [],
      getAttribute: () => content,
      removeAttribute: (name: string) => { removedSource = name === "data-markdown-source"; },
    };
    context.root = { querySelectorAll: (selector: string) => selector === "[data-markdown-source]" ? [element] : [] };
    vm.runInContext("mountGroupChatMarkdown(root)", context);
    assert.equal(removedSource, true);
    assert.equal(chatMarkdownSources.get(element), content);
    for (const tag of ["h2", "strong", "ul", "table", "blockquote", "pre"]) {
      assert.ok(element.innerHTML.includes(`<${tag}`), `${role}: ${tag}`);
    }
    assert.match(element.innerHTML, /language-ts/u);
    assert.match(element.innerHTML, /&lt;安全&gt;/u);
  }
  context.message = { role: "thinking", content: "不显示思考" };
  assert.equal(vm.runInContext("renderAskBubble(message)", context), "");
});

test("shows a queue indicator below only queued user bubbles", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const source = html.slice(html.indexOf("function askEscape"), html.indexOf("function renderAskWaiting"));
  const context = vm.createContext({ ASK_QUEUED_LABEL: "排队中，等待主模型空闲" });
  vm.runInContext(source, context);
  for (const role of ["user", "assistant", "system"]) {
    for (const queued of [true, false, undefined]) {
      context.message = { role, queued, content: "问题 <script>" };
      const bubble = vm.runInContext("renderAskBubble(message)", context);
      if (role === "user" && queued) {
        assert.match(bubble, /<\/div><div class="ask-chat-queued" role="status">/u);
        assert.match(bubble, /排队中，等待主模型空闲/u);
        assert.match(bubble, /class="typing-dots" aria-hidden="true"/u);
      } else {
        assert.doesNotMatch(bubble, /ask-chat-queued/u);
      }
      assert.doesNotMatch(bubble, /<script>/u);
    }
  }
});

test("ask queue animations follow page visibility and retain narrow text wrapping", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const source = html.slice(html.indexOf("function updateAskAnimationVisibility"), html.indexOf("function getStoredAskDialogState"));
  const classes = new Set<string>();
  const document = { visibilityState: "hidden" };
  const context = vm.createContext({
    document,
    askChatBackdrop: { classList: { toggle: (name: string, enabled: boolean) => enabled ? classes.add(name) : classes.delete(name) } },
  });
  vm.runInContext(source, context);
  vm.runInContext("updateAskAnimationVisibility()", context);
  assert.equal(classes.has("page-hidden"), true);
  document.visibilityState = "visible";
  vm.runInContext("updateAskAnimationVisibility()", context);
  assert.equal(classes.has("page-hidden"), false);
  document.visibilityState = "hidden";
  vm.runInContext("updateAskAnimationVisibility()", context);
  assert.equal(classes.has("page-hidden"), true);
  vm.runInContext("askChatBackdrop = null; updateAskAnimationVisibility()", context);
  assert.match(html, /document\.addEventListener\("visibilitychange", \(\) => \{\s*updateAskAnimationVisibility\(\);/u);
  assert.match(html, /updateAskAnimationVisibility\(\);/u);
  assert.match(html, /startAutoRefresh\(\);/u);
  assert.match(html, /\.ask-chat-backdrop \.typing-dots span\s*\{\s*animation-play-state: paused;/u);
  assert.match(html, /\.ask-chat-backdrop\.visible:not\(\.page-hidden\) \.typing-dots span\s*\{\s*animation-play-state: running;/u);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.ask-chat-backdrop \.typing-dots span,\s*\.continue-loading\.typing-dots span\s*\{\s*animation: none;/u);
  assert.match(html, /\.ask-chat-queued > span:last-child\s*\{[^}]*min-width: 0;[^}]*overflow-wrap: anywhere;/u);
  assert.match(html, /\.ask-chat-message\.user\s*\{[^}]*align-items: flex-end;/u);
  assert.match(html, /\.ask-chat-queued\s*\{[^}]*color: var\(--vscode-descriptionForeground\);/u);
});

test("scrolls new ask bubbles and reopened dialogs to the bottom without disturbing unchanged history", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  assert.match(html, /askChatMessages.addEventListener\("load", scrollAskToBottom, true\)/u);
  const source = html.slice(html.indexOf("function askEscape"), html.indexOf("function getStoredAskDialogState"));
  const frames: Array<() => void> = [];
  const renderedSlotHtml = new WeakMap();
  const log = { scrollHeight: 1200, clientHeight: 240, scrollTop: 0 };
  const context = vm.createContext({
    askChatMessages: log,
    askDialogOpen: true,
    awaitingInitialAskThread: false,
    askThread: { messages: [], running: false },
    pendingAskTurns: new Map(),
    askSubmissionError: "",
    ASK_WAITING_LABEL: "等待回复",
    ASK_EMPTY_LABEL: "暂无消息",
    renderedSlotHtml,
    window: { requestAnimationFrame: (callback: () => void) => frames.push(callback) },
    replaceHtml: (slot: object, sourceHtml: string) => renderedSlotHtml.set(slot, { source: sourceHtml }),
    askChatSend: undefined,
    askChatBusy: undefined,
    askChatAbort: undefined,
    askChatInput: undefined,
    mainModelBusy: false,
  });
  vm.runInContext(source, context);
  const render = (thread: unknown) => {
    context.nextThread = thread;
    vm.runInContext("applyAskThread(nextThread)", context);
  };
  render({ messages: [], running: false });
  assert.equal(log.scrollTop, log.scrollHeight);
  frames.splice(0).forEach((callback) => callback());

  const messages: Array<{ role: string; content: string }> = [];
  for (const message of [
    { role: "user", content: "请分析问题" },
    { role: "assistant", content: "## 回答" },
    { role: "system", content: "已中止" },
  ]) {
    log.scrollTop = 0;
    messages.push(message);
    render({ messages: [...messages], running: false });
    assert.equal(log.scrollTop, log.scrollHeight, message.role);
    assert.equal(frames.length, 1);
    log.scrollHeight += 100;
    frames.splice(0).forEach((callback) => callback());
    assert.equal(log.scrollTop, log.scrollHeight, "布局完成后校正到底部");
  }
  log.scrollTop = 10;
  render({ messages: [...messages], running: false });
  assert.equal(log.scrollTop, 10, "无变化刷新保留阅读位置");
  assert.equal(frames.length, 0);

  render({ messages: [...messages], running: true });
  assert.equal(log.scrollTop, log.scrollHeight, "等待气泡出现后滚动");
  frames.splice(0).forEach((callback) => callback());
  log.scrollTop = 0;
  messages[1].content += "\n\n新增回复正文";
  render({ messages: [...messages], running: true });
  assert.equal(log.scrollTop, log.scrollHeight, "回复增长后滚动");

  context.askDialogOpen = false;
  log.scrollTop = 20;
  frames.splice(0).forEach((callback) => callback());
  assert.equal(log.scrollTop, 20, "关闭弹窗后不执行排队滚动");
  render({ messages: [...messages], running: false });
  assert.equal(log.scrollTop, 20);
  assert.equal(frames.length, 0);

  const showDialog = html.slice(html.indexOf("function showAskDialog"), html.indexOf("function hideAskDialog"));
  context.askChatBackdrop = { classList: { add: () => undefined }, setAttribute: () => undefined };
  vm.runInContext(showDialog + "\nshowAskDialog();", context);
  assert.equal(log.scrollTop, log.scrollHeight, "重新打开未变化的历史仍滚到底部");
  frames.splice(0).forEach((callback) => callback());
  log.scrollHeight += 100;
  vm.runInContext("scrollAskToBottom();", context);
  assert.equal(log.scrollTop, log.scrollHeight, "图片加载导致高度变化后校正滚动");
  vm.runInContext("askChatMessages = null; renderAskThread();", context);
  assert.equal(frames.length, 0);
});

test("live busy patches and an active question still allow consecutive queued submissions", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const availability = html.slice(html.indexOf("function updateAskAvailability"), html.indexOf("function getStoredAskDialogState"));
  const submit = html.slice(html.indexOf("function submitAskChat"), html.indexOf("function restoreAskDialogState"));
  const patch = html.slice(html.indexOf("function applyContentPatch"), html.indexOf("function startAutoRefresh"));
  const sent: Array<{ type: string; prompt: string; requestId: string }> = [];
  const pendingAskTurns = new Map();
  const context = vm.createContext({
    mainModelBusy: false,
    continueRequestPending: false,
    askThread: { running: false },
    awaitingInitialAskThread: false,
    pendingAskTurns,
    askSubmissionError: "",
    nextRequestId: () => `ask-client-fixture-${sent.length + 1}`,
    renderAskThread: () => vm.runInContext("updateAskAvailability()", context),
    askChatInput: { disabled: false, value: "  请检查结果  ", focus: () => undefined },
    askChatSend: {
      disabled: false,
      setAttribute: () => undefined,
      removeAttribute: () => undefined,
    },
    askChatAbort: { hidden: true },
    askChatBusy: { hidden: true },
    appliedPatchGeneration: 1,
    mainElement: null,
    document: { getElementById: () => null },
    replaceHtml: () => undefined,
    syncExportLogsButton: () => undefined,
    replaceRosterHtml: () => undefined,
    isNearBottom: () => true,
    applyClarificationPatch: () => undefined,
    replaceContinueModelChoice: () => undefined,
    saveAskDialogState: () => undefined,
    vscode: { postMessage: (message: typeof sent[number]) => sent.push(message) },
  });
  vm.runInContext(`${availability}\n${submit}\n${patch}`, context);
  vm.runInContext('applyContentPatch({ type: "loopGroupChatChat:contentPatch", generation: 2, mainModelBusy: true }); submitAskChat();', context);
  assert.equal(context.askChatSend.disabled, false);
  assert.equal(context.askChatBusy.hidden, true);
  assert.equal(context.askChatInput.disabled, false);
  assert.equal(context.askChatInput.value, "");
  assert.equal(sent.length, 1);
  vm.runInContext('applyContentPatch({ type: "loopGroupChatChat:contentPatch", generation: 1, mainModelBusy: false });', context);
  assert.equal(context.askChatSend.disabled, false);
  vm.runInContext('applyContentPatch({ type: "loopGroupChatChat:contentPatch", generation: 3, mainModelBusy: false }); submitAskChat();', context);
  assert.equal(context.askChatSend.disabled, false);
  assert.equal(context.askChatBusy.hidden, true);
  assert.equal(context.askChatInput.value, "");
  assert.equal(sent[0].prompt, "请检查结果");
  assert.equal(pendingAskTurns.get(sent[0].requestId).content, "请检查结果");
  vm.runInContext('mainModelBusy = true; askThread.running = true; askChatInput.value = "下一问"; updateAskAvailability(); submitAskChat();', context);
  assert.equal(context.askChatInput.disabled, false);
  assert.equal(context.askChatSend.disabled, false);
  assert.equal(context.askChatBusy.hidden, true);
  assert.equal(context.askChatAbort.hidden, false);
  assert.equal(sent.length, 2);
  vm.runInContext('applyAskThread({ messages: [{ id: "ask-client-fixture-1", role: "user", content: "请检查结果" }], running: true, queued: true });', context);
  assert.deepEqual([...pendingAskTurns.keys()], [sent[1].requestId]);
  vm.runInContext('rejectAskSubmission({ requestId: "ask-client-fixture-2", error: "提问暂不可用" });', context);
  assert.equal(pendingAskTurns.size, 0);
  assert.equal(context.askChatInput.value, "下一问");
  assert.equal(context.askSubmissionError, "提问暂不可用");
  vm.runInContext('askThread.queued = true; updateAskAvailability();', context);
  assert.equal(context.askChatBusy.hidden, true);
  vm.runInContext('mainModelBusy = false; updateAskAvailability();', context);
  assert.equal(context.askChatBusy.hidden, true);
});

test("renders a persistent ask chat with a waiting indicator and can publish updates", () => {
  const idle = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    createState(),
  );
  assert.match(idle, /id="askChatBackdrop" class="dialog-backdrop ask-chat-backdrop"/u);
  assert.match(idle, /class="dialog-header ask-chat-header"[\s\S]*id="askChatClose" class="icon-button ask-chat-close"/u);
  assert.match(idle, /id="askChatClose"[^>]*>\s*<svg class="icon"/u);
  assert.match(idle, /class="ask-chat-actions"/u);
  assert.match(idle, /id="askChatAbort" class="icon-button stop-button"[^>]*hidden/u);
  assert.match(idle, /id="askChatSend" class="icon-button send-icon-button"/u);
  assert.match(idle, /id="askChatSend"[^>]*>\s*<svg class="icon"[^>]*>[\s\S]*M22 2L11 13/u);
  assert.doesNotMatch(idle, /id="askChatClose" class="button"/u);
  assert.doesNotMatch(idle, /id="askChatSend" class="button/u);
  assert.doesNotMatch(idle, /id="askChatAbort" class="button/u);
  assert.match(idle, /id="askChatAbort"[^>]*hidden/u);
  assert.doesNotMatch(idle, /id="askChatSend"[^>]*disabled/u);
  assert.match(idle, /还没有提问/u);

  const running = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    createState({ task: { ...createState().task, canSupplement: true } }),
    {
      version: 1,
      dialogOpen: true,
      running: true,
      updatedAt: 5,
      messages: [
        { id: "q", role: "user", content: "可以合并吗", createdAt: 1 },
        { id: "t", role: "thinking", content: "先看冲突", createdAt: 2, streaming: true },
        { id: "a", role: "assistant", content: "可以合并。", createdAt: 3 },
      ],
    },
  );
  assert.match(running, /id="askChatBackdrop" class="dialog-backdrop ask-chat-backdrop" aria-hidden="true"/u);
  assert.match(running, /let askDialogOpen = false/u);
  assert.doesNotMatch(running, /id="askChatInput"[^>]*disabled/u);
  assert.doesNotMatch(running, /id="askChatSend"[^>]*disabled/u);
  assert.doesNotMatch(running, /id="askChatAbort"[^>]*hidden/u);
  assert.match(running, /可以合并吗/u);
  assert.match(running, /可以合并。/u);
  assert.match(running, /message && message\.role !== "thinking"/u);
  assert.match(running, /ask-chat-waiting/u);
  assert.match(running, /正在回答/u);
  assert.doesNotMatch(running, /ask-chat-thinking/u);

  const harness = createPanelHarness();
  const panel = new LoopGroupChatPanel({ fsPath: "/extension" } as any, { onMessage: () => undefined });
  const thread = {
    version: 1 as const,
    dialogOpen: false,
    running: false,
    updatedAt: 8,
    messages: [{ id: "old", role: "user" as const, content: "历史问题", createdAt: 1 }],
  };
  panel.setAskThread(thread);
  panel.publishAskThread();
  assert.deepEqual(harness.messages, []);
  panel.show(createState());
  assert.match(harness.panel.webview.html, /历史问题/u);
  panel.publishAskThread();
  assert.deepEqual(harness.messages.at(-1), {
    type: "loopGroupChatChat:askThread",
    thread,
  });
  assert.equal(panel.getAskThread(), thread);
});

test("ask recovery preserves current and legacy drafts while clearing persisted visibility", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState());
  const source = html.slice(html.indexOf("function restoreAskDialogState"), html.indexOf("function getStoredCommunicationFile"));
  for (const stored of [
    { askDialog: { open: true, draft: "未发送的问题" } },
    { askDialog: { open: false, draft: "关闭后保留的草稿" } },
    { askDialog: { draft: "无打开标记的草稿" } },
    { dialog: { open: true, mode: "ask", prompt: "旧版草稿" } },
    { dialog: { open: false, mode: "ask", prompt: "旧版已关闭草稿" } },
    { askDialog: { open: true, draft: "新草稿" }, dialog: { open: true, mode: "ask", prompt: "过时草稿" } },
    { askDialog: { open: true, draft: "" }, dialog: { open: true, mode: "ask", prompt: "已清空的旧草稿" } },
    {},
  ]) {
    const current = stored as { askDialog?: { open?: boolean; draft?: string }; dialog?: { prompt?: string } };
    const expectedDraft = current.askDialog?.draft ?? current.dialog?.prompt ?? "";
    let saved = false;
    const context = vm.createContext({
      askDialogOpen: true,
      dialogStateRestored: false,
      askChatInput: { value: "" },
      continueDialogInput: {},
      getStoredAskDialogState: () => current.askDialog ?? {},
      getStoredDialogState: () => current.dialog ?? {},
      hideAskDialog: () => { context.askDialogOpen = false; },
      clearDialogState: () => { delete current.dialog; },
      saveAskDialogState: () => {
        assert.equal(context.dialogStateRestored, true);
        current.askDialog = { open: context.askDialogOpen, draft: context.askChatInput.value };
        saved = true;
      },
    });
    vm.runInContext(source + "restoreDialogState();", context);
    assert.equal(context.askDialogOpen, false);
    assert.equal(context.askChatInput.value, expectedDraft);
    assert.deepEqual(current.askDialog, { open: false, draft: expectedDraft });
    assert.equal(current.dialog, undefined, "legacy ask state is consumed once");
    assert.equal(saved, true);
  }
});

test("dialog recovery runs after render state initialization and close event binding", () => {
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, createState({ historyLoading: true }));
  const restoreCall = html.lastIndexOf("restoreDialogState();");
  assert.ok(restoreCall > html.indexOf("const timelineDisclosureStates = new Map();"));
  assert.ok(restoreCall > html.indexOf('askChatClose.addEventListener("click"'));
  assert.ok(restoreCall > html.indexOf('event.key === "Escape" && askDialogOpen'));
  const applyThread = html.slice(html.indexOf("function applyAskThread"), html.indexOf("function rejectAskSubmission"));
  assert.doesNotMatch(applyThread, /showAskDialog|openAskDialog/u, "async history cannot reopen the dialog");
});

test("acceptance result bubbles scope the review table while ordinary tables stay wide", () => {
  const longEnglish = "Supercalifragilisticexpialidocious".repeat(8);
  const longUrl = `https://example.com/${"acceptance-review-path".repeat(6)}`;
  const longPath = `/Users/fixture/${"loop-plus-group-chat-panel".repeat(4)}/report.ts`;
  const inlineCode = "`veryLongInlineCodeTokenWithoutSpaces".repeat(3) + "`";
  const reviewTable = [
    "| 审查内容 | 审查结果 |",
    "| --- | --- |",
    `| 交付与范围 | ❌ 长中文验收依据需要完整留在单元格内，不能把气泡或页面撑出横向滚动。证据链接 ${longUrl}，源码路径 ${longPath}，连续英文 ${longEnglish}，行内代码 ${inlineCode} |`,
  ].join("\n");
  const ordinaryTable = [
    "| 列甲 | 列乙 | 列丙 |",
    "| --- | --- | --- |",
    `| 普通对照 | ${longEnglish} | ${longUrl} |`,
  ].join("\n");
  const legacy = `## 验收结果\n\n**子任务：合成验收**\n\n**整体验收结果：❌ 未通过**\n\n${reviewTable}\n\n普通 Markdown 对照\n\n${ordinaryTable}`;
  const anchored = `## 验收结果\n\n**子任务：带锚点验收**\n\n**整体验收结果：✅ 通过**\n\n${reviewTable}\n\n<!-- loop-plus-acceptance:${encodeURIComponent(JSON.stringify([buildLoopPlusFinishEventId("subtask-1", "a-1")]))} -->`;
  const html = buildLoopGroupChatPanelHtml(
    { cspSource: "self" } as any,
    createState({
      loopPlus: {
        ok: true, schedulingMode: "event_driven", activity: "completed", phase: "completed", wakePending: false,
        currentReview: null, reviewQueue: [], currentReviewCount: 0, reviewQueueCount: 0, visibleReviewCount: 0,
        running: [], pending: [], runningCount: 0, pendingCount: 0,
        seenAttempts: [{ subtaskId: "subtask-1", attemptId: "a-1", disposition: "reviewed", outcome: "completed", acceptance: "passed" }],
      },
      chatMarkdown: `${legacy}\n\n${anchored}`,
    }),
  );
  const patch = buildLoopGroupChatPanelContentPatch(createState({
    loopPlus: {
      ok: true, schedulingMode: "event_driven", activity: "completed", phase: "completed", wakePending: false,
      currentReview: null, reviewQueue: [], currentReviewCount: 0, reviewQueueCount: 0, visibleReviewCount: 0,
      running: [], pending: [], runningCount: 0, pendingCount: 0,
      seenAttempts: [{ subtaskId: "subtask-1", attemptId: "a-1", disposition: "reviewed", outcome: "completed", acceptance: "passed" }],
    },
    chatMarkdown: `${legacy}\n\n${anchored}`,
  }), 1);
  for (const source of [html, patch.timelineHtml]) {
    assert.equal((source.match(/class="message main-turn with-avatar acceptance-result/gu) ?? []).length, 2);
    assert.match(source, /class="message main-turn with-avatar acceptance-result"/u);
    assert.match(source, /class="message main-turn with-avatar acceptance-result acceptance-anchor" id="loop-plus-acceptance-1" tabindex="-1"/u);
  }
  assert.match(html, /headers\[0\] !== "审查内容" \|\| headers\[1\] !== "审查结果"/u);
  assert.match(html, /acceptance-review-table/u);
  assert.match(html, /\.message\.acceptance-result \.acceptance-review-title \{\s*width: 8em;/u);
  assert.match(html, /\.message\.acceptance-result \.acceptance-review-table \{\s*width: 100%;\s*min-width: 0;\s*max-width: 100%;\s*table-layout: fixed;/u);
  assert.match(html, /\.message\.acceptance-result \.acceptance-review-wrap \{\s*max-width: 100%;\s*overflow: visible;/u);
  assert.match(html, /\.markdown-body \.markdown-table-wrap \{[^}]*overflow-x: auto;/u);
  assert.match(html, /\.markdown-body table \{[^}]*width: max-content;/u);
  assert.match(html, /data-markdown-source="[^"]*\| 列甲 \| 列乙 \| 列丙 \|/u);
  assert.doesNotMatch(html, /loop-plus-acceptance:/u);
});


test("Loop and Loop+ main members link to their conversation in every display state", () => {
  for (const loopPlus of [undefined, { ok: false, schedulingMode: "event_driven", error: "invalid" }]) {
    for (const status of ["running", "waiting", "idle", "decomposing", "reviewing", "paused", "needs-review", "error", "stopped", "completed"]) {
      const state = createState({ loopPlus });
      state.rounds[0].participants[0].status = status;
      const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
      const patch = buildLoopGroupChatPanelContentPatch(state, 1);
      for (const source of [html, patch.rosterPanelHtml]) {
        assert.match(source, /<button class="member member-conversation-link" type="button" data-action="openMainConversation"[^>]*aria-label="主任务：在 AI 对话面板打开主任务">\s*<span class="avatar">[\s\S]*?<div class="member-name">主任务<\/div>[\s\S]*?<\/button>/u);
      }
    }
  }
});

test("classic Loop consumes authoritative dispatch limits below the main member without inventing a default", () => {
  for (const [effective, overridden] of [[1, false], [17, true], [30, true]] as const) {
    const state = createState({ dispatchLimit: { effective, overridden } });
    const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
    const patch = buildLoopGroupChatPanelContentPatch(state, 2);
    for (const source of [html, patch.rosterPanelHtml]) {
      assert.match(source, new RegExp(`type="range" min="1" max="30" step="1"[^>]*value="${effective}"`));
      assert.match(source, /<label for="taskDispatchLimit">子任务并行上限<\/label>/u);
      assert.match(source, /aria-label="子任务并行上限"/u);
      assert.ok(source.indexOf('class="member-name">主任务') < source.indexOf('class="dispatch-limit-control"'));
      assert.ok(source.indexOf('class="dispatch-limit-control"') < source.indexOf('<h3>活动任务</h3>'));
      assert.match(source, overridden ? /当前任务设置/u : /继承全局设置/u);
    }
  }
  const absent = buildLoopGroupChatPanelContentPatch(createState(), 1).rosterPanelHtml;
  assert.match(absent, /type="range"[^>]*disabled aria-busy="true"/u);
  assert.match(absent, /读取中/u);
  assert.doesNotMatch(absent, /type="range"[^>]*value="/u);
});


test("correlates dispatch limit updates with a task-bound authoritative settlement", () => {
  const state = createState({ dispatchLimit: { effective: 17, overridden: false } });
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  const patch = buildLoopGroupChatPanelContentPatch(state, 2);
  assert.match(html, /loopGroupChatChat:setDispatchLimit[\s\S]*?requestId,[\s\S]*?value/u);
  assert.match(html, /loopGroupChatChat:dispatchLimitSettled/u);
  assert.match(patch.rosterPanelHtml, /data-task-id="task-123456789abcdef"/u);
});


test("Loop+ review switch defaults on and retains its off state in content patches", () => {
  const projection = projectLoopPlusPanel({
    schedulingMode: "event_driven", loopPlus: createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot(), status: "running",
  });
  assert.ok(projection?.ok);
  const initial = createState({ loopPlus: { ...projection, parallelReviewSupported: true } });
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, initial);
  assert.match(html, /role="switch" data-parallel-review-toggle aria-label="并行验收" checked/u);
  assert.match(html, /全局设置，从下次触发验收时生效/u);
  assert.match(html, /loopGroupChatChat:setParallelReviewEnabled/u);
  assert.match(html, /loopGroupChatChat:parallelReviewEnabledSettled/u);
  const off = buildLoopGroupChatPanelContentPatch({
    ...initial,
    loopPlus: { ...projection, parallelReviewSupported: true, parallelReviewEnabled: false },
  }, 2);
  assert.match(off.taskPanelHtml, /role="switch" data-parallel-review-toggle/u);
  assert.doesNotMatch(off.taskPanelHtml, /checked/u);
  assert.doesNotMatch(buildLoopGroupChatPanelContentPatch(createState(), 3).taskPanelHtml, /data-parallel-review-toggle/u);
});

test("classic Loop renders peer messages as timeline bubbles and updates only the latest attempt's roster progress", () => {
  const state = createState() as import("../../webview/loopGroupChatPanelTypes").LoopGroupChatPanelState;
  state.task.workspaceKey = "workspace";
  const member = state.rounds[0].participants[1];
  member.executionAttemptId = "attempt-1";
  state.rounds[0].participants.push({ id: "test", title: "验证", role: "subtask", status: "running" });
  state.rounds[0].participants.push({ id: "doc", title: "文档", role: "subtask", status: "running" });
  const progress = { subtaskId: member.id, attemptId: "attempt-1", updatedAt: 1, text: "接口已实现" };
  state.peerCommunication = {
    workspaceKey: "workspace",
    taskId: state.task.id,
    progress: [progress],
    messages: [
      { id: 'q"1', kind: "question", fromSubtaskId: member.id, toSubtaskIds: ["test"], createdAt: 1, text: "<img onerror=alert(1)>怎么回滚？" },
      { id: "r1", kind: "reply", fromSubtaskId: "test", toSubtaskIds: [member.id], createdAt: 2, questionId: 'q"1', text: "已有回滚验证。" },
      { id: "r2", kind: "reply", fromSubtaskId: "test", toSubtaskIds: [member.id], createdAt: 3, questionId: "missing", text: "另一条回复。" },
      { id: "n1", kind: "notify", fromSubtaskId: member.id, toSubtaskIds: ["test", "doc"], createdAt: 4, text: "回滚验证已更新。" },
      { id: "n1", kind: "notify", fromSubtaskId: member.id, toSubtaskIds: ["test", "doc"], createdAt: 4, text: "重复通知。" },
      { id: "invalid", kind: "question", fromSubtaskId: "unknown", toSubtaskIds: ["test"], createdAt: 5, text: "无效提问。" },
    ],
  };
  const html = buildLoopGroupChatPanelHtml({ cspSource: "self" } as any, state);
  const initial = buildLoopGroupChatPanelContentPatch(state, 1);
  assert.doesNotMatch(html, /peerCommunication(Open|Dialog|Messages)|同伴沟通\(\d+\)/u);
  assert.equal("peerCommunicationHtml" in initial, false);
  assert.match(initial.rosterPanelHtml, /业务进度：<span>接口已实现<\/span>/u);
  assert.match(initial.timelineHtml, /class="message subtask-turn with-avatar peer-message" data-peer-message-id="q&quot;1"/u);
  assert.match(initial.timelineHtml, /<span class="speaker">子任务 1<\/span>[\s\S]*?<div class="peer-message-recipients">@验证<\/div>&lt;img onerror=alert\(1\)&gt;怎么回滚？/u);
  assert.match(initial.timelineHtml, /data-peer-message-id="r1"[\s\S]*?<div class="peer-message-recipients">@子任务 1<\/div>已有回滚验证。/u);
  assert.match(initial.timelineHtml, /data-peer-message-id="n1"[\s\S]*?<div class="peer-message-recipients">@验证、@文档<\/div>回滚验证已更新。/u);
  assert.ok(initial.timelineHtml.indexOf('data-peer-message-id="q&quot;1"') < initial.timelineHtml.indexOf('data-peer-message-id="r1"'));
  assert.ok(initial.timelineHtml.indexOf('data-peer-message-id="r1"') < initial.timelineHtml.indexOf('data-peer-message-id="r2"'));
  assert.ok(initial.timelineHtml.indexOf('data-peer-message-id="r2"') < initial.timelineHtml.indexOf('data-peer-message-id="n1"'));
  assert.doesNotMatch(initial.timelineHtml, /<img onerror=alert|data-peer-target/u);
  assert.doesNotMatch(initial.timelineHtml, /接口已实现/u);
  state.peerCommunication.progress = [progress, { ...progress, updatedAt: 2, text: "正在验证回滚" }];
  const update = buildLoopGroupChatPanelContentPatch(state, 2);
  assert.doesNotMatch(update.rosterPanelHtml, /peerCommunication|同伴沟通/u);
  assert.match(update.rosterPanelHtml, /正在验证回滚/u);
  assert.doesNotMatch(update.rosterPanelHtml, /接口已实现/u);
  assert.equal(update.timelineHtml, initial.timelineHtml);
  for (const finishedStatus of ["split", "reviewed", "acceptance_cancelled", "closed", "acceptance_passed", "acceptance_failed", "no_acceptance", "stopped", "completed", "skipped"]) {
    member.status = finishedStatus;
    const finishedRoster = buildLoopGroupChatPanelContentPatch(state, 3).rosterPanelHtml;
    assert.equal(finishedRoster.includes(`data-member-business-progress="${member.id}"`), false);
    assert.doesNotMatch(finishedRoster, /正在验证回滚/u);
  }
  member.status = "running";
  member.executionAttemptId = "attempt-2";
  assert.doesNotMatch(buildLoopGroupChatPanelContentPatch(state, 4).rosterPanelHtml, /正在验证回滚/u);
  member.executionAttemptId = "attempt-1";
  state.peerCommunication.messages = [];
  const empty = buildLoopGroupChatPanelContentPatch(state, 5);
  assert.doesNotMatch(empty.rosterPanelHtml, /peerCommunication|同伴沟通/u);
  assert.match(empty.rosterPanelHtml, /正在验证回滚/u);
  assert.doesNotMatch(empty.timelineHtml, /peer-message|怎么回滚|已有回滚验证/u);
  state.peerCommunication = undefined;
  const unavailable = buildLoopGroupChatPanelContentPatch(state, 6);
  assert.doesNotMatch(unavailable.rosterPanelHtml, /peerCommunication|同伴沟通/u);
  assert.doesNotMatch(unavailable.timelineHtml, /peer-message|怎么回滚|已有回滚验证/u);
});
