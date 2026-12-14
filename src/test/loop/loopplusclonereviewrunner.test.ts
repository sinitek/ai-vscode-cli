import * as assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { CLI_LIST } from "../../cli/types";
import { CloneReviewDiagnostics, type ReviewDiagnosticSink } from "../../extensionHost/loopplusclonereviewdiagnostics";
import { CLONE_REVIEW_OUTPUT_MAX_BYTES, CLONE_REVIEW_READY_TIMEOUT_MS, CLONE_REVIEW_TIME_MAX_MS, supportsLoopPlusCloneReview,
  type CloneReviewRequest, type CloneReviewRoute } from "../../loopplusclonereview";
import {
  LoopPlusCloneReviewRunner, type CloneReviewResult, type CloneReviewTabRun, type VerifiedCloneReviewSession,
} from "../../extensionHost/loopplusclonereviewrunner";

function input(count = 1, controller = new AbortController()): CloneReviewRequest {
  const events = Array.from({ length: count }, (_, index) => ({ eventId: `e${index}`, subtaskId: `t${index}`, attemptId: "a1" }));
  return {
    parentTaskId: "parent", reviewRunId: "run", expiresAt: Date.now() + 10_000,
    route: { cli: "codex", model: "model", thinking: "high", configId: "1".repeat(64), mainSessionId: "main" },
    events,
    snapshot: { id: "snapshot", materials: events.map((event) => ({ event, criteria: [{ id: "c", text: "Check" }],
      evidence: [{ id: "log", kind: "test", text: `Reviewer material ${event.eventId}` }] })) },
    signal: controller.signal,
  };
}

function receivePrompt(prompt: string) {
  const { materials, ...identity } = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)) as {
    parentTaskId: string; reviewRunId: string; snapshotId: string;
    materials: NonNullable<CloneReviewRequest["snapshot"]>["materials"];
  };
  return materials.map(({ event }) => ({ ...identity, ...event, verdict: "pass",
    checks: [{ criterionId: "c", verdict: "pass", evidenceIds: ["log"] }] }));
}

function session(route: CloneReviewRoute, sessionId: string, overrides: Partial<VerifiedCloneReviewSession> = {}): VerifiedCloneReviewSession {
  return { route, sessionId, confinement: "frozen-input-only/no-writes", lifecycle: "fresh-ephemeral", approvals: "never",
    async *finalResponse(prompt) { yield Buffer.from(JSON.stringify(receivePrompt(prompt))); }, dispose() {}, ...overrides };
}

function findings(result: CloneReviewResult) {
  assert.equal(result.kind, "reviewed");
  return result.findings;
}

test("unproven CLI or route and missing snapshot are denied before transferring material", async () => {
  let opened = 0;
  let prompted = 0;
  let disposed = 0;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
    onReviewerStarted() { assert.fail("未开始验收的会话不能创建标签"); },
    transport: { async openVerifiedSession(route) {
      opened++;
      return session(route, "independent", { route: { ...route, thinking: "off" }, dispose() { disposed++; },
        async *finalResponse() { prompted++; } });
    } },
  });
  assert.deepEqual(CLI_LIST.filter(supportsLoopPlusCloneReview), ["codex", "grok", "pi"]);
  for (const cli of CLI_LIST.filter((candidate) => !supportsLoopPlusCloneReview(candidate))) {
    assert.deepEqual(await runner.run({ ...input(), route: { ...input().route, cli } }),
      { kind: "unsupported", cli, reason: "unverified-cli" });
  }
  assert.deepEqual(await runner.run({ ...input(), snapshot: undefined }), { kind: "fallback", reason: "missing-snapshot" });
  assert.equal(opened, 0);
  assert.deepEqual(await new LoopPlusCloneReviewRunner({ isCurrent: () => true }).run(input()),
    { kind: "unsupported", cli: "codex", reason: "unverified-route" });
  assert.deepEqual(await runner.run(input()), { kind: "unsupported", cli: "codex", reason: "unverified-route" });
  assert.equal(prompted, 0);
  assert.equal(disposed, 1);
});

