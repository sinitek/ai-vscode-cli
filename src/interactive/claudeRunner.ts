import * as os from "os";
import * as fs from "fs/promises";
import * as path from "path";
import { randomUUID } from "crypto";
import { spawn } from "cross-spawn";
import { CliName, InteractiveMode, ThinkingMode } from "../cli/types";
import { t } from "../i18n";
import { dynamicImport } from "./dynamicImport";
import { buildClaudePromptContent } from "../cli/claudeToolPolicy";
import { isClaudeCompactBoundaryMessage, isClaudeCompactingStatusMessage } from "./claudeCompaction";
import { ClaudeContextUsageTracker, type ClaudeContextUsageUpdate } from "./claudeContextUsage";
import { logInfo } from "../logger";
import { createCliProcessPolicy } from "../cli/cliProcessPolicy";
import { formatClaudeToolResultMessage, formatClaudeToolUseMessage } from "../trace/claudeToolFormat";
import {
  CLAUDE_TASK_TRACKING_TOOLS,
  ClaudeTaskListTracker,
  extractClaudeTodoWriteItems,
  hasClaudeTodoWriteResultShape,
} from "./claudeTaskList";
import { CLAUDE_LOOP_PEER_SDK_TOOL_NAME, createClaudeLoopPeerSession, type ClaudeLoopPeerLaunch, type ClaudeLoopPeerSession } from "./claudeLoopPeer";

const CLAUDE_SUCCESSFUL_RESULT_SUBTYPES = new Set(["", "success"]);

