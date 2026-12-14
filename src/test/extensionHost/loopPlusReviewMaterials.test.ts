import assert = require("node:assert/strict");
import test = require("node:test");
import { linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLoopPlusReviewMaterials } from "../../extensionHost/loopPlusReviewMaterials";
import evidenceApi = require("../../extensionHost/loopPlusReviewEvidence");
import { bindEvidenceReader, readCommunicationReport, readWorkspaceEvidence, reviewRelativePath, reviewWithEvidence } from "../../extensionHost/loopPlusReviewEvidence";
import { receiptFieldsTemplate } from "../../extensionHost/loopPlusReviewReceiptFields";
import { buildCloneReviewPrompt } from "../../extensionHost/loopPlusReviewPrompt";
import { buildCloneReviewReceipt } from "../../extensionHost/loopPlusReviewReceiptHelper";
import { getLoopPlusDefaultAcceptanceCheckNames } from "../../loopPlusAcceptancePlan";
import { parseCloneReviewReceipts } from "../../extensionHost/loopPlusReviewReceipts";
import type { LoopPlusAttemptRequest } from "../../extensionHost/loopPlusOrchestration";
import { buildLoopPlusFinishEventId, createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopTaskRecord } from "../../loopTaskStore";
import { captureReviewOutputScope } from "../../loopPlusReviewScope";
import { cloneReviewDefinitions, freezeCloneReviewRequest, type CloneReviewRoute, type FrozenCloneReviewRequest, type CloneReviewMaterial } from "../../loopplusclonereview";
import type { TaskRunRecord } from "../../promptRunState";
import type { ChatMessage } from "../../webview/types";

test("a new Pi batch can request authorization for a replaced runner, but a frozen batch cannot", async () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const subtaskId = "delivery", attemptId = "delivery-1";
  scheduler.dispatch([{ subtaskId, attemptId, writeFiles: [] }]);
  scheduler.finish({ subtaskId, attemptId, outcome: "completed", detail: "已交付" });
  scheduler.prepareReviewBatch(1, true);
  const task = { id: "parent", cli: "pi", status: "running", workspaceKey: "workspace", sessionId: "ui-session",
    subTasks: [{ id: subtaskId, status: "completed", executionSession: { cli: "pi", sessionId: "child-session" } }],
    loopPlus: scheduler.snapshot() } as unknown as LoopTaskRecord;
  const owner = { taskId: task.id, target: { cli: "pi" as const, sessionId: "ui-session", tabId: "main" } };
  const route: CloneReviewRoute = { cli: "pi", mainSessionId: "native-session", configId: "original-binding", model: "fixture/model", thinking: "low" };
  const replacement = { ...route, configId: "replacement-binding" };
  const request = { parentTaskId: task.id, route, signal: new AbortController().signal, reviewRunId: "review",
    events: [{ subtaskId, attemptId, eventId: buildLoopPlusFinishEventId(subtaskId, attemptId) }], expiresAt: null };
  const root = "/workspace";
  const service = createLoopPlusReviewMaterials({ readRuns: () => [{ id: "run", cli: "pi", taskRole: "subtask", status: "end",
    loopTaskId: task.id, loopSubtaskId: subtaskId, loopAttemptId: attemptId, sessionId: "child-session", loopRound: 1,
    prompt: "", startedAt: 1, endedAt: 2, durationMs: 1, loopPlusNativeFinal: true }], readMessages: () => [] }, () => "/communication");
  const scope = captureReviewOutputScope([], "system_default")!;
  assert.equal(service.issue(task, "main", root, route, scope), "permit-issued");
  assert.equal(await service.observeVersion(request, owner, task, root), true);
  const reasons: string[] = [];
  const report = (reason: string) => { reasons.push(reason); };
  const next = { ...request, route: replacement, signal: new AbortController().signal, reviewRunId: "next" };
  assert.equal(await service.observeVersion(next, owner, task, root, report), false);
  assert.equal(reasons.pop(), "permit-binding-changed");
  assert.equal(await service.observeVersion({ ...next, route: { ...replacement, model: "other/model" } }, owner, task, root, report), false);
  assert.equal(reasons.pop(), "route-changed");
  assert.equal(await service.observeVersion({ ...request, route: replacement }, owner, task, root, report), false);
  assert.equal(reasons.pop(), "route-changed");
  assert.equal(service.issue(task, "main", root, replacement, scope), "permit-issued");
  assert.equal(await service.observeVersion(next, owner, task, root), true);
});

