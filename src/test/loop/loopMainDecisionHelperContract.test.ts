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
} from "../../loopMainDecisionReceipt";
import { LOOP_BLOCKER_EXAMPLE } from "../../loopBlocker";
import { runLoopMainDecisionHelper } from "../../loopMainDecisionHelper";
import { validateLoopMainDecisionText } from "../../loopMainDecision";

const prompt = "这是一条包含背景、目标、范围、约束和验收方式的自包含子任务指令，执行后需要报告真实修改、验证命令、结果和未完成事项。";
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

test("classic helper offers an orphan start control even when no dispatch slot is free", () => {
  const context = createClassicDecisionContext({
    subtaskMax: 0, blockedSubtaskIds: [], resumableSubtaskIds: [], controllableSubtaskIds: ["orphan"],
    startableSubtaskIds: ["orphan"],
  });
  const value = template("steer", 0, context);
  assert.deepEqual(value.controls, [{ id: "orphan", action: "start" }]);
  const result = build("steer", value, 0, context);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(validateLoopMainDecisionText(result.stdout, context).decision?.controls?.[0]?.action, "start");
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
