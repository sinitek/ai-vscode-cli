import * as fs from "fs";
import * as path from "path";
import { InteractiveMode, ThinkingMode } from "../cli/types";
import {
  classifyCodexAgentMessagePhase,
  extractCodexCollabToolFailure,
  extractCodexItemTraceCandidate,
  extractCodexSubagentLifecycleUpdates,
  isCodexFinalAnswerAgentMessage,
  type CodexAgentMessagePhase,
  type CodexCollabToolFailure,
  type CodexItemTraceEventType,
  type CodexSubagentUpdate,
} from "./codexAppServerEvents";
import {
  extractCodexAgentMessageText,
  codexAssistantItemIdentity,
  extractDelta,
  extractItemErrorMessage,
  extractReasoningText,
  normalizeTodoListItems,
  toExecLikeItem,
} from "./codexAppServerProtocol";
import { sanitizeCodexReasoningContent } from "../codexReasoningContent";
import { FINAL_ANSWER_TEXT_MARKER } from "../finalAnswerProtocol";
import { buildHiddenRetryErrorTraceContent } from "../hiddenRetry";
import { detectCodexRateLimitErrorMessage } from "./codexErrorClassifier";

export type CodexThreadOptions = {
  workingDirectory?: string;
  skipGitRepoCheck?: boolean;
  modelProvider?: string;
  modelReasoningEffort?: string;
  model?: string;
  approvalPolicy?: string;
  sandboxMode?: string;
  additionalDirectories?: string[];
  webSearchEnabled?: boolean;
  webSearchMode?: string;
  networkAccessEnabled?: boolean;
};

export type CodexAppServerArgsOptions = {
  requestUserInputEnabled?: boolean;
  immediateThreadUnload?: boolean;
};

export type CodexAppServerInitializeOptions = {
  requestUserInputEnabled?: boolean;
};

export type CodexRuntimeTraceKind = "thinking" | "normal" | "error";

export type CodexRuntimeTraceMeta = {
  merge?: boolean;
};

export type CodexAssistantDeltaMeta = {
  codexFinalAnswer?: boolean;
  assistantItemId?: string;
  assistantItemIdentity?: string;
  assistantItemSnapshot?: boolean;
  kind?: "thinking";
  reasoningItemId?: string;
};

export type CodexAssistantMessageRef = {
  id: string;
  role: string;
  kind?: string;
};

export function resolveCodexAssistantMessageContinuation(input: {
  messages: readonly CodexAssistantMessageRef[];
  activeMessageId?: string;
  activeThinkingMessageId?: string;
  activeThinkingItemId?: string;
  kind?: "thinking" | "normal";
  reasoningItemId?: string;
  forceNew?: boolean;
}): {
  reuseMessageId?: string;
  thinkingMessageId?: string;
  thinkingItemId?: string;
} {
  const kind = input.kind === "thinking" ? "thinking" : "normal";
  const reasoningItemId = String(input.reasoningItemId || "").trim();
  const thinkingItemId = String(input.activeThinkingItemId || "").trim();
  const thinkingMessageId = String(input.activeThinkingMessageId || "").trim();
  const preservedThinking = {
    ...(thinkingMessageId ? { thinkingMessageId } : {}),
    ...(thinkingItemId ? { thinkingItemId } : {}),
  };
  if (input.forceNew === true) {
    if (kind !== "thinking") {
      return preservedThinking;
    }
    return reasoningItemId ? { thinkingItemId: reasoningItemId } : {};
  }
  if (kind === "thinking" && reasoningItemId && reasoningItemId === thinkingItemId && thinkingMessageId) {
    const existing = input.messages.find((message) => (
      message.id === thinkingMessageId
      && message.role === "assistant"
      && message.kind === "thinking"
    ));
    if (existing) {
      return {
        reuseMessageId: existing.id,
        thinkingMessageId: existing.id,
        thinkingItemId: reasoningItemId,
      };
    }
  }
  const last = input.messages[input.messages.length - 1];
  const lastKind = last?.kind === "thinking" ? "thinking" : "normal";
  if (
    input.activeMessageId
    && last
    && last.role === "assistant"
    && last.id === input.activeMessageId
    && lastKind === kind
  ) {
    if (kind !== "thinking") {
      return { reuseMessageId: last.id, ...preservedThinking };
    }
    const nextItemId = reasoningItemId || thinkingItemId;
    return {
      reuseMessageId: last.id,
      thinkingMessageId: last.id,
      ...(nextItemId ? { thinkingItemId: nextItemId } : {}),
    };
  }
  if (kind !== "thinking") {
    return preservedThinking;
  }
  return reasoningItemId ? { thinkingItemId: reasoningItemId } : {};
}

