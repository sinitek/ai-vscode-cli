import * as vscode from "vscode";
import { createHash } from "node:crypto";
import { renderAcceptancePlanDialogs } from "./acceptancePlanDialog";
import { VIEW_CONTENT_SCRIPT_ACCEPTANCE_PLAN } from "./viewContentScript/acceptancePlan";
import { getWebviewStrings } from "./viewContentStrings";
import { LOOP_MODEL_SWITCH_SCRIPT, renderLoopModelSwitchFields } from "./loopModelSwitchDialog";
import { LOOP_GROUP_CHAT_DISPATCH_LIMIT_SCRIPT } from "./loopGroupChatDispatchLimitControl";
import { projectLoopPeerCommunication } from "./loopPeerCommunicationView";
import { renderModalActions, renderPanelDialog } from "./modalComponents";
import { ACCEPTANCE_REVIEW_TABLE_STYLES, LOOP_GROUP_CHAT_PANEL_STYLES } from "./loopGroupChatPanelStyles";
import { selectLoopGroupChatBubbles, type LoopGroupChatBubbleWindow } from "./loopGroupChatBubbleRetention";
import { CHAT_MARKDOWN_SCRIPT } from "./chatMarkdown";
import { CHAT_COPY_SCRIPT } from "./chatCopy";
import { ChatImageHost, isChatImageMessage } from "./chatImageHost";
import { isChatLinkMessage, openChatLink } from "./chatLinkHost";
import { getMarkedScript, getJsonFormatterScript } from "./markdownAssets";
import { neutralizeInlineScriptEndTags } from "./viewContentHtml";
import { getMarkdownStyles } from "./viewContentStyles/markdown";
import { orchestratorClarificationDialogScript, renderOrchestratorClarificationDialog } from "./orchestratorClarificationDialog";
import { createEmptyLoopAskThread, type LoopAskThread } from "../loopAskThread";
import { LOOP_GROUP_CHAT_VIEW_TYPE, type LoopGroupChatBinding } from "../loopGroupChatBinding";
import { isLocalSessionId } from "../interactive/sessionHistoryRepair";
import { renderLoopGroupChatMessageText } from "../loopCommunicationFilePreview";
import { saveUploadedFiles, UPLOAD_MAX_FILE_BYTES, UPLOAD_MAX_FILES } from "./panelFileActions";
import { parseLoopGroupChatTranscript, type LoopGroupChatSegment } from "../loopGroupChat";
import { parseCompleteJsonContainer } from "../shared/jsonContainer";
import {
  buildLoopGroupChatAcceptanceAnchors,
  getLoopGroupChatAcceptanceSummary,
  readLoopGroupChatAcceptanceEventIds,
  readLoopGroupChatAcceptanceTime,
  splitLoopGroupChatAcceptanceEntries,
  stripLoopGroupChatAcceptanceMetadata,
  type LoopGroupChatAcceptanceAnchors,
} from "../loopGroupChatAcceptance";
import { resolveLoopPlusDisplayPhase, type LoopPlusActivityCopy } from "../loopPlusDisplayPhase";
import { summarizeLoopPlusMembers, type LoopPlusStatusSummary } from "../loopPlusStatusSummary";
import { CLONE_REVIEW_EVENT_MAX } from "../loopplusclonereview";
import { reviewProviderReasonLabels } from "../loopPlusReviewProviderReasons";
import {
  buildLoopGroupChatPanelTitle,
  buildLoopGroupChatPanelHeading,
  buildLoopGroupChatPanelSubtitle,
  getStrings,
  mainActivityLabel,
  type LoopGroupChatPanelStrings,
} from "./loopGroupChatPanelRenderer";
import type {
  LoopCommunicationFilePreviewMessage,
  LoopGroupChatPanelActiveSpeaker,
  LoopGroupChatPanelMessage,
  LoopGroupChatPanelParticipant,
  LoopGroupChatPanelRound,
  LoopGroupChatPanelState,
  LoopPlusPanelProjection,
  LoopPlusPanelReviewItem,
} from "./loopGroupChatPanelTypes";

const GROUP_CHAT_HISTORY_BATCH = 24;
type TimelineBubble = { render: () => string; preserve?: boolean };

const MAX_GROUP_CHAT_COPY_LENGTH = 1024 * 1024;

async function writeGroupChatClipboard(text: unknown): Promise<void> {
  if (typeof text !== "string" || text.length > MAX_GROUP_CHAT_COPY_LENGTH || !text.trim()) return;
  try {
    await vscode.env.clipboard.writeText(text);
  } catch {
    void vscode.window.showErrorMessage("未能写入剪贴板，请重试。");
  }
}

export type {
  LoopCommunicationFilePreviewMessage,
  LoopGroupChatPanelActiveSpeaker,
  LoopGroupChatPanelMessage,
  LoopGroupChatPanelParticipant,
  LoopGroupChatPanelRound,
  LoopGroupChatPanelState,
  LoopPlusPanelActivity,
  LoopPlusPanelExecutionItem,
  LoopPlusPanelPhase,
  LoopPlusPanelProjection,
  LoopPlusPanelReviewItem,
  LoopPlusPanelSeenAttempt,
} from "./loopGroupChatPanelTypes";

type LoopGroupChatPanelHandlers = {
  onMessage: (message: LoopGroupChatPanelMessage) => void;
  onDispose?: () => void;
  onHistoryReady?: () => void;
  onLoopPlusReviewPanelUpdate?: (
    state: LoopGroupChatPanelState,
    delivery: "html-installed" | "waiting-dom-ready" | "content-patch-sent" | "content-patch-failed" | "content-patch-stale",
  ) => void;
};

function isLoopPlusReviewingState(state: LoopGroupChatPanelState | undefined): boolean {
  return state?.loopPlus?.ok === true && state.loopPlus.phase === "reviewing";
}

export const RECONNECT_CLASSIC_GROUP_CHAT_COMMAND = "sinitek-cli-tools._reconnectClassicLoopGroupChat";

export function classicGroupChatReconnectTabTitle(taskId: string, token: string): string {
  // The task prefix alone is shared by editors opened at nearly the same time.
  return `${getStrings().title}: ${taskId.slice(0, 12)} · ${token.slice(-12)}`;
}

export class LoopGroupChatPanel {
  private panel: vscode.WebviewPanel | undefined;
  private state: LoopGroupChatPanelState | undefined;
  private askThread: LoopAskThread = createEmptyLoopAskThread();
  private domReady = false;
  private olderBubbles: TimelineBubble[] = [];
  private htmlInstalled = false;
  private renderGeneration = 0;
  private loadingReady: Promise<boolean> | undefined;
  private resolveLoadingReady: ((ready: boolean) => void) | undefined;
  private sessionBindingChanged = false;
  private readonly bubbleWindow: LoopGroupChatBubbleWindow = { start: 0 };
  private documentNonce = getNonce();
  private readonly imageHost = new ChatImageHost(() => this.panel?.webview);

  public constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly handlers: LoopGroupChatPanelHandlers,
    private panelBinding?: LoopGroupChatBinding,
    private reconnectToken?: string,
  ) {}

  public get binding(): LoopGroupChatBinding | undefined {
    return this.panelBinding;
  }

  public updateSessionBinding(previous: LoopGroupChatBinding, sessionId: string): boolean {
    const binding = this.panelBinding;
    if (!this.panel || !binding || binding.taskId !== previous.taskId || binding.workspaceKey !== previous.workspaceKey
      || binding.cli !== previous.cli || binding.sessionId !== previous.sessionId || binding.sessionId === sessionId) return false;
    this.panelBinding = { ...binding, sessionId };
    this.sessionBindingChanged = true;
    this.publishSessionBinding();
    return true;
  }

  private publishSessionBinding(): void {
    if (!this.sessionBindingChanged || !this.panel) return;
    // Delivery can miss a document being installed or hidden. Ready and refresh retry it.
    void this.panel.webview.postMessage({ type: "loopGroupChatChat:sessionBinding", binding: this.panelBinding })
      .then(undefined, () => undefined);
  }

  private revealOrCreate(title: string, preserveFocus = true, restoredPanel?: vscode.WebviewPanel, column?: vscode.ViewColumn): void {
    if (!this.panel) {
      const options: vscode.WebviewOptions = {
        enableScripts: true,
        localResourceRoots: [this.extensionUri],
      };
      if (restoredPanel) restoredPanel.webview.options = options;
      this.panel = restoredPanel ?? vscode.window.createWebviewPanel(
        LOOP_GROUP_CHAT_VIEW_TYPE, title, column === undefined ? vscode.ViewColumn.Active : { viewColumn: column, preserveFocus },
        { ...options, retainContextWhenHidden: true },
      );
      const panel = this.panel;
      this.panel.webview.onDidReceiveMessage(async (message: LoopGroupChatPanelMessage) => {
        if (this.panel !== panel) return;
        if (message?.type === "loopGroupChatChat:copyTooLarge") {
          void vscode.window.showWarningMessage("消息过长，请选中需要的片段后复制。");
          return;
        }
        if (message?.type === "loopGroupChatChat:copyText") return writeGroupChatClipboard(message.text);
        if (message?.type === "loopGroupChatChat:uploadFiles") {
          if (!this.state) return;
          if (message.taskId !== this.state.task.id) {
            this.post({ type: "loopGroupChatChat:uploadResult", requestId: message.requestId, taskId: message.taskId, paths: [], error: "任务已切换，请重新粘贴附件。" });
            return;
          }
          const result = await saveUploadedFiles(message.files);
          if (this.panel !== panel) return;
          if (this.state?.task.id !== message.taskId) {
            this.post({ type: "loopGroupChatChat:uploadResult", requestId: message.requestId, taskId: message.taskId, paths: [], error: "任务已切换，请重新粘贴附件。" });
            return;
          }
          this.post({
            type: "loopGroupChatChat:uploadResult",
            requestId: message.requestId,
            taskId: message.taskId,
            paths: result.paths,
            ...(result.error ? { error: result.error } : {}),
          });
          return;
        }
        if (message?.type === "loopGroupChatChat:olderMessages") {
          if (message.generation !== this.renderGeneration || !this.olderBubbles.length || message.remaining !== this.olderBubbles.length) return;
          const batch = this.olderBubbles.splice(Math.max(0, this.olderBubbles.length - GROUP_CHAT_HISTORY_BATCH));
          this.post({
            type: "loopGroupChatChat:historyBatch", generation: this.renderGeneration,
            before: message.remaining, remaining: this.olderBubbles.length, html: batch.map(bubble => bubble.render()).join(""),
          });
          return;
        }
        if (message?.type === "loopGroupChatChat:loadingReady") {
          this.publishSessionBinding();
          this.resolveLoadingReady?.(true);
          this.resolveLoadingReady = undefined;
          return;
        }
        if (isChatImageMessage(message)) {
          return this.imageHost.handleMessage(message);
        }
        if (isChatLinkMessage(message)) {
          return openChatLink(message.source, (source) => this.imageHost.handleMessage({ type: "previewChatImage", source }));
        }
        if (message?.type === "loopGroupChatChat:domReady") {
          this.handleDomReady(typeof message.generation === "number" ? message.generation : 0);
          return;
        }
        this.handlers.onMessage(message);
      });
      this.panel.onDidDispose(() => {
        if (this.panel !== panel) return;
        this.resolveLoadingReady?.(false);
        this.resolveLoadingReady = undefined;
        this.loadingReady = undefined;
        this.imageHost.invalidate();
        this.panel = undefined;
        this.state = undefined;
        this.domReady = false;
        this.htmlInstalled = false;
        this.sessionBindingChanged = false;
        this.renderGeneration = 0;
        this.olderBubbles = [];
        this.bubbleWindow.start = 0;
        this.handlers.onDispose?.();
      });
    } else {
      this.panel.reveal(vscode.ViewColumn.Active, preserveFocus);
    }
  }

  public showLoading(taskId: string, loopPlus: boolean, preserveFocus = true, restoredPanel?: vscode.WebviewPanel, column?: vscode.ViewColumn): Promise<boolean> {
    const title = loopPlus ? getStrings().titleLoopPlus : getStrings().title;
    this.revealOrCreate(`${title}: ${taskId.slice(0, 12)}`, preserveFocus, restoredPanel, column);
    if (this.htmlInstalled) return Promise.resolve(true);
    if (!this.loadingReady) {
      this.loadingReady = new Promise((resolve) => { this.resolveLoadingReady = resolve; });
      this.panel!.webview.html = buildLoopGroupChatLoadingHtml(this.panel!.webview, taskId, title, this.binding, loopPlus);
    }
    return this.loadingReady;
  }

  public showLoadingError(error: unknown): void {
    this.post({ type: "loopGroupChatChat:loadingError", error: error instanceof Error ? error.message : String(error) });
  }

  public show(state: LoopGroupChatPanelState): void {
    this.revealOrCreate(buildLoopGroupChatPanelTitle(state, getStrings()));
    this.update(state);
  }

  public update(state: LoopGroupChatPanelState): void {
    const previousState = this.state;
    if (this.state?.task.id !== state.task.id) {
      this.bubbleWindow.start = 0;
    }
    this.state = state;
    if (!this.panel) {
      return;
    }
    this.publishSessionBinding();
    this.panel.title = this.reconnectToken
      ? classicGroupChatReconnectTabTitle(state.task.id, this.reconnectToken)
      : buildLoopGroupChatPanelTitle(state, getStrings());
    this.renderGeneration += 1;
    if (!this.htmlInstalled) {
      this.panel.webview.html = buildLoopGroupChatPanelHtml(
        this.panel.webview,
        state,
        this.askThread,
        this.renderGeneration,
        this.bubbleWindow,
        { nonce: this.documentNonce, binding: this.binding },
      );
      this.htmlInstalled = true;
      if (isLoopPlusReviewingState(state)) this.handlers.onLoopPlusReviewPanelUpdate?.(state, "html-installed");
      return;
    }
    if (!this.domReady) {
      if (isLoopPlusReviewingState(state) || isLoopPlusReviewingState(previousState)) {
        this.handlers.onLoopPlusReviewPanelUpdate?.(state, "waiting-dom-ready");
      }
      return;
    }
    this.postContentPatch(previousState);
  }

  private handleDomReady(generation: number): void {
    if (!this.panel) {
      return;
    }
    const firstReady = !this.domReady;
    this.domReady = true;
    this.publishSessionBinding();
    if (this.renderGeneration !== generation) {
      this.postContentPatch();
    }
    if (firstReady && this.state?.historyLoading) this.handlers.onHistoryReady?.();
    else this.publishAskThread();
  }

  private postContentPatch(previousState?: LoopGroupChatPanelState): void {
    if (!this.panel || !this.state) {
      return;
    }
    const panel = this.panel;
    const state = this.state;
    const report = (delivered: boolean) => {
      if (!isLoopPlusReviewingState(state) && !isLoopPlusReviewingState(previousState)) return;
      const delivery = this.state !== state || this.panel !== panel
        ? "content-patch-stale"
        : delivered ? "content-patch-sent" : "content-patch-failed";
      this.handlers.onLoopPlusReviewPanelUpdate?.(state, delivery);
    };
    try {
      // A normal refresh supersedes any unfinished delivery for the previous generation.
      const stageHistory = previousState?.historyLoading === true || this.olderBubbles.length > 0;
      this.olderBubbles = [];
      const patch = buildLoopGroupChatPanelContentPatch(state, this.renderGeneration, this.bubbleWindow,
        stageHistory ? (older) => { this.olderBubbles = older; } : undefined);
      void panel.webview.postMessage(
        patch,
      ).then(report, () => report(false));
    } catch {
      report(false);
    }
  }

  public setAskThread(thread: LoopAskThread): void {
    this.askThread = thread;
  }

  public getAskThread(): LoopAskThread {
    return this.askThread;
  }

  public publishAskThread(): void {
    if (!this.panel) {
      return;
    }
    void this.panel.webview.postMessage({
      type: "loopGroupChatChat:askThread",
      thread: this.askThread,
    });
  }

  public isDomReady(): boolean {
    return this.domReady;
  }

  public getState(): LoopGroupChatPanelState | undefined {
    return this.state;
  }

  public dispose(): void {
    this.panel?.dispose();
  }

  public postCommunicationFilePreview(message: LoopCommunicationFilePreviewMessage): void {
    this.post(message);
  }

  public post(message: unknown): void {
    const panel = this.panel;
    if (!panel) {
      return;
    }
    void panel.webview.postMessage(message);
  }
}

function renderGroupChatLoading(): string {
  return `<div id="groupChatLoading" class="group-chat-loading" role="status" aria-live="polite">
    <span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>
    <span id="groupChatLoadingText">正在加载群聊…</span>
    <button id="groupChatLoadingRetry" class="button" type="button" hidden>重试</button>
  </div>`;
}

function persistPanelBindingScript(binding: LoopGroupChatBinding | undefined, loopPlus: boolean): string {
  if (!binding) return "";
  if (loopPlus || (binding.sessionId !== null && !isLocalSessionId(binding.sessionId))) {
    return `vscode.setState({ ...vscode.getState(), loopGroupChat: ${embedJson(binding)} });`;
  }
  return `
      const initialBinding = ${embedJson(binding)};
      function matchesPanelBinding(binding) {
        return binding?.taskId === initialBinding.taskId && binding.workspaceKey === initialBinding.workspaceKey
          && binding.cli === initialBinding.cli;
      }
      {
        const state = vscode.getState();
        const saved = state?.loopGroupChat;
        // Recreating a document from provisional HTML can replay its original script after migration.
        if (!matchesPanelBinding(saved) || typeof saved.sessionId !== "string" || !saved.sessionId) {
          vscode.setState({ ...state, loopGroupChat: initialBinding });
        }
      }
      window.addEventListener("message", ({ data }) => {
        if (data?.type !== "loopGroupChatChat:sessionBinding") return;
        const binding = data.binding;
        if (!matchesPanelBinding(binding) || typeof binding.sessionId !== "string" || !binding.sessionId) return;
        const state = vscode.getState();
        const saved = state?.loopGroupChat;
        if (!matchesPanelBinding(saved) || saved.sessionId !== binding.sessionId) vscode.setState({ ...state, loopGroupChat: binding });
      });`;
}