test("cold recovery binds nine deliveries and reads current files on demand independent of write scopes", async t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-recover-materials-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "workspace");
  const communicationDir = join(temp, "communication");
  mkdirSync(join(root, ".tmp/present"), { recursive: true });
  writeFileSync(join(root, ".tmp/present/private-output"), "fixture-private-content");
  mkdirSync(join(root, ".ch/docs/.local"), { recursive: true });
  writeFileSync(join(root, ".ch/docs/FEATURE_INVENTORY.md"), "Loop+ 验收能力说明，仅供本任务引用核对。");
  writeFileSync(join(root, ".ch/docs/.local/private.md"), "不应提供的隐藏缓存。");
  mkdirSync(join(communicationDir, "subtasks"), { recursive: true });
  writeFileSync(join(root, "payload.exe"), "forbidden-type-marker");
  writeFileSync(join(root, "code-2-8.ts"), "over-count-marker");
  const reads = t.mock.method(evidenceApi, "readWorkspaceEvidence");
  const reportBody = "本轮报告：请核对 `.ch/docs/FEATURE_INVENTORY.md`、`.ch/docs/.local/private.md`、`code-2-1.ts`、`src/View.tsx`、"
    + "`code-2-0.ts`、`code-2-2.ts`、`code-2-3.ts`、`code-2-4.ts`、`code-2-5.ts`、`code-2-6.ts`、`code-2-7.ts`、`code-2-8.ts`。"
    + "测试命令 `node --test code-2-1.ts src/View.tsx` 中的文件参数应逐个提取，整条命令不应计作路径。"
    + "普通反引号文本 `这不是源码路径` 不应占用名额，文件扩展名必须完整匹配。另核对 [二进制](payload.exe) 和 `../outside.ts`。";
  writeFileSync(join(communicationDir, "subtasks/round-27-delivery-1.md"), reportBody);
  const largePaths = ["large-a.ts", "large-b.ts", "large-c.ts"];
  for (const path of largePaths) writeFileSync(join(root, path), "头" + "文".repeat(8189) + "尾");
  writeFileSync(join(communicationDir, "subtasks/round-27-delivery-3.md"), largePaths.map(path => "`" + path + "`").join("、"));
  writeFileSync(join(communicationDir, "subtasks/round-1-delivery-1.md"), "旧轮报告");
  const audit = join(communicationDir, "subtasks", "审计 明细-logs.md");
  writeFileSync(audit, "6 通过，9 失败");
  writeFileSync(join(root, "审计 明细.md"), "工作区同名文件");
  writeFileSync(join(communicationDir, "inputs.txt"), "派发输入");
  writeFileSync(join(communicationDir, "subtasks", "result.log"), "完成说明中的日志");
  writeFileSync(join(communicationDir, "subtasks/round-27-delivery-4.md"),
    "附报见 [逐项记录](<审计 明细-logs.md#返工>)。另有 [日志](<subtasks/result.log>)。");
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 10 });
  const runs: TaskRunRecord[] = [];
  const messages: ChatMessage[] = [];
  const task = { id: "parent", cli: "codex", status: "running", workspaceKey: "workspace", sessionId: "main-session",
    subTasks: [], loopPlus: scheduler.snapshot() } as unknown as LoopTaskRecord;
  const events = Array.from({ length: 9 }, (_, i) => {
    const subtaskId = "delivery-" + i, attemptId = subtaskId + "-1", sessionId = "child-" + i;
    const detail = i === 4 ? "日志见 `subtasks/result.log`。" : "已提交本项调查或文件交付 " + i;
    if (i === 2) {
      mkdirSync(join(root, "src"));
      writeFileSync(join(root, "src/View.tsx"), "export const viewFixture = true;");
    }
    const writeFiles = i === 0 ? [] : i === 1 ? ["src/**", join(root, ".tmp/removed/**")] : Array.from({ length: i === 2 ? 8 : 3 }, (_, n) => {
      const filename = `code-${i}-${n}.ts`;
      writeFileSync(join(root, filename), "fixture-private-content".repeat(n === 0 ? 10 : 1));
      return filename;
    });
    task.subTasks.push({ id: subtaskId, title: subtaskId, status: "completed", taskType: i === 0 ? "general" : "backend",
      writeFiles, communicationFile: join(communicationDir, "subtasks", `round-27-${subtaskId}.md`),
      ...(i === 4 ? { prompt: `读取输入 [明细](<${join(communicationDir, "inputs.txt")}>)。` } : {}),
      executionSession: { cli: "codex", configId: null, sessionId } });
    scheduler.dispatch([{ subtaskId, attemptId, writeFiles }]);
    scheduler.finish({ subtaskId, attemptId, outcome: "completed", detail });
    runs.push({ id: subtaskId, cli: "codex", taskRole: "subtask", status: "end", loopTaskId: task.id,
      loopSubtaskId: subtaskId, loopAttemptId: attemptId, sessionId, loopRound: 1, prompt: "", startedAt: 5, endedAt: 9, durationMs: 4,
      ...(i > 0 ? { loopPlusNativeFinal: true } : {}) });
    messages.push({ id: subtaskId, role: "assistant", taskRole: "subtask", loopTaskId: task.id, loopSubtaskId: subtaskId, loopAttemptId: attemptId,
      createdAt: 7, loopRound: 1, codexFinalAnswer: true, content: detail });
    return { subtaskId, attemptId, eventId: buildLoopPlusFinishEventId(subtaskId, attemptId) };
  });
  scheduler.prepareReviewBatch(9, true);
  task.loopPlus = scheduler.snapshot();
  const owner = { taskId: task.id, target: { tabId: "main", cli: "codex" as const, sessionId: task.sessionId! } };
  const route: CloneReviewRoute = { cli: "codex", mainSessionId: "main-session", configId: "a".repeat(64), model: "gpt-6.2-sol", thinking: "low" };
  const controller = new AbortController();
  const input = { parentTaskId: task.id, reviewRunId: "recover", route, events, signal: controller.signal, expiresAt: null };
  const scope = captureReviewOutputScope([], "system_default")!;
  let storeReads = 0;
  const service = createLoopPlusReviewMaterials({
    readRuns: () => { storeReads++; return runs; },
    readMessages: (_cli, sessionId) => sessionId === "child-0" ? [messages[0]] : [],
  }, () => communicationDir);
  const observe = (request = input) => service.observeVersion(request, owner, task, root);
  assert.equal(await observe(), false, "the first read requires an issued permit");
  assert.equal(reads.mock.callCount(), 0);
  const priorRoute = { ...route, configId: "previous-native-binding" };
  assert.equal(service.issue(task, "main", root, priorRoute, scope), "permit-issued");
  const reasons: string[] = [];
  const reason = (code: string) => { reasons.push(code); };
  assert.equal(await service.observeVersion(input, owner, task, root, reason), false);
  assert.equal(reasons.pop(), "permit-binding-changed");
  assert.equal(await service.observeVersion({ ...input, route: { ...route, mainSessionId: "other-thread" } }, owner, task, root, reason), false);
  assert.equal(reasons.pop(), "thread-mismatch");
  assert.equal(await service.observeVersion(input, { ...owner, target: { ...owner.target, tabId: "other" } }, task, root, reason), false);
  assert.equal(reasons.pop(), "permit-tab-changed");
  assert.equal(await service.observeVersion(input, owner, task, join(root, "other"), reason), false);
  assert.equal(reasons.pop(), "permit-workspace-changed");
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(service.issue(task, "main", root, route, scope), "permit-issued");
  assert.equal(await service.observeVersion(input, owner, task, join(root, "other")), false,
    "a permit cannot authorize the first read in a different workspace");
  assert.equal(await service.observeVersion({ ...input, signal: AbortSignal.abort() }, owner, task, root), false);
  assert.equal(reads.mock.callCount(), 0);
  t.diagnostic("First read denied before file I/O for missing permit, wrong workspace and cancelled batch");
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
  assert.equal(await service.observeVersion({ ...input, route: priorRoute }, owner, task, root, reason), false);
  assert.equal(reasons.pop(), "route-changed", "a frozen batch cannot renew a superseded binding");
  const nextDay = Date.now() + 24 * 60 * 60_000;
  t.mock.method(Date, "now", () => nextDay);
  assert.equal(await observe(), true, "an active frozen batch can revalidate its materials after the idle permit would expire");
  const frozen = service.readApprovedMaterial(input, owner, task, root)!;
  assert.deepEqual(frozen.snapshot.materials.map(item => item.event), events);
  const frozenPolicy = frozen.snapshot.materials[0].reportPolicyVersion;
  task.loopPlus = { ...scheduler.snapshot(), currentReview: { ...currentReview, acceptancePolicyVersion: frozenPolicy === 3 ? 2 : 3 } };
  assert.equal(await observe(), false, "a changed acceptance policy invalidates a frozen receipt");
  task.loopPlus = scheduler.snapshot();
  assert.equal(reads.mock.callCount(), 0, "admission carries paths without reading or freezing file contents");
  const evidence = frozen.snapshot.materials[1].evidence;
  const report = evidence.find(item => item.id === "delivery-report")!;
  assert.equal(report.text, "subtasks/round-27-delivery-1.md");
  assert.ok(!evidence.some(item => item.id === "delivery-report-content"));
  assert.equal(evidence.find(item => item.id === "workspace-root")?.text, root);
  const request = freezeCloneReviewRequest({ ...input, snapshot: frozen.snapshot });
  assert.ok(request, "the recovered batch must pass reviewer admission");
  await t.test("reads task communication files, relative links and current workspace contents", async () => {
    const id = events[4].eventId;
    const read = (path: string) => service.readEvidence(request, id, { root: "communication", path });
    assert.equal(await read("审计 明细-logs.md"), "6 通过，9 失败");
    unlinkSync(audit);
    assert.match(await read(audit), /ENOENT/u);
    writeFileSync(audit, "已更新的审计记录");
    assert.equal(await read("subtasks/审计 明细-logs.md"), "已更新的审计记录");
    assert.equal(await read(join(communicationDir, "inputs.txt")), "派发输入");
    assert.equal(await read("subtasks/result.log"), "完成说明中的日志");
    assert.equal(await read("subtasks/round-1-delivery-1.md"), "旧轮报告");
    assert.equal(await service.readEvidence(request, id, { root: "workspace", path: "审计 明细.md" }), "工作区同名文件");
    const external = join(temp, "other-task.md");
    writeFileSync(external, "工作区外的参考资料");
    assert.equal(await read(external), "工作区外的参考资料");
    assert.equal(await service.readEvidence(request, id, { root: "workspace", path: external }), "工作区外的参考资料");
    assert.equal(await service.readEvidence(request, id, { root: "workspace", path: "../other-task.md" }), "工作区外的参考资料");
    assert.equal(await read("../../other-task.md"), "工作区外的参考资料");
  });
  const eventId = events[1].eventId;
  const slot = bindEvidenceReader({ request, eventIds: [eventId], current: () => !controller.signal.aborted }, service.readEvidence)!;
  const shared = { root: "workspace", path: "code-2-1.ts" } as const;
  assert.equal(await slot(eventId, { root: "workspace", path: ".ch/docs/.local/private.md" }), "不应提供的隐藏缓存。");
  assert.equal(await slot(eventId, { root: "workspace", path: "payload.exe" }), "forbidden-type-marker");
  assert.equal(await slot(eventId, { root: "workspace", path: "code-2-8.ts" }), "over-count-marker");
  writeFileSync(join(root, "code-2-8.ts"), "after reviewer read");
  assert.equal(await slot(eventId, { root: "workspace", path: "code-2-8.ts" }), "after reviewer read");
  const location = { root: "communication", path: report.text } as const;
  assert.equal(await slot(eventId, location), reportBody);
  writeFileSync(join(communicationDir, report.text), "当前报告");
  assert.equal(await observe(), true);
  assert.equal(await slot(eventId, location), "当前报告");
  assert.match(await slot(events[0].eventId, shared), /不属于/u);
  writeFileSync(join(root, shared.path), "当前版本，仅在请求后读取");
  assert.equal(await observe(), true);
  assert.equal(await slot(eventId, shared), "当前版本，仅在请求后读取");
  assert.equal(await service.readEvidence(request, events[7].eventId, shared), "当前版本，仅在请求后读取");
  assert.match(await slot(eventId, { root: "workspace", path: "missing.log" }), /ENOENT/u);
  writeFileSync(join(root, "missing.log"), "后创建的证据");
  assert.equal(await slot(eventId, { root: "workspace", path: "missing.log" }), "后创建的证据");
  for (const path of largePaths) assert.equal(await slot(eventId, { root: "workspace", path }), "头" + "文".repeat(8189) + "尾");
  const otherOwner = { ...owner, target: { ...owner.target, tabId: "other" } };
  assert.equal(service.readApprovedMaterial(input, otherOwner, task, root), undefined);
  utimesSync(join(root, shared.path), 120, 120);
  assert.equal(await observe(), true);
  unlinkSync(join(root, shared.path));
  assert.equal(await observe(), true, "file changes do not invalidate the event identity");
  assert.match(await slot(eventId, shared), /ENOENT/u);
  assert.equal(await service.observeVersion(input, owner, task, root, undefined, [events[2].eventId]), true);
  service.revoke(task.id);
  assert.equal(await service.observeVersion(input, owner, task, root), false, "a revoked permit cannot revalidate frozen materials");
  await assert.rejects(() => service.readEvidence(request, eventId, shared), /验收已失效/u);
  t.diagnostic("Frozen policy drift and revoked permit rejected at receipt validation; revoked evidence inaccessible");
  controller.abort();
  await assert.rejects(() => slot(eventId, { root: "communication", path: "subtasks/round-27-delivery-1.md" }));
});

