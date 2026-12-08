import test = require("node:test");
import assert = require("node:assert/strict");
import { appendPromptToRunningTab, type AppendPromptMessage } from "../../extensionHost/promptAppend";
import type { InteractiveTabRun } from "../../extensionHost/promptExecutionShared";
import type { PromptRunInput } from "../../promptRunTypes";
import { createPromptPanelMessageHandlers } from "../../panelMessageHandlers/prompt";

function fixture() {
  const calls: Array<{ input: PromptRunInput; id: string }> = [];
  const run: InteractiveTabRun = { runId: "run", tabId: "tab", cli: "codex", interactiveMode: "coding",
    sessionId: "session", startedAt: 123, prompt: "original", stopped: false, messageTarget: [],
    appendPromptReady: true,
    stop: () => assert.fail("追加不得停止当前任务"),
    appendPrompt: async (input, id) => { calls.push({ input, id }); } };
  const tab = { cli: "codex" as const, sessionId: "session" };
  const runs = new Map([["tab", run]]);
  const message: AppendPromptMessage = { type: "appendPrompt", requestId: "append", tabId: "tab",
    sessionId: "session", startedAt: 123, prompt: "  补充要求  ", contextOptions: { includeCurrentFile: true } };
  const deps = { runs, getTab: () => tab,
    buildContext: (prompt: string) => ({ modelPrompt: `${prompt}\n上下文`, contextTags: ["current-file"] }),
    resolveImages: async () => ["/image.png"] };
  return { calls, run, tab, runs, message, deps };
}

test("追加保留当前运行，并携带上下文、图片及请求标识", async () => {
  const f = fixture();
  await appendPromptToRunningTab(f.message, f.deps);
  assert.deepEqual(f.calls, [{ input: { displayPrompt: "补充要求", modelPrompt: "补充要求\n上下文",
    contextTags: ["current-file"], imagePaths: ["/image.png"] }, id: "append" }]);
  assert.equal(f.runs.get("tab"), f.run);
});

test("非 Codex、Loop、终态、过期会话和空输入不能追加", async () => {
  const changes: Array<(f: ReturnType<typeof fixture>) => void> = [
    f => { f.run.cli = "claude"; },
    f => { f.run.taskRole = "subtask"; }, f => { f.run.loopTaskId = "loop"; },
    f => { f.run.stopped = true; }, f => { f.run.terminal = true; },
    f => { f.message.sessionId = "other"; },
    f => { f.message.startedAt = 124; }, f => { f.message.prompt = " "; },
    f => { f.runs.clear(); }, f => { f.tab.sessionId = "new-session"; },
  ];
  for (const change of changes) {
    const f = fixture(); change(f);
    await assert.rejects(appendPromptToRunningTab(f.message, f.deps), /不支持不中断追加/);
    assert.equal(f.calls.length, 0);
  }
});

test("追加按活动运行身份校验，不因工作区残留 Loop 模式误拒绝普通对话", async () => {
  const f = fixture();
  f.run.interactiveMode = "loop";
  await appendPromptToRunningTab(f.message, f.deps);
  assert.equal(f.calls.length, 1);
});

test("准备和重试间隙缺少 appender 或活动回合时保留输入，不调用追加", async () => {
  for (const ready of [false, true]) {
    const f = fixture();
    f.run.appendPromptReady = ready;
    if (ready) f.run.appendPrompt = undefined;
    await assert.rejects(appendPromptToRunningTab(f.message, f.deps), /准备或重试/);
    assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  f.deps.resolveImages = async () => { f.run.appendPromptReady = false; return []; };
  await assert.rejects(appendPromptToRunningTab(f.message, f.deps), /准备或重试/);
  assert.equal(f.calls.length, 0);
});

test("异步图片准备期间运行结束或被替换时，不向新运行发送", async () => {
  for (const replace of [false, true]) {
    const f = fixture();
    f.deps.resolveImages = async () => {
      if (replace) f.runs.set("tab", { ...f.run, runId: "new" });
      else f.run.stopped = true;
      return [];
    };
    await assert.rejects(appendPromptToRunningTab(f.message, f.deps), /任务已变化/);
    assert.equal(f.calls.length, 0);
  }
});

test("宿主回执绑定请求，失败不记提示词历史也不启动新任务", async () => {
  for (const fail of [false, true]) {
    const f = fixture();
    const posted: unknown[] = []; const history: string[] = [];
    const handlers = createPromptPanelMessageHandlers({
      appendPromptToRunningTab: async () => { if (fail) throw new Error("版本不支持"); },
      postWebviewMessage: (data: unknown) => posted.push(data),
      recordPromptHistory: (prompt: string) => history.push(prompt),
    } as any);
    await handlers.appendPrompt!(f.message);
    assert.deepEqual(posted, [{ type: "promptAppendResult", requestId: "append", tabId: "tab",
      sessionId: "session", prompt: "  补充要求  ", ...(fail ? { error: "版本不支持" } : {}) }]);
    assert.deepEqual(history, fail ? [] : ["补充要求"]);
  }
});
