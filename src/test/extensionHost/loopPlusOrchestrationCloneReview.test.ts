import assert = require("node:assert/strict");
import test = require("node:test");
import timers = require("node:timers/promises");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import {
  createLoopPlusOrchestrationHost,
  type LoopPlusAttemptRequest,
  type LoopPlusAttemptResult,
  type LoopPlusMainRequest,
  type LoopPlusOrchestrationCloneReview,
  type LoopPlusOrchestrationDeps,
} from "../../extensionHost/loopPlusOrchestration";
import { reviewWithEvidence } from "../../extensionHost/loopPlusReviewEvidence";
import type { NativeReviewPermit } from "../../extensionHost/loopPlusReviewPermit";
import { buildLoopPlusMainModelPrompt } from "../../extensionHost/loopPlusPromptBuilders";
import { LoopPlusCloneReviewIntegration, type LoopPlusCloneReviewGate } from "../../extensionHost/loopplusclonereviewintegration";
import type { VerifiedCloneReviewSession, VerifiedCloneReviewTransport } from "../../extensionHost/loopplusclonereviewrunner";
import { cloneReviewDefinitions, CLONE_REVIEW_READY_TIMEOUT_MS, CLONE_REVIEW_EVENT_MAX, CLONE_REVIEW_EVENTS_PER_SESSION, type CloneReviewMaterial, type CloneReviewRoute, type CloneReviewVerdict } from "../../loopplusclonereview";
import { loopPlusReviewTaskRef, type ReviewDiagnosticSink } from "../../extensionHost/loopplusclonereviewdiagnostics";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler, type LoopPlusSchedulerSnapshot } from "../../loopPlusScheduler";
import type { LoopTaskRecord } from "../../loopTaskStore";
import { LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES } from "../../loopPlusAcceptancePlan";
import { LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION } from "../../loopPlusAcceptancePolicy";
import { loopPlusReviewVerdictFixture, loopPlusAcceptanceChecksFixture, withLoopPlusAcceptReviews } from "../loopPlusAcceptFixture";
import { helperContextFromPrompt, invokeDecisionHelper, withDecisionHelperHome } from "../loopPlusDecisionHelperFixture";

const route: CloneReviewRoute = {
  cli: "codex", configId: "a".repeat(64), model: "review-model", thinking: "high", mainSessionId: "main-session",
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

async function until(check: () => boolean, label: string, maxPolls = 100): Promise<void> {
  for (let turn = 0; turn < maxPolls; turn += 1) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
  assert.fail(`Host did not reach ${label}`);
}

function acceptance(request: LoopPlusMainRequest): string {
  return JSON.stringify(withLoopPlusAcceptReviews({
    status: "accept", reviewEventIds: request.reviewEventIds, reportEventIds: request.reportEventIds,
    progressPercent: 30, progressEstimate: { delivered: 30, implementation: 70, verification: 0, rework: 0 }, subtasks: [],
  }));
}

function parallelReviewDecision(request: LoopPlusMainRequest): string {
  const result = withDecisionHelperHome(home => {
    const context = helperContextFromPrompt(request.modelPrompt);
    const eventIds = context.reviews.map(review => review.eventId);
    return invokeDecisionHelper(home, ["build", "--status", "parallel_review"], {
      context,
      fields: {
        ...(eventIds.length === 1 ? { reviewEventId: eventIds[0] } : { reviewEventIds: eventIds }),
        progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 },
      },
    });
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

async function hostFixture(mode: "verified" | "off" | "unsupported" | "missing-material" | "startup-failed" | "failure" | "route-drift" | "timeout" | "mixed-attempts" | "active-sibling" = "verified",
  options: Partial<Pick<LoopPlusOrchestrationCloneReview, "readGate" | "openReviewerTab" | "awaitRouteVerification" | "refreshRoute" | "observeVersion" | "needsRecoveryBinding" | "timeoutMs">> & {
    nativePermit?: NativeReviewPermit;
    unconfirmedPair?: boolean;
    brokenSlot?: string;
    waitForReviewer?: (eventIds: readonly string[], signal: AbortSignal) => Promise<void>;
    finalReports?: boolean;
    malformedReportFor?: string;
    policyVerdict?: (event: CloneReviewMaterial["event"]) => CloneReviewVerdict;
    decisionSubtaskMax?: () => number;
    mainHasStarted?: () => boolean;
    saved?: LoopTaskRecord;
    completedIds?: string[];
    dependencies?: Record<string, string[]>;
    contendFirstRepairRead?: boolean;
    resumeCommittedRepairs?: boolean;
    configureSeed?: (record: LoopTaskRecord) => void;
    priorFailuresFor?: string;
    priorFailureCount?: number;
    firstRepairWaived?: boolean;
    rejectVerdictWrite?: boolean;
    reportStore?: Pick<LoopPlusOrchestrationDeps, "archiveReviewerReport" | "writeReviewReport">;
    cli?: "codex" | "grok" | "pi"; recovered?: boolean; interruptFirstMain?: boolean; deliveriesOnly?: boolean;
    activeSubtaskIds?: readonly string[];
  } = {}) {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
  const completedSubtaskIds = options.completedIds ?? (options.unconfirmedPair ? ["beta", "alpha", "delta", "gamma"] : ["beta", "alpha", "delta", "gamma", "epsilon"]);
  const eventIds = completedSubtaskIds.map((subtaskId, index) => {
    const attemptId = `${subtaskId}-attempt`;
    scheduler.dispatch([{ subtaskId, attemptId, title: subtaskId, writeFiles: [`src/${subtaskId}.ts`], dependsOn: options.dependencies?.[subtaskId] }]);
    assert.equal(scheduler.finish({ subtaskId, attemptId,
      outcome: options.unconfirmedPair && index < 2 ? "unconfirmed" : mode === "mixed-attempts" && subtaskId === "alpha" ? "stopped" : "completed",
    }).applied, true);
    return buildLoopPlusFinishEventId(subtaskId, attemptId);
  });
  assert.equal(scheduler.requeueCurrentReview().requeued, true);
  const reportEventId = buildLoopPlusFinishEventId("report", "report-attempt");
  if (options.deliveriesOnly === false) {
    scheduler.dispatch([{ subtaskId: "report", attemptId: "report-attempt", title: "report", writeFiles: [], requiresAcceptance: false }]);
    assert.equal(scheduler.finish({ subtaskId: "report", attemptId: "report-attempt", outcome: "completed" }).applied, true);
    scheduler.enqueueUserMessage("FROZEN_MESSAGE_67");
  }
  if (options.recovered) scheduler.prepareReviewBatch(9, true);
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
        id: subtaskId, title: subtaskId, dependsOn: options.dependencies?.[subtaskId], prompt: `Implement ${subtaskId}`, writeFiles: [`src/${subtaskId}.ts`],
        status: "completed" as const, summary: `${subtaskId} delivered`,
      })),
      { id: "report", title: "report", prompt: "Write report", status: "completed", summary: "Report completed", requiresAcceptance: false },
      ...(mode === "active-sibling" ? [{ id: "still-running", title: "Still running", prompt: "Read-only analysis", status: "running" as const,
        taskType: "general" as const, writeFiles: [] }] : []),
    ],
    rounds: [], supplementalRequirements: [], completionRoundSummaries: [], completionRequirementCoverage: [],
  };
  options.configureSeed?.(record);
  if (options.saved) record = structuredClone(options.saved);
  if (options.priorFailuresFor) {
    const id = options.priorFailuresFor;
    (record.loopPlus as LoopPlusSchedulerSnapshot).seenAttempts.unshift(...Array.from({ length: options.priorFailureCount ?? 1 }, (_, i) => ({
      subtaskId: id, attemptId: id + "-previous-" + i, disposition: "reviewed" as const,
      outcome: "completed" as const, acceptance: "failed" as const, acceptanceReason: "此前的交付缺少字段。",
      ...(i === 0 && options.firstRepairWaived ? { noRepairReason: "当时免返工" } : {}),
    })));
  }
  function save(patch: Partial<LoopTaskRecord>) {
    const next = { ...record, ...patch };
    record = options.policyVerdict ? JSON.parse(JSON.stringify(next)) : next;
    return record;
  }
  const savedReviewReports = new Map<string, string>();
  const verdictWrites: LoopPlusSchedulerSnapshot[] = [];
  const mainCalls: Array<{ request: LoopPlusMainRequest; respond: (raw: string | null) => void }> = [];
  const attempts: Array<{ request: LoopPlusAttemptRequest; finish: (result: LoopPlusAttemptResult) => void }> = [];
  const notices: unknown[] = [];
  const diagnosticRecords: Array<Parameters<ReviewDiagnosticSink>[1] & { event: string }> = [];
  const frozen: Parameters<LoopPlusOrchestrationCloneReview["readFrozenSnapshot"]>[0][] = [];
  const reviewers: Array<{ signal: AbortSignal; disposed: boolean }> = [];
  const reviewerBatches: string[][] = [];
  const parallelReviewChanges: boolean[] = [];
  const responses = deferred<void>();
  const firstResponse = deferred<void>();
  let activeRoute = { ...route, cli: record.cli };
  let completedResponses = 0;
  let contendRead = options.contendFirstRepairRead;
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
    ...(options.contendFirstRepairRead ? { delay: async () => {} } : {}),
    readTask: (taskId, readOptions) => {
      if (contendRead && readOptions?.onUnavailable && (record.loopPlus as LoopPlusSchedulerSnapshot).running
        .some(item => item.attemptId.startsWith("lp") && item.subtaskId.startsWith("repair-"))) {
        contendRead = false;
        readOptions.onUnavailable("identity-lock-present");
        return null;
      }
      return taskId === record.id ? record : null;
    },
    createTask: () => assert.fail("Fixture resumes an existing running task"),
    updateTask: (taskId, patch) => taskId === record.id ? save(patch) : null,
    archiveReviewerReport: (taskId, eventId, report) => {
      options.reportStore?.archiveReviewerReport?.(taskId, eventId, report);
      savedReviewReports.set(eventId, report);
    },
    writeReviewReport: options.reportStore?.writeReviewReport,
    appendMessage: (_target, message) => { notices.push(message); },
    appendSubtaskChat: (_target, notice) => { notices.push(notice); },
    appendAcceptancePlanChat: (_taskId, section) => { notices.push(section); },
    log: (event, payload) => { notices.push({ event, payload }); },
    canAutoResumeMain: (_task, _target, threadId) => options.interruptFirstMain === true && threadId === route.mainSessionId,
    hasActiveSubtask: (_taskId, subtaskId) => options.activeSubtaskIds?.includes(subtaskId) ?? false,
    runMain(request) {
      const response = deferred<string | null>();
      mainCalls.push({ request, respond: response.resolve });
      const interrupted = options.interruptFirstMain && mainCalls.length === 1;
      return { promise: response.promise, abort: () => response.resolve(null), hasStarted: options.mainHasStarted ?? (() => true), getReviewPermit: () => options.nativePermit,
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
      readGate: options.readGate ?? (() => ({ enabled: mode !== "off", unavailable: mode === "unsupported" ? "unverified-cli" : undefined, currentRoute: activeRoute,
        verified: mode === "unsupported" ? undefined : { route: activeRoute, confinement: "frozen-input-only/no-writes" } })),
      readFrozenSnapshot(input) {
        frozen.push(input);
        if (mode === "missing-material") return undefined;
        const frozenInput = snapshot(input, !!options.policyVerdict);
        return options.finalReports ? { ...frozenInput, materials: frozenInput.materials.map(material => ({ ...material,
          reportPolicyVersion: LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION, priorAcceptanceFailures: material.event.subtaskId === options.priorFailuresFor ? options.priorFailureCount ?? 1 : 0 })) } : frozenInput;
      },
      isCurrent: (request, owner) => request.parentTaskId === record.id && owner.target.sessionId === activeRoute.mainSessionId
        && JSON.stringify(request.route) === JSON.stringify(activeRoute)
        && request.snapshot.id === "snapshot" && frozen.some(input => input.reviewRunId === request.reviewRunId),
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
              reviewerBatches.push(materials.map(({ event }) => event.eventId));
              const firstDriftingSlot = mode === "route-drift" && materials[0].event.subtaskId === completedSubtaskIds[0];
              if (options.waitForReviewer) await options.waitForReviewer(materials.map(({ event }) => event.eventId), signal);
              else await (firstDriftingSlot ? firstResponse : responses).promise;
              completedResponses += 1;
              if (materials.some(({ event }) => event.subtaskId === options.brokenSlot)) { yield Buffer.from("[]"); return; }
              if (options.finalReports) {
                assert.match(prompt, /最终个人验收报告/u);
                const reports = materials.map(({ event, priorAcceptanceFailures }) => {
                  const failed = options.policyVerdict?.(event) === "fail";
                  const reason = failed ? "冻结交付缺少可复验的契约结果" : "交付满足本项派发与全部必要检查";
                  return { ...event, ...binding, report: { reviewEventId: event.eventId, acceptance: failed ? "failed" : "passed", reason,
                    checks: loopPlusAcceptanceChecksFixture(failed ? { "dispatched work": { passed: false, detail: reason } } : {}),
                    acceptancePlanResults: [], ...(failed ? { repairGuidance: "补上契约用例并交付复验结果。" } : {}),
                    ...(failed && priorAcceptanceFailures ? { repairAnalysis: { requirementGap: "本轮仍缺少目标字段。",
                      failedApproach: "先前只调整了提示文案。", verification: "执行契约用例并核对字段。" } } : {}) } };
                });
                if (options.malformedReportFor) {
                  const reply = await reviewWithEvidence(prompt, async (_prompt: string) => {
                    return reports.map(row => ["buildReceipt " + row.eventId,
                      row.subtaskId === options.malformedReportFor ? '{"broken"' : JSON.stringify(row), "endReceipt"].join("\n")).join("\n");
                  }, slot);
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
                    const defs = cloneReviewDefinitions(id, LOOP_PLUS_CURRENT_ACCEPTANCE_POLICY_VERSION);
                    if (verdict === "pass") return { criterionId: id, verdict, evidenceIds: [evidenceId],
                      ratings: [["pass", evidenceId, "交付报告逐项给出了范围和验证结果", defs.map(def => def.id)]] };
                    if (verdict === "fail" && id === "dispatched-work") return { criterionId: id, verdict, evidenceIds: [evidenceId],
                      ratings: [["fail", evidenceId, "返回值缺少约定字段", ["required_delivery"]]] };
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
  if (!options.resumeCommittedRepairs) await until(() => mainCalls.length > 0, "main request");
  return {
    host, taskId, run, mainCalls, attempts, notices, frozen, reviewers, reviewerBatches, responses, firstResponse, eventIds, reportEventId, parallelReviewChanges,
    diagnosticRecords, verdictWrites, savedReviewReports,
    record: () => record, state: () => record.loopPlus as LoopPlusSchedulerSnapshot, completedResponses: () => completedResponses,
    changeRoute: (next: CloneReviewRoute) => { activeRoute = next; },
    stop: () => host.stopParent(taskId),
  };
}

const evidenceLine = /^LOOP_PLUS_CLONE_REVIEW_EVIDENCE (.+)$/m;
const dispatchWindow = /One-time dispatch-first check/;

for (const count of [1, 2, 3, 4, 9, 10]) {
  test(`${count} ready deliveries start bounded reviewers immediately and retain the next FIFO prefix`, async t => {
    const env = await hostFixture("verified", {
      deliveriesOnly: true, finalReports: true, policyVerdict: () => "pass",
      completedIds: Array.from({ length: count }, (_, i) => `boundary-${i}`),
    });
    t.after(env.stop);
    const frozen = env.eventIds.slice(0, 9);
    checkRequest(env.mainCalls[0].request, frozen);
    await authorizeReview(env);
    const expectedSizes = ({ 1: [1], 2: [1, 1], 3: [1, 1, 1], 4: [2, 1, 1], 9: [3, 3, 3], 10: [3, 3, 3] } as Record<number, number[]>)[count];
    await until(() => env.reviewerBatches.length === expectedSizes.length, "all available reviewer slots without more deliveries");
    assert.deepEqual(env.reviewerBatches.map(ids => ids.length), expectedSizes);
    assert.deepEqual(env.reviewerBatches.flat(), frozen);
    assert.equal(env.reviewers.filter(row => !row.disposed).length, expectedSizes.length);
    assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), frozen);
    assert.equal(env.completedResponses(), 0, "all reviewers are simultaneously waiting for receipts");
    assert.deepEqual(env.state().frozenCloneReviewEventIds, frozen);
    assert.deepEqual(env.state().reviewQueue.slice(frozen.length - 1).map(row => row.eventId), env.eventIds.slice(9));
    env.responses.resolve();
    await until(() => env.state().seenAttempts.filter(row => row.disposition === "reviewed").length === frozen.length, "frozen reports committed");
    if (count === 10) {
      await until(() => env.mainCalls.length === 2, "tenth delivery offered as the next frozen prefix");
      checkRequest(env.mainCalls[1].request, env.eventIds.slice(9));
      assert.equal(env.reviewers.length, 3, "a new batch requires its own main authorization");
      await authorizeReview(env, 1);
      await until(() => env.state().seenAttempts.every(row => row.disposition === "reviewed"), "tenth report committed");
      assert.deepEqual(env.reviewerBatches[3], env.eventIds.slice(9));
    }
    assert.ok(env.reviewers.every(row => row.disposed));
    assert.deepEqual(env.state().seenAttempts.map(row => [row.acceptance, row.parallelReviewed]), Array(count).fill(["passed", true]));
  });
}

test("late deliveries cannot expand a frozen singleton and fan out in the next authorized batch", async t => {
  const late = ["late-a", "late-b", "late-c"];
  const gates = [deferred<void>(), deferred<void>()];
  const env = await hostFixture("verified", {
    completedIds: ["first"], deliveriesOnly: true, finalReports: true, policyVerdict: () => "pass",
    activeSubtaskIds: late,
    configureSeed(record) {
      const scheduler = createLoopPlusScheduler({ snapshot: record.loopPlus, maxConcurrency: 3 });
      for (const id of late) {
        scheduler.dispatch([{ subtaskId: id, attemptId: `${id}-attempt`, title: id, writeFiles: [] }]);
        record.subTasks.push({ id, title: id, prompt: id, status: "running", writeFiles: [] });
      }
      record.loopPlus = scheduler.snapshot();
    },
    waitForReviewer: ids => gates[ids.includes(buildLoopPlusFinishEventId("first", "first-attempt")) ? 0 : 1].promise,
  });
  t.after(() => { gates.forEach(gate => gate.resolve()); env.stop(); });
  checkRequest(env.mainCalls[0].request, env.eventIds);
  for (const id of late) env.host.reportAttempt(env.taskId, { subtaskId: id, attemptId: `${id}-attempt`, outcome: "completed" });
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds);
  await authorizeReview(env);
  await until(() => env.reviewerBatches.length === 1, "singleton starts immediately");
  assert.deepEqual(env.reviewerBatches, [env.eventIds]);
  await until(() => env.mainCalls.length === 2, "late deliveries offered while the first reviewer is running");
  const lateEvents = late.map(id => buildLoopPlusFinishEventId(id, `${id}-attempt`));
  checkRequest(env.mainCalls[1].request, lateEvents);
  await authorizeReview(env, 1);
  await until(() => env.reviewerBatches.length === 3, "two late reviewers use the remaining seats");
  assert.equal(env.reviewers.filter(row => !row.disposed).length, 3);
  gates[1].resolve();
  await until(() => lateEvents.every(id => env.savedReviewReports.has(id)), "later reports persisted before the first batch finishes");
  assert.deepEqual(env.reviewerBatches.slice(1), lateEvents.map(id => [id]));
  assert.ok(env.state().seenAttempts.every(row => row.disposition === "finished"));
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds);
  gates[0].resolve();
  await until(() => env.state().seenAttempts.every(row => row.disposition === "reviewed"), "both batches settled exactly once");
  assert.deepEqual(env.reviewerBatches.flat(), [...env.eventIds, ...lateEvents]);
});

