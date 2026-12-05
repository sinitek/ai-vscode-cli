import * as assert from "node:assert/strict";
import { test } from "node:test";
import { readLoopPlusMainReviewBinding, readLoopPlusMainReviewIdentity, waitForLoopPlusReviewCompaction } from "../../extensionHost/loopPlusMainReviewBinding";
import { createLoopMainQuestionQueue } from "../../loopMainQuestionQueue";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { ConversationTabRecord } from "../../sessionTabs";

const task = { id:"task",workspaceKey:"workspace",cli:"codex",sessionId:"session",originProfile:{configId:"config",mainThinkingMode:"high"},
  modelRouting:{main:{cli:"codex",configId:"config",model:"model"}}, } as LoopTaskRecord;
const target = {tabId:"tab",cli:"codex",sessionId:"session"} as const;
const binding = {mainSessionId:"thread",model:"model",thinking:"high"} as never;
function pendingCompaction() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("admission after compaction accepts a rebuilt main tab and identifies the exact binding that changed", async () => {
  const queue = createLoopMainQuestionQueue();
  const compact = pendingCompaction();
  const running = queue.runCompaction(target.tabId, () => compact.promise);
  const original = { id: target.tabId, cli: target.cli, sessionId: target.sessionId, sessionIdByCli: {}, createdAt: 1 };
  let tab: ConversationTabRecord = original;
  let parent = task.id;
  let thread = "thread";
  let selection = { configId: "config", model: "model" };
  const deps = {
    workspaceKey: "workspace", getTab: () => tab, tabContext: () => ({ taskRole: "main", loopTaskId: parent }),
    mappedThread: () => thread, selection: () => selection, readBinding: () => binding,
  };
  const reasons: string[] = [];
  const admit = () => readLoopPlusMainReviewIdentity(task, target, deps, code => reasons.push(code), "thread");
  const admission = waitForLoopPlusReviewCompaction(() => queue.getCompaction(target.tabId), undefined, 1500).then(admit);
  tab = { ...original, sessionIdByCli: { codex: target.sessionId } };
  compact.resolve();
  await running;
  assert.equal((await admission)?.thread, "thread");
  assert.deepEqual(reasons, []);
  const rejected = (reason: string) => {
    assert.equal(admit(), undefined);
    assert.equal(reasons.pop(), reason);
  };
  parent = "another-running-task";
  rejected("permit-parent-changed");
  parent = task.id;
  tab = { ...original, sessionId: "another-session" };
  rejected("permit-session-changed");
  tab = { ...original, loopSubtaskId: "child" };
  rejected("permit-tab-changed");
  tab = { ...original, loopReview: { parentTabId: "parent", title: "验收", messages: [], running: true, stop() {} } };
  rejected("permit-tab-changed");
  tab = original;
  thread = "different-native-thread";
  rejected("thread-mismatch");
  thread = "thread";
  selection = { ...selection, configId: "another-config" };
  rejected("route-changed");
  deps.workspaceKey = "another-workspace";
  rejected("permit-workspace-changed");
});

test("review admission waits for successive compactions on its own tab only", async () => {
  const queue = createLoopMainQuestionQueue();
  const first = pendingCompaction(), second = pendingCompaction();
  const firstRun = queue.runCompaction("main", () => first.promise);
  const wait = () => waitForLoopPlusReviewCompaction(() => queue.getCompaction("main"), undefined, 1500);
  let finished = false;
  const admitted = wait().then(result => { finished = true; return result; });
  assert.equal(await waitForLoopPlusReviewCompaction(() => queue.getCompaction("other"), undefined, 500), undefined);
  const secondRun = queue.runCompaction("main", () => second.promise);
  first.resolve();
  await firstRun;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(finished, false);
  second.resolve();
  await secondRun;
  assert.equal(await admitted, "compaction-finished");
});

test("review wait ends on caller cancellation, compaction cancellation or deadline", async () => {
  const queue = createLoopMainQuestionQueue();
  const held = pendingCompaction();
  const running = queue.runCompaction("main", () => held.promise);
  const wait = (ms: number, signal?: AbortSignal) => waitForLoopPlusReviewCompaction(() => queue.getCompaction("main"), signal, ms);
  const controller = new AbortController();
  const waiting = wait(500, controller.signal);
  controller.abort();
  assert.equal(await waiting, "compaction-cancelled");
  assert.equal(await wait(1), "compaction-timeout");
  const cancelled = wait(500);
  queue.cancelCompaction("main");
  assert.equal(await cancelled, "compaction-cancelled");
  held.resolve();
  await running;
});
function read(patch: Record<string, unknown> = {}, record = task) {
  return readLoopPlusMainReviewBinding(record,target,{
    workspaceKey:"workspace",getTab:()=>({id:"tab",cli:"codex",sessionId:"session"} as never),
    tabContext:()=>({taskRole:"main",loopTaskId:"task"}),selection:()=>({configId:"config",model:"model"}),
    mappedThread:()=>"thread",readBinding:()=>binding,...patch,
  });
}

test("the default runner profile matches a task without a persisted config ID", () => {
  const defaultTask = { ...task, originProfile: undefined, modelRouting: { main: { model: "model" } } } as LoopTaskRecord;
  assert.equal(read({selection:()=>({configId:null,model:"model"})}, defaultTask), binding);
  assert.equal(read({selection:()=>({configId:"different",model:"model"})}, defaultTask), undefined);
});

test("shares only the current main-task Codex review binding",()=>{
  assert.equal(read(),binding);
  assert.equal(read({workspaceKey:"elsewhere"}),undefined);
  assert.equal(read({selection:()=>({configId:"changed",model:"model"})}),undefined);
  assert.equal(read({tabContext:()=>({taskRole:"subtask",loopTaskId:"task"})}),undefined);
  assert.equal(read({mappedThread:()=>"new-thread"}),undefined);
  assert.equal(read({readBinding:()=>undefined}),undefined);
  assert.equal(read({getTab:()=>({id:"tab",cli:"codex",sessionId:"other"} as never)}),undefined);
  assert.equal(read({tabContext:()=>({taskRole:"main",loopTaskId:"other"})}),undefined);
  assert.equal(read({}),binding);
  assert.equal(readLoopPlusMainReviewBinding(task,{...target,loopSubtaskId:"child"},{
    workspaceKey:"workspace",getTab:()=>({id:"tab",cli:"codex",sessionId:"session"} as never),
    tabContext:()=>({taskRole:"main",loopTaskId:"task"}),selection:()=>({configId:"config",model:"model"}),
    mappedThread:()=>"thread",readBinding:()=>binding,
  }),undefined);
});
