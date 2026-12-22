import * as assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createLoopPlusReviewProbe } from "../../extensionHost/loopPlusReviewProbe";
import { CloneReviewDiagnostics, type ReviewDiagnosticReason, type ReviewDiagnosticSink } from "../../extensionHost/loopplusclonereviewdiagnostics";
import { LoopPlusCloneReviewRunner } from "../../extensionHost/loopplusclonereviewrunner";
import type { BindingReporter, BindingTiming } from "../../interactive/codexReviewBindingTrace";
import type { ProviderResponseDiagnostic } from "../../loopPlusReviewProviderReasons";

const phases = ["admission", "start", "fork", "confirm"] as const;
const timing: BindingTiming = { durationMs: 30, probeBudgetMs: 120_000, steps: { probe: { calls: 1, durationMs: 30 } } };
const provider: ProviderResponseDiagnostic = {
  protocol: "responses", phase: "http", field: "response.status", expected: "2xx", actual: "HTTP 503", status: 503,
};

type FixtureOptions = Partial<Pick<Parameters<typeof createLoopPlusReviewProbe>[0], "isSelectionCurrent" | "waitForRetry">>;

function fixture(options: FixtureOptions = {}) {
  const records: Parameters<CloneReviewDiagnostics["record"]>[] = [];
  const reasons: ReviewDiagnosticReason[] = [];
  const waits: [number, AbortSignal][] = [];
  const verify = createLoopPlusReviewProbe({
    reviewerCount: 3,
    isSelectionCurrent: options.isSelectionCurrent ?? (() => true),
    record: (...args) => { records.push(args); },
    setReason: reason => { reasons.push(reason); },
    async waitForRetry(ms, signal) {
      waits.push([ms, signal]);
      await options.waitForRetry?.(ms, signal);
    },
  });
  return { verify, records, reasons, waits };
}

async function unavailable(report: BindingReporter): Promise<boolean> {
  report("provider-unavailable", timing, provider);
  return false;
}

test("explicit success is accepted in every phase; implicit success is accepted only in start and confirm", async () => {
  const { verify, records, reasons, waits } = fixture({
    isSelectionCurrent: () => assert.fail("successful or undiagnosed probes should not check the retry guard"),
  });
  const { signal } = new AbortController();
  for (const phase of phases) {
    assert.equal(await verify(phase, signal, async () => true), true, phase);
    assert.equal(await verify(phase, signal, async () => undefined), phase === "start" || phase === "confirm", phase);
  }
  assert.deepEqual(records, []);
  assert.deepEqual(waits, []);
  assert.deepEqual(reasons, ["route-refresh-failed"]);
});

test("each phase can consume the only retry, and the same batch passes the remaining failures through", async () => {
  for (const firstPhase of phases) {
    const { verify, records, reasons, waits } = fixture();
    const { signal } = new AbortController();
    let checks = 0;
    assert.equal(await verify(firstPhase, signal, async report => {
      if (++checks === 2) return true;
      report("binding-refresh-timeout");
      report("binding-refresh-failed");
      return false;
    }), true, firstPhase);
    assert.equal(checks, 2);
    for (const phase of phases) {
      assert.equal(await verify(phase, signal, unavailable), false, phase);
    }
    assert.deepEqual(waits, [[1_000, signal]]);
    assert.equal(waits[0][1], signal);
    assert.deepEqual(records.filter(([, reason]) => reason === "binding-retry-requested"), [
      ["binding", "binding-retry-requested", 3, 0, undefined, undefined, { probeRetry: 1, phase: firstPhase }],
    ]);
    assert.deepEqual(reasons, Array(3).fill("provider-unavailable"));
  }
});

test("a waiting fork reserves the retry before another slot can use it, and another batch has its own retry", async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const firstBatch = fixture({ waitForRetry: () => wait });
  const nextBatch = fixture();
  const waitingSlot = new AbortController().signal;
  const refusedSlot = new AbortController().signal;
  const slotReports: Parameters<BindingReporter>[] = [];
  let firstChecks = 0;
  const first = firstBatch.verify("fork", waitingSlot, async report => {
    if (++firstChecks === 2) return true;
    return unavailable(report);
  });
  await setImmediate();
  assert.deepEqual(firstBatch.waits, [[1_000, waitingSlot]]);

  let refusedChecks = 0;
  assert.equal(await firstBatch.verify("fork", refusedSlot, async report => {
    refusedChecks++;
    return unavailable(report);
  }, (...args) => { slotReports.push(args); }), false);
  assert.equal(firstChecks, 1);
  assert.equal(refusedChecks, 1);
  assert.deepEqual(firstBatch.waits, [[1_000, waitingSlot]]);
  assert.deepEqual(firstBatch.reasons, []);
  assert.deepEqual(slotReports, [["provider-unavailable"]]);
  assert.deepEqual(firstBatch.records, [
    ["binding", "provider-unavailable", 3, 0, undefined, { ...timing, phase: "fork" }, provider],
    ["binding", "binding-retry-requested", 3, 0, undefined, undefined, { probeRetry: 1, phase: "fork" }],
    ["binding", "provider-unavailable", 3, 0, undefined, { ...timing, phase: "fork" }, provider],
  ]);

  const nextSignal = new AbortController().signal;
  assert.equal(await nextBatch.verify("admission", nextSignal, unavailable), false);
  assert.deepEqual(nextBatch.waits, [[1_000, nextSignal]]);
  release();
  assert.equal(await first, true);
  assert.equal(firstChecks, 2);
});

