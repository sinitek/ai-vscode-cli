import assert = require("node:assert/strict");
import test = require("node:test");
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import {
  createClassicDecisionContext,
  createClassicDecisionDirectory,
  inspectClassicDecisionSubmission,
  parseClassicDecisionContext,
  removeClassicDecisionDirectory,
  writeClassicDecisionReceipt,
} from "../../loopMainDecisionReceipt";
import { LOOP_BLOCKER_EXAMPLE } from "../../loopBlocker";
import { runLoopMainDecisionHelper } from "../../loopMainDecisionHelper";
import { validateLoopMainDecisionText } from "../../loopMainDecision";

function harness(subtaskMax = 1) {
  const context = createClassicDecisionContext({
    subtaskMax,
    blockedSubtaskIds: [],
    resumableSubtaskIds: [],
    controllableSubtaskIds: ["active-child"],
  });
  const directory = createClassicDecisionDirectory(context);
  const invoke = (command: "template" | "build", status: string, input?: string) => {
    let stdout = "";
    let stderr = "";
    const code = runLoopMainDecisionHelper({
      argv: [
        command, "--status", status, "--max-subtasks", String(subtaskMax),
        "--context", JSON.stringify(context), "--receipt-dir", directory,
      ],
      ...(input !== undefined ? { readInput: () => input } : {}),
      stdout: value => { stdout += value; },
      stderr: value => { stderr += value; },
    });
    return { code, stdout, stderr };
  };
  return { context, directory, invoke };
}

function failureCode(reply: ReturnType<typeof inspectClassicDecisionSubmission>): string | undefined {
  return reply.decision ? undefined : reply.failure.code;
}

test("all six helper statuses write a receipt whose exact body passes the host validator", t => {
  const { context, directory, invoke } = harness();
  t.after(() => removeClassicDecisionDirectory(directory));
  const states = ["completed", "continue", "waiting", "blocked", "clarify", "steer"] as const;
  for (const status of states) {
    const template = invoke("template", status);
    assert.equal(template.code, 0, template.stderr);
    const value = JSON.parse(template.stdout) as Record<string, unknown>;
    if (status === "blocked") value.blocker = LOOP_BLOCKER_EXAMPLE;
    const built = invoke("build", status, JSON.stringify(value));
    assert.equal(built.code, 0, `${status}: ${built.stderr}`);
    const reply = inspectClassicDecisionSubmission(built.stdout.trim(), context, directory);
    assert.ok(reply.decision, `${status}: ${reply.decision ? "" : reply.failure.diagnostics.join("\n")}`);
    const parsed = JSON.parse(reply.text);
    assert.equal(validateLoopMainDecisionText(JSON.stringify(parsed), context).decision?.status, status);
    assert.equal(reply.decision.status, status);
  }
});

test("classic continue rejects twelve subtasks and accepts a corrected eleven-subtask receipt in the same invocation", t => {
  const { context, directory, invoke } = harness(11);
  t.after(() => removeClassicDecisionDirectory(directory));
  const template = invoke("template", "continue");
  assert.equal(template.code, 0, template.stderr);
  const value = JSON.parse(template.stdout);
  const ids = Array.from({ length: 11 }, (_, index) => `child-${11 - index}`);
  const subtasks = ids.map(id => ({ ...value.subtasks[0], id }));
  const tooMany = invoke("build", "continue", JSON.stringify({
    ...value, subtasks: [{ ...subtasks[0], id: "extra-child" }, ...subtasks],
  }));

  assert.equal(tooMany.code, 1);
  assert.match(tooMany.stderr, /DispatchCapacity/u);
  assert.match(tooMany.stderr, /当前可派发 11 个子任务，本次提交了 12 个/u);
  assert.equal(tooMany.stdout, "");
  assert.deepEqual(readdirSync(directory), [], "a rejected build must leave no receipt behind");
  assert.equal(inspectClassicDecisionSubmission(tooMany.stdout, context, directory).decision, null);

  const built = invoke("build", "continue", JSON.stringify({ ...value, subtasks }));
  assert.equal(built.code, 0, built.stderr);
  assert.equal(typeof JSON.parse(built.stdout).classicDecisionReceipt, "string", "build must emit a receipt reference");
  const reply = inspectClassicDecisionSubmission(built.stdout, context, directory);
  assert.ok(reply.decision, reply.decision ? "" : reply.failure.diagnostics.join("\n"));
  assert.equal(reply.decision.status, "continue");

  const receiptBody = JSON.parse(reply.text);
  assert.deepEqual(receiptBody.subtasks.map((item: { id: string }) => item.id), ids);
  assert.deepEqual(receiptBody.subtask, receiptBody.subtasks[0]);
  assert.deepEqual(reply.decision.subtasks?.map(item => item.id), ids);
  assert.deepEqual(reply.decision.subtask, reply.decision.subtasks?.[0]);
});

