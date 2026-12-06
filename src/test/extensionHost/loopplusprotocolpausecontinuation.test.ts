import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";
import { withLoopPlusAcceptReviews } from "../loopPlusAcceptFixture";
import type { PromptRunInput } from "../../promptRunTypes";
import type { LoopPlusRuntimeFixture } from "./fixtures/loopPlusRuntimeFixture";

installVscodeMock();

const { createLoopPlusRuntimeFixture, waitForLoopPlus } = require("./fixtures/loopPlusRuntimeFixture") as typeof import("./fixtures/loopPlusRuntimeFixture");
const { buildLoopPlusFinishEventId, createLoopPlusScheduler } = require("../../loopPlusScheduler") as typeof import("../../loopPlusScheduler");

const rootPrompt = "SYNTHETIC_ROOT_PROMPT";
const reportBody = "SYNTHETIC_UNACKNOWLEDGED_REPORT_BODY";
const rejectionBody = "SYNTHETIC_REJECTED_DECISION_BODY";

function child(id: string, requiresAcceptance = true) {
  return { id, title: id, prompt: `SYNTHETIC_CHILD_PROMPT ${id}`, progressWeightPercent: 100, writeFiles: [`src/${id}.ts`], taskType: "backend" as const, requiresAcceptance };
}

function queueTurn(fixture: LoopPlusRuntimeFixture, label: string) {
  let turn: { input: PromptRunInput; tabId: string; reply: (value: unknown) => void; cancel: () => void } | undefined;
  fixture.queueMain(async (input, tabId) => {
    const held = fixture.holdMain();
    turn = {
      input, tabId,
      reply: (value) => {
        fixture.publish(input, tabId, { status: "end", content: JSON.stringify(withLoopPlusAcceptReviews(value)) });
        fixture.releaseHeldMain();
      },
      cancel: () => {
        fixture.publish(input, tabId, { status: "stopped", content: "SYNTHETIC_CANCELLED_DECISION_BODY" });
        fixture.releaseHeldMain();
      },
    };
    await held;
  });
  return async () => {
    await waitForLoopPlus(() => Boolean(turn), label);
    return turn!;
  };
}

