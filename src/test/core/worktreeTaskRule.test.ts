import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";
import * as ts from "typescript";

import { appendWorktreeTaskRule, WORKTREE_TASK_RULE } from "../../worktreeTaskRule";

test("worktree 任务规则使用工作区默认目录并要求完成前合并", () => {
  assert.match(WORKTREE_TASK_RULE, /当前工作区根目录的 `\.worktree\/<任务名>` 子目录/u);
  assert.match(WORKTREE_TASK_RULE, /合并回当前工作区/u);
  assert.match(WORKTREE_TASK_RULE, /删除本任务创建的 worktree 目录以释放空间/u);
  assert.match(WORKTREE_TASK_RULE, /未合并的 worktree 变更不能报告为已完成/u);
  assert.equal(appendWorktreeTaskRule("原始任务"), `原始任务\n\n${WORKTREE_TASK_RULE}`);
});

test("worktree 规则保留原工作区路径，包括 Windows 路径", () => {
  for (const cwd of ["/workspace/project", "C:\\workspace\\project"]) {
    assert.ok(appendWorktreeTaskRule("任务", cwd).includes(JSON.stringify(cwd)));
  }
});

test("实际 runPrompt 只按 Vibe 设置或 Loop 子任务快照追加规则", async () => {
  const source = fs.readFileSync(path.join(process.cwd(), "src/extension.ts"), "utf8");
  const file = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true);
  const declaration = file.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === "runPrompt");
  assert.ok(declaration?.body);
  const code = ts.transpileModule(`async function runPrompt(input, options = {}) ${declaration.body.getText(file)}; runPrompt;`,
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const cases: Array<{ mode: string; enabled: boolean; role?: string; snapshot?: boolean; expected: boolean }> = [
    { mode: "vibe", enabled: false, expected: false },
    { mode: "vibe", enabled: true, expected: true },
    ...["loop", "loop_plus"].flatMap(mode => [
      { mode, enabled: true, role: "main", snapshot: true, expected: false },
      { mode, enabled: true, role: "subtask", expected: false },
      { mode, enabled: true, role: "subtask", snapshot: false, expected: false },
      { mode, enabled: false, role: "subtask", snapshot: true, expected: true },
    ]),
  ];
  for (const scenario of cases) {
    let actual = "";
    const runtime = vm.runInNewContext(code, {
      assertPromptTargetAvailable: () => undefined,
      getActiveConversationTabId: () => null,
      readLoopTaskRecord: () => ({ worktreeEnabled: scenario.snapshot }),
      workspaceSettings: { worktreeEnabled: scenario.enabled },
      appendWorktreeTaskRule,
      resolveWorkspaceCwd: () => "/original-workspace",
      getConversationTabById: () => null,
      createPerformanceTrace: () => ({ start: () => () => undefined, measure: (_: string, run: () => unknown) => run() }),
      runPromptQueued: async (input: { modelPrompt: string }) => { actual = input.modelPrompt; },
      loopSubtaskTabStartupTracker: { clear: () => undefined },
    });
    await runtime({ modelPrompt: "原始任务", displayPrompt: "原始任务", taskRole: scenario.role,
      loopTaskId: scenario.mode === "vibe" ? undefined : "task" }, { performanceMode: scenario.mode });
    assert.equal(actual.includes(WORKTREE_TASK_RULE), scenario.expected, JSON.stringify(scenario));
    if (scenario.expected) assert.ok(actual.includes('"/original-workspace"'));
  }
});