export function buildLoopGroupChatLoadingHtml(webview: vscode.Webview, taskId: string, title: string, binding?: LoopGroupChatBinding, loopPlus = false): string {
  const nonce = getNonce();
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title><style>${LOOP_GROUP_CHAT_PANEL_STYLES}</style></head>
    <body><header class="topbar"><div class="title"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(taskId)}</p></div></header>
    ${renderGroupChatLoading()}
    <script nonce="${nonce}">
      const vscode = acquireVsCodeApi();
      ${persistPanelBindingScript(binding, loopPlus)}
      const retry = document.getElementById("groupChatLoadingRetry");
      window.addEventListener("message", ({ data }) => {
        if (data?.type !== "loopGroupChatChat:loadingError") return;
        document.getElementById("groupChatLoadingText").textContent = "群聊加载失败：" + data.error;
        document.querySelector(".typing-dots").hidden = true;
        retry.hidden = false;
      });
      retry.addEventListener("click", () => {
        retry.hidden = true;
        document.querySelector(".typing-dots").hidden = false;
        document.getElementById("groupChatLoadingText").textContent = "正在加载群聊…";
        vscode.postMessage({ type: "loopGroupChatChat:refresh" });
      });
      requestAnimationFrame(() => requestAnimationFrame(() => {
        setTimeout(() => vscode.postMessage({ type: "loopGroupChatChat:loadingReady" }), 0);
      }));
    </script></body></html>`;
}

export type LoopGroupChatPanelContentPatch = {
  type: "loopGroupChatChat:contentPatch";
  mainModelBusy: boolean;
  taskAcceptancePlan?: LoopGroupChatPanelState["acceptancePlan"];
  generation: number;
  olderMessages?: number;
  historyLoading?: boolean;
  headingText: string;
  tabTitle: string;
  subtitleText: string;
  progressControlsHtml: string;
  actionsHtml: string;
  continueAction: { html: string; canContinue: boolean };
  taskPanelHtml: string;
  rosterPanelHtml: string;
  timelineHtml: string;
  completionReportHtml: string;
  supplementHistoryHtml: string;
  clarificationHtml: string;
  clarificationInteractionId: string;
  modelSwitchHtml: string;
};

export function buildLoopGroupChatPanelContentPatch(
  state: LoopGroupChatPanelState,
  generation: number,
  bubbleWindow?: LoopGroupChatBubbleWindow,
  deferOlder?: (bubbles: TimelineBubble[]) => void,
): LoopGroupChatPanelContentPatch {
  const strings = getStrings();
  const transcript = state.parsedHistory?.source === state.chatMarkdown ? state.parsedHistory : parseLoopGroupChatTranscript(state.chatMarkdown);
  const roster = collectRosterParticipants(state.rounds);
  const peers = projectLoopPeerCommunication(state, roster);
  const acceptanceAnchors = buildLoopGroupChatAcceptanceAnchors(
    transcript.segments,
    roster.filter((participant) => participant.role === "subtask"),
    !state.error && state.loopPlus?.ok ? state.loopPlus.seenAttempts : undefined,
  );
  let olderMessages = 0;
  const timelineHtml = renderTimeline(state, transcript.segments, peers, strings, bubbleWindow, acceptanceAnchors,
    deferOlder ? (bubbles) => { olderMessages = bubbles.length; deferOlder(bubbles); } : undefined);
  return {
    type: "loopGroupChatChat:contentPatch",
    ...(olderMessages ? { olderMessages } : {}),
    ...(state.historyLoading ? { historyLoading: true } : {}),
    mainModelBusy: state.mainModelBusy === true,
    ...(hasGroupAcceptancePlan(state) ? { taskAcceptancePlan: state.acceptancePlan ?? null } : {}),
    generation,
    headingText: buildLoopGroupChatPanelHeading(state, strings),
    tabTitle: buildLoopGroupChatPanelTitle(state, strings),
    subtitleText: buildLoopGroupChatPanelSubtitle(state),
    progressControlsHtml: renderProgressControls(state, strings),
    actionsHtml: renderPanelActions(state, strings),
    continueAction: { html: renderContinueAction(state, strings), canContinue: state.task.canContinue },
    taskPanelHtml: renderTaskPanel(state, strings, roster),
    rosterPanelHtml: renderRosterPanel(state, strings, roster, acceptanceAnchors.byParticipantId, peers),
    timelineHtml,
    completionReportHtml: renderCompletionReport(state, strings),
    supplementHistoryHtml: renderSupplementHistory(state, transcript.segments),
    clarificationHtml: renderOrchestratorClarificationDialog(
      state.clarification,
      { requiredTemplate: strings.clarificationRequired },
      { submit: "loopGroupChatChat:submitClarification", reject: "loopGroupChatChat:rejectClarification" },
    ),
    clarificationInteractionId: state.clarification?.interactionId ?? "",
    modelSwitchHtml: renderLoopModelSwitchFields(state.modelSwitch),
  };
}

function renderCompletionReport(state: LoopGroupChatPanelState, strings: LoopGroupChatPanelStrings): string {
  if (state.task.status !== "completed") return "";
  return renderMessageBody(state.completionReportMarkdown?.trim() || "暂无完成报告。", strings);
}

function renderSupplementHistory(state: LoopGroupChatPanelState, segments: readonly LoopGroupChatSegment[]): string {
  if (state.historyLoading) return '<p class="supplement-history-status">正在加载历史记录…</p>';
  if (state.error) return `<p class="supplement-history-status">历史记录加载失败：${escapeHtml(state.error)}</p>`;
  const entries = segments.filter((segment) => segment.kind === "user-message" && segment.heading === "补充需求");
  if (!entries.length) return '<p class="supplement-history-status">暂无补充需求。</p>';
  return entries.slice().reverse().map((entry) => `<article class="supplement-history-item">${entry.timestamp
    ? `<time datetime="${escapeAttribute(entry.timestamp)}">${escapeHtml(formatBubbleTimestamp(entry.timestamp))}</time>`
    : ""}<div class="supplement-history-text">${escapeHtml(entry.body)}</div></article>`).join("");
}

export function buildLoopGroupChatPanelHtml(
  webview: vscode.Webview,
  state: LoopGroupChatPanelState,
  askThread: LoopAskThread = createEmptyLoopAskThread(),
  generation = 0,
  bubbleWindow?: LoopGroupChatBubbleWindow,
  options: { nonce?: string; binding?: LoopGroupChatBinding } = {},
): string {
  const nonce = options.nonce ?? getNonce();
  const strings = getStrings();
  const patch = buildLoopGroupChatPanelContentPatch(state, generation, bubbleWindow);
  const heading = patch.headingText;
  return `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: http: data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(heading)}</title>
    <style>
${LOOP_GROUP_CHAT_PANEL_STYLES}
${getMarkdownStyles(".markdown-body")}
${ACCEPTANCE_REVIEW_TABLE_STYLES}
      .message-text.markdown-body, .ask-chat-bubble.markdown-body { white-space: normal; --radius-md: var(--radius); }
      .dialog-upload-status[hidden] { display: none; }
      .dialog-upload-status { min-height: 18px; padding-top: 8px; color: var(--vscode-descriptionForeground); font-size: 12px; }
      .dialog-upload-status[data-error="true"] { color: var(--vscode-inputValidation-errorForeground, var(--vscode-errorForeground)); }
    </style>
  </head>
  <body data-task-id="${escapeAttribute(state.task.id)}">
    ${renderGroupChatLoading()}
    <div class="shell">
      <header class="topbar">
        <div class="title">
          <h1 id="panelHeading">${escapeHtml(patch.headingText)}</h1>
          <p id="panelSubtitle">${escapeHtml(patch.subtitleText)}</p>
        </div>
        <div class="actions" id="panelActions">
          <div class="action-slot" id="progressControlsSlot">${patch.progressControlsHtml}</div>
          <div class="action-slot" id="taskActionsSlot">${patch.actionsHtml}</div>
          <div class="action-slot" id="continueActionSlot">${patch.continueAction.html}</div>
        </div>
      </header>
${renderPanelDialog({
        backdropId: "continueDialogBackdrop",
        backdropAttributes: [["aria-hidden", "true"]],
        labelledBy: "continueDialogTitle",
        describedBy: "continueDialogDescription",
        titleHtml: `<h2 id="continueDialogTitle" class="dialog-title">${escapeHtml(strings.continueDialogTitle)}</h2>`,
        descriptionHtml: `<p id="continueDialogDescription" class="dialog-description">${escapeHtml(strings.continueDialogDescription)}</p>`,
        close: { id: "continueDialogCancel", label: strings.continueCancel, className: "icon-button" },
        bodyHtml: `<div class="dialog-body"><div id="supplementTabs" class="supplement-tabs" role="tablist" aria-label="补充需求" hidden><button id="supplementSubmitTab" class="supplement-tab active" type="button" role="tab" aria-selected="true" aria-controls="supplementSubmitPanel" tabindex="0">提交</button><button id="supplementHistoryTab" class="supplement-tab" type="button" role="tab" aria-selected="false" aria-controls="supplementHistoryPanel" tabindex="-1">历史</button></div><div id="supplementSubmitPanel"><label class="dialog-label" for="continueDialogInput">${escapeHtml(strings.continuePromptLabel)}</label><textarea id="continueDialogInput" class="dialog-textarea" spellcheck="true">${escapeHtml(strings.continuePromptDefault)}</textarea><div id="supplementUploadStatus" class="dialog-upload-status" role="status" aria-live="polite" hidden></div><div id="continueDialogError" class="dialog-error" aria-live="polite"></div></div><div id="supplementHistoryPanel" class="supplement-history" role="tabpanel" aria-labelledby="supplementHistoryTab" hidden>${patch.supplementHistoryHtml}</div></div>`,
        actionsHtml: renderModalActions("dialog-actions", `<button id="continueDialogConfirm" class="button primary" type="button">${escapeHtml(strings.continueConfirm)}</button>`),
      })}
      ${renderPanelDialog({
        backdropId: "completionReportBackdrop",
        backdropAttributes: [["aria-hidden", "true"]],
        dialogClassName: "dialog completion-report-dialog",
        labelledBy: "completionReportTitle",
        titleHtml: '<h2 id="completionReportTitle" class="dialog-title">完成报告</h2>',
        close: { id: "completionReportClose", label: "关闭", className: "icon-button" },
        bodyHtml: `<div id="completionReportContent" class="dialog-body completion-report-body" tabindex="0">${patch.completionReportHtml}</div>`,
      })}
${renderPanelDialog({
        backdropId: "modelSwitchBackdrop",
        backdropAttributes: [["aria-hidden", "true"]],
        labelledBy: "modelSwitchTitle",
        describedBy: "modelSwitchDescription",
        titleHtml: '<h2 id="modelSwitchTitle" class="dialog-title">切模型</h2>',
        close: { id: "modelSwitchCancel", label: "取消", className: "icon-button" },
        descriptionHtml: '<p id="modelSwitchDescription" class="dialog-description">在各角色所在 CLI 的当前配置中选择模型和思考力度。提交后，下一次主、子模型执行使用新设置；正在执行的调用不受影响，已暂停的任务直接继续。</p>',
        bodyHtml: `<div class="dialog-body">${patch.modelSwitchHtml}<div id="modelSwitchError" class="dialog-error" aria-live="polite"></div></div>`,
        actionsHtml: renderModalActions("dialog-actions", '<button id="modelSwitchConfirm" class="button primary" type="button">提交</button>'),
      })}
      ${renderPanelDialog({
        backdropId: "askChatBackdrop",
        backdropClassName: "dialog-backdrop ask-chat-backdrop",
        backdropAttributes: [["aria-hidden", "true"]],
        dialogClassName: "dialog ask-chat-dialog",
        labelledBy: "askChatTitle",
        describedBy: "askChatDescription",
        headerClassName: "dialog-header ask-chat-header",
        titleGroupClassName: "ask-chat-heading",
        titleHtml: `<h2 id="askChatTitle" class="dialog-title">${escapeHtml(strings.askDialogTitle)}</h2>`,
        descriptionHtml: `<p id="askChatDescription" class="dialog-description">${escapeHtml(strings.askDialogDescription)}</p>`,
        close: {
          id: "askChatClose",
          label: strings.askAnswerClose,
          className: "icon-button ask-chat-close",
        },
        afterHeaderHtml: `<div id="askChatMessages" class="ask-chat-log" aria-live="polite"></div><form id="askChatForm" class="ask-chat-composer"><label class="dialog-label" for="askChatInput">${escapeHtml(strings.askPromptLabel)}</label><textarea id="askChatInput" class="dialog-textarea" spellcheck="true" placeholder="${escapeAttribute(strings.askChatPlaceholder)}"></textarea><div class="ask-chat-actions"><span id="askChatBusy" class="ask-chat-busy" role="status"${state.mainModelBusy && !askThread.running ? "" : " hidden"}>${escapeHtml(strings.askChatBusy)}</span><button id="askChatAbort" class="icon-button stop-button" type="button" title="${escapeAttribute(strings.askChatAbort)}" aria-label="${escapeAttribute(strings.askChatAbort)}"${askThread.running ? "" : " hidden"}><svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2" /></svg></button><button id="askChatSend" class="icon-button send-icon-button" type="submit" title="${escapeAttribute(strings.askChatSend)}" aria-label="${escapeAttribute(strings.askChatSend)}"${state.mainModelBusy && !askThread.running ? ' aria-describedby="askChatBusy"' : ""}><svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 2L11 13" /><path d="M22 2L15 22L11 13L2 9L22 2Z" /></svg></button></div></form>`,
      })}
      <div id="clarificationSlot"></div>
      <template id="pendingClarification">${patch.clarificationHtml}</template>
      ${hasGroupAcceptancePlan(state) ? renderGroupAcceptancePlanDialogs() : ""}
      ${renderPanelDialog({
        backdropId: "filePreviewBackdrop",
        backdropClassName: "dialog-backdrop file-preview-backdrop",
        backdropAttributes: [["aria-hidden", "true"]],
        dialogClassName: "dialog file-preview-dialog",
        labelledBy: "filePreviewTitle",
        titleHtml: `<h2 id="filePreviewTitle" class="dialog-title">${escapeHtml(strings.communicationFileDialogTitle)}</h2>`,
        descriptionHtml: `<p id="filePreviewPath" class="dialog-description"></p>`,
        close: { id: "filePreviewClose", label: strings.communicationFileClose, className: "icon-button" },
        bodyHtml: `<div class="dialog-body file-preview-body"><div id="filePreviewError" class="dialog-error" aria-live="polite"></div><div id="filePreviewContent" class="markdown-body"></div></div>`,
      })}
      <div class="layout">
        <button id="sidebarBackdrop" class="sidebar-backdrop" type="button" aria-label="${escapeAttribute(strings.hideSidebar)}" tabindex="-1" hidden></button>
        <aside id="panelSidebar" class="sidebar" aria-label="${escapeAttribute(strings.sidebarLabel)}" tabindex="-1">
          <div id="taskPanelSlot">${patch.taskPanelHtml}</div>
          <div id="rosterPanelSlot">${patch.rosterPanelHtml}</div>
        </aside>
        <button id="sidebarToggle" class="sidebar-toggle" type="button" aria-controls="panelSidebar" aria-expanded="false" aria-label="${escapeAttribute(strings.showSidebar)}" title="${escapeAttribute(strings.showSidebar)}">
          <svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 5 16 12 9 19" /></svg>
        </button>
        <main class="main">
          <div id="timelineSlot">${patch.timelineHtml}</div>
	          <div id="scrollToBottomWrap" class="scroll-to-bottom-wrap" aria-hidden="true">
	            <button id="scrollToBottomButton" class="scroll-to-bottom-button" type="button" data-action="scrollToBottom" aria-label="${escapeAttribute(strings.scrollToBottomAria)}" title="${escapeAttribute(strings.scrollToBottomAria)}" aria-hidden="true">
	              <svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
	                <line x1="12" y1="6" x2="12" y2="18" />
	                <polyline points="7 13 12 18 17 13" />
	              </svg>
	            </button>
	          </div>
	        </main>
	      </div>
	    </div>
    <script nonce="${nonce}">${neutralizeInlineScriptEndTags(getMarkedScript())}</script>
	    <script nonce="${nonce}">${neutralizeInlineScriptEndTags(getJsonFormatterScript())}</script>
	    <script nonce="${nonce}">
	      const vscode = acquireVsCodeApi();
          ${persistPanelBindingScript(options.binding, state.loopPlus !== undefined)}
          const escapeHtml = askEscape;