test("context is validated, frozen into helper input and rejects unknown active IDs", t => {
  const { context, directory, invoke } = harness();
  t.after(() => removeClassicDecisionDirectory(directory));
  assert.deepEqual(parseClassicDecisionContext(JSON.stringify(context)), context);
  assert.equal(parseClassicDecisionContext(JSON.stringify({ ...context, resumableSubtaskIds: ["unknown"] })), null);
  const template = JSON.parse(invoke("template", "steer").stdout);
  assert.equal(template.controls[0].id, "active-child");
  const changed = { ...template, controls: [{ ...template.controls[0], id: "stale-child" }] };
  const built = invoke("build", "steer", JSON.stringify(changed));
  assert.equal(built.code, 1);
  assert.match(built.stderr, /controls\[0\]\.id/u);
  assert.match(built.stderr, /不在本次提示/u);
});

test("strict JSON diagnostics include parser code, line, column, and a controlled fragment", () => {
  const context = createClassicDecisionContext({
    subtaskMax: 1, blockedSubtaskIds: [], resumableSubtaskIds: [], controllableSubtaskIds: [],
  });
  const invalid = validateLoopMainDecisionText('{\n  "status": }', context);
  assert.equal(invalid.decision, null);
  assert.equal(invalid.issue?.code, "ValueExpected");
  assert.deepEqual(invalid.issue?.position, { line: 2, column: 13 });
  assert.match(invalid.diagnostics[0], /附近/u);
});

test("only a complete BOM or single-object code fence is unwrapped before strict validation", () => {
  const context = createClassicDecisionContext({
    subtaskMax: 1, blockedSubtaskIds: [], resumableSubtaskIds: [], controllableSubtaskIds: [],
  });
  const completed = JSON.stringify({
    status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
    answerConclusion: "已完成", finalSummary: "完成",
  });
  assert.equal(inspectClassicDecisionSubmission(`\uFEFF${completed}`, context).decision?.status, "completed");
  assert.equal(inspectClassicDecisionSubmission(`\`\`\`json\n${completed}\n\`\`\``, context).decision?.status, "completed");
  assert.equal(inspectClassicDecisionSubmission(`说明\n${completed}`, context).decision, null);
});

