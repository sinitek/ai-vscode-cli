import assert = require("node:assert/strict");
import test = require("node:test");
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLoopPlusReviewMaterials } from "../../extensionHost/loopPlusReviewMaterials";
import { bindEvidenceReader, readReviewText, reviewWithEvidence } from "../../extensionHost/loopPlusReviewEvidence";
import type { LoopPlusAttemptRequest } from "../../extensionHost/loopPlusOrchestration";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopTaskRecord } from "../../loopTaskStore";
import { captureReviewOutputScope } from "../../loopPlusReviewScope";
import type { CloneReviewRoute } from "../../loopplusclonereview";
import type { TaskRunRecord } from "../../promptRunState";
import type { ChatMessage } from "../../webview/types";

test("cold recovery freezes nine confirmed deliveries from reports, independent of write scopes or the native round number", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-recover-materials-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, ".tmp/present"), { recursive: true });
  writeFileSync(join(root, ".tmp/present/private-output"), "fixture-private-content");
  mkdirSync(join(root, "subtasks"));
  writeFileSync(join(root, "subtasks/round-27-delivery-1.md"), "本轮报告：请核对 code-2-1.ts。");
  writeFileSync(join(root, "subtasks/round-1-delivery-1.md"), "旧轮报告");
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 10 });
  const runs: TaskRunRecord[] = [];
  const messages: ChatMessage[] = [];
  const task = { id: "parent", cli: "codex", status: "running", workspaceKey: "workspace", sessionId: "main-session",
    subTasks: [], loopPlus: scheduler.snapshot() } as unknown as LoopTaskRecord;
  const events = Array.from({ length: 9 }, (_, i) => {
    const subtaskId = "delivery-" + i, attemptId = subtaskId + "-1", sessionId = "child-" + i;
    const detail = "已提交本项调查或文件交付 " + i;
    const writeFiles = i === 0 ? [] : i === 1 ? ["src/**", join(root, ".tmp/removed/**")] : Array.from({ length: i === 2 ? 8 : 3 }, (_, n) => {
      const filename = `code-${i}-${n}.ts`;
      writeFileSync(join(root, filename), "fixture-private-content".repeat(n === 0 ? 2000 : 1));
      return filename;
    });
    task.subTasks.push({ id: subtaskId, title: subtaskId, status: "completed", taskType: i === 0 ? "general" : "backend",
      writeFiles, communicationFile: join(root, "subtasks", `round-27-${subtaskId}.md`), executionSession: { cli: "codex", configId: null, sessionId } });
    scheduler.dispatch([{ subtaskId, attemptId, writeFiles }]);
    scheduler.finish({ subtaskId, attemptId, outcome: "completed", detail });
    runs.push({ id: subtaskId, cli: "codex", taskRole: "subtask", status: "end", loopTaskId: task.id,
      loopSubtaskId: subtaskId, loopAttemptId: attemptId, sessionId, loopRound: 1, prompt: "", startedAt: 5, endedAt: 9, durationMs: 4,
      ...(i > 0 ? { loopPlusNativeFinal: true } : {}) });
    messages.push({ id: subtaskId, role: "assistant", taskRole: "subtask", loopTaskId: task.id, loopSubtaskId: subtaskId, loopAttemptId: attemptId,
      createdAt: 7, loopRound: 1, codexFinalAnswer: true, content: detail });
    return { subtaskId, attemptId, eventId: buildLoopPlusFinishEventId(subtaskId, attemptId) };
  });
  scheduler.prepareReviewBatch(4, () => true);
  task.loopPlus = scheduler.snapshot();
  const owner = { taskId: task.id, target: { tabId: "main", cli: "codex" as const, sessionId: task.sessionId! } };
  const route: CloneReviewRoute = { cli: "codex", mainSessionId: "main-session", configDigest: "a".repeat(64), model: "gpt-6.2-sol", thinking: "low" };
  const controller = new AbortController();
  const input = { parentTaskId: task.id, reviewRunId: "recover", route, events, signal: controller.signal, expiresAt: null };
  const scope = captureReviewOutputScope([], "system_default")!;
  let storeReads = 0;
  const service = createLoopPlusReviewMaterials({
    readRuns: () => { storeReads++; return runs; },
    readMessages: (_cli, sessionId) => sessionId === "child-0" ? [messages[0]] : [],
  }, () => root);
  const observe = (request = input) => service.observeVersion(request, owner, task, root);
  await service.issue(task, "main", root, route, scope);
  const original = { ...messages[0] };
  for (const override of [{ codexFinalAnswer: false }, { loopAttemptId: "other" }, { createdAt: 10 }, { content: "old report" }]) {
    Object.assign(messages[0], original, override);
    assert.equal(await observe(), false);
  }
  Object.assign(messages[0], original);
  runs[0].sessionId = "wrong-session";
  assert.equal(await observe(), false);
  runs[0].sessionId = "child-0";
  const currentReview = scheduler.snapshot().currentReview!;
  task.loopPlus = { ...scheduler.snapshot(), currentReview: { ...currentReview, outcome: "unconfirmed" } };
  assert.equal(await observe(), false);
  task.loopPlus = scheduler.snapshot();
  storeReads = 0;
  assert.equal(await observe(), true);
  assert.equal(storeReads, 1);
  const nextDay = Date.now() + 24 * 60 * 60_000;
  t.mock.method(Date, "now", () => nextDay);
  assert.equal(await observe(), true, "an active frozen batch can revalidate its materials after the idle permit would expire");
  const reportPath = task.subTasks[1].communicationFile;
  task.subTasks[1].communicationFile = join(root, "subtasks/round-1-delivery-1.md");
  assert.equal(await observe(), false, "a retargeted report requires fresh review");
  task.subTasks[1].communicationFile = reportPath;
  const frozen = service.readApprovedMaterial(input, owner, task, root)!;
  assert.deepEqual(frozen.snapshot.materials.map(item => item.event), events);
  assert.match(frozen.snapshot.materials[1].evidence[1].text, /round-27-delivery-1.md.*\n本轮报告/u);
  assert.match(frozen.snapshot.materials[0].evidence[1].text, /不可读取/u);
  assert.doesNotMatch(JSON.stringify(frozen.snapshot), /fixture-private-content|旧轮报告/u);
  const request = { ...input, snapshot: frozen.snapshot };
  const eventId = events[1].eventId;
  const slot = bindEvidenceReader({ request, eventIds: [eventId], current: () => !controller.signal.aborted }, service.readEvidence)!;
  assert.match(await slot(events[0].eventId, { root: "workspace", path: "code-2-1.ts" }), /不属于/u);
  writeFileSync(join(root, "code-2-1.ts"), "当前版本，仅在请求后读取");
  assert.equal(await observe(), true);
  assert.equal(await slot(eventId, { root: "workspace", path: "code-2-1.ts" }), "当前版本，仅在请求后读取");
  assert.match(await slot(eventId, { root: "workspace", path: "missing.log" }), /缺失/u);
  const otherOwner = { ...owner, target: { ...owner.target, tabId: "other" } };
  assert.equal(service.readApprovedMaterial(input, otherOwner, task, root), undefined);
  writeFileSync(join(root, "code-2-1.ts"), "已发生变化");
  assert.equal(await observe(), false);
  controller.abort();
  await assert.rejects(() => slot(eventId, { root: "communication", path: "subtasks/round-27-delivery-1.md" }));
});