for (const cli of ["codex", "grok"] as const) {
  test(`${cli} three consecutive full frozen batches fan out to three reviewers and settle in FIFO order`, async t => {
    const gates = Array.from({ length: 9 }, () => deferred<void>());
    const starts: string[][] = [];
    const finishes: number[] = [];
    const timeline: string[] = [];
    let active = 0;
    let peak = 0;
    const env = await hostFixture("verified", {
      cli, deliveriesOnly: true, finalReports: true, policyVerdict: () => "pass",
      completedIds: Array.from({ length: 27 }, (_, i) => `fifo-${i}`),
      async waitForReviewer(ids) {
        const slot = starts.length;
        starts.push([...ids]);
        timeline.push(`start:${slot}`);
        peak = Math.max(peak, ++active);
        try { await gates[slot].promise; }
        finally { active--; finishes.push(slot); timeline.push(`receipt:${slot}`); }
      },
    });
    t.after(() => { gates.forEach(gate => gate.resolve()); env.stop(); });
    const settled: string[] = [];
    for (let batchIndex = 0; batchIndex < 3; batchIndex++) {
      await until(() => env.mainCalls.length === batchIndex + 1, `batch ${batchIndex + 1} authorization`);
      const expected = env.eventIds.slice(batchIndex * 9, batchIndex * 9 + 9);
      checkRequest(env.mainCalls[batchIndex].request, expected);
      assert.equal(starts.length, batchIndex * 3, "next batch has not started before authorization");
      await authorizeReview(env, batchIndex);
      await until(() => starts.length === (batchIndex + 1) * 3, `batch ${batchIndex + 1} three live reviewers`);
      assert.equal(active, 3);
      assert.equal(env.reviewers.filter(row => !row.disposed).length, 3);
      assert.deepEqual(starts.slice(batchIndex * 3).map(ids => ids.length), [3, 3, 3]);
      assert.deepEqual(starts.slice(batchIndex * 3).flat(), expected);
      assert.deepEqual(env.state().frozenCloneReviewEventIds, expected);
      // Finish slots in a different order; no later batch may overtake the held receipt.
      for (const slot of [2, 0]) {
        gates[batchIndex * 3 + slot].resolve();
        await until(() => env.reviewers[batchIndex * 3 + slot].disposed, "out-of-order slot closed");
        assert.equal(starts.length, (batchIndex + 1) * 3);
        assert.deepEqual(env.state().seenAttempts.filter(row => row.disposition === "reviewed").map(row =>
          buildLoopPlusFinishEventId(row.subtaskId, row.attemptId)), settled);
        assert.deepEqual(env.state().frozenCloneReviewEventIds, expected);
      }
      gates[batchIndex * 3 + 1].resolve();
      settled.push(...expected);
      await until(() => env.state().seenAttempts.filter(row => row.disposition === "reviewed").length === settled.length,
        `batch ${batchIndex + 1} FIFO settlement`);
      timeline.push(`settle:${batchIndex}`);
      assert.equal(active, 0);
      assert.deepEqual(env.state().seenAttempts.filter(row => row.disposition === "reviewed").map(row =>
        buildLoopPlusFinishEventId(row.subtaskId, row.attemptId)), settled);
    }
    assert.equal(peak, 3);
    assert.deepEqual(starts.flat(), env.eventIds);
    assert.equal(new Set(starts.flat()).size, 27);
    assert.deepEqual(finishes, [2, 0, 1, 5, 3, 4, 8, 6, 7]);
    assert.deepEqual(timeline, [0, 1, 2].flatMap(batchIndex => [
      ...[0, 1, 2].map(slot => `start:${batchIndex * 3 + slot}`),
      ...[2, 0, 1].map(slot => `receipt:${batchIndex * 3 + slot}`), `settle:${batchIndex}`,
    ]));
    assert.equal(env.state().currentReview, null);
    assert.deepEqual(env.state().reviewQueue, []);
    assert.ok(env.state().seenAttempts.every(row => row.parallelReviewed && row.acceptance === "passed"));
    assert.ok(env.reviewers.every(row => row.disposed));
    t.diagnostic(JSON.stringify({ cli, assignments: starts, peak, timeline }));
  });
}

for (const cli of ["codex", "grok", "pi"] as const) {
  test(`${cli} main JSON decision starts three reviewer slots in one frozen batch and then advances the FIFO`, async t => {
    const completedIds = Array.from({ length: CLONE_REVIEW_EVENT_MAX + 1 }, (_, index) => `delivery-${index}`);
    const env = await hostFixture("verified", {
      cli, deliveriesOnly: true, completedIds,
    });
    t.after(env.stop);

    const first = env.mainCalls[0];
    const firstBatch = env.eventIds.slice(0, CLONE_REVIEW_EVENT_MAX);
    assert.deepEqual(first.request.reviewEventIds, firstBatch);
    assert.match(first.request.modelPrompt, /选择 parallel_review，按原序回填冻结事件 ID，并根据实际工作量填写 progressEstimate/u);
    assert.equal(helperContextFromPrompt(first.request.modelPrompt).allowParallelReview, true,
      JSON.stringify({ statuses: helperContextFromPrompt(first.request.modelPrompt).statuses, reviewers: env.reviewers.length }));
    assert.equal(env.reviewers.length, 0, "reviewers wait for the main decision");

    first.respond(parallelReviewDecision(first.request));
    await until(() => env.reviewers.length === 3 && env.reviewerBatches.length === 3, "three reviewer batches");
    assert.deepEqual(env.reviewerBatches.map(batch => batch.length), Array(3).fill(CLONE_REVIEW_EVENTS_PER_SESSION));
    assert.deepEqual(env.reviewerBatches.flat(), firstBatch);
    await until(() => env.mainCalls.length === 2, "next authorization overlaps the first batch");
    const next = env.mainCalls[1];
    assert.deepEqual(next.request.reviewEventIds, [env.eventIds[CLONE_REVIEW_EVENT_MAX]]);
    await authorizeReview(env, 1);
    assert.equal(env.reviewers.length, 3, "second batch waits for a shared seat");
    env.responses.resolve();
    await until(() => env.mainCalls.length === 3, "main verdict for the first batch");
    const verdict = env.mainCalls[2];
    assert.deepEqual(verdict.request.reviewEventIds, firstBatch);
    assert.match(verdict.request.modelPrompt, evidenceLine);
    verdict.respond(acceptance(verdict.request));
    await until(() => env.mainCalls.length === 4, "second batch verdict follows the first commit");
    assert.deepEqual(env.mainCalls[3].request.reviewEventIds, next.request.reviewEventIds);
    assert.deepEqual(env.reviewerBatches[3], next.request.reviewEventIds);
  });

  test(`${cli} failed reviewer creation queues the overflow and caps each ordinary verdict`, async t => {
    const env = await hostFixture("startup-failed", {
      cli, deliveriesOnly: true,
      completedIds: Array.from({ length: CLONE_REVIEW_EVENT_MAX }, (_, index) => `delivery-${index}`),
    });
    t.after(env.stop);

    const first = env.mainCalls[0];
    const frozen = first.request.reviewEventIds;
    assert.ok(frozen);
    assert.equal(frozen.length, CLONE_REVIEW_EVENT_MAX);
    assert.equal(env.reviewers.length, 0);
    first.respond(parallelReviewDecision(first.request));
    await until(() => env.mainCalls.length === 2, "main acceptance fallback");

    const fallback = env.mainCalls[1];
    assert.deepEqual(fallback.request.reviewEventIds, frozen.slice(0, 4));
    assert.deepEqual(env.state().frozenCloneReviewEventIds, frozen.slice(0, 4));
    assert.deepEqual(env.state().reviewQueue.slice(3).map(row => row.eventId), frozen.slice(4));
    assert.match(fallback.request.modelPrompt, /并行验收未能启动/u);
    assert.match(fallback.request.modelPrompt, /thread-fork-binding-check/u);
    assert.doesNotMatch(fallback.request.modelPrompt, /可选择 parallel_review/u);
    assert.doesNotMatch(fallback.request.modelPrompt, evidenceLine);
    // A response to the old nine-item request cannot settle the new ordinary prefix.
    fallback.respond(acceptance(first.request));
    await until(() => env.mainCalls.length === 3, "retry of bounded ordinary review");
    assert.ok(env.state().seenAttempts.every(row => row.disposition === "finished"));
    const retry = env.mainCalls[2];
    checkRequest(retry.request, frozen.slice(0, 4));
    assert.ok(!helperContextFromPrompt(retry.request.modelPrompt).statuses.includes("parallel_review"));
    retry.respond(acceptance(retry.request));
    await until(() => env.mainCalls.length === 4, "next decision for five waiting deliveries");
    const next = env.mainCalls[3];
    checkRequest(next.request, frozen.slice(4));
    assert.ok(helperContextFromPrompt(next.request.modelPrompt).allowParallelReview);
    await authorizeReview(env, 3);
    await until(() => env.mainCalls.length === 5, "bounded ordinary request after the next native startup failed");
    assert.equal(env.state().seenAttempts.filter(row => row.disposition === "reviewed").length, 4);
    const ordinary = env.mainCalls[4];
    checkRequest(ordinary.request, frozen.slice(4, 8));
    assert.deepEqual(env.state().frozenCloneReviewEventIds, ordinary.request.reviewEventIds);
    assert.ok(!helperContextFromPrompt(ordinary.request.modelPrompt).allowParallelReview);
    ordinary.respond(acceptance(ordinary.request));
    await until(() => env.mainCalls.length === 6, "final delivery with no new arrivals");
    const last = env.mainCalls[5];
    checkRequest(last.request, frozen.slice(8));
    const lastFallback = await authorizeAndWaitForFallback(env, 5, frozen.slice(8), /thread-fork-binding-check/u);
    lastFallback.respond(acceptance(lastFallback.request));
    await until(() => env.state().seenAttempts.every(row => row.disposition === "reviewed"), "all nine accepted");
    assert.deepEqual(env.state().reviewQueue, []);
    assert.equal(env.reviewers.length, 0);
  });
}