test("receipt references are invocation-bound and diagnose missing, unreadable, modified, mixed, and ambiguous submissions", t => {
  const { context, directory, invoke } = harness();
  t.after(() => removeClassicDecisionDirectory(directory));
  const receiptReply = (input: object) => invoke("build", "completed", JSON.stringify(input)).stdout.trim();
  const decision = { status: "completed", estimatedRemainingRounds: 0, progressPercent: 100, answerConclusion: "完成", finalSummary: "完成" };
  const receipt = JSON.parse(receiptReply(decision));
  assert.equal(inspectClassicDecisionSubmission(JSON.stringify(receipt), context, directory).decision?.status, "completed");
  assert.equal(failureCode(inspectClassicDecisionSubmission(JSON.stringify(receipt), { ...context, invocationId: "AAAAAAAAAAAAAAAAAAAAAA" }, directory)), "ClassicReceiptExpired");
  assert.equal(failureCode(inspectClassicDecisionSubmission(`{"classicDecisionReceipt":"${context.invocationId}.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}`, context, directory)), "ClassicReceiptFileMissing");
  assert.equal(failureCode(inspectClassicDecisionSubmission('{"classicDecisionReceipt":3}', context, directory)), "ClassicReceiptInvalidReference");
  assert.equal(failureCode(inspectClassicDecisionSubmission('{"classicDecisionReceipt":"bad"} {}', context, directory)), "ClassicReceiptMultipleCandidates");
  assert.equal(failureCode(inspectClassicDecisionSubmission(JSON.stringify({
    ...decision, finalSummary: "different", classicDecisionReceipt: receipt.classicDecisionReceipt,
  }), context, directory)), "ClassicReceiptInlineMismatch");
  assert.equal(failureCode(inspectClassicDecisionSubmission(`{"classicDecisionReceipt":"${receipt.classicDecisionReceipt}","classicDecisionReceipt":"${receipt.classicDecisionReceipt}"}`, context, directory)), "ClassicReceiptMultipleCandidates");
  const mismatch = JSON.stringify({ ...decision, finalSummary: "different" });
  const rewritten = invoke("build", "completed", mismatch);
  assert.equal(rewritten.code, 0);
  const ref = JSON.parse(rewritten.stdout).classicDecisionReceipt.split(".").slice(1).join(".");
  rmSync(path.join(directory, ref + ".json"));
  assert.equal(failureCode(inspectClassicDecisionSubmission(rewritten.stdout, context, directory)), "ClassicReceiptFileMissing");
  const unreadable = invoke("build", "completed", JSON.stringify({ ...decision, finalSummary: "different unreadable content" }));
  const unreadableRef = JSON.parse(unreadable.stdout).classicDecisionReceipt.split(".").slice(1).join(".");
  const unreadablePath = path.join(directory, unreadableRef + ".json");
  rmSync(unreadablePath);
  mkdirSync(unreadablePath);
  assert.equal(failureCode(inspectClassicDecisionSubmission(unreadable.stdout, context, directory)), "ClassicReceiptFileUnreadable");
});

test("classic receipts require a unique root object and distinguish the six diagnostic shapes", t => {
  const { context, directory, invoke } = harness();
  const otherDirectory = createClassicDecisionDirectory({ ...context, invocationId: "AAAAAAAAAAAAAAAAAAAAAA" });
  t.after(() => {
    removeClassicDecisionDirectory(directory);
    removeClassicDecisionDirectory(otherDirectory);
  });
  const decision = { status: "completed", estimatedRemainingRounds: 0, progressPercent: 100, answerConclusion: "完成", finalSummary: "完成" };
  const receipt = invoke("build", "completed", JSON.stringify(decision)).stdout.trim();
  const value = JSON.parse(receipt);
  const fenced = "\uFEFF~~~json\r\n" + receipt + "\r\n~~~";
  assert.equal(inspectClassicDecisionSubmission(fenced, context, directory).decision?.status, "completed");
  assert.equal(inspectClassicDecisionSubmission(JSON.stringify({ ...value, ...decision }), context, directory).decision?.status, "completed");

  const malformed = receipt.slice(0, -1);
  const invalidDecision = writeClassicDecisionReceipt(directory, context, '{"status":"completed"}');
  const changedReceipt = writeClassicDecisionReceipt(directory, context, JSON.stringify(decision));
  const changedFile = JSON.parse(changedReceipt).classicDecisionReceipt.split(".").slice(1).join(".") + ".json";
  writeFileSync(path.join(directory, changedFile), '{"status":"waiting"}');
  const missingReceipt = writeClassicDecisionReceipt(directory, context, JSON.stringify(decision));
  rmSync(path.join(directory, JSON.parse(missingReceipt).classicDecisionReceipt.split(".").slice(1).join(".") + ".json"));
  for (const [reply, code, shape, candidateCount] of [
    [`说明文字\n${receipt}`, "ClassicReceiptInvalidEnvelope", "extra_text", 1],
    [`${fenced}\n说明文字`, "ClassicReceiptInvalidEnvelope", "extra_text", 1],
    [malformed, "ClassicReceiptInvalidEnvelope", "malformed_json", 1],
    [`${receipt}\n${JSON.stringify(decision)}`, "ClassicReceiptMultipleCandidates", "multiple_candidates", 2],
    [`{\"wrapped\":${receipt}}`, "ClassicReceiptInvalidEnvelope", "invalid_reference", 1],
    [`[${receipt}]`, "ClassicReceiptInvalidEnvelope", "invalid_reference", 1],
    [changedReceipt, "ClassicReceiptContentChanged", "invalid_reference", 1],
    [missingReceipt, "ClassicReceiptFileMissing", "receipt_unavailable", 1],
    [invalidDecision, "ClassicReceiptInvalidDecision", "decision_invalid", 1],
    [JSON.stringify({ ...value, ...decision, finalSummary: "不一致" }), "ClassicReceiptInlineMismatch", "decision_invalid", 1],
  ] as const) {
    const result = inspectClassicDecisionSubmission(reply, context, directory);
    assert.equal(result.decision, null, shape);
    assert.ok(result.failure.stage === "receipt");
    assert.deepEqual([result.failure.code, result.failure.envelopeShape, result.failure.candidateCount], [code, shape, candidateCount]);
  }
  assert.equal(failureCode(inspectClassicDecisionSubmission(receipt, context, otherDirectory)), "ClassicReceiptInvalidReference");
});