test("rejects a shared main session or mismatched config, model, or confinement before sending material", async () => {
  for (const mismatch of ["sessionId", "config", "model", "confinement", "lifecycle", "approvals"]) {
    let prompted = false;
    const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
      transport: { async openVerifiedSession(route) {
        return { ...session({ ...route, configId: mismatch === "config" ? "2".repeat(64) : route.configId,
          model: mismatch === "model" ? "other" : route.model }, mismatch === "sessionId" ? route.mainSessionId : "independent",
        { async *finalResponse() { prompted = true; } }), ...(mismatch === "confinement" || mismatch === "lifecycle"
          || mismatch === "approvals" ? { [mismatch]: undefined } : {}) };
      } },
    });
    assert.equal((await runner.run(input())).kind, "unsupported", mismatch);
    assert.equal(prompted, false, mismatch);
  }
});

test("balances up to nine events across three sessions and returns FIFO findings after reverse completion", async () => {
  for (const count of [1, 2, 3, 4, 9]) {
    let opened = 0;
    let disposed = 0;
    const releases: (() => void)[] = [];
    const received: string[][] = [];
    const finished: string[] = [];
    const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
      transport: { async openVerifiedSession(route) {
        return session(route, `reviewer-${++opened}`, { dispose() { disposed++; }, async *finalResponse(prompt) {
          assert.match(prompt, /Loop\+ 并行验收/u);
          const receipts = receivePrompt(prompt);
          received.push(receipts.map(({ eventId }) => eventId));
          await new Promise<void>((resolve) => { releases.push(resolve); });
          finished.push(receipts[0].eventId);
          yield Buffer.from(JSON.stringify(receipts));
        } });
      } },
    });
    const request = input(count);
    const eventIds = request.events.map(({ eventId }) => eventId);
    const run = runner.run(request);
    await setImmediate();
    assert.equal(opened, Math.min(count, 3));
    assert.deepEqual(received.flat(), eventIds);
    assert.ok(received.every(group => group.length >= 1 && group.length <= 3));
    for (const release of releases.reverse()) {
      release();
      await setImmediate();
    }
    const results = findings(await run);
    assert.equal(disposed, opened);
    assert.deepEqual(finished, received.map(group => group[0]).reverse());
    assert.deepEqual(results.map(({ eventId, subtaskId, attemptId }) => ({ eventId, subtaskId, attemptId })), request.events);
    assert.deepEqual(results.map(({ sessionId }) => sessionId), received.flatMap((group, index) => group.map(() => `reviewer-${index + 1}`)));
    assert.ok(results.every(({ verdict, checks, parentTaskId, reviewRunId, snapshotId }) => verdict === "pass"
      && checks[0].evidenceIds[0] === "log" && parentTaskId === "parent"
      && reviewRunId === "run" && snapshotId === "snapshot"));
  }
});

test("finishes batch startup after every slot starts or fails while valid reviewers are still working", async () => {
  let finishOpening!: () => void;
  let sendReceipt!: () => void;
  let finishStartup!: () => void;
  const lastOpening = new Promise<void>(resolve => { finishOpening = resolve; });
  const receipt = new Promise<void>(resolve => { sendReceipt = resolve; });
  const startup = new Promise<void>(resolve => { finishStartup = resolve; });
  let opened = 0;
  let startupCount = 0;
  const runner = new LoopPlusCloneReviewRunner({
    isCurrent: () => true,
    onStartupComplete: () => { startupCount++; finishStartup(); },
    transport: { async openVerifiedSession(route) {
      const slot = ++opened;
      if (slot === 2) return undefined;
      if (slot === 3) await lastOpening;
      return session(route, `reviewer-${slot}`, { async *finalResponse(prompt) {
        await receipt;
        yield Buffer.from(JSON.stringify(receivePrompt(prompt)));
      } });
    } },
  });
  const run = runner.run(input(3));
  await setImmediate();
  assert.equal(opened, 3);
  assert.equal(startupCount, 0);
  finishOpening();
  await startup;
  assert.equal(startupCount, 1);
  sendReceipt();
  const result = findings(await run);
  assert.deepEqual(result.map(row => row.sessionId), ["reviewer-1", undefined, "reviewer-3"]);
  assert.equal(startupCount, 1);
});