test("report paths inside the communication root can be represented relative to it", () => {
  for (const path of [".agents/skills/docx-template-authoring/SKILL.md", ".ch/docs/.local/recall.md", ".ch/secrets/review.md",
    ".ch/docs/auth/review.md", ".git/config", ".env", "subtasks/round-27-auth-logs.md", "node_modules/example/index.js"]) {
    assert.equal(reviewRelativePath("/workspace", path), path);
  }
  for (const path of ["../outside.md", "/other/outside.md", "src/**", "CON.txt"]) assert.equal(reviewRelativePath("/workspace", path), undefined);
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
    const route: CloneReviewRoute = { cli: "codex", mainSessionId: "native-main", configId: "a".repeat(64), model: "model", thinking: "high" };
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
    assert.ok(freezeCloneReviewRequest({ ...frozenRequest, snapshot: approved.snapshot }), "the completed delivery must pass reviewer admission");
    assert.equal(approved.snapshot.materials[0].criteria.find(item => item.id === "other")?.text, plan.otherText);
    assert.equal(approved.snapshot.materials[0].evidence.find(item => item.id === "delivery-report")?.text, "reports/survey.md");
    assert.match(await materials.readEvidence({ ...frozenRequest, snapshot: approved.snapshot }, event.eventId, { root: "communication", path: "reports/survey.md" }), /ENOENT/u);
    assert.equal(approved.snapshot.materials[0].evidence.find(item => item.id === "execution-result")?.text,
      "执行终态：completed\n执行说明：只读调查报告。候选证据与局限已记录。");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("freezes a failed scheduler finish without requiring a successful native run", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-failed-review-materials-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ subtaskId: "failed", attemptId: "failed-attempt", writeFiles: [] }]);
  scheduler.finish({ subtaskId: "failed", attemptId: "failed-attempt", outcome: "failed", detail: "执行准备阶段发生应用错误。" });
  scheduler.prepareReviewBatch(1, true);
  const task = { id: "parent", cli: "codex", status: "running", workspaceKey: "workspace", sessionId: "main-session",
    subTasks: [{ id: "failed", title: "失败交付", status: "blocked", prompt: "完成接口", writeFiles: [] }],
    loopPlus: scheduler.snapshot() } as unknown as LoopTaskRecord;
  const owner = { taskId: task.id, target: { tabId: "main", cli: "codex" as const, sessionId: task.sessionId! } };
  const route: CloneReviewRoute = { cli: "codex", mainSessionId: "main-session", configId: "a".repeat(64), model: "model", thinking: "low" };
  const service = createLoopPlusReviewMaterials(undefined, () => root);
  assert.equal(service.issue(task, "main", root, route, captureReviewOutputScope([], "system_default")!), "permit-issued");
  const event = { eventId: buildLoopPlusFinishEventId("failed", "failed-attempt"), subtaskId: "failed", attemptId: "failed-attempt" };
  const request = { parentTaskId: task.id, reviewRunId: "review", events: [event], route, expiresAt: Date.now() + 10_000,
    signal: new AbortController().signal };
  assert.equal(await service.observeVersion(request, owner, task, root), true);
  const approved = service.readApprovedMaterial(request, owner, task, root)!;
  const frozen = freezeCloneReviewRequest({ ...request, snapshot: approved.snapshot });
  assert.ok(frozen, "the failed delivery must pass reviewer admission");
  const result = frozen.snapshot.materials[0].evidence.find(item => item.id === "execution-result")?.text;
  assert.equal(result, "执行终态：failed\n执行说明：执行准备阶段发生应用错误。");
  assert.match(buildCloneReviewPrompt(frozen, frozen.snapshot.materials), /failed 或 stopped 的交付不能判为通过/u);
});

