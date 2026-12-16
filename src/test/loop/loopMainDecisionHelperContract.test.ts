import assert = require("node:assert/strict");
import test = require("node:test");
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import {
  createClassicDecisionContext,
  createClassicDecisionDirectory,
  inspectClassicDecisionSubmission,
  removeClassicDecisionDirectory,
  writeClassicDecisionContextFile,
  writeClassicDecisionReceipt,
} from "../../loopMainDecisionReceipt";
import { LOOP_BLOCKER_EXAMPLE } from "../../loopBlocker";
import { runLoopMainDecisionHelper } from "../../loopMainDecisionHelper";
import { validateLoopMainDecisionText } from "../../loopMainDecision";

const prompt = "这是一条包含背景、目标、范围、约束和验收方式的自包含子任务指令，执行后需要报告真实修改、验证命令、结果和未完成事项。请逐项核对计划交付的文件和验证范围，并记录每条命令的退出状态。";
const statuses = ["completed", "continue", "waiting", "blocked", "clarify", "steer"] as const;
type Status = typeof statuses[number];

function invoke(argv: readonly string[], input?: string) {
  let stdout = "";
  let stderr = "";
  const code = runLoopMainDecisionHelper({
    argv,
    ...(input === undefined ? {} : { readInput: () => input }),
    stdout: value => { stdout += value; },
    stderr: value => { stderr += value; },
  });
  return { code, stdout, stderr };
}

function template(status: Status, maximum = 1, context?: ReturnType<typeof createClassicDecisionContext>) {
  const argv = ["template", "--status", status, "--max-subtasks", String(maximum),
    ...(context ? ["--context", JSON.stringify(context)] : [])];
  const result = invoke(argv);
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

function build(status: Status, value: unknown, maximum = 1, context?: ReturnType<typeof createClassicDecisionContext>) {
  const argv = ["build", "--status", status, "--max-subtasks", String(maximum),
    ...(context ? ["--context", JSON.stringify(context)] : [])];
  return invoke(argv, JSON.stringify(value));
}

test("every helper template/build status produces JSON accepted by the final validator with the same context", () => {
  const context = createClassicDecisionContext({
    subtaskMax: 1, blockedSubtaskIds: [], resumableSubtaskIds: [], controllableSubtaskIds: ["active-child"],
  });
  for (const status of statuses) {
    const value = template(status, 1, context);
    if (status === "blocked") value.blocker = LOOP_BLOCKER_EXAMPLE;
    const result = build(status, value, 1, context);
    assert.equal(result.code, 0, `${status}: ${result.stderr}`);
    const parsed = JSON.parse(result.stdout);
    const validation = validateLoopMainDecisionText(result.stdout, context);
    assert.ok(validation.decision, `${status}: ${validation.diagnostics.join("\n")}`);
    assert.equal(validation.decision.status, status);
    assert.deepEqual(parsed, JSON.parse(JSON.stringify(validation.decision)));
  }
});

test("helper accepts only a complete BOM or matching single-object fence and preserves Unicode values", () => {
  const value = template("completed");
  value.answerConclusion = "完成 ✅ 中文";
  value.finalSummary = "输出正文中的 Unicode 必须逐字保留。";
  const json = JSON.stringify(value);
  for (const input of [`\uFEFF${json}`, `\`\`\`json\n${json}\n\`\`\``]) {
    const result = invoke(["build", "--status", "completed", "--max-subtasks", "1"], input);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).finalSummary, value.finalSummary);
    assert.equal(validateLoopMainDecisionText(result.stdout, { subtaskMax: 1, requireCurrentFields: true }).decision?.status, "completed");
  }
  const mixed = invoke(["build", "--status", "completed", "--max-subtasks", "1"], `说明\n${json}`);
  assert.equal(mixed.code, 1);
  assert.equal(mixed.stdout, "");
  assert.match(mixed.stderr, /JSON/u);
});

test("malformed JSON and non-object input fail with a nonzero code and actionable diagnostics", () => {
  const inputs = ["", "   ", "{\n  \"status\": }", "{", "[]", "null", "\"text\""];
  for (const input of inputs) {
    const result = invoke(["build", "--status", "completed", "--max-subtasks", "1"], input);
    assert.equal(result.code, 1, JSON.stringify({ input, stderr: result.stderr }));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /decision|JSON/u);
  }
  const syntax = invoke(["build", "--status", "completed", "--max-subtasks", "1"], '{\n  "status": }');
  assert.match(syntax.stderr, /ValueExpected/u);
  assert.match(syntax.stderr, /第 2 行第 13 列/u);
});