test("reviewer transport keeps its full assigned prompt while tab metadata omits it", async () => {
  const started: CloneReviewTabRun[] = [];
  const sentPrompts = new Map<string, string>();
  let index = 0;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
    onReviewerStarted(run) { started.push(run); },
    transport: { async openVerifiedSession(route) {
      const sessionId = `reviewer-${++index}`;
      return session(route, sessionId, { async *finalResponse(prompt) {
        sentPrompts.set(sessionId, prompt);
        yield Buffer.from(JSON.stringify(receivePrompt(prompt)));
      } });
    } },
  });

  assert.equal((await runner.run(input(4))).kind, "reviewed");
  assert.equal(started.length, 3);
  for (const reviewer of started) {
    const sentPrompt = sentPrompts.get(reviewer.sessionId)!;
    for (const event of reviewer.events) assert.ok(sentPrompt.includes(`Reviewer material ${event.eventId}`));
    assert.equal("initialPrompt" in reviewer, false);
    assert.deepEqual(Object.keys(reviewer).sort(), ["events", "route", "sessionId", "stop", "taskId"]);
    for (const event of reviewer.events) assert.ok(sentPrompt.includes(`"eventId":"${event.eventId}"`));
    for (const other of started.filter(item => item.sessionId !== reviewer.sessionId).flatMap(item => item.events)) {
      assert.ok(!sentPrompt.includes(`"eventId":"${other.eventId}"`));
      assert.ok(!sentPrompt.includes(`Reviewer material ${other.eventId}`));
    }
  }
  assert.equal(sentPrompts.size, 3);
});

test("rejects a ten-event clone request before opening any session", async () => {
  let opened = 0;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
    transport: { async openVerifiedSession(route) { opened++; return session(route, "reviewer"); } },
  });
  assert.deepEqual(await runner.run(input(10)), { kind: "fallback", reason: "invalid-request" });
  assert.equal(opened, 0);
});

test("reviewer tabs follow individual native sessions through stop, failure and completion", async () => {
  for (const cli of ["codex", "grok", "pi"] as const) {
    const tabs: CloneReviewTabRun[] = [];
    const closed: string[] = [];
    const checked: string[] = [];
    const disposed: string[] = [];
    let release!: () => void;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    const request = input(4);
    let opened = 0;
    const runner = new LoopPlusCloneReviewRunner({
      isCurrent: () => true,
      onReviewerStarted(review) {
        tabs.push(review);
        return {
          checkingReceipt: event => checked.push(review.sessionId + "/" + event.eventId),
          close: status => closed.push(review.sessionId + "/" + status),
        };
      },
      transport: { async openVerifiedSession(route) {
        const id = "fork-" + ++opened;
        return session(route, id, {
          dispose() { disposed.push(id); },
          async *finalResponse(prompt, _signal, _count, slot) {
            await waiting;
            if (id === "fork-2") throw new Error("review provider failed");
            for (const event of request.events.filter(event => slot!.eventIds.includes(event.eventId))) {
              slot!.onCheckingReceipt?.(event);
            }
            yield Buffer.from(JSON.stringify(receivePrompt(prompt)));
          },
        });
      } },
    });
    const run = runner.run({ ...request, route: { ...request.route, cli } });
    await setImmediate();
    assert.deepEqual(tabs.map(tab => [tab.route.cli, tab.sessionId, tab.events.map(event => event.subtaskId)]),
      [[cli, "fork-1", ["t0", "t1"]], [cli, "fork-2", ["t2"]], [cli, "fork-3", ["t3"]]]);
    tabs[0].stop();
    tabs[0].stop();
    assert.deepEqual(closed, ["fork-1/stopped"]);
    assert.deepEqual(disposed, ["fork-1"]);
    release();
    const rows = findings(await run);
    assert.deepEqual(rows.map(row => row.reason ?? row.verdict), ["cancelled", "cancelled", "failed", "pass"]);
    assert.deepEqual(checked, ["fork-3/e3"]);
    assert.deepEqual(closed.sort(), ["fork-1/stopped", "fork-2/error", "fork-3/end"]);
    assert.deepEqual(disposed.sort(), ["fork-1", "fork-2", "fork-3"]);
  }
});

