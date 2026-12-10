import * as assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  LoopPlusCloneReviewIntegration, type LoopPlusCloneReviewGate,
} from "../../extensionHost/loopplusclonereviewintegration";
import type { VerifiedCloneReviewSession } from "../../extensionHost/loopplusclonereviewrunner";
import type { CloneReviewReceipt, CloneReviewRoute, FrozenCloneReviewRequest } from "../../loopplusclonereview";

const route: CloneReviewRoute = Object.freeze({
  cli: "codex", configId: "1".repeat(64), model: "model", thinking: "high", mainSessionId: "main-session",
});

function verifiedGate(currentRoute = route): LoopPlusCloneReviewGate {
  return { enabled: true, currentRoute, verified: { route: currentRoute, confinement: "frozen-input-only/no-writes" } };
}

function frozenBatch(count: number, controller = new AbortController()) {
  const events = Object.freeze(Array.from({ length: count }, (_, i) => ["later-id", "earlier-id", "middle-id"][i] ?? `event-${i}`).map((eventId, index) =>
    Object.freeze({ eventId, subtaskId: `task-${index}`, attemptId: `attempt-${index}` })));
  const batch = Object.freeze({ parentTaskId: "parent", reviewRunId: "run", events, hostMetadata: "preserve" });
  const snapshot: FrozenCloneReviewRequest["snapshot"] = Object.freeze({ id: "snapshot", materials: Object.freeze(events.map((event) =>
    Object.freeze({ event, criteria: Object.freeze([Object.freeze({ id: "criterion", text: "Check the delivery" })]),
      evidence: Object.freeze([Object.freeze({ id: "log", kind: "test" as const, text: "Frozen test result" })]) }))) });
  return { batch, snapshot, expiresAt: Date.now() + 10_000, signal: controller.signal };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function* validResponse(receipt: CloneReviewReceipt) {
  yield Buffer.from(JSON.stringify([receipt]));
}

function harness(options: {
  timeoutMs?: number;
  session?: (route: CloneReviewRoute, id: string) => Partial<VerifiedCloneReviewSession> | undefined;
  respond?: (receipt: CloneReviewReceipt) => AsyncIterable<Uint8Array>;
} = {}) {
  const state = {
    gate: verifiedGate(), isCurrent: (_request: FrozenCloneReviewRequest) => true,
    opened: 0, disposed: 0, prompted: 0,
  };
  const integration = new LoopPlusCloneReviewIntegration({
    readGate: () => state.gate, mainBatchMaxItems: 4, timeoutMs: options.timeoutMs,
    isCurrent: (request) => state.isCurrent(request),
    transport: { async openVerifiedSession(sessionRoute) {
      const id = `reviewer-${++state.opened}`;
      const overrides = options.session ? options.session(sessionRoute, id) : {};
      if (!overrides) { return undefined; }
      return { route: sessionRoute, sessionId: id, confinement: "frozen-input-only/no-writes", lifecycle: "fresh-ephemeral",
        approvals: "never", dispose() { state.disposed++; }, finalResponse(prompt) {
          state.prompted++;
          const { materials, ...identity } = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)) as {
            parentTaskId: string; reviewRunId: string; snapshotId: string; materials: FrozenCloneReviewRequest["snapshot"]["materials"];
          };
          assert.equal(materials.length, 1);
          const receipt: CloneReviewReceipt = { ...identity, ...materials[0].event, verdict: "pass",
            checks: [{ criterionId: "criterion", verdict: "pass", evidenceIds: ["log"] }] };
          return (options.respond ?? validResponse)(receipt);
        }, ...overrides };
    } },
  });
  return { integration, state };
}

test("new batches use three slots only for an enabled, exactly verified Codex route", () => {
  const { integration, state } = harness();
  assert.deepEqual(integration.planNewBatch(), { kind: "clone", maxItems: 9, route });
  for (const gate of [
    { ...verifiedGate(), enabled: false }, { enabled: true, currentRoute: route },
    verifiedGate({ ...route, cli: "claude" }), verifiedGate({ ...route, configId: "invalid id" }),
    ...[
      { ...route, cli: "claude" as const }, { ...route, configId: "2".repeat(64) }, { ...route, model: "changed" },
      { ...route, thinking: "low" as const }, { ...route, mainSessionId: "another-session" },
    ].map((currentRoute) => ({ ...verifiedGate(), currentRoute })),
  ]) {
    state.gate = gate;
    assert.deepEqual(integration.planNewBatch(), { kind: "main", maxItems: 4 });
  }
  for (const readGate of [() => verifiedGate(), () => { throw new Error("unavailable"); }]) {
    const unavailable = new LoopPlusCloneReviewIntegration({ readGate, mainBatchMaxItems: 4, isCurrent: () => true });
    assert.deepEqual(unavailable.planNewBatch(), { kind: "main", maxItems: 4 });
  }
  assert.equal(state.opened, 0);
});

test("held batches pass through by reference with no truncation, additions or retroactive cloning", async () => {
  const { integration, state } = harness();
  state.gate = { enabled: true, currentRoute: route };
  const ordinary = integration.planNewBatch();
  const oversized = frozenBatch(10);
  const two = frozenBatch(2);
  state.gate = verifiedGate();
  for (const [input, plan] of [[oversized, integration.planNewBatch()], [two, ordinary], [two, undefined]] as const) {
    const result = await integration.reviewFrozenBatch({ ...input, plan });
    assert.equal(result.kind, "main");
    assert.strictEqual(result.batch, input.batch);
    assert.strictEqual(result.batch.events, input.batch.events);
  }
  assert.equal(state.opened, 0);
});