test("the main task offers stopped deliveries to parallel review", async t => {
  const env = await hostFixture("mixed-attempts", { cli: "codex", deliveriesOnly: true, completedIds: ["alpha"] });
  t.after(env.stop);
  assert.ok(helperContextFromPrompt(env.mainCalls[0].request.modelPrompt).statuses.includes("parallel_review"));
  env.mainCalls[0].respond(parallelReviewDecision(env.mainCalls[0].request));
  await until(() => env.reviewers.length === 1, "stopped delivery reviewed in parallel");
  assert.deepEqual(env.frozen[0].events.map(event => event.eventId), env.eventIds);
});

test("restoring a fallback keeps the current four ordinary and selects the next parallel batch from the live queue", async t => {
  const completedIds = Array.from({ length: 10 }, (_, index) => `delivery-${index}`);
  const env = await hostFixture("startup-failed", { completedIds });
  t.after(env.stop);
  await authorizeReview(env);
  await until(() => env.mainCalls.length === 2, "ordinary handoff saved");
  const restored = await hostFixture("verified", { saved: env.record(), completedIds });
  t.after(restored.stop);
  const first = restored.mainCalls[0];
  checkRequest(first.request, env.eventIds.slice(0, 4));
  assert.ok(!helperContextFromPrompt(first.request.modelPrompt).allowParallelReview);
  first.respond(acceptance(first.request));
  await until(() => restored.mainCalls.length === 2, "next batch after restart");
  const next = restored.mainCalls[1];
  checkRequest(next.request, env.eventIds.slice(4));
  assert.ok(helperContextFromPrompt(next.request.modelPrompt).statuses.includes("parallel_review"));
  assert.equal(restored.reviewers.length, 0);
  next.respond(parallelReviewDecision(next.request));
  await until(() => restored.reviewerBatches.length === 3, "newly authorized parallel review");
  assert.deepEqual(restored.reviewerBatches.flat(), env.eventIds.slice(4));
});

test("deliveries arriving during the first four ordinary reviews join the overflow in the next decision", async t => {
  const completedIds = Array.from({ length: 9 }, (_, index) => `delivery-${index}`);
  const late = ["late-one", "late-two"];
  const env = await hostFixture("startup-failed", { completedIds, activeSubtaskIds: late, configureSeed(record) {
    const scheduler = createLoopPlusScheduler({ snapshot: record.loopPlus });
    for (const id of late) {
      scheduler.dispatch([{ subtaskId: id, attemptId: id + "-attempt", title: id, writeFiles: [] }]);
      record.subTasks.push({ id, title: id, prompt: id, status: "running", writeFiles: [] });
    }
    record.loopPlus = scheduler.snapshot();
  } });
  t.after(env.stop);
  await authorizeReview(env);
  await until(() => env.mainCalls.length === 2, "first ordinary request");
  const first = env.mainCalls[1];
  const active = env.eventIds.slice(0, 4);
  const waiting = [...env.eventIds.slice(4), ...late.map(id => buildLoopPlusFinishEventId(id, id + "-attempt"))];
  for (const id of late) env.host.reportAttempt(env.taskId, { subtaskId: id, attemptId: id + "-attempt", outcome: "completed" });
  checkRequest(first.request, active);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, active);
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), active);
  assert.deepEqual(env.state().reviewQueue.slice(3).map(row => row.eventId), waiting);
  assert.ok(env.state().reviewQueue.slice(3).every(row => !row.mainReviewOnly));
  first.respond(acceptance(first.request));
  await until(() => env.mainCalls.length === 3, "decision for the five waiting and two newly arrived deliveries");
  const next = env.mainCalls[2];
  checkRequest(next.request, waiting);
  assert.ok(helperContextFromPrompt(next.request.modelPrompt).allowParallelReview);
  next.respond(parallelReviewDecision(next.request));
  await until(() => env.mainCalls.length === 4, "another fallback on the current queue");
  const second = env.mainCalls[3];
  checkRequest(second.request, waiting.slice(0, 4));
  second.respond(acceptance(second.request));
  await until(() => env.mainCalls.length === 5, "one original and two new deliveries");
  const last = env.mainCalls[4];
  checkRequest(last.request, waiting.slice(4));
  const lastFallback = await authorizeAndWaitForFallback(env, 4, waiting.slice(4), /thread-fork-binding-check/u);
  lastFallback.respond(acceptance(lastFallback.request));
  await until(() => env.state().seenAttempts.every(row => row.disposition === "reviewed"), "all eleven accepted");
});

test("an older nine-event freeze resumes in bounded ordinary batches when parallel review is disabled", async t => {
  const completedIds = Array.from({ length: 9 }, (_, index) => `delivery-${index}`);
  const env = await hostFixture("off", { recovered: true, completedIds });
  t.after(env.stop);
  checkRequest(env.mainCalls[0].request, env.eventIds.slice(0, 4));
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds.slice(0, 4));
  assert.deepEqual(env.state().reviewQueue.slice(3).map(row => row.eventId), env.eventIds.slice(4));
  assert.equal(env.reviewers.length, 0);
});

function checkRequest(request: LoopPlusMainRequest, events: readonly string[], reportEventId?: string): void {
  assert.equal(request.kind, "review");
  assert.deepEqual(request.reviewEventIds, events);
  assert.deepEqual(request.reportEventIds, reportEventId ? [reportEventId] : []);
  assert.equal(request.userMessageCount, reportEventId ? 1 : 0);
}

async function authorizeReview(env: Awaited<ReturnType<typeof hostFixture>>, index = 0): Promise<void> {
  await until(() => !!env.mainCalls[index], "main decision for the frozen batch");
  const call = env.mainCalls[index];
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId).filter(id => call.request.reviewEventIds?.includes(id)), [], "a frozen batch is not active reviewer work before the JSON decision");
  call.respond(parallelReviewDecision(call.request));
}

async function authorizeAndWaitForFallback(env: Awaited<ReturnType<typeof hostFixture>>, index: number,
  eventIds: readonly string[], reason: RegExp) {
  await authorizeReview(env, index);
  await until(() => !!env.mainCalls[index + 1], "ordinary request after the authorized native attempt");
  const call = env.mainCalls[index + 1];
  checkRequest(call.request, eventIds);
  assert.ok(!helperContextFromPrompt(call.request.modelPrompt).allowParallelReview);
  assert.match(call.request.modelPrompt, reason);
  return call;
}

test("review admission displays preparation without counting frozen deliveries as active reviewers", async t => {
  const admission = deferred<boolean>();
  const binding = {};
  let mainStarted = true;
  const env = await hostFixture("verified", {
    mainHasStarted: () => mainStarted,
    deliveriesOnly: true,
    completedIds: Array.from({ length: CLONE_REVIEW_EVENT_MAX }, (_, index) => `delivery-${index}`),
    nativePermit: { ref: "review-permit", reason: "permit-missing", issue: async () => "permit-issued" },
    observeVersion: async (_input, _owner, report) => { report?.("permit-missing"); return false; },
    refreshRoute: async (_owner, _report, _signal, verified) => {
      verified?.(binding);
      return admission.promise;
    },
  });
  t.after(env.stop);

  await authorizeReview(env);
  await until(() => env.host.getParallelReviewPhase(env.taskId) === "preparing", "parallel review admission");
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), []);
  assert.deepEqual(env.host.getParallelReviewProgress(env.taskId), {
    deliveries: env.eventIds.length, slots: 3, started: 0, startedEventIds: [], fallback: [],
  });
  assert.equal(env.reviewers.length, 0);

  mainStarted = false;
  admission.resolve(false);
  await until(() => env.mainCalls.length === 2, "main-review fallback after failed admission");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "fallback");
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), [], "fallback is queued until the main review call starts");
  mainStarted = true;
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), env.eventIds.slice(0, 4));
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds.slice(0, 4), "ordinary review starts with four of the nine events");
  assert.equal(env.reviewers.length, 0);
});

for (const recover of ["probe", "restore", "unavailable"] as const) {
  test(`cold Codex binding admission uses the original owner and bounds recovery: ${recover}`, async t => {
    let verified = false;
    let probes = 0;
    const env = await hostFixture("verified", { completedIds: ["single"], deliveriesOnly: true,
      readGate: () => verified ? { enabled: true, currentRoute: route, verified: { route, confinement: "frozen-input-only/no-writes" } }
        : { enabled: true },
      needsRecoveryBinding: () => probes > 0 && !verified,
      refreshRoute: async (owner, report, _signal, onVerified) => {
        assert.equal(owner.target.sessionId, route.mainSessionId);
        probes++;
        if (recover === "unavailable" || recover === "restore" && probes === 1) {
          report?.("binding-context-missing");
          return false;
        }
        verified = true;
        onVerified?.({});
        return true;
      },
    });
    t.after(env.stop);
    await authorizeReview(env);
    if (recover !== "probe") {
      await until(() => !!env.mainCalls[1], "one reconnection through the original main tab");
      assert.match(env.mainCalls[1].request.modelPrompt, /只回复「已就绪」/u);
      assert.deepEqual(env.mainCalls[1].request.reviewPermitEventIds, env.eventIds);
      assert.equal(env.reviewers.length, 0);
      env.mainCalls[1].respond("已就绪");
      await authorizeReview(env, 2);
    }
    if (recover === "unavailable") {
      await until(() => !!env.mainCalls[3], "ordinary fallback after one reconnect");
      checkRequest(env.mainCalls[3].request, env.eventIds);
      assert.match(env.mainCalls[3].request.modelPrompt, /binding-context-missing/u);
      assert.ok(!helperContextFromPrompt(env.mainCalls[3].request.modelPrompt).allowParallelReview);
      assert.equal(env.reviewers.length, 0);
    } else {
      await until(() => env.reviewerBatches.length === 1, "native fork for original delivery");
      assert.deepEqual(env.reviewerBatches[0], env.eventIds);
    }
    assert.equal(probes, recover === "probe" ? 1 : 2);
  });
}

test("an existing review grant skips admission refresh while retaining the pre-fork binding check", async t => {
  let admissionRefreshes = 0;
  let routeChecks = 0;
  const env = await hostFixture("verified", {
    deliveriesOnly: true,
    refreshRoute: async () => { admissionRefreshes += 1; return true; },
    awaitRouteVerification: async () => { routeChecks += 1; return true; },
  });
  t.after(env.stop);

  await authorizeReview(env);
  await until(() => env.reviewers.length === 3, "reviewers after the required pre-start binding check");
  assert.equal(admissionRefreshes, 0);
  assert.equal(routeChecks, 1);

  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "review reports returned to main");
  assert.equal(routeChecks, 2, "the existing binding recheck before confirming reports is preserved");
});

async function hostWithReviewers(...args: Parameters<typeof hostFixture>) {
  const env = await hostFixture(...args);
  assert.equal(env.reviewers.length, 0);
  await authorizeReview(env);
  await until(() => env.reviewerBatches.length > 0, "explicitly requested reviewer sessions");
  return env;
}

