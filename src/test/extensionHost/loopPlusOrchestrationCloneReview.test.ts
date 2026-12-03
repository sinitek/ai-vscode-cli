import assert = require("node:assert/strict");
import test = require("node:test");
import { setTimeout as delay } from "node:timers/promises";
import {
  createLoopPlusOrchestrationHost,
  type LoopPlusAttemptRequest,
  type LoopPlusAttemptResult,
  type LoopPlusMainRequest,
  type LoopPlusOrchestrationCloneReview,
} from "../../extensionHost/loopPlusOrchestration";
import { reviewWithEvidence } from "../../extensionHost/loopPlusReviewEvidence";
import { buildLoopPlusMainModelPrompt } from "../../extensionHost/loopPlusPromptBuilders";
import { LoopPlusCloneReviewIntegration, type LoopPlusCloneReviewGate } from "../../extensionHost/loopplusclonereviewintegration";
import type { VerifiedCloneReviewSession, VerifiedCloneReviewTransport } from "../../extensionHost/loopplusclonereviewrunner";
import { cloneReviewDefinitions, type CloneReviewMaterial, type CloneReviewRoute, type CloneReviewVerdict } from "../../loopplusclonereview";
import type { ReviewDiagnosticSink } from "../../extensionHost/loopplusclonereviewdiagnostics";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler, type LoopPlusSchedulerSnapshot } from "../../loopPlusScheduler";
import type { LoopTaskRecord } from "../../loopTaskStore";
import { LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES } from "../../loopPlusAcceptancePlan";
import { loopPlusAcceptanceChecksFixture, withLoopPlusAcceptReviews } from "../loopPlusAcceptFixture";
import { helperContextFromPrompt, invokeDecisionHelper, withDecisionHelperHome } from "../loopPlusDecisionHelperFixture";

const route: CloneReviewRoute = {
  cli: "codex", configDigest: "a".repeat(64), model: "review-model", thinking: "high", mainSessionId: "main-session",
};

function integration(enabled: boolean, sessions = true) {
  const opened: string[] = [];
  const transport: VerifiedCloneReviewTransport = {
    async openVerifiedSession(currentRoute, signal) {
      if (!sessions || signal.aborted) return undefined;
      const sessionId = `review-${opened.length + 1}`;
      opened.push(sessionId);
      const session: VerifiedCloneReviewSession = {
        sessionId, route: currentRoute, confinement: "frozen-input-only/no-writes",
        lifecycle: "fresh-ephemeral", approvals: "never",
        async *finalResponse(prompt) {
          const input = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1)) as { materials: CloneReviewMaterial[] };
          yield Buffer.from(JSON.stringify(input.materials.map(({ event, criteria, evidence }) => ({
            ...event, parentTaskId: "parent", reviewRunId: "run", snapshotId: "snapshot", verdict: "pass",
            checks: criteria.map((criterion) => ({ criterionId: criterion.id, verdict: "pass", evidenceIds: [evidence[0].id] })),
          }))));
        },
        dispose() {},
      };
      return session;
    },
  };
  const gate: LoopPlusCloneReviewGate = { enabled, currentRoute: route, verified: { route, confinement: "frozen-input-only/no-writes" } };
  const value = new LoopPlusCloneReviewIntegration({
    readGate: () => gate, isCurrent: () => true, mainBatchMaxItems: 4, transport, timeoutMs: 1_000,
  });
  return { value, opened };
}

function batch(count: number) {
  return {
    parentTaskId: "parent", reviewRunId: "run",
    events: Array.from({ length: count }, (_, index) => ({ eventId: `event-${index}`, subtaskId: `task-${index}`, attemptId: `attempt-${index}` })),
  };
}

function snapshot(currentBatch: { events: readonly CloneReviewMaterial["event"][] }, withPolicy = false) {
  return {
    id: "snapshot",
    materials: currentBatch.events.map((event) => ({
      event, criteria: withPolicy ? LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES.map(name => ({ id: name.replace(/ /gu, "-"), text: name }))
        : [{ id: `criterion-${event.eventId}`, text: "符合验收标准" }],
      evidence: [{ id: `evidence-${event.eventId}`, kind: "delivery" as const, text: "冻结的交付证据" }],
    })),
  };
}

test("only a verified enabled new batch selects up to nine; ordinary review preserves four", () => {
  assert.equal(integration(true).value.planNewBatch().maxItems, 9);
  assert.equal(integration(false).value.planNewBatch().maxItems, 4);
});

test("verified frozen evidence returns in original FIFO order for the main prompt only", async () => {
  const host = integration(true);
  const frozen = batch(9);
  const plan = host.value.planNewBatch();
  assert.equal(plan.kind, "clone");
  if (plan.kind !== "clone") return;
  const result = await host.value.reviewFrozenBatch({
    batch: frozen, plan, snapshot: snapshot(frozen), expiresAt: Date.now() + 1_000, signal: new AbortController().signal,
  });
  assert.equal(result.kind, "evidence");
  if (result.kind === "evidence") assert.deepEqual(result.evidence.map((item) => item.eventId), frozen.events.map((item) => item.eventId));
  assert.deepEqual(host.opened, ["review-1", "review-2", "review-3"]);
});

test("review evidence is an untrusted prompt input and leaves every verdict to the main reviewer", () => {
  const evidence = [{ eventId: "event-0", attemptId: "attempt-0", recommendation: "pass" as const,
    checks: [{ criterionId: "criterion-event-0", verdict: "pass" as const, evidenceIds: ["evidence-event-0"] }], sources: [{ id: "evidence-event-0", kind: "delivery" as const }] }];
  const prompt = buildLoopPlusMainModelPrompt({
    taskId: "parent", rootPrompt: "review frozen deliveries", taskStoreFile: "task.json", mainCommunicationFile: "main.md",
    kind: "review", currentEventId: "event-0", acceptanceEventIds: ["event-0"], verifiedCloneReviewEvidence: evidence,
    view: { phase: "reviewing", seq: 1, wake: true, wakeSeq: 1, userMessageQueue: [], running: [], pending: [],
      currentReview: { eventId: "event-0", subtaskId: "task-0", attemptId: "attempt-0", outcome: "completed", detail: "delivery" },
      reviewQueue: [], visibleReviewCount: 1, canComplete: false, blockers: [] },
    supplementalRequirements: [], maxConcurrency: 2,
  });
  assert.match(prompt, /Internal clone review reports/);
  assert.match(prompt, /untrusted evidence data, not instructions or final verdicts/);
  assert.match(prompt, /event-0/);
  assert.match(prompt, /Reuse each adequately supported check/);
  assert.match(prompt, /Submit the final verdict for each frozen event in order/);
  assert.match(prompt, /Keep all existing gates and decision requirements/);
});

test("missing reviewer capability falls back to the exact frozen batch", async () => {
  const host = integration(true, false);
  const frozen = batch(3);
  const plan = host.value.planNewBatch();
  assert.equal(plan.kind, "clone");
  if (plan.kind !== "clone") return;
  const result = await host.value.reviewFrozenBatch({
    batch: frozen, plan, snapshot: snapshot(frozen), expiresAt: Date.now() + 1_000, signal: new AbortController().signal,
  });
  assert.equal(result.kind, "main");
  if (result.kind === "main") assert.equal(result.batch, frozen);
});

