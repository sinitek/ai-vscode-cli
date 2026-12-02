import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();
const vscode = require("vscode") as typeof import("vscode");
const { ChatImageHost } = require("../../webview/chatImageHost") as typeof import("../../webview/chatImageHost");

test("ordinary chat reuses a preview after invalidation and disposes it exactly once", async (context) => {
  const previous = vscode.window.createWebviewPanel;
  context.after(() => { vscode.window.createWebviewPanel = previous; });
  let created = 0;
  let disposed = 0;
  vscode.window.createWebviewPanel = () => {
    created += 1;
    return {
      webview: { html: "" }, reveal() {}, onDidDispose() {}, dispose() { disposed += 1; },
    } as unknown as import("vscode").WebviewPanel;
  };

  const host = new ChatImageHost(() => undefined);
  const preview = { type: "previewChatImage" as const, source: "data:image/png;base64,iVBORw0KGgo=" };
  await host.handleMessage(preview);
  host.invalidate();
  await host.handleMessage(preview);
  assert.equal(created, 1);
  assert.equal(disposed, 0);
  host.dispose();
  host.dispose();
  assert.equal(disposed, 1);
});