test("an already aborted signal skips the probe, and cancellation during the wait ends the active phase", async () => {
  for (const phase of ["start", "fork"] as const) {
    const controller = new AbortController();
    const { verify, reasons, waits } = fixture({
      waitForRetry: (_ms, signal) => new Promise<void>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    });
    let checks = 0;
    const probe = verify(phase, controller.signal, async report => { checks++; return unavailable(report); });
    await setImmediate();
    assert.deepEqual(waits, [[1_000, controller.signal]]);
    controller.abort();
    assert.equal(await probe, false);
    assert.equal(await verify(phase, controller.signal, async () => { checks++; return true; }), false);
    assert.equal(checks, 1);
    assert.deepEqual(reasons, phase === "start" ? ["cancelled"] : []);
  }
});

test("a stale batch skips retry before the wait, and becoming stale during the wait skips the next probe", async () => {
  for (const initiallyCurrent of [false, true]) {
    let current = initiallyCurrent;
    let guards = 0;
    const { verify, reasons, waits } = fixture({
      isSelectionCurrent: () => { guards++; return current; },
      waitForRetry: async () => { current = false; },
    });
    const { signal } = new AbortController();
    let checks = 0;
    assert.equal(await verify("confirm", signal, async report => { checks++; return unavailable(report); }), false);
    assert.equal(checks, 1);
    assert.deepEqual(waits, initiallyCurrent ? [[1_000, signal]] : []);
    assert.equal(guards, initiallyCurrent ? 2 : 1);
    assert.deepEqual(reasons, []);
  }
});

test("generic failures and progress diagnostics leave the concrete batch failure intact after a rejection", async () => {
  const { verify, records, reasons, waits } = fixture();
  const { signal } = new AbortController();
  assert.equal(await verify("confirm", signal, async report => {
    report("binding-refresh-failed");
    report("thread-mismatch", timing, provider);
    report("identity-changed");
    report("compaction-finished");
    report("binding-refreshed");
    throw new Error("binding check rejected");
  }), false);
  assert.deepEqual(records, [
    ["binding", "binding-refresh-failed", 3, 0, undefined, undefined, undefined],
    ["binding", "thread-mismatch", 3, 0, undefined, { ...timing, phase: "confirm" }, provider],
    ["binding", "identity-changed", 3, 0, undefined, undefined, undefined],
    ["binding", "compaction-finished", 3, 0, undefined, undefined, undefined],
    ["binding", "binding-refreshed", 3, 0, undefined, undefined, undefined],
  ]);
  assert.deepEqual(reasons, ["thread-mismatch"]);
  assert.deepEqual(waits, []);
});

test("fork reports stay with the failed slot, which falls back with the first concrete reason", async () => {
  const { verify, records, reasons, waits } = fixture();
  const diagnostics: Parameters<ReviewDiagnosticSink>[] = [];
  const fallback: [readonly string[], ReviewDiagnosticReason][] = [];
  const event = { eventId: "event", subtaskId: "subtask", attemptId: "attempt" };
  let forkVerified: boolean | undefined;
  const runner = new LoopPlusCloneReviewRunner({
    isCurrent: () => true,
    diagnostics: new CloneReviewDiagnostics((...args) => { diagnostics.push(args); }),
    onSlotFallback: (ids, reason) => { fallback.push([ids, reason]); },
    transport: {
      async openVerifiedSession(_route, signal, reportSlot) {
        forkVerified = await verify("fork", signal, async report => {
          report("compaction-finished");
          report("binding-refreshed");
          report("thread-mismatch", timing, provider);
          report("binding-refresh-failed");
          return false;
        }, reportSlot);
        return undefined;
      },
    },
  });
  const result = await runner.run({
    parentTaskId: "task", reviewRunId: "batch", expiresAt: null, events: [event],
    route: { cli: "codex", model: "review-model", thinking: "high", configId: "1".repeat(64), mainSessionId: "main" },
    snapshot: { id: "snapshot", materials: [{ event, criteria: [{ id: "check", text: "Check" }],
      evidence: [{ id: "source", kind: "test", text: "evidence" }] }] },
    signal: new AbortController().signal,
  });
  assert.equal(forkVerified, false);
  assert.deepEqual(result, { kind: "unsupported", cli: "codex", reason: "unverified-route" });
  assert.deepEqual(fallback, [[[event.eventId], "thread-mismatch"]]);
  const transport = diagnostics.filter(([name]) => name === "loop-plus-clone-review-transport").map(([, fields]) => fields);
  assert.deepEqual(transport.map(({ reason, count, slot, slotItems }) => [reason, count, slot, slotItems]), [
    ["compaction-finished", 1, 1, 1],
    ["binding-refreshed", 1, 1, 1],
    ["thread-mismatch", 1, 1, 1],
    ["binding-refresh-failed", 1, 1, 1],
  ]);
  assert.deepEqual(transport[2].bindingTiming, { ...timing, phase: "fork" });
  assert.deepEqual(transport[2].providerDiagnostic, provider);
  assert.deepEqual(records, []);
  assert.deepEqual(reasons, []);
  assert.deepEqual(waits, []);
});