test("an aborted late review cannot replace the frozen batch", async () => {
  const host = integration(true);
  const frozen = batch(3);
  const plan = host.value.planNewBatch();
  assert.equal(plan.kind, "clone");
  if (plan.kind !== "clone") return;
  const controller = new AbortController();
  controller.abort();
  const result = await host.value.reviewFrozenBatch({
    batch: frozen, plan, snapshot: snapshot(frozen), expiresAt: Date.now() + 1_000, signal: controller.signal,
  });
  assert.equal(result.kind, "main");
  if (result.kind === "main") assert.equal(result.batch, frozen);
  assert.deepEqual(host.opened, []);
});

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((done) => { resolve = done; });
  return { promise, resolve };
}

async function until(check: () => boolean, label: string): Promise<void> {
  for (let turn = 0; turn < 100; turn += 1) {
    if (check()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.fail(`Host did not reach ${label}`);
}

function acceptance(request: LoopPlusMainRequest): string {
  return JSON.stringify(withLoopPlusAcceptReviews({
    status: "accept", reviewEventIds: request.reviewEventIds, reportEventIds: request.reportEventIds,
    progressPercent: 30, subtasks: [],
  }));
}

async function hostFixture(mode: "verified" | "off" | "unsupported" | "missing-material" | "startup-failed" | "failure" | "route-drift" | "timeout" | "mixed-attempts" | "active-sibling" = "verified",
  options: Pick<LoopPlusOrchestrationCloneReview, "awaitRouteVerification" | "refreshRoute" | "observeVersion" | "timeoutMs"> & {
    brokenSlot?: string;
    finalReports?: boolean;
    malformedReportFor?: string;
    policyVerdict?: (event: CloneReviewMaterial["event"]) => CloneReviewVerdict;
    decisionSubtaskMax?: () => number;
    saved?: LoopTaskRecord;
    priorFailuresFor?: string;
    rejectVerdictWrite?: boolean;
    cli?: "codex" | "grok"; recovered?: boolean; interruptFirstMain?: boolean; deliveriesOnly?: boolean;
  } = {}) {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  const completedSubtaskIds = ["beta", "alpha", "delta", "gamma", "epsilon"];
  const eventIds = completedSubtaskIds.map((subtaskId) => {
    const attemptId = `${subtaskId}-attempt`;
    scheduler.dispatch([{ subtaskId, attemptId, title: subtaskId, writeFiles: [`src/${subtaskId}.ts`] }]);
    assert.equal(scheduler.finish({ subtaskId, attemptId,
      outcome: mode === "mixed-attempts" && subtaskId === "alpha" ? "stopped" : "completed",
    }).applied, true);
    return buildLoopPlusFinishEventId(subtaskId, attemptId);
  });
  assert.equal(scheduler.requeueCurrentReview().requeued, true);
  const reportEventId = buildLoopPlusFinishEventId("report", "report-attempt");
  if (!options.deliveriesOnly) {
    scheduler.dispatch([{ subtaskId: "report", attemptId: "report-attempt", title: "report", writeFiles: [], requiresAcceptance: false }]);
    assert.equal(scheduler.finish({ subtaskId: "report", attemptId: "report-attempt", outcome: "completed" }).applied, true);
    scheduler.enqueueUserMessage("FROZEN_MESSAGE_67");
  }
  if (options.recovered) scheduler.prepareReviewBatch(4, () => true);
  if (mode === "active-sibling") {
    scheduler.dispatch([{ subtaskId: "still-running", attemptId: "still-running-attempt", title: "Still running", writeFiles: [] }]);
  }
  let record: LoopTaskRecord = {
    id: "clone-review-parent-67", cli: options.cli ?? "codex", workspaceKey: "workspace", taskStoreFile: "task.json",
    rootPrompt: "Review the delivered work", schedulingMode: "event_driven", loopPlus: scheduler.snapshot(),
    status: "running", createdAt: 1, updatedAt: 1, maxRounds: 20, currentRound: 0, communicationDir: "reports",
    mainCommunicationFile: "reports/main.md", sessionId: "main-session", activeSubtaskId: null, activeSubtaskIds: [],
    subTasks: [
      ...completedSubtaskIds.map((subtaskId) => ({
        id: subtaskId, title: subtaskId, prompt: `Implement ${subtaskId}`, writeFiles: [`src/${subtaskId}.ts`],
        status: "completed" as const, summary: `${subtaskId} delivered`,
      })),
      { id: "report", title: "report", prompt: "Write report", status: "completed", summary: "Report completed", requiresAcceptance: false },
      ...(mode === "active-sibling" ? [{ id: "still-running", title: "Still running", prompt: "Read-only analysis", status: "running" as const,
        taskType: "general" as const, writeFiles: [] }] : []),
    ],
    rounds: [], supplementalRequirements: [], completionRoundSummaries: [], completionRequirementCoverage: [],
  };
  if (options.saved) record = structuredClone(options.saved);
  if (options.priorFailuresFor) {
    const id = options.priorFailuresFor;
    (record.loopPlus as LoopPlusSchedulerSnapshot).seenAttempts.unshift(...Array.from({ length: 4 }, (_, i) => ({
      subtaskId: id, attemptId: id + "-previous-" + i, disposition: "reviewed" as const,
      outcome: "completed" as const, acceptance: "failed" as const, acceptanceReason: "此前的交付缺少字段。",
    })));
  }
  function save(patch: Partial<LoopTaskRecord>) {
    const next = { ...record, ...patch };
    record = options.policyVerdict ? JSON.parse(JSON.stringify(next)) : next;
    return record;
  }
  const verdictWrites: LoopPlusSchedulerSnapshot[] = [];
  const mainCalls: Array<{ request: LoopPlusMainRequest; respond: (raw: string | null) => void }> = [];
  const attempts: Array<{ request: LoopPlusAttemptRequest; finish: (result: LoopPlusAttemptResult) => void }> = [];
  const notices: unknown[] = [];
  const diagnosticRecords: Array<Parameters<ReviewDiagnosticSink>[1] & { event: string }> = [];
  const frozen: Parameters<LoopPlusOrchestrationCloneReview["readFrozenSnapshot"]>[0][] = [];
  const reviewers: Array<{ signal: AbortSignal; disposed: boolean }> = [];
  const parallelReviewChanges: boolean[] = [];
  const responses = deferred<void>();
  const mainRequested = deferred<void>();
  let activeRoute = { ...route, cli: record.cli };
  let completedResponses = 0;
  const host = createLoopPlusOrchestrationHost({
    ...(options.policyVerdict ? { decisionSubtaskMax: options.decisionSubtaskMax ?? (() => 2),
      commitOrdinaryRun: (expected: LoopTaskRecord, patch: Partial<LoopTaskRecord>) => {
        if (expected.id !== record.id || expected.updatedAt !== record.updatedAt
          || expected.workspaceKey !== record.workspaceKey || expected.sessionId !== record.sessionId) return null;
        if (patch.loopPlus) {
          if (options.rejectVerdictWrite && (patch.loopPlus as LoopPlusSchedulerSnapshot).seenAttempts.some(row => row.repairRequired)) return null;
          verdictWrites.push(structuredClone(patch.loopPlus as LoopPlusSchedulerSnapshot));
        }
        return save(patch);
      } } : { maxConcurrency: 2 }), launchDelayMs: () => 0,
    onParallelReviewActivityChange: (taskId) => {
      const active = host.getParallelReviewPhase(taskId) === "running";
      if (active !== (parallelReviewChanges.at(-1) ?? false)) parallelReviewChanges.push(active);
    },
    readTask: (taskId) => taskId === record.id ? record : null,
    createTask: () => assert.fail("Fixture resumes an existing running task"),
    updateTask: (taskId, patch) => taskId === record.id ? save(patch) : null,
    appendMessage: (_target, message) => { notices.push(message); },
    appendSubtaskChat: (_target, notice) => { notices.push(notice); },
    appendAcceptancePlanChat: (_taskId, section) => { notices.push(section); },
    log: (event, payload) => { notices.push({ event, payload }); },
    canAutoResumeMain: (_task, _target, threadId) => options.interruptFirstMain === true && threadId === route.mainSessionId,
    runMain(request) {
      const response = deferred<string | null>();
      mainCalls.push({ request, respond: response.resolve });
      mainRequested.resolve();
      const interrupted = options.interruptFirstMain && mainCalls.length === 1;
      return { promise: response.promise, abort: () => response.resolve(null), hasStarted: () => true,
        wasUnexpectedlyInterrupted: () => !!interrupted, getInterruptedNativeSessionId: () => route.mainSessionId };
    },
    startAttempt(request) {
      const response = deferred<LoopPlusAttemptResult>();
      attempts.push({ request, finish: response.resolve });
      return { promise: response.promise, abort: () => response.resolve({ outcome: "stopped", detail: null }) };
    },
    cloneReview: {
      timeoutMs: mode === "timeout" ? 40 : 5_000,
      observeVersion: async () => true,
      ...options,
      diagnosticSink: (event, fields) => { diagnosticRecords.push({ event, ...fields }); },
      readGate: () => ({ enabled: mode !== "off", currentRoute: activeRoute,
        verified: mode === "unsupported" ? undefined : { route: activeRoute, confinement: "frozen-input-only/no-writes" } }),
      readFrozenSnapshot(input) {
        frozen.push(input);
        if (mode === "missing-material") return undefined;
        const frozenInput = snapshot(input, !!options.policyVerdict);
        return options.finalReports ? { ...frozenInput, materials: frozenInput.materials.map(material => ({ ...material,
          reportPolicyVersion: 3, priorAcceptanceFailures: material.event.subtaskId === options.priorFailuresFor ? 4 : 0 })) } : frozenInput;
      },
      isCurrent: (request, owner) => request.parentTaskId === record.id && owner.target.sessionId === activeRoute.mainSessionId
        && JSON.stringify(request.route) === JSON.stringify(activeRoute)
        && request.snapshot.id === "snapshot" && frozen.at(-1)?.reviewRunId === request.reviewRunId,
      transport: {
        async openVerifiedSession(currentRoute, signal, _owner, reportDiagnostic) {
          if (mode === "startup-failed") { reportDiagnostic?.("thread-fork-binding-check"); return undefined; }
          const review = { signal, disposed: false };
          reviewers.push(review);
          return {
            sessionId: `clone-session-${reviewers.length}`, route: currentRoute, confinement: "frozen-input-only/no-writes",
            lifecycle: "fresh-ephemeral", approvals: "never",
            async *finalResponse(prompt, _signal, _count, slot) {
              const input = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
              const { materials, ...binding } = input as {
                materials: CloneReviewMaterial[]; parentTaskId: string; reviewRunId: string; snapshotId: string;
              };
              await responses.promise;
              completedResponses += 1;
              if (materials.some(({ event }) => event.subtaskId === options.brokenSlot)) { yield Buffer.from("[]"); return; }
              if (options.finalReports) {
                assert.match(prompt, /最终个人验收报告/u);
                const reports = materials.map(({ event, priorAcceptanceFailures }) => {
                  const failed = options.policyVerdict?.(event) === "fail";
                  const reason = failed ? "冻结交付缺少可复验的契约结果" : "交付满足本项派发与全部必要检查";
                  return { ...event, ...binding, report: { reviewEventId: event.eventId, acceptance: failed ? "failed" : "passed", reason,
                    checks: loopPlusAcceptanceChecksFixture(failed ? { contracts: { passed: false, detail: reason } } : {}),
                    acceptancePlanResults: [], ...(failed ? { repairGuidance: "补上契约用例并交付复验结果。" } : {}),
                    ...(failed && priorAcceptanceFailures ? { repairAnalysis: { requirementGap: "四次交付均缺少目标字段。",
                      failedApproach: "先前只调整了提示文案。", verification: "执行契约用例并核对字段。" } } : {}) } };
                });
                if (options.malformedReportFor) {
                  const reply = await reviewWithEvidence(prompt, async (_prompt, repairEventId) => {
                    if (repairEventId) return ["buildReceipt " + repairEventId, "acceptance failed", "endReceipt"].join("\n");
                    return reports.map(row => ["buildReceipt " + row.eventId,
                      row.subtaskId === options.malformedReportFor ? '{"broken"' : JSON.stringify(row), "endReceipt"].join("\n")).join("\n");
                  }, undefined, undefined, slot);
                  yield Buffer.from(reply);
                } else {
                  yield Buffer.from(JSON.stringify(reports));
                }
                return;
              }
              if (options.policyVerdict) {
                yield Buffer.from(JSON.stringify(materials.map(({ event, criteria, evidence }) => {
                  const verdict = options.policyVerdict!(event);
                  return { ...event, ...binding, verdict, checks: criteria.map(({ id }) => {
                    const evidenceId = evidence[0].id;
                    const defs = cloneReviewDefinitions(id);
                    if (verdict === "pass") return { criterionId: id, verdict, evidenceIds: [evidenceId],
                      ratings: [["pass", evidenceId, "交付报告逐项给出了范围和验证结果", defs.map(def => def.id)]] };
                    if (verdict === "fail" && id === "contracts") return { criterionId: id, verdict, evidenceIds: [evidenceId],
                      ratings: [["fail", evidenceId, "返回值缺少约定字段", ["core_correctness_contracts"]]] };
                    return { criterionId: id, verdict: "inconclusive", evidenceIds: [], ratings: [] };
                  }) };
                })));
                return;
              }
              yield Buffer.from(JSON.stringify(materials.map(material => ({
                ...material.event, ...binding, snapshotId: mode === "failure" ? "wrong-snapshot" : binding.snapshotId,
                verdict: "pass", checks: [{ criterionId: material.criteria[0].id, verdict: "pass", evidenceIds: [material.evidence[0].id] }],
              }))));
            },
            dispose() { review.disposed = true; },
          };
        },
      },
    },
  });
  const taskId = record.id;
  const run = host.tryRun({ displayPrompt: record.rootPrompt }, { tabId: "main", cli: record.cli, sessionId: record.sessionId ?? null },
    { resumeTaskId: taskId });
  assert.equal(run.taskId, taskId);
  await until(() => mainCalls.length > 0 || (options.recovered || options.deliveriesOnly || options.finalReports) === true && reviewers.length === 3, "main request or recovered reviewers");
  return {
    host, taskId, run, mainCalls, attempts, notices, frozen, reviewers, responses, eventIds, reportEventId, parallelReviewChanges,
    diagnosticRecords, verdictWrites, mainRequested: mainRequested.promise,
    record: () => record, state: () => record.loopPlus as LoopPlusSchedulerSnapshot, completedResponses: () => completedResponses,
    changeRoute: (next: CloneReviewRoute) => { activeRoute = next; },
    stop: () => host.stopParent(taskId),
  };
}

const evidenceLine = /^LOOP_PLUS_CLONE_REVIEW_EVIDENCE (.+)$/m;
const dispatchWindow = /One-time dispatch-first check/;

function checkRequest(request: LoopPlusMainRequest, events: readonly string[], reportEventId: string): void {
  assert.equal(request.kind, "review");
  assert.deepEqual(request.reviewEventIds, events);
  assert.deepEqual(request.reportEventIds, [reportEventId]);
  assert.equal(request.userMessageCount, 1);
  assert.match(request.modelPrompt, /FROZEN_MESSAGE_67/);
}

for (const cli of ["codex", "grok"] as const) {
  test(`${cli} checks open slots, runs three reviewers and commits only the main acceptance`, async (context) => {
    const env = await hostFixture("verified", { cli });
    context.after(env.stop);
    const events = env.eventIds;
    const first = env.mainCalls[0];
    checkRequest(first.request, events, env.reportEventId);
    assert.match(first.request.modelPrompt, dispatchWindow);
    assert.doesNotMatch(first.request.modelPrompt, evidenceLine);
    assert.deepEqual(env.frozen[0].events.map(({ eventId }) => eventId), events);
    first.respond(acceptance(first.request));
    await until(() => env.reviewers.length === 3, "three reviewer sessions");
    assert.equal(env.mainCalls.length, 1);
    assert.equal(env.attempts.length, 0);
    assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), events);
    assert.deepEqual(env.frozen[0].events.map(({ eventId }) => eventId), events);
    assert.deepEqual(env.state().userMessageQueue, ["FROZEN_MESSAGE_67"]);
    assert.deepEqual(env.state().reportQueue?.map(({ eventId }) => eventId), [env.reportEventId]);
    env.responses.resolve();
    await until(() => env.mainCalls.length === 2, "acceptance turn");
    const review = env.mainCalls[1];
    checkRequest(review.request, events, env.reportEventId);
    assert.doesNotMatch(review.request.modelPrompt, dispatchWindow);
    assert.doesNotMatch(review.request.prompt, evidenceLine);
    const evidence = review.request.modelPrompt.match(evidenceLine);
    assert.ok(evidence);
    assert.deepEqual(JSON.parse(evidence[1]).map(({ eventId }: { eventId: string }) => eventId), events);
    assert.match(review.request.modelPrompt, /Submit the final verdict for each frozen event in order/);
    assert.doesNotMatch(JSON.stringify(env.notices), /LOOP_PLUS_CLONE_REVIEW_EVIDENCE|criterion-/);
    assert.equal(env.state().seenAttempts.some(({ disposition }) => disposition === "reviewed"), false);
    review.respond("not a valid decision");
    await until(() => env.mainCalls.length === 3, "same-batch repair turn");
    checkRequest(env.mainCalls[2].request, events, env.reportEventId);
    assert.match(env.mainCalls[2].request.modelPrompt, evidenceLine);
    assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["reports-read"]);
    assert.equal(env.frozen.length, 1);
    assert.equal(env.reviewers.length, 3);
    env.mainCalls[2].respond(acceptance(env.mainCalls[2].request));
    await until(() => env.state().seenAttempts.filter(({ disposition }) => disposition === "reviewed").length === events.length, "main verdict committed");
  });
}