export function separateCodexReasoningItemDelta(input: {
  previousContent: string;
  previousReasoningItemId?: string;
  nextReasoningItemId?: string;
  delta: string;
}): string {
  const previousReasoningItemId = String(input.previousReasoningItemId || "").trim();
  const nextReasoningItemId = String(input.nextReasoningItemId || "").trim();
  if (
    !input.delta
    || !input.previousContent.trim()
    || !previousReasoningItemId
    || !nextReasoningItemId
    || previousReasoningItemId === nextReasoningItemId
    || input.previousContent.endsWith("\n")
    || /^\r?\n/u.test(input.delta)
  ) {
    return input.delta;
  }
  return `\n\n${input.delta}`;
}

export type CodexReasoningBufferState = {
  raw: string;
  emitted: string;
  closed: boolean;
};

export type CodexRuntimeItemEventHandlers = {
  onAssistantDelta: (chunk: string, meta?: CodexAssistantDeltaMeta) => void;
  onTrace: (content: string, kind?: CodexRuntimeTraceKind, meta?: CodexRuntimeTraceMeta) => void;
  onTaskListUpdate: (items: { text: string; done: boolean }[]) => void;
  onSubagentUpdate?: (update: CodexSubagentUpdate) => void;
  onPrimaryAgentMessageCompleted?: (phase: unknown) => void;
  onPrimaryToolActivity?: () => void;
};

export type CodexTurnAssistantObserver = {
  emit: CodexRuntimeItemEventHandlers["onAssistantDelta"];
  observeAgentMessagePhase: (phase: unknown) => void;
  observeToolActivity: () => void;
  promoteUnspecifiedFinalOnCompletedTurn: () => boolean;
};

const CODEX_PRIMARY_TOOL_ITEM_TYPES = new Set([
  "command_execution",
  "mcp_tool_call",
  "web_search",
  "file_change",
  "dynamic_tool_call",
  "collab_agent_tool_call",
]);

export function isCodexPrimaryToolItemType(itemType: string): boolean {
  return CODEX_PRIMARY_TOOL_ITEM_TYPES.has(itemType);
}

export function isCodexRetryProgressTraceKind(kind?: CodexRuntimeTraceKind): boolean {
  return kind !== "thinking" && kind !== "error";
}

export function emitCodexVisibleErrorTrace(
  onTrace: CodexRuntimeItemEventHandlers["onTrace"],
  message: string,
): void {
  const normalized = String(message || "").trim();
  if (!normalized) {
    return;
  }
  onTrace(buildHiddenRetryErrorTraceContent(normalized), "error", { merge: false });
}

