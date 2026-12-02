import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import path = require("node:path");
import ts = require("typescript");
import { assertModeAvailable } from "../../modeAvailability";
import { resolveLoopTaskAtCreationBoundary } from "../../extensionHost/loopOrchestration";

test("classic Loop production resume guards identity before rebinding and fallback", () => {
  const source = fs.readFileSync(path.join(process.cwd(), "src/extension.ts"), "utf8");
  const file = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const orchestration = file.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === "runLoopPromptOrchestration");
  assert.ok(orchestration?.body);
  const resume = orchestration.body.statements.filter(ts.isIfStatement)
    .find((statement) => statement.expression.getText(file) === "resumeTaskId");
  assert.ok(resume && ts.isBlock(resume.thenStatement));
  const missingCandidate = resume.thenStatement.statements.filter(ts.isIfStatement)
    .find((statement) => statement.expression.getText(file) === "!existingTask");
  assert.ok(missingCandidate && ts.isBlock(missingCandidate.thenStatement));
  const [inspection, rejection] = missingCandidate.thenStatement.statements;
  assert.match(inspection.getText(file), /^const ownership\s*=\s*inspectLoopTaskIdentityOwnership\(resumeTaskId\);$/u);
  assert.ok(ts.isIfStatement(rejection) && ts.isBlock(rejection.thenStatement));
  assert.match(rejection.expression.getText(file), /^ownership\s*!==\s*"ordinary"\s*\|\|\s*\(resumeReadUnavailableReason\s*&&\s*resumeReadUnavailableReason\s*!==\s*"task-not-found"\)$/u);
  assert.ok(rejection.thenStatement.statements.some((statement) => ts.isReturnStatement(statement) && !statement.expression));

  const body = orchestration.body.getText(file);
  const guardEnd = rejection.getEnd() - orchestration.body.getStart(file);
  const binding = body.indexOf("bindLoopTaskToRuntimeTarget(");
  const createBoundary = body.indexOf("await resolveLoopTaskAtCreationBoundary<LoopTaskRecord>(");
  assert.ok(guardEnd < binding && guardEnd < createBoundary);
  const fallback = body.slice(createBoundary);
  const captureReadError = /onUnavailable:\s*\(reason\)\s*=>\s*\{\s*resumeReadUnavailableReason\s*=\s*reason;\s*\}/u;
  assert.match(resume.thenStatement.getText(file), captureReadError);
  assert.match(fallback, captureReadError);
  assert.match(fallback, /candidateId:\s*task\?\.id\s*\?\?\s*resumeTaskId/u);
  assert.match(fallback, /prepareRunner:\s*async\s*\(\)\s*=>/u);
  assert.match(fallback, /isMissingCandidateFallbackAllowed:\s*\(taskId\)\s*=>\s*\{\s*const ownership\s*=\s*inspectLoopTaskIdentityOwnership\(taskId\);\s*return ownership\s*===\s*"ordinary"\s*&&\s*\(!resumeReadUnavailableReason\s*\|\|\s*resumeReadUnavailableReason\s*===\s*"task-not-found"\);\s*\}/u);
});