test("evidence reads complete UTF-8 files including hidden paths, empty files, links and credential examples", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "review-read-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "测试.log");
  writeFileSync(file, "开始" + "结果".repeat(10000) + "退出码 7");
  mkdirSync(join(root, "directory.txt"));
  await assert.rejects(() => readWorkspaceEvidence(root, "directory.txt"));
  writeFileSync(join(root, "binary.txt"), Buffer.from([0xff, 0x00]));
  await assert.rejects(() => readWorkspaceEvidence(root, "binary.txt"));
  const read = await readWorkspaceEvidence(root, file);
  assert.equal(read.text, "开始" + "结果".repeat(10000) + "退出码 7");
  const frozenContent = read.text;
  const replacement = join(root, "new.log");
  const originalText = "开始" + "结果".repeat(10000) + "退出码 7";
  writeFileSync(replacement, originalText);
  renameSync(replacement, file);
  assert.equal(read.text, frozenContent, "an atomic save after first read cannot replace the frozen evidence");
  writeFileSync(file, originalText.replace("退出码 7", "退出码 0"));
  assert.equal(read.text, frozenContent, "a later edit cannot trigger a reread or change the snapshot");
  writeFileSync(join(root, "settings.txt"), "password: example");
  assert.equal((await readWorkspaceEvidence(root, "settings.txt")).text, "password: example");
  mkdirSync(join(root, ".agents/skills/example"), { recursive: true });
  writeFileSync(join(root, ".agents/skills/example/SKILL.md"), "隐藏技能正文");
  assert.equal((await readWorkspaceEvidence(root, ".agents/skills/example/SKILL.md")).text, "隐藏技能正文");
  writeFileSync(join(root, ".env"), "API_KEY=example");
  assert.equal((await readWorkspaceEvidence(root, ".env")).text, "API_KEY=example");
  writeFileSync(join(root, "empty.txt"), "");
  assert.equal((await readWorkspaceEvidence(root, "empty.txt")).text, "");
  for (const path of ["../测试.log", "CON.txt", "src/**"]) {
    await assert.rejects(() => readWorkspaceEvidence(root, path));
  }
  if (process.platform !== "win32") {
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "report.md"), "other task");
    symlinkSync(join(root, "real"), join(root, "redirect"));
    assert.equal((await readWorkspaceEvidence(join(root, "redirect"), "report.md")).text, "other task");
    symlinkSync(join(root, "real"), join(root, "real", "outside"));
    assert.equal((await readWorkspaceEvidence(join(root, "real", "outside"), "../../测试.log")).text, originalText.replace("退出码 7", "退出码 0"));
    symlinkSync(file, join(root, "real", "escape.log"));
    assert.equal((await readWorkspaceEvidence(join(root, "real"), "escape.log")).text, originalText.replace("退出码 7", "退出码 0"));
    symlinkSync(file, join(root, "alias.log"));
    assert.equal((await readWorkspaceEvidence(root, "alias.log")).text, originalText.replace("退出码 7", "退出码 0"));
  }
  linkSync(file, join(root, "other.log"));
  assert.equal((await readWorkspaceEvidence(root, "other.log")).text, originalText.replace("退出码 7", "退出码 0"));
});