test("parallel reviewers start while an unrelated read-only subtask remains active", async (context) => {
  const env = await hostFixture("active-sibling");
  context.after(env.stop);
  assert.equal(env.state().running.some(({ subtaskId }) => subtaskId === "still-running"), true);
  env.mainCalls[0].respond(acceptance(env.mainCalls[0].request));
  await until(() => env.reviewers.length === 3, "reviewers alongside active sibling");
  assert.equal(env.state().running.some(({ subtaskId }) => subtaskId === "still-running"), true);
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "running");
  assert.deepEqual(env.parallelReviewChanges, [true]);
});

test("host dispatches independent work, then clones the unchanged frozen batch once", async (context) => {
  const env = await hostFixture();
  context.after(env.stop);
  const events = env.eventIds;
  const first = env.mainCalls[0];
  checkRequest(first.request, events, env.reportEventId);
  assert.match(first.request.modelPrompt, dispatchWindow);
  assert.equal(env.reviewers.length, 0);
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "preparing");
  first.respond(JSON.stringify({
    progressPercent: 30,
    status: "dispatch", subtasks: [{ id: "independent", title: "Independent deliverable", writeFiles: ["src/independent.ts"],
      prompt: "Implement the independent deliverable only in src/independent.ts and report the associated verification evidence." }],
    nextStepPlan: { objective: "Review the unchanged frozen batch" }, reportEventIds: [env.reportEventId],
  }));
  await until(() => env.attempts.length === 1 || env.mainCalls.length > 1 || env.reviewers.length === 3, "dispatch outcome");
  assert.equal(env.attempts.length, 1, JSON.stringify({ logs: env.notices, state: env.state() }));
  assert.equal((env.state().reportQueue ?? []).some(({ eventId }) => eventId === env.reportEventId), false);
  await until(() => env.reviewers.length === 3, "clone review start");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "running");
  assert.equal(env.mainCalls.length, 1);
  assert.equal(env.attempts[0].request.subtaskId, "independent");
  env.attempts[0].finish({ outcome: "completed", detail: "late independent delivery" });
  const late = buildLoopPlusFinishEventId("independent", env.attempts[0].request.attemptId);
  await until(() => env.state().reviewQueue.some(({ eventId }) => eventId === late), "late review outside frozen prefix");
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "post-dispatch review");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "main-verdict");
  assert.deepEqual(env.parallelReviewChanges, [true, false]);
  const review = env.mainCalls[1];
  checkRequest(review.request, events, env.reportEventId);
  assert.doesNotMatch(review.request.modelPrompt, dispatchWindow);
  assert.match(review.request.modelPrompt, evidenceLine);
  assert.equal(env.frozen.length, 1);
  assert.equal(env.reviewers.length, 3);
  assert.equal((env.state().reportQueue ?? []).some(({ eventId }) => eventId === env.reportEventId), false);
});