${neutralizeInlineScriptEndTags(CHAT_MARKDOWN_SCRIPT)}
${neutralizeInlineScriptEndTags(CHAT_COPY_SCRIPT)}
	      const chatMarkdownSources = new WeakMap();
	      function copyChatSelectionToHost(text) {
	        if (!text || !text.trim()) return false;
	        if (text.length > ${MAX_GROUP_CHAT_COPY_LENGTH}) {
	          vscode.postMessage({ type: "loopGroupChatChat:copyTooLarge" });
	          return false;
	        }
	        vscode.postMessage({ type: "loopGroupChatChat:copyText", text });
	        return true;
	      }
	      document.addEventListener("keydown", (event) => {
	        if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || (event.key || "").toLowerCase() !== "c") return;
	        if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
	        if (copyChatSelectionToHost(readChatCopyText(window.getSelection()))) event.preventDefault();
	      });
	      const PANEL_GENERATION = ${Math.max(0, Math.floor(generation))};
	      const AUTO_REFRESH_INTERVAL_MS = 5000;
	      const SCROLL_BOTTOM_THRESHOLD = 50;
	      const SCROLL_BUTTON_SUPPRESS_MS = 400;
	      const sidebarElement = document.querySelector(".sidebar");
	      const layoutElement = document.querySelector(".layout");
	      const sidebarToggle = document.getElementById("sidebarToggle");
	      const sidebarBackdrop = document.getElementById("sidebarBackdrop");
	      const narrowSidebarQuery = window.matchMedia("(max-width: 780px)");
	      let sidebarOpen = false;
	      const mainElement = document.querySelector(".main");
	      const renderedSlotHtml = new WeakMap();
	      const deferredChatCopySlots = new Map();
	      document.addEventListener("selectionchange", () => {
	        for (const [slot, html] of [...deferredChatCopySlots]) {
	          replaceHtml(slot, html);
	        }
            requestOlderMessages();
	      });
	      document.querySelectorAll("#progressControlsSlot, #taskActionsSlot, #continueActionSlot, #taskPanelSlot, #rosterPanelSlot, #timelineSlot, #completionReportContent").forEach((slot) => {
	        renderedSlotHtml.set(slot, { initial: slot.innerHTML });
	      });
	      const clarificationSlot = document.getElementById("clarificationSlot");
	      const pendingClarification = document.getElementById("pendingClarification");
	      const continueDialogBackdrop = document.getElementById("continueDialogBackdrop");
	      const continueDialogInput = document.getElementById("continueDialogInput");
	      const continueDialogError = document.getElementById("continueDialogError");
	      const continueDialogConfirm = document.getElementById("continueDialogConfirm");
	      const supplementUploadStatus = document.getElementById("supplementUploadStatus");
	      const continueDialogCancel = document.getElementById("continueDialogCancel");
	      const continueActionSlot = document.getElementById("continueActionSlot");
	      let continueAction = ${embedJson(patch.continueAction)};
	      let exportLogsPending = false;
	      let appliedPatchGeneration = PANEL_GENERATION;
          let olderMessages = 0;
          let receivedHistoryHtml = [];
          let historyRequestPending = false;
          let pendingAcceptanceTarget = "";
          let pendingHistoryScroll = ${state.historyLoading === true} ? getStoredState().scroll : undefined;
          if (pendingHistoryScroll && mainElement) {
            for (const event of ["wheel", "pointerdown", "touchstart", "keydown"]) {
              mainElement.addEventListener(event, () => { pendingHistoryScroll = undefined; }, { passive: true, once: true });
            }
          }
	      function actionButton(action) {
	        return document.querySelector('[data-action="' + action + '"]');
	      }
	      function syncExportLogsButton() {
	        const button = actionButton("exportLogs");
	        if (!button) return;
	        button.disabled = exportLogsPending;
	        button.textContent = exportLogsPending ? "${escapeJsString(strings.exportingLogs)}" : "${escapeJsString(strings.exportLogs)}";
	      }
	      const askChatBackdrop = document.getElementById("askChatBackdrop");
	      const askChatMessages = document.getElementById("askChatMessages");
	      const askChatForm = document.getElementById("askChatForm");
	      const askChatInput = document.getElementById("askChatInput");
	      const askChatSend = document.getElementById("askChatSend");
	      const askChatBusy = document.getElementById("askChatBusy");
	      const askChatAbort = document.getElementById("askChatAbort");
	      const askChatClose = document.getElementById("askChatClose");
	      const scrollToBottomWrap = document.getElementById("scrollToBottomWrap");
	      const scrollToBottomButton = document.getElementById("scrollToBottomButton");
	      const filePreviewBackdrop = document.getElementById("filePreviewBackdrop");
	      const filePreviewPath = document.getElementById("filePreviewPath");
	      const filePreviewError = document.getElementById("filePreviewError");
	      const filePreviewContent = document.getElementById("filePreviewContent");
	      const filePreviewClose = document.getElementById("filePreviewClose");
	      const completionReportBackdrop = document.getElementById("completionReportBackdrop");
	      const completionReportClose = document.getElementById("completionReportClose");
	      const panelActions = document.getElementById("panelActions");
	      let autoRefreshTimer = undefined;
	      let suppressScrollButtonUntil = 0;
	      let continueDialogOpen = false;
	      let continueRequestPending = false;
	      let continueRequestId = null;
	      let continueDialogMode = undefined;
	      let supplementDialogGeneration = 0;
	      let supplementUploadSequence = 0;
	      let supplementUploadsInProgress = 0;
	      let supplementUploadError = "";
	      const pendingSupplementUploads = new Map();
	      let continueDialogOpener = null;
	      let dialogStateRestored = false;
	      let askDialogOpen = false;
	      let askDialogOpener = null;
	      let askThread = ${embedJson(askThread)};
	      const pendingAskTurns = new Map();
	      let askSubmissionError = "";
	      const requestSessionId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
	      let requestSequence = 0;
	      let mainModelBusy = ${state.mainModelBusy === true};
	      let communicationPreviewOpen = false;
	      let communicationPreviewOpener = null;
	      let communicationPreviewSeq = 0;
	      let completionReportOpen = false;

	      function setSidebarOpen(open, restoreFocus = false) {
	        sidebarOpen = narrowSidebarQuery.matches && open;
	        layoutElement.classList.toggle("sidebar-open", sidebarOpen);
	        sidebarToggle.setAttribute("aria-expanded", String(sidebarOpen));
	        const label = sidebarOpen ? "${escapeJsString(strings.hideSidebar)}" : "${escapeJsString(strings.showSidebar)}";
	        sidebarToggle.setAttribute("aria-label", label);
	        sidebarToggle.title = label;
	        sidebarBackdrop.hidden = !sidebarOpen;
	        sidebarElement.inert = narrowSidebarQuery.matches && !sidebarOpen;
	        sidebarElement.setAttribute("aria-hidden", String(sidebarElement.inert));
	        if (sidebarOpen) {
	          sidebarElement.focus({ preventScroll: true });
	        } else if (restoreFocus && narrowSidebarQuery.matches) {
	          sidebarToggle.focus({ preventScroll: true });
	        }
	      }

	      function syncSidebarMode() {
	        const restoreFocus = narrowSidebarQuery.matches && sidebarElement.contains(document.activeElement);
	        setSidebarOpen(false, restoreFocus);
	      }

	      function handleSidebarKeydown(event) {
	        if (event.key === "Escape" && sidebarOpen && !event.defaultPrevented && !document.querySelector(".dialog-backdrop.visible, dialog[open]")) {
	          event.preventDefault();
	          setSidebarOpen(false, true);
	        }
	      }

	      sidebarToggle.addEventListener("click", () => setSidebarOpen(!sidebarOpen, true));
	      sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false, true));
	      narrowSidebarQuery.addEventListener("change", syncSidebarMode);
	      document.addEventListener("keydown", handleSidebarKeydown);
	      syncSidebarMode();

	      function getStoredState() {
	        return vscode.getState() || {};
	      }

	      function getStoredScrollState() {
	        const scroll = getStoredState().scroll;
	        return scroll && typeof scroll === "object" ? scroll : {};
	      }

	      function getStoredDialogState() {
	        const dialog = getStoredState().dialog;
	        return dialog && typeof dialog === "object" ? dialog : {};
	      }

	      function saveDialogState() {
	        if (!dialogStateRestored) {
	          return;
	        }
	        const existingDialog = getStoredDialogState();
	        vscode.setState({
	          ...getStoredState(),
	          dialog: {
	            ...existingDialog,
	            open: continueDialogOpen,
	            mode: continueDialogMode,
	            prompt: continueDialogInput ? continueDialogInput.value : existingDialog.prompt,
	            tab: continueDialogMode === "supplement" && document.getElementById("supplementHistoryTab")?.getAttribute("aria-selected") === "true" ? "history" : "submit",
	          },
	        });
	      }

	      function clearDialogState() {
	        const { dialog: _dialog, ...rest } = getStoredState();
	        vscode.setState(rest);
	      }

	      function getDistanceToBottom() {
	        if (!mainElement) {
	          return 0;
	        }
	        return mainElement.scrollHeight - mainElement.scrollTop - mainElement.clientHeight;
	      }

	      function isNearBottom() {
	        return getDistanceToBottom() <= SCROLL_BOTTOM_THRESHOLD;
	      }

	      function updateScrollToBottomButton(forceHide = false) {
	        if (!mainElement || !scrollToBottomButton) {
	          return;
	        }
	        const hasOverflow = mainElement.scrollHeight > mainElement.clientHeight + 1;
	        const suppressed = Date.now() < suppressScrollButtonUntil;
	        const shouldShow = !forceHide && !suppressed && hasOverflow && getDistanceToBottom() > SCROLL_BOTTOM_THRESHOLD;
	        scrollToBottomButton.classList.toggle("visible", shouldShow);
	        scrollToBottomButton.setAttribute("aria-hidden", String(!shouldShow));
	        if (scrollToBottomWrap) {
	          scrollToBottomWrap.setAttribute("aria-hidden", String(!shouldShow));
	        }
	      }

	      function scrollMainToBottom(behavior = "auto") {
	        if (!mainElement) {
	          return;
	        }
	        suppressScrollButtonUntil = Date.now() + SCROLL_BUTTON_SUPPRESS_MS;
	        mainElement.scrollTo({ top: mainElement.scrollHeight, behavior });
	        const existingScroll = getStoredScrollState();
	        vscode.setState({
	          ...getStoredState(),
	          scroll: {
	            ...existingScroll,
	            top: mainElement.scrollHeight,
	            sidebarTop: sidebarElement ? sidebarElement.scrollTop : existingScroll.sidebarTop,
	            stickToBottom: true,
	          },
	        });
	        updateScrollToBottomButton(true);
	        window.requestAnimationFrame(() => updateScrollToBottomButton());
	        window.setTimeout(() => updateScrollToBottomButton(), SCROLL_BUTTON_SUPPRESS_MS + 20);
	      }

	      function saveScrollState() {
            if (pendingHistoryScroll) return;
	        if (!mainElement && !sidebarElement) {
	          return;
	        }
	        const existingScroll = getStoredScrollState();
	        vscode.setState({
	          ...getStoredState(),
	          scroll: {
	            ...existingScroll,
	            top: mainElement ? mainElement.scrollTop : existingScroll.top,
	            sidebarTop: sidebarElement ? sidebarElement.scrollTop : existingScroll.sidebarTop,
	            stickToBottom: mainElement ? isNearBottom() : existingScroll.stickToBottom,
	          },
	        });
	      }

	      function restoreScrollState(scroll = getStoredState().scroll) {
	        if (!mainElement) {
	          return;
	        }
	        if (!scroll || typeof scroll !== "object") {
	          updateScrollToBottomButton();
	          return;
	        }
	        if (scroll.stickToBottom) {
	          mainElement.scrollTop = mainElement.scrollHeight;
	        } else if (typeof scroll.top === "number" && Number.isFinite(scroll.top)) {
	          mainElement.scrollTop = Math.min(scroll.top, mainElement.scrollHeight);
	        }
	        if (sidebarElement && typeof scroll.sidebarTop === "number" && Number.isFinite(scroll.sidebarTop)) {
	          sidebarElement.scrollTop = Math.min(scroll.sidebarTop, sidebarElement.scrollHeight);
	        }
	        updateScrollToBottomButton();
	      }

	      function requestRefresh() {
	        saveScrollState();
	        saveDialogState();
	        vscode.postMessage({ type: "loopGroupChatChat:refresh", ...(continueRequestId ? { continueRequestId } : {}) });
	      }

	      function setContinueDialogError(message) {
	        if (!continueDialogError) {
	          return;
	        }
	        continueDialogError.textContent = message || "";
	      }

	      function setSupplementUploadStatus(message, isError = false) {
	        if (!supplementUploadStatus) return;
	        supplementUploadStatus.textContent = message || "";
	        supplementUploadStatus.hidden = !message;
	        supplementUploadStatus.setAttribute("data-error", String(isError));
	      }

	      function syncSupplementUploadState() {
	        if (continueDialogConfirm && continueDialogMode === "supplement") {
	          continueDialogConfirm.disabled = supplementUploadsInProgress > 0;
	          continueDialogConfirm.setAttribute("aria-busy", String(supplementUploadsInProgress > 0));
	        }
	        if (continueDialogInput) continueDialogInput.setAttribute("aria-busy", String(supplementUploadsInProgress > 0));
	      }

	      function buildSupplementAttachmentText(paths) {
	        if (!Array.isArray(paths) || paths.length === 0) return "";
	        return paths.map((item) => "@" + (/\\s/.test(item) ? JSON.stringify(item) : item)).join(" ") + " ";
	      }

	      function insertSupplementAttachmentText(text) {
	        if (!continueDialogInput || !text) return;
	        const value = continueDialogInput.value || "";
	        const start = typeof continueDialogInput.selectionStart === "number" ? continueDialogInput.selectionStart : value.length;
	        const end = typeof continueDialogInput.selectionEnd === "number" ? continueDialogInput.selectionEnd : value.length;
	        continueDialogInput.value = value.slice(0, start) + text + value.slice(end);
	        const caret = start + text.length;
	        continueDialogInput.focus();
	        continueDialogInput.setSelectionRange(caret, caret);
	        saveDialogState();
	      }

	      function readSupplementFileAsDataUrl(file) {
	        return new Promise((resolve, reject) => {
	          const reader = new FileReader();
	          reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("读取附件失败，请重试。"));
	          reader.onerror = () => reject(new Error("读取附件失败，请重试。"));
	          reader.readAsDataURL(file);
	        });
	      }

	      function getSupplementClipboardFiles(event) {
	        const items = event.clipboardData && event.clipboardData.items ? Array.from(event.clipboardData.items) : [];
	        return items.filter((item) => item.kind === "file").map((item) => item.getAsFile()).filter((file) => file);
	      }

	      async function uploadSupplementClipboardFiles(files) {
	        if (!continueDialogOpen || continueDialogMode !== "supplement") return;
	        const generation = supplementDialogGeneration;
	        const oversized = files.find((file) => typeof file.size === "number" && file.size > ${UPLOAD_MAX_FILE_BYTES});
	        if (files.length > ${UPLOAD_MAX_FILES}) {
	          setSupplementUploadStatus("附件数量过多：最多 ${UPLOAD_MAX_FILES} 个。", true);
	          return;
	        }
	        if (oversized) {
	          setSupplementUploadStatus("附件“" + (oversized.name || "文件") + "”超过单文件大小限制（20 MiB）。", true);
	          return;
	        }
	        supplementUploadsInProgress += 1;
	        setSupplementUploadStatus("正在上传附件（" + supplementUploadsInProgress + "）…");
	        syncSupplementUploadState();
	        try {
	          const payloadFiles = [];
	          for (const file of files) {
	            payloadFiles.push({ name: file.name || "图片", type: file.type || "", dataUrl: await readSupplementFileAsDataUrl(file) });
	          }
	          if (!continueDialogOpen || continueDialogMode !== "supplement" || generation !== supplementDialogGeneration) return;
	          const requestId = nextRequestId("supplement-upload");
	          pendingSupplementUploads.set(requestId, generation);
	          vscode.postMessage({ type: "loopGroupChatChat:uploadFiles", requestId, taskId: document.body.dataset.taskId, files: payloadFiles });
	        } catch (error) {
	          if (generation === supplementDialogGeneration) {
	            if (continueDialogOpen && continueDialogMode === "supplement") {
	              supplementUploadError = error && error.message ? String(error.message) : "读取附件失败，请重试。";
	              setSupplementUploadStatus(supplementUploadError, true);
	            }
	            supplementUploadsInProgress = Math.max(0, supplementUploadsInProgress - 1);
	            syncSupplementUploadState();
	          }
	        }
	      }

	      function applySupplementUploadResult(message) {
	        if (!message || message.type !== "loopGroupChatChat:uploadResult") return false;
	        const generation = pendingSupplementUploads.get(message.requestId);
	        if (generation === undefined) return true;
	        pendingSupplementUploads.delete(message.requestId);
	        supplementUploadsInProgress = Math.max(0, supplementUploadsInProgress - 1);
	        const isCurrentDialog = continueDialogOpen && continueDialogMode === "supplement"
	          && generation === supplementDialogGeneration && message.taskId === document.body.dataset.taskId;
	        if (isCurrentDialog) {
	          const insertText = buildSupplementAttachmentText(message.paths);
	          if (insertText) insertSupplementAttachmentText(insertText);
	          if (message.error) {
	            supplementUploadError = String(message.error);
	            setSupplementUploadStatus(supplementUploadError, true);
	          } else if (insertText && !supplementUploadError) setSupplementUploadStatus("附件路径已添加到需求中。");
	          else if (supplementUploadsInProgress > 0) setSupplementUploadStatus("正在上传附件（" + supplementUploadsInProgress + "）…");
	          else setSupplementUploadStatus(supplementUploadError, Boolean(supplementUploadError));
	          syncSupplementUploadState();
	        }
	        return true;
	      }

	      function openContinueDialog(preservedPrompt, focusInput = true) {
	        if (!continueDialogBackdrop || !continueDialogInput || continueRequestPending) {
	          return;
	        }
	        const dialogOpener = focusInput ? document.activeElement : null;
	        continueDialogOpener = dialogOpener;
	        setContinueDialogError("");
	        continueDialogOpen = true;
	        continueDialogMode = "continue";
	        setSupplementTab("submit", false, false);
	        continueDialogInput.value = typeof preservedPrompt === "string" ? preservedPrompt : "${escapeJsString(strings.continuePromptDefault)}";
	        continueDialogBackdrop.classList.add("visible");
	        continueDialogBackdrop.setAttribute("aria-hidden", "false");
	        continueDialogConfirm && (continueDialogConfirm.dataset.mode = "continue");
	        saveDialogState();
	        requestRefresh();
	        if (focusInput) {
	          continueDialogInput.focus();
	          continueDialogInput.select();
	        }
	      }

	      function closeContinueDialog() {
	        if (!continueDialogBackdrop) {
	          return;
	        }
	        continueDialogOpen = false;
	        supplementDialogGeneration += 1;
	        pendingSupplementUploads.clear();
	        supplementUploadsInProgress = 0;
	        supplementUploadError = "";
	        continueDialogMode = undefined;
	        if (continueDialogConfirm) {
	          continueDialogConfirm.disabled = false;
	          continueDialogConfirm.removeAttribute("aria-busy");
	        }
	        continueDialogInput?.removeAttribute("aria-busy");
	        continueDialogBackdrop.classList.remove("visible");
	        continueDialogBackdrop.setAttribute("aria-hidden", "true");
	        if (continueDialogOpener?.isConnected) continueDialogOpener.focus({ preventScroll: true });
	        continueDialogOpener = null;
	        setContinueDialogError("");
	        setSupplementUploadStatus("");
	        clearDialogState();
	      }

	      function setSupplementTab(tab, focusTab = false, showTabs = true) {
	        const tabs = document.getElementById("supplementTabs");
	        const submitTab = document.getElementById("supplementSubmitTab");
	        const historyTab = document.getElementById("supplementHistoryTab");
	        const submitPanel = document.getElementById("supplementSubmitPanel");
	        const historyPanel = document.getElementById("supplementHistoryPanel");
	        if (!tabs || !submitTab || !historyTab || !submitPanel || !historyPanel) return;
	        const showHistory = showTabs && tab === "history";
	        tabs.hidden = !showTabs;
	        submitPanel.hidden = showHistory;
	        historyPanel.hidden = !showHistory;
	        if (showTabs) {
	          submitPanel.setAttribute("role", "tabpanel");
	          submitPanel.setAttribute("aria-labelledby", "supplementSubmitTab");
	        } else {
	          submitPanel.removeAttribute("role");
	          submitPanel.removeAttribute("aria-labelledby");
	        }
	        for (const [element, selected] of [[submitTab, !showHistory], [historyTab, showHistory]]) {
	          element.classList.toggle("active", selected);
	          element.setAttribute("aria-selected", String(selected));
	          element.tabIndex = selected ? 0 : -1;
	        }
	        if (continueDialogConfirm) continueDialogConfirm.hidden = showHistory;
	        if (focusTab) (showHistory ? historyTab : submitTab).focus();
	        saveDialogState();
	      }

	      function nextRequestId(prefix) {
	        return prefix + '-client-' + requestSessionId + '-' + (++requestSequence).toString(36);
	      }

	      function setContinueButtonPending(button, pending) {
	        button.setAttribute("aria-busy", String(pending));
	        if (pending) button.setAttribute("aria-label", "${escapeJsString(`${strings.continueTask}，${strings.continueTaskStarting}`)}");
	        else button.removeAttribute("aria-label");
	        button.querySelector(".continue-loading").hidden = !pending;
	      }

	      function syncContinueAction(requestAllowsContinue = true) {
	        if (!continueRequestPending || continueAction.html || actionButton("stopTask")) {
	          replaceHtml(continueActionSlot, continueAction.html);
	        }
	        const button = actionButton("continueTask");
	        if (!button) return;
	        button.disabled = continueRequestId !== null || !continueAction.canContinue || !requestAllowsContinue;
	        setContinueButtonPending(button, continueRequestPending);
	      }

	      function submitContinueDialog() {
	        if (!continueDialogInput || !continueDialogOpen || continueDialogMode !== "continue" || continueRequestPending) {
	          return;
	        }
	        const prompt = continueDialogInput.value.trim();
	        if (!prompt) {
	          setContinueDialogError("${escapeJsString(strings.continuePromptRequired)}");
	          continueDialogInput.focus();
	          return;
	        }
	        continueRequestPending = true;
	        continueRequestId = nextRequestId("continue");
	        closeContinueDialog();
	        syncContinueAction();
	        vscode.postMessage({ type: "loopGroupChatChat:continueTask", prompt, requestId: continueRequestId });
	      }

	      function applyContinueTaskSettled(message) {
	        if (!continueRequestId || message.requestId !== continueRequestId) return;
	        if (message.type === "loopGroupChatChat:continueTaskSettled") continueRequestId = null;
	        continueRequestPending = false;
	        syncContinueAction(message.canContinue === true);
	      }

	      function submitSupplementDialog() {
	        if (!continueDialogInput || !continueDialogOpen || continueDialogMode !== "supplement") {
	          return;
	        }
	        if (supplementUploadsInProgress > 0) {
	          setSupplementUploadStatus("请等待附件上传完成后再提交。", true);
	          return;
	        }
	        const prompt = continueDialogInput.value.trim();
	        if (!prompt) {
	          setContinueDialogError("${escapeJsString(strings.supplementPromptRequired)}");
	          continueDialogInput.focus();
	          return;
	        }
	        closeContinueDialog();
	        vscode.postMessage({ type: "loopGroupChatChat:supplementTask", prompt });
	      }

	      function openSupplementDialog(preservedPrompt, focusInput = true) {
	        if (!continueDialogBackdrop || !continueDialogInput) {
	          return;
	        }
	        const dialogOpener = focusInput ? document.activeElement : null;
	        continueDialogOpener = dialogOpener;
	        setContinueDialogError("");
	        continueDialogOpen = true;
	        supplementDialogGeneration += 1;
	        pendingSupplementUploads.clear();
	        supplementUploadsInProgress = 0;
	        supplementUploadError = "";
	        continueDialogMode = "supplement";
	        setSupplementTab("submit");
	        const titleElement = document.getElementById("continueDialogTitle");
	        const descriptionElement = document.getElementById("continueDialogDescription");
	        const labelElement = document.querySelector('label[for="continueDialogInput"]');
	        if (titleElement) {
	          titleElement.textContent = "${escapeJsString(strings.supplementDialogTitle)}";
	        }
	        if (descriptionElement) {
	          descriptionElement.textContent = "${escapeJsString(strings.supplementDialogDescription)}";
	        }
	        if (labelElement) {
	          labelElement.textContent = "${escapeJsString(strings.supplementPromptLabel)}";
	        }
	        continueDialogInput.value = typeof preservedPrompt === "string" ? preservedPrompt : "${escapeJsString(strings.supplementPromptDefault)}";
	        continueDialogBackdrop.classList.add("visible");
	        continueDialogBackdrop.setAttribute("aria-hidden", "false");
	        continueDialogConfirm && (continueDialogConfirm.dataset.mode = "supplement");
	        setSupplementUploadStatus("");
	        syncSupplementUploadState();
	        saveDialogState();
	        if (focusInput) {
	          continueDialogInput.focus();
	          continueDialogInput.select();
	        }
	      }

	      const ASK_WAITING_LABEL = "${escapeJsString(strings.askChatWaiting)}";
	      const ASK_QUEUED_LABEL = "${escapeJsString(strings.askChatQueued)}";
	      const ASK_EMPTY_LABEL = "${escapeJsString(strings.askChatEmpty)}";

	      function askEscape(value) {
	        return String(value == null ? "" : value)
	          .replace(/&/g, "&amp;")
	          .replace(/</g, "&lt;")
	          .replace(/>/g, "&gt;")
	          .replace(/"/g, "&quot;")
	          .replace(/'/g, "&#39;");
	      }

          function mountGroupChatMarkdown(root, onComplete, elements = Array.from(root.querySelectorAll("[data-markdown-source]"))) {
            let index = 0;
            function mountElement(element) {
              if (element.isConnected === false || element.getAttribute("data-markdown-source") === null) return;
              const links = Array.from(element.querySelectorAll(".communication-file-link"));
              const source = element.getAttribute("data-markdown-source") || "";
              chatMarkdownSources.set(element, source);
              const decisionJson = typeof element.closest === "function"
                && element.closest("article.message.decision-json") !== null;
              element.innerHTML = renderMarkdown(source, { collapseJsonTree: decisionJson });
              element.removeAttribute("data-markdown-source");
              links.forEach((link) => {
                const filePath = link.getAttribute("data-file-path");
                const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                const matches = [];
                while (walker.nextNode()) {
                  const text = walker.currentNode;
                  if (filePath && text.textContent.includes(filePath) && !text.parentElement.closest("pre, a, button, script")) {
                    matches.push(text);
                  }
                }
                matches.forEach((text) => {
                  const fragment = document.createDocumentFragment();
                  text.textContent.split(filePath).forEach((part, index) => {
                    if (index) {
                      fragment.appendChild(link.cloneNode(true));
                    }
                    fragment.appendChild(document.createTextNode(part));
                  });
                  text.replaceWith(fragment);
                });
              });
              mountJsonTreeHosts(element);
              if (typeof element.closest !== "function") return;
              const message = element.closest("article.message.acceptance-result");
              if (!message) return;
              element.querySelectorAll("table").forEach((table) => {
                const headers = Array.from(table.tHead && table.tHead.rows[0] ? table.tHead.rows[0].cells : [])
                  .map((cell) => (cell.textContent || "").trim());
                if (headers.length !== 2 || headers[0] !== "审查内容" || headers[1] !== "审查结果") return;
                table.classList.add("acceptance-review-table");
                const wrap = table.parentElement;
                if (wrap && wrap.classList.contains("markdown-table-wrap")) wrap.classList.add("acceptance-review-wrap");
                if (table.querySelector("colgroup")) return;
                const group = document.createElement("colgroup");
                const title = document.createElement("col");
                const result = document.createElement("col");
                title.className = "acceptance-review-title";
                result.className = "acceptance-review-result";
                group.append(title, result);
                table.insertBefore(group, table.firstChild);
              });
            }
            function mountBatch() {
              const start = elements.length > 1 ? performance.now() : 0;
              do {
                if (index >= elements.length) break;
                mountElement(elements[index++]);
              } while (index < elements.length && performance.now() - start < 8);
              if (index < elements.length) {
                window.setTimeout(mountBatch, 0);
              } else {
                if (onComplete) onComplete();
              }
            }
            mountBatch();
          }

	      function renderAskBubble(message) {
	        if (!message || message.role === "thinking") {
	          return "";
	        }
	        const role = message.role === "user"
	          ? "user"
	          : message.role === "system"
	            ? "system"
	            : "assistant";
	        const content = askEscape(message.content || "");
	        return '<article class="ask-chat-message ' + role + '"><div class="ask-chat-bubble markdown-body" data-markdown-source="' + content + '">' +
	          content +
	          "</div>" + (role === "user" && message.queued === true
	            ? '<div class="ask-chat-queued" role="status"><span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span><span>' + askEscape(ASK_QUEUED_LABEL) + '</span></div>'
	            : "") + "</article>";
	      }

	      function renderAskWaiting(label) {
	        return '<article class="ask-chat-message waiting"><div class="ask-chat-bubble ask-chat-waiting" role="status" aria-label="' +
	          askEscape(label) +
	          '"><span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span></div></article>';
	      }

	      function updateAskAnimationVisibility() {
	        if (askChatBackdrop) {
	          askChatBackdrop.classList.toggle("page-hidden", document.visibilityState !== "visible");
	        }
	      }

	      function scrollAskToBottom() {
	        if (askDialogOpen && askChatMessages) {
	          askChatMessages.scrollTop = askChatMessages.scrollHeight;
	        }
	      }

	      function renderAskThread(forceScroll = false) {
	        if (!askChatMessages) {
	          return;
	        }
	        if (!askDialogOpen) {
              updateAskAvailability();
              return;
            }
	        const messages = askThread && Array.isArray(askThread.messages)
	          ? askThread.messages.filter((message) => message && message.role !== "thinking")
	          : [];
	        messages.push(...pendingAskTurns.values());
	        if (askSubmissionError) messages.push({ role: "system", content: askSubmissionError });
	        const waiting = askThread && askThread.running && !askThread.queued
	          ? renderAskWaiting(ASK_WAITING_LABEL)
	          : pendingAskTurns.size > 0 ? renderAskWaiting("${escapeJsString(strings.askChatSubmitting)}") : "";
	        const html = messages.length || waiting
	          ? messages.map(renderAskBubble).join("") + waiting
	          : '<div class="ask-chat-empty">' + askEscape(ASK_EMPTY_LABEL) + "</div>";
	        const previous = renderedSlotHtml.get(askChatMessages);
	        const contentChanged = !previous || previous.source !== html;
	        replaceHtml(askChatMessages, html);
	        if (askDialogOpen && (contentChanged || forceScroll)) {
	          scrollAskToBottom();
	          window.requestAnimationFrame(scrollAskToBottom);
	        }
	        updateAskAvailability();
	      }

	      function updateAskAvailability() {
	        const running = pendingAskTurns.size > 0 || Boolean(askThread && askThread.running);
	        const showBusyNotice = mainModelBusy && !running;
	        if (askChatSend) {
	          askChatSend.disabled = false;
	          if (showBusyNotice) {
	            askChatSend.setAttribute("aria-describedby", "askChatBusy");
	          } else {
	            askChatSend.removeAttribute("aria-describedby");
	          }
	        }
	        if (askChatBusy) {
	          askChatBusy.hidden = !showBusyNotice;
	        }
	        if (askChatAbort) {
	          askChatAbort.hidden = !running;
	        }
	        if (askChatInput) {
	          askChatInput.disabled = false;
	        }
	      }

	      function applyAskThread(thread) {
	        if (!thread || typeof thread !== "object" || !Array.isArray(thread.messages)) {
	          return;
	        }
	        for (const message of thread.messages) {
	          if (message?.role === "user") pendingAskTurns.delete(message.id);
	        }
	        askThread = thread;
	        renderAskThread();
	      }

	      function rejectAskSubmission(message) {
	        const pending = pendingAskTurns.get(message.requestId);
	        if (!pending) return;
	        pendingAskTurns.delete(message.requestId);
	        askSubmissionError = message.error;
	        if (askChatInput && !askChatInput.value) {
	          askChatInput.value = pending.content;
	          saveAskDialogState();
	        }
	        renderAskThread();
	      }

	      function getStoredAskDialogState() {
	        const dialog = getStoredState().askDialog;
	        return dialog && typeof dialog === "object" ? dialog : {};
	      }

	      function saveAskDialogState() {
	        if (!dialogStateRestored) {
	          return;
	        }
	        vscode.setState({
	          ...getStoredState(),
	          askDialog: {
	            open: askDialogOpen,
	            draft: askChatInput ? askChatInput.value : "",
	          },
	        });
	      }

	      function showAskDialog() {
	        askDialogOpen = true;
	        if (askChatBackdrop) {
	          askChatBackdrop.classList.add("visible");
	          askChatBackdrop.setAttribute("aria-hidden", "false");
	        }
	        renderAskThread(true);
	      }

	      function hideAskDialog() {
	        askDialogOpen = false;
	        if (askChatBackdrop) {
	          askChatBackdrop.classList.remove("visible");
	          askChatBackdrop.setAttribute("aria-hidden", "true");
	        }
	      }

	      function openAskDialog(focusInput = true) {
	        const dialogOpener = focusInput ? document.activeElement : null;
	        askDialogOpener = dialogOpener;
	        showAskDialog();
	        if (focusInput && askChatBackdrop) {
	        }
	        saveAskDialogState();
	        vscode.postMessage({ type: "loopGroupChatChat:openAskDialog" });
	        if (focusInput && askChatInput) askChatInput.focus();
	      }

	      function closeAskDialog() {
	        hideAskDialog();
	        if (askDialogOpener?.isConnected) askDialogOpener.focus({ preventScroll: true });
	        askDialogOpener = null;
	        saveAskDialogState();
	        vscode.postMessage({ type: "loopGroupChatChat:closeAskDialog" });
	      }

	      function submitAskChat() {
	        if (!askChatInput) {
	          return;
	        }
	        const prompt = askChatInput.value.trim();
	        if (!prompt) {
	          askChatInput.focus();
	          return;
	        }
	        const requestId = nextRequestId("ask");
	        askSubmissionError = "";
	        pendingAskTurns.set(requestId, { id: requestId, role: "user", content: prompt });
	        askChatInput.value = "";
	        saveAskDialogState();
	        renderAskThread();
	        vscode.postMessage({ type: "loopGroupChatChat:askMainModel", prompt: prompt, requestId });
	      }

	      function restoreAskDialogState() {
	        const stored = getStoredAskDialogState();
	        hideAskDialog();
	        if (typeof stored.draft === "string" && askChatInput) {
	          askChatInput.value = stored.draft;
	        }
	      }

	      function restoreDialogState() {
	        restoreAskDialogState();
	        const dialog = getStoredDialogState();
	        dialogStateRestored = true;
	        if (dialog.mode === "ask") {
	          if (typeof getStoredAskDialogState().draft !== "string" && typeof dialog.prompt === "string" && askChatInput) {
	            askChatInput.value = dialog.prompt;
	          }
	          clearDialogState();
	          saveAskDialogState();
	          return;
	        }
	        saveAskDialogState();
	        if (!dialog.open || !continueDialogInput) {
	          return;
	        }
	        const preservedPrompt = typeof dialog.prompt === "string" ? dialog.prompt : undefined;
	        if (dialog.mode === "supplement") {
	          openSupplementDialog(preservedPrompt, false);
	          if (dialog.tab === "history") setSupplementTab("history");
	        } else if (dialog.mode === "continue") {
	          openContinueDialog(preservedPrompt, false);
	        } else {
	          return;
	        }
	        saveDialogState();
	      }

	      function getStoredCommunicationFile() {
	        const stored = getStoredState().communicationFile;
	        return stored && typeof stored === "object" ? stored : null;
	      }

	      function communicationPreviewErrorText(code) {
	        if (code === "missing") {
	          return "${escapeJsString(strings.communicationFileMissing)}";
	        }
	        if (code === "forbidden" || code === "invalid") {
	          return "${escapeJsString(strings.communicationFileForbidden)}";
	        }
	        if (code === "empty") {
	          return "${escapeJsString(strings.communicationFileEmpty)}";
	        }
	        if (code === "too_large") {
	          return "${escapeJsString(strings.communicationFileTooLarge)}";
	        }
	        return "${escapeJsString(strings.communicationFileUnreadable)}";
	      }

	      function showCommunicationFilePreview(filePath, html, errorText) {
	        if (!filePreviewBackdrop) {
	          return;
	        }
	        communicationPreviewOpen = true;
	        filePreviewBackdrop.classList.add("visible");
	        filePreviewBackdrop.setAttribute("aria-hidden", "false");
	        if (filePreviewPath) {
	          filePreviewPath.textContent = filePath || "";
	        }
	        if (filePreviewError) {
	          filePreviewError.textContent = errorText || "";
	        }
	        if (filePreviewContent) {
	          filePreviewContent.innerHTML = html || "";
	        }
	      }

	      function rememberCommunicationFilePreview(filePath, requestId, html) {
	        const cachedHtml = typeof html === "string" && html.length <= 200000 ? html : "";
	        vscode.setState({
	          ...getStoredState(),
	          communicationFile: {
	            open: true,
	            path: filePath,
	            requestId: requestId,
	            html: cachedHtml,
	          },
	        });
	        return cachedHtml;
	      }

	      function openCommunicationFilePreview(filePath, focusClose) {
	        communicationPreviewSeq += 1;
	        const requestId = String(Date.now()) + "-" + String(communicationPreviewSeq);
	        const existing = getStoredCommunicationFile();
	        const cachedHtml = existing && existing.path === filePath && typeof existing.html === "string" ? existing.html : "";
	        showCommunicationFilePreview(filePath, cachedHtml, cachedHtml ? "" : "${escapeJsString(strings.communicationFileLoading)}");
	        if (focusClose !== false) {
	          communicationPreviewOpener = document.activeElement;
	        }
	        rememberCommunicationFilePreview(filePath, requestId, cachedHtml);
	        vscode.postMessage({ type: "loopGroupChatChat:openCommunicationFile", requestId: requestId, path: filePath });
	        if (focusClose !== false && filePreviewClose) {
	          filePreviewClose.focus();
	        }
	      }

	      function closeCommunicationFilePreview() {
	        communicationPreviewOpen = false;
	        if (filePreviewBackdrop) {
	          filePreviewBackdrop.classList.remove("visible");
	          filePreviewBackdrop.setAttribute("aria-hidden", "true");
	        }
	        if (communicationPreviewOpener?.isConnected) communicationPreviewOpener.focus({ preventScroll: true });
	        communicationPreviewOpener = null;
	        if (filePreviewError) {
	          filePreviewError.textContent = "";
	        }
	        if (filePreviewContent) {
	          filePreviewContent.innerHTML = "";
	        }
	        const stored = Object.assign({}, getStoredState());
	        delete stored.communicationFile;
	        vscode.setState(stored);
	        if (!continueDialogOpen) {
	          requestRefresh();
	        }
	      }

	      function restoreCommunicationFilePreview() {
	        const stored = getStoredCommunicationFile();
	        if (!stored || !stored.open || typeof stored.path !== "string" || !stored.path) {
	          return;
	        }
	        openCommunicationFilePreview(stored.path, false);
	      }

	      function openCompletionReport() {
	        completionReportOpen = true;
	        panelActions.inert = true;
	        layoutElement.inert = true;
	        completionReportBackdrop.classList.add("visible");
	        completionReportBackdrop.setAttribute("aria-hidden", "false");
	        completionReportClose.focus();
	      }

	      function closeCompletionReport() {
	        completionReportOpen = false;
	        completionReportBackdrop.classList.remove("visible");
	        completionReportBackdrop.setAttribute("aria-hidden", "true");
	        layoutElement.inert = false;
	        panelActions.inert = false;
	        actionButton("viewCompletionReport")?.focus({ preventScroll: true });
	      }

	      function applyCommunicationFilePreview(message) {
	        const stored = getStoredCommunicationFile();
	        if (!message || message.type !== "loopGroupChatChat:communicationFile" || !stored || !stored.open) {
	          return;
	        }
	        if (stored.requestId !== message.requestId) {
	          return;
	        }
	        if (!message.ok) {
	          showCommunicationFilePreview(message.path || stored.path, "", communicationPreviewErrorText(message.error));
	          rememberCommunicationFilePreview(stored.path, stored.requestId, "");
	          return;
	        }
	        const html = typeof message.html === "string" ? message.html : "";
	        showCommunicationFilePreview(message.path || stored.path, html, "");
	        rememberCommunicationFilePreview(message.path || stored.path, stored.requestId, html);
	      }

	      function shouldAutoRefresh() {
	        return document.visibilityState === "visible";
	      }

	      function captureNestedScrollState(slot) {
	        const positions = [];
	        slot.querySelectorAll("*").forEach((element) => {
	          if (!element.scrollTop && !element.scrollLeft) {
	            return;
	          }
	          const path = [];
	          let current = element;
	          while (current !== slot) {
	            const parent = current.parentElement;
	            path.unshift(Array.prototype.indexOf.call(parent.children, current));
	            current = parent;
	          }
	          positions.push({ path, tagName: element.tagName, top: element.scrollTop, left: element.scrollLeft });
	        });
	        return positions;
	      }

	      function restoreNestedScrollState(slot, positions) {
	        positions.forEach((position) => {
	          const element = position.path.reduce((parent, index) => parent && parent.children[index], slot);
	          if (element && element.tagName === position.tagName) {
	            element.scrollTop = position.top;
	            element.scrollLeft = position.left;
	          }
	        });
	      }

          const timelineDisclosureStates = new Map();
          function restoreTimelineDisclosure(details) {
            const state = timelineDisclosureStates.get(details.id || details.dataset.acceptanceDisclosure);
            if (!state) return;
            details.open = state.open;
            if (state.focused && document.activeElement === document.body) {
              details.firstElementChild.focus({ preventScroll: true });
              state.focused = false;
            }
          }

	      function replaceHtml(slot, html) {
	        if (!slot || typeof html !== "string") {
	          return;
	        }
	        deferredChatCopySlots.delete(slot);
	        const previous = renderedSlotHtml.get(slot);
	        if (previous && previous.source === html) {
	          return;
	        }
	        if (previous && typeof previous.initial === "string") {
	          const holder = document.createElement("div");
	          holder.innerHTML = html;
	          if (holder.innerHTML === previous.initial) {
	            renderedSlotHtml.set(slot, { source: html });
	            return;
	          }
	        }
	        if (slot.id === "timelineSlot" || slot.id === "askChatMessages") {
	          const selection = window.getSelection();
	          if (selection && !selection.isCollapsed && (slot.contains(selection.anchorNode) || slot.contains(selection.focusNode))) {
	            deferredChatCopySlots.set(slot, html);
	            return;
	          }
	        }
	        const positions = captureNestedScrollState(slot);
	        const disclosures = timelineDisclosureStates;
	        if (slot.id === "timelineSlot") {
	          for (const state of disclosures.values()) state.focused = false;
	          for (const details of slot.querySelectorAll("details[data-acceptance-disclosure], details[data-subtask-disclosure]")) {
	            const focused = details.firstElementChild === document.activeElement;
	            disclosures.set(details.id || details.dataset.acceptanceDisclosure, { open: details.open, focused });
	          }
	        }
	        slot.innerHTML = html;
	        if (disclosures.size) {
	          for (const details of slot.querySelectorAll("details[data-acceptance-disclosure], details[data-subtask-disclosure]")) {
	            restoreTimelineDisclosure(details);
	          }
	        }
            mountGroupChatMarkdown(slot);
	        restoreNestedScrollState(slot, positions);
	        renderedSlotHtml.set(slot, { source: html });
	      }

	      function replaceRosterHtml(html) {
        const slot = document.getElementById("rosterPanelSlot");
        const sidebarTop = sidebarElement ? sidebarElement.scrollTop : 0;
        const current = slot.querySelector(".dispatch-limit-control");
        const incoming = document.createElement("div");
        incoming.innerHTML = html;
        const next = incoming.querySelector(".dispatch-limit-control");
        if (next) window.loopGroupChatDispatchLimitController.taskChanged(next.dataset.taskId);
        if (current && next && current.dataset.taskId === next.dataset.taskId) {
          window.loopGroupChatDispatchLimitController.sync(current, next);
          // Leave the native range attached: replacing it loses focus and
          // Chromium's ongoing pointer drag, even if it is reinserted later.
          const roster = current.parentElement;
          const nextRoster = next.parentElement;
          const nextProgress = new Map(Array.from(nextRoster.querySelectorAll("[data-member-business-progress]"),
            element => [element.dataset.memberBusinessProgress, element]));
          for (const element of roster.querySelectorAll("[data-member-business-progress]")) {
            const incoming = nextProgress.get(element.dataset.memberBusinessProgress);
            if (!incoming || element.isEqualNode(incoming)) continue;
            element.hidden = incoming.hidden;
            element.innerHTML = incoming.innerHTML;
          }
          const siblings = element => [...element.children].filter(child => child !== current && child !== next);
          const oldRows = siblings(roster);
          const newRows = siblings(nextRoster);
          if (oldRows.length !== newRows.length || oldRows.some((row, index) => !row.isEqualNode(newRows[index]))) {
            while (current.previousElementSibling) current.previousElementSibling.remove();
            while (current.nextElementSibling) current.nextElementSibling.remove();
            for (const row of [...nextRoster.children]) {
              if (row === next) break;
              roster.insertBefore(row, current);
            }
            while (next.nextElementSibling) roster.append(next.nextElementSibling);
          }
          renderedSlotHtml.set(slot, { source: html });
        } else {
          replaceHtml(slot, html);
        }
        if (sidebarElement) sidebarElement.scrollTop = sidebarTop;
      }

      function showPendingClarification() {
        if (!pendingClarification.content.firstElementChild) return;
        if (document.querySelector(".dialog-backdrop.visible, .overlay.visible, dialog[open]")) return;
        clarificationSlot.replaceChildren(pendingClarification.content);
        bindOrchestratorClarificationDialog();
      }

      function applyClarificationPatch(html, interactionId) {
        if (typeof html !== "string") return;
        const current = clarificationSlot.firstElementChild || pendingClarification.content.firstElementChild;
        if ((current?.dataset.interactionId || "") === (interactionId || "")) return;
        clarificationSlot.replaceChildren();
        pendingClarification.innerHTML = html;
        showPendingClarification();
      }

      const dialogVisibilityObserver = new MutationObserver(showPendingClarification);
      document.querySelectorAll(".dialog-backdrop, .overlay, dialog").forEach((dialog) => {
        dialogVisibilityObserver.observe(dialog, { attributes: true, attributeFilter: ["class", "open"] });
      });

          function focusPendingAcceptance() {
            if (!pendingAcceptanceTarget) return;
            const anchor = document.getElementById(pendingAcceptanceTarget);
            if (!anchor || !mainElement.contains(anchor)) {
              if (!olderMessages) pendingAcceptanceTarget = "";
              return;
            }
            pendingAcceptanceTarget = "";
            setSidebarOpen(false);
            const disclosureSelector = "details[data-acceptance-disclosure], details[data-subtask-disclosure]";
            for (let parent = anchor.closest("details"); parent; parent = parent.parentElement?.closest("details")) {
              parent.open = true;
            }
            for (const disclosure of anchor.querySelectorAll(disclosureSelector)) disclosure.open = true;
            const focusTarget = anchor.matches("details[data-subtask-disclosure]") ? anchor.firstElementChild : anchor;
            focusTarget.focus({ preventScroll: true });
            anchor.scrollIntoView({
              behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
              block: "center",
            });
          }

          function requestOlderMessages() {
            if (!olderMessages || historyRequestPending || deferredChatCopySlots.has(document.getElementById("timelineSlot"))) return;
            historyRequestPending = true;
            const generation = appliedPatchGeneration;
            window.requestAnimationFrame(() => {
              if (generation === appliedPatchGeneration && olderMessages) vscode.postMessage({
                type: "loopGroupChatChat:olderMessages", generation, remaining: olderMessages,
              });
            });
          }

          function finishHistoryBatch() {
            if (!olderMessages && pendingHistoryScroll) {
              const scroll = pendingHistoryScroll;
              pendingHistoryScroll = undefined;
              restoreScrollState(scroll);
            }
            focusPendingAcceptance();
            requestOlderMessages();
          }

          function prependHistoryBatch(message) {
            if (message.generation !== appliedPatchGeneration || message.before !== olderMessages || !historyRequestPending) return;
            const slot = document.getElementById("timelineSlot");
            const timeline = slot.firstElementChild;
            const template = document.createElement("template");
            template.innerHTML = message.html;
            const elements = Array.from(template.content.querySelectorAll("[data-markdown-source]"));
            const disclosures = Array.from(template.content.querySelectorAll("details[data-acceptance-disclosure], details[data-subtask-disclosure]"));
            const anchor = timeline.firstElementChild;
            const top = anchor.getBoundingClientRect().top;
            timeline.prepend(template.content);
            disclosures.forEach(restoreTimelineDisclosure);
            mainElement.scrollTop += anchor.getBoundingClientRect().top - top;
            receivedHistoryHtml.push(message.html);
            olderMessages = message.remaining;
            if (!olderMessages) {
              const tail = renderedSlotHtml.get(slot)?.source;
              if (tail) renderedSlotHtml.set(slot, { source: tail.replace('<div class="timeline">', () =>
                '<div class="timeline">' + receivedHistoryHtml.reverse().join("")) });
              receivedHistoryHtml = [];
            }
            mountGroupChatMarkdown(timeline, () => {
              if (message.generation !== appliedPatchGeneration) return;
              historyRequestPending = false;
              finishHistoryBatch();
            }, elements);
          }

	      function applyContentPatch(message) {
	        if (!message || message.type !== "loopGroupChatChat:contentPatch") {
	          return false;
	        }
	        const generation = typeof message.generation === "number" ? message.generation : 0;
	        if (generation < appliedPatchGeneration) {
	          return true;
	        }
	        appliedPatchGeneration = generation;
	        if (typeof state !== "undefined" && "taskAcceptancePlan" in message) {
	          state.taskAcceptancePlan = message.taskAcceptancePlan;
	        }
	        mainModelBusy = message.mainModelBusy === true;
	        updateAskAvailability();
	        const heading = document.getElementById("panelHeading");
	        if (heading && typeof message.headingText === "string") {
	          heading.textContent = message.headingText;
              heading.title = message.headingText;
	        }
	        const subtitle = document.getElementById("panelSubtitle");
	        if (subtitle && typeof message.subtitleText === "string") {
	          subtitle.textContent = message.subtitleText;
              subtitle.title = message.subtitleText;
	        }
	        if (typeof message.tabTitle === "string") document.title = message.tabTitle;
	        replaceHtml(document.getElementById("progressControlsSlot"), message.progressControlsHtml);
	        replaceHtml(document.getElementById("taskActionsSlot"), message.actionsHtml);
        syncExportLogsButton();
	        if (message.continueAction) {
	          continueAction = message.continueAction;
	          syncContinueAction();
	        }
	        replaceHtml(document.getElementById("taskPanelSlot"), message.taskPanelHtml);
	        replaceRosterHtml(message.rosterPanelHtml);
	        const shouldStick = isNearBottom();
	        const previousTop = mainElement ? mainElement.scrollTop : 0;
	        const timelineSlot = document.getElementById("timelineSlot");
	        // A partially prepended timeline no longer matches the original recent-message HTML.
	        if (mainElement && receivedHistoryHtml.length) renderedSlotHtml.delete(timelineSlot);
	        replaceHtml(timelineSlot, message.timelineHtml);
	        replaceHtml(document.getElementById("completionReportContent"), message.completionReportHtml);
	        replaceHtml(document.getElementById("supplementHistoryPanel"), message.supplementHistoryHtml);
	        if (mainElement) {
              receivedHistoryHtml = [];
              olderMessages = message.olderMessages || 0;
              historyRequestPending = false;
	          mainElement.scrollTop = shouldStick ? mainElement.scrollHeight : previousTop;
	          updateScrollToBottomButton();
	        }
	        if (mainElement && !message.historyLoading) finishHistoryBatch();
	        applyClarificationPatch(message.clarificationHtml, message.clarificationInteractionId);
	        return true;
	      }

	      function startAutoRefresh() {
	        if (autoRefreshTimer !== undefined) {
	          return;
	        }
	        autoRefreshTimer = window.setInterval(() => {
	          if (shouldAutoRefresh()) {
	            requestRefresh();
	          }
	        }, AUTO_REFRESH_INTERVAL_MS);
	      }

	      document.addEventListener("change", (event) => {
            const control = event.target;
            if (!(control instanceof HTMLInputElement) || !control.matches("[data-parallel-review-toggle]")) return;
            vscode.postMessage({ type: "loopGroupChatChat:setParallelReviewEnabled", value: control.checked });
          });

	      document.addEventListener("click", (event) => {
            if (handleChatImageClick(event)) {
              return;
            }
            if (handleChatLinkClick(event)) {
              return;
            }
	        const target = event.target.closest("[data-action]");
	        if (!target) {
	          return;
	        }
	        if (target.disabled) return;
        const action = target.getAttribute("data-action");
        if (action === "refresh") {
          requestRefresh();
          return;
        }
        if (action === "viewCompletionReport") {
          openCompletionReport();
          return;
        }
	        if (action === "openMainConversation") {
	          saveScrollState();
	          setSidebarOpen(false);
	          vscode.postMessage({ type: "loopGroupChatChat:openMainConversation" });
	          return;
	        }
	        if (action === "openSubtaskConversation") {
	          const subtaskId = target.getAttribute("data-subtask-id");
	          if (!subtaskId) return;
	          saveScrollState();
	          setSidebarOpen(false);
	          vscode.postMessage({ type: "loopGroupChatChat:openSubtaskConversation", subtaskId });
	          return;
	        }
	        if (action === "resumeInterruptedSubtask") {
	          const subtaskId = target.getAttribute("data-subtask-id");
	          const taskId = target.getAttribute("data-task-id");
	          const round = Number(target.getAttribute("data-round"));
	          const sessionToken = target.getAttribute("data-session-token");
	          if (!subtaskId || !taskId || !Number.isSafeInteger(round) || !sessionToken) return;
	          target.disabled = true;
	          target.textContent = "…";
	          target.title = "正在续跑此子任务";
	          target.setAttribute("aria-label", "正在续跑此子任务");
	          vscode.postMessage({
	            type: "loopGroupChatChat:resumeInterruptedSubtask", taskId, subtaskId, round, sessionToken,
	            ...(target.getAttribute("data-attempt-id") ? { attemptId: target.getAttribute("data-attempt-id") } : {}),
	          });
	          return;
	        }
	        if (action === "jumpToAcceptance") {
              pendingHistoryScroll = undefined;
              pendingAcceptanceTarget = target.getAttribute("data-acceptance-target");
              focusPendingAcceptance();
              return;
            }
	        if (action === "collapseDisclosure") {
	          const disclosure = target.closest("details[open]");
	          if (!disclosure) return;
	          disclosure.open = false;
	          disclosure.querySelector("summary")?.focus({ preventScroll: true });
	          return;
	        }
	        if (action === "continueTask") {
	          saveScrollState();
	          const titleElement = document.getElementById("continueDialogTitle");
	          const descriptionElement = document.getElementById("continueDialogDescription");
	          const labelElement = document.querySelector('label[for="continueDialogInput"]');
	          if (titleElement) {
	            titleElement.textContent = "${escapeJsString(strings.continueDialogTitle)}";
	          }
	          if (descriptionElement) {
	            descriptionElement.textContent = "${escapeJsString(strings.continueDialogDescription)}";
	          }
	          if (labelElement) {
	            labelElement.textContent = "${escapeJsString(strings.continuePromptLabel)}";
	          }
	          continueDialogConfirm && (continueDialogConfirm.dataset.mode = "continue");
	          openContinueDialog();
	          return;
	        }
	        if (action === "supplementTask") {
	          saveScrollState();
	          openSupplementDialog();
	          return;
	        }
	        if (action === "askMainModel") {
	          saveScrollState();
	          openAskDialog();
	          return;
	        }
        if (action === "newTaskContinue") {
          saveScrollState();
          vscode.postMessage({ type: "loopGroupChatChat:newTaskContinue" });
          return;
        }
        if (action === "exportLogs") {
          if (exportLogsPending) return;
          exportLogsPending = true;
          syncExportLogsButton();
          vscode.postMessage({ type: "loopGroupChatChat:exportLogs" });
          return;
        }
	        if (action === "acceptancePlan") {
	          saveScrollState();
	          if (typeof openAcceptancePlanDialog === "function") {
	            showToast("");
	            openAcceptancePlanDialog({ prompt: "验收方案" }, "group-chat", state.taskAcceptancePlan || buildSystemAcceptancePlan());
	          }
	          return;
	        }
	        if (action === "stopTask") {
	          const liveStopButton = actionButton("stopTask");
	          if (!liveStopButton || liveStopButton.disabled) return;
	          saveScrollState();
	          liveStopButton.disabled = true;
	          liveStopButton.textContent = "正在停止…";
	          vscode.postMessage({ type: "loopGroupChatChat:stopTask" });
	          return;
	        }
	        if (action === "scrollToBottom") {
	          scrollMainToBottom("smooth");
	          return;
	        }
	        if (action === "openCommunicationFile") {
	          const filePath = target.getAttribute("data-file-path");
	          if (filePath) {
	            openCommunicationFilePreview(filePath, true);
	          }
	          return;
	        }
	      });
	      function isLoopGroupChatHostMessage(event) {
	        return Boolean(event && event.data && typeof event.data === "object" && !Array.isArray(event.data)
	          && typeof event.data.type === "string");
	      }
	      window.addEventListener("message", (event) => {
            if (!isLoopGroupChatHostMessage(event)) return;
	        const message = event.data;
            if (message.type === "loopGroupChatChat:exportLogsSettled") {
              if (message.taskId !== document.body.dataset.taskId) return;
              exportLogsPending = false;
              syncExportLogsButton();
              return;
            }
            if (message.type === "loopGroupChatChat:parallelReviewEnabledSettled") {
              const control = document.querySelector("[data-parallel-review-toggle]");
              if (control && message.taskId === document.body.dataset.taskId && typeof message.value === "boolean") control.checked = message.value;
              return;
            }
            if (message.type === "loopGroupChatChat:dispatchLimitSettled") {
              window.loopGroupChatDispatchLimitController.settle(message);
              return;
            }
            if (message.type === "loopGroupChatChat:resumeInterruptedSubtaskSettled") {
              if (message.result !== "failed") return;
              let fallback;
              for (const button of document.querySelectorAll(".member-resume-button")) {
                if (button.getAttribute("data-task-id") !== message.taskId
                  || button.getAttribute("data-subtask-id") !== message.subtaskId
                  || button.getAttribute("data-round") !== String(message.round ?? "")
                  || button.getAttribute("data-attempt-id") !== (message.attemptId ?? null)) continue;
                button.disabled = false;
                button.textContent = "↻";
                button.title = button.getAttribute("data-resume-title") || "续跑此子任务";
                button.setAttribute("aria-label", button.getAttribute("data-resume-aria-label") || "续跑此子任务");
                fallback = button;
                break;
              }
              const memberStatus = Array.from(document.querySelectorAll(".member-meta[data-resume-task-id]"))
                .find(element => element.getAttribute("data-resume-task-id") === message.taskId
                  && element.getAttribute("data-resume-subtask-id") === message.subtaskId);
              let statusFeedback = memberStatus?.querySelector('[class^="member-status-"]:not(.member-status-line)')
                || memberStatus?.querySelector(".member-status-line");
              if (!statusFeedback) {
                const roster = document.querySelector("#rosterPanelSlot .roster") || document.getElementById("rosterPanelSlot");
                if (roster) {
                  statusFeedback = document.createElement("div");
                  statusFeedback.className = "member-status-pending member-resume-feedback";
                  statusFeedback.setAttribute("role", "status");
                  statusFeedback.setAttribute("aria-live", "polite");
                  statusFeedback.textContent = "子任务 " + (message.subtaskId || "") + " 的续跑未成功，请刷新状态后重试。";
                  roster.appendChild(statusFeedback);
                }
              }
              if (statusFeedback && !(fallback && fallback.isConnected)) statusFeedback.setAttribute("tabindex", "-1");
              (fallback && fallback.isConnected ? fallback : statusFeedback)?.focus({ preventScroll: true });
              return;
            }
	        if (message && (message.type === "loopGroupChatChat:continueTaskStarted" || message.type === "loopGroupChatChat:continueTaskSettled")) {
	          applyContinueTaskSettled(message);
	          return;
	        }
            if (message && message.type === "chatImageResolved") {
              applyChatImageSource(message);
              return;
            }
	        if (message.type === "loopGroupChatChat:historyBatch") {
              prependHistoryBatch(message);
              return;
            }
	        if (applyContentPatch(message)) {
	          return;
	        }
	        if (applySupplementUploadResult(message)) {
	          return;
	        }
	        if (message && message.type === "loopGroupChatChat:askThread") {
	          applyAskThread(message.thread);
	          return;
	        }
	        if (message && message.type === "loopGroupChatChat:askSubmissionRejected") {
	          rejectAskSubmission(message);
	          return;
	        }
	        if (message && message.type === "loopPlusAcceptancePlanSaved" && typeof handleAcceptancePlanSavedMessage === "function") {
	          if ("taskAcceptancePlan" in message) state.taskAcceptancePlan = message.taskAcceptancePlan;
	          showToast("");
	          handleAcceptancePlanSavedMessage(message);
	          return;
	        }
	        if (message && message.type === "loopPlusAcceptancePlanSelected" && typeof handleAcceptancePlanSelectedMessage === "function") {
	          handleAcceptancePlanSelectedMessage(message);
	          return;
	        }
	        if (message && message.type === "loopGroupChatChat:acceptancePlanUpdated" && typeof state !== "undefined") {
	          if (message.error) {
	            acceptancePlanDialog.submitting = false;
	            setAcceptancePlanSaving(false);
	            showAcceptancePlanError(message.error);
	          } else {
	            state.taskAcceptancePlan = message.plan ?? null;
	            closeAcceptancePlanDialog();
	          }
	          return;
	        }
	        applyCommunicationFilePreview(message);
	      });
	      if (mainElement) {
	        mainElement.addEventListener("scroll", () => {
	          saveScrollState();
	          updateScrollToBottomButton();
	        }, { passive: true });
	      }
	      if (continueDialogBackdrop) {
	        continueDialogBackdrop.addEventListener("click", (event) => {
	          if (event.target === continueDialogBackdrop) {
	            closeContinueDialog();
	          }
	        });
	      }
	      if (continueDialogCancel) {
	        continueDialogCancel.addEventListener("click", () => {
	          closeContinueDialog();
	        });
	      }
	      if (continueDialogConfirm) {
	        continueDialogConfirm.addEventListener("click", () => {
	          if (continueDialogConfirm.dataset.mode === "supplement") {
	            submitSupplementDialog();
	            return;
	          }
	          submitContinueDialog();
	        });
	      }
	      ["supplementSubmitTab", "supplementHistoryTab"].forEach((id, index) => {
	        const tab = document.getElementById(id);
	        if (!tab) return;
	        tab.addEventListener("click", () => setSupplementTab(index === 0 ? "submit" : "history"));
	        tab.addEventListener("keydown", (event) => {
	          if (event.key === "Escape") {
	            event.preventDefault();
	            closeContinueDialog();
	            return;
	          }
	          let target;
	          if (event.key === "ArrowLeft" || event.key === "ArrowRight") target = index === 0 ? "history" : "submit";
	          else if (event.key === "Home") target = "submit";
	          else if (event.key === "End") target = "history";
	          else return;
	          event.preventDefault();
	          setSupplementTab(target, true);
	        });
	      });
	      if (continueDialogInput) {
	        continueDialogInput.addEventListener("paste", (event) => {
	          if (continueDialogMode !== "supplement") return;
	          const files = getSupplementClipboardFiles(event);
	          if (!files.length) return;
	          event.preventDefault();
	          supplementUploadError = "";
	          setSupplementUploadStatus("");
	          void uploadSupplementClipboardFiles(files);
	        });
	        continueDialogInput.addEventListener("input", () => {
	          if (continueDialogOpen) {
	            saveDialogState();
	          }
	        });
	        continueDialogInput.addEventListener("compositionend", () => {
	          if (continueDialogOpen) {
	            saveDialogState();
	          }
	        });
	        continueDialogInput.addEventListener("keydown", (event) => {
	          if (event.key === "Escape") {
	            event.preventDefault();
	            closeContinueDialog();
	          }
	          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
	            event.preventDefault();
	            if (continueDialogConfirm && continueDialogConfirm.dataset.mode === "supplement") {
	              submitSupplementDialog();
	              return;
	            }
	            submitContinueDialog();
	          }
	        });
	      }
	      if (filePreviewBackdrop) {
	        filePreviewBackdrop.addEventListener("click", (event) => {
	          if (event.target === filePreviewBackdrop) {
	            closeCommunicationFilePreview();
	          }
	        });
	      }
	      if (filePreviewClose) {
	        filePreviewClose.addEventListener("click", () => {
	          closeCommunicationFilePreview();
	        });
	      }
	      completionReportBackdrop.addEventListener("click", (event) => {
	        if (event.target === completionReportBackdrop) closeCompletionReport();
	      });
	      completionReportClose.addEventListener("click", closeCompletionReport);
	      if (askChatMessages) {
	        askChatMessages.addEventListener("load", scrollAskToBottom, true);
	      }
	      if (askChatBackdrop) {
	        askChatBackdrop.addEventListener("click", (event) => {
	          if (event.target === askChatBackdrop) {
	            closeAskDialog();
	          }
	        });
	      }
	      if (askChatClose) {
	        askChatClose.addEventListener("click", () => {
	          closeAskDialog();
	        });
	      }
	      if (askChatAbort) {
	        askChatAbort.addEventListener("click", () => {
	          vscode.postMessage({ type: "loopGroupChatChat:abortMainModelQuestion" });
	        });
	      }
	      if (askChatForm) {
	        askChatForm.addEventListener("submit", (event) => {
	          event.preventDefault();
	          submitAskChat();
	        });
	      }
	      if (askChatInput) {
	        askChatInput.addEventListener("input", () => {
	          if (askDialogOpen) {
	            saveAskDialogState();
	          }
	        });
	        askChatInput.addEventListener("keydown", (event) => {
	          if (event.key === "Escape") {
	            event.preventDefault();
	            closeAskDialog();
	            return;
	          }
	          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
	            event.preventDefault();
	            submitAskChat();
	          }
	        });
	      }
	      document.addEventListener("keydown", (event) => {
	        if (event.key === "Escape" && askDialogOpen) {
	          event.preventDefault();
	          closeAskDialog();
	          return;
	        }
	        if (event.key === "Escape" && communicationPreviewOpen) {
	          event.preventDefault();
	          closeCommunicationFilePreview();
	          return;
	        }
	        if (event.key === "Escape" && completionReportOpen) {
	          event.preventDefault();
	          closeCompletionReport();
	        }
	      });
	      // Restore only after render state and close handlers have been initialized.
	      renderAskThread();
	      restoreDialogState();
	      if (sidebarElement) {
	        sidebarElement.addEventListener("scroll", () => {
	          saveScrollState();
	        }, { passive: true });
	      }
	      document.addEventListener("visibilitychange", () => {
	        updateAskAnimationVisibility();
	      });
	      document.addEventListener("visibilitychange", () => {
	        if (shouldAutoRefresh()) {
	          requestRefresh();
	        }
	      });
	      window.addEventListener("beforeunload", () => {
	        saveScrollState();
	        saveDialogState();
	        saveAskDialogState();
	        if (autoRefreshTimer !== undefined) {
	          window.clearInterval(autoRefreshTimer);
	        }
	      });
	      function finishInitialRender() {
	        document.getElementById("groupChatLoading").hidden = true;
	        if (!pendingHistoryScroll) restoreScrollState();
	        restoreCommunicationFilePreview();
	        showPendingClarification();
	        window.requestAnimationFrame(() => updateScrollToBottomButton());
	        startAutoRefresh();
	        vscode.postMessage({ type: "loopGroupChatChat:domReady", generation: PANEL_GENERATION });
	      }
	      updateAskAnimationVisibility();
          window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
            window.setTimeout(() => {
              if (${state.historyLoading === true}) {
                finishInitialRender();
                mountGroupChatMarkdown(document);
              } else {
                mountGroupChatMarkdown(document, finishInitialRender);
              }
            }, 0);
          }));
