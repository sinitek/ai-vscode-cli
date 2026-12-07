declare const document: any;
declare const window: any;

/** Owns the per-page dispatch-limit range state and its input/settlement lifecycle. */
function createLoopGroupChatDispatchLimitController(postMessage: (message: unknown) => void): void {
  const pending: Array<{ requestId: string; value: number }> = [];
  let sequence = 0;
  let taskId: string | null;
  let latestRequest: string | null = null;
  let latestSettlement: any = null;
  let interacting = false;
  let deferred: any = null;
  const root = window as any;

  const control = (): any => document.querySelector(".dispatch-limit-control");
  taskId = control()?.dataset.taskId ?? null;
  const paint = (wrapper: any, value: number, source: string): void => {
    const input = wrapper.querySelector("input");
    const output = wrapper.querySelector("output");
    const sourceLabel = wrapper.querySelector(".dispatch-limit-source");
    if (!input || !output || !sourceLabel) return;
    input.value = String(value);
    input.setAttribute("aria-valuetext", String(value));
    output.textContent = String(value);
    sourceLabel.textContent = source;
  };
  const sync = (current: any, next: any): void => {
    if (!next.dataset.effective) return;
    const value = Number(next.dataset.effective);
    if (!Number.isInteger(value)) return;
    const input = current.querySelector("input");
    if (input) {
      input.disabled = false;
      input.removeAttribute("aria-busy");
    }
    if (pending.length) return;
    if (interacting) {
      deferred = next;
      return;
    }
    current.dataset.effective = String(value);
    current.dataset.overridden = next.dataset.overridden;
    deferred = null;
    paint(current, value, next.querySelector(".dispatch-limit-source")?.textContent || "");
  };
  const applySettlement = (): void => {
    const current = control();
    if (!current || pending.length || interacting || !latestSettlement) return;
    const settlement = latestSettlement;
    latestSettlement = null;
    current.dataset.effective = String(settlement.effective);
    current.dataset.overridden = String(settlement.overridden);
    deferred = null;
    paint(current, settlement.effective, settlement.overridden ? "当前任务设置" : "继承全局设置");
  };
  const finishInteraction = (): void => {
    interacting = false;
    if (latestSettlement) applySettlement();
    else if (!pending.length && deferred) {
      const current = control();
      if (current) sync(current, deferred);
      deferred = null;
    }
  };

  document.addEventListener("input", (event: any) => {
    const input = event.target;
    if (input.id !== "taskDispatchLimit" || input.disabled) return;
    const value = Number(input.value);
    if (!Number.isInteger(value) || value < 1 || value > 30) return;
    const current = input.closest(".dispatch-limit-control");
    if (!current || value === Number(current.querySelector("output")?.textContent)) return;
    paint(current, value, "正在保存…");
    const requestId = current.dataset.taskId + ":" + (++sequence);
    pending.push({ requestId, value });
    latestRequest = requestId;
    latestSettlement = null;
    deferred = null;
    postMessage({ type: "loopGroupChatChat:setDispatchLimit", requestId, value });
  });
  document.addEventListener("pointerdown", (event: any) => {
    if (event.target.id === "taskDispatchLimit") interacting = true;
  });
  document.addEventListener("pointerup", finishInteraction);
  document.addEventListener("pointercancel", finishInteraction);
  window.addEventListener("blur", finishInteraction);
  document.addEventListener("keydown", (event: any) => {
    if (event.target.id === "taskDispatchLimit"
      && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) interacting = true;
  });
  document.addEventListener("keyup", finishInteraction);
  document.addEventListener("click", (event: any) => {
    if (!event.target.closest('[data-action="refresh"]')) return;
    pending.splice(0);
    latestSettlement = null;
    if (deferred) {
      const current = control();
      if (current) sync(current, deferred);
      deferred = null;
    }
  });

  root.loopGroupChatDispatchLimitController = {
    sync,
    settle(message: any): void {
      const current = control();
      if (!current || message.taskId !== current.dataset.taskId || typeof message.requestId !== "string") return;
      const index = pending.findIndex(item => item.requestId === message.requestId);
      if (index < 0) return;
      const [request] = pending.splice(index, 1);
      if (request.requestId === latestRequest && Number.isInteger(message.effective)
        && message.effective >= 1 && message.effective <= 30) latestSettlement = message;
      applySettlement();
    },
    taskChanged(nextTaskId: string): void {
      if (taskId === nextTaskId) return;
      taskId = nextTaskId;
      pending.splice(0);
      latestRequest = null;
      latestSettlement = null;
      interacting = false;
      deferred = null;
    },
    refresh(): void {
      pending.splice(0);
      latestSettlement = null;
      if (deferred) {
        const current = control();
        if (current) sync(current, deferred);
        deferred = null;
      }
    },
  };
}

export const LOOP_GROUP_CHAT_DISPATCH_LIMIT_SCRIPT = `(${createLoopGroupChatDispatchLimitController.toString()})(message => vscode.postMessage(message));`;
