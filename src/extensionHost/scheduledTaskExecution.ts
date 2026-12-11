import type { CliName, InteractiveMode } from "../cli/types";
import type { LoopSchedulingMode } from "../loopTaskStore";
import { assertModeAvailable } from "../modeAvailability";
import type { PromptRunInput, PromptRunTarget } from "../promptRunTypes";
import type { PromptContextBuildResult } from "../promptRuntime";
import { resolveScheduledTaskExecutionConfigForTask } from "../scheduledTaskStore";
import type { ToolSettingsState } from "../toolSettings";
import type { PromptContextOptions, ScheduledTaskRecord } from "../webview/types";

type ScheduledTaskExecutionDeps = {
  getWorkspaceKey: () => string;
  getWorkspaceInteractiveMode: (cli: CliName) => InteractiveMode;
  readToolSettings: () => Partial<ToolSettingsState>;
  getConversationTabById: (id: string) => { id: string; cli: CliName } | null;
  getActiveConversationTabId: () => string | null;
  getActiveConversationTab: () => { id: string } | null;
  setActiveConversationTab: (id: string) => void;
  addConversationTab: (cli: CliName, sessionId: null) => void;
  getCurrentCli: () => CliName;
  restoreCurrentCli: (cli: CliName) => void;
  waitForConfiguration: (cli: CliName) => Promise<boolean>;
  buildPromptWithAutoContext: (prompt: string, options?: PromptContextOptions) => PromptContextBuildResult;
  injectLongTermMemory: (displayPrompt: string, modelPrompt: string, contextTags: readonly string[]) => string;
  resolveCodexImagePathsForPrompt: (prompt: string) => Promise<string[]>;
  getActiveConfigIdForCli: (cli: CliName) => string | null;
  getSelectedCliModel: (cli: CliName, configId: string | null) => string | null;
  getSelectedLoopCliModel: (cli: CliName, role: "main" | "subtask", configId: string | null) => string | null;
  resolvePromptRunTarget: (tabId: string) => PromptRunTarget | null;
  preloadUserMessageForPrompt: (input: PromptRunInput, target: PromptRunTarget, messageId: string) => PromptRunInput;
  schedulingModeForInteractiveMode: (mode: InteractiveMode) => LoopSchedulingMode | undefined;
  runLoopPrompt: (input: PromptRunInput, options: {
    targetTabId: string;
    resumeTaskId: null;
    resumeRequested: false;
    schedulingMode?: LoopSchedulingMode;
    onTaskStarted: () => void;
  }) => Promise<unknown>;
  runPrompt: (input: PromptRunInput, options: { targetTabId: string; onTaskHandoff: () => void }) => Promise<unknown>;
};