for (const cli of ["codex", "grok"] as const) {
  test(`${cli} retries a premature ordinary verdict and opens a reviewer tab for a recovered single delivery`, async t => {
    const tabs: string[][] = [];
    const closed: string[] = [];
    const env = await hostFixture("verified", {
      cli, completedIds: ["single"], recovered: true, finalReports: true, policyVerdict: () => "pass",
      deliveriesOnly: false,
      configureSeed(record) {
        // Older hosts saved the default group-chat continue action as a user message.
        (record.loopPlus as LoopPlusSchedulerSnapshot).userMessageQueue = ["继续"];
      },
      openReviewerTab(parentTabId, reviewer) {
        assert.equal(parentTabId, "main");
        assert.equal(reviewer.route.cli, cli);
        tabs.push(reviewer.events.map(event => event.eventId));
        return { checkingReceipt() {}, close: status => { closed.push(status); } };
      },
    });
    t.after(env.stop);
    const first = env.mainCalls[0].request;
    const context = helperContextFromPrompt(first.modelPrompt);
    assert.equal(context.statuses[0], "parallel_review");
    assert.ok(!context.statuses.includes("completed"));
    env.mainCalls[0].respond(acceptance(first));
    await until(() => env.mainCalls.length === 2, "host requires fork for the same single event");
    assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds);
    assert.equal(env.state().seenAttempts[0].acceptance, undefined);
    assert.deepEqual(tabs, []);
    await authorizeReview(env, 1);
    await until(() => tabs.length > 0, "native reviewer tab");
    assert.deepEqual(tabs, [env.eventIds]);
    env.responses.resolve();
    await until(() => env.mainCalls.length === 3, "parallel receipt committed before remaining inputs");
    assert.equal(env.state().seenAttempts[0].parallelReviewed, true);
    assert.deepEqual(closed, ["end"]);
    assert.deepEqual(env.state().userMessageQueue, ["继续"]);
    assert.deepEqual(env.mainCalls[2].request.reportEventIds, [env.reportEventId]);
    assert.deepEqual(env.mainCalls[2].request.reviewEventIds, []);
  });

  test(`${cli} rejects mismatched event order and retries the main decision without starting reviewers`, async t => {
    const env = await hostFixture("verified", { cli });
    t.after(env.stop);
    env.mainCalls[0].respond(JSON.stringify({ status: "parallel_review", reviewEventIds: env.eventIds.slice().reverse() }));
    await until(() => env.mainCalls.length === 2, "corrected decision request");
    assert.deepEqual(env.reviewers, []);
    assert.deepEqual(env.frozen, []);
    assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds);
    await authorizeReview(env, 1);
    await until(() => env.reviewers.length === 3, "authorized reviewers");
    env.responses.resolve();
    await until(() => env.mainCalls.length === 3, "verified evidence");
    const verdict = env.mainCalls[2];
    assert.doesNotMatch(verdict.request.prompt, evidenceLine);
    assert.match(verdict.request.modelPrompt, evidenceLine);
    verdict.respond("not a valid decision");
    await until(() => env.mainCalls.length === 4, "same-batch repair turn");
    assert.match(env.mainCalls[3].request.modelPrompt, evidenceLine);
    assert.equal(env.frozen.length, 1);
    assert.equal(env.reviewers.length, 3);
  });
}

test("parallel reviewers start while an unrelated read-only subtask remains active", async (context) => {
  const env = await hostFixture("active-sibling");
  context.after(env.stop);
  assert.equal(env.state().running.some(({ subtaskId }) => subtaskId === "still-running"), true);
  await authorizeReview(env);
  await until(() => env.reviewers.length === 3, "reviewers alongside active sibling");
  assert.equal(env.state().running.some(({ subtaskId }) => subtaskId === "still-running"), true);
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "running");
  assert.deepEqual(env.parallelReviewChanges, [true]);
});

test("a premature dispatch preserves the frozen batch and only parallel_review can start its reviewers", async (context) => {
  const env = await hostFixture();
  context.after(env.stop);
  const events = env.eventIds;
  const first = env.mainCalls[0];
  checkRequest(first.request, events);
  assert.doesNotMatch(first.request.modelPrompt, dispatchWindow);
  assert.equal(env.reviewers.length, 0);
  assert.equal(env.host.getParallelReviewPhase(env.taskId), undefined);
  first.respond(JSON.stringify({
    progressPercent: 30,
    status: "dispatch", subtasks: [{ id: "independent", title: "Independent deliverable", writeFiles: ["src/independent.ts"],
      prompt: "Implement the independent deliverable only in src/independent.ts and report the associated verification evidence." }],
    nextStepPlan: { objective: "Review the unchanged frozen batch" }, reportEventIds: first.request.reportEventIds,
  }));
  await until(() => env.attempts.length === 1 || env.mainCalls.length > 1 || env.reviewers.length === 3, "dispatch outcome");
  assert.deepEqual(env.attempts, []);
  assert.equal(env.reviewers.length, 0);
  await authorizeReview(env, 1);
  await until(() => env.reviewers.length === 3, "clone review start");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "running");
  assert.equal(env.mainCalls.length, 2);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 3, "post-dispatch review");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "main-verdict");
  assert.deepEqual(env.parallelReviewChanges, [true, false]);
  const review = env.mainCalls[2];
  checkRequest(review.request, events);
  assert.doesNotMatch(review.request.modelPrompt, dispatchWindow);
  assert.match(review.request.modelPrompt, evidenceLine);
  assert.equal(env.frozen.length, 1);
  assert.equal(env.reviewers.length, 3);
  assert.equal((env.state().reportQueue ?? []).some(({ eventId }) => eventId === env.reportEventId), false);
});

test("revalidates the Codex binding before reviewer startup and refuses receipts after refresh failure", async (context) => {
  let verification = 0;
  const env = await hostFixture("active-sibling", { configureSeed(record) {
    record.subTasks.find(row => row.id === "still-running")!.writeFiles = ["src/beta.ts"];
  }, awaitRouteVerification: async (_owner, reportDiagnostic) => {
    verification += 1;
    if (verification === 1) return;
    reportDiagnostic?.("identity-changed");
    reportDiagnostic?.("binding-refresh-failed");
    return false;
  } });
  context.after(env.stop);
  await authorizeReview(env, 0);
  await until(() => env.reviewers.length === 3, "reviewers after first binding refresh");
  assert.equal(verification, 1);
  const lateEvent = buildLoopPlusFinishEventId("still-running", "still-running-attempt");
  env.host.reportAttempt(env.taskId, { subtaskId: "still-running", attemptId: "still-running-attempt", outcome: "completed" });
  await until(() => env.state().reviewQueue.some(({ eventId }) => eventId === lateEvent), "late delivery outside frozen prefix");
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "main fallback after failed binding refresh");
  assert.equal(verification, 2);
  assert.equal(env.mainCalls[1].request.kind, "review");
  assert.doesNotMatch(env.mainCalls[1].request.modelPrompt, evidenceLine);
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds.slice(0, 4));
  assert.deepEqual(env.state().reviewQueue.slice(3).map(item => item.eventId), [...env.eventIds.slice(4), lateEvent]);
  assert.ok(env.diagnosticRecords.some(({ event, reason }) =>
    event === "loop-plus-clone-review-binding" && reason === "binding-refresh-failed"));
  assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["identity-changed"]);
});

test("a batch of finished deliveries waits for the main JSON decision before reviewer verdicts", async (context) => {
  let mainStarted = false;
  const env = await hostWithReviewers("verified", { deliveriesOnly: true, mainHasStarted: () => mainStarted });
  context.after(env.stop);
  assert.equal(env.mainCalls.length, 1);
  assert.equal(helperContextFromPrompt(env.mainCalls[0].request.modelPrompt).statuses.includes("parallel_review"), true);
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "running");
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "first verdict receives parallel reports");
  const { request, respond } = env.mainCalls[1];
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "main-verdict");
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), []);
  mainStarted = true;
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), request.reviewEventIds);
  assert.match(request.modelPrompt, evidenceLine);
  assert.doesNotMatch(request.modelPrompt, dispatchWindow);
  respond(acceptance(request));
  await until(() => env.state().seenAttempts.filter(item => item.disposition === "reviewed").length === env.eventIds.length, "first verdict committed");
  assert.deepEqual(env.diagnosticRecords.filter(row => row.event.endsWith("-main")).map(row => row.reason), ["reports-read"]);
});

test("a recovered frozen batch opens fresh reviewers and preserves its FIFO without a second dispatch window", async (context) => {
  const env = await hostWithReviewers("verified", { recovered: true });
  context.after(env.stop);
  assert.equal(env.mainCalls.length, 1);
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "running");
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "recovered reports handed to main");
  const request = env.mainCalls[1].request;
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
  await authorizeReview(env, 2);
  await until(() => env.reviewers.length === 3, "recovered batch in parallel review");
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), env.eventIds);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 4, "post-recovery acceptance");
  const review = env.mainCalls[3].request;
  assert.deepEqual(review.reviewEventIds, env.eventIds);
  assert.match(review.modelPrompt, evidenceLine);
  assert.doesNotMatch(review.modelPrompt, dispatchWindow);
});

test("unavailable provider probes retry once after one second before bounded ordinary fallback", async (context) => {
  let probes = 0;
  const env = await hostFixture("verified", {
    nativePermit: { ref: "review-permit", reason: "permit-missing", issue: async () => "permit-issued" },
    observeVersion: async (_input, _owner, report) => { report?.("permit-missing"); return false; },
    refreshRoute: async (_owner, report) => {
      probes++;
      report?.("provider-unavailable");
      return false;
    },
  });
  context.after(env.stop);
  const waits = context.mock.method(timers, "setTimeout", async () => undefined);
  await authorizeReview(env);
  await until(() => env.mainCalls.length === 2, "binding fallback");
  assert.deepEqual(waits.mock.calls.map(call => call.arguments[0]), [1_000]);
  assert.equal(probes, 2);
  assert.deepEqual(env.diagnosticRecords.filter(r => r.reason === "binding-retry-requested")
    .map(r => [r.phase, r.probeRetry, r.count]), [["admission", 1, 5]]);
  assert.match(env.mainCalls[1].request.modelPrompt, /provider-unavailable/u);
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds.slice(0, 4));
  assert.equal(env.reviewers.length, 0);
});

test("confirmation falls back when startup has spent the shared retry", async t => {
  let probes = 0;
  const env = await hostFixture("verified", { completedIds: ["one"], deliveriesOnly: true,
    finalReports: true, policyVerdict: () => "pass",
    awaitRouteVerification: async (_owner, report) => {
      if (++probes === 2) return true;
      report?.("binding-refresh-timeout");
      return false;
    },
  });
  t.after(env.stop);
  await authorizeReview(env);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "ordinary fallback after failed confirmation", 5_000);
  assert.equal(probes, 3);
  assert.equal(env.reviewers.length, 1);
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds);
  assert.match(env.mainCalls[1].request.modelPrompt, /binding-refresh-timeout/u);
  assert.deepEqual(env.diagnosticRecords.filter(r => r.probeRetry).map(r => [r.phase, r.probeRetry]),
    [["start", 1]]);
});

test("stopping during the retry interval cancels the next probe and fork", async t => {
  let probes = 0;
  const env = await hostFixture("verified", { completedIds: ["one"], deliveriesOnly: true,
    awaitRouteVerification: async (_owner, report) => { probes++; report?.("provider-unavailable"); return false; },
  });
  t.after(env.stop);
  await authorizeReview(env);
  await until(() => env.diagnosticRecords.some(r => r.probeRetry === 1), "scheduled retry");
  env.host.stopParent(env.taskId);
  await timers.setTimeout(1_050);
  assert.equal(probes, 1);
  assert.equal(env.reviewers.length, 0);
});

for (const refusal of ["binding-refresh-timeout", "permit-session-changed"] as const) {
  test(`initially unbound review preserves its owner after ${refusal}`, async t => {
    let verified = false;
    let probes = 0;
    const env = await hostFixture("verified", { completedIds: ["one"], deliveriesOnly: true,
      readGate: () => verified ? { enabled: true, currentRoute: route, verified: { route, confinement: "frozen-input-only/no-writes" } }
        : { enabled: true },
      refreshRoute: async (owner, report, _signal, onVerified) => {
        assert.equal(owner.target.sessionId, route.mainSessionId);
        if (++probes === 1) { report?.(refusal); return false; }
        verified = true;
        onVerified?.({});
        return true;
      },
    });
    t.after(env.stop);
    await authorizeReview(env);
    if (refusal === "binding-refresh-timeout") {
      await until(() => env.reviewers.length === 1, "fork after transient binding timeout", 2_000);
      assert.deepEqual(env.reviewerBatches, [env.eventIds]);
      assert.equal(probes, 2);
    } else {
      await until(() => !!env.mainCalls[1], "ordinary review for a genuinely changed session");
      assert.deepEqual(env.host.getParallelReviewProgress(env.taskId)?.fallback, [{ eventIds: env.eventIds, reason: refusal }]);
      assert.equal(probes, 1);
      assert.equal(env.reviewers.length, 0);
    }
  });
}

for (const mode of ["off", "unsupported"] as const) {
  test(`host uses four ordinary items without opening clone sessions when ${mode}`, async (context) => {
    const env = await hostFixture(mode, { deliveriesOnly: false });
    context.after(env.stop);
    const first = env.mainCalls[0];
    checkRequest(first.request, env.eventIds.slice(0, 4), env.reportEventId);
    assert.doesNotMatch(first.request.modelPrompt, dispatchWindow);
    assert.doesNotMatch(first.request.modelPrompt, evidenceLine);
    assert.ok(!helperContextFromPrompt(first.request.modelPrompt).statuses.includes("parallel_review"));
    first.respond(acceptance(first.request));
    await until(() => env.state().seenAttempts.filter(({ disposition }) => disposition === "reviewed").length === 4, "ordinary verdict committed");
    assert.equal(env.frozen.length, 0);
    assert.equal(env.reviewers.length, 0);
  });
}

test("explicit parallel review starts with an active sibling", async (context) => {
  const env = await hostFixture("active-sibling", {
    deliveriesOnly: true,
    completedIds: ["one", "two", "three"], activeSubtaskIds: ["still-running"],
  });
  context.after(env.stop);

  const first = env.mainCalls[0];
  assert.deepEqual(first.request.reviewEventIds, env.eventIds);
  assert.doesNotMatch(first.request.modelPrompt, dispatchWindow);
  first.respond(parallelReviewDecision(first.request));
  await until(() => env.reviewers.length === 3 && env.reviewerBatches.length === 3, "reviewers start with active sibling");
  assert.deepEqual(env.reviewerBatches.flat(), env.eventIds);
  assert.equal(env.mainCalls.length, 1);

  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "parallel evidence reaches main verdict");
  const verdict = env.mainCalls[1];
  assert.deepEqual(verdict.request.reviewEventIds, env.eventIds);
  assert.match(verdict.request.modelPrompt, evidenceLine);
  assert.doesNotMatch(verdict.request.modelPrompt, dispatchWindow);
  verdict.respond(acceptance(verdict.request));

  await until(() => env.state().seenAttempts.filter(({ disposition }) => disposition === "reviewed").length === 3,
    "all frozen deliveries accepted");
  assert.equal(env.reviewers.length, 3);
});