export function createCodexTurnAssistantObserver(
  onAssistantDelta: CodexRuntimeItemEventHandlers["onAssistantDelta"]
): CodexTurnAssistantObserver {
  let observedNonEmptyText = false;
  let observedFinalAnswer = false;
  let lastPhase: CodexAgentMessagePhase | null = null;
  let toolActivityAfterLastAgentMessage = false;
  let lastAssistantItemId: string | undefined;
  let lastAssistantItemIdentity: string | undefined;

  const emit: CodexRuntimeItemEventHandlers["onAssistantDelta"] = (chunk, meta) => {
    if (meta?.kind === "thinking") {
      onAssistantDelta(chunk, meta);
      return;
    }
    if (chunk.trim()) {
      observedNonEmptyText = true;
    }
    lastAssistantItemId = meta?.assistantItemId;
    lastAssistantItemIdentity = meta?.assistantItemIdentity;
    if (meta?.codexFinalAnswer === true) {
      observedFinalAnswer = true;
      lastPhase = "final_answer";
      toolActivityAfterLastAgentMessage = false;
    }
    onAssistantDelta(chunk, meta);
  };

  return {
    emit,
    observeAgentMessagePhase: (phase) => {
      const classified = classifyCodexAgentMessagePhase(phase);
      if (!classified) {
        return;
      }
      lastPhase = classified;
      toolActivityAfterLastAgentMessage = false;
    },
    observeToolActivity: () => {
      if (lastPhase !== null) {
        toolActivityAfterLastAgentMessage = true;
      }
    },
    promoteUnspecifiedFinalOnCompletedTurn: () => {
      if (
        observedFinalAnswer
        || !observedNonEmptyText
        || lastPhase !== "unspecified"
        || toolActivityAfterLastAgentMessage
      ) {
        return false;
      }
      observedFinalAnswer = true;
      onAssistantDelta("", {
        codexFinalAnswer: true,
        ...(lastAssistantItemId ? { assistantItemId: lastAssistantItemId } : {}),
        ...(lastAssistantItemIdentity ? { assistantItemIdentity: lastAssistantItemIdentity } : {}),
      });
      return true;
    },
  };
}

export function createCodexAbortError(): Error {
  const error = new Error("Codex run aborted");
  error.name = "AbortError";
  return error;
}

export function createCodexRunnerDisposedError(message: string): Error {
  const error = new Error(message) as Error & { code?: string };
  error.name = "RunnerDisposedError";
  error.code = "RUNNER_DISPOSED";
  return error;
}

const CODEX_APP_SERVER_CLIENT_NAME = "codex";
const CODEX_APP_SERVER_CLIENT_TITLE = "Codex";
const CODEX_APP_SERVER_CLIENT_VERSION_FALLBACK = "0.0.0";
const CODEX_PACKAGE_NAME_PREFIX = "@openai/codex";
const CODEX_PACKAGE_VERSION_SEARCH_DEPTH = 8;
const CODEX_AGENT_JOB_MAX_RUNTIME_SECONDS = 24 * 60 * 60;

export function pickArgValue(args: string[], keys: string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (keys.includes(arg) && index + 1 < args.length) {
      return args[index + 1] ?? null;
    }
  }
  return null;
}

export function hasFlag(args: string[], keys: string[]): boolean {
  return args.some((arg) => keys.includes(arg));
}

export function collectArgValues(args: string[], keys: string[]): string[] {
  const values: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (keys.includes(args[index]) && index + 1 < args.length) {
      values.push(args[index + 1]);
      index += 1;
    }
  }
  return values;
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

export function resolveCodexPackageVersionFromCommand(commandPath: string): string | null {
  const normalizedCommandPath = String(commandPath || "").trim();
  if (!normalizedCommandPath) {
    return null;
  }

  const candidatePaths = new Set<string>([normalizedCommandPath]);
  try {
    candidatePaths.add(fs.realpathSync(normalizedCommandPath));
  } catch {
    // keep scanning from the original path when realpath is unavailable
  }

  for (const candidatePath of candidatePaths) {
    let currentDir = path.dirname(candidatePath);
    for (let depth = 0; depth < CODEX_PACKAGE_VERSION_SEARCH_DEPTH; depth += 1) {
      const packageJsonPath = path.join(currentDir, "package.json");
      const packageJson = readJsonObject(packageJsonPath);
      const packageName = typeof packageJson?.name === "string" ? packageJson.name.trim() : "";
      const packageVersion = typeof packageJson?.version === "string" ? packageJson.version.trim() : "";
      if (packageName.startsWith(CODEX_PACKAGE_NAME_PREFIX) && packageVersion) {
        return packageVersion;
      }
      const parentDir = path.dirname(currentDir);
      if (parentDir === currentDir) {
        break;
      }
      currentDir = parentDir;
    }
  }

  return null;
}

export function buildCodexAppServerClientInfo(commandPath: string): {
  name: string;
  title: string;
  version: string;
} {
  return {
    name: CODEX_APP_SERVER_CLIENT_NAME,
    title: CODEX_APP_SERVER_CLIENT_TITLE,
    version: resolveCodexPackageVersionFromCommand(commandPath) ?? CODEX_APP_SERVER_CLIENT_VERSION_FALLBACK,
  };
}

