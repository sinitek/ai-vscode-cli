import * as fs from "fs";
import * as path from "path";
import { expandHomePath, formatHomeDisplayPath, SINITEK_RUNTIME_DIR_NAME } from "./shared/userHomePaths";
import { getThinkingPromptPrefix, getThinkingPromptSuffix } from "./cli/config";
import type { CliName, ThinkingMode } from "./cli/types";
import { t } from "./i18n";
import { buildLongTermMemoryPromptBlock, injectLongTermMemoryPrompt } from "./memory/memoryPrompt";
import type { WorkspaceMemoryPaths } from "./memory/memoryPaths";
import { buildWorkspaceMemoryRecallPack } from "./memory/memoryRecall";
import type { MemoryRuntimeGateSettings } from "./memory/runtimeGate";
import { isMemoryRuntimeOperationAllowed } from "./memory/runtimeGate";
import type { ChatMessage, PromptContextOptions } from "./webview/types";
import { FINAL_ANSWER_PROMPT_INSTRUCTION } from "./finalAnswerProtocol";
import { renderPromptRuleIndex } from "./promptRuleIndex";

const CODEX_IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".bmp",
  ".tif",
  ".tiff",
  ".svg",
  ".heic",
  ".heif",
  ".avif",
]);

export type PromptRunInputBase = {
  displayPrompt: string;
  modelPrompt: string;
  contextTags: string[];
  preloadedUserMessageId?: string;
  model?: string;
  imagePaths?: string[];
  taskRole?: string;
  loopTaskId?: string;
  loopRound?: number;
  loopSubtaskId?: string;
};

export function normalizePromptContextTags(input: { contextTags?: unknown }): string[] {
  return Array.isArray(input.contextTags)
    ? input.contextTags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0)
    : [];
}

export function buildRuntimeModelPrompt(input: { displayPrompt: string; modelPrompt?: string | null }): string {
  return input.modelPrompt || input.displayPrompt;
}

export type RecordedExecutionModelInput = {
  taskRole?: string | null;
  model?: string | null;
  loopMainModel?: string | null;
  loopSubtaskModel?: string | null;
  executionModel?: string | null;
};

function normalizeRecordedExecutionModel(value: string | null | undefined): string | null {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || null;
}

export function resolveRecordedExecutionModel(
  input: RecordedExecutionModelInput,
  fallbackModel?: string | null,
): string | null {
  if (input.executionModel === null) {
    return null;
  }
  const explicitSnapshot = normalizeRecordedExecutionModel(input.executionModel);
  if (explicitSnapshot) {
    return explicitSnapshot;
  }
  const roleModel = input.taskRole === "subtask"
    ? normalizeRecordedExecutionModel(input.loopSubtaskModel) ?? normalizeRecordedExecutionModel(input.model)
    : normalizeRecordedExecutionModel(input.loopMainModel) ?? normalizeRecordedExecutionModel(input.model);
  return roleModel ?? normalizeRecordedExecutionModel(fallbackModel);
}

export function hasNonEmptyAssistantText(message: ChatMessage | undefined): boolean {
  return Boolean(message && message.role === "assistant" && String(message.content ?? "").trim());
}

export function readVibeFinalText(messages: readonly ChatMessage[], userMessageId: string): string | undefined {
  const start = messages.findIndex(message => message.id === userMessageId && message.role === "user");
  if (start < 0) return;
  let content: string | undefined;
  for (let index = start + 1; index < messages.length; index++) {
    const message = messages[index];
    if (message.role === "user") return;
    if (message.role === "assistant" && message.kind !== "thinking" && !message.subagentId && message.content.trim()) {
      content = message.content;
    }
  }
  return content;
}

export function mergePromptSections(prefix: string, prompt: string, suffix: string): string {
  const sections: string[] = [];
  if (prefix.trim()) {
    sections.push(prefix.trimEnd());
  }
  sections.push(prompt);
  if (suffix.trim()) {
    sections.push(suffix.trimStart());
  }
  return sections.join("\n");
}

export type ThinkingPromptOptions = {
  includePrefix?: boolean;
  includeSuffix?: boolean;
  includeFinalAnswerInstruction?: boolean;
  includeTaskListInstruction?: boolean;
  includeHumanInteractionInstruction?: boolean;
  /** Delegated calls have no second rule-delivery turn and may lack filesystem tools. */
  vibeChild?: boolean;
};

