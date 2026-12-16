import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import path = require("node:path");
import vm = require("node:vm");
import ts = require("typescript");
import { createClassicLoopOrphanWakeHandoff, createLoopOrphanNoticeReceiver, isSameLoopOrphanNoticeTask } from "../../extensionHost/loopOrphanNoticeReceiver";
import { loopOrphanNotice } from "../../loopOrphanNotice";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { ChatMessage } from "../../webview/types";

/** Execute the host's receiver and identity checks with a simulated wake signal. */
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
  const notice = loopOrphanNotice(task, "child", "attempt-current");
  const classicLoopOrphanWake = createClassicLoopOrphanWakeHandoff();
  let open = true, owner = true, busy = false, start = true, persist = true, signals = 0;
  let boundSession = task.sessionId;
  const target = { tabId: "original-main", cli: "codex", sessionId: task.sessionId };
  const context = vm.createContext({
    createLoopOrphanNoticeReceiver,
    isSameLoopOrphanNoticeTask,
    classicLoopOrphanWake,
    classicRecoveryStarts: new Set<string>(),
    readLoopTaskRecord: () => task,
    activeWorkspaceKey: "workspace",
    resolveLoopMainPromptTarget: () => open ? { ...target, sessionId: boundSession } : null,
    getConversationTabById: () => open ? { id: target.tabId } : null,
    resolveConversationTabRunContext: () => ({ taskRole: "main", loopTaskId: task.id }),
    loopPlusHostOwnership: { owns: () => owner },
    getLiveMessagesForTab: () => null,
    getLoopMessagesForTarget: () => messages,
    persistLoopMessagesForTarget: (_target: unknown, next: ChatMessage[]) => { if (persist) messages.splice(0, messages.length, ...next); },
    sendPanelMessage: () => undefined,
    requireLoopOrchestrationHost: () => ({ wakeClassicLoop: () => {
      signals++;
      if (start && !busy) classicLoopOrphanWake.observeInvocation(task, [notice])(true);
    } }),
    loopOrchestrationOwnership: { getCount: () => 0 },
  });
  const js = ts.transpileModule(snippets.join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInContext(js, context);
  return { task, messages, signals: () => signals,
    deliver: () => (context.deliverLoopOrphanNotice as (task: LoopTaskRecord, notice: ReturnType<typeof loopOrphanNotice>) => Promise<boolean>)(task, notice),
    set: (value: { open?: boolean; owner?: boolean; busy?: boolean; start?: boolean; persist?: boolean; session?: string }) => {
      open = value.open ?? open; owner = value.owner ?? owner; busy = value.busy ?? busy;
      start = value.start ?? start; persist = value.persist ?? persist;
      boundSession = value.session ?? boundSession;
    },
  };
}

test("需求12 生产投递接线：主调用未确认时重试同一条系统消息", async () => {
  const env = deliveryFixture();
  env.set({ start: false });
  assert.equal(await env.deliver(), false);
  assert.equal(env.messages.length, 1);
  assert.equal(env.signals(), 1);
  env.set({ start: true });
  assert.equal(await env.deliver(), true);
  assert.equal(env.messages.length, 1, "消息已保存但启动失败时不重复追加");
  assert.match(env.messages[0].content, /taskId: parent\nsubtaskId: child\nattemptId: attempt-current/);
  assert.match(env.messages[0].content, /结果未知/);
  assert.equal(await env.deliver(), true);
  assert.equal(env.signals(), 2, "成功回执已确认后不重复唤醒");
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
    assert.equal(env.signals(), gate === "busy" ? 1 : 0);
    assert.equal(env.messages.length, gate === "busy" ? 1 : 0, "忙主任务可保留通知，但不并行启动主模型");
  });
}
