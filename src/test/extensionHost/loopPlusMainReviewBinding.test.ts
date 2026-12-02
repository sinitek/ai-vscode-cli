import * as assert from "node:assert/strict";
import { test } from "node:test";
import { readLoopPlusMainReviewBinding, waitForLoopPlusReviewCompaction } from "../../extensionHost/loopPlusMainReviewBinding";
import { createLoopMainQuestionQueue } from "../../loopMainQuestionQueue";
import type { LoopTaskRecord } from "../../loopTaskStore";

const task = { id:"task",workspaceKey:"workspace",cli:"codex",sessionId:"session",originProfile:{configId:"config",mainThinkingMode:"high"},
  modelRouting:{main:{cli:"codex",configId:"config",model:"model"}}, } as LoopTaskRecord;
const target = {tabId:"tab",cli:"codex",sessionId:"session"} as const;
const binding = {mainSessionId:"thread",model:"model",thinking:"high"} as never;
function pendingCompaction() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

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