test("isolates missing or cross-assigned receipts from a successful reviewer", async () => {
  let opened = 0;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
    transport: { async openVerifiedSession(route) {
      const index = opened++;
      return session(route, `reviewer-${index}`, { async *finalResponse(prompt) {
        const receipts = receivePrompt(prompt);
        yield Buffer.from(JSON.stringify(index === 0 ? [] : index === 1
          ? [{ ...receipts[0], eventId: "e2", subtaskId: "t2" }] : receipts));
      } });
    } },
  });
  const results = findings(await runner.run(input(3)));
  assert.deepEqual(results.map(({ eventId, verdict, reason }) => [eventId, verdict, reason]), [
    ["e0", "inconclusive", "invalid-receipt"], ["e1", "inconclusive", "invalid-receipt"], ["e2", "pass", undefined],
  ]);
});

test("rejects duplicate reviewer sessions without discarding a distinct reviewer", async () => {
  let opened = 0;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
    transport: { async openVerifiedSession(route) {
      const index = opened++;
      return session(route, index === 0 ? "first" : "reused");
    } },
  });
  const results = findings(await runner.run(input(3)));
  assert.deepEqual(results.map(({ verdict, reason }) => [verdict, reason]), [
    ["pass", undefined], ["inconclusive", "duplicate"], ["inconclusive", "duplicate"],
  ]);
});

test("fails closed on overflow or failed stream even after a complete-looking receipt", async () => {
  for (const overflow of [false, true]) {
    const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
      transport: { async openVerifiedSession(route) { return session(route, "reviewer", { async *finalResponse(prompt) {
        yield Buffer.from(JSON.stringify(receivePrompt(prompt)));
        if (overflow) { yield Buffer.alloc(CLONE_REVIEW_OUTPUT_MAX_BYTES); }
        else { throw new Error("private process output"); }
      } }); } },
    });
    const [result] = findings(await runner.run(input()));
    assert.equal(result.verdict, "inconclusive");
    assert.equal(result.reason, overflow ? "output-limit" : "failed");
    assert.ok(!JSON.stringify(result).includes("private process output"));
  }
});

test("ignores late responses after cancellation and closes a session that opens after timeout", async () => {
  const reasons: string[] = [];
  const collect: ReviewDiagnosticSink = (_event, fields) => { reasons.push(fields.reason); };
  const controller = new AbortController();
  let release = () => {};
  let disposed = 0;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true, diagnostics: new CloneReviewDiagnostics(collect),
    transport: { async openVerifiedSession(route) { return session(route, "reviewer", { dispose() { disposed++; },
      async *finalResponse(prompt) { await wait; yield Buffer.from(JSON.stringify(receivePrompt(prompt))); } }); } },
  });
  const pending = runner.run(input(1, controller));
  await setImmediate();
  controller.abort();
  assert.equal(findings(await pending)[0].reason, "cancelled");
  release();
  assert.equal(disposed, 1);

  let releaseOpen = () => {};
  const opening = new Promise<void>((resolve) => { releaseOpen = resolve; });
  const timedRunner = new LoopPlusCloneReviewRunner({ isCurrent: () => true, startupTimeoutMs: 15, diagnostics: new CloneReviewDiagnostics(collect),
    transport: { async openVerifiedSession(route) { await opening; return session(route, "late", { dispose() { disposed++; } }); } },
  });
  assert.equal(findings(await timedRunner.run(input()))[0].reason, "timeout");
  releaseOpen();
  await setImmediate();
  assert.equal(disposed, 2);
  assert.deepEqual(reasons.sort(), ["cancelled", "late", "opening", "opening", "reviewer-started", "timeout"]);
});

test("explicit stale during fork disposes even sessions that finish opening after fallback", async () => {
  let markStale!: () => void;
  let release!: () => void;
  const opening = new Promise<void>(resolve => { release = resolve; });
  let opened = 0;
  let disposed = 0;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true, transport: {
    async openVerifiedSession(route, _signal, report) {
      const id = ++opened;
      markStale = () => report?.("stale");
      await opening;
      return session(route, `reviewer-${id}`, { dispose() { disposed++; } });
    },
  } });
  const pending = runner.run({ ...input(3), expiresAt: null });
  await setImmediate();
  assert.equal(opened, 3);
  markStale();
  assert.deepEqual(await pending, { kind: "fallback", reason: "stale" });
  release();
  await setImmediate();
  assert.equal(disposed, 3);
});

