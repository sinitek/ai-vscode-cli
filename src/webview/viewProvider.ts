import * as vscode from "vscode";
import { ChatImageHost, isChatImageMessage } from "./chatImageHost";
import { isChatLinkMessage, openChatLink } from "./chatLinkHost";
import { logError, logSubtaskTabDiagnostic } from "../logger";
import { getWebviewHtml } from "./viewContent";
import { PanelMessage, PanelState } from "./types";
import { t } from "../i18n";
import { formatHomeDisplayPath } from "../shared/userHomePaths";
import type { DesktopNotificationAuthorization } from "../desktopNotificationAuthorization";

type ViewHandlers = {
  getPromptInputHeight?: () => number | undefined;
  onResetRuntimeState?: () => void;
  onMessage: (message: PanelMessage, restoreConfigFocus?: () => void) => void;
  onRequestHumanInteractionHistory?: () => Record<string, unknown>[];
  onNotificationAuthorization?: (request: boolean) => Promise<DesktopNotificationAuthorization>;
};

export class CliBridgeViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewId = "sinitek-cli-tools.panelView";
  private view: vscode.WebviewView | undefined;
  private webviewReady = false;
  private historyOpen = false;
  private pendingPromptPaths: string[] = [];
  private readonly imageHost = new ChatImageHost(() => this.view?.webview);

  public constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly handlers: ViewHandlers
  ) {}

  public get sessionHistoryOpen(): boolean {
    return this.historyOpen;
  }

  private resetRuntimeState(): void {
    this.historyOpen = false;
    this.handlers.onResetRuntimeState?.();
  }

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.resetRuntimeState();
    this.imageHost.invalidate();
    this.view = webviewView;
    this.webviewReady = false;
    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.imageHost.invalidate();
        this.view = undefined;
        this.webviewReady = false;
        this.resetRuntimeState();
      }
    });
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };
    try {
      webviewView.webview.html = getWebviewHtml(webviewView.webview, this.handlers.getPromptInputHeight?.());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void logError("webview-html-render-failed", {
        error: message,
        stack: error instanceof Error ? error.stack : undefined,
      });
      webviewView.webview.html = buildFallbackHtml(webviewView.webview, message);
    }

    webviewView.webview.onDidReceiveMessage(async (message: PanelMessage): Promise<void> => {
      if (this.view !== webviewView) {
        return;
      }
      if (isChatImageMessage(message)) {
        return this.imageHost.handleMessage(message);
      }
      if (isChatLinkMessage(message)) {
        return openChatLink(message.source, (source) => this.imageHost.handleMessage({ type: "previewChatImage", source }));
      }
      if (message.type === "notificationAuthorization") {
        let authorization: DesktopNotificationAuthorization;
        try {
          authorization = await this.handlers.onNotificationAuthorization?.(message.action === "request")
            ?? { platform: process.platform, status: "unavailable", detail: "通知授权服务暂不可用，请重试。" };
        } catch {
          authorization = { platform: process.platform, status: "unavailable", detail: "通知授权操作失败，请重试。" };
        }
        if (this.view === webviewView) {
          this.postMessage({ type: "notificationAuthorization", requestId: message.requestId, payload: authorization });
        }
        return;
      }
      if (message.type === "requestHumanInteractionHistory") {
        this.postMessage({
          type: "humanInteractionHistory",
          items: this.handlers.onRequestHumanInteractionHistory?.() ?? [],
        });
        return;
      }
      if (message.type === "sessionHistoryClosed") {
        this.historyOpen = false;
        return;
      }
      if (message.type === "refreshPromptHistory") this.historyOpen = true;
      if (message.type === "openConfig") {
        this.handlers.onMessage(message, () => {
          if (this.view === webviewView) {
            webviewView.show(false);
            this.postMessage({ type: "restoreConfigFocus" });
          }
        });
        return;
      }
      this.handlers.onMessage(message);
      if (message.type === "requestState") {
        this.webviewReady = true;
        this.flushPromptPaths();
      }
    });
  }

  public insertPromptPaths(paths: string[]): void {
    this.pendingPromptPaths.push(...paths);
    this.flushPromptPaths();
  }

  private flushPromptPaths(): void {
    if (!this.view || !this.webviewReady || !this.pendingPromptPaths.length) {
      return;
    }
    const paths = this.pendingPromptPaths;
    this.pendingPromptPaths = [];
    void this.view.webview.postMessage({ type: "insertPromptPaths", paths });
  }

  public postState(state: PanelState): void {
    if (!this.view) {
      return;
    }
    void this.view.webview.postMessage({ type: "state", payload: state });
  }

  public postMessage(payload: Record<string, unknown>): void {
    if (payload.type === "conversationTabClosed") {
      const view = this.view;
      const flags = { tabId: payload.tabId, ready: this.webviewReady, visible: view?.visible === true };
      const report = (reason: string) => void logSubtaskTabDiagnostic("close-delivery", { ...flags, reason }).catch(() => undefined);
      if (!view) report("no-view");
      else {
        void Promise.resolve(view.webview.postMessage(payload)).then(
          (delivered) => report(delivered ? "delivered" : "not-delivered"),
          () => report("post-rejected"),
        );
      }
      return;
    }
    if (!this.view) {
      return;
    }
    void this.view.webview.postMessage(payload);
  }

  public reload(): void {
    if (!this.view) {
      return;
    }
    this.resetRuntimeState();
    this.webviewReady = false;
    try {
      this.view.webview.html = getWebviewHtml(this.view.webview, this.handlers.getPromptInputHeight?.());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      void logError("webview-html-reload-failed", {
        error: message,
        stack: error instanceof Error ? error.stack : undefined,
      });
      this.view.webview.html = buildFallbackHtml(this.view.webview, message);
    }
  }

  public reveal(): void {
    if (!this.view) {
      return;
    }
    this.view.show(true);
  }
}

function buildFallbackHtml(webview: vscode.Webview, errorMessage: string): string {
  const safeMessage = escapeHtml(errorMessage);
  return `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline';" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${t("panel.appTitle")}</title>
    <style>
      body {
        font-family: var(--vscode-font-family);
        background: var(--vscode-editor-background);
        color: var(--vscode-editor-foreground);
        padding: 16px;
      }
      .error {
        border: 1px solid var(--vscode-widget-border);
        border-radius: 8px;
        padding: 12px;
        background: var(--vscode-editorWidget-background);
        white-space: pre-wrap;
      }
      .hint {
        margin-top: 10px;
        font-size: 12px;
        color: var(--vscode-descriptionForeground);
      }
    </style>
  </head>
  <body>
    <div class="error">${t("panel.renderFailed", { error: safeMessage })}</div>
    <div class="hint">${t("panel.logPath", { path: formatHomeDisplayPath(".sinitek_cli", "logs") })}</div>
  </body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
