import * as assert from "node:assert/strict";
import { test } from "node:test";
import { bindLoopPlusCloneReviewRuntime } from "../../extensionHost/loopplusclonereviewintegration";
import type { CloneReviewOwner, LoopPlusOrchestrationCloneReview } from "../../extensionHost/loopPlusOrchestration";
import type { VerifiedCloneReviewTransport } from "../../extensionHost/loopplusclonereviewrunner";
import { freezeCloneReviewRequest, type CloneReviewRoute, type FrozenCloneReviewRequest } from "../../loopplusclonereview";

const route: CloneReviewRoute = Object.freeze({
  cli: "codex", configId: "fixture-config", model: "model", thinking: "high", mainSessionId: "main-session",
});

const owner: CloneReviewOwner = Object.freeze({
  taskId: "parent", target: Object.freeze({ tabId: "main-tab", cli: "codex", sessionId: "main-session" }),
});
const event = { eventId: "event", subtaskId: "subtask", attemptId: "attempt" };
const snapshot: FrozenCloneReviewRequest["snapshot"] = {
  id: "approved-version", materials: [{ event, criteria: [{ id: "criteria", text: "Fixture passes" }],
    evidence: [{ id: "test", kind: "test", text: "Fixture passed" }] }],
};

function request() {
  return { parentTaskId: owner.taskId, reviewRunId: "run", events: [event], route, expiresAt: Date.now() + 1000,
    signal: new AbortController().signal };
}

function fixture(refreshRoute = async () => true) {
  let enabled = true;
  let currentOwner = owner;
  let currentRoute = route;
  let opened = 0;
  let disposed = 0;
  let openSession: VerifiedCloneReviewTransport["openVerifiedSession"];
  let approval = { parentTaskId: owner.taskId, route, snapshot };
  const transport: VerifiedCloneReviewTransport = { openVerifiedSession: (...args) => openSession(...args) };
  openSession = async (sessionRoute) => {
      opened += 1;
      return {
        sessionId: "reviewer-session", route: sessionRoute, confinement: "frozen-input-only/no-writes",
        lifecycle: "fresh-ephemeral", approvals: "never", dispose() { disposed += 1; },
        async *finalResponse() { yield Buffer.from("[]"); },
      };
    };
  const review: LoopPlusOrchestrationCloneReview = {
    readGate: () => ({
      enabled: true, currentRoute, verified: { route: currentRoute, confinement: "frozen-input-only/no-writes" },
    }),
    transport: { async openVerifiedSession(sessionRoute, signal) { return transport.openVerifiedSession(sessionRoute, signal); } },
    readFrozenSnapshot: () => snapshot,
    isCurrent: () => true,
  };
  const bound = bindLoopPlusCloneReviewRuntime({
    readEnabled: () => enabled,
    refreshRoute,
    readEffective: (candidate) => candidate.taskId === currentOwner.taskId
      && candidate.target.tabId === currentOwner.target.tabId && candidate.target.sessionId === currentOwner.target.sessionId
      ? { taskId: currentOwner.taskId, currentRoute, verified: { route: currentRoute, confinement: "frozen-input-only/no-writes" },
        transport, readApprovedMaterial: () => approval }
      : undefined,
  });
  return {
    bound, review, snapshot, setOpenSession(value: VerifiedCloneReviewTransport["openVerifiedSession"]) { openSession = value; },
    disable() { enabled = false; },
    changeOwner(next: CloneReviewOwner) { currentOwner = next; },
    changeRoute(next: CloneReviewRoute) { currentRoute = next; },
    changeApproval(patch: Partial<typeof approval>) { approval = { ...approval, ...patch }; },
    counts: () => ({ opened, disposed }),
  };
}

test("composition gate binds default-enabled setting, live owner and verified route", async () => {
  const env = fixture();
  assert.deepEqual(env.bound.readGate(owner), {
    enabled: true, currentRoute: route,
    verified: { route, confinement: "frozen-input-only/no-writes" },
  });
  const controller = new AbortController();
  assert.deepEqual(env.bound.readFrozenSnapshot(request(), owner)?.materials, snapshot.materials);
  const session = await env.bound.transport.openVerifiedSession(route, controller.signal, owner);
  assert.equal(session?.sessionId, "reviewer-session");
  assert.deepEqual(env.counts(), { opened: 1, disposed: 0 });
});

test("opening a Codex slot defers its refresh to the native fork while Grok refreshes before open", async () => {
  let refreshes = 0;
  const env = fixture(async () => { refreshes++; return false; });
  const signal = new AbortController().signal;
  assert.ok(await env.bound.transport.openVerifiedSession(route, signal, owner));
  assert.equal(refreshes, 0);
  const grok: CloneReviewOwner = { ...owner, target: { ...owner.target, cli: "grok" } };
  const grokRoute = { ...route, cli: "grok" as const };
  env.changeOwner(grok);
  env.changeRoute(grokRoute);
  assert.equal(await env.bound.transport.openVerifiedSession(grokRoute, signal, grok), undefined);
  assert.equal(refreshes, 1);
  assert.equal(env.counts().opened, 1);
});