export function mapCodexReasoningEffort(mode: ThinkingMode): string {
  if (mode === "max") {
    return "max";
  }
  if (mode === "xhigh") {
    return "xhigh";
  }
  if (mode === "ultra") {
    return "ultra";
  }
  if (mode === "high") {
    return "high";
  }
  if (mode === "medium") {
    return "medium";
  }
  if (mode === "low" || mode === "off" || mode === "on") {
    return "low";
  }
  return "medium";
}

export function buildCodexThreadOptions(
  args: string[],
  cwd: string | undefined,
  thinkingMode: ThinkingMode,
  interactiveMode: InteractiveMode,
  modelOverride?: string | null
): CodexThreadOptions {
  const options: CodexThreadOptions = {
    workingDirectory: cwd,
    skipGitRepoCheck: true,
    modelReasoningEffort: mapCodexReasoningEffort(thinkingMode),
  };

  const model = typeof modelOverride === "string" && modelOverride.trim()
    ? modelOverride.trim()
    : pickArgValue(args, ["--model", "-m"]);
  if (model) {
    options.model = model;
  }

  if (hasFlag(args, ["--dangerously-bypass-approvals-and-sandbox"])) {
    options.approvalPolicy = "never";
    options.sandboxMode = "danger-full-access";
  } else {
    const approval = pickArgValue(args, ["--ask-for-approval", "-a"]);
    if (approval) {
      options.approvalPolicy = approval;
    }
    const sandbox = pickArgValue(args, ["--sandbox", "-s"]);
    if (sandbox) {
      options.sandboxMode = sandbox;
    }
  }

  const additionalDirectories = collectArgValues(args, ["--add-dir"])
    .map((item) => item.trim())
    .filter(Boolean);
  if (additionalDirectories.length) {
    options.additionalDirectories = additionalDirectories;
  }

  const enableWebSearch = args.some(
    (arg, index) => arg === "--search"
      || (arg === "--enable" && args[index + 1] === "web_search_request")
  );
  if (enableWebSearch) {
    options.webSearchEnabled = true;
    options.webSearchMode = "live";
    options.networkAccessEnabled = true;
  }

  if (interactiveMode === "plan") {
    options.sandboxMode = "read-only";
    options.approvalPolicy = "untrusted";
  }

  return options;
}

export function buildCodexAppServerArgs(
  configOverrides: string[] = [],
  options: CodexAppServerArgsOptions = {}
): string[] {
  const args = [
    "app-server",
    ...(options.requestUserInputEnabled === true ? ["--enable", "default_mode_request_user_input"] : []),
    ...configOverrides.flatMap((override) => ["-c", override]),
    ...(options.immediateThreadUnload === true ? ["-c", "thread_unload_delay_secs=0"] : []),
    "--listen",
    "stdio://",
  ];
  return args;
}

export function buildCodexTurnInput(prompt: string, imagePaths: string[]): unknown[] {
  const inputs: unknown[] = [{ type: "text", text: prompt, text_elements: [] }];
  imagePaths.forEach((imagePath) => {
    if (imagePath.trim()) {
      inputs.push({ type: "localImage", path: imagePath.trim() });
    }
  });
  return inputs;
}

export function buildCodexAppServerConfig(options: CodexThreadOptions): Record<string, unknown> {
  const config: Record<string, unknown> = {
    agents: {
      job_max_runtime_seconds: CODEX_AGENT_JOB_MAX_RUNTIME_SECONDS,
    },
    model_reasoning_summary: "detailed",
  };
  if (typeof options.webSearchMode === "string" && options.webSearchMode) {
    config.web_search = options.webSearchMode;
  } else if (options.webSearchEnabled === true) {
    config.web_search = "live";
  } else if (options.webSearchEnabled === false) {
    config.web_search = "disabled";
  }
  return config;
}