test("communication reports return complete current text", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "review-report-read-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const report = join(root, "round.md");
  writeFileSync(report, "开头" + "内容".repeat(20_000) + "结尾");
  const text = await readCommunicationReport(root, report);
  assert.equal(text, "开头" + "内容".repeat(20_000) + "结尾");
  if (process.platform !== "win32") {
    symlinkSync(report, join(root, "alias.md"));
    assert.equal(await readCommunicationReport(root, "alias.md"), text);
  }
});

test("reviewer receives report and source content in one request", async () => {
  const prompt = '验收\n' + JSON.stringify({ eventId: "survey", evidence: [
    { id: "delivery-report-content", text: "本轮报告请核对 result.log" },
    { id: "reported-source-1", text: "result.log\\ncase-738: exit 7" },
  ] });
  const prompts: string[] = [];
  const result = await reviewWithEvidence(prompt, async text => {
    prompts.push(text);
    assert.match(text, /本轮报告请核对 result\.log/u);
    assert.match(text, /case-738: exit 7/u);
    return '[{"verdict":"failed"}]';
  });
  assert.equal(prompts.length, 1);
  assert.equal(result, '[{"verdict":"failed"}]');
});

function reportMaterial(eventId: string, version: 1 | 2 | 3 | 4 | 5 | 6 = 5): CloneReviewMaterial {
  return { event: { eventId, subtaskId: "sub-" + eventId, attemptId: "attempt-" + eventId }, reportPolicyVersion: version,
    criteria: [...getLoopPlusDefaultAcceptanceCheckNames(version).map(name => ({ id: name.replace(/ /gu, "-"), text: name })),
      { id: "security", text: "专项证据" }], evidence: [{ id: "proof", kind: "test", text: "冻结结果" }] };
}

function reviewSlot(materials: CloneReviewMaterial[]) {
  const events = materials.map(material => material.event);
  const request: FrozenCloneReviewRequest = { parentTaskId: "parent", reviewRunId: "run", snapshot: { id: "snapshot", materials },
    route: { cli: "codex", mainSessionId: "main", configId: "a".repeat(64), model: "model", thinking: "low" },
    expiresAt: null, signal: new AbortController().signal, events };
  return { request, eventIds: events.map(event => event.eventId), current: () => true };
}

const quotedEvidence = String.raw`接口返回 {"path":"C:\tmp\x"}，引号与反斜杠均已核对。`;

function reportLines(material: CloneReviewMaterial, failed = false) {
  const lines = ["acceptance " + (failed ? "failed" : "passed"), "reason " + quotedEvidence];
  for (const { id } of material.criteria) {
    const result = failed && id === (material.reportPolicyVersion === 6 ? "dispatched-work" : "tests") ? "fail" : "pass";
    if ((material.reportPolicyVersion ?? 1) < 3) lines.push(`${id} ${result} ${quotedEvidence}`);
    if (material.reportPolicyVersion !== 1) {
      for (const criterion of cloneReviewDefinitions(id, material.reportPolicyVersion)) {
        lines.push(`${id}/${criterion.id} ${result} ${quotedEvidence}`);
      }
    }
  }
  if (failed) lines.push("repairGuidance 修正缺失的返回字段并复验。");
  return lines.join("\n");
}

const section = (id: string, fields: string) => ["buildReceipt " + id, fields, "endReceipt"].join("\n");

test("passes delivery paths to the reviewer without classifying incidental report references", async t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-java-evidence-")));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const root = join(temp, "workspace");
  const communicationDir = join(temp, "communication");
  mkdirSync(root);
  mkdirSync(communicationDir);
  mkdirSync(join(root, ".tmp"));
  const files = { "Sort.java": "class Sort {}", ".gitignore": ".tmp/\n", ".tmp/Check.java": "class Check {}" };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  const report = ["已读取执行规则 loop-plus/attempt.md；已查阅 AGENTS.md。与 Arrays.sort 和 `Collections.sort` 对照。",
    "建议写入文件/范围：Sort.java、.gitignore、.tmp", "```sh", `javac -d "${join(root, ".tmp")}" Sort.java`,
    'javac -cp .tmp -d .tmp ".tmp/Check.java"', "cat Sort.java .gitignore", "```", "PASS: 108 checks"].join("\n");
  const writeFiles = ["Sort.java", ".gitignore", ".tmp", "expected.txt"];
  const event = { subtaskId: "java", attemptId: "java-1", eventId: buildLoopPlusFinishEventId("java", "java-1") };
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ ...event, writeFiles }]);
  scheduler.finish({ ...event, outcome: "completed", detail: "执行完毕" });
  scheduler.prepareReviewBatch(1, true);
  const task = { id: "parent", cli: "codex", status: "running", workspaceKey: "workspace", sessionId: "main",
    subTasks: [{ id: "java", status: "completed", writeFiles, communicationFile: join(communicationDir, "report.md"),
      executionSession: { cli: "codex", sessionId: "child", configId: null } }], loopPlus: scheduler.snapshot() } as unknown as LoopTaskRecord;
  const route = reviewSlot([]).request.route;
  const owner = { taskId: task.id, target: { cli: "codex" as const, sessionId: "main", tabId: "tab" } };
  const run: TaskRunRecord = { id: "run", cli: "codex", status: "end", sessionId: "child", taskRole: "subtask", loopTaskId: task.id,
    loopSubtaskId: event.subtaskId, loopRound: 1, loopAttemptId: event.attemptId, loopPlusNativeFinal: true, prompt: "", startedAt: 1, endedAt: 2, durationMs: 1 };
  const freeze = async (body: string) => {
    writeFileSync(join(communicationDir, "report.md"), body);
    const service = createLoopPlusReviewMaterials({ readRuns: () => [run], readMessages: () => [] }, () => communicationDir);
    const request = { route, events: [event], parentTaskId: task.id, reviewRunId: "run", signal: new AbortController().signal, expiresAt: null };
    assert.equal(service.issue(task, "tab", root, route, captureReviewOutputScope([], "system_default")!), "permit-issued");
    assert.equal(await service.observeVersion(request, owner, task, root), true);
    return service.readApprovedMaterial(request, owner, task, root)!.snapshot.materials[0];
  };
  const material = await freeze(report);
  assert.ok(!material.evidence.some(item => item.id.startsWith("reported-")));
  assert.equal(material.evidence.find(item => item.id === "workspace-files")?.text, JSON.stringify(writeFiles));
  const receipt = await reviewWithEvidence("审核", async () => section(event.eventId, reportLines(material)), reviewSlot([material]));
  assert.equal(JSON.parse(receipt)[0].report.acceptance, "passed");
});