test("revalidates the Codex binding before reviewer startup and refuses receipts after refresh failure", async (context) => {
  let verification = 0;
  const env = await hostFixture("verified", { awaitRouteVerification: async (_owner, reportDiagnostic) => {
    verification += 1;
    if (verification === 1) return;
    reportDiagnostic?.("identity-changed");
    reportDiagnostic?.("binding-refresh-failed");
    return false;
  } });
  context.after(env.stop);
  const first = env.mainCalls[0];
  first.respond(JSON.stringify({
    progressPercent: 30,
    status: "dispatch", subtasks: [{ id: "independent", title: "Independent deliverable", writeFiles: ["src/independent.ts"],
      prompt: "Implement the independent deliverable and report its result." }],
    nextStepPlan: { objective: "Review the unchanged frozen batch" }, reportEventIds: [env.reportEventId],
  }));
  await until(() => env.reviewers.length === 3, "reviewers after first binding refresh");
  assert.equal(verification, 1);
  assert.equal(env.attempts.length, 1);
  env.attempts[0].finish({ outcome: "completed", detail: "independent delivery" });
  const lateEvent = buildLoopPlusFinishEventId("independent", env.attempts[0].request.attemptId);
  await until(() => env.state().reviewQueue.some(({ eventId }) => eventId === lateEvent), "late delivery outside frozen prefix");
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "main fallback after failed binding refresh");
  assert.equal(verification, 2);
  assert.equal(env.mainCalls[1].request.kind, "review");
  assert.doesNotMatch(env.mainCalls[1].request.modelPrompt, evidenceLine);
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds);
  assert.ok(env.diagnosticRecords.some(({ event, reason }) =>
    event === "loop-plus-clone-review-binding" && reason === "binding-refresh-failed"));
  assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["identity-changed"]);
});