test("argument, status, capacity and zero-quota contracts reject malformed invocations", () => {
  const invalidArgv = [
    [],
    ["unknown", "--status", "completed", "--max-subtasks", "1"],
    ["build", "--status", "unknown", "--max-subtasks", "1"],
    ["build", "--status", "completed"],
    ["build", "--status", "completed", "--max-subtasks", "1", "--max-subtasks", "1"],
    ["build", "--status", "completed", "--max-subtasks", "1", "--unknown", "x"],
    ["build", "--status", "completed", "--max-subtasks"],
    ["build", "--status", "completed", "--max-subtasks", "-1"],
    ["build", "--status", "completed", "--max-subtasks", "1.5"],
    ["build", "--status", "completed", "--max-subtasks", "201"],
  ];
  for (const argv of invalidArgv) {
    const result = invoke(argv);
    assert.equal(result.code, 2, JSON.stringify({ argv, stderr: result.stderr }));
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /用法/u);
  }
  const zeroTemplate = invoke(["template", "--status", "continue", "--max-subtasks", "0"]);
  assert.equal(zeroTemplate.code, 0);
  assert.deepEqual(JSON.parse(zeroTemplate.stdout), {
    status: "continue", available: false, reason: "当前没有可用派发名额，请使用 waiting、blocked 或 clarify。",
  });
  const zeroBuild = build("continue", {
    status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 },
    batchDelivery: "none", subtasks: [],
  }, 0);
  assert.equal(zeroBuild.code, 1);
  assert.match(zeroBuild.stderr, /subtasks/u);
});

test("context and input read failures return usage or a structured decision error", () => {
  const missingContext = invoke([
    "template", "--status", "completed", "--max-subtasks", "1", "--context-file", "/tmp/sinitek-classic-context-does-not-exist.json",
  ]);
  assert.equal(missingContext.code, 2);
  assert.match(missingContext.stderr, /用法/u);

  let stdout = "";
  let stderr = "";
  const thrown = runLoopMainDecisionHelper({
    argv: ["build", "--status", "completed", "--max-subtasks", "1"],
    readInput: () => { throw new Error("synthetic input failure"); },
    stdout: value => { stdout += value; },
    stderr: value => { stderr += value; },
  });
  assert.equal(thrown, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /synthetic input failure/u);

  stderr = "";
  const thrownValue = runLoopMainDecisionHelper({
    argv: ["build", "--status", "completed", "--max-subtasks", "1"],
    readInput: () => { throw "synthetic primitive failure"; },
    stdout: value => { stdout += value; },
    stderr: value => { stderr += value; },
  });
  assert.equal(thrownValue, 1);
  assert.match(stderr, /synthetic primitive failure/u);
});

test("strict field diagnostics identify duplicate IDs, invalid paths, missing fields and status mismatches", () => {
  const valid = template("continue");
  const subtask = (valid.subtasks as Array<Record<string, unknown>>)[0];
  const duplicate = { ...valid, subtasks: [subtask, { ...subtask }] };
  const duplicateResult = build("continue", duplicate, 2);
  assert.equal(duplicateResult.code, 1);
  assert.match(duplicateResult.stderr, /subtasks\[1\]\.id/u);

  const invalidPath = JSON.parse(JSON.stringify(valid));
  invalidPath.subtasks[0].writeFiles = [" "];
  const invalidPathResult = build("continue", invalidPath);
  assert.equal(invalidPathResult.code, 1);
  assert.match(invalidPathResult.stderr, /subtasks\[0\]\.writeFiles\[0\]/u);

  const missing = { ...valid };
  delete missing.progressEstimate;
  const missingResult = build("continue", missing);
  assert.equal(missingResult.code, 1);
  assert.match(missingResult.stderr, /progressEstimate/u);

  const mismatch = build("waiting", valid);
  assert.equal(mismatch.code, 1);
  assert.match(mismatch.stderr, /模板请求的是 waiting/u);
});

test("frozen context controls resumable and controllable IDs and rejects missing, wrong, stale, and conflicting context", () => {
  const context = createClassicDecisionContext({
    subtaskMax: 1, blockedSubtaskIds: ["blocked-child"], resumableSubtaskIds: ["blocked-child"], controllableSubtaskIds: ["active-child"],
  });
  const steerTemplate = template("steer", 1, context);
  assert.equal((steerTemplate.controls as Array<{ id: string }>)[0].id, "active-child");
  const stale = { ...steerTemplate, controls: [{ id: "stale-child", action: "close", reason: "不再需要" }] };
  const staleResult = build("steer", stale, 1, context);
  assert.equal(staleResult.code, 1);
  assert.match(staleResult.stderr, /controls\[0\]\.id/u);

  const wrongContext = JSON.stringify({ ...context, invocationId: "bad" });
  const wrong = invoke(["template", "--status", "steer", "--max-subtasks", "1", "--context", wrongContext]);
  assert.equal(wrong.code, 2);
  const missing = invoke(["template", "--status", "steer", "--max-subtasks", "1", "--context", "{}"]).code;
  assert.equal(missing, 2);
  const conflicting = invoke(["template", "--status", "steer", "--max-subtasks", "1", "--context", JSON.stringify(context), "--context-file", "/tmp/context.json"]);
  assert.equal(conflicting.code, 2);
  const relativeContextFile = invoke(["template", "--status", "steer", "--max-subtasks", "1", "--context-file", "relative-context.json"]);
  assert.equal(relativeContextFile.code, 2);
});

