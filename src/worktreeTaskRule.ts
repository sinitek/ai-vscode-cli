export const WORKTREE_TASK_RULE = [
  "Worktree 写入任务规则：只读任务无需创建 worktree。写入前先确定目标文件和改动范围，在原工作区执行 `git status --short`，核对未提交改动、未跟踪文件和并行任务的写入范围。",
  "仅当任务简单、只需对少数文件做少量局部修改，且确认无冲突时，直接在原工作区修改，无需创建 worktree。若范围或风险变化，保留已有改动并重新判断。",
  "用户明确要求使用 worktree，或不满足上述条件（包括范围不明、无法排除冲突）时，必须在写入前基于原工作区 Git 仓库创建独立 worktree，并在其中完成项目文件写入。用户未指定目录时，在当前工作区根目录的 `.worktree/<任务名>` 子目录创建。",
  "使用 worktree 时，任务结束前将完成的变更合并回当前工作区并核对合并结果，随后使用 git worktree remove 删除本任务创建的 worktree 目录以释放空间，并汇报 worktree 路径、合并结果和清理结果。未合并的 worktree 变更不能报告为已完成。",
].join("\n");

export function appendWorktreeTaskRule(prompt: string, workspaceCwd?: string): string {
  const workspace = workspaceCwd ? `原工作区（创建基准与合并目标）为 ${JSON.stringify(workspaceCwd)}。` : "";
  return `${prompt}\n\n${workspace}${WORKTREE_TASK_RULE}`;
}