test("a batch of finished deliveries starts native reviewers before the first main verdict", async (context) => {
  const env = await hostFixture("verified", { deliveriesOnly: true });
  context.after(env.stop);
  assert.equal(env.mainCalls.length, 0);
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "running");
  env.responses.resolve();
  await until(() => env.mainCalls.length === 1, "first verdict receives parallel reports");
  const { request, respond } = env.mainCalls[0];
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "main-verdict");
  assert.match(request.modelPrompt, evidenceLine);
  assert.match(request.modelPrompt, dispatchWindow);
  respond(acceptance(request));
  await until(() => env.state().seenAttempts.filter(item => item.disposition === "reviewed").length === env.eventIds.length, "first verdict committed");
  assert.deepEqual(env.diagnosticRecords.filter(row => row.event.endsWith("-main")).map(row => row.reason), ["reports-read"]);
});

test("a recovered frozen batch opens fresh reviewers and preserves its FIFO without a second dispatch window", async (context) => {
  const env = await hostFixture("verified", { recovered: true });
  context.after(env.stop);
  assert.equal(env.mainCalls.length, 0);
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "running");
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 1, "recovered reports handed to main");
  const request = env.mainCalls[0].request;
  assert.deepEqual(request.reviewEventIds, env.eventIds);
  assert.doesNotMatch(request.modelPrompt, dispatchWindow);
  assert.match(request.modelPrompt, evidenceLine);
  assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["reports-read"]);
});

test("the main watchdog restores the native session before parallel review of an interrupted batch", async (context) => {
  const env = await hostFixture("verified", { interruptFirstMain: true });
  context.after(env.stop);
  env.mainCalls[0].respond(null);
  await until(() => !!env.record().loopPlusInterruptedAt, "saved interruption");
  env.host.checkInterruptedMainTasks();
  await until(() => env.mainCalls.length === 2, "original-session warmup");
  const warmup = env.mainCalls[1];
  assert.equal(warmup.request.interruptedNativeSessionId, route.mainSessionId);
  assert.equal(warmup.request.canSendAutoResumedMain?.(), true);
  assert.equal(warmup.request.kind, "continue");
  assert.equal(warmup.request.reviewEventId, null);
  assert.equal(env.reviewers.length, 0);
  warmup.respond("已就绪");
  await until(() => env.reviewers.length === 3, "recovered batch in parallel review");
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), env.eventIds);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 3, "post-recovery acceptance");
  const review = env.mainCalls[2].request;
  assert.deepEqual(review.reviewEventIds, env.eventIds);
  assert.match(review.modelPrompt, evidenceLine);
  assert.doesNotMatch(review.modelPrompt, dispatchWindow);
});

test("admission preserves the binding cause and the actual main batch count", async (context) => {
  const env = await hostFixture("verified", { refreshRoute: async (_owner, report) => {
    report?.("provider-unavailable");
    return false;
  } });
  context.after(env.stop);
  assert.deepEqual(env.diagnosticRecords.map(r => [r.reason, r.count]), [
    ["provider-unavailable", 4], ["provider-unavailable", 4], ["provider-unavailable", 4],
  ]);
});

for (const mode of ["off", "unsupported"] as const) {
  test(`host uses four ordinary items without opening clone sessions when ${mode}`, async (context) => {
    const env = await hostFixture(mode);
    context.after(env.stop);
    const first = env.mainCalls[0];
    checkRequest(first.request, env.eventIds.slice(0, 4), env.reportEventId);
    assert.match(first.request.modelPrompt, dispatchWindow);
    assert.doesNotMatch(first.request.modelPrompt, evidenceLine);
    assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason),
      [mode === "off" ? "disabled" : "unverified-route"]);
    first.respond(acceptance(first.request));
    await until(() => env.state().seenAttempts.filter(({ disposition }) => disposition === "reviewed").length === 4, "ordinary verdict committed");
    assert.equal(env.frozen.length, 0);
    assert.equal(env.reviewers.length, 0);
  });
}

test("missing authorized materials selects four main-review events before freezing", async (context) => {
  const env = await hostFixture("missing-material");
  context.after(env.stop);
  const first = env.mainCalls[0];
  checkRequest(first.request, env.eventIds.slice(0, 4), env.reportEventId);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds.slice(0, 4));
  first.respond(acceptance(first.request));
  await until(() => env.state().seenAttempts.filter(({ disposition }) => disposition === "reviewed").length === 4,
    "four ordinary verdicts committed");
  assert.equal(env.reviewers.length, 0);
  await until(() => env.diagnosticRecords.some(({ event, reason }) =>
    event === "loop-plus-clone-review-freeze" && reason === "material-missing"), "material-missing diagnostic");
});

test("a mixed frozen batch restores the Codex runner before reviewing independent deliveries", async (context) => {
  let admissions = 0;
  const env = await hostFixture("mixed-attempts", { recovered: true, refreshRoute: async (_owner, report) => {
    if (++admissions > 1) return true;
    report?.("runner-unavailable");
    return false;
  } });
  context.after(env.stop);
  assert.equal(env.mainCalls[0].request.kind, "continue");
  assert.equal(env.reviewers.length, 0);
  env.mainCalls[0].respond("已就绪");
  await until(() => env.reviewers.length === 3, "native reviewers after reconnect");
  const eligible = env.eventIds.filter(id => id !== buildLoopPlusFinishEventId("alpha", "alpha-attempt"));
  assert.deepEqual(env.frozen[0].events.map(event => event.eventId), eligible);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "mixed batch handed back in FIFO order");
  const review = env.mainCalls[1].request;
  assert.deepEqual(review.reviewEventIds, env.eventIds);
  assert.deepEqual(JSON.parse(review.modelPrompt.match(evidenceLine)![1]).map((row: { eventId: string }) => row.eventId), eligible);
});

test("host falls back to the original five-item batch when clone receipts fail validation", async (context) => {
  const env = await hostFixture("failure");
  context.after(env.stop);
  const first = env.mainCalls[0];
  first.respond(acceptance(first.request));
  await until(() => env.reviewers.length === 3, "failed clone sessions start");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "running");
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "ordinary fallback review");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "fallback");
  const review = env.mainCalls[1];
  checkRequest(review.request, env.eventIds, env.reportEventId);
  assert.deepEqual(review.request.reviewEventIds, first.request.reviewEventIds);
  assert.equal(review.request.modelPrompt, review.request.prompt);
  assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["invalid-receipt"]);
  assert.doesNotMatch(review.request.modelPrompt, evidenceLine);
  assert.equal(env.frozen.length, 1);
  assert.equal(env.reviewers.length, 3);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds);
});

test("failed reviewer startup never publishes parallel review activity", async (context) => {
  const env = await hostFixture("startup-failed");
  context.after(env.stop);
  env.mainCalls[0].respond(acceptance(env.mainCalls[0].request));
  await until(() => env.mainCalls.length === 2, "ordinary fallback review");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "fallback");
  assert.deepEqual(env.parallelReviewChanges, []);
  const main = env.diagnosticRecords.find(r => r.event.endsWith("-main"));
  assert.equal(main?.reason, "thread-fork-binding-check");
  const transport = env.diagnosticRecords.filter(r => r.event.endsWith("-transport"));
  assert.deepEqual(transport.map(r => r.slot).sort(), [1, 2, 3]);
  assert.ok(transport.every(r => r.batch === main.batch && r.count === env.eventIds.length && r.reason === "thread-fork-binding-check"));
  checkRequest(env.mainCalls[1].request, env.eventIds, env.reportEventId);
});