test("a rejected review correction preserves the frozen batch through same-ID repair", { timeout: 20000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture({ maxConcurrency: 5, decisionSubtaskMax: () => 5 });
  const host = fixture.adapter.host();
  const lifecycleRuns: Promise<unknown>[] = [];
  let taskId = "";
  const task = () => {
    const record = fixture.readTask(taskId);
    assert.ok(record, "the original task must remain readable");
    return record;
  };
  const snapshot = () => createLoopPlusScheduler({ snapshot: task().loopPlus }).snapshot();
  const pendingEvents = () => {
    const { currentReview, reviewQueue, reportQueue, pending } = snapshot();
    return { currentReview, reviewQueue, reportQueue, pending };
  };
  const attempts = () => fixture.attemptCalls.map(({ loopSubtaskId, loopAttemptId }) => [loopSubtaskId, loopAttemptId]);
  const protocolLogs = (event: string) => fixture.logs.filter((item) => item.event === event).map((item) => item.detail);
  try {
    const initial = queueTurn(fixture, "initial dispatch");
    lifecycleRuns.push(fixture.adapter.runEventDriven({ displayPrompt: rootPrompt, modelPrompt: rootPrompt, contextTags: [],
      loopMainModel: "main-model", loopSubtaskModel: "sub-model", loopSubtaskMode: "fullstack", loopSubtaskFullstackModel: "sub-model" },
    { schedulingMode: "event_driven" }, fixture.target));
    const initialTurn = await initial();
    taskId = initialTurn.input.loopTaskId!;
    const originalSession = task().sessionId;
    assert.equal(originalSession, fixture.target.sessionId);
    const childIds = ["anchor", "source", "peer", "late", "report"];
    initialTurn.reply({ status: "dispatch", subtasks: childIds.map((id) => child(id, id !== "report")) });
    await waitForLoopPlus(() => fixture.parkedSubtaskIds().length === childIds.length, "all original attempts parked");
    assert.deepEqual(fixture.attemptCalls.map((call) => call.model), childIds.map(() => "sub-model"));
    const originalAttempts = attempts();
    const finishId = (id: string) => {
      const attemptId = fixture.peekParked(id)?.input.loopAttemptId;
      assert.ok(attemptId);
      return buildLoopPlusFinishEventId(id, attemptId);
    };
    const anchorId = finishId("anchor");
    const frozenIds = [finishId("source"), finishId("peer")];
    const lateId = finishId("late");
    const reportId = finishId("report");

    const anchorReview = queueTurn(fixture, "anchor review holds the consumer while the next two events arrive");
    fixture.finishParked("anchor", { status: "end", content: "SYNTHETIC_DELIVERY_BODY anchor" });
    const anchorTurn = await anchorReview();
    assert.deepEqual(host.getActiveReviewEventIds(taskId), [anchorId]);
    for (const id of ["source", "peer"]) {
      fixture.finishParked(id, { status: "end", content: `SYNTHETIC_DELIVERY_BODY ${id}` });
      await waitForLoopPlus(() => snapshot().reviewQueue.some((event) => event.subtaskId === id), `${id} queued before review`);
    }
    const review = queueTurn(fixture, "frozen review starts");
    anchorTurn.reply({ status: "accept", reviewEventId: anchorId, progressPercent: 20 });
    const reviewTurn = await review();
    assert.deepEqual(protocolLogs("loop-plus-protocol-miss"), [], "the setup acceptance must pass protocol validation");
    const checkFrozenTurn = (turn: typeof reviewTurn) => {
      assert.equal(turn.input.loopTaskId, taskId);
      assert.equal(turn.tabId, fixture.target.tabId);
      assert.equal(task().sessionId, originalSession);
      assert.deepEqual(host.getActiveReviewEventIds(taskId), frozenIds, JSON.stringify({
        currentReview: snapshot().currentReview?.eventId,
        reviewQueue: snapshot().reviewQueue.map((item) => item.eventId),
        missCount: protocolLogs("loop-plus-protocol-miss").length,
        lastMiss: protocolLogs("loop-plus-protocol-miss").at(-1),
      }));
      assert.ok(turn.input.modelPrompt.includes(`\n1. ${frozenIds[0]}\n2. ${frozenIds[1]}\n`));
      assert.match(turn.input.modelPrompt, /reportEventIds=omit when none/u);
    };
    checkFrozenTurn(reviewTurn);
    for (const id of ["late", "report"]) {
      fixture.finishParked(id, { status: "end", content: id === "report" ? reportBody : `SYNTHETIC_DELIVERY_BODY ${id}` });
      await waitForLoopPlus(() => [...snapshot().reviewQueue, ...(snapshot().reportQueue ?? [])]
        .some((event) => event.subtaskId === id), `${id} queued after review froze`);
    }
    const frozenQueues = pendingEvents();
    assert.equal(frozenQueues.currentReview?.eventId, frozenIds[0]);
    assert.deepEqual(frozenQueues.reviewQueue.map((item) => item.eventId), [frozenIds[1], lateId]);
    assert.deepEqual(frozenQueues.reportQueue?.map((item) => item.eventId), [reportId]);
    const accept = () => ({ status: "accept", reviewEventIds: frozenIds, progressPercent: 40,
      reviews: [
        { reviewEventId: frozenIds[0], acceptance: "failed", reason: rejectionBody,
          repairGuidance: "修复来源任务并运行针对性回归。" },
        { reviewEventId: frozenIds[1], acceptance: "passed" },
      ], subtasks: [],
    });
    const badLink = accept();
    badLink.reviews[0].reviewEventId = lateId;
    const expectedMiss = (count: number) => ({ taskId, held: true,
      protocolFailureCount: count, rejectionKind: "validation", reasonCode: "validation.accept.invalid_reviews",
      fieldPath: "accept.reviews[0].reviewEventId",
      dispatchWindow: "closed", attemptState: count === 1 ? "first" : "retry",
    });
    const expectedRecovery = (count: number, result: string, attemptState = count === 1 ? "first" : "retry") => ({
      taskId, attemptState, protocolFailureCount: count, result,
    });
    const correction = queueTurn(fixture, "one bounded correction after a rejected review");
    const userMessages = snapshot().userMessageQueue;
    reviewTurn.reply(badLink);
    const correctionTurn = await correction();
    checkFrozenTurn(correctionTurn);
    assert.equal(fixture.mainCalls.length, 4);
    assert.deepEqual(pendingEvents(), frozenQueues);
    assert.deepEqual(snapshot().userMessageQueue, userMessages);
    assert.deepEqual(attempts(), originalAttempts);
    assert.deepEqual(protocolLogs("loop-plus-protocol-recovery").at(-1), expectedRecovery(1, "continuation_requested"));
    const nextReview = queueTurn(fixture, "the next review begins after the rejected frozen batch is accepted");
    correctionTurn.reply(accept());
    await waitForLoopPlus(() => Boolean(fixture.peekParked("source")), "only the source repair runs");
    const repair = fixture.peekParked("source")!.input;
    assert.ok(repair.loopAttemptId);
    assert.notEqual(repair.loopAttemptId, originalAttempts.find(([id]) => id === "source")?.[1]);
    assert.equal(repair.loopTaskId, taskId);
    assert.equal(repair.model, "sub-model");
    assert.deepEqual(attempts(), [...originalAttempts, ["source", repair.loopAttemptId]]);
    const lateTurn = await nextReview();
    assert.deepEqual(host.getActiveReviewEventIds(taskId), [lateId]);
    assert.deepEqual(snapshot().reportQueue, frozenQueues.reportQueue);
    assert.deepEqual(fixture.createdTaskIds, [taskId]);
    assert.equal(task().sessionId, originalSession);
    const initialMisses = [expectedMiss(1)];
    assert.deepEqual(protocolLogs("loop-plus-protocol-miss"), initialMisses);
    const recoverySequence = [expectedRecovery(1, "continuation_requested"), expectedRecovery(1, "recovered")];
    assert.deepEqual(protocolLogs("loop-plus-protocol-recovery"), recoverySequence);
    const afterSuccess = queueTurn(fixture, "rejection after success starts a fresh diagnostic count");
    lateTurn.reply({
      status: "accept", reviewEventId: lateId, progressPercent: 40, reportEventIds: [reportId],
      reviews: [{ reviewEventId: frozenIds[0], acceptance: "failed", reason: rejectionBody,
        repairGuidance: "修复来源任务并运行针对性回归。" }],
      subtasks: [],
    });
    const stoppedTurn = await afterSuccess();
    assert.equal((protocolLogs("loop-plus-protocol-miss").at(-1) as { protocolFailureCount?: number } | undefined)?.protocolFailureCount, 1);
    assert.deepEqual(protocolLogs("loop-plus-protocol-recovery").at(-1), expectedRecovery(1, "continuation_requested"));
    const mainCallsBeforeStop = fixture.mainCalls.length;
    const missCountBeforeStop = protocolLogs("loop-plus-protocol-miss").length;
    host.stopParent(taskId);
    stoppedTurn.reply(badLink);
    await lifecycleRuns[0];
    assert.ok(fixture.cancelledTabs.includes(stoppedTurn.tabId));
    assert.equal(fixture.mainCalls.length, mainCallsBeforeStop);
    assert.equal(protocolLogs("loop-plus-protocol-miss").length, missCountBeforeStop, "a late reply after stop is not a new rejection");
    assert.deepEqual(protocolLogs("loop-plus-protocol-recovery"), [...recoverySequence, expectedRecovery(1, "continuation_requested")]);
    assert.deepEqual(attempts(), [...originalAttempts, ["source", repair.loopAttemptId]]);
    assert.doesNotMatch(JSON.stringify(fixture.logs), /SYNTHETIC_(?:ROOT_PROMPT|CHILD_PROMPT|UNACKNOWLEDGED_REPORT_BODY|REJECTED_DECISION_BODY|DELIVERY_BODY)/u);
  } finally {
    if (taskId && fixture.readTask(taskId)?.status !== "stopped") host.stopParent(taskId);
    fixture.releaseHeldMain();
    for (const id of fixture.parkedSubtaskIds()) fixture.releaseParkedIfPresent(id);
    await Promise.allSettled(lifecycleRuns);
    fixture.dispose();
  }
});