function buildScheduledAttachmentPrompt(task: ScheduledTaskRecord): string {
  const references = task.attachments
    .map((attachment) => attachment.path.replace(/\\/g, "/").replace(/"/g, '\\"'))
    .map((filePath) => `@"${filePath}"`)
    .join(" ");
  return references ? `${task.prompt}\n\n${references}` : task.prompt;
}

export function createScheduledTaskExecutor(deps: ScheduledTaskExecutionDeps) {
  function ensureScheduledTaskTargetTab(task: ScheduledTaskRecord): string | null {
    const existing = task.tabId ? deps.getConversationTabById(task.tabId) : null;
    if (existing && existing.cli === task.cli) {
      return existing.id;
    }
    const previousTabId = deps.getActiveConversationTabId();
    const previousCli = deps.getCurrentCli();
    deps.addConversationTab(task.cli, null);
    const created = deps.getActiveConversationTab();
    const targetTabId = created?.id ?? null;
    if (previousTabId && previousTabId !== targetTabId) {
      deps.setActiveConversationTab(previousTabId);
    }
    deps.restoreCurrentCli(previousCli);
    return targetTabId;
  }

  return async function executeScheduledTask(
    task: ScheduledTaskRecord,
    onHandedOff: () => void = () => undefined,
  ): Promise<"handed-off" | "not-started"> {
    if (task.workspaceKey !== deps.getWorkspaceKey()) {
      throw new Error("Scheduled task workspace is no longer active.");
    }
    const executionConfig = resolveScheduledTaskExecutionConfigForTask(
      task,
      deps.getWorkspaceInteractiveMode(task.cli),
    );
    try {
      assertModeAvailable(executionConfig.interactiveMode, deps.readToolSettings());
    } catch (error) {
      throw error instanceof Error ? error : new Error("定时任务模式已关闭，任务未执行。");
    }
    if (executionConfig.interactiveMode === "department") {
      throw new Error("该定时任务的模式已退役，任务未执行。");
    }
    const targetTabId = ensureScheduledTaskTargetTab(task);
    if (!targetTabId) {
      throw new Error("No conversation tab is available for the scheduled task.");
    }
    if (!await deps.waitForConfiguration(task.cli)) {
      throw new Error("配置应用失败，定时任务未启动。");
    }
    assertModeAvailable(executionConfig.interactiveMode, deps.readToolSettings());
    const displayPrompt = buildScheduledAttachmentPrompt(task);
    const contextBuild = deps.buildPromptWithAutoContext(displayPrompt, task.contextOptions);
    const modelPrompt = deps.injectLongTermMemory(displayPrompt, contextBuild.modelPrompt, contextBuild.contextTags);
    const imagePaths = task.cli === "codex"
      ? await deps.resolveCodexImagePathsForPrompt(displayPrompt)
      : [];
    const mainConfigId = deps.getActiveConfigIdForCli(task.cli);
    const subtaskCli = task.loopSubtaskCli ?? task.cli;
    const subtaskConfigId = deps.getActiveConfigIdForCli(subtaskCli);
    const mainModel = deps.getSelectedLoopCliModel(task.cli, "main", mainConfigId)
      ?? deps.getSelectedCliModel(task.cli, mainConfigId);
    const subtaskModel = deps.getSelectedLoopCliModel(subtaskCli, "subtask", subtaskConfigId)
      ?? deps.getSelectedCliModel(subtaskCli, subtaskConfigId);
    const input: PromptRunInput = {
      displayPrompt,
      modelPrompt,
      contextTags: contextBuild.contextTags,
      model: deps.getSelectedCliModel(task.cli, mainConfigId) ?? undefined,
      loopMainModel: mainModel ?? undefined,
      loopSubtaskModel: subtaskModel ?? undefined,
      ...(task.loopSubtaskCli ? { loopSubtaskCli: task.loopSubtaskCli } : {}),
      loopSubtaskConfigId: subtaskConfigId ?? undefined,
      ...(imagePaths.length ? { imagePaths } : {}),
      throwOnError: true,
    };
    const target = deps.resolvePromptRunTarget(targetTabId);
    if (!target) {
      throw new Error("Scheduled task conversation target is unavailable.");
    }
    const preparedInput = deps.preloadUserMessageForPrompt(input, target, `scheduled-task:${task.id}`);
    assertModeAvailable(executionConfig.interactiveMode, deps.readToolSettings());
    let handedOff = false;
    const markHandedOff = (): void => {
      if (handedOff) {
        return;
      }
      handedOff = true;
      onHandedOff();
    };
    if (executionConfig.interactiveMode === "loop" || executionConfig.interactiveMode === "loop_plus") {
      const loopPlusSchedulingMode = deps.schedulingModeForInteractiveMode(executionConfig.interactiveMode);
      await deps.runLoopPrompt(preparedInput, {
        targetTabId,
        resumeTaskId: null,
        resumeRequested: false,
        ...(loopPlusSchedulingMode ? { schedulingMode: loopPlusSchedulingMode } : {}),
        onTaskStarted: markHandedOff,
      });
    } else {
      await deps.runPrompt(preparedInput, { targetTabId, onTaskHandoff: markHandedOff });
    }
    return handedOff ? "handed-off" : "not-started";
  };
}