function isClaudeVibeMissingPathError(error: unknown): boolean {
  const code = error && typeof error === "object" ? (error as NodeJS.ErrnoException).code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function resolveClaudeVibePath(candidate: string, base: string, forWrite = false): Promise<string | null> {
  let current = path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(base, candidate);
  const missingParts: string[] = [];
  while (true) {
    try {
      const resolved = await fs.realpath(current);
      return path.resolve(resolved, ...missingParts);
    } catch (error) {
      if (!isClaudeVibeMissingPathError(error)) return null;
      if (forWrite) {
        // An unresolved directory entry could be a dangling link, not a new file.
        const missing = await fs.lstat(current).then(() => false, isClaudeVibeMissingPathError);
        if (!missing) return null;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return path.resolve(current, ...missingParts);
      }
      missingParts.unshift(path.basename(current));
      current = parent;
    }
  }
}

function isClaudeVibeWithinRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function isClaudeVibePathWithinRoots(candidate: string, roots: readonly string[]): Promise<boolean> {
  if (roots.length === 0) return false;
  for (const root of roots) {
    if (!path.isAbsolute(root)) continue;
    const base = await fs.realpath(root).catch((error) => isClaudeVibeMissingPathError(error) ? path.resolve(root) : null);
    if (!base) continue;
    const resolved = await resolveClaudeVibePath(candidate, root);
    if (!resolved) continue;
    if (isClaudeVibeWithinRoot(base, resolved)) {
      return true;
    }
  }
  return false;
}

async function isClaudeVibeCanonicalDirectory(root: string): Promise<boolean> {
  if (!path.isAbsolute(root)) return false;
  try {
    const resolved = await fs.realpath(root);
    return path.relative(root, resolved) === "" && (await fs.stat(resolved)).isDirectory();
  } catch {
    return false;
  }
}

async function prepareClaudeVibeWritableRoots(
  policy: ClaudeVibePermissionPolicy,
  cwd: string,
): Promise<readonly string[]> {
  const roots = [...(policy.writableRoots ?? [])];
  const workspace = await fs.realpath(cwd).catch(() => null);
  if (workspace && roots.length > 0 && (await Promise.all(roots.map(async root =>
    isClaudeVibeWithinRoot(workspace, root) && await isClaudeVibeCanonicalDirectory(root)))).every(Boolean)) {
    return roots;
  }
  throw Object.assign(new Error("无法核实本轮 Claude 委派的可写目录。"), { code: "PERMISSION_UNAVAILABLE" });
}

async function isClaudeVibeWritablePath(candidate: unknown, roots: readonly string[]): Promise<boolean> {
  // Claude file tools take absolute paths. Reject ambiguous traversal across links.
  if (typeof candidate !== "string" || !path.isAbsolute(candidate)
    || candidate.split(process.platform === "win32" ? /[\\/]/ : "/").includes("..")) return false;
  const resolved = await resolveClaudeVibePath(candidate, "", true);
  if (!resolved) return false;
  for (const root of roots) {
    // Never let a root renamed or replaced by a link retarget the grant.
    if (isClaudeVibeWithinRoot(root, resolved) && await isClaudeVibeCanonicalDirectory(root)) return true;
  }
  return false;
}

function normalizeClaudeStopReason(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function readClaudeAssistantStopReason(event: unknown): string {
  if (!event || typeof event !== "object") {
    return "";
  }
  const record = event as Record<string, unknown>;
  if (record.type === "assistant") {
    const message = record.message;
    if (!message || typeof message !== "object") {
      return "";
    }
    const messageRecord = message as Record<string, unknown>;
    return normalizeClaudeStopReason(messageRecord.stop_reason ?? messageRecord.stopReason);
  }
  if (record.type !== "stream_event" || !record.event || typeof record.event !== "object") {
    return "";
  }
  const streamEvent = record.event as Record<string, unknown>;
  const eventType = typeof streamEvent.type === "string" ? streamEvent.type : "";
  if (eventType !== "message_delta" && eventType !== "message_stop") {
    return "";
  }
  const delta = streamEvent.delta;
  if (delta && typeof delta === "object") {
    const deltaRecord = delta as Record<string, unknown>;
    const deltaReason = normalizeClaudeStopReason(deltaRecord.stop_reason ?? deltaRecord.stopReason);
    if (deltaReason) {
      return deltaReason;
    }
  }
  return normalizeClaudeStopReason(streamEvent.stop_reason ?? streamEvent.stopReason);
}

export function isClaudeEndTurnStop(event: unknown): boolean {
  return readClaudeAssistantStopReason(event) === "end_turn";
}

export function isClaudeToolUseStop(event: unknown): boolean {
  return readClaudeAssistantStopReason(event) === "tool_use";
}

export function isClaudeSuccessfulFinalResult(event: unknown): boolean {
  if (!event || typeof event !== "object") {
    return false;
  }
  const record = event as Record<string, unknown>;
  if (record.type !== "result") {
    return false;
  }
  if (record.is_error === true) {
    return false;
  }
  const subtype = typeof record.subtype === "string" ? record.subtype.trim().toLowerCase() : "";
  if (subtype.startsWith("error")) {
    return false;
  }
  return CLAUDE_SUCCESSFUL_RESULT_SUBTYPES.has(subtype);
}

export function isClaudeFailedFinalResult(event: unknown): boolean {
  if (!event || typeof event !== "object") {
    return false;
  }
  const record = event as Record<string, unknown>;
  if (record.type !== "result") {
    return false;
  }
  if (record.is_error === true) {
    return true;
  }
  const subtype = typeof record.subtype === "string" ? record.subtype.trim().toLowerCase() : "";
  return subtype.startsWith("error");
}

export type ClaudeTraceKind = "thinking" | "normal" | "tool-use";

export type ClaudeTraceMeta = {
  merge?: boolean;
};

/** Native policy used by a Vibe child Claude session. */
export type ClaudeVibePermissionPolicy = {
  kind: "read-only" | "workspace-write";
  writableRoots?: readonly string[];
  workspaceRoot?: string;
};

export type ClaudeStreamHandlers = {
  /** Trusted host admission before SDK startup or prompt delivery. */
  beforeSessionStart?: (sessionId: string) => Promise<void>;
  /** The prompt was accepted by the persistent SDK input queue. */
  onPromptSent?: () => void;
  onAssistantDelta: (chunk: string) => void;
  onTrace: (content: string, kind?: ClaudeTraceKind, meta?: ClaudeTraceMeta) => void;
  onTaskListUpdate: (items: { text: string; done: boolean }[]) => void;
  onSessionId: (sessionId: string) => void;
  onEvent?: (event: unknown) => void;
  onTokenUsageUpdate?: (update: ClaudeContextUsageUpdate) => void;
};

export type ClaudeCompactionResult = {
  compacted: boolean;
  previousSessionId: string | null;
  sessionId: string | null;
};

type ClaudeToolUseEvent = {
  id?: string;
  name?: string;
  input?: unknown;
};

type ClaudeToolResultEvent = {
  toolUseId?: string;
  toolName?: string;
  content?: unknown;
};

function pickArgValue(args: string[], key: string): string | null {
  const index = args.findIndex((arg) => arg === key);
  if (index === -1) {
    return null;
  }
  return index + 1 < args.length ? args[index + 1] ?? null : null;
}

function defaultModelFromArgs(args: string[]): string {
  const fromArg = pickArgValue(args, "--model");
  return fromArg ? fromArg : "sonnet";
}

function readBlockIndex(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function clampThinkingTokens(mode: ThinkingMode): number | null {
  if (mode === "off") {
    return 0;
  }
  if (mode === "low") {
    return 512;
  }
  if (mode === "medium") {
    return 2048;
  }
  if (mode === "high" || mode === "xhigh" || mode === "ultra" || mode === "max" || mode === "on") {
    return 8192;
  }
  return null;
}

export function mapClaudeThinkingEffort(
  mode: ThinkingMode
): "low" | "medium" | "high" | "xhigh" | "ultra" | "max" | null {
  if (mode === "off") {
    return null;
  }
  if (
    mode === "low"
    || mode === "medium"
    || mode === "high"
    || mode === "xhigh"
    || mode === "ultra"
    || mode === "max"
  ) {
    return mode;
  }
  if (mode === "on") {
    return "high";
  }
  return null;
}

function isUnsupportedEffortError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /(?:unknown|unsupported|unexpected|invalid).*(?:--effort|effort)|(?:--effort|effort).*(?:unknown|unsupported|unexpected|invalid)/i.test(message);
}

function getMessageContentBlocks(message: unknown): Record<string, unknown>[] {
  if (!message || typeof message !== "object") {
    return [];
  }
  const content = (message as Record<string, unknown>).content;
  if (!Array.isArray(content)) {
    return [];
  }
  return content.filter(
    (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object"
  );
}

function extractThinkingText(block: Record<string, unknown>): string {
  if (block.type !== "thinking") {
    return "";
  }
  if (typeof block.thinking === "string") {
    return block.thinking;
  }
  if (typeof block.text === "string") {
    return block.text;
  }
  return "";
}

function extractToolUseEvent(block: Record<string, unknown>): ClaudeToolUseEvent | null {
  if (block.type !== "tool_use") {
    return null;
  }
  const id = typeof block.id === "string" ? block.id : undefined;
  const name = typeof block.name === "string" ? block.name : undefined;
  return {
    id,
    name,
    input: block.input,
  };
}

function extractToolResultEvent(block: Record<string, unknown>): ClaudeToolResultEvent | null {
  if (block.type !== "tool_result") {
    return null;
  }
  const toolUseId =
    typeof block.tool_use_id === "string"
      ? block.tool_use_id
      : typeof block.toolUseId === "string"
        ? block.toolUseId
        : undefined;
  const toolName =
    typeof block.name === "string"
      ? block.name
      : typeof block.tool_name === "string"
        ? block.tool_name
        : undefined;
  return {
    toolUseId,
    toolName,
    content: Object.prototype.hasOwnProperty.call(block, "content") ? block.content : block,
  };
}

function extractFirstToolResultUseId(blocks: Record<string, unknown>[]): string | undefined {
  for (const block of blocks) {
    if (block.type !== "tool_result") {
      continue;
    }
    if (typeof block.tool_use_id === "string") {
      return block.tool_use_id;
    }
    if (typeof block.toolUseId === "string") {
      return block.toolUseId;
    }
  }
  return undefined;
}

function extractSessionNotFoundErrorMessage(msg: any): string | null {
  if (!msg || msg.type !== "result") {
    return null;
  }
  const subtype = typeof msg.subtype === "string" ? msg.subtype : "";
  const isError = msg.is_error === true || subtype === "error_during_execution";
  if (!isError) {
    return null;
  }
  const errors = Array.isArray(msg.errors)
    ? msg.errors.filter((item: unknown): item is string => typeof item === "string")
    : [];
  const matched = errors.find((item: string) => /No conversation found with session ID:/i.test(item));
  return matched ?? null;
}

function buildClaudeCompactPrompt(customInstructions?: string): string {
  const normalizedInstructions = typeof customInstructions === "string"
    ? customInstructions.trim()
    : "";
  return normalizedInstructions ? `/compact ${normalizedInstructions}` : "/compact";
}

function extractDeltaTextFromStreamEvent(event: any): string {
  if (typeof event?.delta?.text === "string") {
    return event.delta.text;
  }
  if (typeof event?.content_block?.text === "string" && event.type === "content_block_delta") {
    return event.content_block.text;
  }
  return "";
}

function extractBlocksFromStreamEvent(event: any): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  const pushBlock = (value: unknown): void => {
    if (!value || typeof value !== "object") {
      return;
    }
    blocks.push(value as Record<string, unknown>);
  };
  pushBlock(event?.content_block);
  pushBlock(event?.contentBlock);
  pushBlock(event?.block);
  pushBlock(event?.delta?.content_block);
  pushBlock(event?.delta?.contentBlock);
  const messageBlocks = getMessageContentBlocks(event?.message);
  if (messageBlocks.length) {
    blocks.push(...messageBlocks);
  }
  return blocks;
}

function createRunnerDisposedError(): Error {
  const error = new Error(t("run.disposedExternally")) as Error & { code?: string };
  error.name = "RunnerDisposedError";
  error.code = "RUNNER_DISPOSED";
  return error;
}

function createAbortError(): Error {
  const error = new Error("Claude run aborted");
  error.name = "AbortError";
  return error;
}

async function loadClaudeSettings(): Promise<Record<string, string>> {
  const settingsPath = path.join(os.homedir(), ".claude", "settings.json");
  try {
    const content = await fs.readFile(settingsPath, "utf-8");
    const settings = JSON.parse(content);
    if (settings?.env && typeof settings.env === "object") {
      const envVars: Record<string, string> = {};
      for (const [key, value] of Object.entries(settings.env)) {
        if (typeof value === "string") {
          envVars[key] = value;
        } else if (value !== null && value !== undefined) {
          envVars[key] = String(value);
        }
      }
      // 兼容处理：如果有 ANTHROPIC_AUTH_TOKEN 但没有 ANTHROPIC_API_KEY，则自动映射
      if (envVars.ANTHROPIC_AUTH_TOKEN && !envVars.ANTHROPIC_API_KEY) {
        envVars.ANTHROPIC_API_KEY = envVars.ANTHROPIC_AUTH_TOKEN;
      }
      return envVars;
    }
  } catch (error) {
    // 配置文件不存在或读取失败，忽略
  }
  return {};
}

type ClaudeSdkUserMessage = {
  type: "user";
  session_id: string;
  message: {
    role: "user";
    content: Array<{ type: "text"; text: string }>;
  };
  parent_tool_use_id: null;
};

type ClaudeQuery = AsyncIterable<any> & {
  interrupt?: () => Promise<void> | void;
};

type ClaudePersistentSession = {
  query: ClaudeQuery;
  input: ClaudePromptInput;
  abortController: AbortController;
  loopPeerSession?: ClaudeLoopPeerSession;
  closed: boolean;
};

type ClaudeActiveTurn = {
  abortGeneration: number;
  disposeGeneration: number;
  settled: boolean;
  handlers: ClaudeStreamHandlers;
  reportedSessionId: string | null;
  resolve: () => void;
  reject: (error: Error) => void;
  done: Promise<void>;
  handle: (message: any) => boolean;
};

class ClaudePromptInput implements AsyncIterable<ClaudeSdkUserMessage> {
  private readonly queued: ClaudeSdkUserMessage[] = [];
  private readonly waiters: Array<(result: IteratorResult<ClaudeSdkUserMessage>) => void> = [];
  private finished = false;

  public enqueue(prompt: string): void {
    if (this.finished) {
      throw new Error("Claude persistent input is closed");
    }
    const message: ClaudeSdkUserMessage = {
      type: "user",
      session_id: "",
      message: {
        role: "user",
        content: buildClaudePromptContent(prompt),
      },
      parent_tool_use_id: null,
    };
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter({ value: message, done: false });
      return;
    }
    this.queued.push(message);
  }

  public finish(): void {
    if (this.finished) {
      return;
    }
    this.finished = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()?.({ value: undefined as unknown as ClaudeSdkUserMessage, done: true });
    }
  }

  public [Symbol.asyncIterator](): AsyncIterator<ClaudeSdkUserMessage> {
    return {
      next: (): Promise<IteratorResult<ClaudeSdkUserMessage>> => {
        const nextMessage = this.queued.shift();
        if (nextMessage) {
          return Promise.resolve({ value: nextMessage, done: false });
        }
        if (this.finished) {
          return Promise.resolve({ value: undefined as unknown as ClaudeSdkUserMessage, done: true });
        }
        return new Promise((resolve) => {
          this.waiters.push(resolve);
        });
      },
    };
  }
}