${orchestratorClarificationDialogScript()}
${LOOP_MODEL_SWITCH_SCRIPT}
${hasGroupAcceptancePlan(state) ? renderGroupAcceptancePlanScript(state) : ""}
${neutralizeInlineScriptEndTags(LOOP_GROUP_CHAT_DISPATCH_LIMIT_SCRIPT)}
	    </script>
  </body>
</html>`;
}

function hasGroupAcceptancePlan(state: LoopGroupChatPanelState): boolean {
  return Boolean(state.loopPlus);
}

function renderProgressControls(
  state: LoopGroupChatPanelState,
  strings: LoopGroupChatPanelStrings,
): string {
  const progressPercent = state.task.progressPercent ?? 0;
  const progressBand = Math.min(4, Math.floor(progressPercent / 20));
  return [
    `<div class="progress-controls"><span class="task-progress" data-progress-band="${progressBand}" role="progressbar" aria-label="总体进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progressPercent}">${progressPercent}%</span>`,
    state.task.canStopMainCompaction || (state.task.canStop && !state.task.canContinue)
      ? `<button class="button danger" type="button" data-action="stopTask" title="${escapeAttribute(strings.stopTaskTitle)}">${escapeHtml(strings.stopTask)}</button>`
      : "",
    "</div>",
  ].join("");
}

function renderPanelActions(state: LoopGroupChatPanelState, strings: LoopGroupChatPanelStrings): string {
  if (state.task.status === "completed") {
    return '<button class="button" type="button" data-action="viewCompletionReport" aria-haspopup="dialog">查看完成报告</button>';
  }
  return [
    state.task.canSupplement && state.task.status !== "stopped"
      ? `<button class="button primary" type="button" data-action="supplementTask" title="${escapeAttribute(strings.supplementTaskTitle)}">${escapeHtml(strings.supplementTask)}</button>`
      : "",
    state.task.canSupplement && state.task.status !== "stopped"
      ? `<button class="button" type="button" data-action="askMainModel" title="${escapeAttribute(strings.askMainModelTitle)}">${escapeHtml(strings.askMainModel)}</button>`
      : "",
    hasGroupAcceptancePlan(state)
      ? `<button class="button" type="button" data-action="acceptancePlan" title="${escapeAttribute(strings.acceptancePlanTitle)}">${escapeHtml(strings.acceptancePlan)}</button>`
      : "",
    `<button class="button" type="button" data-action="switchModels"${state.historyLoading ? " disabled" : ""} title="切换当前任务的主、子模型">切模型</button>`,
    state.task.status === "stopped"
      ? `<button class="button" type="button" data-action="exportLogs" title="${escapeAttribute(strings.exportLogsTitle)}">${escapeHtml(strings.exportLogs)}</button>`
      : "",
  ].join("");
}

function renderContinueAction(state: LoopGroupChatPanelState, strings: LoopGroupChatPanelStrings): string {
  return [
    state.task.canContinue
      ? `<button class="button primary" type="button" data-action="continueTask" title="${escapeAttribute(strings.continueTaskTitle)}">${escapeHtml(strings.continueTask)}<span class="continue-loading typing-dots" role="status" aria-label="${escapeAttribute(strings.continueTaskStarting)}" hidden><span aria-hidden="true"></span><span aria-hidden="true"></span><span aria-hidden="true"></span></span></button>`
      : "",
    state.task.status === "stopped"
      ? `<button class="button" type="button" data-action="newTaskContinue" title="${escapeAttribute(strings.newTaskContinueTitle)}">${escapeHtml(strings.newTaskContinue)}</button>`
      : "",
  ].join("");
}

function renderTaskPanel(
  state: LoopGroupChatPanelState,
  strings: LoopGroupChatPanelStrings,
  roster: readonly LoopGroupChatPanelParticipant[],
): string {
  return state.loopPlus ? renderLoopPlusPanels(state, strings) : renderClassicLoopPanel(state, strings, roster);
}

function renderClassicLoopPanel(
  state: LoopGroupChatPanelState,
  strings: LoopGroupChatPanelStrings,
  roster: readonly LoopGroupChatPanelParticipant[],
): string {
  const counts = new Map<string, number>();
  for (const participant of roster) {
    if (participant.role !== "main" && participant.role !== "subtask") continue;
    const status = participant.status === "failed" ? "error" : participant.status;
    counts.set(status, (counts.get(status) ?? 0) + 1);
  }
  const items: Array<readonly [string, ("pending" | "blocked" | "completed")?, boolean?]> = [
    ["running"],
    ["pending", "pending"],
    ["waiting_continuation", "pending", true],
    ["needs-review", "pending", true],
    ["blocked", "blocked"],
    ["error", "blocked", true],
    ["stopped", undefined, true],
    ["completed", "completed"],
    ["skipped"],
  ];
  const tags = items.flatMap(([status, statusTone, onlyWhenPresent]) => {
    const count = counts.get(status) ?? 0;
    if (onlyWhenPresent && count === 0) return [];
    const tone = count === 0 ? "empty" : statusTone;
    return [`<span class="loop-plus-status-tag"${tone ? ` data-loop-plus-tone="${tone}"` : ""} data-loop-count="${status}">${escapeHtml(formatParticipantStatus(state, status, strings))} ${count}</span>`];
  }).join("");
  const activity = mainActivityLabel(state) ?? formatParticipantStatus(state, state.task.status, strings);
  return `<section class="panel" data-loop-mode="classic" data-loop-status="${escapeAttribute(state.task.status)}">
    <h2>${escapeHtml(strings.taskStatusTitle)}</h2>
    <div class="meta-row loop-plus-activity" data-loop-field="activity"><div class="meta-label">${escapeHtml(strings.status)}</div><div class="meta-value">${escapeHtml(activity)}</div></div>
    ${state.routeCapabilityHold ? `<div class="notice route-capability-hold" role="status" data-route-capability-hold="awaiting_route_change">${escapeHtml(strings.loopPlusRouteCapabilityHold)}</div>` : ""}
    <div class="loop-plus-status-summary" role="group" aria-label="任务状态汇总">${tags}</div>
  </section>`;
}

function renderLoopPlusPanels(
  state: LoopGroupChatPanelState,
  strings: LoopGroupChatPanelStrings,
): string {
  const projection = state.loopPlus;
  if (!projection) {
    return "";
  }
  if (!projection.ok) {
    return `<section class="panel" data-loop-plus-mode="event_driven" data-loop-plus-status="invalid" data-loop-plus-phase="invalid">
      <h2>${escapeHtml(strings.taskStatusTitle)}</h2>
      <div class="notice" data-loop-plus-error="${escapeAttribute(projection.error)}">${escapeHtml(formatTemplate(strings.loopPlusInvalid, { reason: projection.error }))}</div>
    </section>`;
  }
  const activity = loopPlusActivityText(state, projection, strings);
  return `<section class="panel" data-loop-plus-mode="event_driven" data-loop-plus-status="${escapeAttribute(projection.activity)}" data-loop-plus-phase="${escapeAttribute(projection.phase)}">
    <h2>${escapeHtml(strings.taskStatusTitle)}</h2>
    <div class="meta-row loop-plus-activity" data-loop-plus-field="activity"><div class="meta-label">${escapeHtml(strings.status)}</div><div class="meta-value">${escapeHtml(activity)}</div></div>
    ${projection.routeCapabilityHold ? `<div class="notice loop-plus-route-capability-hold" role="status" data-loop-plus-route-hold="awaiting_route_change">${escapeHtml(strings.loopPlusRouteCapabilityHold)}</div>` : ""}
    ${renderLoopPlusStatusSummary(state, strings)}
    ${projection.parallelReviewProgress ? renderParallelReviewProgress(projection.parallelReviewProgress) : ""}
    ${projection.parallelReviewSupported ? `<label class="loop-plus-review-toggle" title="全局设置，从下次触发验收时生效"><span>并行验收</span><input type="checkbox" role="switch" data-parallel-review-toggle aria-label="并行验收" ${projection.parallelReviewEnabled !== false ? "checked" : ""} /></label>` : ""}
  </section>`;
}

function renderParallelReviewProgress(progress: NonNullable<Extract<LoopPlusPanelProjection, { ok: true }>["parallelReviewProgress"]>) {
  const reasons: Partial<Record<typeof progress.fallback[number]["reason"], string>> = {
    ...reviewProviderReasonLabels,
    "review-evidence-read-failed": "读取验收证据时失败",
    "relay-input-invalid": "reviewer 中转请求与冻结输入不符",
    "material-declaration-invalid": "交付路径超出可验收范围", "material-conflict": "交付声明与授权不一致",
    "material-path-missing": "找不到声明的交付路径", "material-read-failed": "无法读取交付材料",
    "completion-unobserved": "缺少本次执行的完成凭据", "active-write-conflict": "交付路径仍可能被写入",
    "invalid-receipt": "回执未通过校验", "material-drift": "冻结后交付材料发生变化",
    "unverified-route": "主会话配置尚未核实", "timeout": "操作超时",
    "permit-workspace-changed": "主任务工作区已变化", "permit-parent-changed": "验收已失去原主任务的归属",
    "permit-tab-changed": "原主任务标签已关闭或换绑", "permit-session-changed": "原主任务会话已换绑",
    "permit-binding-changed": "主会话已重连，需重新核验本批次的材料许可",
    "thread-mismatch": "CLI 原生会话与原主任务不符", "route-changed": "主任务的模型或运行配置已变化",
    "runner-unavailable": "主会话运行器尚未就绪", "runner-replaced": "主会话运行器已被替换",
    "binding-context-missing": "缺少原主会话的运行信息", "binding-refresh-timeout": "核对原主会话配置超时",
    "identity-mismatch": "无法确认本批验收的归属", "identity-changed": "原主连接的运行身份已失效",
    "material-missing": "冻结材料不可用", "batch-changed": "待验收批次发生变化",
    "receipt-repair-requested": "正在尝试修复单项验收回执", "receipt-repair-exhausted": "单项回执修复失败",
    "receipt-evidence": "冻结证据不足", "receipt-count": "缺少唯一的事件回执", "receipt-identity": "回执与冻结事件不符",
  };
  const lines = progress.slots ? [`${progress.deliveries} 项交付，${progress.started}/${progress.slots} 个验收会话已启动`] : [];
  if (progress.batches && progress.batches > 1) {
    lines.push(`${progress.batches} 批在途，共享 3 个验收席位，${progress.activeSlots ?? 0} 个使用中`);
    if (progress.waitingSlots) lines.push(`${progress.waitingSlots} 个验收会话等待空闲席位`);
    if (progress.waitingForCommit) lines.push("后批报告已保存，等待前批提交");
  }
  for (const slot of progress.fallback) {
    lines.push(`${slot.eventIds.length} 项转主审（${reasons[slot.reason] ?? "并行验收未完成"}，${slot.reason}）`);
  }
  return `<div class="loop-plus-review-capability" data-loop-plus-field="review-progress">${escapeHtml(lines.join("；"))}</div>`;
}

function loopPlusReviewStatusLabel(state: LoopGroupChatPanelState, strings: LoopGroupChatPanelStrings): string {
  switch (loopPlusActivityCopy(state)?.parallelReviewPhase) {
    case "preparing":
    case "running":
    case "verifying":
      return strings.loopPlusStatusParallelReviewing;
    case "main-verdict": return strings.loopPlusStatusReviewingReceipts;
    default: return strings.loopPlusStatusReviewing;
  }
}

function isLoopPlusParallelReviewParticipant(state: LoopGroupChatPanelState, participant: LoopGroupChatPanelParticipant): boolean {
  const projection = state.loopPlus;
  if (participant.role !== "subtask" || participant.status !== "reviewing" || !projection?.ok
    || projection.activity !== "reviewing") return false;
  const subtaskId = participant.subtaskId ?? participant.id;
  const review = getActiveLoopPlusReviews(projection).find((item) => item.subtaskId === subtaskId);
  if (!review || projection.parallelReviewPhase === "fallback") return false;
  const progress = projection.parallelReviewProgress;
  if (progress?.fallback.some((slot) => slot.eventIds.includes(review.eventId))) return false;
  if (progress) return progress.startedEventIds.includes(review.eventId);
  // Older hosts only expose the phase; still require this child's active event.
  return projection.parallelReviewPhase === "running" || projection.parallelReviewPhase === "verifying"
    || projection.parallelReviewPhase === "main-verdict";
}

function renderLoopPlusStatusSummary(state: LoopGroupChatPanelState, strings: LoopGroupChatPanelStrings): string {
  const members = state.rounds.flatMap((round) => round.participants).map((participant) => ({
    ...participant,
    status: isLoopPlusParallelReviewParticipant(state, participant) ? "parallel_reviewing" : participant.status,
  }));
  const latest = new Map(members.filter((member) => member.role === "subtask").map((member) => [member.id, member]));
  const counts = {
    ...summarizeLoopPlusMembers(members),
    parallel_reviewing: [...latest.values()].filter((member) => member.status === "parallel_reviewing").length,
  };
  const items: Array<readonly [keyof LoopPlusStatusSummary | "parallel_reviewing", string, ("pending" | "blocked" | "completed")?]> = [
    ["running", strings.loopPlusStatusRunning],
    ...(counts?.waiting_split ? [["waiting_split", "等待拆分", "pending"] as const] : []),
    ...(counts?.splitting ? [["splitting", "拆分中"] as const] : []),
    ["repairing", "修复中"],
    ["waiting_repair", "等待返修", "pending"],
    ...(counts.parallel_reviewing ? [["parallel_reviewing", strings.loopPlusStatusParallelReviewing] as const] : []),
    ["reviewing", strings.loopPlusStatusReviewing],
    ["queue", strings.loopPlusStatusQueued, "pending"],
    ["pending", strings.loopPlusStatusPending, "pending"],
    ["acceptance_failed", "验收失败", "blocked"],
    ["blocked", strings.participantStatusBlocked, "blocked"],
    ["completed", strings.participantStatusCompleted, "completed"],
  ];
  const tags = items.map(([field, label, statusTone]) => {
    const count = counts?.[field] ?? 0;
    const tone = count === 0 ? "empty" : statusTone;
    return `<span class="loop-plus-status-tag"${tone ? ` data-loop-plus-tone="${tone}"` : ""} data-loop-plus-count="${field}">${escapeHtml(label)} ${count}</span>`;
  }).join("");
  return `<div class="loop-plus-status-summary" role="group" aria-label="任务状态汇总">${tags}</div>`;
}

function loopPlusActivityCopy(state: LoopGroupChatPanelState): LoopPlusActivityCopy | undefined {
  const projection = state.loopPlus;
  if (!projection) return undefined;
  return resolveLoopPlusDisplayPhase({
    projection,
    task: { status: state.task.status, userStopSource: state.task.userStopSource },
  }).activityCopy;
}

function loopPlusActivityText(
  state: LoopGroupChatPanelState,
  projection: Extract<LoopPlusPanelProjection, { ok: true }>,
  strings: LoopGroupChatPanelStrings,
): string {
  const copy = loopPlusActivityCopy(state);
  if (copy?.waitingForStorage) return "等待任务存储确认启动";
  if (projection.activity === "review_pending" && projection.parallelReviewPhase === "main-verdict") return strings.loopPlusStatusReviewingReceipts;
  if (projection.activity !== "reviewing" && (projection.parallelReviewPhase === "preparing" || projection.parallelReviewPhase === "fallback")) {
    return loopPlusReviewStatusLabel(state, strings);
  }
  switch (projection.activity) {
    case "running":
    case "decomposing":
      return mainActivityLabel(state) ?? formatParticipantStatus(state, projection.activity, strings);
    case "waiting":
      return copy?.awaitingContinuation
        ? strings.loopPlusActivityAwaitingContinuation
        : mainActivityLabel(state) ?? strings.loopPlusActivityWaiting;
    case "review_pending":
      return strings.loopPlusActivityReviewPending;
    case "reviewing":
      return formatTemplate(strings.loopPlusActivityReviewing, {
        status: loopPlusReviewStatusLabel(state, strings),
        subtask: getActiveLoopPlusReviews(projection)
          .map((item) => loopPlusSubtaskLabel(state, item.subtaskId))
          .join("、"),
      });
    case "stopped":
      return copy?.pauseReason === "user-stop" ? strings.loopPlusActivityStopped : strings.loopPlusActivityTaskPaused;
    case "completed":
      return strings.loopPlusActivityCompleted;
    case "idle":
      return mainActivityLabel(state) ?? strings.loopPlusActivityIdle;
    case "paused":
      if (copy?.pauseReason === "user-stop") return strings.loopPlusActivityStopped;
      return copy?.pauseReason === "error"
        ? strings.loopPlusActivityPaused
        : strings.loopPlusActivityTaskPaused;
  }
}

function getActiveLoopPlusReviews(projection: Extract<LoopPlusPanelProjection, { ok: true }>): LoopPlusPanelReviewItem[] {
  return [projection.currentReview, ...projection.reviewQueue]
    .filter((item): item is LoopPlusPanelReviewItem => item !== null && projection.activeReviewEventIds?.includes(item.eventId) === true);
}

function loopPlusSubtaskLabel(state: LoopGroupChatPanelState, subtaskId: string): string {
  const normalized = subtaskId.trim();
  if (!normalized) {
    return "";
  }
  for (const round of state.rounds) {
    const participant = round.participants.find((item) => item.role === "subtask" && item.id === normalized);
    const title = participant?.title.trim();
    if (title) {
      return title;
    }
  }
  return normalized;
}

type ParticipantStatusPresentationContext = {
  state: LoopGroupChatPanelState;
  strings: LoopGroupChatPanelStrings;
};

type ParticipantStatusPresentation = {
  label: string | ((context: ParticipantStatusPresentationContext) => string);
  className: string;
  rosterGroup: "active" | "finished";
};

const participantStatusPresentations = {
  running: { label: (_context) => _context.strings.loopPlusStatusRunning, className: "member-status-running", rosterGroup: "active" },
  awaiting_patrol: { label: "等待中", className: "member-status-pending", rosterGroup: "active" },
  reporting: { label: "汇报中", className: "member-status-pending", rosterGroup: "active" },
  repairing: { label: "修复中", className: "member-status-repairing", rosterGroup: "active" },
  waiting_repair: { label: "等待返修", className: "member-status-pending", rosterGroup: "active" },
  waiting_split: { label: "等待拆分", className: "member-status-pending", rosterGroup: "active" },
  splitting: { label: "拆分中", className: "member-status-pending", rosterGroup: "active" },
  split: { label: "已拆分", className: "member-status-inactive", rosterGroup: "finished" },
  pending: { label: (_context) => _context.strings.loopPlusStatusPending, className: "member-status-pending", rosterGroup: "active" },
  reviewing: { label: (context) => context.strings.loopPlusStatusReviewing, className: "member-status-reviewing", rosterGroup: "active" },
  queued_review: { label: (_context) => _context.strings.loopPlusStatusQueued, className: "member-status-pending", rosterGroup: "active" },
  reviewed: { label: "验收已撤销", className: "member-status-passed", rosterGroup: "finished" },
  acceptance_cancelled: { label: "验收已撤销", className: "member-status-inactive", rosterGroup: "finished" },
  closed: { label: "已关闭", className: "member-status-inactive", rosterGroup: "finished" },
  acceptance_passed: { label: (_context) => _context.strings.loopPlusAcceptancePassed, className: "member-status-passed", rosterGroup: "finished" },
  acceptance_failed: { label: (_context) => _context.strings.loopPlusAcceptanceFailed, className: "member-status-failed", rosterGroup: "finished" },
  no_acceptance: { label: (_context) => _context.strings.loopPlusStatusNoAcceptance, className: "member-status-inactive", rosterGroup: "finished" },
  review_pending: { label: (_context) => _context.strings.loopPlusStatusReviewPending, className: "", rosterGroup: "active" },
  waiting: { label: (_context) => _context.strings.loopPlusStatusWaiting, className: "member-status-pending", rosterGroup: "active" },
  stopped: { label: (_context) => _context.strings.loopPlusStatusStopped, className: "member-status-inactive", rosterGroup: "finished" },
  waiting_continuation: { label: (_context) => _context.strings.loopPlusStatusAwaitingContinuation, className: "member-status-inactive", rosterGroup: "active" },
  completed: { label: (context) => context.state.loopPlus ? context.strings.loopPlusStatusCompleted : context.strings.participantStatusCompleted, className: "member-status-passed", rosterGroup: "finished" },
  error: { label: (_context) => _context.strings.participantStatusFailed, className: "member-status-failed", rosterGroup: "active" },
  failed: { label: (_context) => _context.strings.participantStatusFailed, className: "member-status-failed", rosterGroup: "active" },
  "needs-review": { label: (_context) => _context.strings.participantStatusNeedsReview, className: "member-status-pending", rosterGroup: "active" },
  blocked: { label: (_context) => _context.strings.participantStatusBlocked, className: "member-status-pending", rosterGroup: "active" },
  skipped: { label: (_context) => _context.strings.participantStatusSkipped, className: "member-status-inactive", rosterGroup: "finished" },
  idle: { label: (_context) => _context.strings.loopPlusStatusIdle, className: "", rosterGroup: "active" },
  decomposing: { label: (_context) => _context.strings.loopPlusStatusDecomposing, className: "", rosterGroup: "active" },
  paused: { label: (_context) => _context.strings.loopPlusStatusPaused, className: "", rosterGroup: "active" },
  invalid: { label: (_context) => _context.strings.loopPlusStatusInvalid, className: "", rosterGroup: "active" },
  execution_completed: { label: (_context) => _context.strings.loopPlusStatusExecutionCompleted, className: "", rosterGroup: "active" },
  held_review: { label: (_context) => _context.strings.loopPlusStatusHeldReview, className: "member-status-inactive", rosterGroup: "active" },
  not_in_snapshot: { label: (_context) => _context.strings.loopPlusStatusNotInSnapshot, className: "", rosterGroup: "active" },
} satisfies Record<string, ParticipantStatusPresentation>;

function participantStatusPresentation(status: string): ParticipantStatusPresentation | undefined {
  return participantStatusPresentations[status as keyof typeof participantStatusPresentations];
}

function participantStatusClass(status: string): string {
  return participantStatusPresentation(status)?.className ?? "";
}

function renderParticipantStatus(
  state: LoopGroupChatPanelState,
  participant: LoopGroupChatPanelParticipant,
  strings: LoopGroupChatPanelStrings,
): string {
  const { status } = participant;
  const subtaskId = participant.subtaskId ?? participant.id;
  const projection = state.loopPlus;
  const isSubtask = participant.role === "subtask";
  const reviewItem = isSubtask && projection?.ok
    ? projection.currentReview?.subtaskId === subtaskId
      ? projection.currentReview
      : projection.reviewQueue.find((item) => item.subtaskId === subtaskId)
    : undefined;
  const repairRound = !isSubtask || !projection?.ok
    ? 0
    : status === "repairing"
      ? projection.repairRoundsBySubtask?.[subtaskId] ?? 0
      : status === "queued_review" || status === "reviewing"
        ? reviewItem?.repairRound ?? 0
        : 0;
  const suffix = repairRound > 1 ? ` x${repairRound}` : "";
  let text = formatParticipantStatus(state, status, strings);
  if (participant.role === "main") {
    text = status === "reviewing" ? loopPlusReviewStatusLabel(state, strings) : mainActivityLabel(state) ?? text;
  } else if (isLoopPlusParallelReviewParticipant(state, participant)) {
    text = strings.loopPlusStatusParallelReviewing;
  }
  const label = escapeHtml(`${text}${suffix}`);
  const statusClass = participantStatusClass(status);
  if (!statusClass) {
    return label;
  }
  return `<span class="${statusClass}">${label}</span>`;
}

function formatParticipantStatus(
  state: LoopGroupChatPanelState,
  status: string,
  strings: LoopGroupChatPanelStrings,
): string {
  const presentation = participantStatusPresentation(status);
  if (!presentation) return status;
  return typeof presentation.label === "string"
    ? presentation.label
    : presentation.label({ state, strings });
}

function renderRosterSubtaskGroup(title: string, rows: string[]): string {
  if (!rows.length) return "";
  return `<section class="roster-group"><h3>${escapeHtml(title)}</h3>${rows.reverse().join("")}</section>`;
}

/** Only consumes the runtime projection; absence must never invent a global default. */
function renderDispatchLimitControl(state: LoopGroupChatPanelState): string {
  const limit = state.dispatchLimit;
  const ready = limit && Number.isInteger(limit.effective) && limit.effective >= 1 && limit.effective <= 30;
  const value = ready ? limit.effective : undefined;
  return `<div class="dispatch-limit-control" data-task-id="${escapeAttribute(state.task.id)}" data-effective="${value ?? ""}" data-overridden="${ready && limit.overridden === true}">
    <div class="dispatch-limit-heading"><label for="taskDispatchLimit">子任务并行上限</label><output id="taskDispatchLimitValue" for="taskDispatchLimit">${value ?? "读取中"}</output></div>
    <input id="taskDispatchLimit" type="range" min="1" max="30" step="1" aria-label="子任务并行上限" aria-describedby="taskDispatchLimitSource"${ready ? ` value="${value}" aria-valuetext="${value}"` : ' disabled aria-busy="true"'}>
    <div class="dispatch-limit-scale" aria-hidden="true"><span>1</span><span>30</span></div>
    <div id="taskDispatchLimitSource" class="dispatch-limit-source">${ready ? (limit.overridden ? "当前任务设置" : "继承全局设置") : "正在读取任务设置"}</div>
  </div>`;
}

function renderRosterPanel(
  state: LoopGroupChatPanelState,
  strings: LoopGroupChatPanelStrings,
  roster: readonly LoopGroupChatPanelParticipant[],
  acceptanceAnchors: ReadonlyMap<string, string>,
  { progressByMember }: ReturnType<typeof projectLoopPeerCommunication>,
): string {
  if (state.rounds.length === 0) {
    return "";
  }
  const blockingLabelsBySubtask = new Map(state.loopPlus?.ok
    ? state.loopPlus.pending.map((item) => [item.subtaskId, item.blockingDependencyLabels] as const)
    : []);
  const mainRows: string[] = [];
  const activeRows: string[] = [];
  const finishedRows: string[] = [];
  for (const participant of roster) {
    const statusPresentation = participantStatusPresentation(participant.status);
    const isFinishedMember = statusPresentation?.rosterGroup === "finished";
    const anchor = participant.role === "subtask" ? acceptanceAnchors.get(participant.id) : undefined;
    const opensConversation = participant.role === "subtask"
      && (participant.status === "running" || participant.status === "repairing");
    const blockingLabels = participant.role === "subtask"
      ? participant.blockingDependencyLabels ?? blockingLabelsBySubtask.get(participant.id)
      : undefined;
    const dependencyStatus = blockingLabels?.length ? ` 依赖[${escapeHtml(blockingLabels.join("、"))}]` : "";
    const opensMainConversation = participant.role === "main";
    const openTag = opensMainConversation
      ? `<button class="member member-conversation-link" type="button" data-action="openMainConversation" title="在 AI 对话面板打开主任务" aria-label="${escapeAttribute(participant.title)}：在 AI 对话面板打开主任务">`
      : participant.resumeTarget
      ? '<div class="member">'
      : opensConversation
      ? `<button class="member member-conversation-link" type="button" data-action="openSubtaskConversation" data-subtask-id="${escapeAttribute(participant.id)}" title="在 AI 对话面板打开此子任务" aria-label="${escapeAttribute(participant.title)}：在 AI 对话面板打开此子任务">`
      : anchor
      ? `<button class="member member-acceptance-link" type="button" data-action="jumpToAcceptance" data-acceptance-target="${escapeAttribute(anchor)}" title="定位到最近一次验收结果" aria-label="${escapeAttribute(participant.title)}：查看最近一次验收结果">`
      : '<div class="member">';
    const resumeButton = participant.resumeTarget
      ? `<button class="member-resume-button" type="button" data-action="resumeInterruptedSubtask" data-task-id="${escapeAttribute(state.task.id)}" data-subtask-id="${escapeAttribute(participant.subtaskId ?? participant.id)}" data-round="${participant.resumeTarget.round}"${participant.resumeTarget.attemptId ? ` data-attempt-id="${escapeAttribute(participant.resumeTarget.attemptId)}"` : ""} data-session-token="${escapeAttribute(participant.resumeTarget.sessionToken)}" data-resume-title="续跑此子任务" data-resume-aria-label="${escapeAttribute(participant.title)}：续跑此子任务" title="续跑此子任务" aria-label="${escapeAttribute(participant.title)}：续跑此子任务">↻</button>`
      : "";
    const memberId = participant.subtaskId ?? participant.id;
    const progress = participant.role === "subtask" && !isFinishedMember ? progressByMember.get(memberId) : undefined;
    const progressLabel = opensConversation || participant.status === "reporting" ? "业务进度" : "末次业务进度";
    const progressHtml = participant.role === "subtask" && !isFinishedMember
      ? `<div class="member-business-progress" data-member-business-progress="${escapeAttribute(memberId)}"${progress ? "" : " hidden"}>${progress ? `${progressLabel}：<span>${escapeHtml(progress.text)}</span>` : ""}</div>`
      : "";
    const row = `<div class="roster-member-row">${openTag}
    <span class="avatar">${escapeHtml(getAvatarLabel(participant.title, participant.id))}</span>
    <div>
      <div class="member-name">${escapeHtml(participant.title)}</div>
    <div class="member-meta"${participant.role === "subtask" ? ` data-resume-task-id="${escapeAttribute(state.task.id)}" data-resume-subtask-id="${escapeAttribute(participant.subtaskId ?? participant.id)}" data-resume-round="${participant.resumeTarget?.round ?? ""}" data-resume-attempt-id="${escapeAttribute(participant.resumeTarget?.attemptId ?? "")}" tabindex="-1"` : ""}>${resumeButton
        ? `<span class="member-status-line">${renderParticipantStatus(state, participant, strings)}${resumeButton}</span>${dependencyStatus}`
        : `${renderParticipantStatus(state, participant, strings)}${dependencyStatus}`}</div>
      ${renderMemberLastStarted(memberLastStartedAt(participant), strings)}
    </div>
  ${opensMainConversation || opensConversation || (anchor && !participant.resumeTarget) ? "</button>" : "</div>"}${progressHtml}</div>`;
    if (participant.role !== "subtask") mainRows.push(row);
    else if (isFinishedMember) finishedRows.push(row);
    else activeRows.push(row);
  }
  return `<section class="panel">
    <h2>${escapeHtml(strings.participants)}</h2>
    <div class="roster">
      ${mainRows.join("")}
      ${renderDispatchLimitControl(state)}
      ${renderRosterSubtaskGroup("活动任务", activeRows)}
      ${renderRosterSubtaskGroup("完结任务", finishedRows)}
    </div>
  </section>`;
}

function collectRosterParticipants(
  rounds: readonly LoopGroupChatPanelRound[],
): LoopGroupChatPanelParticipant[] {
  const participantsByKey = new Map<string, LoopGroupChatPanelParticipant>();
  rounds.forEach((round) => {
    round.participants.forEach((participant) => {
      const key = `${participant.role}:${participant.id}`;
      const existing = participantsByKey.get(key);
      if (!existing || (participant.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) {
        participantsByKey.set(key, participant);
      }
    });
  });
  return Array.from(participantsByKey.values());
}

function memberLastStartedAt(participant: LoopGroupChatPanelParticipant): number | undefined {
  if (participant.lastStartedAt === null) {
    return undefined;
  }
  if (typeof participant.lastStartedAt === "number" && Number.isFinite(participant.lastStartedAt)) {
    return participant.lastStartedAt;
  }
  if (participant.status === "pending" || participant.status === "skipped") {
    return undefined;
  }
  if (typeof participant.updatedAt === "number" && Number.isFinite(participant.updatedAt)) {
    return participant.updatedAt;
  }
  return undefined;
}

function renderMemberLastStarted(
  startedAt: number | undefined,
  strings: LoopGroupChatPanelStrings,
): string {
  const formatted = formatTimestamp(startedAt);
  return `<div class="member-meta" data-member-last-started="${escapeAttribute(formatted)}">${escapeHtml(strings.lastStarted)}：${escapeHtml(formatted || strings.notStarted)}</div>`;
}

function renderTimeline(
  state: LoopGroupChatPanelState,
  segments: LoopGroupChatSegment[],
  peers: ReturnType<typeof projectLoopPeerCommunication>,
  strings: LoopGroupChatPanelStrings,
  bubbleWindow?: LoopGroupChatBubbleWindow,
  acceptanceAnchors: LoopGroupChatAcceptanceAnchors = {
    byParticipantId: new Map(),
    bySegmentIndex: new Map(),
    bySegmentEntryIndex: new Map(),
  },
  deferOlder?: (bubbles: TimelineBubble[]) => void,
): string {
  const initialPromptBubble = renderInitialTaskPromptBubble(state.task.rootPrompt, strings);
  if (state.error) {
    return `<div class="timeline">${initialPromptBubble}<div class="notice">${escapeHtml(strings.loadingError)} ${escapeHtml(state.error)} <button class="button" type="button" data-action="refresh">重试</button></div></div>`;
  }
  if (state.historyLoading) return `<div class="timeline">${initialPromptBubble}<div class="notice" role="status">正在加载群聊记录…</div></div>`;
  if (state.rounds.length === 0) {
    return `<div class="timeline">${initialPromptBubble}<div class="notice">${escapeHtml(strings.noRounds)}</div></div>`;
  }
  const bubbles: TimelineBubble[] = initialPromptBubble
    ? [{ render: () => initialPromptBubble, preserve: true }]
    : [];
  const thinkingBubbles: typeof bubbles = getThinkingSpeakers(state).map((speaker) => ({ render: () => renderThinkingBubble(speaker, strings) }));
  const acceptanceTitlesByAnchor = new Map<string, string[]>();
  const parallelReviewedEventIds = new Set(state.loopPlus?.ok
    ? state.loopPlus.seenAttempts.filter((attempt) => attempt.parallelReviewed === true && attempt.acceptanceEventId)
      .map((attempt) => attempt.acceptanceEventId!)
    : []);
  const completedSubtaskReports = collectCompletedSubtaskReports(state, segments);
  const completedReportIndexesBySubtask = new Map<string, number>();
  for (const index of completedSubtaskReports.keys()) {
    completedReportIndexesBySubtask.set(segments[index].actorId!, index);
  }
  if (state.loopPlus) {
    const participantsById = new Map<string, LoopGroupChatPanelParticipant>();
    for (let index = state.rounds.length - 1; index >= 0; index -= 1) {
      for (const participant of state.rounds[index].participants) {
        if (participant.role === "subtask" && !participantsById.has(participant.id)) {
          participantsById.set(participant.id, participant);
        }
      }
    }
    for (const [participantId, anchor] of acceptanceAnchors.byParticipantId) {
      const participant = participantsById.get(participantId);
      const title = participant?.title.replace(/^子任务\s+(\d+)[：:]\s*/u, "$1：").trim() ?? "";
      if (!title) continue;
      const titles = acceptanceTitlesByAnchor.get(anchor) ?? [];
      titles.push(title);
      acceptanceTitlesByAnchor.set(anchor, titles);
    }
  }
  if (!state.chatMarkdown.trim() || segments.length === 0) {
    const retained = selectLoopGroupChatBubbles(
      [...bubbles, ...renderPeerCommunicationBubbles(peers), ...thinkingBubbles],
      state.messageLimit,
      bubbleWindow,
      (bubble) => bubble.preserve === true,
    );
    return `<div class="timeline"><div class="notice">${escapeHtml(strings.noTranscript)}</div>${retained.map((bubble) => bubble.render()).join("")}</div>`;
  }
  // Count before retention/filtering so identical messages keep distinct identities in every window.
  const disclosureOccurrences = new Map<string, number>();
  const subtaskDisclosureIds = segments.map((segment) => {
    if (segment.kind !== "subtask-joined" && segment.kind !== "subtask-turn") return undefined;
    const identity = JSON.stringify([segment.kind, segment.actorId, segment.heading, readSubtaskTimestamp(segment)]);
    const occurrence = (disclosureOccurrences.get(identity) ?? 0) + 1;
    disclosureOccurrences.set(identity, occurrence);
    return `subtask-disclosure-${createHash("sha256").update(identity).digest("hex")}-${occurrence}`;
  });
  const timelineBubbles = bubbles.concat(segments.flatMap((segment, index) => {
    // A later, authoritative completion replaces this task's earlier dispatch bubbles.
    // Keep subsequent dispatches of the same task (for example, a repair attempt).
    if (segment.kind === "subtask-joined"
      && index < (completedReportIndexesBySubtask.get(segment.actorId ?? "") ?? -1)) return [];
    return [{
      render: () => renderSegment(
        segment, strings, acceptanceAnchors.bySegmentIndex.get(index), acceptanceAnchors.bySegmentEntryIndex.get(index),
        state.loopPlus ? index : undefined, acceptanceTitlesByAnchor, Boolean(state.loopPlus), parallelReviewedEventIds,
        completedSubtaskReports.get(index), subtaskDisclosureIds[index],
      ),
      preserve: segment.kind === "user-message"
        || acceptanceAnchors.bySegmentIndex.has(index)
        || (acceptanceAnchors.bySegmentEntryIndex.get(index)?.size ?? 0) > 0,
    }];
  }), renderPeerCommunicationBubbles(peers), thinkingBubbles);
  const retained = selectLoopGroupChatBubbles(timelineBubbles, state.messageLimit, bubbleWindow, (bubble) => bubble.preserve === true);
  if (deferOlder && retained.length > GROUP_CHAT_HISTORY_BATCH) deferOlder(retained.splice(0, retained.length - GROUP_CHAT_HISTORY_BATCH));
  return `<div class="timeline">${retained.map((bubble) => bubble.render()).join("")}</div>`;
}

function renderPeerCommunicationBubbles(
  view: ReturnType<typeof projectLoopPeerCommunication>,
): TimelineBubble[] {
  if (!view.available) return [];
  return Array.from(view.messagesById.values())
    .sort((left, right) => left.createdAt - right.createdAt)
    .map((message) => ({ render: () => {
      const sender = view.members.get(message.fromSubtaskId);
      const senderTitle = sender?.title ?? message.fromSubtaskId;
      const recipientTitles = [...new Set(message.toSubtaskIds)]
        .map((id) => `@${view.members.get(id)?.title ?? id}`)
        .join("、");
      const timestamp = new Date(message.createdAt).toISOString();
      return `<article class="message subtask-turn with-avatar peer-message" data-peer-message-id="${escapeAttribute(message.id)}">
        <span class="avatar">${escapeHtml(getAvatarLabel(senderTitle, message.fromSubtaskId))}</span>
        <section class="bubble">
          <header class="bubble-header">
            <span class="speaker">${escapeHtml(senderTitle)}</span>
            <time class="tag" datetime="${escapeAttribute(timestamp)}">${escapeHtml(formatBubbleTimestamp(timestamp))}</time>
          </header>
          <div class="message-text"><div class="peer-message-recipients">${escapeHtml(recipientTitles)}</div>${escapeHtml(message.text)}</div>
        </section>
      </article>`;
    } }));
}

function collectCompletedSubtaskReports(
  state: LoopGroupChatPanelState,
  segments: readonly LoopGroupChatSegment[],
): ReadonlyMap<number, string> {
  const participants = new Map<string, LoopGroupChatPanelParticipant>();
  for (let roundIndex = state.rounds.length - 1; roundIndex >= 0; roundIndex -= 1) {
    for (const participant of state.rounds[roundIndex].participants) {
      if (participant.role === "subtask" && !participants.has(participant.id)) participants.set(participant.id, participant);
    }
  }
  const loopPlus = state.loopPlus?.ok ? state.loopPlus : undefined;
  const reports = new Map<number, string>();
  segments.forEach((segment, index) => {
    if (segment.kind !== "subtask-turn" || !segment.actorId) return;
    const participant = participants.get(segment.actorId);
    if (!participant) return;
    const report = segment.body.replace(/^-\s*(?:成员 ID|参与者 ID|子任务 ID)：[^\n]*(?:\n|$)/u, "").trim();
    if (!report || !participant.summary?.trim()) return;
    if (report !== participant.summary.trim()) return;
    if (loopPlus) {
      const completedAttempt = loopPlus.seenAttempts.some((attempt) => attempt.subtaskId === segment.actorId && attempt.outcome === "completed")
        || loopPlus.reviewQueue.some((attempt) => attempt.subtaskId === segment.actorId && attempt.outcome === "completed" && attempt.detail?.trim() === report);
      if (!completedAttempt) return;
    } else if (participant.status !== "completed") {
      return;
    }
    reports.set(index, participant.title.replace(/^子任务\s+(\d+)[：:]\s*/u, "$1：").trim() || participant.title);
  });
  return reports;
}

function renderInitialTaskPromptBubble(
  rootPrompt: string,
  strings: LoopGroupChatPanelStrings,
): string {
  if (!rootPrompt.trim()) {
    return "";
  }
  return renderSegment({
    kind: "user-message",
    heading: strings.initialTaskPrompt,
    body: rootPrompt,
    actorId: "user",
  }, strings);
}

type RuntimeThinkingSpeaker = LoopGroupChatPanelActiveSpeaker & {
  attemptId?: string;
};

function renderThinkingBubble(
  speaker: RuntimeThinkingSpeaker,
  strings: LoopGroupChatPanelStrings,
): string {
  const messageKind = speaker.kind === "main" ? "main-turn" : "subtask-turn";
  const layoutClass = "with-avatar";
  const text = getThinkingText(speaker, strings);
  const avatar = `<span class="avatar">${escapeHtml(getAvatarLabel(speaker.title, speaker.id))}</span>`;
  const attemptAttribute = speaker.attemptId
    ? ` data-thinking-attempt="${escapeAttribute(speaker.attemptId)}"`
    : "";
  return `<article class="message ${messageKind} thinking ${layoutClass}" data-thinking-kind="${escapeAttribute(speaker.kind)}" data-thinking-id="${escapeAttribute(speaker.id)}"${attemptAttribute}>
    ${avatar}
    <section class="bubble">
      <header class="bubble-header">
        <span class="speaker">${escapeHtml(speaker.title)}</span>
      </header>
      <div class="message-text thinking-text">
        <span>${escapeHtml(text)}</span>
        <span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>
      </div>
    </section>
  </article>`;
}

function getThinkingSpeakers(state: LoopGroupChatPanelState): RuntimeThinkingSpeaker[] {
  if (state.loopPlus) {
    return getLoopPlusRuntimeSpeakers(state);
  }
  const speaker = getActiveSpeaker(state);
  return speaker ? [speaker] : [];
}

function getLoopPlusRuntimeSpeakers(state: LoopGroupChatPanelState): RuntimeThinkingSpeaker[] {
  const projection = state.loopPlus;
  if (!projection?.ok || projection.activity === "completed") {
    return [];
  }
  const copy = loopPlusActivityCopy(state);
  const speakers: RuntimeThinkingSpeaker[] = [];
  for (const item of copy?.thinkingRunning ?? []) {
    const id = item.subtaskId.trim();
    if (!id) {
      continue;
    }
    const attemptId = item.attemptId.trim();
    speakers.push({
      kind: "subtask",
      id,
      title: loopPlusRunningTitle(state, item),
      ...(attemptId ? { attemptId } : {}),
    });
  }
  const main = loopPlusMainParticipant(state);
  const mainStatus = main?.status ?? copy?.thinkingMainFallback;
  if (mainStatus === "running" || mainStatus === "reviewing" || mainStatus === "decomposing") {
    speakers.push({
      kind: "main",
      id: "main",
      title: main?.title.trim() || "主任务",
    });
  }
  return speakers;
}

function loopPlusRunningTitle(
  state: LoopGroupChatPanelState,
  item: Extract<LoopPlusPanelProjection, { ok: true }>["running"][number],
): string {
  const label = loopPlusSubtaskLabel(state, item.subtaskId);
  if (label && label !== item.subtaskId) {
    return label;
  }
  const snapshotTitle = item.title?.trim() ?? "";
  return snapshotTitle || label || item.subtaskId;
}

function loopPlusMainParticipant(state: LoopGroupChatPanelState) {
  for (let index = state.rounds.length - 1; index >= 0; index -= 1) {
    const main = state.rounds[index]?.participants.find((participant) => (
      participant.role === "main" || participant.id === "main"
    ));
    if (main) return main;
  }
  return undefined;
}

function getActiveSpeaker(state: LoopGroupChatPanelState): LoopGroupChatPanelActiveSpeaker | null {
  if (state.task.status !== "running") {
    return null;
  }
  for (let index = state.rounds.length - 1; index >= 0; index -= 1) {
    const speaker = getActiveSpeakerFromRound(state.rounds[index]);
    if (speaker) {
      return speaker;
    }
  }
  return null;
}

function getActiveSpeakerFromRound(
  round: LoopGroupChatPanelRound,
): LoopGroupChatPanelActiveSpeaker | null {
  if (round.status !== "running") {
    return null;
  }
  if (round.activeSpeaker) {
    return round.activeSpeaker;
  }
  const runningParticipant = round.participants.find((participant) => participant.status === "running");
  if (!runningParticipant) {
    return null;
  }
  const kind = runningParticipant.id === "main"
    ? "main"
    : "subtask";
  return {
    kind,
    id: runningParticipant.id,
    title: runningParticipant.title,
    updatedAt: runningParticipant.updatedAt,
  };
}

function getThinkingText(speaker: LoopGroupChatPanelActiveSpeaker, strings: LoopGroupChatPanelStrings): string {
  return formatTemplate(strings.thinking, { speaker: speaker.title });
}

function readSubtaskTimestamp(segment: LoopGroupChatSegment): string | undefined {
  const value = segment.timestamp ?? segment.body.match(/^-\s*时间：[ \t]*(.+)$/mu)?.[1]?.trim();
  return value && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function renderSegment(
  segment: LoopGroupChatSegment,
  strings: LoopGroupChatPanelStrings,
  acceptanceAnchor?: string,
  acceptanceEntryAnchors?: ReadonlyMap<number, string>,
  disclosureIndex?: number,
  acceptanceTitlesByAnchor?: ReadonlyMap<string, readonly string[]>,
  isLoopPlus = false,
  parallelReviewedEventIds: ReadonlySet<string> = new Set(),
  completedSubtaskTitle?: string,
  subtaskDisclosureId?: string,
): string {
  const isDecisionSegment = segment.kind === "section"
    ? segment.heading === "主任务决策"
    : segment.kind === "main-turn" && isMainDecisionHeading(segment.heading);
  const decision = isDecisionSegment
    ? parseDecisionObject(segment.body)
    : null;
  const decisionSummary = decision ? summarizeDecision(decision) : [];
  const parallelReviewedResult = isLoopPlus && segment.kind === "main-turn" && segment.heading === "验收结果"
    && isParallelReviewAcceptanceResult(segment.body, parallelReviewedEventIds);
  const parallelReviewDecision = isLoopPlus && segment.kind === "main-turn"
    && segment.heading.startsWith("主任务发言：") && isParallelReviewDecisionBubble(segment.body);
  const speaker = parallelReviewedResult || parallelReviewDecision
    ? strings.parallelReviewTitle
    : getSegmentSpeaker(segment, strings);
  const hasAvatar = segment.kind === "main-turn"
    || segment.kind === "subtask-joined"
    || segment.kind === "subtask-turn"
    || segment.kind === "error";
  const avatar = hasAvatar
    ? `<span class="avatar">${escapeHtml(getAvatarLabel(speaker, segment.actorId ?? ""))}</span>`
    : "";
  const layoutClass = hasAvatar ? "with-avatar" : "no-avatar";
  const acceptanceResult = segment.heading === "验收结果";
  const timestamp = acceptanceResult ? readLoopGroupChatAcceptanceTime(segment.body)
    : subtaskDisclosureId ? readSubtaskTimestamp(segment) : segment.timestamp;
  const timeTag = timestamp
    ? `<time class="tag" datetime="${escapeAttribute(timestamp)}">${formatBubbleTimestamp(timestamp)}</time>`
    : "";
  const anchorAttributes = acceptanceAnchor ? ` id="${escapeAttribute(acceptanceAnchor)}" tabindex="-1"` : "";
  const messageBody = acceptanceResult
    ? renderAcceptanceFeedbackBody(segment.body, strings, acceptanceEntryAnchors, acceptanceAnchor, disclosureIndex, acceptanceTitlesByAnchor)
    : decision
      ? `${renderDecisionSummary(decisionSummary)}${renderMessageBody(segment.body, strings)}`
      : renderMessageBody(segment.body, strings);
  const disclosureAttributes = subtaskDisclosureId
    ? ` id="${escapeAttribute(subtaskDisclosureId)}" data-subtask-disclosure="${escapeAttribute(subtaskDisclosureId)}"`
    : "";
  const body = completedSubtaskTitle
    ? `<details class="acceptance-disclosure completion-disclosure" data-completion-disclosure="${escapeAttribute(segment.actorId ?? "")}"${disclosureAttributes}>
    <summary class="acceptance-disclosure-summary completion-disclosure-summary"><span class="member-status-passed">${escapeHtml(completedSubtaskTitle)} 已完成</span></summary>
    ${messageBody}
    ${renderDisclosureCollapseButton()}
  </details>`
    : subtaskDisclosureId
      ? `<details class="acceptance-disclosure"${disclosureAttributes}>
    <summary class="acceptance-disclosure-summary">${segment.kind === "subtask-joined" ? "已加入群聊" : "发言内容"}</summary>
    ${messageBody}
    ${renderDisclosureCollapseButton()}
  </details>`
      : messageBody;
  return `<article class="message ${escapeAttribute(segment.kind)} ${layoutClass}${decision ? " decision-json" : ""}${acceptanceResult ? " acceptance-result" : ""}${acceptanceAnchor ? " acceptance-anchor" : ""}"${anchorAttributes}>
    ${avatar}
    <section class="bubble">
      <header class="bubble-header">
        <span class="speaker">${escapeHtml(speaker)}</span>
        ${timeTag}
      </header>
      ${body}
    </section>
  </article>`;
}

function isMainDecisionHeading(heading: string): boolean {
  return heading === "主任务决策" || /^主任务发言[:：]/u.test(heading);
}

function parseDecisionObject(body: string): Record<string, unknown> | null {
  const value = parseCompleteJsonContainer(body);
  return value && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function summarizeDecision(decision: Record<string, unknown>): string[] {
  const summary: string[] = [];
  const addCount = (label: string, count: number): void => {
    if (Number.isSafeInteger(count) && count > 0) summary.push(`${label} ${count}`);
  };
  const countArray = (value: unknown): number => Array.isArray(value) ? value.length : 0;

  addCount("子任务派发", countArray(decision.subtasks) || (isRecord(decision.subtask) ? 1 : 0));

  if (decision.status === "parallel_review" || decision.parallelReview === true) {
    const eventCount = countArray(decision.reviewEventIds)
      || (typeof decision.reviewEventId === "string" && decision.reviewEventId.trim() ? 1 : 0);
    addCount("并行验收", eventCount);
  }

  addCount("验收回执", countArray(decision.reviews));
  addCount("子任务返工", countArray(decision.repairSubtaskIds));
  addCount("报告确认", countArray(decision.reportEventIds));

  const controls = Array.isArray(decision.controls) ? decision.controls : [];
  addCount("关闭子任务", controls.filter((control) => isRecord(control) && control.action === "close").length);
  addCount("重派子任务", controls.filter((control) => isRecord(control) && control.action === "reprompt").length);

  const blockedActions = Array.isArray(decision.blockedSubtaskActions) ? decision.blockedSubtaskActions : [];
  addCount("续接阻塞任务", blockedActions.filter((action) => isRecord(action) && action.action === "continue").length);
  addCount("确认阻塞任务完成", blockedActions.filter((action) => isRecord(action) && action.action === "complete").length);
  addCount("跳过阻塞任务", blockedActions.filter((action) => isRecord(action) && action.action === "skip").length);

  return summary;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function renderDecisionSummary(summary: readonly string[]): string {
  return summary.length
    ? `<div class="decision-json-summary" role="group" aria-label="决策统计">${summary.map((item) => `<span>${escapeHtml(item)}</span>`).join("")}</div>`
    : "";
}

function renderDisclosureCollapseButton(): string {
  return `<button class="disclosure-collapse" type="button" data-action="collapseDisclosure" aria-label="收起此消息" title="收起此消息"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 15 6-6 6 6" /></svg></button>`;
}