test("freezes a completed general report while an unrelated general attempt is still running", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-review-parallel-report-")));
  try {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
    const plan = { id: "plan", name: "review", checks: ["other"], otherText: "必须核对原始编号", systemDefault: false } as const;
    let task = {
      id: "parent", cli: "codex", status: "running", workspaceKey: "workspace", sessionId: "main-session",
      loopPlusAcceptancePlan: plan, communicationDir: "reports", subTasks: [
        { id: "survey", title: "Survey", taskType: "general", writeFiles: [], status: "completed", communicationFile: "reports/survey.md" },
        { id: "ongoing", title: "Ongoing", taskType: "general", writeFiles: [], status: "running" },
      ], loopPlus: scheduler.snapshot(),
    } as unknown as LoopTaskRecord;
    const route: CloneReviewRoute = { cli: "codex", mainSessionId: "native-main", configDigest: "a".repeat(64), model: "model", thinking: "high" };
    const owner = { taskId: task.id, target: { cli: "codex" as const, tabId: "main-tab", sessionId: task.sessionId ?? null } };
    const materials = createLoopPlusReviewMaterials(undefined, () => root);
    await materials.issue(task, "main-tab", root, route, captureReviewOutputScope(plan.checks, plan.id)!);
    scheduler.dispatch([{ subtaskId: "survey", attemptId: "survey-attempt", writeFiles: [] }]);
    task = { ...task, loopPlus: scheduler.snapshot() };
    const request: LoopPlusAttemptRequest = { taskId: task.id, subtaskId: "survey", attemptId: "survey-attempt", round: 1,
      title: "Survey", prompt: "", modelPrompt: "", writeFiles: [], targetCli: "codex", execution: { role: "general", configId: null } };
    materials.observeCompletion(request, { id: "run", status: "end", taskRole: "subtask", cli: "codex", sessionId: "survey-session",
      loopTaskId: task.id, loopSubtaskId: "survey", loopRound: 1, loopAttemptId: "survey-attempt", prompt: "", startedAt: 1,
      endedAt: 2, durationMs: 1 }, task);
    scheduler.finish({ subtaskId: "survey", attemptId: "survey-attempt", outcome: "completed",
      detail: "只读调查报告。候选证据与局限已记录。" });
    scheduler.dispatch([{ subtaskId: "ongoing", attemptId: "ongoing-attempt", writeFiles: [] }]);
    task = { ...task, loopPlus: scheduler.snapshot() };
    const event = { eventId: buildLoopPlusFinishEventId("survey", "survey-attempt"), subtaskId: "survey", attemptId: "survey-attempt" };
    const frozenRequest = { parentTaskId: task.id, reviewRunId: "batch", events: [event], route, expiresAt: Date.now() + 10_000,
      signal: new AbortController().signal };
    assert.equal(task.loopPlus && (task.loopPlus as { running: unknown[] }).running.length, 1);
    assert.equal(await materials.observeVersion(frozenRequest, owner, task, root), true);
    const approved = materials.readApprovedMaterial(frozenRequest, owner, task, root);
    assert.ok(approved);
    assert.equal(approved.snapshot.materials[0].evidence[1].kind, "delivery");
    assert.equal(approved.snapshot.materials[0].criteria.find(item => item.id === "other")?.text, plan.otherText);
    assert.equal(approved.snapshot.materials[0].evidence[2].text, "只读调查报告。候选证据与局限已记录。");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("evidence reads bound paths, return UTF-8 head and tail for large logs, and detect replacement", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "review-read-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "测试.log");
  writeFileSync(file, "开始" + "结果".repeat(10000) + "退出码 7");
  const read = await readReviewText(root, file);
  assert.match(read.text, /^开始.*中段已省略.*退出码 7$/su);
  assert.equal(await read.current(), true);
  writeFileSync(join(root, "settings.txt"), "password: example");
  for (const path of ["../测试.log", ".git/config", ".env", "settings.txt", "CON.txt", "src/**"]) {
    await assert.rejects(() => readReviewText(root, path));
  }
  if (process.platform !== "win32") {
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "report.md"), "other task");
    symlinkSync(join(root, "real"), join(root, "redirect"));
    await assert.rejects(() => readReviewText(join(root, "redirect"), "report.md"));
    symlinkSync(file, join(root, "alias.log"));
    await assert.rejects(() => readReviewText(root, "alias.log"));
  }
  linkSync(file, join(root, "other.log"));
  assert.equal(await read.current(), false);
  await assert.rejects(() => readReviewText(root, "other.log"));
});

test("native reviewers may submit immediately or request evidence before submitting", async () => {
  const prompt = "请按材料验收\n{}";
  const report = '[{"verdict":"failed"}]';
  const read = async () => "case-738: exit 7";
  assert.equal(await reviewWithEvidence(prompt, async () => report, () => assert.fail()), report);
  const prompts: string[] = [];
  assert.equal(await reviewWithEvidence(prompt, async text => {
    prompts.push(text);
    return prompts.length === 1 ? JSON.stringify({ readEvidence: [{ eventId: "one", root: "workspace", path: "result.txt" }] }) : report;
  }, read), report);
  assert.doesNotMatch(prompts[0], /case-738/u);
  assert.match(prompts[1], /case-738: exit 7/u);
});