function isTerminalClaudeSessionResult(message: any): boolean {
  if (!message || message.type !== "result") {
    return false;
  }
  const subtype = typeof message.subtype === "string" ? message.subtype.trim().toLowerCase() : "";
  return subtype === "error_max_turns" || subtype === "error_max_budget_usd";
}

type ClaudeTurnEventStrategy = (message: any) => boolean;

type ClaudeTextBlockProgress = { streamedLength: number; emittedLength: number };
type ClaudeMessageTextProgress = {
  lastStreamBlockIndex?: number;
  blocks: Map<number, ClaudeTextBlockProgress>;
};

class ClaudeTurnEventProcessor {
  private readonly assistantTextByMessage = new Map<string | null, ClaudeMessageTextProgress>();
  private readonly currentStreamMessageIds = new Map<string | null, string | null>();
  private hasAssistantText = false;
  private readonly seenToolUseTraceIds = new Set<string>();
  private readonly seenToolResultTraceIds = new Set<string>();
  private readonly seenTodoToolUseIds = new Set<string>();
  private readonly seenTodoToolResultIds = new Set<string>();
  private readonly toolUseNames = new Map<string, string>();
  private readonly seenThinkingKeys = new Set<string>();
  private readonly taskListTracker = new ClaudeTaskListTracker();
  private readonly strategies: ReadonlyMap<string, ClaudeTurnEventStrategy>;

  public constructor(private readonly streamHandlers: ClaudeStreamHandlers) {
    this.strategies = new Map<string, ClaudeTurnEventStrategy>([
      ["stream_event", (message) => this.handleStreamEvent(message)],
      ["assistant", (message) => this.handleAssistant(message)],
      ["user", (message) => this.handleUser(message)],
      ["tool_progress", () => false],
      ["system", (message) => this.handleSystem(message)],
      ["result", (message) => this.handleResult(message)],
    ]);
  }

  public handle(message: any): boolean {
    this.streamHandlers.onEvent?.(message);
    const type = typeof message?.type === "string" ? message.type : "";
    const strategy = this.strategies.get(type);
    if (!strategy) {
      return false;
    }
    return strategy(message);
  }

  private emitTaskListUpdate(items: { text: string; done: boolean }[] | null): void {
    if (items) {
      this.streamHandlers.onTaskListUpdate(items);
    }
  }