test("field failures carry the actual path, expected constraint, and received value", () => {
  const context = createClassicDecisionContext({
    subtaskMax: 1, blockedSubtaskIds: [], resumableSubtaskIds: [], controllableSubtaskIds: [],
  });
  const invalid = validateLoopMainDecisionText(JSON.stringify({
    status: "continue", estimatedRemainingRounds: 1,
    progressEstimate: { delivered: 1, implementation: 0, verification: 0, rework: 0 },
    batchDelivery: "none", subtasks: [{ id: "x", title: "工作", prompt: "短", progressWeightPercent: 1 }],
  }), context);
  assert.equal(invalid.issue?.path, "subtasks[0].prompt");
  assert.match(invalid.diagnostics[0], /至少 .* 个字符/u);
  assert.match(invalid.diagnostics[0], /实际值/u);
});

test("receipt write failure falls back to the full helper-validated JSON output", () => {
  const context = createClassicDecisionContext({
    subtaskMax: 1, blockedSubtaskIds: [], resumableSubtaskIds: [], controllableSubtaskIds: [],
  });
  const directory = createClassicDecisionDirectory(context);
  const decision = {
    status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
    answerConclusion: "完成", finalSummary: "完成",
  };
  let stdout = "";
  let stderr = "";
  const code = runLoopMainDecisionHelper({
    argv: ["build", "--status", "completed", "--max-subtasks", "1", "--context", JSON.stringify(context), "--receipt-dir", path.join(directory, "missing")],
    readInput: () => JSON.stringify(decision),
    stdout: value => { stdout += value; },
    stderr: value => { stderr += value; },
  });
  removeClassicDecisionDirectory(directory);
  assert.equal(code, 0);
  assert.equal(JSON.parse(stdout).status, "completed");
  assert.match(stderr, /ReceiptWriteFailed/u);
  assert.equal(validateLoopMainDecisionText(stdout, context).decision?.status, "completed");
});

test("continue helper issues a receipt for closing and dispatching at full capacity", t => {
  const { context, directory, invoke } = harness(0);
  t.after(() => removeClassicDecisionDirectory(directory));
  const template = invoke("template", "continue");
  assert.equal(template.code, 0, template.stderr);
  const value = JSON.parse(template.stdout);
  assert.equal(value.controls[0].id, "active-child");
  const built = invoke("build", "continue", JSON.stringify(value));
  assert.equal(built.code, 0, built.stderr);
  const reply = inspectClassicDecisionSubmission(built.stdout.trim(), context, directory);
  assert.deepEqual(reply.decision?.controls, value.controls);
  assert.equal(reply.decision?.subtasks?.[0].id, "stable-readable-id");

  const tooMany = invoke("build", "continue", JSON.stringify({
    ...value, subtasks: [...value.subtasks, { ...value.subtasks[0], id: "extra" }],
  }));
  assert.equal(tooMany.code, 1);
  assert.match(tooMany.stderr, /DispatchCapacity/u);

  const sameId = invoke("build", "continue", JSON.stringify({
    ...value, subtasks: [{ ...value.subtasks[0], id: "active-child" }],
  }));
  assert.equal(sameId.code, 1);
  assert.match(sameId.stderr, /controls\[0\]\.id/u);

  const reprompt = invoke("build", "continue", JSON.stringify({
    ...value,
    controls: [{ id: "active-child", action: "reprompt", title: "更新旧任务", prompt: value.subtasks[0].prompt }],
  }));
  assert.equal(reprompt.code, 1);
  assert.match(reprompt.stderr, /DispatchCapacity/u);
});