function isParallelReviewAcceptanceResult(body: string, parallelReviewedEventIds: ReadonlySet<string>): boolean {
  const { preamble, entries } = splitLoopGroupChatAcceptanceEntries(body);
  if (entries.length > 0) {
    const preambleEventIds = readLoopGroupChatAcceptanceEventIds(preamble);
    if (preambleEventIds !== null
      && (!preambleEventIds.length || !preambleEventIds.every((eventId) => parallelReviewedEventIds.has(eventId)))) {
      return false;
    }
  }
  const resultItems = entries.length > 0 ? entries.map((entry) => entry.body) : [body];
  return resultItems.every((item) => {
    const eventIds = readLoopGroupChatAcceptanceEventIds(item);
    return Boolean(eventIds?.length && eventIds.every((eventId) => parallelReviewedEventIds.has(eventId)));
  });
}

function isParallelReviewDecisionBubble(body: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(body.trim());
  } catch {
    return false;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const decision = value as Record<string, unknown>;
  if (decision.status !== "parallel_review") return false;
  const allowedKeys = new Set([
    "status", "reviewEventId", "reviewEventIds", "estimatedRemainingRounds", "progressEstimate", "progressPercent",
  ]);
  if (Object.keys(decision).some((key) => !allowedKeys.has(key))) return false;
  const hasSingleEvent = Object.prototype.hasOwnProperty.call(decision, "reviewEventId");
  const hasEventList = Object.prototype.hasOwnProperty.call(decision, "reviewEventIds");
  if (hasSingleEvent === hasEventList) return false;
  const eventIds = hasSingleEvent
    ? [decision.reviewEventId]
    : decision.reviewEventIds;
  if (!Array.isArray(eventIds) || eventIds.length < 1 || eventIds.length > CLONE_REVIEW_EVENT_MAX
    || !eventIds.every((id) => typeof id === "string" && id.trim().length > 0)
    || new Set(eventIds.map((id) => (id as string).trim())).size !== eventIds.length) return false;
  return true;
}