  private emitThinkingTrace(
    source: string,
    messageId: string | undefined,
    block: Record<string, unknown>,
    blockIndex: number
  ): void {
    const rawText = extractThinkingText(block);
    const normalizedText = rawText.trim();
    if (!normalizedText) {
      return;
    }
    const signature = typeof block.signature === "string" ? block.signature : "";
    const key = [source, messageId ?? "", signature || normalizedText, String(blockIndex)].join("::");
    if (this.seenThinkingKeys.has(key)) {
      return;
    }
    this.seenThinkingKeys.add(key);
    const content = /^(?:thinking|思考)\b/i.test(normalizedText)
      ? normalizedText
      : `thinking ${normalizedText}`;
    this.streamHandlers.onTrace(content, "thinking", { merge: false });
  }

  private emitToolUseTrace(toolUse: ClaudeToolUseEvent): void {
    if (toolUse.id && toolUse.name) {
      this.toolUseNames.set(toolUse.id, toolUse.name);
    }
    this.emitTaskListUpdate(this.taskListTracker.recordToolUse(toolUse));
    if (toolUse.name === "TodoWrite") {
      const items = extractClaudeTodoWriteItems(toolUse.input);
      if (items.length) {
        if (toolUse.id) {
          if (!this.seenTodoToolUseIds.has(toolUse.id)) {
            this.seenTodoToolUseIds.add(toolUse.id);
            this.streamHandlers.onTaskListUpdate(items);
          }
        } else {
          this.streamHandlers.onTaskListUpdate(items);
        }
      }
    }
    if (toolUse.id && this.seenToolUseTraceIds.has(toolUse.id)) {
      return;
    }
    if (toolUse.id) {
      this.seenToolUseTraceIds.add(toolUse.id);
    }
    this.streamHandlers.onTrace(
      formatClaudeToolUseMessage(toolUse.name, toolUse.input),
      "tool-use",
      { merge: false }
    );
  }

  private emitToolResultTrace(toolResult: ClaudeToolResultEvent): void {
    const resolvedToolName =
      toolResult.toolName
      ?? (toolResult.toolUseId ? this.toolUseNames.get(toolResult.toolUseId) : undefined);
    this.emitTaskListUpdate(this.taskListTracker.recordToolResult({
      toolUseId: toolResult.toolUseId,
      toolName: resolvedToolName,
      content: toolResult.content,
    }));
    if (resolvedToolName === "TodoWrite") {
      const items = extractClaudeTodoWriteItems(toolResult.content);
      if (items.length) {
        if (toolResult.toolUseId) {
          if (!this.seenTodoToolResultIds.has(toolResult.toolUseId)) {
            this.seenTodoToolResultIds.add(toolResult.toolUseId);
            this.streamHandlers.onTaskListUpdate(items);
          }
        } else {
          this.streamHandlers.onTaskListUpdate(items);
        }
      }
    }
    if (toolResult.toolUseId && this.seenToolResultTraceIds.has(toolResult.toolUseId)) {
      return;
    }
    if (toolResult.toolUseId) {
      this.seenToolResultTraceIds.add(toolResult.toolUseId);
    }
    this.streamHandlers.onTrace(
      formatClaudeToolResultMessage(toolResult.content, resolvedToolName),
      "normal",
      { merge: false }
    );
  }

  private processMessageBlocks(
    blocks: Record<string, unknown>[],
    source: string,
    messageId?: string,
    provisionalToolInput = false
  ): void {
    blocks.forEach((block, blockIndex) => {
      this.emitThinkingTrace(source, messageId, block, blockIndex);
      const toolUse = extractToolUseEvent(block);
      if (toolUse) {
        const input = toolUse.input;
        if (provisionalToolInput && (input == null || input === ""
          || (typeof input === "object" && Object.keys(input).length === 0))) {
          return;
        }
        this.emitToolUseTrace(toolUse);
        return;
      }
      const toolResult = extractToolResultEvent(block);
      if (toolResult) {
        this.emitToolResultTrace(toolResult);
      }
    });
  }

  private handleStreamEvent(message: any): boolean {
    if (!message?.event) {
      return false;
    }
    const event = message.event as any;
    const parentToolId = typeof message.parent_tool_use_id === "string" ? message.parent_tool_use_id : null;
    const messageId = typeof message.api_message_id === "string"
      ? message.api_message_id
      : typeof event.message?.id === "string" ? event.message.id : null;
    if (event.type === "message_start") {
      this.currentStreamMessageIds.set(parentToolId, messageId);
    } else if (event.type === "message_stop") {
      const activeMessageId = this.currentStreamMessageIds.get(parentToolId);
      if (activeMessageId !== undefined && (messageId === null || activeMessageId === messageId)) {
        this.currentStreamMessageIds.delete(parentToolId);
      }
    }
    const eventIndex = readBlockIndex(event.index);
    const text = event.type === "content_block_start" && event.content_block?.type === "text"
      ? event.content_block.text : extractDeltaTextFromStreamEvent(event);
    if (typeof text === "string" && text) {
      const progress = this.getMessageTextProgress(messageId ?? this.currentStreamMessageIds.get(parentToolId) ?? null);
      const blockIndex = eventIndex ?? progress.lastStreamBlockIndex ?? 0;
      if (eventIndex !== undefined) {
        progress.lastStreamBlockIndex = eventIndex;
      }
      if (typeof text === "string" && text) {
        const block = this.getTextBlockProgress(progress, blockIndex);
        const start = block.streamedLength;
        block.streamedLength += text.length;
        this.emitUnseenAssistantText(block, text, start);
      }
    }
    const eventBlocks = extractBlocksFromStreamEvent(event);
    if (eventBlocks.length) {
      const streamMessageId =
        typeof event?.message?.id === "string"
          ? event.message.id
          : typeof event?.id === "string"
            ? event.id
            : undefined;
      this.processMessageBlocks(eventBlocks, "stream_event", streamMessageId, event.type === "content_block_start");
    }
    return false;
  }

  private handleAssistant(message: any): boolean {
    if (!message?.message) {
      return false;
    }
    const blocks = getMessageContentBlocks(message.message);
    if (blocks.length) {
      const messageId = typeof message.message.id === "string" ? message.message.id : null;
      const singletonIndex = blocks.length === 1
        ? this.assistantTextByMessage.get(messageId)?.lastStreamBlockIndex
        : undefined;
      blocks.forEach((block, position) => {
        if (block.type === "text" && typeof block.text === "string" && block.text) {
          const index = readBlockIndex(block.index) ?? singletonIndex ?? position;
          const progress = this.getMessageTextProgress(messageId);
          this.emitUnseenAssistantText(this.getTextBlockProgress(progress, index), block.text);
        }
      });
      this.processMessageBlocks(blocks, "assistant", messageId ?? undefined);
    }
    return false;
  }