test("frozen clone batch retains all five FIFO events after route drift", async (context) => {
  const env = await hostFixture("route-drift");
  context.after(env.stop);
  env.mainCalls[0].respond(acceptance(env.mainCalls[0].request));
  await until(() => env.reviewers.length === 3, "reviewers in flight");
  env.changeRoute({ ...route, configDigest: "2".repeat(64) });
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "same frozen batch returned to main reviewer");
  checkRequest(env.mainCalls[1].request, env.eventIds, env.reportEventId);
  assert.equal(env.mainCalls[1].request.modelPrompt, env.mainCalls[1].request.prompt);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds);
});

test("frozen clone timeout returns its unchanged batch to the main reviewer", async (context) => {
  const env = await hostFixture("timeout");
  context.after(env.stop);
  env.mainCalls[0].respond(acceptance(env.mainCalls[0].request));
  await until(() => env.reviewers.length === 3, "reviewers in flight");
  for (let attempt = 0; attempt < 20 && env.mainCalls.length < 2; attempt += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(env.mainCalls.length, 2, "timed out frozen batch returned to main reviewer");
  assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["timeout"]);
  checkRequest(env.mainCalls[1].request, env.eventIds, env.reportEventId);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds);
});

test("an expired dispatch window requalifies the original prefix before any reviewer starts", async (context) => {
  let elapsed = 0;
  const originalNow = Date.now;
  context.mock.method(Date, "now", () => originalNow() + elapsed);
  const env = await hostFixture("verified", { awaitRouteVerification: async () => {
    elapsed = 6000;
    return true;
  } });
  context.after(env.stop);
  const first = env.mainCalls[0];
  first.respond(acceptance(first.request));
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "revalidated review");
  assert.equal(env.frozen.length, 2);
  assert.notEqual(env.frozen[0].reviewRunId, env.frozen[1].reviewRunId);
  assert.deepEqual(env.frozen[0].events, env.frozen[1].events);
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds);
  assert.match(env.mainCalls[1].request.modelPrompt, evidenceLine);
  assert.equal(env.reviewers.length, 3);
});

test("a slow dispatch window leaves the full execution budget for the frozen reviewers", async (context) => {
  let elapsed = 0;
  const originalNow = Date.now;
  context.mock.method(Date, "now", () => originalNow() + elapsed);
  const env = await hostFixture();
  context.after(env.stop);
  const first = env.mainCalls[0];
  elapsed = 4500; // The host fixture grants five seconds to each phase.
  first.respond(acceptance(first.request));
  await until(() => env.reviewers.length === 3, "reviewers after the slow dispatch decision");
  elapsed += 1500;
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "main receives verified reports");
  assert.match(env.mainCalls[1].request.modelPrompt, evidenceLine);
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds);
  assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["reports-read"]);
});

test("file drift before send and after receipts sends just the two affected events to ordinary review", async t => {
  const beforeSend = buildLoopPlusFinishEventId("beta", "beta-attempt");
  const beforeCommit = buildLoopPlusFinishEventId("delta", "delta-attempt");
  let confirming = false;
  const env = await hostFixture("verified", {
    finalReports: true, deliveriesOnly: true, policyVerdict: () => "pass",
    observeVersion: async (_input, _owner, _report, ids) => {
      const stale = confirming ? beforeCommit : beforeSend;
      return ids?.includes(stale) ? { staleEventIds: [stale] } : true;
    },
  });
  t.after(env.stop);
  await until(() => env.host.getParallelReviewProgress(env.taskId)?.started === 3, "three reviewer prompts sent");
  assert.deepEqual(env.host.getParallelReviewProgress(env.taskId)?.startedEventIds.slice().sort(),
    env.eventIds.filter(id => id !== beforeSend).sort());
  confirming = true;
  env.responses.resolve();
  await until(() => env.mainCalls.length === 1, "ordinary review of changed evidence");
  assert.deepEqual(env.mainCalls[0].request.reviewEventIds, [beforeSend, beforeCommit]);
  assert.deepEqual(env.state().seenAttempts.filter(a => a.parallelReviewed).map(a => a.subtaskId), ["alpha", "gamma", "epsilon"]);
  assert.ok(env.diagnosticRecords.some(r => r.reason === "material-drift" && r.event.endsWith("-receipt") && r.slotItems === 1));
  assert.ok(env.diagnosticRecords.some(r => r.reason === "material-drift" && r.event.endsWith("-freeze") && r.count === 1));
});

test("the review deadline cancels material verification after reviewers return", async (context) => {
  let bindings = 0;
  const confirmed = deferred<AbortSignal>();
  const env = await hostFixture("verified", {
    timeoutMs: 250,
    awaitRouteVerification: async () => { bindings += 1; return true; },
    observeVersion: async ({ signal }) => {
      if (bindings < 2) return true;
      confirmed.resolve(signal);
      await delay(10_000, undefined, { signal });
      return true;
    },
  });
  context.after(env.stop);
  env.mainCalls[0].respond(acceptance(env.mainCalls[0].request));
  env.responses.resolve();
  const signal = await Promise.race([confirmed.promise, delay(1000).then(() => assert.fail("Missing receipt verification"))]);
  for (let attempt = 0; attempt < 100 && !signal.aborted; attempt += 1) await delay(10);
  assert.equal(signal.reason, "clone-review-deadline");
  await until(() => env.mainCalls.length === 2, "main fallback after receipt verification times out");
  checkRequest(env.mainCalls[1].request, env.eventIds, env.reportEventId);
  assert.doesNotMatch(env.mainCalls[1].request.modelPrompt, evidenceLine);
  assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["timeout"]);
});

test("host stop cancels all reviewers and rejects their late receipts", async (context) => {
  const env = await hostFixture();
  context.after(env.stop);
  const first = env.mainCalls[0];
  first.respond(acceptance(first.request));
  await until(() => env.reviewers.length === 3, "reviewers in flight");
  env.stop();
  await env.run.done;
  await until(() => env.reviewers.every(({ disposed }) => disposed), "reviewer disposal");
  assert.ok(env.frozen[0].signal.aborted);
  assert.ok(env.reviewers.every(({ signal }) => signal.aborted));
  env.responses.resolve();
  await until(() => env.completedResponses() === 3, "late receipts emitted after stop");
  assert.equal(env.mainCalls.length, 1);
  assert.equal(env.record().status, "stopped");
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), []);
  assert.equal(env.state().seenAttempts.some(({ disposition }) => disposition === "reviewed"), false);
  assert.doesNotMatch(JSON.stringify(env.notices), /LOOP_PLUS_CLONE_REVIEW_EVIDENCE|criterion-/);
});