test("并行首次验收按派单核查场景，并在原有返工字段交接范围与证据", () => {
  const material = reportMaterial("event", 6);
  const slot = reviewSlot([material]);
  const prompt = buildCloneReviewPrompt(slot.request, [material]);
  assert.doesNotMatch(prompt, /required_verification/u);
  assert.match(prompt, /开发阶段不因未跑测试或构建判失败/u);
  assert.match(prompt, /范围外阻断写明影响和复验条件，不要求本子任务越界修复/u);
  assert.match(prompt, /测试总数不能证明具体场景已覆盖.*遇到阻断仍核对/u);
  assert.match(prompt, /repairGuidance.*原目标与范围限制.*各必要项状态.*可复用证据/u);
  const guidance = "仅改扫描逻辑。R1-A1 已通过，保留缓存复用。R1-A2 缺目录变更断言，补测后应找到新目录。";
  const fields = reportLines(material, true).replace(/^repairGuidance .*$/mu, `repairGuidance ${guidance}`);
  const receipt = buildCloneReviewReceipt(slot.request, material, fields);
  assert.ok("json" in receipt);
  const parsed = parseCloneReviewReceipts(slot.request, [material], `[${receipt.json}]`);
  assert.equal(parsed?.[0].report?.repairGuidance, guidance);
  const { reportPolicyVersion, ...legacy } = material;
  assert.doesNotMatch(buildCloneReviewPrompt(slot.request, [legacy]), /repairGuidance/u);
});

test("the script fields round-trip quotes, frozen identity and the V1–V6 report through the ordinary validator", async () => {
  for (const version of [1, 2, 3, 4, 5, 6] as const) {
    const material = { ...reportMaterial("event", version), priorAcceptanceFailures: 4 };
    const slot = reviewSlot([material]);
    const fields = reportLines(material);
    assert.match(receiptFieldsTemplate(material), /buildReceipt event/u);
    assert.equal(receiptFieldsTemplate(material).includes("security/"), version !== 1);
    const output = await reviewWithEvidence("review", async () => section("event", fields), slot);
    const receipt = parseCloneReviewReceipts(slot.request, [material], output)?.[0];
    assert.equal(receipt?.verdict, "pass");
    assert.deepEqual(receipt?.report?.checks?.map(check => check.name), getLoopPlusDefaultAcceptanceCheckNames(version));
    assert.equal(receipt.report?.reason, quotedEvidence);
    assert.equal(receipt.report.acceptancePlanResults?.[0].key, "security");
    const rejected = buildCloneReviewReceipt(slot.request, material, reportLines(material, true));
    assert.deepEqual(rejected, { reason: "receipt-fields", field: "requirementGap", fieldProblem: "missing-field" });
    const failedFields = reportLines(material, true) + "\nrequirementGap 缺少字段\nfailedApproach 只改文案\nverification 复验契约";
    const failed = await reviewWithEvidence("review", async () => section("event", failedFields), slot);
    const review = parseCloneReviewReceipts(slot.request, [material], failed)?.[0].report;
    assert.equal(review?.acceptance, "failed");
    assert.equal(review.repairGuidance?.match(/具体修复步骤/gu)?.length, 1);
    for (const conflict of [{ reviewRunId: "other" }, { report: { reviewEventId: "other" } }]) {
      assert.equal("reason" in buildCloneReviewReceipt(slot.request, material, JSON.stringify(conflict)), true);
    }
  }
});

test("a malformed middle submission falls back after one correction with both valid siblings retained", async () => {
  const materials = ["first", "second", "third"].map(id => reportMaterial(id));
  const slot = reviewSlot(materials);
  const notes: Array<[string, string, number]> = [];
  const calls: string[] = [];
  const output = await reviewWithEvidence("审核\n{}", async prompt => {
    calls.push(prompt);
    if (calls.length === 2) assert.deepEqual(JSON.parse(prompt.split("\n").at(-1)!).materials.map((row: CloneReviewMaterial) => row.event.eventId), ["second"]);
    return [section("third", reportLines(materials[2])), section("second", '{"unterminated'),
      section("first", reportLines(materials[0]))].join("\n");
  }, { ...slot,
    onReceiptDiagnostic: (event, reason, attempt) => notes.push([event, reason, attempt]) });
  assert.deepEqual(JSON.parse(output).map((r: {eventId: string; verdict: string}) => [r.eventId, r.verdict]),
    [["first", "pass"], ["second", "inconclusive"], ["third", "pass"]]);
  assert.deepEqual(notes, [["second", "receipt-json", 0], ["second", "receipt-repair-requested", 1], ["second", "receipt-json", 1], ["second", "receipt-repair-exhausted", 1]]);
  assert.equal(calls.length, 2);
});