  private getMessageTextProgress(messageId: string | null): ClaudeMessageTextProgress {
    let progress = this.assistantTextByMessage.get(messageId);
    if (!progress) {
      progress = { blocks: new Map() };
      this.assistantTextByMessage.set(messageId, progress);
    }
    return progress;
  }

  private getTextBlockProgress(message: ClaudeMessageTextProgress, index: number): ClaudeTextBlockProgress {
    let block = message.blocks.get(index);
    if (!block) {
      block = { streamedLength: 0, emittedLength: 0 };
      message.blocks.set(index, block);
    }
    return block;
  }

  private emitUnseenAssistantText(block: ClaudeTextBlockProgress, text: string, start = 0): void {
    const end = start + text.length;
    if (end <= block.emittedLength) {
      return;
    }
    const unseen = text.slice(Math.max(0, block.emittedLength - start));
    block.emittedLength = end;
    this.hasAssistantText = true;
    this.streamHandlers.onAssistantDelta(unseen);
  }

  private handleUser(message: any): boolean {
    if (!message?.message) {
      return false;
    }
    const blocks = getMessageContentBlocks(message.message);
    if (blocks.length) {
      const messageId = typeof message.message?.id === "string" ? message.message.id : undefined;
      this.processMessageBlocks(blocks, "user", messageId);
    }
    if (Object.prototype.hasOwnProperty.call(message, "tool_use_result")) {
      const toolUseResult = (message as Record<string, unknown>).tool_use_result;
      const toolUseId = extractFirstToolResultUseId(blocks);
      const toolName = toolUseId ? this.toolUseNames.get(toolUseId) : undefined;
      this.emitTaskListUpdate(this.taskListTracker.recordToolResult({
        toolUseId,
        toolName,
        content: toolUseResult,
      }));
      if (hasClaudeTodoWriteResultShape(toolUseResult)) {
        const items = extractClaudeTodoWriteItems(toolUseResult);
        if (items.length) {
          this.streamHandlers.onTaskListUpdate(items);
        }
      }
    }
    return false;
  }

  private handleSystem(message: any): boolean {
    if (message?.subtype === "hook_response") {
      const stdout = typeof message.stdout === "string" ? message.stdout : "";
      const stderr = typeof message.stderr === "string" ? message.stderr : "";
      const content = [
        message.hook_name ? `hook ${message.hook_name}` : "hook",
        stdout && `stdout:\n${stdout}`,
        stderr && `stderr:\n${stderr}`,
      ]
        .filter(Boolean)
        .join("\n");
      if (content.trim()) {
        this.streamHandlers.onTrace(content);
      }
      return false;
    }
    if (message?.subtype === "status") {
      if (message.status) {
        this.streamHandlers.onTrace(`status: ${String(message.status)}`);
      }
      return false;
    }
    return false;
  }

  private handleResult(message: any): boolean {
    const sessionNotFound = extractSessionNotFoundErrorMessage(message);
    if (sessionNotFound) {
      const error = new Error(sessionNotFound) as Error & { code?: string };
      error.code = "CLAUDE_SESSION_NOT_FOUND";
      throw error;
    }
    const resultText = typeof message.result === "string" ? message.result : "";
    if (resultText && !this.hasAssistantText) {
      this.streamHandlers.onAssistantDelta(resultText);
      this.hasAssistantText = true;
    }
    this.assistantTextByMessage.clear();
    this.currentStreamMessageIds.clear();
    return true;
  }
}

export class ClaudeInteractiveRunner {
  public readonly cli: CliName = "claude";
  private disposed = false;
  private abortGeneration = 0;
  private disposeGeneration = 0;
  private legacyThinking = false;
  private session: ClaudePersistentSession | null = null;
  private activeTurn: ClaudeActiveTurn | null = null;
  private operationTail: Promise<unknown> = Promise.resolve();
  private turnGate: Promise<void> | null = null;
  private releaseTurnGate: (() => void) | null = null;

  public constructor(
    private readonly options: {
      command: string;
      args: string[];
      cwd?: string;
      thinkingMode: ThinkingMode;
      interactiveMode: InteractiveMode;
      model?: string | null;
      entrypoint?: string;
      sessionId: string | null;
      isolateProjectInstructions?: boolean;
      textOnly?: boolean;
      env?: NodeJS.ProcessEnv;
      vibeChild?: ClaudeVibePermissionPolicy;
      loopPeer?: ClaudeLoopPeerLaunch;
    }
  ) {
    const policy = options.vibeChild;
    if (policy?.kind === "workspace-write") {
      this.options = { ...options, vibeChild: { ...policy, writableRoots: [...(policy.writableRoots ?? [])] } };
    }
  }

  public getSessionId(): string | null {
    return this.options.sessionId ?? null;
  }

  public getConfiguredModel(): string {
    return typeof this.options.model === "string" && this.options.model.trim()
      ? this.options.model.trim()
      : defaultModelFromArgs(this.options.args);
  }

  public getConfiguredThinkingMode(): ThinkingMode {
    return this.options.thinkingMode;
  }

  public getVibeChildPermissionPolicy(): ClaudeVibePermissionPolicy | undefined {
    const policy = this.options.vibeChild;
    if (!policy) {
      return undefined;
    }
    return {
      kind: policy.kind,
      ...(policy.writableRoots ? { writableRoots: [...policy.writableRoots] } : {}),
      ...(policy.workspaceRoot ? { workspaceRoot: policy.workspaceRoot } : {}),
    };
  }

  /** Return a startup identity error observed for a fresh Vibe child session. */
  public getVibeChildSessionIdentityError(): Error | null {
    return this.freshSessionIdentityError;
  }

  /** Start a fresh SDK session without enqueueing user content. */
  public async prepareVibeChildSession(): Promise<{ sessionId: string; model: string; thinkingMode: ThinkingMode }> {
    if (this.disposed) throw createRunnerDisposedError();
    const abortGeneration = this.abortGeneration;
    const disposeGeneration = this.disposeGeneration;
    if (!this.options.sessionId && !this.freshSessionId) {
      this.freshSessionId = randomUUID();
    }
    await this.waitForTurnGate();
    this.throwIfSuperseded(abortGeneration, disposeGeneration);
    await this.ensureSession(abortGeneration, disposeGeneration, false);
    this.throwIfSuperseded(abortGeneration, disposeGeneration);
    const sessionId = this.options.sessionId ?? this.freshSessionId;
    if (!sessionId) throw new Error("Claude fresh session id is unavailable");
    return { sessionId, model: this.getConfiguredModel(), thinkingMode: this.getConfiguredThinkingMode() };
  }