test("missing authorized materials leaves the overflow queued until the first ordinary verdict", async t => {
  const env = await hostFixture("missing-material");
  t.after(env.stop);
  await authorizeReview(env);
  await until(() => env.mainCalls.length === 2, "bounded ordinary review");
  const fallback = env.mainCalls[1];
  checkRequest(fallback.request, env.eventIds.slice(0, 4));
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds.slice(0, 4));
  assert.match(fallback.request.modelPrompt, /material-missing/u);
  assert.ok(!helperContextFromPrompt(fallback.request.modelPrompt).statuses.includes("parallel_review"));
  fallback.respond(acceptance(fallback.request));
  await until(() => env.mainCalls.length === 3, "last ordinary event");
  checkRequest(env.mainCalls[2].request, env.eventIds.slice(4));
  const lastFallback = await authorizeAndWaitForFallback(env, 2, env.eventIds.slice(4), /material-missing/u);
  lastFallback.respond(acceptance(lastFallback.request));
  await until(() => env.state().seenAttempts.filter(row => row.disposition === "reviewed").length === 5, "ordinary verdicts committed");
  assert.equal(env.reviewers.length, 0);
});

test("a mixed frozen batch restores the Codex runner before reviewing independent deliveries", async (context) => {
  const env = await hostFixture("mixed-attempts", { recovered: true, needsRecoveryBinding: () => true });
  context.after(env.stop);
  assert.equal(env.mainCalls[0].request.kind, "continue");
  assert.equal(env.reviewers.length, 0);
  env.mainCalls[0].respond("已就绪");
  await authorizeReview(env, 1);
  await until(() => env.reviewers.length === 3, "native reviewers after reconnect");
  const eligible = env.eventIds;
  assert.deepEqual(env.frozen[0].events.map(event => event.eventId), eligible);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 3, "mixed batch handed back in FIFO order");
  const review = env.mainCalls[2].request;
  assert.deepEqual(review.reviewEventIds, env.eventIds);
  assert.deepEqual(JSON.parse(review.modelPrompt.match(evidenceLine)![1]).map((row: { eventId: string }) => row.eventId), eligible);
});

for (const result of ["permit-issued", "permit-capacity", "cancelled"] as const) {
  test(`cold mixed batch retries the native permit once on its verified binding: ${result}`, async t => {
    const binding = {};
    let issued = false;
    let probes = 0;
    let retries = 0;
    const inputs: Array<Parameters<NonNullable<LoopPlusOrchestrationCloneReview["observeVersion"]>>[0]> = [];
    const retryStarted = deferred<AbortSignal>();
    const releaseRetry = deferred<void>();
    const ref = loopPlusReviewTaskRef("original-native-run");
    const env = await hostFixture("verified", {
      recovered: true, unconfirmedPair: true, finalReports: true, deliveriesOnly: true, policyVerdict: () => "pass",
      needsRecoveryBinding: () => true,
      refreshRoute: async (_owner, _report, _signal, verified) => { probes++; verified?.(binding); return true; },
      nativePermit: { ref, reason: "binding-refresh-timeout", issue: async (signal, _report, admission) => {
        retries++;
        assert.equal(admission?.binding, binding);
        assert.deepEqual(admission.route, route);
        retryStarted.resolve(signal);
        if (result === "cancelled") await releaseRetry.promise;
        if (signal.aborted) return "cancelled";
        issued = result === "permit-issued";
        return result;
      } },
      observeVersion: async (input, _owner, report) => {
        inputs.push(input);
        if (!issued) report?.("permit-missing");
        return issued;
      },
    });
    t.after(env.stop);
    const eligible = env.eventIds;
    assert.match(env.mainCalls[0].request.modelPrompt, /只回复「已就绪」/u);
    env.mainCalls[0].respond("已就绪");
    await authorizeReview(env, 1);
    const signal = await retryStarted.promise;
    if (result === "cancelled") {
      env.stop();
      assert.equal(signal.aborted, true);
      releaseRetry.resolve();
      await env.run.done;
    } else if (result === "permit-issued") {
      await until(() => env.reviewers.length === 3, "three reviewers");
      assert.equal(probes, 1, "reuse the admission probe");
      assert.deepEqual(inputs[0], inputs[1], "retry the original request, including its signal and ordered attempts");
      assert.deepEqual(inputs[0].events.map(e => e.eventId), eligible);
      env.responses.resolve();
      await until(() => env.mainCalls.length === 3, "post-parallel decision");
      assert.deepEqual(env.mainCalls[2].request.reviewEventIds, []);
      assert.deepEqual(env.state().seenAttempts.filter(row => row.parallelReviewed).map(row => row.subtaskId), ["beta", "alpha", "delta", "gamma"]);
    } else {
      await until(() => env.mainCalls.length === 3, "ordinary frozen review");
      assert.deepEqual(env.mainCalls[2].request.reviewEventIds, env.eventIds);
      assert.deepEqual(env.host.getParallelReviewProgress(env.taskId)?.fallback, [{ eventIds: eligible, reason: result }]);
    }
    if (result !== "permit-issued") {
      assert.equal(env.reviewers.length, 0);
      assert.equal(inputs.length, 1);
    }
    assert.equal(retries, 1);
    await until(() => env.diagnosticRecords.some(r => r.permitAttempt === 1 && r.reason === result), "permit outcome");
    const records = env.diagnosticRecords.filter(r => r.permitAttempt === 1);
    assert.deepEqual(records.map(r => r.reason), ["permit-retry-requested", result]);
    assert.ok(records.every(r => r.permitRef === ref && r.count === eligible.length && r.batch === records[0].batch));
    assert.deepEqual(records[0].eventRefs, eligible.map(loopPlusReviewTaskRef));
  });
}

test("host limits a nine-event fallback to four active ordinary reviews", async (context) => {
  let mainStarted = false;
  const env = await hostFixture("failure", {
    mainHasStarted: () => mainStarted,
    deliveriesOnly: true,
    completedIds: Array.from({ length: CLONE_REVIEW_EVENT_MAX }, (_, index) => `delivery-${index}`),
  });
  context.after(env.stop);
  const first = env.mainCalls[0];
  first.respond(parallelReviewDecision(first.request));
  await until(() => env.reviewers.length === 3, "failed clone sessions start");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "running");
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "ordinary fallback review");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "fallback");
  const review = env.mainCalls[1];
  checkRequest(review.request, env.eventIds.slice(0, 4));
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), []);
  mainStarted = true;
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), env.eventIds.slice(0, 4));
  assert.equal(env.host.getActiveReviewEventIds(env.taskId).length, 4);
  assert.equal(env.host.getParallelReviewProgress(env.taskId)?.deliveries, CLONE_REVIEW_EVENT_MAX);
  assert.deepEqual(env.state().reviewQueue.at(-1)?.eventId, env.eventIds.at(-1));
  assert.equal(review.request.modelPrompt, review.request.prompt);
  assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["invalid-receipt"]);
  assert.doesNotMatch(review.request.modelPrompt, evidenceLine);
  assert.equal(env.frozen.length, 1);
  assert.equal(env.reviewers.length, 3);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds.slice(0, 4));
});

for (const cause of ["permit-binding-changed", "thread-mismatch", "permit-session-changed"] as const) {
  test("new main authorization opens a fork only after verifying the rotated binding: " + cause, async t => {
    const binding = {};
    let probes = 0, issued = 0;
    const env = await hostFixture("verified", {
      completedIds: ["delivery"], deliveriesOnly: true, finalReports: true, policyVerdict: () => "pass",
      refreshRoute: async (_owner, _report, _signal, verified) => { probes++; verified?.(binding); return true; },
      nativePermit: { ref: loopPlusReviewTaskRef("new-native-turn"), reason: "deferred", issue: async (_signal, _report, admission) => {
        assert.equal(admission?.binding, binding);
        assert.deepEqual(admission?.route, route);
        issued++;
        return "permit-issued";
      } },
      observeVersion: async (_input, _owner, report) => {
        if (!issued) report?.(cause);
        return issued === 1;
      },
    });
    t.after(env.stop);
    await authorizeReview(env);
    if (cause === "permit-binding-changed") {
      await until(() => env.reviewers.length === 1, "fork on the refreshed permit");
      env.responses.resolve();
      await until(() => env.state().seenAttempts.some(row => row.parallelReviewed), "persisted parallel verdict");
      assert.equal(probes, 1);
      assert.equal(issued, 1);
      assert.ok(env.diagnosticRecords.some(row => row.reason === "permit-issued"));
    } else {
      await until(() => env.mainCalls.length === 2, "ordinary review on actual identity change");
      assert.equal(env.reviewers.length, 0);
      assert.equal(probes, 0);
      assert.equal(issued, 0);
    }
    assert.ok(env.diagnosticRecords.some(row => row.reason === cause));
  });
}

test("an admission permit recovered before fork does not hide a later invalid receipt", async t => {
  let issued = false;
  const env = await hostWithReviewers("failure", {
    completedIds: ["one"], deliveriesOnly: true,
    refreshRoute: async (_owner, _report, _signal, verified) => { verified?.({}); return true; },
    nativePermit: { ref: loopPlusReviewTaskRef("native-run"), reason: "deferred", issue: async () => {
      issued = true;
      return "permit-issued";
    } },
    observeVersion: async (_input, _owner, report) => {
      if (!issued) report?.("permit-missing");
      return issued;
    },
  });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "ordinary review after invalid receipt");
  assert.equal(issued, true);
  assert.deepEqual(env.diagnosticRecords.filter(row => row.event.endsWith("-main")).map(row => row.reason), ["invalid-receipt"]);
  assert.deepEqual(env.host.getParallelReviewProgress(env.taskId)?.fallback, [{ eventIds: env.eventIds, reason: "invalid-receipt" }]);
});

test("ordinary main review counts frozen events only after its request starts", async context => {
  let mainStarted = false;
  const env = await hostFixture("off", {
    mainHasStarted: () => mainStarted,
    deliveriesOnly: true,
    completedIds: ["alpha", "beta", "gamma"],
  });
  context.after(env.stop);

  const review = env.mainCalls[0];
  checkRequest(review.request, env.eventIds);
  await timers.setTimeout(0);
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), []);

  mainStarted = true;
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), env.eventIds);
});

test("failed reviewer startup never publishes parallel review activity", async (context) => {
  const env = await hostFixture("startup-failed");
  context.after(env.stop);
  await authorizeReview(env);
  await until(() => env.mainCalls.length === 2, "ordinary fallback review");
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "fallback");
  assert.deepEqual(env.parallelReviewChanges, []);
  const main = env.diagnosticRecords.find(r => r.event.endsWith("-main"));
  assert.equal(main?.reason, "thread-fork-binding-check");
  const transport = env.diagnosticRecords.filter(r => r.event.endsWith("-transport"));
  assert.deepEqual(transport.map(r => r.slot).sort(), [1, 2, 3]);
  assert.ok(transport.every(r => r.batch === main.batch && r.count === env.eventIds.length && r.reason === "thread-fork-binding-check"));
  checkRequest(env.mainCalls[1].request, env.eventIds.slice(0, 4));
});

test("first stale receipt limits ordinary review to four events while two reviewers are still waiting", async (context) => {
  const env = await hostFixture("route-drift");
  context.after(env.stop);
  await authorizeReview(env);
  await until(() => env.reviewers.length === 3, "reviewers in flight");
  env.changeRoute({ ...route, configId: "2".repeat(64) });
  env.firstResponse.resolve();
  await until(() => env.mainCalls.length === 2, "bounded ordinary review");
  assert.equal(env.completedResponses(), 1);
  assert.ok(env.reviewers.every(row => row.signal.aborted && row.disposed));
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "fallback");
  checkRequest(env.mainCalls[1].request, env.eventIds.slice(0, 4));
  assert.equal(env.mainCalls[1].request.modelPrompt, env.mainCalls[1].request.prompt);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds.slice(0, 4));
  env.responses.resolve();
  await until(() => env.completedResponses() === 3, "two late reviewer replies");
  assert.equal(env.mainCalls.length, 2);
  assert.ok(env.state().seenAttempts.every(row => !row.parallelReviewed));
});

test("frozen clone timeout queues the overflow for later ordinary review", async (context) => {
  const env = await hostFixture("timeout");
  context.after(env.stop);
  await authorizeReview(env);
  await until(() => env.reviewers.length === 3, "reviewers in flight");
  for (let attempt = 0; attempt < 20 && env.mainCalls.length < 2; attempt += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(env.mainCalls.length, 2, "timed out frozen batch returned to main reviewer");
  assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["timeout"]);
  checkRequest(env.mainCalls[1].request, env.eventIds.slice(0, 4));
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds.slice(0, 4));
});

test("a main verdict retry whose verified parallel evidence expired takes only the ordinary prefix", async t => {
  const env = await hostWithReviewers("verified");
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "main verdict with verified evidence");
  const verdict = env.mainCalls[1];
  assert.match(verdict.request.modelPrompt, evidenceLine);
  env.changeRoute({ ...route, configId: "2".repeat(64) });
  verdict.respond("invalid decision");
  await until(() => env.mainCalls.length === 3, "retry after losing verified evidence");
  const retry = env.mainCalls[2];
  checkRequest(retry.request, env.eventIds.slice(0, 4));
  assert.doesNotMatch(retry.request.modelPrompt, evidenceLine);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, retry.request.reviewEventIds);
  assert.equal(env.state().reviewQueue.at(-1)?.eventId, env.eventIds[4]);
});

test("expiry after a decision falls back on a bounded prefix without a second launch", async (context) => {
  let elapsed = 0;
  const originalNow = Date.now;
  context.mock.method(Date, "now", () => originalNow() + elapsed);
  const env = await hostFixture("verified", { awaitRouteVerification: async () => {
    elapsed = 6000;
    return true;
  } });
  context.after(env.stop);
  const first = env.mainCalls[0];
  first.respond(parallelReviewDecision(first.request));
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "revalidated review");
  assert.equal(env.frozen.length, 1);
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds.slice(0, 4));
  assert.match(env.mainCalls[1].request.modelPrompt, /timeout/);
  assert.equal(env.reviewers.length, 0);
});