test("revoking the shared material grant cancels reviewers still checking it before sending", async () => {
  let release!: () => void;
  const remaining = new Promise<void>(resolve => { release = resolve; });
  let opened = 0;
  let disposed = 0;
  let sent = 0;
  const runner = new LoopPlusCloneReviewRunner({
    isCurrent: () => true,
    async beforeSend(_request, _report, eventIds) {
      if (eventIds[0] === "e0") { await setImmediate(); return false; }
      await remaining;
      return true;
    },
    transport: { async openVerifiedSession(route) {
      return session(route, `reviewer-${++opened}`, { dispose() { disposed++; }, async *finalResponse() { sent++; } });
    } },
  });
  try {
    assert.deepEqual(await runner.run(input(3)), { kind: "fallback", reason: "stale" });
    assert.equal(opened, 3);
    assert.equal(disposed, 3);
  } finally { release(); }
  await setImmediate();
  assert.equal(sent, 0);
});

test("diagnostic receivers cannot change review results or retain private input and error text", async () => {
  for (const mode of ["verified", "invalid-receipt", "duplicate", "startup-failed", "failed"] as const) {
    const records: Parameters<ReviewDiagnosticSink>[] = [];
    const diagnostics = new CloneReviewDiagnostics((...record) => {
      records.push(record);
      if (record[1].slot === 1) throw new Error("PRIVATE_SENTINEL_sink");
      if (record[1].slot === 2) return Promise.reject(new Error("PRIVATE_SENTINEL_rejection"));
      return new Promise<void>(() => {});
    }, "PRIVATE_SENTINEL_parent");
    let index = 0;
    const runner = new LoopPlusCloneReviewRunner({ diagnostics, isCurrent: () => true, transport: {
      async openVerifiedSession(route) {
        if (mode === "startup-failed") throw new Error("PRIVATE_SENTINEL_stderr");
        return session(route, `PRIVATE_SENTINEL_session_${++index}`, { async *finalResponse(prompt) {
          if (mode === "failed") throw new Error("/PRIVATE_SENTINEL/path");
          const receipt = receivePrompt(prompt);
          yield Buffer.from(mode === "invalid-receipt" ? "PRIVATE_SENTINEL_receipt" : JSON.stringify(
            mode === "duplicate" ? receipt.concat(receipt) : receipt));
        } });
      },
    } });
    const result = await runner.run({ ...input(3), parentTaskId: "PRIVATE_SENTINEL_parent" });
    await setImmediate();
    if (mode === "startup-failed") assert.equal(result.kind, "unsupported");
    else assert.deepEqual(findings(result).map(({ verdict }) => verdict), Array(3).fill(mode === "verified" ? "pass" : "inconclusive"));
    const expectedReasons = mode === "startup-failed"
      ? ["opening", "opening", "opening", mode, mode, mode]
      : ["opening", "opening", "opening", "reviewer-started", "reviewer-started", "reviewer-started", mode, mode, mode];
    if (mode === "invalid-receipt" || mode === "duplicate") {
      expectedReasons.splice(6, 0, ...Array(3).fill(mode === "duplicate" ? "receipt-count" : "receipt-json"));
    }
    assert.deepEqual(records.map(([, fields]) => fields.reason), expectedReasons);
    assert.doesNotMatch(JSON.stringify(records), /PRIVATE_SENTINEL|Frozen result|"configId"/u);
    assert.equal(new Set(records.map(([, fields]) => fields.batch)).size, 1);
    for (const [stage, fields] of records) {
      const hasSlotSize = fields.reason === "reviewer-started" || stage.endsWith("-receipt");
      assert.equal(fields.slotItems, hasSlotSize ? 1 : undefined);
      assert.deepEqual(Object.keys(fields).sort(), ["batch", "count", "elapsedMs", "reason", "slot", ...(hasSlotSize ? ["slotItems"] : []), "taskRef"]);
      assert.match(fields.taskRef!, /^[\da-f]{16}$/u);
      assert.equal(fields.count, 3);
      assert.ok(Number.isSafeInteger(fields.elapsedMs) && fields.elapsedMs >= 0);
    }
  }
});

