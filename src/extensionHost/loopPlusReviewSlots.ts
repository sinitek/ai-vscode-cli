import { CLONE_REVIEW_SESSION_MAX } from "../loopplusclonereview";

/** 每个父任务的两批验收共享席位，排队取消也必须释放等待者。 */
export function createLoopPlusReviewSlots(onChange?: () => void) {
  let active = 0;
  const waiting: Array<() => void> = [];
  function pump() {
    while (active < CLONE_REVIEW_SESSION_MAX && waiting.length) waiting.shift()!();
    try { onChange?.(); } catch {}
  }
  const acquire = (signal: AbortSignal): Promise<(() => void) | undefined> => new Promise(resolve => {
    const cancel = () => {
      const index = waiting.indexOf(grant);
      if (index >= 0) waiting.splice(index, 1);
      resolve(undefined);
      pump();
    };
    const grant = () => {
      signal.removeEventListener("abort", cancel);
      if (signal.aborted) { resolve(undefined); return; }
      active++;
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        active--;
        pump();
      });
    };
    if (signal.aborted) { resolve(undefined); return; }
    signal.addEventListener("abort", cancel, { once: true });
    waiting.push(grant);
    pump();
  });
  return Object.assign(acquire, { progress: () => ({ active, waiting: waiting.length }) });
}
