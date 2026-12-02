import * as assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { CLI_LIST } from "../../cli/types";
import { CloneReviewDiagnostics, type ReviewDiagnosticSink } from "../../extensionHost/loopplusclonereviewdiagnostics";
import { CLONE_REVIEW_OUTPUT_MAX_BYTES, type CloneReviewRequest, type CloneReviewRoute } from "../../loopplusclonereview";
import {
  LoopPlusCloneReviewRunner, type CloneReviewResult, type VerifiedCloneReviewSession,
} from "../../extensionHost/loopplusclonereviewrunner";

function input(count = 1, controller = new AbortController()): CloneReviewRequest {
  const events = Array.from({ length: count }, (_, index) => ({ eventId: `e${index}`, subtaskId: `t${index}`, attemptId: "a1" }));
  return {
    parentTaskId: "parent", reviewRunId: "run", expiresAt: Date.now() + 10_000,
    route: { cli: "codex", model: "model", thinking: "high", configDigest: "1".repeat(64), mainSessionId: "main" },
    events,
    snapshot: { id: "snapshot", materials: events.map((event) => ({ event, criteria: [{ id: "c", text: "Check" }],
      evidence: [{ id: "log", kind: "test", text: "Frozen result" }] })) },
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
    transport: { async openVerifiedSession(route) {
      opened++;
      return session(route, "independent", { route: { ...route, thinking: "off" }, dispose() { disposed++; },
        async *finalResponse() { prompted++; } });
    } },
  });
  for (const cli of CLI_LIST.filter((candidate) => candidate !== "codex" && candidate !== "grok")) {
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
        return { ...session({ ...route, configDigest: mismatch === "config" ? "2".repeat(64) : route.configDigest,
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

test("rejects a ten-event clone request before opening any session", async () => {
  let opened = 0;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
    transport: { async openVerifiedSession(route) { opened++; return session(route, "reviewer"); } },
  });
  assert.deepEqual(await runner.run(input(10)), { kind: "fallback", reason: "invalid-request" });
  assert.equal(opened, 0);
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
  const timedRunner = new LoopPlusCloneReviewRunner({ isCurrent: () => true, timeoutMs: 15, diagnostics: new CloneReviewDiagnostics(collect),
    transport: { async openVerifiedSession(route) { await opening; return session(route, "late", { dispose() { disposed++; } }); } },
  });
  assert.equal(findings(await timedRunner.run(input()))[0].reason, "timeout");
  releaseOpen();
  await setImmediate();
  assert.equal(disposed, 2);
  assert.deepEqual(reasons.sort(), ["cancelled", "late", "opening", "opening", "reviewer-started", "timeout"]);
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
    assert.doesNotMatch(JSON.stringify(records), /PRIVATE_SENTINEL|Frozen result|"configDigest"/u);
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
  assert.doesNotMatch(JSON.stringify(records), /configDigest|apiKey|sessionId|prompt/u);
});

test("cannot adopt expired or superseded runs, and duplicate admission invalidates an in-flight run", async () => {
  let current = true;
  const runner = new LoopPlusCloneReviewRunner({ isCurrent: () => current,
    transport: { async openVerifiedSession(route) { return session(route, "reviewer", { async *finalResponse(prompt) {
      current = false;
      yield Buffer.from(JSON.stringify(receivePrompt(prompt)));
    } }); } },
  });
  assert.deepEqual(await runner.run({ ...input(), expiresAt: Date.now() - 1 }), { kind: "fallback", reason: "stale" });
  assert.equal(findings(await runner.run(input()))[0].reason, "stale");
  const duplicateRunner = new LoopPlusCloneReviewRunner({ isCurrent: () => true,
    transport: { async openVerifiedSession(route) { return session(route, "reviewer"); } },
  });
  const request = input();
  const pending = duplicateRunner.run(request);
  assert.deepEqual(await duplicateRunner.run(request), { kind: "fallback", reason: "duplicate" });
  assert.equal(findings(await pending)[0].reason, "duplicate");
});