export function buildCodexAppServerSandboxMode(sandboxMode?: string): string {
  const normalized = String(sandboxMode || "").trim();
  if (["read-only", "workspace-write", "danger-full-access"].includes(normalized)) {
    return normalized;
  }
  return "workspace-write";
}

export function buildCodexAppServerSandboxPolicy(options: CodexThreadOptions): Record<string, unknown> {
  const sandboxMode = buildCodexAppServerSandboxMode(options.sandboxMode);
  const networkAccess = options.networkAccessEnabled === true;

  if (sandboxMode === "danger-full-access") {
    return { type: "dangerFullAccess" };
  }

  if (sandboxMode === "read-only") {
    return {
      type: "readOnly",
      access: { type: "fullAccess" },
      networkAccess,
    };
  }

  const writableRoots = Array.from(
    new Set(
      [options.workingDirectory, ...(options.additionalDirectories ?? [])]
        .map((item) => String(item || "").trim())
        .filter(Boolean)
    )
  );

  return {
    type: "workspaceWrite",
    writableRoots,
    readOnlyAccess: { type: "fullAccess" },
    networkAccess,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };
}

export function buildCodexAppServerInitializeParams(
  commandPath: string,
  options: CodexAppServerInitializeOptions = {}
): Record<string, unknown> {
  return {
    clientInfo: buildCodexAppServerClientInfo(commandPath),
    capabilities: {
      experimentalApi: options.requestUserInputEnabled === true,
      requestAttestation: false,
      optOutNotificationMethods: [],
    },
  };
}

export function buildCodexThreadParams(options: CodexThreadOptions): Record<string, unknown> {
  const params: Record<string, unknown> = {
    cwd: options.workingDirectory,
    sandbox: buildCodexAppServerSandboxMode(options.sandboxMode),
    config: buildCodexAppServerConfig(options),
    experimentalRawEvents: false,
  };
  if (options.model) {
    params.model = options.model;
  }
  if (options.modelProvider) {
    params.modelProvider = options.modelProvider;
  }
  if (options.approvalPolicy) {
    params.approvalPolicy = options.approvalPolicy;
  }
  return params;
}

export function buildCodexTurnStartParams(
  threadId: string | null,
  prompt: string,
  imagePaths: string[],
  options: CodexThreadOptions
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    threadId,
    input: buildCodexTurnInput(prompt, imagePaths),
    cwd: options.workingDirectory,
    sandboxPolicy: buildCodexAppServerSandboxPolicy(options),
  };
  if (options.model) {
    params.model = options.model;
  }
  if (options.modelReasoningEffort) {
    params.effort = options.modelReasoningEffort;
  }
  if (options.approvalPolicy) {
    params.approvalPolicy = options.approvalPolicy;
  }
  return params;
}

export function emitCodexTodoListUpdate(
  items: unknown[],
  onTaskListUpdate: (items: { text: string; done: boolean }[]) => void
): void {
  const normalizedItems = normalizeTodoListItems(items);
  if (normalizedItems.length) {
    onTaskListUpdate(normalizedItems);
  }
}

export function shouldEmitItemTraceCandidate(
  emittedTraceContents: Map<string, string>,
  itemType: string,
  itemId: string,
  content: string
): boolean {
  const normalizedType = itemType.trim();
  const normalizedId = itemId.trim();
  const normalizedContent = content.trim();
  if (!normalizedContent) {
    return false;
  }
  if (!normalizedType || !normalizedId) {
    return true;
  }
  const dedupKey = `${normalizedType}:${normalizedId}`;
  const previousContent = emittedTraceContents.get(dedupKey);
  if (previousContent === normalizedContent) {
    return false;
  }
  emittedTraceContents.set(dedupKey, normalizedContent);
  return true;
}

function formatFileChangeTrace(item: Record<string, unknown>): string {
  const status = typeof item.status === "string" ? item.status : "";
  const changes = Array.isArray(item.changes) ? item.changes : [];
  const lines = changes
    .map((change) => {
      const record = change && typeof change === "object"
        ? change as Record<string, unknown>
        : {};
      const changePath = typeof record.path === "string" ? record.path : "";
      const changeKind = typeof record.kind === "string" ? record.kind : "update";
      return changePath ? `${changeKind}: ${changePath}` : "";
    })
    .filter(Boolean);
  return ["file update", status ? `status: ${status}` : "", ...lines].filter(Boolean).join("\n");
}