export const CODEX_TASK_LIST_PROMPT_INSTRUCTION = [
  "TaskList logging requirement for Codex progress updates:",
  "When sending a progress update that includes task status, use exactly this parseable format:",
  "Tasklist:",
  "- [completed] <已完成事项>",
  "- [in_progress] <当前事项>",
  "- [pending] <下一步事项>",
  "Allowed statuses are exactly `[pending]`, `[in_progress]`, and `[completed]`.",
  "Write every task item description in Simplified Chinese (中文) unless the user explicitly requests another language; preserve code identifiers, commands, file paths, package names, and exact user-provided terms as-is.",
  "Do not use other Tasklist headings, inline prose lists, semicolon-separated lists, localized status words, or checkbox syntax for task status.",
  "Omit the Tasklist block when there is no meaningful task-list change.",
].join("\n");

export const GROK_TASK_LIST_PROMPT_INSTRUCTION = [
  "Task tracking requirement for Grok multi-step tasks:",
  "For meaningful multi-step work, use the native todo_write tool to create and maintain the task list as work progresses.",
  "Keep stable task ids, use pending/in_progress/completed statuses, and update the list when tasks change or finish.",
  "Write task descriptions in Simplified Chinese (中文) unless the user explicitly requests another language; preserve code identifiers, commands, paths, package names, and user-provided terms.",
  "Simple single-step requests may omit the task list.",
].join("\n");

export const HUMAN_INTERACTION_PROMPT_INSTRUCTION = [
  "Human interaction requirement for Vibe tasks:",
  "When you need user clarification, missing requirements, or user preferences before continuing, request structured user input through the available app-server user-input, MCP elicitation, or host-provided user-input mechanism.",
  "Ask at most 3 short questions. Each question must resolve one decision, and when clear candidates exist provide 2-3 mutually exclusive options with the recommended option first.",
  "For request_user_input or elicitation style payloads, prefer questions like { id, header, question, options: [{ label, description }], isOther: true } instead of free-form text fields unless the answer is inherently open-ended.",
  "Do not respond with a plain final-answer list of clarification questions when structured human interaction is available.",
  "This applies even to a single clarification question and even when the user did not explicitly ask you to ask questions. Call the user-input mechanism and wait for its response before treating the task as complete; a question with suggested choices is not a final answer.",
].join("\n");

export const CODEX_HUMAN_INTERACTION_PROMPT_INSTRUCTION = HUMAN_INTERACTION_PROMPT_INSTRUCTION;

export const RUNTIME_HISTORY_PROMPT_INSTRUCTION = [
  `携宁 CLI 的本地运行数据目录是 \`${formatHomeDisplayPath(SINITEK_RUNTIME_DIR_NAME)}\`。`,
  "其中有任务记录（`loop-tasks/`，含 Loop 和 Loop+）、任务沟通与群聊记录（`loop-communications/`）、会话与消息（`sessions/`、`messages/`）、提示词历史（`prompt-history/`）和日志（`logs/`）。",
  "仅在当前任务需要时，按工作区、任务 ID 或会话 ID 定向只读查阅。当前轮次以任务明确指定的文件为准。",
].join("\n");

