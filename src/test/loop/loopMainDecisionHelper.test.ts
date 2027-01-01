import assert = require("node:assert/strict");
import test = require("node:test");
import path = require("node:path");
import { spawnSync } from "node:child_process";
import { runLoopMainDecisionHelper } from "../../loopMainDecisionHelper";
import { validateLoopMainDecisionText } from "../../loopMainDecision";
import { LOOP_MAIN_DECISION_HELPER_SCRIPT_NAME, resolveClassicLoopDecisionHelperScriptPath } from "../../extensionHost/loopOrchestration";

const prompt = "背景、目标和范围都包含在本条自包含指令中。遵循项目现有规则，完成独立交付并汇报实际修改、验证命令与结果，以及尚未解决的事项。".repeat(2);
const continueDecision = {
  status: "continue",
  estimatedRemainingRounds: 1,
  progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 },
  batchDelivery: "none",
  subtasks: [{ id: "classic-helper-test", title: "执行独立工作", prompt, progressWeightPercent: 100, writeFiles: ["src/example.ts"] }],
};

test("classic Loop decision helper builds the shared normalized decision", () => {
  let stdout = "";
  let stderr = "";
  const code = runLoopMainDecisionHelper({
    argv: ["build", "--status", "continue", "--max-subtasks", "1"],
    readInput: () => JSON.stringify(continueDecision),
    stdout: value => { stdout += value; },
    stderr: value => { stderr += value; },
  });
  assert.equal(code, 0);
  assert.equal(stderr, "");
  const decision = JSON.parse(stdout);
  assert.equal(decision.status, "continue");
  assert.equal(decision.subtasks[0].id, "classic-helper-test");
  assert.equal(decision.subtasks[0].progressWeightPercent, 100);
  assert.equal(decision.subtask.id, "classic-helper-test");
  assert.deepEqual(decision.progressEstimate, continueDecision.progressEstimate);
  assert.equal(validateLoopMainDecisionText(stdout, { subtaskMax: 1, requireCurrentFields: true }).decision?.status, "continue");
  assert.equal(validateLoopMainDecisionText(`决策如下：\n${stdout}`, { subtaskMax: 1, requireCurrentFields: true }).decision, null);
});

test("classic Loop helper exposes an on-demand read-only running-subtasks API", () => {
  let stdout = "";
  let stderr = "";
  let receivedTaskId = "";
  const code = runLoopMainDecisionHelper({
    argv: ["running-subtasks", "--task-id", "parent-a"],
    readInput: () => { throw new Error("progress query must not read stdin"); },
    readRunningSubtasks: taskId => {
      receivedTaskId = taskId;
      return {
        taskId,
        runningSubtasks: [{
          subtaskId: "worker-a", title: "正在执行", attemptId: "attempt-a",
          progress: { text: "正在联调", updatedAt: 42 },
        }],
      };
    },
    stdout: value => { stdout += value; },
    stderr: value => { stderr += value; },
  });
  assert.equal(code, 0);
  assert.equal(receivedTaskId, "parent-a");
  assert.deepEqual(JSON.parse(stdout), {
    ok: true,
    taskId: "parent-a",
    runningSubtasks: [{
      subtaskId: "worker-a", title: "正在执行", attemptId: "attempt-a",
      progress: { text: "正在联调", updatedAt: 42 },
    }],
  });
  assert.equal(stderr, "");

  stderr = "";
  assert.equal(runLoopMainDecisionHelper({
    argv: ["running-subtasks", "--task-id", " "] ,
    stdout: () => undefined,
    stderr: value => { stderr += value; },
  }), 2);
  assert.match(stderr, /running-subtasks --task-id/u);
});

test("classic Loop decision helper reports the exact invalid capacity and subtask fields", () => {
  let stderr = "";
  const code = runLoopMainDecisionHelper({
    argv: ["build", "--status", "continue", "--max-subtasks", "0"],
    readInput: () => JSON.stringify(continueDecision),
    stdout: () => undefined,
    stderr: value => { stderr += value; },
  });
  assert.equal(code, 1);
  assert.match(stderr, /subtasks：当前可派发 0 个子任务/u);

  stderr = "";
  runLoopMainDecisionHelper({
    argv: ["build", "--status", "continue", "--max-subtasks", "1"],
    readInput: () => JSON.stringify({ ...continueDecision, subtasks: [{ id: "short", title: "子任务", prompt: "太短" }] }),
    stdout: () => undefined,
    stderr: value => { stderr += value; },
  });
  assert.match(stderr, /subtasks\[0\]\.prompt/u);

  stderr = "";
  runLoopMainDecisionHelper({
    argv: ["build", "--status", "continue", "--max-subtasks", "1"],
    readInput: () => JSON.stringify({ ...continueDecision, subtasks: [{ ...continueDecision.subtasks[0], progressWeightPercent: 0 }] }),
    stdout: () => undefined,
    stderr: value => { stderr += value; },
  });
  assert.match(stderr, /progressWeightPercent/u);

  stderr = "";
  runLoopMainDecisionHelper({
    argv: ["build", "--status", "waiting", "--max-subtasks", "1"],
    readInput: () => JSON.stringify({ status: "waiting", estimatedRemainingRounds: 1 }),
    stdout: () => undefined,
    stderr: value => { stderr += value; },
  });
  assert.match(stderr, /progressEstimate/u);
});