test("a truncated singleton JSON receives helper diagnostics and an event-scoped field template", async () => {
  const material = reportMaterial("singleton");
  const prompts: string[] = [];
  const output = await reviewWithEvidence("审核", async prompt => {
    prompts.push(prompt);
    if (prompts.length === 1) return section("singleton", '{"acceptance":"passed","reason":"unterminated');
    const problems = JSON.parse(prompt.split("\n")[1]);
    assert.equal(problems[0].eventId, "singleton");
    assert.equal(problems[0].reason, "receipt-json");
    assert.equal(typeof problems[0].format.position.line, "number");
    assert.equal(typeof problems[0].format.position.column, "number");
    assert.match(problems[0].feedback, /JSON 错误位置/u);
    assert.match(prompt, /buildReceipt singleton/u);
    assert.match(prompt, /不要手写 JSON/u);
    return section("singleton", reportLines(material));
  }, reviewSlot([material]));
  assert.equal(prompts.length, 2);
  assert.equal(JSON.parse(output)[0].report.acceptance, "passed");
});

test("missing or duplicate submissions request only their frozen events and retain FIFO", async () => {
  const materials = ["first", "second", "third"].map(id => reportMaterial(id));
  const slot = reviewSlot(materials);
  let calls = 0;
  const output = await reviewWithEvidence("审核", async prompt => {
    calls++;
    if (calls === 1) return [section("third", reportLines(materials[2])), section("second", "bad"), section("second", "bad")].join("\n");
    const problems = JSON.parse(prompt.split("\n")[1]);
    assert.deepEqual(problems.map((item: { eventId: string }) => item.eventId), ["first", "second"]);
    return [section("first", reportLines(materials[0])), section("second", reportLines(materials[1]))].join("\n");
  }, slot);
  assert.equal(calls, 2);
  const rows = JSON.parse(output);
  assert.deepEqual(rows.map((r: {eventId: string; verdict: string}) => [r.eventId, r.verdict]), [["first", "pass"], ["second", "pass"], ["third", "pass"]]);
});

test("a valid reviewer verdict settles despite missing previews; only an explicitly undecidable event goes to main", async () => {
  const materials = ["pass", "repair", "unknown"].map(id => ({ ...reportMaterial(id), evidence: [
    { id: "reported-reference-external", kind: "delivery" as const, text: "报告提到了终端配置。" },
    { id: "reported-source-unavailable", kind: "delivery" as const, text: "报告提及 .tmp/Example.class，未附预览。" },
  ] }));
  const [pass, repair, unknown] = materials;
  assert.doesNotMatch(receiptFieldsTemplate(pass), /evidenceScope/u);
  const diagnostics: unknown[] = [];
  const response = await reviewWithEvidence("审核", async () => [
    section("pass", reportLines(pass)),
    section("repair", reportLines(repair, true)),
    section("unknown", "acceptance inconclusive\nreason 无法判断本项外部交付。"),
  ].join("\n"), { ...reviewSlot(materials), onReceiptDiagnostic: (id, reason, attempt, issue) =>
    diagnostics.push([id, reason, attempt, issue?.evidenceGaps]) });
  const [passed, failed, fallback] = JSON.parse(response);
  assert.equal(passed.report.acceptance, "passed");
  assert.equal(failed.report.acceptance, "failed");
  assert.ok(failed.report.repairGuidance);
  assert.deepEqual([fallback.eventId, fallback.reason], [unknown.event.eventId, "receipt-evidence"]);
  assert.deepEqual(diagnostics, [["unknown", "receipt-evidence", 0, ["reviewer-inconclusive", "reported-source-unavailable"]]]);
});

test("a reviewer reads its report and additional files in the same slot; correction only sees its event's reads", async () => {
  const materials = ["one", "two"].map(id => reportMaterial(id));
  const calls: string[] = [];
  const reads: string[] = [];
  const output = await reviewWithEvidence("审核", async prompt => {
    calls.push(prompt);
    if (calls.length === 1) return JSON.stringify({ readEvidence: [
      { eventId: "one", root: "communication", path: "one.md" }, { eventId: "two", root: "workspace", path: "two.sql" },
      { eventId: "foreign", root: "communication", path: "other.md" },
    ] });
    if (calls.length === 2) {
      assert.match(prompt, /ONLY_ONE/u);
      assert.match(prompt, /ONLY_TWO/u);
      return section("one", reportLines(materials[0])) + "\n" + section("two", "malformed");
    }
    assert.doesNotMatch(prompt, /ONLY_ONE/u);
    assert.match(prompt, /ONLY_TWO/u);
    return section("two", reportLines(materials[1]));
  }, reviewSlot(materials), async (_request, id, location) => {
    reads.push(id + "/" + location.path);
    return id === "one" ? "ONLY_ONE" : "ONLY_TWO";
  });
  assert.deepEqual(reads, ["one/one.md", "two/two.sql"]);
  assert.equal(calls.length, 3);
  assert.deepEqual(JSON.parse(output).map((row: { verdict: string }) => row.verdict), ["pass", "pass"]);
});

test("two incomplete formal reports share one correction while the verified sibling keeps its FIFO position", async () => {
  const materials = ["one", "two", "three"].map(id => reportMaterial(id));
  const fields = materials.map((material, i) => reportLines(material, i === 2));
  const slot = reviewSlot(materials);
  let calls = 0;
  const result = await reviewWithEvidence("审核", async (prompt, count) => {
    if (++calls === 1) return [
      section("three", fields[2].replace(/^(tests\/required_verification) .*$/mu, "$1 fail")),
      section("two", fields[1]),
      section("one", fields[0].replace(/^tests\/required_verification .*$/mu, "")),
    ].join("\n");
    assert.equal(count, 2);
    const feedback = JSON.parse(prompt.split("\n")[1]);
    assert.deepEqual(feedback.map((row: { eventId: string; fieldProblem: string }) => [row.eventId, row.fieldProblem]),
      [["one", "missing-field"], ["three", "missing-detail"]]);
    const payload = JSON.parse(prompt.split("\n").at(-1)!);
    assert.deepEqual(payload.materials.map((row: CloneReviewMaterial) => row.event.eventId), ["one", "three"]);
    return [section("three", fields[2].replace(/ fail /gu, " FAILED ")), section("one", fields[0].replace(/ pass /gu, " Passed "))].join("\n");
  }, slot);
  assert.equal(calls, 2);
  const rows = parseCloneReviewReceipts(slot.request, materials, result)!;
  assert.deepEqual(rows.map(row => [row.eventId, row.report?.acceptance]), [["one", "passed"], ["two", "passed"], ["three", "failed"]]);
  assert.ok(rows[2].report?.checks?.find(check => check.name === "tests")?.criteria?.some(item => !item.passed));
});

