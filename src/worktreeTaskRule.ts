const GIT_WRITE_GUARD = [
  "无论直接修改还是使用 worktree，默认只在原工作区留下未暂存、未提交的文件变更。“合回工作区”仅指回写文件。",
  "未经用户明确授权相应操作，原工作区和临时 worktree 均禁止暂存、提交（含临时提交）、合并分支（含快进合并）、拣选提交或推送（`git add`、`git commit`、`git merge`、`git cherry-pick`、`git push` 等），不得切换或移动原分支。",
].join("\n");

const ISOLATED_WRITE_STEPS = [
  "必须在写入前基于原工作区 HEAD 创建独立 worktree（默认使用 `git worktree add --detach`），并在其中完成项目文件写入。用户未指定目录时，在当前工作区根目录的 `.worktree/<任务名>` 子目录创建。",
  "在 worktree 中完成修改后，先复查原工作区，只将本任务的新增、修改、删除和重命名按差异回写到原工作区，保留原有的暂存、未暂存和未跟踪内容。遇到冲突或无法核实回写结果时，保留 worktree 并说明原因，不得报告完成。",
  "逐项核对回写结果，确认原工作区 HEAD 和暂存区无未授权变化，且临时工作树中没有遗漏或他人的改动后，才可清理临时副本并用 `git worktree remove` 删除本任务创建的 worktree。汇报路径、回写和清理结果。",
].join("\n");

export const WORKTREE_TASK_RULE = [
  "Worktree 写入任务规则：只读任务无需创建 worktree。写入前先确定目标文件和改动范围，在原工作区执行 `git status --short`，核对未提交改动、未跟踪文件和并行任务的写入范围。",
  GIT_WRITE_GUARD,
  "仅当任务简单、只需对少数文件做少量局部修改，且确认无冲突时，直接在原工作区修改，无需创建 worktree。若范围或风险变化，保留已有改动并重新判断。",
  "用户明确要求使用 worktree，或不满足上述条件（包括范围不明、无法排除冲突）时，" + ISOLATED_WRITE_STEPS,
].join("\n");

const DIRECT_WORKSPACE_TASK_RULE = [
  "本轮 worktree 选项已关闭。除非本轮任务明确要求使用 Git worktree，否则需要写入时直接修改当前工作区的文件，不创建、复用或继续在其他 worktree 中写入。",
  "以本轮设置为准，先前轮次的 worktree 规则、会话记忆和已有 worktree 不决定本轮的写入位置。",
].join("\n");

export function appendWorkspaceWriteRule(prompt: string, worktreeEnabled: boolean, workspaceCwd?: string): string {
  const workspaceRole = worktreeEnabled ? "原工作区（创建基准与文件回写目标）" : "当前工作区（本轮默认写入位置）";
  const workspace = workspaceCwd ? `${workspaceRole}为 ${JSON.stringify(workspaceCwd)}。` : "";
  const rule = worktreeEnabled ? WORKTREE_TASK_RULE : DIRECT_WORKSPACE_TASK_RULE;
  return `${prompt}\n\n${workspace}${rule}`;
}

export function appendWorktreeTaskRule(prompt: string, workspaceCwd?: string): string {
  return appendWorkspaceWriteRule(prompt, true, workspaceCwd);
}

export function appendSubtaskWriteRule(prompt: string, highConflict: boolean, workspaceCwd?: string): string {
  const role = highConflict ? "原工作区（创建基准与文件回写目标）" : "当前工作区（本轮写入位置）";
  const workspace = workspaceCwd ? `${role}为 ${JSON.stringify(workspaceCwd)}。` : "";
  return [
    prompt,
    "",
    workspace + (highConflict
      ? "宿主已判定本子任务为高冲突。项目文件写入必须使用独立 Git worktree，禁止直接在原工作区开发。"
      : "宿主未判定本子任务为高冲突。项目文件直接在当前工作区修改，不创建、复用或继续在其他 worktree 中写入。"),
    "本轮写入位置由宿主决定，优先于历史会话和子任务提示中的位置建议。只读任务保持只读。写入前核对目标文件和 `git status --short`，保留他人改动。不得扩大授权范围。",
    GIT_WRITE_GUARD,
    highConflict
      ? "无法在授权范围内创建或使用 worktree 时停止写入并报告原因，不得改为直接写入。\n" + ISOLATED_WRITE_STEPS
      : "发现可能覆盖他人改动时停止相关写入并报告冲突，不得自行改用 worktree。",
  ].join("\n");
}
