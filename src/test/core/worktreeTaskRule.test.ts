import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";
import * as ts from "typescript";

import { appendWorkspaceWriteRule, WORKTREE_TASK_RULE } from "../../worktreeTaskRule";

test("worktree 规则要求写入前检查改动范围，仅对简单且无冲突的小改动直接写入", () => {
  assert.match(WORKTREE_TASK_RULE, /写入前[^。]*目标文件[^。]*git status --short/u);
  assert.match(WORKTREE_TASK_RULE, /未提交改动、未跟踪文件和并行任务的写入范围/u);
  assert.match(WORKTREE_TASK_RULE, /少数文件[^。]*少量[^。]*确认无冲突[^。]*直接在原工作区修改，无需创建 worktree/u);
  assert.match(WORKTREE_TASK_RULE, /范围或风险变化[^。]*重新判断/u);
  assert.doesNotMatch(WORKTREE_TASK_RULE, /本轮若涉及写入文件，开始任何改动前，必须/u);
});

test("直接修改和隔离开发默认均只交付文件，Git 操作需要分别授权", () => {
  assert.match(WORKTREE_TASK_RULE, /直接修改[^。]*使用 worktree[^。]*未暂存、未提交/u);
  const restriction = WORKTREE_TASK_RULE.split("\n").find(line => line.includes("未经用户明确授权"));
  assert.ok(restriction);
  assert.match(restriction, /原工作区和临时 worktree[^。]*禁止[^。]*临时提交/u);
  for (const command of ["git add", "git commit", "git merge", "git cherry-pick", "git push"]) {
    assert.ok(restriction.includes(command), command);
  }
  assert.match(restriction, /快进合并/u);
  assert.match(restriction, /不得切换或移动原分支/u);
  assert.doesNotMatch(WORKTREE_TASK_RULE, /合并回当前工作区|核对合并结果|未合并的 worktree/u);
});

test("隔离开发只回写本任务的文件差异，核对成功后才能清理", () => {
  assert.match(WORKTREE_TASK_RULE, /用户明确要求使用 worktree[^。]*无法排除冲突[^。]*必须在写入前[^。]*创建独立 worktree/u);
  assert.match(WORKTREE_TASK_RULE, /git worktree add --detach/u);
  assert.match(WORKTREE_TASK_RULE, /当前工作区根目录的 `\.worktree\/<任务名>` 子目录/u);
  assert.match(WORKTREE_TASK_RULE, /只将本任务的新增、修改、删除和重命名[^。]*回写到原工作区/u);
  assert.match(WORKTREE_TASK_RULE, /保留原有的暂存、未暂存和未跟踪内容/u);
  assert.match(WORKTREE_TASK_RULE, /冲突[^。]*保留 worktree[^。]*不得报告完成/u);
  assert.match(WORKTREE_TASK_RULE, /核对[^。]*HEAD[^。]*暂存区[^。]*git worktree remove[^。]*本任务创建的 worktree/u);
  assert.equal(appendWorkspaceWriteRule("原始任务", true), `原始任务\n\n${WORKTREE_TASK_RULE}`);
});

test("worktree 规则保留原工作区路径，包括 Windows 路径", () => {
  for (const cwd of ["/workspace/project", "C:\\workspace\\project"]) {
    const prompt = appendWorkspaceWriteRule("任务", true, cwd);
    assert.ok(prompt.includes(`文件回写目标）为 ${JSON.stringify(cwd)}`));
    assert.doesNotMatch(prompt, /合并目标/u);
  }
});

test("关闭 worktree 时默认直接写入当前工作区，保留本轮明确指定 worktree 的例外", () => {
  for (const cwd of [undefined, "/workspace/project", "C:\\workspace\\project"]) {
    const prompt = appendWorkspaceWriteRule("原始任务", false, cwd);
    assert.ok(prompt.startsWith("原始任务\n\n"));
    if (cwd) assert.ok(prompt.includes(`当前工作区（本轮默认写入位置）为 ${JSON.stringify(cwd)}`));
    assert.match(prompt, /除非本轮任务明确要求使用 Git worktree[^。]*直接修改当前工作区[^。]*不创建、复用或继续在其他 worktree 中写入/u);
    assert.match(prompt, /以本轮设置为准[^。]*先前轮次[^。]*会话记忆/u);
    assert.ok(!prompt.includes(WORKTREE_TASK_RULE));
  }
});

