import assert = require("node:assert/strict");
import fs = require("fs");
import path = require("path");
import test = require("node:test");
import ts = require("typescript");
import {
  createUnsupportedPromptRuntimeError,
  resolvePromptRuntimeCapability,
  shouldUseClassicLoopProjectInstructions,
} from "../../extensionHost/promptExecutionShared";

test("prompt runtime capabilities report policy and missing-strategy reasons explicitly", () => {
  assert.deepEqual(resolvePromptRuntimeCapability("opencode", "one-shot"), {
    supported: true, cli: "opencode", mode: "one-shot",
  });
  const policyUnsupported = resolvePromptRuntimeCapability("codex", "one-shot");
  assert.deepEqual(policyUnsupported, {
    supported: false, cli: "codex", mode: "one-shot", reason: "execution-mode-unsupported",
  });
  const strategyUnavailable = resolvePromptRuntimeCapability("codex", "interactive", false);
  assert.deepEqual(strategyUnavailable, {
    supported: false, cli: "codex", mode: "interactive", reason: "runtime-strategy-unavailable",
  });
  if (policyUnsupported.supported) assert.fail("expected unsupported capability");
  const error = createUnsupportedPromptRuntimeError(policyUnsupported, "unsupported");
  assert.equal(error.code, "CLI_CAPABILITY_UNSUPPORTED");
  assert.equal(error.capability.reason, "execution-mode-unsupported");
});

test("classic and legacy Loop subtasks load project instructions on initial execution and continuation", () => {
  for (const schedulingMode of ["classic", undefined] as const) {
    const task = { schedulingMode };
    const initial = { taskRole: "subtask" as const, loopTaskId: "classic-task" };
    const continuation = { ...initial, displayPrompt: "继续", loopRound: 2 };
    assert.equal(shouldUseClassicLoopProjectInstructions(initial, task), true);
    assert.equal(shouldUseClassicLoopProjectInstructions(continuation, task), true);
  }
});

test("Loop+, unknown tasks and non-subtasks retain their execution policy", () => {
  const input = { taskRole: "subtask" as const, loopTaskId: "task" };
  assert.equal(shouldUseClassicLoopProjectInstructions(input, { schedulingMode: "event_driven" }), false);
  assert.equal(shouldUseClassicLoopProjectInstructions(input, null), false);
  assert.equal(shouldUseClassicLoopProjectInstructions({ taskRole: "subtask" }, { schedulingMode: "classic" }), false);
  assert.equal(shouldUseClassicLoopProjectInstructions({ ...input, taskRole: "main" }, { schedulingMode: "classic" }), false);
  assert.equal(shouldUseClassicLoopProjectInstructions({ loopTaskId: "task" }, { schedulingMode: "classic" }), false);
});

test("production Loop hosts share the dispatch setting without a separate fixed concurrency cap", () => {
  const source = fs.readFileSync(path.join(process.cwd(), "src/extension.ts"), "utf8");
  const sourceFile = ts.createSourceFile("src/extension.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const constructors = new Set([
    "createPromptRunRuntimeHost",
    "createLoopOrchestrationHost",
    "createLoopPlusRuntimeAdapter",
  ]);
  const wiring = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && constructors.has(node.expression.text)) {
      const argument = node.arguments[0];
      assert.ok(argument && ts.isObjectLiteralExpression(argument), `${node.expression.text} must receive a wiring object`);
      wiring.set(node.expression.text, argument.getText(sourceFile));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  assert.deepEqual([...wiring.keys()].sort(), [...constructors].sort());
  for (const [name, input] of wiring) {
    assert.match(input, /decisionSubtaskMax:\s*\(taskId\)\s*=>\s*getEffectiveLoopPlusDecisionSubtaskMax\(taskId \? readLoopTaskRecord\(taskId\) : null\)/u, name);
    assert.doesNotMatch(input, /maxConcurrency:\s*(?:6\b|LOOP_PARALLEL_SUBTASK_MAX\b)/u, name);
  }
});

test("the shared prompt entry applies classic project instructions before all runtime paths", () => {
  const source = fs.readFileSync(path.join(process.cwd(), "src/extension.ts"), "utf8");
  const entry = source.split("async function runPrompt(")[1]?.split("// One-shot prompt runtime")[0] ?? "";
  assert.match(entry, /shouldUseClassicLoopProjectInstructions\([\s\S]*readLoopTaskRecord\(input\.loopTaskId\)/u);
  assert.match(entry, /!useClassicLoopProjectInstructions && !input\.executionCwd/u);
  assert.match(entry, /cwd: useClassicLoopProjectInstructions \? resolveWorkspaceCwd\(\)/u);
  assert.match(entry, /isolateProjectInstructions: useClassicLoopProjectInstructions\s*\? false/u);
});