function emitTraceCandidate(
  rawItem: Record<string, unknown>,
  eventType: CodexItemTraceEventType,
  expectedItemType: string,
  emittedTraceContents: Map<string, string>,
  onTrace: CodexRuntimeItemEventHandlers["onTrace"]
): void {
  const traceCandidate = extractCodexItemTraceCandidate(rawItem, eventType);
  if (!traceCandidate || traceCandidate.itemType !== expectedItemType) {
    return;
  }
  if (!shouldEmitItemTraceCandidate(
    emittedTraceContents,
    traceCandidate.itemType,
    traceCandidate.itemId,
    traceCandidate.content
  )) {
    return;
  }
  onTrace(traceCandidate.content, "normal", { merge: false });
}


export function createCodexReasoningBufferState(): CodexReasoningBufferState {
  return { raw: "", emitted: "", closed: false };
}

export function reasoningBufferKey(
  itemId: string,
  threadId?: string,
  primaryThreadId?: string,
): string {
  const normalizedItemId = String(itemId || "").trim();
  if (!normalizedItemId) {
    return "";
  }
  const normalizedThreadId = String(threadId || "").trim();
  const normalizedPrimaryThreadId = String(primaryThreadId || "").trim();
  if (
    normalizedThreadId
    && normalizedPrimaryThreadId
    && normalizedThreadId !== normalizedPrimaryThreadId
  ) {
    return `${normalizedThreadId}:${normalizedItemId}`;
  }
  return normalizedItemId;
}

function resolveCodexReasoningRaw(streamed: string, completed: string): string {
  if (!streamed) {
    return completed;
  }
  if (!completed) {
    return streamed;
  }
  if (completed.startsWith(streamed) || streamed.startsWith(completed)) {
    return streamed.length >= completed.length ? streamed : completed;
  }
  return streamed;
}

export function applyCodexReasoningDelta(
  state: CodexReasoningBufferState | undefined,
  chunk: string,
  options: { partBreak?: boolean } = {},
): { state: CodexReasoningBufferState; delta: string } {
  const next: CodexReasoningBufferState = state
    ? { ...state }
    : createCodexReasoningBufferState();
  if (next.closed) {
    return { state: next, delta: "" };
  }
  if (options.partBreak === true && next.raw && !next.raw.endsWith("\n")) {
    next.raw += "\n";
  }
  if (chunk) {
    next.raw += chunk;
  }
  if (next.raw.includes(FINAL_ANSWER_TEXT_MARKER)) {
    next.closed = true;
  }
  const sanitized = sanitizeCodexReasoningContent(next.raw);
  if (!sanitized.trim()) {
    return { state: next, delta: "" };
  }
  if (sanitized.startsWith(next.emitted)) {
    const delta = sanitized.slice(next.emitted.length);
    next.emitted = sanitized;
    return { state: next, delta };
  }
  if (next.emitted.startsWith(sanitized)) {
    return { state: next, delta: "" };
  }
  return { state: next, delta: "" };
}

export function commitCodexReasoningSnapshot(
  state: CodexReasoningBufferState | undefined,
  completedText: string,
): { state: CodexReasoningBufferState; delta: string } {
  if (state?.closed) {
    return { state, delta: "" };
  }
  const resolvedRaw = resolveCodexReasoningRaw(state?.raw ?? "", completedText);
  return applyCodexReasoningDelta(
    {
      raw: resolvedRaw,
      emitted: state?.emitted ?? "",
      closed: false,
    },
    "",
  );
}