test("binding and material diagnostics retain distinct sanitized reasons", async () => {
  const records: Parameters<ReviewDiagnosticSink>[] = [];
  const diagnostics = new CloneReviewDiagnostics((...record) => { records.push(record); });
  diagnostics.record("binding", "binding-expired", 3);
  diagnostics.record("binding", "binding-refresh-failed", 3);
  diagnostics.record("binding", "identity-changed", 3);
  diagnostics.record("binding", "identity-changed", 3);
  diagnostics.record("freeze", "material-missing", 3);
  diagnostics.record("start", "reviewer-started", 3, 1);
  diagnostics.record("panel", "activity-active", 3);
  await setImmediate();

  assert.deepEqual(records.map(([event, fields]) => [event, fields.reason]), [
    ["loop-plus-clone-review-binding", "binding-expired"],
    ["loop-plus-clone-review-binding", "binding-refresh-failed"],
    ["loop-plus-clone-review-binding", "identity-changed"],
    ["loop-plus-clone-review-freeze", "material-missing"],
    ["loop-plus-clone-review-start", "reviewer-started"],
    ["loop-plus-clone-review-panel", "activity-active"],
  ]);
  assert.doesNotMatch(JSON.stringify(records), /configId|apiKey|sessionId|prompt/u);
});

test("receipt diagnostics identify frozen evidence gaps separately from a correctable citation", async () => {
  const records: Parameters<ReviewDiagnosticSink>[] = [];
  const diagnostics = new CloneReviewDiagnostics((...record) => { records.push(record); });
  diagnostics.record("receipt", "receipt-evidence", 1, 1, 1, undefined, { eventId: "private-event", repairAttempt: 0,
    evidenceGaps: ["reported-source-unavailable-2", "private/name.ts", "delivery-report-content-unavailable"] });
  diagnostics.record("receipt", "receipt-fields", 1, 1, 1, undefined, { eventId: "private-event", repairAttempt: 0,
    field: "evidenceScope", fieldProblem: "invalid-reference" });
  await setImmediate();
  const [, gap] = records[0], [, field] = records[1];
  assert.deepEqual(gap.receiptEvidenceGaps, ["reported-source-unavailable-2", "delivery-report-content-unavailable"]);
  assert.equal(field.receiptFieldProblem, "invalid-reference");
  assert.equal(field.eventRef, gap.eventRef);
  assert.doesNotMatch(JSON.stringify(records), /private/u);
});

test("provider failure diagnostics reach the logged reviewer slot without response data", async () => {
  const records: Parameters<ReviewDiagnosticSink>[] = [];
  const diagnostics = new CloneReviewDiagnostics((...record) => { records.push(record); }, "parent");
  const runner = new LoopPlusCloneReviewRunner({ diagnostics, isCurrent: () => true, transport: {
    async openVerifiedSession(route, _signal, report) {
      report?.("provider-json-invalid", undefined, {
        protocol: "responses", phase: "parse", field: "response.body",
        expected: "valid JSON", actual: "PRIVATE_SENTINEL_RESPONSE", providerCall: 1,
      });
      return session(route, "reviewer", { async *finalResponse() { throw new Error("PRIVATE_SENTINEL_EXCEPTION"); } });
    },
  } });

  const result = await runner.run(input());
  await setImmediate();

  assert.equal(findings(result)[0].verdict, "inconclusive");
  assert.ok(records.some(([event, fields]) => event === "loop-plus-clone-review-transport"
    && fields.reason === "provider-json-invalid" && fields.slot === 1 && fields.slotItems === 1
    && fields.providerDiagnostic?.providerCall === 1 && fields.providerDiagnostic?.field === "response.body"
    && fields.providerDiagnostic?.actual === "redacted"), JSON.stringify(records));
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE_SENTINEL/u);
});

