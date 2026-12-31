import { execFile } from "node:child_process";
import * as path from "node:path";
import type { LoopSubtaskRecord } from "../loopTaskStore";
import type { PromptRunInput } from "../promptRunTypes";
import { getWriteScopeConflict, normalizeDeclaredWriteFiles, type WriteScope } from "../shared/writeScope";
import { appendSubtaskWriteRule, appendWorkspaceWriteRule } from "../worktreeTaskRule";

type Dispatch = {
  input: PromptRunInput;
  task: { workspaceKey: string; subTasks: Pick<LoopSubtaskRecord, "id" | "status" | "taskType" | keyof WriteScope>[] } | null;
  workspaceKey: string;
  cwd?: string;
  enabled: boolean;
  trusted: boolean;
};

function resolveWriteScope({ input, task, workspaceKey }: Dispatch): { scope: WriteScope; siblingConflict: boolean } | undefined {
  const child = input.vibeChild;
  if (child) {
    if (child.workspaceKey !== workspaceKey || child.permission !== "write" || child.boundary.kind !== "workspace-write") return;
    return { scope: child.writeScope ?? {}, siblingConflict: child.siblingWriteConflict === true };
  }
  if (input.taskRole !== "subtask" || input.loopAsk || input.loopPlusReviewScope || input.loopPlusReviewBinding
    || !task || task.workspaceKey !== workspaceKey) return;
  const member = task.subTasks?.find(item => item.id === input.loopSubtaskId);
  if (member?.taskType === "general") return;
  const siblingConflict = !!member && task.subTasks.some(other =>
    other.id !== member.id && other.taskType !== "general"
    && (other.status === "pending" || other.status === "running")
    && getWriteScopeConflict(member, other) !== null);
  return { scope: member ?? {}, siblingConflict };
}

// Only positive evidence on the intended paths counts. Never pass model text
// through a shell, interpret pathspec magic, refresh the index or run fsmonitor.
export async function hasUncommittedWrites(cwd: string, files: unknown): Promise<boolean> {
  const targets = normalizeDeclaredWriteFiles(files).flatMap(file => {
    if (file.includes("\0")) return [];
    const relative = path.relative(cwd, path.resolve(cwd, file));
    if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) return [];
    return [relative || "."];
  });
  if (!targets.length) return false;
  return new Promise<boolean>(resolve => {
    execFile("git", ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false",
      "status", "--porcelain=v1", "-z", "--untracked-files=normal", "--no-renames", "--", ...targets],
    { cwd, windowsHide: true, timeout: 3000 }, (_error, stdout) => resolve(stdout.length > 0));
  });
}

export function createSubtaskWorkspacePolicy() {
  // Other parent turns and modes can write concurrently in the same workspace.
  const active = new Set<{ workspaceKey: string; scope: WriteScope }>();

  return async (dispatch: Dispatch) => {
    const write = resolveWriteScope(dispatch);
    if (!write) return;
    const { input, enabled, cwd, workspaceKey, trusted } = dispatch;
    const highConflict = enabled && (write.siblingConflict
      || (trusted && cwd && await hasUncommittedWrites(cwd, write.scope.writeFiles))
      || Array.from(active).some(other => other.workspaceKey === workspaceKey
        && getWriteScopeConflict(write.scope, other.scope) !== null));
    const modelPrompt = enabled
      ? appendSubtaskWriteRule(input.modelPrompt, highConflict, cwd)
      : appendWorkspaceWriteRule(input.modelPrompt, false, cwd);
    const entry = { workspaceKey, scope: write.scope };
    active.add(entry);
    return { modelPrompt, release: () => active.delete(entry) };
  };
}