test("checks the issued snapshot ID, approved content and route without admitting source", () => {
  const env = fixture();
  const input = request();
  const frozen = freezeCloneReviewRequest({ ...input, snapshot: env.bound.readFrozenSnapshot(input, owner) });
  assert.ok(frozen);
  assert.ok(env.bound.isCurrent(frozen, owner));
  assert.equal(frozen.snapshot.id, snapshot.id);
  env.changeApproval({ snapshot: { ...snapshot, id: "replacement-version" } });
  assert.equal(env.bound.isCurrent(frozen, owner), false);
  env.changeApproval({ snapshot: { ...snapshot, materials: snapshot.materials.map((material) => ({
    ...material, evidence: [{ id: "test", kind: "test", text: "Changed fixture result" }],
  })) } });
  assert.equal(env.bound.isCurrent(frozen, owner), false);
  env.changeApproval({ route: { ...route, model: "wrong-model" }, snapshot });
  assert.equal(env.bound.readFrozenSnapshot(input, owner), undefined);
  env.changeApproval({ route, parentTaskId: "wrong-parent" });
  assert.equal(env.bound.readFrozenSnapshot(input, owner), undefined);
  env.changeApproval({ parentTaskId: owner.taskId });
  assert.equal(env.bound.readFrozenSnapshot({ ...input, events: [{ ...event, attemptId: "new-attempt" }] }, owner), undefined);
  env.changeApproval({ snapshot: { ...snapshot, materials: snapshot.materials.map((material) => ({
    ...material, evidence: [{ id: "source", kind: "source", text: "Unapproved source" }],
  })) } });
  assert.equal(env.bound.readFrozenSnapshot(input, owner), undefined);
});

test("disabled, unsupported, mismatched and stale production gates fail closed", async () => {
  const disabled = fixture();
  const controller = new AbortController();
  disabled.disable();
  assert.deepEqual(disabled.bound.readGate(owner), { enabled: false });
  assert.equal(await disabled.bound.transport.openVerifiedSession(route, controller.signal, owner), undefined);

  const env = fixture();
  const unsupportedOwner: CloneReviewOwner = { taskId: "other", target: { tabId: "other-tab", cli: "claude", sessionId: "other" } };
  assert.deepEqual(env.bound.readGate(unsupportedOwner), { enabled: true, unavailable: "unverified-cli" });
  env.changeOwner(unsupportedOwner);
  assert.deepEqual(env.bound.readGate(owner), { enabled: true, unavailable: "unverified-route" });
  env.changeOwner(owner);
  env.changeRoute({ ...route, model: "changed" });
  assert.equal(env.bound.readGate(owner).verified?.route.model, "changed");
  assert.equal(await env.bound.transport.openVerifiedSession(route, controller.signal, owner), undefined);
  assert.deepEqual(env.counts(), { opened: 0, disposed: 0 });
});

test("a route change while opening disposes the late session", async () => {
  const env = fixture();
  let resolve!: (session: Awaited<ReturnType<LoopPlusOrchestrationCloneReview["transport"]["openVerifiedSession"]>>) => void;
  const opening = new Promise<Awaited<ReturnType<LoopPlusOrchestrationCloneReview["transport"]["openVerifiedSession"]>>>((done) => {
    resolve = done;
  });
  let disposed = false;
  env.setOpenSession(async () => opening);
  const controller = new AbortController();
  const pending = env.bound.transport.openVerifiedSession(route, controller.signal, owner);
  await new Promise<void>((resolve) => setImmediate(resolve));
  env.changeRoute({ ...route, configId: "fixture-config-changed" });
  resolve({
    sessionId: "late-reviewer", route, confinement: "frozen-input-only/no-writes", lifecycle: "fresh-ephemeral",
    approvals: "never", dispose() { disposed = true; },
    async *finalResponse() { yield Buffer.from("[]"); },
  });
  assert.equal(await pending, undefined);
  assert.equal(disposed, true);
});


test("a triggered batch keeps its preference through receipt verification while new batches use the disabled gate", async () => {
  const env = fixture();
  const batchOwner: CloneReviewOwner = { ...owner, reviewEnabledAtTrigger: true };
  const input = request();
  const frozen = freezeCloneReviewRequest({ ...input, snapshot: env.bound.readFrozenSnapshot(input, batchOwner) });
  assert.ok(frozen);
  env.disable();
  assert.equal(env.bound.readGate(owner).enabled, false);
  assert.equal(env.bound.readGate(batchOwner).enabled, true);
  assert.equal(env.bound.isCurrent(frozen, batchOwner), true);
  const session = await env.bound.transport.openVerifiedSession(route, input.signal, batchOwner);
  assert.equal(session?.sessionId, "reviewer-session");
  assert.equal(env.bound.isCurrent(frozen, batchOwner), true);
  env.changeRoute({ ...route, model: "changed-model" });
  assert.equal(env.bound.isCurrent(frozen, batchOwner), false);
  session?.dispose();
});