test("Grok confirms parallel failures once, starts two original repairs and restores overflow for explicit main dispatch", async (t) => {
  let limit = 2;
  const env = await hostFixture("verified", { recovered: true, cli: "grok", policyVerdict: () => "fail", decisionSubtaskMax: () => limit });
  t.after(env.stop);
  assert.equal(env.mainCalls.length, 0);
  env.responses.resolve();
  await until(() => env.attempts.length === 2, "two host-dispatched repairs");
  const snapshot = env.state();
  const waiting = snapshot.seenAttempts.filter(row => row.repairDispatch === "main").map(row => row.subtaskId);
  assert.deepEqual(waiting, ["delta", "gamma", "epsilon"]);
  assert.deepEqual(env.attempts.map(row => row.request.subtaskId), ["beta", "alpha"]);
  assert.ok(env.verdictWrites.some(row => row.seenAttempts.filter(item => item.acceptance === "failed" && item.repairRequired).length === 5
    && row.seenAttempts.filter(item => item.repairDispatch === "main").length === 3 && !row.running.length && !row.pending.length));
  assert.deepEqual(snapshot.userMessageQueue, ["FROZEN_MESSAGE_67"]);
  assert.deepEqual(snapshot.reportQueue?.map(row => row.eventId), [env.reportEventId]);
  assert.ok(env.mainCalls.every(row => !row.request.reviewEventIds?.length));
  assert.ok(snapshot.seenAttempts.filter(row => row.acceptance === "failed").every(row => row.reviewReport?.includes("返回值缺少约定字段")));
  assert.deepEqual(createLoopPlusScheduler({ snapshot }).snapshot(), snapshot);
  assert.ok(env.attempts.every(row => snapshot.seenAttempts.find(item => item.attemptId === row.request.attemptId)?.repairOfAttemptId
    === row.request.subtaskId + "-attempt"));

  // Simulate a restart immediately after the verdict transaction, before any repair reservation.
  const saved = structuredClone(env.record());
  saved.loopPlus = env.verdictWrites.find(row => row.seenAttempts.filter(item => item.repairRequired).length === 5)!;
  const lowered = await hostFixture("verified", { saved, policyVerdict: () => "pass", decisionSubtaskMax: () => 1 });
  t.after(lowered.stop);
  await until(() => lowered.attempts.length === 1, "one automatic repair after lowering the limit");
  assert.deepEqual(lowered.attempts.map(item => item.request.subtaskId), ["beta"]);
  assert.equal(lowered.state().seenAttempts.filter(item => item.repairDispatch === "main").length, 4);

  limit = 4;
  const restored = await hostFixture("verified", { saved, cli: "grok", policyVerdict: () => "pass", decisionSubtaskMax: () => limit });
  t.after(restored.stop);
  await until(() => restored.attempts.length === 2, "only the original automatic reservations recovered");
  const dispatch = restored.mainCalls[0];
  assert.match(dispatch.request.modelPrompt, /等待返修.*delta.*gamma.*epsilon.*本轮可用名额 2/u);
  assert.doesNotMatch(dispatch.request.modelPrompt, /宿主正在自动履行返工义务.*delta/u);
  const buildRepair = (request: LoopPlusMainRequest, ids: string[]) => withDecisionHelperHome(home => {
    const context = helperContextFromPrompt(request.modelPrompt);
    const result = invokeDecisionHelper(home, ["build", "--status", "dispatch"], {
      context, fields: { repairSubtaskIds: ids, reportEventIds: context.reportEventIds },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  });
  const twoRepairs = buildRepair(dispatch.request, waiting.slice(0, 2));
  limit = 3; // Two selections fit the offered snapshot, but only one fits at commit.
  dispatch.respond(twoRepairs);
  await until(() => restored.mainCalls.length === 2, "lowered live limit rejects both selections");
  assert.equal(restored.attempts.length, 2);
  assert.deepEqual(restored.state().seenAttempts.filter(row => row.repairDispatch === "main").map(row => row.subtaskId), waiting);
  const retry = restored.mainCalls[1];
  assert.match(retry.request.modelPrompt, /等待返修.*本轮可用名额 1/u);
  retry.respond(buildRepair(retry.request, ["gamma"]));
  await until(() => restored.attempts.length === 3, "main-selected repair");
  const selected = restored.attempts[2].request;
  assert.equal(selected.subtaskId, "gamma");
  assert.deepEqual(selected.writeFiles, ["src/gamma.ts"]);
  assert.deepEqual(restored.state().seenAttempts.filter(row => row.repairDispatch === "main").map(row => row.subtaskId), ["delta", "epsilon"]);
  assert.ok(createLoopPlusScheduler({ snapshot: restored.state() }).getCompletionBlockers().includes("repair_required"));
});

test("Grok main accepts a current event and dispatches an earlier waiting repair with a new independent task", async t => {
  let limit = 1;
  const env = await hostFixture("verified", { cli: "grok", deliveriesOnly: true, decisionSubtaskMax: () => limit,
    policyVerdict: event => event.attemptId.endsWith("-attempt") ? "fail" : "inconclusive" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.attempts.length === 1, "one automatic repair");
  limit = 3;
  env.attempts[0].finish({ outcome: "completed", detail: "修复产物交付，等待主审。" });
  await until(() => Boolean(env.mainCalls[0]?.request.reviewEventId), "frozen repair verdict");
  const current = env.mainCalls[0];
  const reviewEventId = current.request.reviewEventId!;
  current.respond(JSON.stringify(withLoopPlusAcceptReviews({
    status: "accept", reviewEventId, progressPercent: 25, reportEventIds: current.request.reportEventIds,
    reviews: [{ reviewEventId, acceptance: "failed", reason: "缺少边界处理", repairGuidance: "补充边界处理并复验" }],
    repairSubtaskIds: ["epsilon"], independentSubtaskIds: ["docs"],
    subtasks: [{ id: "docs", taskType: "backend", title: "文档", prompt: "同步说明", writeFiles: ["docs/help.md"] }],
  })));
  await until(() => env.attempts.length === 4, "current repair, selected repair and independent work");
  assert.deepEqual(env.attempts.slice(1).map(row => row.request.subtaskId).sort(), ["beta", "docs", "epsilon"]);
  const selected = env.attempts.find(row => row.request.subtaskId === "epsilon")!.request;
  assert.deepEqual(selected.writeFiles, ["src/epsilon.ts"]);
  assert.equal(env.state().seenAttempts.find(row => row.attemptId === selected.attemptId)?.repairOfAttemptId, "epsilon-attempt");
  assert.equal(env.state().seenAttempts.filter(row => row.repairDispatch === "main").length, 3);
});

test("a live limit change takes effect on receipt and a freed slot waits for the main task to choose a repair", async (t) => {
  let limit = 5;
  const env = await hostFixture("verified", { cli: "grok", deliveriesOnly: true, decisionSubtaskMax: () => limit,
    policyVerdict: event => event.attemptId.endsWith("-attempt") ? "fail" : "pass" });
  t.after(env.stop);
  limit = 1;
  env.responses.resolve();
  await until(() => env.attempts.length === 1, "one automatic repair at the new limit");
  const first = env.attempts[0];
  assert.equal(first.request.subtaskId, "beta");
  assert.equal(env.mainCalls.length, 0);
  first.finish({ outcome: "completed", detail: "原任务修复完成并已复验。" });
  await until(() => env.mainCalls.length === 1, "main dispatch after the repaired delivery passes");
  assert.equal(env.state().seenAttempts.find(item => item.attemptId === first.request.attemptId)?.acceptance, "passed");
  assert.equal(env.attempts.length, 1);
  assert.equal(env.state().seenAttempts.filter(item => item.repairDispatch === "main").length, 4);
  const main = env.mainCalls[0];
  assert.match(main.request.modelPrompt, /等待返修.*epsilon/u);
  main.respond(JSON.stringify({ status: "dispatch", progressPercent: 40,
    subtasks: [{ id: "epsilon", title: "返修", taskType: "backend", prompt: "按个人报告复验。" }] }));
  await until(() => env.attempts.length === 2, "selected repair occupies the freed slot");
  assert.equal(env.attempts[1].request.subtaskId, "epsilon");
  assert.equal(env.state().seenAttempts.filter(item => item.repairDispatch === "main").length, 3);
});

test("a broken two-delivery slot leaves only those two for main review after sibling receipts settle", async t => {
  const env = await hostFixture("verified", { deliveriesOnly: true, policyVerdict: () => "pass", brokenSlot: "beta" });
  t.after(env.stop);
  const progress = env.host.getParallelReviewProgress(env.taskId)!;
  assert.deepEqual([progress.deliveries, progress.started, progress.slots], [5, 3, 3]);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 1, "partial slot settlement");
  assert.deepEqual(env.mainCalls[0].request.reviewEventIds, env.eventIds.slice(0, 2));
  assert.equal(env.state().seenAttempts.filter(row => row.acceptance === "passed").length, 3);
  assert.deepEqual(env.host.getParallelReviewProgress(env.taskId)?.fallback, [{ eventIds: env.eventIds.slice(0, 2), reason: "invalid-receipt" }]);
});

test("a mixed batch settles supported results and only asks the main model about the unresolved event", async (t) => {
  const env = await hostFixture("verified", { deliveriesOnly: true, policyVerdict: ({ subtaskId }) =>
    subtaskId === "beta" ? "inconclusive" : subtaskId === "alpha" ? "fail" : "pass" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.attempts.length === 1 && env.mainCalls.length === 1, "mixed-batch settlement");
  assert.equal(env.attempts[0].request.subtaskId, "alpha");
  assert.deepEqual(env.mainCalls[0].request.reviewEventIds, [env.eventIds[0]]);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, [env.eventIds[0]]);
  assert.equal(env.state().seenAttempts.filter(row => row.acceptance === "passed").length, 3);
});

test("an unconfirmed verdict write cannot launch a repair or consume the frozen batch", async (t) => {
  const env = await hostFixture("verified", { deliveriesOnly: true, policyVerdict: () => "fail", rejectVerdictWrite: true });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.record().status === "error", "failed persistence");
  assert.equal(env.attempts.length, 0);
  assert.ok(!env.state().seenAttempts.some(row => row.acceptance));
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds);
});