test("实际 runPrompt 让 Vibe 和 Loop 子任务使用当前设置，主任务及独立提问不注入", async () => {
  const source = fs.readFileSync(path.join(process.cwd(), "src/extension.ts"), "utf8");
  const file = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true);
  const declaration = file.statements.find((node): node is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(node) && node.name?.text === "runPrompt");
  assert.ok(declaration?.body);
  const code = ts.transpileModule(`async function runPrompt(input, options = {}) ${declaration.body.getText(file)}; runPrompt;`,
    { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText;
  const cases: Array<{ mode: string; enabled?: boolean; role?: string; taskExists?: boolean; legacyTask?: boolean; question?: boolean;
    expected: "direct" | "worktree" | "unchanged" }> = [
    { mode: "vibe", expected: "direct" },
    { mode: "vibe", enabled: true, expected: "worktree" },
    { mode: "vibe", enabled: false, expected: "direct" },
    { mode: "vibe", enabled: false, question: true, expected: "unchanged" },
    ...["loop", "loop_plus"].flatMap(mode => [
      { mode, enabled: true, role: "main", expected: "unchanged" },
      { mode, enabled: true, role: "subtask", taskExists: false, expected: "unchanged" },
      { mode, enabled: true, role: "subtask", legacyTask: true, expected: "worktree" },
      { mode, enabled: false, role: "subtask", expected: "direct" },
      { mode, enabled: true, role: "subtask", expected: "worktree" },
      { mode, enabled: false, role: "subtask", expected: "direct" },
    ] as const),
  ];
  const tab = { id: "same-tab", cli: "codex" };
  const task: { workspaceKey: string; worktreeEnabled?: boolean } = { workspaceKey: "workspace", worktreeEnabled: false };
  const legacyTask = { workspaceKey: "workspace" };
  let currentTask: typeof task | typeof legacyTask | null = task;
  const dispatched: Array<{ modelPrompt: string; displayPrompt: string }> = [];
  const runtimeContext = {
    assertPromptTargetAvailable: () => undefined,
    getActiveConversationTabId: () => tab.id,
    activeWorkspaceKey: "workspace",
    readLoopTaskRecord: () => currentTask,
    workspaceSettings: { worktreeEnabled: false as boolean | undefined },
    appendWorkspaceWriteRule,
    resolveWorkspaceCwd: () => "/original-workspace",
    getConversationTabById: (id: string) => id === tab.id ? tab : null,
    resolveCompletedLoopSubtaskTabBinding: () => null,
    completedLoopSubtaskTabs: { bindPrompt: () => undefined },
    createPerformanceTrace: () => ({ start: () => () => undefined, measure: (_: string, run: () => unknown) => run() }),
    runPromptQueued: async (input: (typeof dispatched)[number]) => { dispatched.push(input); },
    loopSubtaskTabStartupTracker: { clear: () => undefined },
  };
  const runtime = vm.runInNewContext(code, runtimeContext);
  for (const scenario of cases) {
    runtimeContext.workspaceSettings = { worktreeEnabled: scenario.enabled };
    currentTask = scenario.taskExists === false ? null : scenario.legacyTask ? legacyTask : task;
    const input = { modelPrompt: "原始任务", displayPrompt: "原始任务", taskRole: scenario.role, loopAsk: scenario.question,
      loopTaskId: scenario.mode === "vibe" ? undefined : "task" };
    await runtime(input, { performanceMode: scenario.mode });
    const expectedPrompt = scenario.expected === "unchanged" ? input.modelPrompt
      : appendWorkspaceWriteRule(input.modelPrompt, scenario.expected === "worktree", "/original-workspace");
    assert.equal(dispatched.length, 1, JSON.stringify(scenario));
    assert.deepEqual({ ...dispatched.pop() }, { ...input, modelPrompt: expectedPrompt }, JSON.stringify(scenario));
  }
});