  public updateSessionId(sessionId: string): void {
    if (this.options.sessionId === sessionId) {
      return;
    }
    (this.options as { sessionId: string | null }).sessionId = sessionId;
    if (this.session && !this.session.closed) {
      this.closeSession();
    }
  }

  public isDisposed(): boolean {
    return this.disposed;
  }

  private readonly streamDrains = new Set<Promise<void>>();
  private freshSessionId: string | null = null;
  private freshSessionBound = false;
  private freshSessionIdentityError: Error | null = null;

  /** The SDK iterator owns its process; wait until every original iterator drains. */
  public async disposeAndWait(): Promise<void> {
    this.dispose();
    await Promise.all([...this.streamDrains]);
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.disposeGeneration += 1;
    this.settleActive(createRunnerDisposedError());
    this.closeSession();
  }

  public stopAndRebuild(): void {
    this.abortGeneration += 1;
    const session = this.session;
    const hasActiveTurn = this.activeTurn !== null;
    const canInterrupt = Boolean(
      hasActiveTurn
      && session
      && !session.closed
      && typeof session.query.interrupt === "function"
    );
    if (canInterrupt && session) {
      this.armTurnGate();
      void Promise.resolve(session.query.interrupt?.()).catch(() => {
        this.closeSession();
      });
      this.settleActive(createAbortError());
      return;
    }
    this.settleActive(createAbortError());
    if (hasActiveTurn || !session || session.closed) {
      this.closeSession();
    }
  }

  public async runForText(prompt: string): Promise<{ sessionId: string | null; text: string }> {
    const chunks: string[] = [];
    const handlers: ClaudeStreamHandlers = {
      onAssistantDelta: (chunk) => chunks.push(chunk),
      onTrace: () => {},
      onTaskListUpdate: () => {},
      onSessionId: () => {},
    };
    await this.runStreamed(prompt, handlers);
    return { sessionId: this.getSessionId(), text: chunks.join("") };
  }

  public async compactSession(customInstructions?: string): Promise<ClaudeCompactionResult> {
    const previousSessionId = this.getSessionId();
    if (!previousSessionId) {
      throw new Error("Claude session not established");
    }

    let sawCompactingStatus = false;
    let sawCompactBoundary = false;
    const handlers: ClaudeStreamHandlers = {
      onAssistantDelta: () => {},
      onTrace: () => {},
      onTaskListUpdate: () => {},
      onSessionId: () => {},
      onEvent: (event) => {
        if (isClaudeCompactingStatusMessage(event)) {
          sawCompactingStatus = true;
        }
        if (isClaudeCompactBoundaryMessage(event)) {
          sawCompactBoundary = true;
        }
      },
    };

    await this.runStreamed(buildClaudeCompactPrompt(customInstructions), handlers);

    const sessionId = this.getSessionId();
    return {
      compacted: sawCompactingStatus || sawCompactBoundary || sessionId !== previousSessionId,
      previousSessionId,
      sessionId,
    };
  }

  public async runStreamed(prompt: string, handlers: ClaudeStreamHandlers): Promise<void> {
    if (this.disposed) {
      throw createRunnerDisposedError();
    }
    if (this.freshSessionIdentityError) {
      throw this.freshSessionIdentityError;
    }
    const abortGeneration = this.abortGeneration;
    const disposeGeneration = this.disposeGeneration;
    await this.enqueue(() => this.runTurn(prompt, handlers, abortGeneration, disposeGeneration));
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const run = this.operationTail.then(operation, operation);
    this.operationTail = run.then(() => undefined, () => undefined);
    return run;
  }

  private async runTurn(
    prompt: string,
    handlers: ClaudeStreamHandlers,
    abortGeneration: number,
    disposeGeneration: number,
  ): Promise<void> {
    try {
      await this.executeTurn(prompt, handlers, abortGeneration, disposeGeneration, false);
    } catch (error) {
      const thinkingEffort = mapClaudeThinkingEffort(this.options.thinkingMode);
      if (this.legacyThinking || !thinkingEffort || !isUnsupportedEffortError(error)) {
        throw error;
      }
      this.legacyThinking = true;
      this.closeSession();
      void logInfo("claude-effort-fallback-max-thinking-tokens", {
        thinkingEffort,
        maxThinkingTokens: clampThinkingTokens(this.options.thinkingMode),
        error: error instanceof Error ? error.message : String(error),
      });
      await this.executeTurn(prompt, handlers, abortGeneration, disposeGeneration, true);
    }
  }

  private async executeTurn(
    prompt: string,
    handlers: ClaudeStreamHandlers,
    abortGeneration: number,
    disposeGeneration: number,
    legacyThinking: boolean,
  ): Promise<void> {
    this.throwIfSuperseded(abortGeneration, disposeGeneration);
    await this.waitForTurnGate();
    this.throwIfSuperseded(abortGeneration, disposeGeneration);
    const turn = this.beginTurn(handlers, abortGeneration, disposeGeneration);
    try {
      if (handlers.beforeSessionStart) {
        const nativeSessionId = this.options.sessionId ?? (this.freshSessionId ??= randomUUID());
        await handlers.beforeSessionStart(nativeSessionId);
        this.throwIfSuperseded(abortGeneration, disposeGeneration);
      }
      await this.ensureSession(abortGeneration, disposeGeneration, legacyThinking);
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
      const loopPeerSession = this.session?.loopPeerSession;
      if (loopPeerSession && !(await loopPeerSession.waitUntilReady())) {
        throw Object.assign(new Error("Claude 成员通信工具未在当前 SDK 会话中就绪。"), { code: "CLAUDE_LOOP_PEER_UNAVAILABLE" });
      }
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
      if (this.freshSessionIdentityError) {
        throw this.freshSessionIdentityError;
      }
      if (this.options.vibeChild && this.freshSessionBound) {
        const nativeSessionId = this.options.sessionId ?? this.freshSessionId;
        if (nativeSessionId) {
          this.notifyTurnSessionId(turn, nativeSessionId);
        }
      }
      const session = this.session;
      if (!session || session.closed) {
        throw new Error("Claude persistent session is unavailable");
      }
      session.input.enqueue(prompt);
      handlers.onPromptSent?.();
      await turn.done;
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
    } catch (error) {
      if (this.activeTurn === turn) {
        this.settleActive(error instanceof Error ? error : new Error(String(error)));
      }
      throw error;
    }
  }