function renderAcceptanceFeedbackBody(
  body: string,
  strings: LoopGroupChatPanelStrings,
  entryAnchors?: ReadonlyMap<number, string>,
  acceptanceAnchor?: string,
  disclosureIndex?: number,
  acceptanceTitlesByAnchor?: ReadonlyMap<string, readonly string[]>,
): string {
  const { preamble, entries } = splitLoopGroupChatAcceptanceEntries(stripLoopGroupChatAcceptanceMetadata(body));
  const content = entryAnchors?.size
    ? (preamble.trim() ? renderMessageBody(preamble, strings) : "") + entries.map((entry, index) => {
        const section = renderMessageBody(entry.body, strings);
        const anchor = entryAnchors.get(index);
        return anchor
          ? `<div class="acceptance-entry-anchor" id="${escapeAttribute(anchor)}" tabindex="-1">${section}</div>`
          : section;
      }).join("")
    : renderMessageBody(preamble + entries.map((entry) => entry.body).join(""), strings);
  if (disclosureIndex === undefined) return content;
  const summary = getLoopGroupChatAcceptanceSummary(
    preamble,
    entries,
    entryAnchors?.size
      ? Array.from(entryAnchors.entries()).flatMap(([index, anchor]) => (
          acceptanceTitlesByAnchor?.get(anchor) ?? [entries[index]?.title ?? ""]
        ))
      : acceptanceTitlesByAnchor?.get(acceptanceAnchor ?? "") ?? [],
  );
  if (!summary || summary.titles.length === 0) return content;
  const statusClass = participantStatusClass(summary.passed ? "acceptance_passed" : "acceptance_failed");
  return `<details class="acceptance-disclosure" data-acceptance-disclosure="${disclosureIndex}">
    <summary class="acceptance-disclosure-summary"><span class="${statusClass}">${summary.passed ? "验收通过" : "验收失败"}</span> ${escapeHtml(summary.titles.join("、"))}</summary>
    ${content}
    ${renderDisclosureCollapseButton()}
  </details>`;
}