function deferred<T = void>(): { promise: Promise<T>; resolve: (value: T | PromiseLike<T>) => void } {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

test("classic Loop rechecks stale continuation and current mode after runner preparation", async () => {
  let modeEnabled = true;
  const records = new Map<string, { id: string; status: string }>([["resume", { id: "resume", status: "running" }]]);
  let creates = 0;
  let runnerStarts = 0;
  const waiting = deferred<void>();
  const release = deferred<void>();
  const start = async (): Promise<void> => {
    const entry = await resolveLoopTaskAtCreationBoundary({
      candidateId: "resume",
      prepareRunner: async () => { waiting.resolve(); await release.promise; },
      readTask: (id) => records.get(id) ?? null,
      isReusableContinuation: (task) => task.status === "running",
      allowFallbackCreation: true,
      assertNewTaskAvailable: () => assertModeAvailable("loop", { loopEnabled: modeEnabled }),
      createTask: () => { creates += 1; const task = { id: "new", status: "running" }; records.set(task.id, task); return task; },
    });
    if (entry.task) runnerStarts += 1;
  };

  const started = start();
  await waiting.promise;
  records.set("resume", { id: "resume", status: "stopped" });
  modeEnabled = false;
  release.resolve();
  await assert.rejects(started, /Loop已在工具设置中关闭，未启动任务/u);

  assert.equal(records.has("new"), false);
  assert.equal(creates, 0);
  assert.equal(runnerStarts, 0);
});

test("classic Loop keeps valid continuations and enabled fallback creation after runner preparation", async () => {
  const candidate = { id: "resume" };
  const records = new Map([[candidate.id, candidate]]);
  let modeEnabled = false;
  let creates = 0;
  const continuation = await resolveLoopTaskAtCreationBoundary({
    candidateId: candidate.id,
    prepareRunner: async () => undefined,
    readTask: (id) => records.get(id) ?? null,
    isReusableContinuation: () => true,
    allowFallbackCreation: true,
    assertNewTaskAvailable: () => assertModeAvailable("loop", { loopEnabled: modeEnabled }),
    createTask: () => { creates += 1; return { id: "unexpected" }; },
  });
  assert.equal(continuation.task, candidate);
  assert.equal(continuation.created, false);
  assert.equal(creates, 0);

  records.delete(candidate.id);
  modeEnabled = true;
  const fallback = await resolveLoopTaskAtCreationBoundary({
    candidateId: candidate.id,
    prepareRunner: async () => undefined,
    readTask: (id) => records.get(id) ?? null,
    isReusableContinuation: () => true,
    allowFallbackCreation: true,
    assertNewTaskAvailable: () => assertModeAvailable("loop", { loopEnabled: modeEnabled }),
    createTask: () => { creates += 1; return { id: "new" }; },
  });
  assert.equal(fallback.task?.id, "new");
  assert.equal(fallback.created, true);
  assert.equal(creates, 1);
});

test("classic Loop rejects historical department records instead of creating ordinary tasks", async () => {
  let creates = 0;
  let runnerStarts = 0;
  const entry = await resolveLoopTaskAtCreationBoundary({
    candidateId: "legacy-department",
    prepareRunner: async () => undefined,
    readTask: () => ({ id: "legacy-department", status: "running", department: { role: "director" } }),
    isReusableContinuation: () => true,
    allowFallbackCreation: true,
    assertNewTaskAvailable: () => undefined,
    createTask: () => { creates++; return { id: "ordinary-fallback" }; },
  });
  if (entry.task) runnerStarts++;
  assert.deepEqual(entry, { task: null, created: false });
  assert.equal(creates, 0);
  assert.equal(runnerStarts, 0);
});

test("classic Loop rejects malformed historical department identity", async () => {
  let creates = 0;
  const entry = await resolveLoopTaskAtCreationBoundary({
    candidateId: "legacy-department-invalid",
    prepareRunner: async () => undefined,
    readTask: () => ({ id: "legacy-department-invalid", status: "running", departmentInvalid: true }),
    isReusableContinuation: () => true,
    allowFallbackCreation: true,
    assertNewTaskAvailable: () => undefined,
    createTask: () => { creates++; return { id: "ordinary-fallback" }; },
  });
  assert.deepEqual(entry, { task: null, created: false });
  assert.equal(creates, 0);
});

test("classic Loop rejects an unreadable retired identity before fallback creation", async () => {
  let creates = 0;
  let runnerStarts = 0;
  const entry = await resolveLoopTaskAtCreationBoundary({
    candidateId: "retired-valid-identity",
    prepareRunner: async () => undefined,
    readTask: () => null,
    isReusableContinuation: () => true,
    isMissingCandidateFallbackAllowed: (taskId) => taskId !== "retired-valid-identity",
    allowFallbackCreation: true,
    assertNewTaskAvailable: () => undefined,
    createTask: () => { creates++; return { id: "ordinary-fallback" }; },
  });
  if (entry.task) runnerStarts++;
  assert.deepEqual(entry, { task: null, created: false });
  assert.equal(creates, 0);
  assert.equal(runnerStarts, 0);
});

test("classic Loop permits ordinary missing-ID fallback and keeps storage failures closed", async () => {
  let creates = 0;
  const makeEntry = (id: string, fallbackAllowed: boolean) => resolveLoopTaskAtCreationBoundary({
    candidateId: id,
    prepareRunner: async () => undefined,
    readTask: () => null,
    isReusableContinuation: () => true,
    isMissingCandidateFallbackAllowed: () => fallbackAllowed,
    allowFallbackCreation: true,
    assertNewTaskAvailable: () => undefined,
    createTask: () => { creates++; return { id: "ordinary-fallback" }; },
  });
  const ordinary = await makeEntry("ordinary-missing", true);
  assert.equal(ordinary.created, true);
  assert.equal(creates, 1);

  const unavailable = await makeEntry("storage-unavailable", false);
  assert.deepEqual(unavailable, { task: null, created: false });
  assert.equal(creates, 1);
});