  private beginTurn(
    handlers: ClaudeStreamHandlers,
    abortGeneration: number,
    disposeGeneration: number,
  ): ClaudeActiveTurn {
    let resolveTurn: (() => void) | null = null;
    let rejectTurn: ((error: Error) => void) | null = null;
    const done = new Promise<void>((resolve, reject) => {
      resolveTurn = resolve;
      rejectTurn = reject;
    });
    done.catch(() => undefined);
    const events = new ClaudeTurnEventProcessor(handlers);
    const contextUsage = new ClaudeContextUsageTracker(this.getSessionId());
    const turn: ClaudeActiveTurn = {
      abortGeneration,
      disposeGeneration,
      settled: false,
      handlers,
      reportedSessionId: null,
      resolve: () => resolveTurn?.(),
      reject: (error) => rejectTurn?.(error),
      done,
      handle: (message) => {
        const usage = contextUsage.handle(message);
        if (usage) {
          handlers.onTokenUsageUpdate?.(usage);
        }
        return events.handle(message);
      },
    };
    this.activeTurn = turn;
    return turn;
  }

  private async ensureSession(
    abortGeneration: number,
    disposeGeneration: number,
    legacyThinking: boolean,
  ): Promise<void> {
    if (this.session && !this.session.closed) {
      return;
    }
    const mod = await dynamicImport<any>("@anthropic-ai/claude-agent-sdk");
    this.throwIfSuperseded(abortGeneration, disposeGeneration);
    const queryFn = mod?.query;
    if (typeof queryFn !== "function") {
      throw new Error("claude-agent-sdk-missing-export");
    }

    const thinkingEffort = mapClaudeThinkingEffort(this.options.thinkingMode);
    const maxThinkingTokens = clampThinkingTokens(this.options.thinkingMode);
    const model = this.getConfiguredModel();
    const cwd = this.options.cwd ?? os.homedir();
    const vibePolicy = this.options.vibeChild;
    const writableRoots = vibePolicy?.kind === "workspace-write" ? await prepareClaudeVibeWritableRoots(vibePolicy, cwd) : [];
    const claudeSettings = this.options.env ? {} : await loadClaudeSettings();
    this.throwIfSuperseded(abortGeneration, disposeGeneration);

    const abortController = new AbortController();
    const queryOptions: any = {
      cwd,
      model,
      permissionMode: this.options.vibeChild ? "default"
        : this.options.interactiveMode === "plan" ? "plan" : "bypassPermissions",
      allowedTools: [...CLAUDE_TASK_TRACKING_TOOLS],
      disallowedTools: ["WebSearch", "WebFetch"],
      settingSources: this.options.isolateProjectInstructions ? ["user"] : ["user", "project", "local"],
      pathToClaudeCodeExecutable: this.options.entrypoint,
      maxTurns: 200,
      env: {
        ...(this.options.env ?? process.env),
        ...claudeSettings,
      },
      abortController,
      includePartialMessages: true,
      spawnClaudeCodeProcess: (spawnOptions: {
        command: string;
        args: string[];
        cwd?: string;
        env: NodeJS.ProcessEnv;
        signal: AbortSignal;
      }) => {
        const stderr = spawnOptions.env.DEBUG_CLAUDE_AGENT_SDK ? "pipe" : "ignore";
        const processPolicy = createCliProcessPolicy();
        const resolved = processPolicy.resolve(spawnOptions.command, spawnOptions.args, { allowLoginShell: true });
        if (!resolved) throw Object.assign(new Error(`spawn ${spawnOptions.command} ENOENT`), { code: "ENOENT" });
        const child = spawn(resolved.command, resolved.args, processPolicy.spawnOptions(resolved.command, {
          cwd: spawnOptions.cwd,
          baseEnvironment: spawnOptions.env,
          signal: spawnOptions.signal,
          stdio: ["pipe", "pipe", stderr],
          processGroup: false,
        }));
        if (stderr === "pipe") child.stderr?.on("data", () => undefined);
        return child;
      },
    };
    if (vibePolicy) {
      const policy = vibePolicy;
      queryOptions.sandbox = { enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false };
      queryOptions.canUseTool = async (toolName: string, input: Record<string, unknown>) => {
        const readTool = toolName === "Read" || toolName === "Glob" || toolName === "Grep" || toolName === "LS";
        const taskTool = toolName === "TaskCreate" || toolName === "TaskUpdate" || toolName === "TaskList"
          || toolName === "TaskGet" || toolName === "TaskStop";
        if (taskTool) return { behavior: "allow" as const };
        if (readTool) {
          const candidate = input.file_path ?? input.path ?? input.notebook_path;
          if (typeof candidate !== "string" || !policy.workspaceRoot || await isClaudeVibePathWithinRoots(candidate, [policy.workspaceRoot])) {
            return { behavior: "allow" as const };
          }
          return { behavior: "deny" as const, message: "读取路径超出本轮 Claude 委派的工作区范围。" };
        }
        if (policy.kind !== "workspace-write") {
          return { behavior: "deny" as const, message: "本轮 Claude 委派只允许读取工作区内容。" };
        }
        const writeTool = toolName === "Edit" || toolName === "Write" || toolName === "MultiEdit" || toolName === "NotebookEdit";
        if (!writeTool) return { behavior: "deny" as const, message: "本轮 Claude 委派不允许执行该工具。" };
        const candidate = toolName === "NotebookEdit" ? input.notebook_path : input.file_path;
        if (!await isClaudeVibeWritablePath(candidate, writableRoots)) {
          return { behavior: "deny" as const, message: "目标路径超出本轮 Claude 委派的工作区范围。" };
        }
        return { behavior: "allow" as const };
      };
    }
    if (this.options.textOnly) {
      queryOptions.tools = [];
      queryOptions.allowedTools = [];
      queryOptions.disallowedTools = [];
      queryOptions.mcpServers = {};
      queryOptions.hooks = {};
      queryOptions.settingSources = [];
      queryOptions.permissionMode = "dontAsk";
      queryOptions.canUseTool = async () => ({ behavior: "deny", message: "Text-only summary." });
      queryOptions.maxTurns = 1;
      queryOptions.persistSession = false;
    }
    if (queryOptions.permissionMode === "bypassPermissions") {
      queryOptions.allowDangerouslySkipPermissions = true;
    }
    if (!legacyThinking && thinkingEffort) {
      queryOptions.extraArgs = { effort: thinkingEffort };
    } else if (typeof maxThinkingTokens === "number") {
      queryOptions.maxThinkingTokens = maxThinkingTokens;
    }
    if (this.options.sessionId) {
      queryOptions.resume = this.options.sessionId;
    } else if (this.freshSessionId) {
      queryOptions.extraArgs = { ...queryOptions.extraArgs, "session-id": this.freshSessionId };
    }

    let loopPeerSession: ClaudeLoopPeerSession | undefined;
    if (this.options.loopPeer && !this.options.textOnly) {
      const zod = await dynamicImport<any>("zod/v4");
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
      loopPeerSession = createClaudeLoopPeerSession(mod, zod.z, this.options.loopPeer);
      queryOptions.mcpServers = loopPeerSession.mcpServers;
      queryOptions.hooks = loopPeerSession.hooks;
      queryOptions.allowedTools = [...queryOptions.allowedTools, CLAUDE_LOOP_PEER_SDK_TOOL_NAME];
    }

    const input = new ClaudePromptInput();
    void logInfo("claude-persistent-session-open", {
      model,
      cwd,
      thinkingEffort: legacyThinking ? null : thinkingEffort,
      maxThinkingTokens,
      interactiveMode: this.options.interactiveMode,
      sessionId: this.options.sessionId,
      isolateProjectInstructions: this.options.isolateProjectInstructions === true,
      settingSources: queryOptions.settingSources,
      resumed: Boolean(this.options.sessionId),
    });
    let query: ClaudeQuery;
    try {
      query = queryFn({ prompt: input, options: queryOptions }) as ClaudeQuery;
    } catch (error) {
      loopPeerSession?.dispose();
      throw error;
    }
    const session: ClaudePersistentSession = {
      query,
      input,
      abortController,
      loopPeerSession,
      closed: false,
    };
    this.session = session;
    const drain = this.readLoop(session);
    this.streamDrains.add(drain);
    void drain.then(() => this.streamDrains.delete(drain), () => undefined);
    if (
      this.disposed
      || this.disposeGeneration !== disposeGeneration
      || this.abortGeneration !== abortGeneration
    ) {
      this.closeSession();
      this.throwIfSuperseded(abortGeneration, disposeGeneration);
    }
  }