export function buildThinkingPrompt(
  cli: CliName,
  mode: ThinkingMode,
  prompt: string,
  options: ThinkingPromptOptions = {}
): string {
  const includePrefix = options.includePrefix !== false;
  const includeSuffix = options.includeSuffix !== false;
  const prefix = includePrefix ? getThinkingPromptPrefix(cli, mode) : "";
  const suffix = includeSuffix ? getThinkingPromptSuffix(cli, mode) : "";
  const track = options.includeTaskListInstruction !== false
    && (cli === "codex" || (cli === "grok" && !options.vibeChild));
  const promptWithThinkingInstructions = mergePromptSections(prefix, prompt, suffix);
  const promptWithRuntimeHistoryInstruction = mergePromptSections("", promptWithThinkingInstructions, RUNTIME_HISTORY_PROMPT_INSTRUCTION);
  if (options.includeFinalAnswerInstruction !== false) {
    const interact = options.includeHumanInteractionInstruction === true;
    const index = renderPromptRuleIndex("Vibe", options.vibeChild ? [] : ["vibe/delegation"], [
      ...(track ? ["vibe/progress"] : []), ...(interact ? ["vibe/interaction"] : []), "topics/ui-handoff", "topics/summary-svg",
    ], options.vibeChild);
    if (index) return [promptWithRuntimeHistoryInstruction, index,
      ...(track ? [cli === "codex"
        ? "任务状态有实质变化时用独立的 Tasklist: 标题，每项单行 - [pending]、- [in_progress] 或 - [completed] 加空格和简体中文事项，保留代码名。"
        : "多步任务用原生 todo_write，稳定 id、pending/in_progress/completed 和简体中文事项。"] : []),
      ...(interact ? ["确需用户决策时调用结构化 user-input / elicitation 并等待回复。每次最多三题，候选互斥，推荐项在首位。"] : []),
      "任务完成时最终答复从 [final_answer] 开始，进度更新中省略该标记。图片引用实际存在的路径或 URL。",
    ].join("\n");
  }
  const taskListInstruction = cli === "codex" ? CODEX_TASK_LIST_PROMPT_INSTRUCTION
    : cli === "grok" ? GROK_TASK_LIST_PROMPT_INSTRUCTION : "";
  const includeTaskListInstruction = track && options.includeFinalAnswerInstruction !== false;
  const promptWithTaskListInstruction = includeTaskListInstruction
    ? mergePromptSections("", promptWithRuntimeHistoryInstruction, taskListInstruction)
    : promptWithRuntimeHistoryInstruction;
  const includeHumanInteractionInstruction = options.includeHumanInteractionInstruction === true
    && options.includeFinalAnswerInstruction !== false;
  const promptWithHumanInteractionInstruction = includeHumanInteractionInstruction
    ? mergePromptSections("", promptWithTaskListInstruction, HUMAN_INTERACTION_PROMPT_INSTRUCTION)
    : promptWithTaskListInstruction;
  if (options.includeFinalAnswerInstruction === false) {
    return promptWithHumanInteractionInstruction;
  }
  return mergePromptSections("", promptWithHumanInteractionInstruction, FINAL_ANSWER_PROMPT_INSTRUCTION);
}

export function buildHiddenRetryPrompt(
  cli: CliName,
  thinkingMode: ThinkingMode,
  options: Pick<ThinkingPromptOptions, "includeFinalAnswerInstruction" | "vibeChild"> = {},
): string {
  return buildThinkingPrompt(cli, thinkingMode, t("run.hiddenContinuePrompt"), {
    ...options,
    includeSuffix: false,
  });
}

export function redactPromptArg(args: string[], prompt?: string): string[] {
  if (!prompt) {
    return args;
  }
  const redacted = [...args];
  for (let i = redacted.length - 1; i >= 0; i -= 1) {
    if (redacted[i] === prompt) {
      redacted[i] = `<prompt:${prompt.length}>`;
      break;
    }
  }
  return redacted;
}

export function resolvePromptReferencedPath(rawPath: string, cwd?: string | null): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return null;
  }
  const expanded = expandUserHomePath(trimmed);
  if (path.isAbsolute(expanded)) {
    return expanded;
  }
  if (cwd) {
    return path.resolve(cwd, expanded);
  }
  return path.resolve(expanded);
}

function expandUserHomePath(targetPath: string): string {
  return expandHomePath(targetPath) || targetPath;
}

function isImageAttachmentPath(filePath: string): boolean {
  const extension = path.extname(filePath).toLowerCase();
  if (!CODEX_IMAGE_EXTENSIONS.has(extension)) {
    return false;
  }
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function collectCodexImagePathsFromPrompt(prompt: string, cwd?: string | null): string[] {
  if (!prompt.trim()) {
    return [];
  }
  const imagePaths: string[] = [];
  const seen = new Set<string>();
  const tokenPattern = /@(?:"([^"]+)"|'([^']+)'|(\S+))/g;
  for (const match of prompt.matchAll(tokenPattern)) {
    const rawPath = match[1] ?? match[2] ?? match[3] ?? "";
    const resolvedPath = resolvePromptReferencedPath(rawPath, cwd);
    if (!resolvedPath || !isImageAttachmentPath(resolvedPath) || seen.has(resolvedPath)) {
      continue;
    }
    seen.add(resolvedPath);
    imagePaths.push(resolvedPath);
  }
  return imagePaths;
}

