import * as assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { createSubtaskWorkspacePolicy, hasUncommittedWrites } from "../../extensionHost/subtaskWorkspace";
import { appendSubtaskWriteRule } from "../../worktreeTaskRule";

type Dispatch = Parameters<ReturnType<typeof createSubtaskWorkspacePolicy>>[0];

function loop(workspaceKey = "workspace"): Dispatch {
  return {
    workspaceKey, enabled: true, trusted: false,
    input: { displayPrompt: "原文", modelPrompt: "原文", contextTags: [], loopTaskId: "main", loopSubtaskId: "a", taskRole: "subtask" },
    task: { workspaceKey, subTasks: [{ id: "a", status: "running", writeFiles: ["src/file.ts"] }] },
  };
}

test("同组共享资源触发隔离，忽略只读、已结束、被跳过的成员和当前任务自身", async () => {
  for (const status of ["pending", "running", "completed", "skipped", "blocked"] as const) {
    const dispatch = loop();
    dispatch.task!.subTasks = [
      { id: "a", status: "running", conflictGroup: "Build   output" },
      { id: "b", status, conflictGroup: "build output" },
      { id: "c", status: "running", conflictGroup: "build output", taskType: "general" },
    ];
    const prepare = createSubtaskWorkspacePolicy();
    const result = await prepare(dispatch);
    assert.equal(result?.modelPrompt, appendSubtaskWriteRule("原文", status === "pending" || status === "running"));
    result?.release();
    dispatch.input.loopSubtaskId = "c";
    assert.equal(await prepare(dispatch), undefined);
    dispatch.input.loopPlusReviewBinding = true;
    dispatch.input.loopSubtaskId = "a";
    assert.equal(await prepare(dispatch), undefined);
  }
});

test("同一宿主跨模式比对进行中的写入，工作区和已释放的派发互不影响", async () => {
  const prepare = createSubtaskWorkspacePolicy();
  const first = await prepare({ ...loop(), enabled: false });
  const other = await prepare(loop("other"));
  assert.equal(other?.modelPrompt, appendSubtaskWriteRule("原文", false));
  const dispatch = loop();
  dispatch.task = null;
  dispatch.input = {
    displayPrompt: "委派", modelPrompt: "委派", contextTags: [],
    vibeChild: {
      workspaceKey: dispatch.workspaceKey, permission: "write", configId: "profile", requiresSessionVerification: true,
      boundary: { kind: "workspace-write", writableRoots: [process.cwd()] }, writeScope: { writeFiles: ["./SRC"] },
      recheckGrant: async () => {}, verifyBeforeSend: async () => {}, onStarted() {}, onWaitingUser() {},
    },
  };
  const shared = await prepare(dispatch);
  assert.equal(shared?.modelPrompt, appendSubtaskWriteRule("委派", true));
  shared?.release();
  first?.release();
  const independent = await prepare(dispatch);
  assert.equal(independent?.modelPrompt, appendSubtaskWriteRule("委派", false));
  independent?.release();
  other?.release();
});

test("仅匹配目标上的 Git 改动，兼容空格、中文、工作区子目录、未跟踪与暂存文件", async t => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "subtask-git-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const cwd = path.join(repo, "子 目录");
  fs.mkdirSync(path.join(cwd, "src"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
  git("init", "--quiet");
  const file = path.join(cwd, "src", "a b.ts");
  fs.writeFileSync(file, "initial");
  git("add", "--", file);
  const index = git("ls-files", "--stage");
  fs.writeFileSync(path.join(cwd, "new file"), "untracked");
  assert.equal(await hasUncommittedWrites(cwd, ["src\\a b.ts"]), true);
  assert.equal(await hasUncommittedWrites(cwd, ["new file"]), true);
  assert.equal(await hasUncommittedWrites(cwd, ["srcx", "src/other.ts", ":(glob)**", "../outside", ""]), false);
  assert.equal(await hasUncommittedWrites(cwd, []), false);
  const dispatch = loop();
  dispatch.cwd = cwd;
  dispatch.task!.subTasks[0].writeFiles = ["src"];
  const prepare = createSubtaskWorkspacePolicy();
  for (const trusted of [false, true]) {
    const result = await prepare({ ...dispatch, trusted });
    assert.equal(result?.modelPrompt, appendSubtaskWriteRule("原文", trusted, cwd));
    result?.release();
  }
  assert.equal(git("ls-files", "--stage"), index);
  assert.equal(fs.readFileSync(file, "utf8"), "initial");
});
