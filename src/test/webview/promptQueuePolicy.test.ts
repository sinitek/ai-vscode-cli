import test = require("node:test");
import assert = require("node:assert/strict");
import vm = require("node:vm");
import ts = require("typescript");
import { VIEW_CONTENT_SCRIPT_CORE_RUNTIME_STATE as core } from "../../webview/viewContentScript/coreRuntimeState";
import { VIEW_CONTENT_SCRIPT_RUN_STREAM_AND_QUEUE as queue } from "../../webview/viewContentScript/runStreamAndQueue";
import { VIEW_CONTENT_SCRIPT_TASK_LIST_AND_UI as ui } from "../../webview/viewContentScript/taskListAndUi";
import { VIEW_CONTENT_SCRIPT_SETTINGS_AND_OVERLAYS as overlays } from "../../webview/viewContentScript/settingsAndOverlays";
import { createPromptPanelMessageHandlers } from "../../panelMessageHandlers/prompt";

function functions(source: string, names: string[]): string {
  const syntax = ts.createSourceFile("webview.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return syntax.statements.filter((node) => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? ""))
    .map((node) => node.getText(syntax)).join("\n");
}

function harness() {
  const posted: Array<Record<string, any>> = [];
  const runtime = { pendingPromptQueue: [] as any[], queueEditingIndex: -1, overlays: { runConflict: false },
    pendingRunPrompt: null as any, pendingRunDraft: null as any, promptAppendRequest: null as any, promptAppendAvailable: true };
  const tabs: Record<string, any> = { active: { id: "active", cli: "codex", sessionId: "session" }, background: { id: "background", cli: "codex" } };
  const context: Record<string, any> = {
    state: { currentCli: "codex", interactiveMode: "coding", autoAddEditorContextTags: true,
      editorContext: { filePath: "a.ts", fileLabel: "a.ts", hasSelection: false },
      promptContext: { autoIncludeArmed: true, includeCurrentFile: true, includeSelection: false,
        dismissedFileKey: "", dismissedSelectionKey: "" } },
    promptInputRevision: 0,
    conversationRuntimeByTabId: { active: runtime },
    TAB_RUNTIME_DEFAULT_KEY: "__default__", runningTabStartedAtById: {}, erroredTabIds: new Set(), loopMetaByTabId: {},
    vscode: { postMessage: (message: any) => posted.push(message) },
    getActiveConversationTabId: () => "active",
    getConversationTabSummary: (id: string) => tabs[id],
    getLoopMetaForTabSummary: (tab: any) => tab?.loopTaskRole ? { taskRole: tab.loopTaskRole } : null,
    getActiveConversationRuntimeState: () => runtime,
    getConversationRuntimeState: (id: string) => context.conversationRuntimeByTabId[id],
    normalizeInteractiveMode: (mode: string) => mode || "coding",
    snapshotPromptPayloadForQueue: (payload: any) => payload,
    normalizePromptPayload: (payload: any) => payload,
    elements: { promptInput: { value: "保留草稿" }, runConflictOverlay: { classList: { toggle: () => undefined } }, queuePrompt: { disabled: false, title: "" } },
    updateRunWait: () => undefined, showToast: () => undefined, t: (key: string) => key,
    postWebviewDebug: () => undefined,
    isRuntimeStateForActiveTab: (id: string) => id === "active", isConversationTabBusy: () => false,
    isTabRunning: () => true, getTabRunStartedAt: () => 123, createMessageId: () => "append-request",
    resetTaskListState: () => undefined, ensureRuntimeTaskList: () => ({}), ensureRuntimeStateMessages: () => [],
    syncActiveMessagesFromRuntime: () => undefined, syncConversationControlsForActiveTab: () => undefined,
    renderPromptContextTags: () => undefined,
    dispatchPrompt: () => { posted.push({ type: "sendPrompt" }); return true; },
  };
  vm.createContext(context);
  vm.runInContext([
    functions(core, ["syncPendingPromptQueueState", "pruneConversationRuntimeStates", "resetConversationRuntimeState", "clearConversationErrorHighlight",
      "getFileTagKeyFor", "getSelectionTagKeyFor", "getCurrentFileTagKey", "getSelectionTagKey",
      "getPromptContextOptions", "capturePromptDraft", "clearSubmittedPromptDraft", "resetPromptContextForNextPrompt"]),
    functions(queue, ["canQueuePrompt", "canAppendPrompt", "applyPromptAppendAvailability", "queuePromptForLater", "updateQueueIndicator", "clearQueuedPromptIndex", "flushPendingPromptQueue"]),
    functions(ui, ["syncRunConflictOverlay", "closeRunConflictOverlay"]),
    functions(overlays, ["queueConflictPromptForLater", "appendConflictPrompt", "applyPromptAppendResult"]),
  ].join("\n"), context);
  return { context, runtime, tabs, posted };
}

test("不中断追加只发送原会话追加消息，确认前保留输入并防止重复点击", () => {
  const env = harness();
  Object.assign(env.context.elements, { appendPrompt: {}, runConflictAppendDesc: {}, pauseAndSend: {} });
  env.runtime.pendingRunPrompt = { prompt: "保留草稿", interactiveMode: "coding", contextOptions: { includeCurrentFile: true } };
  env.runtime.overlays.runConflict = true;
  env.runtime.pendingRunDraft = env.context.capturePromptDraft();
  assert.equal(env.context.appendConflictPrompt(), true);
  assert.equal(env.context.appendConflictPrompt(), false);
  assert.equal(env.context.elements.appendPrompt.disabled, true);
  assert.equal(env.context.elements.pauseAndSend.disabled, true);
  assert.equal(env.context.elements.queuePrompt.title, "runConflictAppending");
  assert.equal(env.context.elements.promptInput.value, "保留草稿");
  assert.deepEqual(JSON.parse(JSON.stringify(env.posted)), [{ type: "appendPrompt", requestId: "append-request", tabId: "active",
    sessionId: "session", startedAt: 123, prompt: "保留草稿", contextOptions: { includeCurrentFile: true } }]);
  env.context.applyPromptAppendResult({ ...env.posted[0], type: "promptAppendResult" });
  assert.equal(env.context.elements.promptInput.value, "");
  assert.equal(env.runtime.promptAppendRequest, null);
  assert.equal(env.runtime.overlays.runConflict, false);
  assert.equal(env.runtime.pendingPromptQueue.length, 0);
});

test("追加失败保留草稿和弹窗，忽略迟到回执；成功不清除新编辑内容", () => {
  const env = harness();
  env.runtime.pendingRunPrompt = { prompt: "保留草稿" }; env.runtime.overlays.runConflict = true;
  env.context.appendConflictPrompt();
  const request = env.posted[0];
  env.context.applyPromptAppendResult({ ...request, error: "版本不支持" });
  assert.equal(env.context.elements.promptInput.value, "保留草稿");
  assert.equal(env.runtime.overlays.runConflict, true);
  assert.equal(env.runtime.pendingRunPrompt.prompt, "保留草稿");
  env.context.createMessageId = () => "retry";
  env.context.appendConflictPrompt();
  env.context.applyPromptAppendResult(request);
  assert.equal(env.runtime.promptAppendRequest.requestId, "retry");
  env.context.elements.promptInput.value = "下一条新草稿";
  env.context.applyPromptAppendResult(env.posted[1]);
  assert.equal(env.context.elements.promptInput.value, "下一条新草稿");
});

test("追加确认保留同一正文的新引用及其待确认操作", () => {
  const env = harness();
  env.runtime.pendingRunPrompt = { prompt: "保留草稿", contextOptions: { includeCurrentFile: true } };
  env.runtime.pendingRunDraft = env.context.capturePromptDraft();
  env.runtime.overlays.runConflict = true;
  assert.equal(env.context.appendConflictPrompt(), true);

  env.context.state.editorContext.filePath = "b.ts";
  env.runtime.pendingRunDraft = env.context.capturePromptDraft();
  env.context.applyPromptAppendResult(env.posted[0]);

  assert.equal(env.context.elements.promptInput.value, "保留草稿");
  assert.equal(env.context.state.promptContext.includeCurrentFile, true);
  assert.equal(env.runtime.overlays.runConflict, true);
  assert.equal(env.runtime.pendingRunDraft.fileKey, "b.ts");
  assert.equal(env.runtime.promptAppendRequest, null);
});

test("非 Codex、Loop、准备中、压缩中和停止后不显示可用的追加操作", () => {
  for (const mutate of [
    (env: ReturnType<typeof harness>) => { env.tabs.active.cli = "claude"; },
    (env: ReturnType<typeof harness>) => { env.tabs.active.loopTaskRole = "subtask"; },
    (env: ReturnType<typeof harness>) => { env.context.state.interactiveMode = "loop_plus"; },
    (env: ReturnType<typeof harness>) => { env.context.isTabRunning = () => false; },
    (env: ReturnType<typeof harness>) => { env.tabs.active.sessionId = null; },
    (env: ReturnType<typeof harness>) => { (env.runtime as any).promptSubmission = {}; },
    (env: ReturnType<typeof harness>) => { (env.runtime as any).activeRunActivity = "contextCompaction"; },
  ]) {
    const env = harness(); env.runtime.pendingRunPrompt = { prompt: "保留草稿" }; mutate(env);
    assert.equal(env.context.appendConflictPrompt(), false); assert.equal(env.posted.length, 0);
    assert.equal(env.context.elements.promptInput.value, "保留草稿");
  }
});

test("追加按钮随当前 attempt 的准备、活动和重试状态变化，忽略过期通知", () => {
  const env = harness();
  Object.assign(env.context.elements, { appendPrompt: {}, runConflictAppendDesc: {}, pauseAndSend: {} });
  env.runtime.pendingRunPrompt = { prompt: "保留草稿" };
  env.runtime.overlays.runConflict = true;
  env.context.applyPromptAppendAvailability({ tabId: "active", startedAt: 123, available: false });
  assert.equal(env.context.appendConflictPrompt(), false);
  assert.equal(env.context.elements.appendPrompt.disabled, true);
  assert.equal(env.context.elements.promptInput.value, "保留草稿");
  env.context.applyPromptAppendAvailability({ tabId: "active", startedAt: 122, available: true });
  assert.equal(env.runtime.promptAppendAvailable, false);
  env.context.applyPromptAppendAvailability({ tabId: "active", startedAt: 123, available: true });
  assert.equal(env.context.elements.appendPrompt.disabled, false);
  env.context.applyPromptAppendAvailability({ tabId: "active", startedAt: 122, available: false });
  assert.equal(env.runtime.promptAppendAvailable, true);
  assert.equal(env.context.appendConflictPrompt(), true);
  assert.equal(env.posted.length, 1);
});

test("only Vibe payloads on ordinary tabs can enter the queue, including after a mode switch", () => {
  const env = harness();
  for (const mode of ["loop", "loop_plus"]) {
    env.context.state.interactiveMode = mode;
    assert.equal(env.context.queuePromptForLater({ prompt: "拒绝" }), false);
    env.context.state.interactiveMode = "coding";
    assert.equal(env.context.queuePromptForLater({ prompt: "拒绝快照", interactiveMode: mode }), false);
  }
  for (const role of ["main", "subtask"]) {
    env.tabs.active.loopTaskRole = role;
    assert.equal(env.context.queuePromptForLater({ prompt: "拒绝", interactiveMode: "coding" }), false);
  }
  assert.equal(env.runtime.pendingPromptQueue.length, 0);
  assert.equal(env.posted.length, 0);
  delete env.tabs.active.loopTaskRole;
  assert.equal(env.context.queuePromptForLater({ prompt: "正常排队" }), true);
  assert.equal(env.runtime.pendingPromptQueue.length, 1);
  assert.equal(env.posted.some((event) => event.type === "pendingPromptQueueChanged" && event.hasPendingPrompts), true);
});

test("the conflict queue button disables for Loop roles and rejected enqueue preserves input and payload", () => {
  const env = harness();
  env.tabs.active.loopTaskRole = "subtask";
  env.runtime.pendingRunPrompt = { prompt: "保留草稿", interactiveMode: "coding" };
  env.runtime.pendingRunDraft = env.context.capturePromptDraft();
  env.context.syncRunConflictOverlay();
  assert.equal(env.context.elements.queuePrompt.disabled, true);
  assert.equal(env.context.queueConflictPromptForLater(), false);
  assert.equal(env.context.elements.promptInput.value, "保留草稿");
  assert.equal(env.runtime.pendingRunPrompt.prompt, "保留草稿");
  delete env.tabs.active.loopTaskRole;
  env.context.syncRunConflictOverlay();
  assert.equal(env.context.elements.queuePrompt.disabled, false);
  assert.equal(env.context.queueConflictPromptForLater(), true);
  assert.equal(env.context.elements.promptInput.value, "");
});

test("all tabs contribute queue state and background dequeue synchronizes before dispatch", () => {
  const env = harness();
  env.context.conversationRuntimeByTabId.background = { pendingPromptQueue: [{ prompt: "后台", interactiveMode: "coding" }], queueEditingIndex: -1 };
  env.context.syncPendingPromptQueueState();
  assert.equal(env.posted.at(-1)?.hasPendingPrompts, true);
  env.context.state.interactiveMode = "loop_plus";
  env.context.flushPendingPromptQueue("background");
  env.context.state.interactiveMode = "coding";
  assert.deepEqual(JSON.parse(JSON.stringify(env.posted.slice(-2))), [{ type: "pendingPromptQueueChanged", hasPendingPrompts: false }, { type: "sendPrompt" }]);
  env.context.queuePromptForLater({ prompt: "删除" });
  env.context.clearQueuedPromptIndex(0);
  assert.equal(env.posted.at(-1)?.hasPendingPrompts, false);
  Object.assign(env.runtime, { runStreamRecords: [], runStreamOpenRecordIds: new Set() });
  env.context.queuePromptForLater({ prompt: "重置" });
  env.context.resetConversationRuntimeState("active");
  assert.equal(env.posted.at(-1)?.hasPendingPrompts, false);
  env.context.conversationRuntimeByTabId.background.pendingPromptQueue.push({ prompt: "关页" });
  env.context.pruneConversationRuntimeStates(["active"]);
  assert.equal(env.posted.at(-1)?.hasPendingPrompts, false);
});

test("queue snapshots with Loop payloads or Loop target tabs cannot dispatch", () => {
  const env = harness();
  env.runtime.pendingPromptQueue.push({ prompt: "旧队列", interactiveMode: "loop_plus" });
  assert.equal(env.context.flushPendingPromptQueue("active"), false);
  env.runtime.pendingPromptQueue[0].interactiveMode = "coding";
  env.tabs.active.loopTaskRole = "main";
  assert.equal(env.context.flushPendingPromptQueue("active"), false);
  assert.equal(env.runtime.pendingPromptQueue.length, 1);
});

test("queue message handler accepts only booleans without refreshing or executing tasks", () => {
  const values: boolean[] = [];
  const handlers = createPromptPanelMessageHandlers({ updatePendingPromptQueueState: (value: boolean) => values.push(value) } as any);
  for (const value of [true, false, "true", null, 1]) {
    handlers.pendingPromptQueueChanged!({ type: "pendingPromptQueueChanged", hasPendingPrompts: value } as any);
  }
  assert.deepEqual(values, [true, false]);
});