test("runner cancellation during automatic protocol continuation does not start another turn", { timeout: 5000 }, async () => {
  const fixture = createLoopPlusRuntimeFixture({});
  const host = fixture.adapter.host();
  let taskId = "";
  const main = queueTurn(fixture, "initial decision");
  const done = fixture.adapter.runEventDriven({ displayPrompt: rootPrompt, modelPrompt: rootPrompt, contextTags: [] },
    { schedulingMode: "event_driven" }, fixture.target);
  try {
    const initial = await main();
    taskId = initial.input.loopTaskId!;
    const retry = queueTurn(fixture, "automatic continuation before cancellation");
    initial.reply({ status: "invalid", content: rejectionBody });
    (await retry()).cancel();
    await done;
    assert.equal(fixture.readTask(taskId)?.status, "stopped");
    assert.equal(fixture.mainCalls.length, 2);
    assert.equal(fixture.attemptCalls.length, 0);
    assert.equal(fixture.logs.filter(({ event }) => event === "loop-plus-protocol-miss").length, 1);
    assert.doesNotMatch(JSON.stringify(fixture.logs), /SYNTHETIC_(?:ROOT_PROMPT|REJECTED_DECISION_BODY|CANCELLED_DECISION_BODY)/u);
  } finally {
    if (taskId && fixture.readTask(taskId)?.status !== "stopped") host.stopParent(taskId);
    fixture.releaseHeldMain();
    await Promise.allSettled([done]);
    fixture.dispose();
  }
});