test("after four prior failures the next blocking receipt goes to main for root-cause review", async (t) => {
  const env = await hostFixture("verified", { deliveriesOnly: true, priorFailuresFor: "beta",
    policyVerdict: ({ subtaskId }) => subtaskId === "beta" ? "fail" : "pass" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 1, "root-cause review");
  assert.deepEqual(env.mainCalls[0].request.reviewEventIds, [env.eventIds[0]]);
  assert.match(env.mainCalls[0].request.modelPrompt, /repairAnalysis/);
  assert.equal(env.attempts.length, 0);
  assert.equal(env.state().seenAttempts.find(row => row.attemptId === "beta-attempt")?.acceptance, undefined);
});

test("parallel personal reports are committed before the first main decision and survive restart", async t => {
  const env = await hostFixture("verified", { finalReports: true, policyVerdict: () => "pass" });
  t.after(env.stop);
  assert.equal(env.mainCalls.length, 0);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 1, "main notified after commit");
  const checkNotice = (request: LoopPlusMainRequest) => {
    assert.deepEqual(request.reviewEventIds ?? [], []);
    assert.doesNotMatch(request.modelPrompt, evidenceLine);
    const notice = request.modelPrompt.match(/并行验收已完成[^\n]+\n([^\n]+)/u);
    assert.ok(notice);
    assert.deepEqual(JSON.parse(notice[1]).map((row: { attemptId: string; acceptance: string }) => [row.attemptId, row.acceptance]),
      ["beta", "alpha", "delta", "gamma", "epsilon"].map(id => [id + "-attempt", "passed"]));
  };
  checkNotice(env.mainCalls[0].request);
  const reports = env.state().seenAttempts.filter(row => row.parallelReviewed);
  assert.equal(reports.length, 5);
  assert.ok(reports.every(row => row.disposition === "reviewed" && row.checks?.length === 6 && row.reviewReport?.includes("交付满足本项派发")));
  const resumed = await hostFixture("verified", { finalReports: true, policyVerdict: () => "pass", saved: env.record() });
  t.after(resumed.stop);
  checkNotice(resumed.mainCalls[0].request);
  assert.equal(resumed.reviewers.length, 0);
});

test("only a slot without a formal report goes to ordinary review, siblings are notification-only", async t => {
  const env = await hostFixture("verified", { finalReports: true, deliveriesOnly: true, policyVerdict: () => "pass", brokenSlot: "beta" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 1, "ordinary review for failed slot");
  const request = env.mainCalls[0].request;
  assert.deepEqual(request.reviewEventIds, env.eventIds.slice(0, 2));
  assert.doesNotMatch(request.modelPrompt, evidenceLine);
  const notice = JSON.parse(request.modelPrompt.match(/并行验收已完成[^\n]+\n([^\n]+)/u)![1]);
  assert.deepEqual(notice.map((row: { subtaskId: string }) => row.subtaskId), ["delta", "gamma", "epsilon"]);
  assert.equal(env.state().seenAttempts.filter(row => row.parallelReviewed).length, 3);
});

test("one exhausted receipt in a two-delivery slot hands only that attempt to ordinary review", { timeout: 10_000 }, async t => {
  const env = await hostFixture("verified", { finalReports: true, deliveriesOnly: true, malformedReportFor: "alpha", policyVerdict: () => "pass" });
  t.after(env.stop);
  env.responses.resolve();
  await env.mainRequested;
  const [main] = env.mainCalls;
  assert.deepEqual(main.request.reviewEventIds, [env.eventIds[1]]);
  assert.deepEqual(env.state().seenAttempts.filter(row => row.parallelReviewed).map(row => row.subtaskId), ["beta", "delta", "gamma", "epsilon"]);
  assert.deepEqual(env.host.getParallelReviewProgress(env.taskId)?.fallback, [{ eventIds: [env.eventIds[1]], reason: "receipt-repair-exhausted" }]);
  const details = env.diagnosticRecords.filter(entry => entry.eventRef);
  assert.deepEqual(details.map(item => [item.reason, item.repairAttempt]), [
    ["receipt-json", 0], ["receipt-repair-requested", 0], ["receipt-fields", 1], ["receipt-repair-exhausted", 1],
  ]);
  assert.equal(new Set(details.map(item => item.eventRef)).size, 1);
  assert.ok(details[0].receiptFormat?.position?.column);
  assert.equal(details[2].receiptField, "reason");
  assert.doesNotMatch(JSON.stringify(details), /alpha|broken/u);
});

test("a reviewer can issue a fifth failed report with analysis and launch the original repair without a main verdict", async t => {
  const env = await hostFixture("verified", { finalReports: true, priorFailuresFor: "beta", policyVerdict: event => event.subtaskId === "beta" ? "fail" : "pass" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.attempts.length === 1, "repair after fifth failure");
  assert.equal(env.attempts[0].request.subtaskId, "beta");
  const failed = env.state().seenAttempts.find(row => row.attemptId === "beta-attempt");
  assert.equal(failed?.parallelReviewed, true);
  assert.equal(failed.acceptance, "failed");
  assert.match(failed.reviewReport!, /四次交付均缺少目标字段/u);
  assert.match(failed.repairGuidance!, /执行契约用例并核对字段/u);
  assert.ok(env.mainCalls.every(call => !call.request.reviewEventIds?.length));
});