test("a slow dispatch window leaves the full execution budget for the frozen reviewers", async (context) => {
  let elapsed = 0;
  const originalNow = Date.now;
  context.mock.method(Date, "now", () => originalNow() + elapsed);
  const env = await hostFixture();
  context.after(env.stop);
  const first = env.mainCalls[0];
  elapsed = 4500; // The host fixture grants five seconds to each phase.
  first.respond(parallelReviewDecision(first.request));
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
  const env = await hostWithReviewers("verified", {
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
  await until(() => env.mainCalls.length === 2, "ordinary review of changed evidence");
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, [beforeSend, beforeCommit]);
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
      await timers.setTimeout(10_000, undefined, { signal });
      return true;
    },
  });
  context.after(env.stop);
  Reflect.apply(context.mock.timers.enable, context.mock.timers, [{ apis: ["setTimeout"] }]);
  await authorizeReview(env);
  env.responses.resolve();
  const signal = await Promise.race([confirmed.promise, timers.setTimeout(1000).then(() => assert.fail("Missing receipt verification"))]);
  context.mock.timers.tick(2 * CLONE_REVIEW_READY_TIMEOUT_MS + 250);
  context.mock.timers.reset();
  assert.equal(signal.reason, "clone-review-deadline");
  await until(() => env.mainCalls.length === 2, "main fallback after receipt verification times out");
  checkRequest(env.mainCalls[1].request, env.eventIds.slice(0, 4));
  assert.doesNotMatch(env.mainCalls[1].request.modelPrompt, evidenceLine);
  assert.deepEqual(env.diagnosticRecords.filter(r => r.event.endsWith("-main")).map(r => r.reason), ["timeout"]);
});

test("host stop cancels all reviewers and rejects their late receipts", async (context) => {
  const env = await hostFixture();
  context.after(env.stop);
  const first = env.mainCalls[0];
  first.respond(parallelReviewDecision(first.request));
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

test("withdrawals submitted in the frozen batch are committed before launching reviewers", async t => {
  const env = await hostFixture("verified", { cli: "grok", policyVerdict: () => "pass" });
  t.after(env.stop);
  const main = env.mainCalls[0];
  assert.doesNotMatch(main.request.modelPrompt, dispatchWindow);
  const reason = "该批旧接口交付已撤销";
  main.respond(JSON.stringify({ status: "accept", reviewEventIds: env.eventIds,
    reportEventIds: main.request.reportEventIds, progressPercent: 0,
    progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 },
    reviews: env.eventIds.map(reviewEventId => ({ reviewEventId, acceptance: "cancelled", reason })),
    remainingGoalAssessment: { requirements: [], noRemainingReason: reason } }));
  await until(() => env.state().seenAttempts.filter(item => item.acceptance === "cancelled").length === env.eventIds.length,
    "explicit withdrawals persisted");
  assert.equal(env.reviewers.length, 0);
  assert.equal(env.attempts.length, 0);
});

test("parallel acceptance persists its main estimate without child weight accumulation", async t => {
  const env = await hostWithReviewers("verified", {
    completedIds: ["weighted-delivery"],
    policyVerdict: () => "pass",
    configureSeed(record) {
      record.loopPlusProgressPercent = 40;
      const subtask = record.subTasks.find(item => item.id === "weighted-delivery");
      assert.ok(subtask);
      delete subtask.progressWeightPercent;
    },
  });
  t.after(env.stop);

  env.responses.resolve();
  await until(() => env.state().seenAttempts[0]?.acceptance === "passed", "parallel acceptance committed");

  assert.equal(env.record().loopPlusProgressPercent, 0);
  assert.equal(env.record().subTasks.find(item => item.id === "weighted-delivery")?.progressWeightPercent, undefined);
});

test("parallel acceptance does not add a new subtask's fractional weight", async t => {
  const env = await hostWithReviewers("verified", {
    completedIds: ["weighted-delivery"],
    policyVerdict: () => "pass",
    configureSeed(record) {
      record.loopPlusProgressPercent = 40;
      const subtask = record.subTasks.find(item => item.id === "weighted-delivery");
      assert.ok(subtask);
      subtask.progressWeightPercent = 7.7;
    },
  });
  t.after(env.stop);

  env.responses.resolve();
  await until(() => env.state().seenAttempts[0]?.acceptance === "passed", "parallel acceptance committed");

  assert.equal(env.record().loopPlusProgressPercent, 0);
  assert.equal(env.record().subTasks.find(item => item.id === "weighted-delivery")?.progressWeightPercent, 7.7);
});

test("a supplemental requirement lets the main withdraw pending deliveries before parallel verdicts commit", async t => {
  const env = await hostWithReviewers("verified", { recovered: true, finalReports: true, cli: "grok", policyVerdict: () => "fail" });
  t.after(env.stop);
  const reason = "需求已调整，旧接口交付全部取消";
  assert.equal(env.host.submitSupplementalRequirement(env.taskId, reason), "live");
  env.responses.resolve();
  await until(() => env.mainCalls.length > 1, "pending deliveries returned to main");
  const main = env.mainCalls[1];
  assert.match(main.request.modelPrompt, /旧接口交付全部取消/u);
  assert.match(main.request.modelPrompt, evidenceLine);
  assert.equal(env.host.getParallelReviewPhase(env.taskId), "main-verdict");
  assert.deepEqual(env.host.getParallelReviewProgress(env.taskId)?.fallback, []);
  assert.ok(env.notices.some(n => (n as { event?: string }).event === "loop-plus-clone-review-main-verdict"));
  assert.deepEqual(main.request.reviewEventIds, env.eventIds);
  assert.ok(env.state().seenAttempts.every(item => !item.parallelReviewed && !item.repairRequired));
  const result = withDecisionHelperHome(home => {
    const context = helperContextFromPrompt(main.request.modelPrompt);
    return invokeDecisionHelper(home, ["build", "--status", "accept"], { context, fields: {
      reviews: env.eventIds.map(() => ({ acceptance: "cancelled", reason })),
      remainingGoalAssessment: { requirements: [], noRemainingReason: reason },
      reportEventIds: context.reportEventIds,
      progressEstimate: { delivered: 0, implementation: 0, verification: 1, rework: 0 },
    } });
  });
  assert.equal(result.status, 0, result.stderr);
  main.respond(result.stdout);
  await until(() => env.state().seenAttempts.filter(item => item.acceptance === "cancelled").length === env.eventIds.length,
    "withdrawals persisted for all frozen deliveries");
  assert.equal(env.attempts.length, 0);
  assert.ok(env.state().seenAttempts.filter(item => item.acceptance === "cancelled")
    .every(item => item.acceptanceReason === reason && !item.repairRequired));
});

function isolatedReviewReportStore(t: test.TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "loop-plus-review-report-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const modulePath = require.resolve("../../loopTaskStore");
  const cached = require.cache[modulePath];
  const home = t.mock.method(os, "homedir", () => directory);
  delete require.cache[modulePath];
  try {
    const store = require(modulePath) as typeof import("../../loopTaskStore");
    assert.ok(store.getLoopCommunicationPaths("probe").dir.startsWith(directory + path.sep));
    return store;
  } finally {
    home.mock.restore();
    if (cached) require.cache[modulePath] = cached;
    else delete require.cache[modulePath];
  }
}

for (const committedStorage of ["available", "unwritable"] as const) {
  test(`main-approved repair uses the committed report after early reviewer archival: ${committedStorage}`, async t => {
    const store = isolatedReviewReportStore(t);
    let archivePath: string | undefined;
    let committedPath: string | undefined;
    const env = await hostWithReviewers("verified", {
      completedIds: ["beta"], finalReports: true, policyVerdict: () => "fail",
      reportStore: {
        archiveReviewerReport(taskId, eventId, body) {
          archivePath = store.archiveLoopPlusReviewerReport(taskId, eventId, body);
        },
        writeReviewReport(taskId, eventId, body) {
          committedPath = store.ensureLoopPlusReviewReport(taskId, eventId, body);
          return committedPath;
        },
      },
    });
    t.after(env.stop);
    const [eventId] = env.eventIds;
    const communication = store.getLoopCommunicationPaths(env.taskId).dir;
    const legacyPath = path.join(communication, "reviews", Buffer.from(eventId).toString("base64url") + ".md");
    fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
    fs.writeFileSync(legacyPath, "升级前留存的 reviewer 正文");
    if (committedStorage === "unwritable") {
      fs.writeFileSync(path.join(communication, "reviews", "committed"), "文件占用目录位置");
    }
    assert.equal(env.host.submitSupplementalRequirement(env.taskId, "按新契约修复和复验"), "live");
    env.responses.resolve();
    await until(() => env.mainCalls.length === 2, "main verdict after archived reviewer results");
    assert.ok(archivePath);
    const archivedBody = fs.readFileSync(archivePath, "utf8");
    assert.match(archivedBody, /补上契约用例并交付复验结果/u);
    assert.equal(committedPath, undefined);
    assert.equal(env.state().seenAttempts.find(row => row.attemptId === "beta-attempt")?.disposition, "finished");
    const main = env.mainCalls[1];
    assert.match(main.request.modelPrompt, /按新契约修复和复验/u);
    const guidance = "重新实现新契约要求，并执行新契约用例";
    const result = withDecisionHelperHome(home => {
      const context = helperContextFromPrompt(main.request.modelPrompt);
      return invokeDecisionHelper(home, ["build", "--status", "accept"], { context, fields: {
        reviews: [{
          reviewEventId: eventId, acceptance: "failed", reason: "交付与新契约不符", repairGuidance: guidance,
          checks: loopPlusAcceptanceChecksFixture({ "dispatched work": { passed: false, detail: "缺少新契约用例" } }),
        }],
        reportEventIds: context.reportEventIds,
        remainingGoalAssessment: { requirements: [], noRemainingReason: "只需返修当前交付" },
        progressEstimate: { delivered: 0, implementation: 1, verification: 1, rework: 1 },
      } });
    });
    assert.equal(result.status, 0, result.stderr);
    main.respond(result.stdout);
    await until(() => env.attempts.length === 1, "one repair launch");
    const accepted = env.state().seenAttempts.find(row => row.attemptId === "beta-attempt");
    assert.equal(accepted?.acceptance, "failed");
    assert.equal(accepted.parallelReviewed, undefined);
    assert.equal(accepted.repairGuidance, guidance);
    const body = accepted.reviewReport!;
    assert.ok(body.includes(guidance));
    assert.equal(fs.readFileSync(archivePath, "utf8"), archivedBody);
    assert.equal(fs.readFileSync(legacyPath, "utf8"), "升级前留存的 reviewer 正文");
    const repairPrompt = env.attempts[0].request.modelPrompt;
    if (committedStorage === "available") {
      assert.ok(committedPath);
      assert.ok(repairPrompt.includes(committedPath));
      assert.equal(fs.readFileSync(committedPath, "utf8"), body);
    } else {
      assert.equal(committedPath, undefined);
      assert.ok(repairPrompt.includes(body));
    }
    assert.ok(!repairPrompt.includes(archivePath));
    assert.ok(!repairPrompt.includes(legacyPath));
    assert.ok(!repairPrompt.includes("补上契约用例并交付复验结果"));
  });
}

for (const cli of ["codex", "grok"] as const) {
  test(`${cli} automatically starts every verified failure above capacity and replays legacy reservations once`, async t => {
    let limit = 2;
    const env = await hostWithReviewers("verified", { recovered: true, cli, policyVerdict: () => "fail", decisionSubtaskMax: () => limit });
    t.after(env.stop);
    limit = 1;
    env.responses.resolve();
    const expected = ["beta", "alpha", "delta", "gamma", "epsilon"];
    await until(() => env.attempts.length === expected.length, "all five original-ID repairs start");
    assert.deepEqual(env.attempts.map(row => row.request.subtaskId), expected);
    const snapshot = env.state();
    assert.equal(snapshot.maxConcurrency, 1);
    assert.equal(snapshot.running.length, 5);
    assert.deepEqual(createLoopPlusScheduler({ snapshot }).snapshot(), snapshot);
    assert.deepEqual(snapshot.userMessageQueue, []);
    assert.deepEqual(snapshot.reportQueue ?? [], []);
    assert.ok(snapshot.seenAttempts.filter(row => row.acceptance === "failed").every(row => row.reviewReport?.includes("返回值缺少约定字段")));
    assert.ok(env.attempts.every(row => snapshot.seenAttempts.find(item => item.attemptId === row.request.attemptId)?.repairOfAttemptId
      === row.request.subtaskId + "-attempt"));

    const saved = structuredClone(env.record());
    const verdicts = structuredClone(env.verdictWrites.find(row => row.seenAttempts.filter(item => item.repairRequired).length === 5)!);
    // Older hosts persisted the overflow for a future main-model selection.
    for (const item of verdicts.seenAttempts.filter(row => row.repairRequired).slice(2)) {
      item.repairDispatch = "main";
      delete item.repairOrder;
    }
    saved.loopPlus = verdicts;
    const restored = await hostFixture("verified", { saved, cli, resumeCommittedRepairs: true, policyVerdict: () => "pass", decisionSubtaskMax: () => 1 });
    t.after(restored.stop);
    await until(() => restored.attempts.length === expected.length, "old verdict transaction replayed");
    restored.host.checkWaitingTasks();
    restored.host.resumeInterruptedSubtasks(restored.taskId);
    assert.deepEqual(restored.attempts.map(row => row.request.subtaskId), expected);
    assert.equal(restored.state().seenAttempts.filter(row => row.repairRequired).length, 0);
    assert.equal(restored.state().running.length, 5);
  });
}

for (const block of ["none", "write", "same-batch dependency", "capacity", "one slot", "three receipts"] as const) {
  test(`committed parallel repairs fill eligible slots in frozen FIFO order: ${block}`, async t => {
    const three = block === "one slot" || block === "three receipts";
    const ids = Array.from({ length: three ? 3 : 7 }, (_, index) => `repair-${index}`);
    const owners = Array.from({ length: block === "none" ? 3 : 4 }, (_, index) => `owner-${index}`);
    const limit = block === "one slot" ? 5 : 10;
    const receiptOrder = three ? [2, 0, 1] : block === "same-batch dependency" ? [4, 2, 3, 0, 1, 5, 6] : ids.map((_, i) => i);
    const env = await hostFixture("verified", { resumeCommittedRepairs: true, completedIds: ids, contendFirstRepairRead: block === "none", cli: "grok",
      dependencies: three || block === "same-batch dependency" ? { [ids[1]]: [ids[0]] } : undefined,
      policyVerdict: () => "fail", decisionSubtaskMax: () => limit, activeSubtaskIds: owners,
      configureSeed(record) {
        const scheduler = createLoopPlusScheduler({ maxConcurrency: 10 });
        scheduler.dispatch(ids.map(id => ({ subtaskId: id, attemptId: id + "-1", writeFiles: [`src/${id}.ts`],
          dependsOn: record.subTasks.find(row => row.id === id)?.dependsOn })));
        for (const i of receiptOrder) assert.ok(scheduler.finish({ subtaskId: ids[i], attemptId: ids[i] + "-1", outcome: "completed" }).applied);
        const add = (id: string, file: string, status: "running" | "pending") => {
          record.subTasks.push({ id, title: id, prompt: id, writeFiles: [file], status, requiresAcceptance: false });
          scheduler.dispatch([{ subtaskId: id, attemptId: id + "-1", writeFiles: [file], requiresAcceptance: false }]);
        };
        owners.forEach((id, index) => add(id, index === 3 && block === "write" ? "src/repair-0.ts" : `src/${id}.ts`, "running"));
        ids.forEach(id => add("blocked-" + id, "src/owner-0.ts", "pending"));
        const items = scheduler.prepareReviewBatch(ids.length, true).items;
        assert.deepEqual(items.map(item => item.subtaskId), receiptOrder.map(i => ids[i]));
        const eventIds = items.map(item => item.eventId);
        assert.ok(scheduler.submitReviewBatch(eventIds, eventIds.map(id => loopPlusReviewVerdictFixture(id, "failed", "需返修")),
          { eventIds }).ok);
        record.loopPlus = scheduler.snapshot();
      } });
    t.after(env.stop);
    env.responses.resolve();
    const expected = { none: ids, write: ids.slice(1), "same-batch dependency": receiptOrder.filter(i => i !== 1).map(i => ids[i]), capacity: ids,
      "one slot": [ids[2], ids[0]], "three receipts": [ids[2], ids[0]] }[block];
    await until(() => env.attempts.length >= expected.length, "eligible repair launches");
    env.host.checkWaitingTasks();
    env.host.resumeInterruptedSubtasks(env.taskId);
    await new Promise<void>(resolve => setImmediate(resolve));
    const launches = env.attempts.map(row => row.request.subtaskId);
    if (block === "none") {
      assert.ok(env.notices.some(entry => (entry as { payload?: { reason?: string } }).payload?.reason === "identity-lock-present"));
      assert.deepEqual(launches.sort(), expected);
    } else {
      assert.deepEqual(launches, expected);
    }
    assert.deepEqual(env.state().running.map(row => row.subtaskId), [...owners, ...expected]);
    assert.equal(env.state().running.length, owners.length + expected.length);
    const deferredRepairs = ids.filter(id => !expected.includes(id));
    assert.deepEqual(env.state().pending.map(item => item.subtaskId), [...ids.map(id => "blocked-" + id), ...deferredRepairs]);
    assert.equal(env.state().seenAttempts.filter(row => row.repairRequired).length, 0);
    if (block === "same-batch dependency") {
      assert.ok(env.mainCalls.every(call => !/本轮可用名额 [1-9]/u.test(call.request.modelPrompt)));
    }
    const counts = ids.map(id => {
      const attempts = env.attempts.filter(row => row.request.subtaskId === id);
      const commits = env.notices.filter(entry => {
        const log = entry as { event?: string; payload?: { stage?: string; result?: string; attemptId?: string } };
        return log.event === "loop-plus-launch-persist" && log.payload?.stage === "launch-commit"
          && log.payload.result === "committed" && log.payload.attemptId?.endsWith("-" + id);
      });
      return [id, attempts.length, commits.length];
    });
    t.diagnostic(JSON.stringify(counts));
    assert.deepEqual(counts, ids.map(id => [id, Number(expected.includes(id)), Number(expected.includes(id))]));

    const saved = structuredClone(env.record());
    const activeSubtaskIds = env.state().running.map(row => row.subtaskId);
    const resumed = await hostFixture("verified", { saved, resumeCommittedRepairs: true, cli: "grok", policyVerdict: () => "pass",
      decisionSubtaskMax: () => limit, activeSubtaskIds });
    t.after(resumed.stop);
    resumed.host.checkWaitingTasks();
    resumed.host.resumeInterruptedSubtasks(resumed.taskId);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(resumed.attempts.length, 0);
    assert.ok(!resumed.notices.some(entry => (entry as { payload?: { result?: string } }).payload?.result === "committed"
      && (entry as { event?: string }).event === "loop-plus-launch-persist"));
    if (block === "write") {
      const owner = owners[3];
      activeSubtaskIds.splice(activeSubtaskIds.indexOf(owner), 1);
      resumed.host.reportAttempt(resumed.taskId, { subtaskId: owner, attemptId: owner + "-1", outcome: "completed" });
      await until(() => resumed.attempts.length === 1, "file release automatically starts the conflicting repair");
      assert.deepEqual(resumed.attempts.map(row => row.request.subtaskId), [ids[0]]);
      assert.equal(resumed.state().running.length, 10);
    }
  });
}

test("a Grok repair can fail again at full capacity while newly requested independent work remains queued", async t => {
  const env = await hostWithReviewers("verified", { cli: "grok", deliveriesOnly: true, decisionSubtaskMax: () => 1,
    policyVerdict: event => event.attemptId.endsWith("-attempt") ? "fail" : "inconclusive" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.attempts.length === 5, "original repairs start");
  const first = env.attempts[0];
  first.finish({ outcome: "completed", detail: "修复产物交付，等待主审。" });
  await until(() => Boolean(env.mainCalls[1]?.request.reviewEventId), "frozen repair verdict");
  const current = await authorizeAndWaitForFallback(env, 1, [env.mainCalls[1].request.reviewEventId!], /并行验收未能提交结论/u);
  const reviewEventId = current.request.reviewEventId!;
  current.respond(JSON.stringify(withLoopPlusAcceptReviews({
    status: "accept", reviewEventId, progressPercent: 25,
    progressEstimate: { delivered: 25, implementation: 75, verification: 0, rework: 0 }, reportEventIds: current.request.reportEventIds,
    reviews: [{ reviewEventId, acceptance: "failed", reason: "缺少边界处理", repairGuidance: "补充空输入的边界处理并复验",
      repairAnalysis: { requirementGap: "空输入仍抛异常，未返回空结果", failedApproach: "首次修复只处理了非空输入",
        verification: "传入空数组，验证返回空结果且无异常" } }],
    independentSubtaskIds: ["docs"],
    subtasks: [{ id: "docs", taskType: "backend", title: "文档", prompt: "同步说明", progressWeightPercent: 5, writeFiles: ["docs/help.md"] }],
  })));
  await until(() => env.attempts.length === 6, "second repair launches");
  assert.equal(env.attempts[5].request.subtaskId, first.request.subtaskId);
  assert.equal(env.state().seenAttempts.find(row => row.attemptId === env.attempts[5].request.attemptId)?.repairOfAttemptId, first.request.attemptId);
  assert.deepEqual(env.state().pending.map(item => item.subtaskId), ["docs"]);
  assert.equal(env.state().running.length, 5);
});

test("a broken two-delivery slot leaves only those two for main review after sibling receipts settle", async t => {
  const env = await hostWithReviewers("verified", { deliveriesOnly: true, policyVerdict: () => "pass", brokenSlot: "beta" });
  t.after(env.stop);
  const progress = env.host.getParallelReviewProgress(env.taskId)!;
  assert.deepEqual([progress.deliveries, progress.started, progress.slots], [5, 3, 3]);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "partial slot settlement");
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, env.eventIds.slice(0, 2));
  assert.equal(env.state().seenAttempts.filter(row => row.acceptance === "passed").length, 3);
  assert.deepEqual(env.host.getParallelReviewProgress(env.taskId)?.fallback, [{ eventIds: env.eventIds.slice(0, 2), reason: "invalid-receipt" }]);
});