function getSegmentSpeaker(segment: LoopGroupChatSegment, strings: LoopGroupChatPanelStrings): string {
  if (segment.kind === "user-message") {
    return strings.user;
  }
  if (segment.kind === "main-turn") {
    return segment.actorTitle ?? strings.mainTask;
  }
  if (segment.kind === "subtask-joined" || segment.kind === "subtask-turn") {
    return segment.actorTitle ?? segment.actorId ?? strings.subtask;
  }
  if (segment.kind === "closed" || segment.kind === "error") {
    return segment.actorTitle ?? strings.mainTask;
  }
  return segment.heading || strings.system;
}

function renderMessageBody(body: string, strings: LoopGroupChatPanelStrings): string {
  if (!body.trim()) {
    return `<pre class="message-text empty">(empty)</pre>`;
  }
  return `<div class="message-text markdown-body" data-markdown-source="${escapeAttribute(body)}">${renderLoopGroupChatMessageText(body, strings.communicationFileOpen)}</div>`;
}

function renderMetaRow(label: string, value: string): string {
  return `<div class="meta-row">
    <div class="meta-label">${escapeHtml(label)}</div>
    <div class="meta-value">${escapeHtml(value)}</div>
  </div>`;
}

function getAvatarLabel(title: string, fallback: string): string {
  const normalized = title.trim() || fallback.trim();
  if (!normalized) {
    return "?";
  }
  const first = Array.from(normalized)[0];
  return first.toUpperCase();
}