export type PromptContextBuildResult = {
  modelPrompt: string;
  contextTags: string[];
};

export type ActiveEditorPromptContext = {
  fileLabel: string;
  hasSelection: boolean;
  selectionLabel: string | null;
};

export function normalizePromptContextOptions(
  options?: PromptContextOptions
): Required<PromptContextOptions> {
  return {
    includeCurrentFile: options?.includeCurrentFile !== false,
    includeSelection: options?.includeSelection !== false,
  };
}

export function formatPromptContextTagLabel(context: ActiveEditorPromptContext): string {
  if (context.hasSelection && context.selectionLabel) {
    return t("common.currentFileWithRange", {
      file: context.fileLabel,
      range: context.selectionLabel,
    });
  }
  return `${t("common.currentFile")}: ${context.fileLabel}`;
}

export function buildPromptWithAutoContextFromEditor(
  prompt: string,
  options: PromptContextOptions | undefined,
  deps: {
    autoAddEditorContextTags: boolean;
    getActiveEditorPromptContext: () => ActiveEditorPromptContext | null;
  }
): PromptContextBuildResult {
  if (!prompt) {
    return { modelPrompt: prompt, contextTags: [] };
  }
  if (!deps.autoAddEditorContextTags) {
    return { modelPrompt: prompt, contextTags: [] };
  }
  const normalized = normalizePromptContextOptions(options);
  if (!normalized.includeCurrentFile && !normalized.includeSelection) {
    return { modelPrompt: prompt, contextTags: [] };
  }
  const context = deps.getActiveEditorPromptContext();
  if (!context) {
    return { modelPrompt: prompt, contextTags: [] };
  }

  const referenceLines: string[] = [];
  const contextTags: string[] = [];

  if (normalized.includeSelection && context.hasSelection) {
    contextTags.push(formatPromptContextTagLabel(context));
    if (context.selectionLabel) {
      referenceLines.push(`Selected range in @${context.fileLabel}: ${context.selectionLabel}`);
    } else {
      referenceLines.push(`Selected range in @${context.fileLabel}`);
    }
  } else if (normalized.includeCurrentFile) {
    referenceLines.push(`@${context.fileLabel}`);
    contextTags.push(formatPromptContextTagLabel(context));
  }

  if (!referenceLines.length) {
    return { modelPrompt: prompt, contextTags: [] };
  }

  return {
    modelPrompt: [prompt, "", "----", "Auto Context References:", ...referenceLines].join("\n"),
    contextTags,
  };
}

export function buildLongTermMemoryFocusHints(
  contextTags: readonly string[],
  editorContext: ActiveEditorPromptContext | null
): string[] {
  const hints = new Set<string>();
  contextTags.forEach((tag) => {
    const normalized = String(tag ?? "").trim();
    if (normalized) {
      hints.add(normalized);
    }
  });
  if (editorContext?.fileLabel) {
    hints.add(editorContext.fileLabel);
  }
  if (editorContext?.selectionLabel) {
    hints.add(editorContext.selectionLabel);
  }
  return [...hints];
}

export function maybeInjectLongTermMemoryForPromptWithDeps(
  prompt: string,
  modelPrompt: string,
  contextTags: readonly string[],
  deps: {
    runtimeSettings: MemoryRuntimeGateSettings;
    memoryPaths: WorkspaceMemoryPaths | null;
    getActiveEditorPromptContext: () => ActiveEditorPromptContext | null;
    onError: (error: unknown, paths: WorkspaceMemoryPaths) => void;
  }
): string {
  if (!isMemoryRuntimeOperationAllowed("inject", deps.runtimeSettings)) {
    return modelPrompt;
  }
  if (!deps.memoryPaths) {
    return modelPrompt;
  }
  try {
    const recallPack = buildWorkspaceMemoryRecallPack(deps.memoryPaths, {
      prompt,
      focusHints: buildLongTermMemoryFocusHints(contextTags, deps.getActiveEditorPromptContext()),
    });
    const memoryBlock = buildLongTermMemoryPromptBlock(recallPack);
    return injectLongTermMemoryPrompt(modelPrompt, memoryBlock);
  } catch (error) {
    deps.onError(error, deps.memoryPaths);
    return modelPrompt;
  }
}