test("provider diagnostics retain safe structural findings and redact free text", async () => {
  const records: Parameters<ReviewDiagnosticSink>[] = [];
  const diagnostics = new CloneReviewDiagnostics((...record) => { records.push(record); }, "parent");
  diagnostics.record("transport", "provider-message-phase-invalid", 1, 1, 1, undefined, {
    protocol: "responses", phase: "validate", field: "response.output[type=message].phase",
    expected: "commentary followed by final answer", actual: "invalid phase sequence", messageCount: 2,
    messagePhases: { commentary: 0, final_answer: 2, unmarked: 0, other: 0 }, providerCall: 1,
  });
  diagnostics.record("transport", "provider-content-invalid", 1, 1, 1, undefined, {
    protocol: "messages", phase: "validate", field: "response.content[].type",
    expected: "thinking, redacted_thinking or text", actual: "unsupported content type",
    contentPartCount: 1, contentPartTypes: ["other:1"], providerCall: 2,
  });
  diagnostics.record("transport", "provider-incomplete", 1, 1, 1, undefined, {
    protocol: "messages", phase: "validate", field: "response.stop_reason", expected: "end_turn",
    actual: "max_tokens", providerCall: 3,
  });
  diagnostics.record("transport", "provider-json-invalid", 1, 1, 1, undefined, {
    protocol: "responses", phase: "parse", field: "response.body", expected: "valid JSON",
    actual: "PRIVATE_SENTINEL_RESPONSE", providerCall: 4,
  });
  diagnostics.record("transport", "provider-bad-request", 1, 1, 1, undefined, {
    protocol: "responses-sse", phase: "stream", field: "event.type", expected: "response.completed", actual: "error",
    errorBodyState: "parsed", providerErrorType: "invalid_request_error", providerErrorCode: "unsupported_parameter",
    providerErrorParam: "service_tier", errorOrigin: "loopPlusReviewProvider.js:487", providerCall: 5,
  });
  await setImmediate();

  assert.equal(records.length, 5);
  assert.equal(records[0][1].providerDiagnostic?.expected, "commentary followed by final answer");
  assert.equal(records[0][1].providerDiagnostic?.actual, "invalid phase sequence");
  assert.deepEqual(records[0][1].providerDiagnostic?.messagePhases,
    { commentary: 0, final_answer: 2, unmarked: 0, other: 0 });
  assert.equal(records[1][1].providerDiagnostic?.actual, "unsupported content type");
  assert.equal(records[2][1].providerDiagnostic?.actual, "max_tokens");
  assert.equal(records[3][1].providerDiagnostic?.actual, "redacted");
  assert.equal(records[4][1].providerDiagnostic?.providerErrorType, "invalid_request_error");
  assert.equal(records[4][1].providerDiagnostic?.providerErrorCode, "unsupported_parameter");
  assert.equal(records[4][1].providerDiagnostic?.providerErrorParam, "service_tier");
  assert.equal(records[4][1].providerDiagnostic?.errorOrigin, "loopPlusReviewProvider.js:487");
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE_SENTINEL/u);
});

test("cannot adopt expired or superseded runs, and duplicate admission invalidates an in-flight run", async () => {
  let current = true;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => current,
    transport: { async openVerifiedSession(route) { return session(route, "reviewer", { async *finalResponse(prompt, _signal, _count, slot) {
      current = false;
      assert.equal(slot?.current(), false);
      current = true;
      yield Buffer.from(JSON.stringify(receivePrompt(prompt)));
    } }); } },
  });
  assert.deepEqual(await runner.run({ ...input(), expiresAt: Date.now() - 1 }), { kind: "fallback", reason: "stale" });
  assert.deepEqual(await runner.run(input()), { kind: "fallback", reason: "stale" });
  const duplicateRunner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
    transport: { async openVerifiedSession(route) { return session(route, "reviewer"); } },
  });
  const request = input();
  const pending = duplicateRunner.run(request);
  assert.deepEqual(await duplicateRunner.run(request), { kind: "fallback", reason: "duplicate" });
  assert.equal(findings(await pending)[0].reason, "duplicate");
});

test("requires readiness within five minutes before transferring any review material", async t => {
  Reflect.apply(t.mock.timers.enable, t.mock.timers, [{ apis: ["setTimeout"] }]);
  let release!: () => void;
  const opening = new Promise<void>(resolve => { release = resolve; });
  let startupSignal!: AbortSignal;
  let prompted = false;
  let disposed = false;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true, transport: {
    async openVerifiedSession(route, signal) {
      startupSignal = signal;
      await opening;
      return session(route, "late", { dispose() { disposed = true; }, async *finalResponse() { prompted = true; } });
    },
  } });
  const pending = runner.run({ ...input(), expiresAt: null });
  t.mock.timers.tick(CLONE_REVIEW_READY_TIMEOUT_MS - 1);
  assert.equal(startupSignal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(findings(await pending)[0].reason, "timeout");
  assert.equal(startupSignal.reason, "clone-review-ready-timeout");
  release();
  await setImmediate();
  assert.equal(disposed, true);
  assert.equal(prompted, false);
});