export function handleCodexReasoningNotification(options: {
  method: string;
  params: Record<string, unknown>;
  primaryThreadId?: string;
  reasoningBuffers: Map<string, CodexReasoningBufferState>;
  handlers: CodexRuntimeItemEventHandlers;
}): void {
  const method = String(options.method || "").trim();
  const params = options.params;
  const eventThreadId = String(params.threadId || "").trim();
  const itemId = String(params.itemId || "").trim();
  const bufferKey = reasoningBufferKey(itemId, eventThreadId, options.primaryThreadId);
  if (!bufferKey) {
    return;
  }
  if (
    eventThreadId
    && options.primaryThreadId
    && eventThreadId !== String(options.primaryThreadId || "").trim()
  ) {
    return;
  }
  const partBreak = method === "item/reasoning/summaryPartAdded";
  const deltaText = partBreak ? "" : String(params.delta || "");
  if (!partBreak && !deltaText) {
    return;
  }
  const applied = applyCodexReasoningDelta(
    options.reasoningBuffers.get(bufferKey),
    deltaText,
    { partBreak },
  );
  options.reasoningBuffers.set(bufferKey, applied.state);
  if (applied.delta) {
    options.handlers.onAssistantDelta(applied.delta, {
      kind: "thinking",
      reasoningItemId: bufferKey,
    });
  }
}

