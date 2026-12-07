import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import path = require("node:path");
import vm = require("node:vm");
import ts = require("typescript");
import { createLoopOrphanNoticeReceiver } from "../../extensionHost/loopOrphanNoticeReceiver";
import { loopOrphanNotice } from "../../loopOrphanNotice";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { ChatMessage } from "../../webview/types";

/** Execute the current extension's production wiring, including the classic
 * no-listener fallback. Only the outer VS Code/message/CLI ports are simulated. */
function deliveryFixture() {
  const source = fs.readFileSync(path.resolve(__dirname, "../../../src/extension.ts"), "utf8");
  const ast = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true);
  const names = new Set(["resolveOrphanNoticeMainTarget", "deliverLoopOrphanNotice"]);
  const snippets = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && names.has(node.name.text))
    .map(node => node.getText(ast));
  assert.equal(snippets.length, 2);
  const task = { id: "parent", cli: "codex", workspaceKey: "workspace", sessionId: "original-session",
    status: "running", rootPrompt: "original goal", subTasks: [] } as unknown as LoopTaskRecord;
  const messages: ChatMessage[] = [];
  const runs: Array<{ input: unknown; options: Record<string, unknown> }> = [];
  let open = true, owner = true, busy = false, listener = false, start = true, persist = true;
  let boundSession = task.sessionId;
  const target = { tabId: "original-main", cli: "codex", sessionId: task.sessionId };
  const context = vm.createContext({
    createLoopOrphanNoticeReceiver,
    activeWorkspaceKey: "workspace",
    resolveLoopMainPromptTarget: () => open ? { ...target, sessionId: boundSession } : null,
    getConversationTabById: () => open ? { id: target.tabId } : null,
    resolveConversationTabRunContext: () => ({ taskRole: "main", loopTaskId: task.id }),
    loopPlusHostOwnership: { owns: () => owner },
    getLoopMessagesForTarget: () => messages,
    persistLoopMessagesForTarget: (_target: unknown, next: ChatMessage[]) => { if (persist) messages.splice(0, messages.length, ...next); },
    sendPanelMessage: () => undefined,
    requireLoopOrchestrationHost: () => ({ wakeClassicLoop: () => listener }),
    isTabRunActive: () => busy,
    loopOrchestrationOwnership: { getCount: () => 0 },
    applyLoopModelRoutingToPrompt: (input: unknown) => input,
    runLoopPrompt: async (input: unknown, options: Record<string, unknown>) => {
      runs.push({ input, options });
      if (start) (options.onTaskStarted as () => void)();
    },
  });
  const js = ts.transpileModule(snippets.join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInContext(js, context);
  return { task, messages, runs,
    deliver: () => (context.deliverLoopOrphanNotice as (task: LoopTaskRecord, notice: ReturnType<typeof loopOrphanNotice>) => Promise<boolean>)(task, loopOrphanNotice(task, "child", "attempt-current")),
    set: (value: { open?: boolean; owner?: boolean; busy?: boolean; listener?: boolean; start?: boolean; persist?: boolean; session?: string }) => {
      open = value.open ?? open; owner = value.owner ?? owner; busy = value.busy ?? busy;
      listener = value.listener ?? listener; start = value.start ?? start; persist = value.persist ?? persist;
      boundSession = value.session ?? boundSession;
    },
  };
}

test("需求12 生产投递接线：无经典监听器时恢复原主 Tab，消息去重且启动失败可重试", async () => {
  const env = deliveryFixture();
  env.set({ start: false });
  assert.equal(await env.deliver(), false);
  assert.equal(env.messages.length, 1);
  assert.equal(env.runs.length, 1);
  env.set({ start: true });
  assert.equal(await env.deliver(), true);
  assert.equal(env.messages.length, 1, "消息已保存但启动失败时不重复追加");
  assert.equal(env.runs[1].options.targetTabId, "original-main");
  assert.equal(env.runs[1].options.resumeTaskId, "parent");
  assert.equal(env.runs[1].options.preserveLoopOrigin, true);
  assert.match(env.messages[0].content, /taskId: parent\nsubtaskId: child\nattemptId: attempt-current/);
  assert.match(env.messages[0].content, /结果未知/);
  env.set({ listener: true });
  assert.equal(await env.deliver(), true);
  assert.equal(env.runs.length, 2, "已有串行主循环时直接唤醒");
});

for (const gate of ["closed", "foreign", "session", "paused", "user-stop", "write-unconfirmed", "busy"] as const) {
  test(`需求12 生产投递接线：${gate} 不向错误主会话恢复执行`, async () => {
    const env = deliveryFixture();
    if (gate === "closed") env.set({ open: false });
    if (gate === "foreign") env.set({ owner: false });
    if (gate === "session") env.set({ session: "different-session" });
    if (gate === "paused") env.task.status = "needs-review";
    if (gate === "user-stop") env.task.userStopSource = "ai-panel";
    if (gate === "write-unconfirmed") env.set({ persist: false });
    if (gate === "busy") env.set({ busy: true });
    assert.equal(await env.deliver(), false);
    assert.equal(env.runs.length, 0);
    assert.equal(env.messages.length, gate === "busy" ? 1 : 0, "忙主任务可保留通知，但不并行启动主模型");
  });
}