test("a mixed batch settles supported results and only asks the main model about the unresolved event", async (t) => {
  const env = await hostWithReviewers("verified", { deliveriesOnly: true, policyVerdict: ({ subtaskId }) =>
    subtaskId === "beta" ? "inconclusive" : subtaskId === "alpha" ? "fail" : "pass" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.attempts.length === 1 && env.mainCalls.length === 2, "mixed-batch settlement");
  assert.equal(env.attempts[0].request.subtaskId, "alpha");
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, [env.eventIds[0]]);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, [env.eventIds[0]]);
  assert.equal(env.state().seenAttempts.filter(row => row.acceptance === "passed").length, 3);
});

test("partial parallel settlement splits the six unresolved events into ordinary batches of four and two", async t => {
  const completedIds = Array.from({ length: 9 }, (_, index) => `delivery-${index}`);
  const passed = new Set([completedIds[1], completedIds[4], completedIds[7]]);
  const env = await hostWithReviewers("verified", { completedIds, policyVerdict: ({ subtaskId }) =>
    passed.has(subtaskId) ? "pass" : "inconclusive" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "partial settlement");
  assert.deepEqual(env.state().seenAttempts.filter(item => item.parallelReviewed).map(item => item.subtaskId), [...passed]);
  const remaining = env.eventIds.filter((_, index) => !passed.has(completedIds[index]));
  const first = env.mainCalls[1];
  checkRequest(first.request, remaining.slice(0, 4));
  assert.deepEqual(env.state().frozenCloneReviewEventIds, remaining.slice(0, 4));
  assert.ok(!helperContextFromPrompt(first.request.modelPrompt).allowParallelReview);
  first.respond(acceptance(first.request));
  const last = await authorizeAndWaitForFallback(env, 2, remaining.slice(4), /并行验收未能提交结论/u);
  assert.deepEqual(env.state().frozenCloneReviewEventIds, remaining.slice(4));
  last.respond(acceptance(last.request));
  await until(() => env.state().seenAttempts.every(row => row.disposition === "reviewed"), "partial batch drained");
  assert.equal(env.reviewers.length, 5);
  assert.deepEqual(env.reviewerBatches.slice(3).flat(), remaining.slice(4));
});

test("an unconfirmed verdict write cannot launch a repair or consume the frozen batch", async (t) => {
  const env = await hostWithReviewers("verified", { deliveriesOnly: true, policyVerdict: () => "fail", rejectVerdictWrite: true });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.record().status === "error", "failed persistence");
  assert.equal(env.attempts.length, 0);
  assert.ok(!env.state().seenAttempts.some(row => row.acceptance));
  assert.deepEqual(env.state().frozenCloneReviewEventIds, env.eventIds);
});

test("after one prior failure the next blocking receipt goes to main for root-cause review", async (t) => {
  const env = await hostWithReviewers("verified", { deliveriesOnly: true, priorFailuresFor: "beta",
    policyVerdict: ({ subtaskId }) => subtaskId === "beta" ? "fail" : "pass" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "root-cause review");
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, [env.eventIds[0]]);
  assert.match(env.mainCalls[1].request.modelPrompt, /repairAnalysis/);
  assert.equal(env.attempts.length, 0);
  assert.equal(env.state().seenAttempts.find(row => row.attemptId === "beta-attempt")?.acceptance, undefined);
});

test("decided parallel personal reports are committed before notification and survive restart", async t => {
  const env = await hostWithReviewers("verified", { finalReports: true, policyVerdict: () => "pass" });
  t.after(env.stop);
  assert.equal(env.mainCalls.length, 1);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "main notified after commit");
  const checkNotice = (request: LoopPlusMainRequest) => {
    assert.deepEqual(request.reviewEventIds ?? [], []);
    assert.doesNotMatch(request.modelPrompt, evidenceLine);
    const notice = request.modelPrompt.match(/并行验收已完成[^\n]+\n([^\n]+)/u);
    assert.ok(notice);
    assert.deepEqual(JSON.parse(notice[1]).map((row: { attemptId: string; acceptance: string }) => [row.attemptId, row.acceptance]),
      ["beta", "alpha", "delta", "gamma", "epsilon"].map(id => [id + "-attempt", "passed"]));
  };
  checkNotice(env.mainCalls[1].request);
  const reports = env.state().seenAttempts.filter(row => row.parallelReviewed);
  assert.equal(reports.length, 5);
  assert.ok(reports.every(row => row.disposition === "reviewed" && row.checks?.length === 1 && row.reviewReport?.includes("交付满足本项派发")));
  const resumed = await hostFixture("verified", { finalReports: true, policyVerdict: () => "pass", saved: env.record(), resumeCommittedRepairs: true });
  t.after(resumed.stop);
  assert.equal(resumed.mainCalls.length, 0);
  assert.equal(resumed.reviewers.length, 0);
  assert.equal(resumed.state().seenAttempts.filter(row => row.parallelReviewed).length, 5);
});