function formatTimestamp(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "";
  }
  return new Date(value).toLocaleString("zh-CN");
}

function formatBubbleTimestamp(value: string): string {
  return new Date(value).toLocaleString("sv-SE", { hourCycle: "h23" });
}

function formatTemplate(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key) => (
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match
  ));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttribute(value: string): string {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function escapeJsString(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

function getGroupAcceptancePlanStrings() {
  return { ...getWebviewStrings(), acceptancePlanSavePlan: "保存模板并应用", acceptancePlanSaved: "模板已保存并应用到当前任务。" };
}

function renderGroupAcceptancePlanDialogs(): string {
  const strings = getGroupAcceptancePlanStrings();
  return renderAcceptancePlanDialogs({
    title: strings.acceptancePlanTitle,
    close: strings.acceptancePlanClose,
    planAria: strings.acceptancePlanPlanAria,
    savePlan: strings.acceptancePlanSavePlan,
    deletePlan: strings.acceptancePlanDeletePlan,
    deleteTitle: strings.acceptancePlanDeleteTitle,
    deleteDesc: strings.acceptancePlanDeleteDesc,
    deleteConfirm: strings.acceptancePlanDeleteConfirm,
    namePlaceholder: strings.acceptancePlanNamePlaceholder,
    baselineTitle: strings.acceptancePlanBaselineTitle,
    baselineHint: strings.acceptancePlanBaselineHint,
    maintainability: strings.acceptancePlanCheckMaintainability,
    security: strings.acceptancePlanCheckSecurity,
    performance: strings.acceptancePlanCheckPerformance,
    ui: strings.acceptancePlanCheckUiAesthetics,
    other: strings.acceptancePlanOtherLabel,
    otherTextPlaceholder: strings.acceptancePlanOtherTextPlaceholder,
    confirm: strings.acceptancePlanApply,
    saveNameTitle: strings.acceptancePlanSaveNameTitle,
    saveNameDesc: strings.acceptancePlanSaveNameDesc,
    saveNameLabel: strings.acceptancePlanSaveNameLabel,
    saveNamePlaceholder: strings.acceptancePlanSaveNamePlaceholder,
    saveNameConfirm: strings.acceptancePlanSaveNameConfirm,
  });
}

function renderGroupAcceptancePlanScript(panelState: LoopGroupChatPanelState): string {
  const dictionary = Object.fromEntries(
    Object.entries(getGroupAcceptancePlanStrings()).filter(([key]) => key.startsWith("acceptancePlan")),
  );
  return `
      const acceptancePlanStrings = ${embedJson(dictionary)};
      const state = {
        loopPlusAcceptancePlans: ${embedJson(panelState.acceptancePlans ?? [])},
        loopPlusAcceptancePlanSelection: ${embedJson(panelState.acceptancePlanSelection || "system_default")},
        taskAcceptancePlan: ${embedJson(panelState.acceptancePlan ?? null)},
        interactiveMode: "loop_plus",
      };
      function t(key) {
        return acceptancePlanStrings[key] || key;
      }
      const elements = {
        get promptInput() { return document.querySelector('[data-action="acceptancePlan"]'); }
      };
      function showToast(message) {
        const toast = document.getElementById("acceptancePlanToast");
        if (!toast) {
          return;
        }
        toast.hidden = !message;
        toast.textContent = message || "";
      }
      function getActiveConversationTabId() {
        return "group-chat";
      }
      function getConversationTabSummary() {
        return { id: "group-chat" };
      }
      function resolveDispatchInteractiveMode() {
        return "loop_plus";
      }
      function sendPromptWithAcceptancePlan(payload) {
        showToast("");
        vscode.postMessage({
          type: "loopGroupChatChat:updateAcceptancePlan",
          plan: payload && payload.loopPlusAcceptancePlan,
        });
        return "awaitingTaskSave";
      }
${VIEW_CONTENT_SCRIPT_ACCEPTANCE_PLAN}
      bindAcceptancePlanDialogEvents();
`;
}

function embedJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function getNonce(): string {
  const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let text = "";
  for (let index = 0; index < 32; index += 1) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