test("clears the readiness timer and grants a full sixty minutes after readiness", async t => {
  Reflect.apply(t.mock.timers.enable, t.mock.timers, [{ apis: ["setTimeout"] }]);
  let ready!: () => void;
  let complete!: () => void;
  const opening = new Promise<void>(resolve => { ready = resolve; });
  const review = new Promise<void>(resolve => { complete = resolve; });
  let reviewSignal!: AbortSignal;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true, transport: {
    async openVerifiedSession(route) {
      await opening;
      return session(route, "ready", { async *finalResponse(prompt, signal) {
        reviewSignal = signal;
        await review;
        yield Buffer.from(JSON.stringify(receivePrompt(prompt)));
      } });
    },
  } });
  const pending = runner.run({ ...input(), expiresAt: null });
  t.mock.timers.tick(CLONE_REVIEW_READY_TIMEOUT_MS - 1);
  ready();
  await setImmediate();
  t.mock.timers.tick(CLONE_REVIEW_TIME_MAX_MS - 1);
  assert.equal(reviewSignal.aborted, false);
  complete();
  assert.equal(findings(await pending)[0].verdict, "pass");
});

test("times out a ready reviewer after sixty minutes and retains another reviewer's later valid result", async t => {
  Reflect.apply(t.mock.timers.enable, t.mock.timers, [{ apis: ["setTimeout"] }]);
  let secondReady!: () => void;
  let completeSecond!: () => void;
  const opening = new Promise<void>(resolve => { secondReady = resolve; });
  const review = new Promise<void>(resolve => { completeSecond = resolve; });
  const signals: AbortSignal[] = [];
  const disposed: number[] = [];
  let index = 0;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true, transport: {
    async openVerifiedSession(route, signal) {
      const slot = index++;
      signals[slot] = signal;
      if (slot === 1) await opening;
      if (slot === 2) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      return session(route, `reviewer-${slot}`, { dispose() { disposed.push(slot); }, async *finalResponse(prompt) {
        await review;
        yield Buffer.from(JSON.stringify(receivePrompt(prompt)));
      } });
    },
  } });
  const pending = runner.run({ ...input(3), expiresAt: null });
  await setImmediate();
  t.mock.timers.tick(4 * 60_000);
  secondReady();
  await setImmediate();
  t.mock.timers.tick(CLONE_REVIEW_TIME_MAX_MS - 4 * 60_000);
  assert.equal(signals[0].reason, "clone-review-review-timeout");
  assert.equal(signals[1].aborted, false);
  assert.equal(signals[2].reason, "clone-review-ready-timeout");
  t.mock.timers.tick(60_000);
  completeSecond();
  const results = findings(await pending);
  assert.deepEqual(results.map(row => row.reason ?? row.verdict), ["timeout", "pass", "timeout"]);
  await setImmediate();
  assert.deepEqual(disposed.sort(), [0, 1, 2]);
});

test("waiting for a shared reviewer seat preserves the complete startup timeout", async t => {
  Reflect.apply(t.mock.timers.enable, t.mock.timers, [{ apis: ["setTimeout"] }]);
  let grant!: (release: () => void) => void;
  let released = 0;
  let startupSignal: AbortSignal | undefined;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
    acquireSlot: () => new Promise(resolve => { grant = resolve; }),
    transport: { async openVerifiedSession(_route, signal) {
      startupSignal = signal;
      return new Promise(() => {});
    } },
  });
  const pending = runner.run({ ...input(), expiresAt: null });
  t.mock.timers.tick(CLONE_REVIEW_READY_TIMEOUT_MS + 1);
  assert.equal(startupSignal, undefined);
  grant(() => { released++; });
  await Promise.resolve();
  assert.equal(startupSignal!.aborted, false);
  t.mock.timers.tick(CLONE_REVIEW_READY_TIMEOUT_MS - 1);
  assert.equal(startupSignal!.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(findings(await pending)[0].reason, "timeout");
  assert.equal(released, 1);
});