test("classic Loop decision helper requires completed progress and remaining rounds", () => {
  let stderr = "";
  const code = runLoopMainDecisionHelper({
    argv: ["build", "--status", "completed", "--max-subtasks", "1"],
    readInput: () => JSON.stringify({
      status: "completed", estimatedRemainingRounds: 1, progressPercent: 100, finalSummary: "已完成",
    }),
    stdout: () => undefined,
    stderr: value => { stderr += value; },
  });
  assert.equal(code, 1);
  assert.match(stderr, /estimatedRemainingRounds.*必须填写 0/u);
});

test("classic Loop decision helper templates the available dispatch count and rejects a changed status", () => {
  let stdout = "";
  const templateCode = runLoopMainDecisionHelper({
    argv: ["template", "--status", "continue", "--max-subtasks", "2"],
    stdout: value => { stdout += value; },
    stderr: () => undefined,
  });
  assert.equal(templateCode, 0);
  assert.equal(JSON.parse(stdout).subtasks.length, 1);
  assert.equal(JSON.parse(stdout).subtasks[0].progressWeightPercent, 50);

  let stderr = "";
  const buildCode = runLoopMainDecisionHelper({
    argv: ["build", "--status", "waiting", "--max-subtasks", "2"],
    readInput: () => JSON.stringify(continueDecision),
    stdout: () => undefined,
    stderr: value => { stderr += value; },
  });
  assert.equal(buildCode, 1);
  assert.match(stderr, /status：模板请求的是 waiting/u);
});

test("classic Loop templates contain the current protocol fields for every decision status", () => {
  for (const status of ["completed", "continue", "waiting", "blocked", "clarify"] as const) {
    let stdout = "";
    const code = runLoopMainDecisionHelper({
      argv: ["template", "--status", status, "--max-subtasks", "1"],
      stdout: value => { stdout += value; },
      stderr: () => undefined,
    });
    assert.equal(code, 0, status);
    const template = JSON.parse(stdout);
    assert.equal(template.status, status);
    if (status === "completed") {
      assert.equal(template.progressPercent, 100);
    } else {
      assert.deepEqual(template.progressEstimate, { delivered: 1, implementation: 1, verification: 1, rework: 0 });
      assert.equal(template.batchDelivery, "none");
    }

    stdout = "";
    const buildCode = runLoopMainDecisionHelper({
      argv: ["build", "--status", status, "--max-subtasks", "1"],
      readInput: () => JSON.stringify(template),
      stdout: value => { stdout += value; },
      stderr: value => { throw new Error(value); },
    });
    assert.equal(buildCode, 0, status);
    assert.equal(JSON.parse(stdout).status, status);
    assert.equal(validateLoopMainDecisionText(stdout, { subtaskMax: 1, requireCurrentFields: true }).decision?.status, status);
  }
});

test("packaged classic Loop decision helper uses the same validator over stdin", () => {
  const helper = resolveClassicLoopDecisionHelperScriptPath(path.resolve(__dirname, "../../.."));
  assert.ok(helper);
  assert.equal(path.basename(helper), LOOP_MAIN_DECISION_HELPER_SCRIPT_NAME);
  assert.equal(path.resolve(helper), path.resolve(__dirname, "../../loopMainDecisionHelper.js"));
  const valid = spawnSync(process.execPath, [helper, "build", "--status", "continue", "--max-subtasks", "1"], {
    encoding: "utf8",
    input: JSON.stringify(continueDecision),
  });
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(JSON.parse(valid.stdout).status, "continue");
  assert.deepEqual(JSON.parse(valid.stdout).progressEstimate, continueDecision.progressEstimate);
  assert.equal(validateLoopMainDecisionText(valid.stdout, { subtaskMax: 1, requireCurrentFields: true }).decision?.status, "continue");

  const invalid = spawnSync(process.execPath, [helper, "build", "--status", "continue", "--max-subtasks", "1"], {
    encoding: "utf8",
    input: JSON.stringify({
      status: "continue", estimatedRemainingRounds: 1,
      progressEstimate: { delivered: 1, implementation: 1, verification: 1, rework: 0 }, batchDelivery: "none",
      subtasks: [{ id: "short", title: "子任务", prompt: "短" }],
    }),
  });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /subtasks\[0\]\.prompt/u);
});

test("classic Loop helper builds steer at full capacity and rejects invalid controls", () => {
  const invoke = (command: string, value?: unknown) => {
    let output = "";
    let errors = "";
    const code = runLoopMainDecisionHelper({
      argv: [command, "--status", "steer", "--max-subtasks", "0"],
      readInput: () => JSON.stringify(value),
      stdout: text => { output += text; },
      stderr: text => { errors += text; },
    });
    return { code, output, errors };
  };
  const template = invoke("template");
  assert.equal(template.code, 0);
  const decision = JSON.parse(template.output);
  const built = invoke("build", {
    ...decision, controls: [...decision.controls, { id: "adjusted", action: "reprompt", title: "修改目标", prompt }],
  });
  assert.equal(built.code, 0);
  assert.equal(JSON.parse(built.output).controls[1].prompt, prompt);
  assert.match(invoke("build", { ...decision, controls: [...decision.controls, ...decision.controls] }).errors, /唯一/u);
  assert.match(invoke("build", { ...decision, subtasks: [] }).errors, /移除 subtasks/u);
  assert.match(invoke("build", { ...decision, controls: [{ id: "adjusted", action: "reprompt", title: "修改目标", prompt: " " }] }).errors, /prompt/u);
  assert.match(validateLoopMainDecisionText(built.output, { controllableSubtaskIds: [] }).diagnostics.join(), /不在本次提示/u);
});