export function handleCodexItemEvent(options: {
  eventType: CodexItemTraceEventType;
  rawItem: unknown;
  threadId?: string;
  primaryThreadId?: string;
  turnId?: string;
  assistantBuffers: Map<string, string>;
  completedAssistantItems?: Set<string>;
  reasoningBuffers?: Map<string, CodexReasoningBufferState>;
  emittedTraceContents: Map<string, string>;
  handlers: CodexRuntimeItemEventHandlers;
  onVisibleError: (message: string) => void;
  formatCollabToolFailure: (failure: CodexCollabToolFailure) => string;
}): void {
  const {
    eventType,
    rawItem,
    threadId,
    primaryThreadId,
    turnId,
    assistantBuffers,
    completedAssistantItems,
    reasoningBuffers,
    emittedTraceContents,
    handlers,
    onVisibleError,
    formatCollabToolFailure,
  } = options;
  const item = toExecLikeItem(rawItem);
  const itemType = String(item.type || "").trim();
  const normalizedThreadId = String(threadId || "").trim();
  const normalizedPrimaryThreadId = String(primaryThreadId || "").trim();
  const isSubagentThread = Boolean(
    normalizedThreadId
    && normalizedPrimaryThreadId
    && normalizedThreadId !== normalizedPrimaryThreadId
  );

  extractCodexSubagentLifecycleUpdates(item).forEach((update) => {
    handlers.onSubagentUpdate?.(update);
  });

  if (isSubagentThread) {
    const itemId = String(item.id || "").trim();
    const bufferKey = itemId ? `${normalizedThreadId}:${itemId}` : "";
    if (itemType === "agent_message" && eventType === "item.completed") {
      const nextText = extractCodexAgentMessageText(item);
      const previousText = bufferKey ? (assistantBuffers.get(bufferKey) ?? "") : "";
      const itemIdentity = codexAssistantItemIdentity(normalizedThreadId, turnId, itemId);
      if (itemIdentity && completedAssistantItems?.has(itemIdentity)) return;
      const delta = extractDelta(previousText, nextText);
      handlers.onSubagentUpdate?.({
        threadId: normalizedThreadId,
        status: "running",
        ...(delta ? { delta } : {}),
      });
      if (itemIdentity) completedAssistantItems?.add(itemIdentity);
      if (bufferKey) {
        assistantBuffers.delete(bufferKey);
      }
      return;
    }
    if (itemType === "error") {
      const message = typeof item.message === "string"
        ? item.message.trim()
        : extractItemErrorMessage(item);
      handlers.onSubagentUpdate?.({
        threadId: normalizedThreadId,
        status: "failed",
        ...(message ? { error: message } : {}),
      });
      return;
    }
    handlers.onSubagentUpdate?.({ threadId: normalizedThreadId, status: "running" });
    return;
  }

  if (itemType === "agent_message") {
    if (eventType === "item.completed") {
      const itemId = String(item.id || "").trim();
      const nextText = extractCodexAgentMessageText(item);
      const itemIdentity = codexAssistantItemIdentity(normalizedThreadId || primaryThreadId, turnId, itemId);
      if (itemIdentity && completedAssistantItems?.has(itemIdentity)) return;
      const previousText = itemIdentity
        ? (assistantBuffers.get(itemIdentity) ?? "")
        : itemId ? (assistantBuffers.get(itemId) ?? "") : "";
      const codexFinalAnswer = isCodexFinalAnswerAgentMessage(item);
      const shouldEmitSnapshot = itemId
        ? Boolean((nextText || previousText) && nextText !== previousText)
        : Boolean(nextText);
      if (shouldEmitSnapshot) {
        handlers.onAssistantDelta(nextText, {
          ...(itemId ? { assistantItemId: itemId } : {}),
          ...(itemIdentity ? { assistantItemIdentity: itemIdentity } : {}),
          assistantItemSnapshot: true,
          ...(codexFinalAnswer ? { codexFinalAnswer: true } : {}),
        });
      } else if (codexFinalAnswer && itemId && previousText.trim()) {
        handlers.onAssistantDelta("", {
          assistantItemId: itemId,
          ...(itemIdentity ? { assistantItemIdentity: itemIdentity } : {}),
          codexFinalAnswer: true,
        });
      }
      if (itemIdentity) completedAssistantItems?.add(itemIdentity);
      handlers.onPrimaryAgentMessageCompleted?.(item.phase ?? null);
      if (itemId) {
        assistantBuffers.set(itemId, nextText);
      }
      if (itemIdentity) {
        assistantBuffers.set(itemIdentity, nextText);
      }
    }
    return;
  }

  if (eventType === "item.completed" && isCodexPrimaryToolItemType(itemType)) {
    handlers.onPrimaryToolActivity?.();
  }

  if (itemType === "todo_list") {
    emitCodexTodoListUpdate(Array.isArray(item.items) ? item.items : [], handlers.onTaskListUpdate);
    return;
  }

  if (itemType === "reasoning") {
    const itemId = String(item.id || "").trim();
    const bufferKey = reasoningBufferKey(itemId, normalizedThreadId, normalizedPrimaryThreadId);
    const completedText = extractReasoningText(item);
    const applied = commitCodexReasoningSnapshot(
      bufferKey ? reasoningBuffers?.get(bufferKey) : undefined,
      completedText,
    );
    if (bufferKey && reasoningBuffers) {
      reasoningBuffers.delete(bufferKey);
    }
    if (applied.delta) {
      handlers.onAssistantDelta(applied.delta, {
        kind: "thinking",
        reasoningItemId: bufferKey,
      });
    }
    return;
  }

  if (itemType === "command_execution" || itemType === "mcp_tool_call" || itemType === "web_search") {
    emitTraceCandidate(item, eventType, itemType, emittedTraceContents, handlers.onTrace);
    return;
  }

  if (itemType === "file_change") {
    if (eventType === "item.completed") {
      handlers.onTrace(formatFileChangeTrace(item));
    }
    return;
  }

  if (itemType === "dynamic_tool_call") {
    if (eventType !== "item.completed") {
      return;
    }
    const tool = typeof item.tool === "string" ? item.tool.trim() : "";
    const status = typeof item.status === "string" ? item.status.trim() : "";
    handlers.onTrace(["tool", tool, status ? `status: ${status}` : ""].filter(Boolean).join("\n"));
    return;
  }

  if (itemType === "collab_agent_tool_call") {
    if (eventType !== "item.completed") {
      return;
    }
    const tool = typeof item.tool === "string" ? item.tool.trim() : "subtask";
    const status = typeof item.status === "string" ? item.status.trim() : "";
    handlers.onTrace(["subtask", tool, status ? `status: ${status}` : ""].filter(Boolean).join("\n"));
    const failure = extractCodexCollabToolFailure(item);
    if (failure) {
      onVisibleError(formatCollabToolFailure(failure));
    }
    return;
  }

  if (itemType === "error") {
    const message = typeof item.message === "string"
      ? item.message.trim()
      : extractItemErrorMessage(item);
    const rateLimitMessage = detectCodexRateLimitErrorMessage(item) ?? detectCodexRateLimitErrorMessage(message);
    if (rateLimitMessage) {
      onVisibleError(rateLimitMessage);
      return;
    }
    if (message) {
      onVisibleError(message);
    }
  }
}
