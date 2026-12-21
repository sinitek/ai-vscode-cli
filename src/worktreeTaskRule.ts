export const WORKTREE_TASK_RULE = [
  "Worktree 写入任务规则：本轮若涉及写入文件，开始任何改动前，必须基于当前工作区 Git 仓库创建独立 worktree。用户未指定目录时，在当前工作区根目录的 `.worktree/<任务名>` 子目录创建，并在该 worktree 中完成本任务的项目文件写入。任务结束前将完成的变更合并回当前工作区并核对合并结果，随后使用 git worktree remove 删除本任务创建的 worktree 目录以释放空间，并汇报 worktree 路径、合并结果和清理结果。未合并的 worktree 变更不能报告为已完成。",
].join(" ");

export function appendWorktreeTaskRule(prompt: string, workspaceCwd?: string): string {
  const workspace = workspaceCwd ? `原工作区（创建基准与合并目标）为 ${JSON.stringify(workspaceCwd)}。` : "";
  return `${prompt}\n\n${workspace}${WORKTREE_TASK_RULE}`;
}
