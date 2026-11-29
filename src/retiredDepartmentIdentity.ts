export const RETIRED_DEPARTMENT_TASK_MESSAGE = "该历史任务的模式已退役，不能继续、发送或接管。";

export type RetiredDepartmentIdentityFields = {
  department?: unknown;
  departmentInvalid?: unknown;
};

export function hasRetiredDepartmentIdentity(record: RetiredDepartmentIdentityFields | null | undefined): boolean {
  return record != null && (record.department !== undefined || record.departmentInvalid === true);
}

export function isRetiredDepartmentTab(
  tab: { loopTaskId?: string; pendingLoopMainTaskId?: string },
  contextTaskId: string | null,
  isRetiredTaskId: (taskId: string) => boolean,
): boolean {
  return [...new Set([contextTaskId, tab.loopTaskId, tab.pendingLoopMainTaskId])]
    .some((taskId) => Boolean(taskId && isRetiredTaskId(taskId)));
}