test("only a slot without a formal report goes to ordinary review, siblings are notification-only", async t => {
  const env = await hostWithReviewers("verified", { finalReports: true, deliveriesOnly: true, policyVerdict: () => "pass", brokenSlot: "beta" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "ordinary review for failed slot");
  const request = env.mainCalls[1].request;
  assert.deepEqual(request.reviewEventIds, env.eventIds.slice(0, 2));
  assert.doesNotMatch(request.modelPrompt, evidenceLine);
  const notice = JSON.parse(request.modelPrompt.match(/并行验收已完成[^\n]+\n([^\n]+)/u)![1]);
  assert.deepEqual(notice.map((row: { subtaskId: string }) => row.subtaskId), ["delta", "gamma", "epsilon"]);
  assert.equal(env.state().seenAttempts.filter(row => row.parallelReviewed).length, 3);
});

test("one exhausted receipt in a two-delivery slot hands only that attempt to ordinary review", { timeout: 10_000 }, async t => {
  const env = await hostWithReviewers("verified", { finalReports: true, deliveriesOnly: true, malformedReportFor: "alpha", policyVerdict: () => "pass" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "main review after receipt repair", 3000);
  const main = env.mainCalls[1];
  assert.deepEqual(main.request.reviewEventIds, [env.eventIds[1]]);
  assert.deepEqual(env.state().seenAttempts.filter(row => row.parallelReviewed).map(row => row.subtaskId), ["beta", "delta", "gamma", "epsilon"]);
  assert.deepEqual(env.host.getParallelReviewProgress(env.taskId)?.fallback, [{ eventIds: [env.eventIds[1]], reason: "receipt-repair-exhausted" }]);
  const details = env.diagnosticRecords.filter(entry => entry.eventRef);
  assert.deepEqual(details.map(item => [item.reason, item.repairAttempt]), [
    ["receipt-json", 0], ["receipt-repair-requested", 1], ["receipt-json", 1], ["receipt-repair-exhausted", 1],
  ]);
  assert.equal(new Set(details.map(item => item.eventRef)).size, 1);
  assert.ok(details[0].receiptFormat?.position?.column);
  assert.doesNotMatch(JSON.stringify(details), /alpha|broken/u);
});

test("a reviewer can issue a second failed report with analysis and launch the original repair without a main verdict", async t => {
  const env = await hostWithReviewers("verified", { finalReports: true, priorFailuresFor: "beta", policyVerdict: event => event.subtaskId === "beta" ? "fail" : "pass" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.attempts.length === 1, "repair after second failure");
  assert.equal(env.attempts[0].request.subtaskId, "beta");
  const failed = env.state().seenAttempts.find(row => row.attemptId === "beta-attempt");
  assert.equal(failed?.parallelReviewed, true);
  assert.equal(failed.acceptance, "failed");
  assert.match(failed.reviewReport!, /本轮仍缺少目标字段/u);
  assert.match(failed.repairGuidance!, /执行契约用例并核对字段/u);
  assert.ok(env.mainCalls.slice(1).every(call => !call.request.reviewEventIds?.length));
});

test("third failed parallel receipt leaves the split decision to main and settles the other events", async t => {
  let mainStarted = false;
  const env = await hostWithReviewers("verified", { finalReports: true, priorFailuresFor: "beta", priorFailureCount: 2, firstRepairWaived: true,
    mainHasStarted: () => mainStarted,
    policyVerdict: event => event.subtaskId === "beta" ? "fail" : "pass" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "main split review");
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, [env.eventIds[0]]);
  assert.equal(env.state().currentReview?.splitReview, true);
  assert.equal(createLoopPlusScheduler({ snapshot: env.state() }).snapshot().currentReview?.splitReview, true);
  assert.equal(env.host.getActiveSplitEventId(env.taskId), undefined);
  mainStarted = true;
  assert.equal(env.host.getActiveSplitEventId(env.taskId), env.eventIds[0]);
  assert.match(env.mainCalls[1].request.modelPrompt, /repairParts/);
  const reviewEvidence = JSON.parse(env.mainCalls[1].request.modelPrompt.match(evidenceLine)![1]) as Array<{
    eventId: string;
    attemptId: string;
    report?: { acceptance?: string; repairAnalysis?: { requirementGap?: string }; checks?: readonly unknown[] };
  }>;
  assert.deepEqual(reviewEvidence.map(({ eventId, attemptId }) => ({ eventId, attemptId })), [
    { eventId: env.eventIds[0], attemptId: "beta-attempt" },
  ]);
  assert.equal(reviewEvidence[0].report?.acceptance, "failed");
  assert.equal(reviewEvidence[0].report?.checks?.length, 1);
  assert.equal(reviewEvidence[0].report?.repairAnalysis?.requirementGap, "本轮仍缺少目标字段。");
  assert.equal(env.state().seenAttempts.filter(item => item.acceptance === "passed").length, env.eventIds.length - 1);
  assert.equal(env.attempts.length, 0);
});

test("a cold x3 delivery goes to the main split planner before any parallel reviewer opens", async t => {
  const env = await hostFixture("verified", { recovered: true, finalReports: true, priorFailuresFor: "alpha", priorFailureCount: 3 });
  t.after(env.stop);
  assert.match(env.mainCalls[0].request.modelPrompt, /待验收 x3/);
  assert.equal(env.host.getActiveSplitEventId(env.taskId), env.eventIds[1]);
  assert.deepEqual(env.reviewers, []);
  assert.deepEqual(env.frozen, []);
});

test("a verified third failure at the tail is handed to the main reviewer in its first four, before ordinary fallback", async t => {
  const completedIds = ["a", "b", "c", "d", "e", "split"];
  const env = await hostWithReviewers("verified", { completedIds, priorFailuresFor: "split", priorFailureCount: 2, firstRepairWaived: true,
    policyVerdict: event => event.subtaskId === "split" ? "fail" : "inconclusive" });
  t.after(env.stop);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "bounded main request for verified split");
  const splitId = env.eventIds[5];
  const expectedIds = [splitId, ...env.eventIds.slice(0, 3)];
  const context = helperContextFromPrompt(env.mainCalls[1].request.modelPrompt);
  assert.deepEqual(env.mainCalls[1].request.reviewEventIds, expectedIds);
  assert.deepEqual(context.reviews.map(row => row.eventId), expectedIds);
  assert.equal(env.state().currentReview?.eventId, splitId);
  assert.equal(env.state().currentReview?.splitReview, true);
  assert.equal(env.host.getActiveSplitEventId(env.taskId), splitId);
  assert.ok(!context.allowParallelReview);
  assert.deepEqual(env.state().reviewQueue.slice(3).map(item => item.eventId), env.eventIds.slice(3, 5));
  assert.equal(env.state().seenAttempts.filter(item => item.disposition === "finished").length, 6);
});


for (const cli of ["codex", "grok"] as const) {
  test(`${cli} switching off during authorization applies to the next batch`, async t => {
    let enabled = true;
    const env = await hostFixture("verified", {
      cli, finalReports: true, policyVerdict: () => "pass",
      completedIds: Array.from({ length: 10 }, (_, i) => `switch-${i}`),
      readGate: owner => ({ enabled: owner.reviewEnabledAtTrigger || enabled, currentRoute: { ...route, cli },
        verified: { route: { ...route, cli }, confinement: "frozen-input-only/no-writes" } }),
    });
    t.after(env.stop);
    assert.ok(helperContextFromPrompt(env.mainCalls[0].request.modelPrompt).statuses.includes("parallel_review"));
    enabled = false;
    await authorizeReview(env);
    await until(() => env.reviewers.length === 3, "triggered reviewers continue after preference change");
    env.responses.resolve();
    await until(() => env.mainCalls.length === 2, "next review batch");
    assert.equal(env.mainCalls[1].request.kind, "review");
    assert.ok(!helperContextFromPrompt(env.mainCalls[1].request.modelPrompt).statuses.includes("parallel_review"));
    assert.equal(env.reviewers.length, 3);
    assert.equal(env.state().seenAttempts.filter(row => row.parallelReviewed).length, 9);
  });
}

test("first batch commits while the next main JSON is pending and a third batch waits for capacity", async t => {
  const gate = deferred<void>();
  const env = await hostFixture("verified", { completedIds: Array.from({ length: 19 }, (_, i) => `overlap-${i}`),
    finalReports: true, policyVerdict: () => "pass", waitForReviewer: () => gate.promise });
  t.after(() => { gate.resolve(); env.stop(); });
  await authorizeReview(env);
  await until(() => env.mainCalls.length === 2, "second batch authorization in flight");
  assert.equal(env.reviewers.length, 3);
  const next = env.mainCalls[1];
  checkRequest(next.request, env.eventIds.slice(9, 18));
  gate.resolve();
  await until(() => env.state().seenAttempts.filter(row => row.disposition === "reviewed").length === 9, "first batch commits without awaiting the second JSON");
  assert.equal(env.mainCalls.length, 2);
  next.respond(parallelReviewDecision(next.request));
  await until(() => env.state().seenAttempts.filter(row => row.disposition === "reviewed").length === 18, "second batch commits");
  await until(() => env.mainCalls.length === 3, "third batch now offered");
  checkRequest(env.mainCalls[2].request, env.eventIds.slice(18));
});

test("two persisted batches restart with fresh authorization and stop all existing reviewer slots", async t => {
  const gate = deferred<void>();
  const env = await hostFixture("verified", { completedIds: Array.from({ length: 10 }, (_, i) => `restore-${i}`),
    finalReports: true, policyVerdict: () => "pass", waitForReviewer: () => gate.promise });
  t.after(() => { gate.resolve(); env.stop(); });
  await authorizeReview(env);
  await until(() => env.mainCalls.length === 2, "second frozen batch");
  await authorizeReview(env, 1);
  await until(() => env.state().authorizedCloneReviewBatches?.length === 2, "both authorizations persisted");
  const saved = structuredClone(env.record());
  env.stop();
  await until(() => env.reviewers.every(row => row.disposed), "stopped slots disposed");
  assert.deepEqual(env.host.getActiveReviewEventIds(env.taskId), []);
  const resumed = await hostFixture("verified", { saved, finalReports: true, policyVerdict: () => "pass" });
  t.after(resumed.stop);
  checkRequest(resumed.mainCalls[0].request, env.eventIds.slice(0, 9));
  assert.equal(resumed.reviewers.length, 0);
  await authorizeReview(resumed);
  await until(() => resumed.mainCalls.length === 2, "persisted second batch requires a new JSON");
  checkRequest(resumed.mainCalls[1].request, env.eventIds.slice(9));
  await authorizeReview(resumed, 1);
  resumed.responses.resolve();
  await until(() => resumed.state().seenAttempts.every(row => row.disposition === "reviewed"), "restored batches settled once");
  assert.equal(resumed.reviewerBatches.flat().length, 10);
});

test("write conflicts keep the following batch behind the first verdict", async t => {
  const env = await hostFixture("verified", { completedIds: Array.from({ length: 10 }, (_, i) => `conflict-${i}`),
    configureSeed(record) { record.subTasks[9].writeFiles = record.subTasks[0].writeFiles; },
    finalReports: true, policyVerdict: () => "pass" });
  t.after(env.stop);
  await authorizeReview(env);
  await until(() => env.reviewers.length === 3, "first batch reviewers");
  assert.equal(env.mainCalls.length, 1);
  assert.equal(env.state().queuedCloneReviewEventIds, undefined);
  env.responses.resolve();
  await until(() => env.mainCalls.length === 2, "conflicting batch offered after first settlement");
  checkRequest(env.mainCalls[1].request, env.eventIds.slice(9));
});

test("changing the acceptance plan cancels both batches and requests fresh authorization", async t => {
  const gate = deferred<void>();
  const env = await hostFixture("verified", { completedIds: Array.from({ length: 10 }, (_, i) => `plan-${i}`),
    waitForReviewer: () => gate.promise });
  t.after(() => { gate.resolve(); env.stop(); });
  await authorizeReview(env);
  await until(() => env.mainCalls.length === 2, "second authorization request");
  await authorizeReview(env, 1);
  await until(() => env.state().authorizedCloneReviewBatches?.length === 2, "second authorization consumed");
  assert.equal(env.host.applyAcceptancePlan(env.taskId, { id: "pipeline-new-plan", name: "新验收方案",
    checks: ["other"], otherText: "核对新约束", systemDefault: false }).ok, true);
  await until(() => env.reviewers.every(row => row.disposed), "old reviewer sessions disposed");
  await until(() => env.mainCalls.length === 3, "new plan authorization");
  checkRequest(env.mainCalls[2].request, env.eventIds.slice(0, 9));
  assert.ok(env.state().seenAttempts.every(row => row.disposition === "finished"));
});

test("partial first-batch fallback cancels the later batch and retains every unsettled event", async t => {
  const gate = deferred<void>();
  const env = await hostFixture("verified", { completedIds: Array.from({ length: 10 }, (_, i) => `fallback-${i}`),
    finalReports: true, policyVerdict: () => "pass", brokenSlot: "fallback-0", waitForReviewer: () => gate.promise });
  t.after(() => { gate.resolve(); env.stop(); });
  await authorizeReview(env);
  await until(() => env.mainCalls.length === 2, "next authorization request");
  await authorizeReview(env, 1);
  gate.resolve();
  await until(() => env.mainCalls.length === 3, "unresolved first events reach ordinary review");
  const fallback = env.mainCalls[2];
  assert.ok(fallback.request.reviewEventIds?.every(id => env.eventIds.slice(0, 3).includes(id)));
  assert.equal(env.state().queuedCloneReviewEventIds, undefined);
  assert.equal(env.state().seenAttempts.filter(row => row.disposition === "reviewed").length, 6);
  fallback.respond(acceptance(fallback.request));
  await until(() => env.mainCalls.length === 4, "later batch obtains fresh authorization");
  checkRequest(env.mainCalls[3].request, env.eventIds.slice(9));
  assert.ok(helperContextFromPrompt(env.mainCalls[3].request.modelPrompt).allowParallelReview);
});

test("a later-batch withdrawal waits for the first batch and is applied once after promotion", async t => {
  const gate = deferred<void>();
  const env = await hostFixture("verified", { completedIds: Array.from({ length: 10 }, (_, i) => `withdraw-${i}`),
    finalReports: true, policyVerdict: () => "pass", waitForReviewer: () => gate.promise });
  t.after(() => { gate.resolve(); env.stop(); });
  await authorizeReview(env);
  await until(() => env.mainCalls.length === 2, "later-batch decision");
  const next = env.mainCalls[1];
  const ids = next.request.reviewEventIds!;
  next.respond(JSON.stringify({ status: "accept", reviewEventIds: ids, reportEventIds: [], progressPercent: 0,
    progressEstimate: { delivered: 0, implementation: 1, verification: 0, rework: 0 },
    reviews: ids.map(reviewEventId => ({ reviewEventId, acceptance: "cancelled", reason: "后批交付已撤销" })),
    remainingGoalAssessment: { requirements: [], noRemainingReason: "后批交付已撤销" } }));
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(env.reviewers.length, 3);
  assert.ok(env.state().seenAttempts.every(row => row.disposition === "finished"));
  gate.resolve();
  await until(() => env.state().seenAttempts.every(row => row.disposition === "reviewed"), "withdrawal committed after first batch");
  assert.equal(env.state().seenAttempts.at(-1)!.acceptance, "cancelled");
  assert.equal(env.reviewerBatches.flat().length, 9);
});