  private async readLoop(session: ClaudePersistentSession): Promise<void> {
    let streamError: Error | null = null;
    try {
      for await (const message of session.query) {
        if (session.closed || this.session !== session) {
          return;
        }
        this.dispatchMessage(message);
      }
    } catch (error) {
      streamError = this.normalizeStreamError(error);
    } finally {
      if (this.session === session && !session.closed) {
        this.closeSession();
        if (this.activeTurn) {
          this.settleActive(streamError ?? new Error("Claude persistent session ended"));
        }
      }
      this.openTurnGate();
    }
  }

  private dispatchMessage(message: any): void {
    this.captureSessionId(message);
    if (message?.type === "system" && message?.subtype === "init") {
      this.session?.loopPeerSession?.observeSystemMessage(message);
    }
    const turn = this.activeTurn;
    if (!turn || turn.settled) {
      if (message?.type === "result") {
        this.openTurnGate();
        if (isTerminalClaudeSessionResult(message)) {
          this.closeSession();
        }
      }
      return;
    }
    try {
      const completed = turn.handle(message);
      if (!completed) {
        return;
      }
      const terminal = isTerminalClaudeSessionResult(message);
      this.finishActiveTurn(turn);
      this.openTurnGate();
      if (terminal) {
        this.closeSession();
      }
    } catch (error) {
      this.closeSession();
      this.openTurnGate();
      this.settleActive(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private captureSessionId(message: any): void {
    if (message?.parent_tool_use_id !== undefined && message.parent_tool_use_id !== null) {
      return;
    }
    if (!message?.session_id || typeof message.session_id !== "string") {
      return;
    }
    if (this.options.vibeChild && this.freshSessionId && !this.freshSessionBound && message.session_id !== this.freshSessionId) {
      this.freshSessionIdentityError = Object.assign(
        new Error("Claude 委派 SDK 会话身份与预分配身份不一致。"),
        { code: "CLAUDE_SESSION_ID_MISMATCH" },
      );
      throw this.freshSessionIdentityError;
    }
    if (this.options.vibeChild && this.freshSessionId && message.session_id === this.freshSessionId) {
      this.freshSessionBound = true;
    }
    if (message.session_id === this.options.sessionId) {
      return;
    }
    (this.options as { sessionId: string | null }).sessionId = message.session_id;
    if (this.activeTurn) {
      this.notifyTurnSessionId(this.activeTurn, message.session_id);
    }
  }

  private notifyTurnSessionId(turn: ClaudeActiveTurn, sessionId: string): void {
    if (turn.reportedSessionId === sessionId) {
      return;
    }
    turn.reportedSessionId = sessionId;
    turn.handlers.onSessionId(sessionId);
  }

  private finishActiveTurn(turn: ClaudeActiveTurn): void {
    if (this.activeTurn !== turn || turn.settled) {
      return;
    }
    turn.settled = true;
    this.activeTurn = null;
    turn.resolve();
  }

  private settleActive(error: Error): void {
    const turn = this.activeTurn;
    if (!turn || turn.settled) {
      return;
    }
    turn.settled = true;
    this.activeTurn = null;
    turn.reject(error);
  }

  private throwIfSuperseded(abortGeneration: number, disposeGeneration: number): void {
    if (this.disposed || this.disposeGeneration !== disposeGeneration) {
      throw createRunnerDisposedError();
    }
    if (this.abortGeneration !== abortGeneration) {
      throw createAbortError();
    }
  }

  private async waitForTurnGate(): Promise<void> {
    const gate = this.turnGate;
    if (gate) {
      await gate;
    }
  }

  private armTurnGate(): void {
    if (this.turnGate) {
      return;
    }
    this.turnGate = new Promise((resolve) => {
      this.releaseTurnGate = resolve;
    });
  }

  private openTurnGate(): void {
    const release = this.releaseTurnGate;
    this.releaseTurnGate = null;
    this.turnGate = null;
    release?.();
  }

  private closeSession(): void {
    const session = this.session;
    if (!session || session.closed) {
      this.openTurnGate();
      return;
    }
    session.closed = true;
    this.session = null;
    session.loopPeerSession?.dispose();
    session.input.finish();
    if (!session.abortController.signal.aborted) {
      session.abortController.abort();
    }
    this.openTurnGate();
  }

  private normalizeStreamError(error: unknown): Error {
    if (this.disposed) {
      return createRunnerDisposedError();
    }
    if (error instanceof Error && (error.name === "AbortError" || error.name === "RunnerDisposedError")) {
      return error;
    }
    return error instanceof Error ? error : new Error(String(error));
  }
}