for (const failure of ["wrong-event", "unbound", "provider", "cancel", "expired"] as const) {
  test("a correction cannot commit a stale or unrelated answer: " + failure, async () => {
    const bad = reportMaterial("bad"), good = reportMaterial("good");
    const slot = reviewSlot([bad, good]);
    const controller = new AbortController();
    let current = true, calls = 0;
    const result = reviewWithEvidence("审核", async () => {
      if (++calls === 1) return section("bad", "acceptance invalid") + "\n" + section("good", reportLines(good));
      if (failure === "provider") throw new Error("provider unavailable");
      if (failure === "cancel") controller.abort();
      if (failure === "expired") current = false;
      if (failure === "unbound") return reportLines(bad);
      return section(failure === "wrong-event" ? "good" : "bad", reportLines(bad));
    }, { ...slot, request: { ...slot.request, signal: controller.signal }, current: () => current });
    if (failure === "cancel" || failure === "expired") await assert.rejects(result, /验收已失效/u);
    else assert.deepEqual(JSON.parse(await result).map((row: { eventId: string; verdict: string; reason?: string }) => [row.eventId, row.verdict, row.reason]),
      [["bad", "inconclusive", "receipt-repair-exhausted"], ["good", "pass", undefined]]);
    assert.equal(calls, 2);
  });
}

test("a malformed legacy array requests one correction for its invalid row and retains valid siblings", async () => {
  const materials = ["first", "second", "third"].map(id => reportMaterial(id));
  const slot = reviewSlot(materials);
  const rows = materials.map(material => {
    const result = buildCloneReviewReceipt(slot.request, material, reportLines(material));
    assert.ok("json" in result);
    return result.json;
  });
  let calls = 0;
  const output = await reviewWithEvidence("审核", async prompt => {
    calls++;
    if (calls === 1) return "[" + [rows[2], '{"eventId":"second","report":}', rows[0]].join(",") + "]";
    assert.match(prompt, /"eventId":"second"/u);
    assert.match(prompt, /receipt-json/u);
    return section("second", reportLines(materials[1]));
  }, slot);
  assert.equal(calls, 2);
  assert.deepEqual(JSON.parse(output).map((row: { eventId: string; verdict: string }) => [row.eventId, row.verdict]),
    [["first", "pass"], ["second", "pass"], ["third", "pass"]]);
});

test("a cancelled slot cannot return a late receipt", async () => {
  const material = reportMaterial("stale");
  let current = true, calls = 0;
  await assert.rejects(reviewWithEvidence("review", async () => {
    calls++;
    current = false;
    return section("stale", "broken");
  }, { ...reviewSlot([material]), current: () => current }), /验收已失效/u);
  assert.equal(calls, 1);
});

test("tool-shaped output receives receipt feedback and can be corrected by the reviewer", async () => {
  const answer = JSON.stringify({ readEvidence: [{ eventId: "event", root: "workspace", path: "src/index.ts" }] });
  let calls = 0;
  const slot = reviewSlot([reportMaterial("event")]);
  const output = await reviewWithEvidence("验收", async prompt => {
    calls++;
    if (calls === 1) return answer;
    assert.match(prompt, /正式个人报告缺少必需内容/u);
    return section("event", reportLines(slot.request.snapshot.materials[0]));
  }, slot);
  assert.equal(calls, 2);
  assert.equal(JSON.parse(output)[0].verdict, "pass");
});

test("two frozen batches retain independent material grants and revoke together", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "loopplus-pipeline-materials-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  for (const id of ["first", "second"]) {
    scheduler.dispatch([{ subtaskId: id, attemptId: `${id}-attempt`, writeFiles: [] }]);
    scheduler.finish({ subtaskId: id, attemptId: `${id}-attempt`, outcome: "failed" });
  }
  const first = scheduler.prepareReviewBatch(1, true).items;
  const second = scheduler.prepareQueuedReviewBatch(9).items;
  const task = { id: "parent", cli: "codex", status: "running", workspaceKey: "workspace", sessionId: "main-session",
    subTasks: ["first", "second"].map(id => ({ id, title: id, prompt: id, writeFiles: [], status: "blocked" })),
    loopPlus: scheduler.snapshot() } as unknown as LoopTaskRecord;
  const owner = { taskId: task.id, target: { tabId: "main", cli: "codex" as const, sessionId: task.sessionId! } };
  const route: CloneReviewRoute = { cli: "codex", mainSessionId: "main-session", configId: "a".repeat(64), model: "model", thinking: "low" };
  const service = createLoopPlusReviewMaterials(undefined, () => root);
  const grant = captureReviewOutputScope([], "system_default")!;
  assert.equal(service.issue(task, "main", root, route, grant), "permit-issued");
  const requests = [first, second].map((items, index) => ({ parentTaskId: task.id, reviewRunId: `run-${index}`,
    events: items.map(({ eventId, subtaskId, attemptId }) => ({ eventId, subtaskId, attemptId })),
    route, expiresAt: null, signal: new AbortController().signal }));
  for (const request of requests) assert.equal(await service.observeVersion(request, owner, task, root), true);
  for (const request of requests) {
    assert.equal(await service.observeVersion(request, owner, task, root), true);
    assert.ok(service.readApprovedMaterial(request, owner, task, root));
  }
  assert.equal(scheduler.submitReviewBatch(first.map(item => item.eventId), first.map(item => ({
    eventId: item.eventId, acceptance: "cancelled", reason: "本项已撤销", acceptancePolicyVersion: item.acceptancePolicyVersion,
  }))).ok, true);
  task.loopPlus = scheduler.snapshot();
  assert.equal(await service.observeVersion(requests[0], owner, task, root), false);
  assert.equal(await service.observeVersion(requests[1], owner, task, root), true);
  service.revoke(task.id);
  assert.equal(await service.observeVersion(requests[1], owner, task, root), false);
});