test("context-file and receipt-dir CLI path writes return a selected receipt accepted by the host", t => {
  const context = createClassicDecisionContext({
    subtaskMax: 1, blockedSubtaskIds: [], resumableSubtaskIds: [], controllableSubtaskIds: [],
  });
  const directory = createClassicDecisionDirectory(context);
  const contextFile = writeClassicDecisionContextFile(directory, context);
  t.after(() => removeClassicDecisionDirectory(directory));
  const value = template("completed", 1, context);
  const result = invoke([
    "build", "--status", "completed", "--max-subtasks", "1", "--context-file", contextFile, "--receipt-dir", directory,
  ], JSON.stringify(value));
  assert.equal(result.code, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(typeof receipt.classicDecisionReceipt, "string");
  const submission = inspectClassicDecisionSubmission(result.stdout, context, directory);
  assert.ok(submission.decision, submission.decision ? "" : submission.failure.diagnostics.join("\n"));
  assert.equal(submission.decision.status, "completed");
  assert.equal(validateLoopMainDecisionText(submission.text, context).decision?.status, "completed");

  const noReceipt = invoke([
    "build", "--status", "completed", "--max-subtasks", "1", "--context-file", contextFile,
  ], JSON.stringify(value));
  assert.equal(noReceipt.code, 2);
  assert.match(noReceipt.stderr, /用法/u);
});

test("packaged build reports all frozen same-ID conflicts before writing a receipt and accepts the corrected batch", t => {
  const context = createClassicDecisionContext({
    subtaskMax: 11,
    controllableSubtaskIds: ["running-child", "pending-child", "another-running-child"],
    blockedSubtaskIds: ["blocked-owned", "blocked-exited"],
    resumableSubtaskIds: ["blocked-exited"],
  });
  const directory = createClassicDecisionDirectory(context);
  t.after(() => removeClassicDecisionDirectory(directory));
  const contextFile = writeClassicDecisionContextFile(directory, context);
  const helper = path.resolve(__dirname, "../../loopMainDecisionHelper.js");
  const submit = (value: unknown) => spawnSync(process.execPath, [
    helper, "build", "--status", "continue", "--context-file", contextFile, "--receipt-dir", directory,
  ], { encoding: "utf8", input: JSON.stringify(value) });
  const ids = [
    "running-child", "independent-1", "pending-child", "independent-2", "another-running-child",
    "blocked-exited", "finished-and-read", "independent-3", "independent-4", "independent-5", "independent-6",
  ];
  const subtasks = ids.map(id => ({
    id, title: id, prompt, progressWeightPercent: 5,
    ...(id.startsWith("independent-") ? {} : { continueFromSubtaskId: id }),
  }));
  const value = {
    ...template("continue", 11, context), subtasks, subtask: subtasks[0],
    blockedSubtaskActions: [{ subtaskId: "blocked-exited", action: "continue" }],
  };
  const rejected = submit(value);
  assert.equal(rejected.status, 1);
  assert.equal(rejected.stdout, "");
  assert.match(rejected.stderr, /subtasks\[0\]\.id：.*运行或已派待启动.*"running-child".*\[DispatchIdConflict\]/u);
  assert.match(rejected.stderr, /subtasks\[2\]\.id：.*"pending-child".*\[DispatchIdConflict\]/u);
  assert.match(rejected.stderr, /subtasks\[4\]\.id：.*"another-running-child".*\[DispatchIdConflict\]/u);
  assert.equal(rejected.stderr.trim().split("\n").length, 3);
  assert.deepEqual(fs.readdirSync(directory), ["context.json"]);
  const oversized = submit({ ...value, subtasks: [...subtasks, { ...subtasks[1], id: "twelfth" }] });
  assert.equal(oversized.status, 1);
  assert.equal(oversized.stdout, "");
  assert.match(oversized.stderr, /当前可派发 11 个子任务，本次提交了 12 个.*\[DispatchCapacity\]/u);
  assert.deepEqual(fs.readdirSync(directory), ["context.json"]);

  const corrected = subtasks.filter(item => !context.controllableSubtaskIds.includes(item.id));
  const accepted = submit({ ...value, subtasks: corrected });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(accepted.stderr, "");
  const submission = inspectClassicDecisionSubmission(accepted.stdout, context, directory);
  assert.ok(submission.decision, submission.decision ? "" : submission.failure.diagnostics.join("\n"));
  assert.deepEqual(submission.decision.subtasks?.map(item => item.id), corrected.map(item => item.id));
  assert.deepEqual(submission.decision.subtask, submission.decision.subtasks?.[0]);
  assert.equal(submission.decision.subtasks?.find(item => item.id === "blocked-exited")?.continueFromSubtaskId, "blocked-exited");
  assert.equal(submission.decision.subtasks?.find(item => item.id === "finished-and-read")?.continueFromSubtaskId, "finished-and-read");

  // A legacy helper receipt or direct JSON still reaches the host's live admission gate.
  const legacyBody = JSON.stringify(value);
  const legacyReceipt = writeClassicDecisionReceipt(directory, context, legacyBody);
  for (const text of [legacyBody, legacyReceipt]) {
    assert.equal(inspectClassicDecisionSubmission(text, context, directory).decision?.subtasks?.length, 11);
  }
});

test("build distinguishes owned blocked dispatch from explicit blocked actions and active controls", () => {
  const context = createClassicDecisionContext({
    subtaskMax: 2, blockedSubtaskIds: ["blocked-owned", "blocked-exited"],
    resumableSubtaskIds: ["blocked-exited"], controllableSubtaskIds: ["active-child", "blocked-owned"],
  });
  const value = template("continue", 2, context);
  const child = { id: "blocked-owned", title: "沿原 ID 继续", prompt, progressWeightPercent: 10, continueFromSubtaskId: "blocked-owned" };
  const independent = { id: "independent", title: "独立工作", prompt, progressWeightPercent: 10 };
  const rejected = build("continue", { ...value, subtasks: undefined, subtask: child, blockedSubtaskActions: [] }, 2, context);
  assert.equal(rejected.code, 1);
  assert.equal(rejected.stdout, "");
  assert.match(rejected.stderr, /subtask\.id：.*仍有执行所有者.*"blocked-owned".*\[DispatchIdConflict\]/u);

  const exited = { ...child, id: "blocked-exited", continueFromSubtaskId: "blocked-exited" };
  const resumed = build("continue", { ...value, subtasks: undefined, subtask: exited, blockedSubtaskActions: [] }, 2, context);
  assert.equal(resumed.code, 0, resumed.stderr);
  assert.equal(JSON.parse(resumed.stdout).subtask.continueFromSubtaskId, exited.id);

  const blockedAction = build("continue", {
    ...value, subtasks: [child, independent], blockedSubtaskActions: [{ subtaskId: child.id, action: "continue" }],
  }, 2, context);
  assert.equal(blockedAction.code, 0, blockedAction.stderr);
  assert.deepEqual(JSON.parse(blockedAction.stdout).subtasks.map((item: { id: string }) => item.id), [child.id, independent.id]);

  const control = { id: "active-child", action: "reprompt", title: "调整目标", prompt };
  const mixedControl = build("continue", { ...value, subtasks: [independent], blockedSubtaskActions: [], controls: [control] }, 2, context);
  assert.equal(mixedControl.code, 0, mixedControl.stderr);
  const collision = build("continue", {
    ...value, subtasks: [{ ...independent, id: control.id }], blockedSubtaskActions: [], controls: [control],
  }, 2, context);
  assert.equal(collision.code, 1);
  assert.match(collision.stderr, /controls\[0\]\.id：.*不能同时出现在/u);
});

test("packaged CLI emits the same strict JSON contract for a legal template/build cycle", () => {
  const helper = path.resolve(__dirname, "../../loopMainDecisionHelper.js");
  const templateResult = spawnSync(process.execPath, [helper, "template", "--status", "completed", "--max-subtasks", "1"], { encoding: "utf8" });
  assert.equal(templateResult.status, 0, templateResult.stderr);
  const buildResult = spawnSync(process.execPath, [helper, "build", "--status", "completed", "--max-subtasks", "1"], {
    encoding: "utf8", input: templateResult.stdout,
  });
  assert.equal(buildResult.status, 0, buildResult.stderr);
  assert.equal(JSON.parse(buildResult.stdout).status, "completed");
  assert.ok(validateLoopMainDecisionText(buildResult.stdout, { subtaskMax: 1, requireCurrentFields: true }).decision);
});