test("three independent sessions return one receipt per event in frozen FIFO, not completion order", async () => {
  const first = deferred();
  const { integration, state } = harness({ async *respond(receipt) {
    if (receipt.eventId === "later-id") { await first.promise; }
    if (receipt.eventId === "middle-id") {
      yield* validResponse({ ...receipt, verdict: "inconclusive",
        checks: [{ criterionId: "criterion", verdict: "inconclusive", evidenceIds: [] }] });
    } else {
      yield* validResponse(receipt);
    }
  } });
  const input = frozenBatch(3);
  const resultPromise = integration.reviewFrozenBatch({ ...input, plan: integration.planNewBatch() });
  await setImmediate();
  assert.equal(state.opened, 3);
  assert.equal(state.disposed, 2);
  first.resolve();
  const result = await resultPromise;
  assert.strictEqual(result.batch, input.batch);
  assert.equal(result.kind, "evidence");
  assert.deepEqual(result.evidence.map(({ eventId }) => eventId), input.batch.events.map(({ eventId }) => eventId));
  assert.deepEqual(result.evidence.map(({ verdict }) => verdict), ["pass", "pass", "inconclusive"]);
  assert.equal(state.disposed, 3);
});

test("route drift, missing proof or snapshot, and invalid or expired attempt refuse startup", async () => {
  const { integration, state } = harness();
  const input = frozenBatch(1);
  const plan = integration.planNewBatch();
  state.gate = verifiedGate({ ...route, mainSessionId: "replacement" });
  assert.deepEqual(await integration.reviewFrozenBatch({ ...input, plan }), { kind: "main", batch: input.batch });
  state.gate = { enabled: true, currentRoute: route };
  assert.equal((await integration.reviewFrozenBatch({ ...input, plan })).kind, "main");
  state.gate = verifiedGate();
  assert.equal((await integration.reviewFrozenBatch({ ...input, plan, snapshot: undefined })).kind, "main");
  assert.equal((await integration.reviewFrozenBatch({ ...input, plan, expiresAt: Date.now() - 1 })).kind, "main");
  state.isCurrent = () => false;
  assert.equal((await integration.reviewFrozenBatch({ ...input, plan })).kind, "main");
  assert.equal(state.opened, 0);
});

for (const failure of ["cancel", "timeout", "attempt replaced"] as const) {
  test(`${failure} rejects the affected evidence and ignores a subsequently arriving receipt`, async () => {
    const reply = deferred();
    const started = deferred();
    const controller = new AbortController();
    const input = frozenBatch(2, controller);
    const { integration, state } = harness({ timeoutMs: failure === "timeout" ? 60 : undefined, async *respond(receipt) {
      if (receipt.eventId === "earlier-id") {
        started.resolve();
        await reply.promise;
      }
      yield* validResponse(receipt);
    } });
    const pending = integration.reviewFrozenBatch({ ...input, plan: integration.planNewBatch() });
    await started.promise;
    if (failure === "cancel") { controller.abort(); }
    if (failure === "attempt replaced") {
      state.isCurrent = () => false;
      reply.resolve();
    }
    const result = await pending;
    if (failure === "timeout") {
      assert.equal(result.kind, "evidence");
      assert.deepEqual(result.evidence.map(row => row.eventId), ["later-id"]);
    } else assert.deepEqual(result, { kind: "main", batch: input.batch });
    assert.equal(state.disposed, 2);
    reply.resolve();
    await setImmediate();
    if (failure === "timeout") {
      assert.equal(result.kind, "evidence");
      assert.deepEqual(result.evidence.map(row => row.eventId), ["later-id"]);
    } else assert.deepEqual(result, { kind: "main", batch: input.batch });
  });
}

test("a wrong identity, duplicate receipt or partial checks forfeits only the affected slot", async () => {
  for (const mismatch of [
    { parentTaskId: "other" }, { reviewRunId: "other" }, { snapshotId: "other" }, { eventId: "later-id" },
    { subtaskId: "other" }, { attemptId: "old" }, { checks: [] }, { duplicate: true },
  ]) {
    const { integration } = harness({ async *respond(receipt) {
      if (receipt.eventId === "later-id") { yield* validResponse(receipt); return; }
      yield Buffer.from(JSON.stringify("duplicate" in mismatch ? [receipt, receipt] : [{ ...receipt, ...mismatch }]));
    } });
    const input = frozenBatch(2);
    const result = await integration.reviewFrozenBatch({ ...input, plan: integration.planNewBatch() });
    assert.equal(result.kind, "evidence", JSON.stringify(mismatch));
    assert.deepEqual(result.evidence.map(item => item.eventId), ["later-id"]);
  }
});

test("unsupported sessions and duplicate runs do not release evidence", async () => {
  const input = frozenBatch(2);
  for (const session of [() => undefined, () => ({ sessionId: route.mainSessionId }), () => ({ sessionId: "duplicate" })]) {
    const { integration } = harness({ session });
    assert.deepEqual(await integration.reviewFrozenBatch({ ...input, plan: integration.planNewBatch() }),
      { kind: "main", batch: input.batch });
  }
  const { integration, state } = harness();
  const request = { ...input, plan: integration.planNewBatch() };
  const first = integration.reviewFrozenBatch(request);
  const duplicate = integration.reviewFrozenBatch(request);
  for (const result of await Promise.all([first, duplicate])) {
    assert.deepEqual(result, { kind: "main", batch: input.batch });
  }
  assert.equal(state.opened, 2);
});
