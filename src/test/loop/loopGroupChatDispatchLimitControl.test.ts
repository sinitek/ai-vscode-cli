import test = require("node:test");
import assert = require("node:assert/strict");
import * as vm from "node:vm";
import { LOOP_GROUP_CHAT_DISPATCH_LIMIT_SCRIPT } from "../../webview/loopGroupChatDispatchLimitControl";

function createHarness() {
  const messages: Array<{ type: string; requestId: string; value: number }> = [];
  const handlers = new Map<string, (event: any) => void>();
  const timers = new Map<number, { due: number; callback: () => void }>();
  let now = 0;
  let timerId = 0;
  const output = { textContent: "7" };
  const source = { textContent: "继承全局设置" };
  const input = {
    id: "taskDispatchLimit", value: "7", disabled: false,
    setAttribute: () => {}, removeAttribute: () => {},
    closest: () => current,
  };
  const current = {
    dataset: { taskId: "task-a", effective: "7", overridden: "false" },
    querySelector: (selector: string): any => ({ input, output, ".dispatch-limit-source": source })[selector],
  };
  const window = {
    addEventListener: (name: string, handler: (event: any) => void) => handlers.set(name, handler),
    setTimeout: (callback: () => void, delay: number) => {
      const id = ++timerId;
      timers.set(id, { due: now + delay, callback });
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
  };
  const document = { querySelector: () => current, addEventListener: window.addEventListener };
  vm.runInNewContext(LOOP_GROUP_CHAT_DISPATCH_LIMIT_SCRIPT, {
    document, window, vscode: { postMessage: (message: typeof messages[number]) => messages.push(message) },
  });
  const controller = (window as any).loopGroupChatDispatchLimitController;
  const emit = (name: string, event: any = {}) => handlers.get(name)?.(event);
  return {
    messages, input, output, source, current, controller, emit,
    change(value: number) {
      input.value = String(value);
      emit("input", { target: input });
    },
    tick(ms: number) {
      now += ms;
      for (const [id, timer] of timers) {
        if (timer.due > now) continue;
        timers.delete(id);
        timer.callback();
      }
    },
    sync(effective: number) {
      controller.sync(current, {
        dataset: { effective: String(effective), overridden: "false" },
        querySelector: () => ({ textContent: "继承全局设置" }),
      });
    },
    settle(requestId: string, effective: number) {
      controller.settle({ taskId: current.dataset.taskId, requestId, effective, overridden: true });
    },
  };
}

test("dispatch limit previews immediately and sends only after two seconds without a change", () => {
  const h = createHarness();
  h.change(1);
  assert.equal(h.output.textContent, "1");
  assert.equal(h.source.textContent, "等待保存…");
  h.tick(1999);
  assert.equal(h.messages.length, 0);
  h.change(30);
  h.tick(1999);
  assert.equal(h.messages.length, 0, "a changed value restarts the full delay");
  h.tick(1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.messages)), [
    { type: "loopGroupChatChat:setDispatchLimit", requestId: "task-a:1", value: 30 },
  ]);
  assert.equal(h.source.textContent, "正在保存…");
  h.tick(5000);
  assert.equal(h.messages.length, 1);
  h.settle(h.messages[0].requestId, 30);
  assert.equal(h.source.textContent, "当前任务设置");
});

test("unchanged inputs do not postpone or repeat a dispatch limit save", () => {
  const h = createHarness();
  h.change(17);
  h.tick(1500);
  h.change(17);
  h.tick(500);
  assert.equal(h.messages.length, 1);
  h.change(17);
  h.tick(2000);
  assert.equal(h.messages.length, 1);
});

test("draft dispatch limits survive ordinary refresh, release, blur and older settlements", () => {
  const h = createHarness();
  h.change(12);
  h.tick(2000);
  h.emit("pointerdown", { target: h.input });
  h.change(21);
  h.sync(7);
  h.emit("pointerup");
  h.emit("blur");
  h.settle(h.messages[0].requestId, 12);
  assert.equal(h.input.value, "21");
  assert.equal(h.output.textContent, "21");
  h.tick(1999);
  assert.equal(h.messages.length, 1, "releasing or blurring does not save early");
  h.tick(1);
  assert.equal(h.messages[1].value, 21);
  h.settle(h.messages[1].requestId, 12);
  assert.equal(h.input.value, "12", "failed latest save restores the authoritative value");
});

test("switching tasks cancels the unsent value and binds the next save to the new task", () => {
  const h = createHarness();
  h.change(30);
  h.tick(1999);
  h.controller.taskChanged("task-b");
  h.current.dataset.taskId = "task-b";
  h.sync(9);
  h.tick(2000);
  assert.equal(h.messages.length, 0);
  assert.equal(h.input.value, "9");
  h.change(10);
  h.tick(2000);
  assert.equal(h.messages[0].requestId, "task-b:1");
  assert.equal(h.messages[0].value, 10);
});

test("manual refresh and page disposal cancel unsent dispatch limit changes", () => {
  for (const cancel of [
    (h: ReturnType<typeof createHarness>) => h.controller.refresh(),
    (h: ReturnType<typeof createHarness>) => h.emit("click", { target: { closest: () => ({}) } }),
    (h: ReturnType<typeof createHarness>) => h.emit("pagehide"),
  ]) {
    const h = createHarness();
    h.change(30);
    cancel(h);
    h.tick(2000);
    assert.equal(h.messages.length, 0);
  }
});

test("disabled or invalid dispatch limit inputs never schedule a save", () => {
  for (const value of [0, 31, 1.5, NaN]) {
    const h = createHarness();
    h.change(value);
    h.tick(2000);
    assert.equal(h.messages.length, 0);
    assert.equal(h.output.textContent, "7");
  }
  const h = createHarness();
  h.input.disabled = true;
  h.change(17);
  h.tick(2000);
  assert.equal(h.messages.length, 0);
});
