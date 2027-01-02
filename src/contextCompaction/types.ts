import type {
  buildOpenCodeRunFailureMessage,
  buildProcessLabel,
  parseOpenCodeRunOutput,
  runCliStream,
  RunProcess,
} from "../cli/commandRunner";
import type { CliName, InteractiveMode, ThinkingMode } from "../cli/types";
import type { prepareKimiInteractiveLaunch } from "../extensionHost/kimiInteractiveLaunch";
import type { CodexRunSelection } from "../interactive/codexThreadSelection";
import type { InteractiveRunnerManager } from "../interactive/manager";
import type { ChatMessage } from "../webview/types";
import type { GeminiNativeContextCompactionDeps } from "./gemini";

type OpenCodeRuntimeOptions = {
  openCodeVariant?: string | null;
  model?: string | null;
  openCodeSmallModel?: string | null;
  openCodeConfigContent?: string | null;
  envOverrides?: Record<string, string>;
};

export type ContextCompactionOptions = {
  silent?: boolean;
  cli?: CliName;
  tabId?: string | null;
  sessionId?: string | null;
  /** Original execution directory of a completed Pi turn. */
  piExecutionCwd?: string;
  timeoutMs?: number;
  /** Caller already reserved the primary run and still wants compaction to proceed. */
  allowActiveRun?: boolean;
  onStopReady?: (stop: () => void) => void;
  onStarted?: () => void;
};

export type ContextCompactionRunStatus = "end" | "error" | "stopped";

export type ContextCompactionRunnerManager = Pick<
  InteractiveRunnerManager,
  "beginActiveRun" | "endActiveRun" | "getOrCreateCodexRunner" | "getOrCreateClaudeRunner" | "getOrCreateGrokRunner" | "getOrCreateKimiCodeRunner" | "hasKimiCodeRunner" | "getOrCreateZcodeRunner" | "hasZcodeRunner" | "waitForPendingDisposal" | "setRunner"
> & Partial<Pick<InteractiveRunnerManager, "getPiRunner">>;

export type ContextCompactionRunDeps = {
  getCurrentCli: () => CliName;
  getActiveConversationTabId: () => string | null;
  isInteractiveSupported: (cli: CliName) => boolean;
  appendSystemMessageForCli: (cli: CliName, sessionId: string | null, content: string) => void;
  getCurrentSessionId: (cli: CliName) => string | null;
  hasActiveProcessOrInteractiveStop: () => boolean;
  resolveInteractiveSessionForResume: (
    cli: CliName,
    sessionId: string | null,
    tabId: string | null
  ) => Promise<string | null | undefined>;
  resolveWorkspaceCwd: () => string | undefined;
  getActiveConfigIdForCli: (cli: CliName) => string | null;
  getSelectedCliModel: (cli: CliName, configId?: string | null) => string | null;
  readReviewTurnSelection?: (cli: CliName, session: string, configId: string | null) => { model: string; thinkingMode: ThinkingMode } | undefined;
  getEffectiveThinkingMode: (cli: CliName, model: string | null) => ThinkingMode;
  getWorkspaceInteractiveMode: (cli: CliName) => InteractiveMode;
  applyThinkingWorkspaceFiles: (cli: CliName, thinkingMode: ThinkingMode, cwd?: string) => void;
  getEffectiveCliArgs: (cli: CliName, model: string | null) => string[];
  getCliCommand: (cli: CliName) => string;
  resolveClaudeInteractiveEntrypoint: (command: string | undefined) => string | undefined;
  logCliStartup: (payload: {
    cli: CliName;
    cwd?: string;
    command: string;
    args: string[];
    env: Record<string, string>;
    mode: "interactive" | "one-shot";
  }) => void;
  loadSessionMessages: (cli: CliName, sessionId: string) => ChatMessage[];
  createMessageId: () => string;
  beginActiveRunState: (options: {
    runId: string;
    cli: CliName;
    sessionId: string;
    tabId: string | null;
    messageTarget: ChatMessage[];
  }) => void;
  getActiveRunId: () => string | undefined;
  getContextCompactionTabState?: (tabId: string) => {
    cli: CliName;
    sessionId: string | null;
    runId: string | undefined;
    runRevision: object;
  } | undefined;
  setActiveInteractiveStop: (stop: (() => void) | null) => void;
  isActiveInteractiveStop: (stop: () => void) => boolean;
  appendStopMessageToStore: () => void;
  killActiveProcess: () => void;
  sendRunStatus: (
    status: "start" | "end" | "error" | "stopped",
    message?: string,
    options?: { activity?: "contextCompaction" }
  ) => void;
  appendCompletionMessage: (status: ContextCompactionRunStatus) => void;
  persistActiveMessages: () => void;
  clearActiveRun: () => void;
  interactiveRunnerManager: ContextCompactionRunnerManager;
  resolveInteractiveMappedId: (cli: CliName, sessionId: string) => string | null;
  appendSystemMessage: (content: string) => void;
  upsertInteractiveMapping: (
    cli: CliName,
    localSessionId: string,
    mappedSessionId: string,
    options?: { freezePrevious?: string; codexSelection?: CodexRunSelection | null }
  ) => void;
  sendRawStreamDelta: (
    content: unknown,
    options?: { stream?: "stdout" | "stderr" | "event"; appendNewline?: boolean }
  ) => void;
  sendPanelMessage: (message:
    | { type: "taskListUpdate"; items: { text: string; done: boolean }[] }
    | {
      type: "contextTokenUsage";
      tabId?: string;
      tokensInContextWindow: number | null;
      modelContextWindow: number | null;
      contextWindowSource: "zcode-projection" | "kimi-config-window" | "pi-native";
    }
  ) => void;
  updateProcessTitle: (cli: CliName, sessionId: string) => void;
  appendTraceMessage: (content: string) => void;
  prepareKimiInteractiveLaunch?: typeof prepareKimiInteractiveLaunch;
  resolveKimiModelWireForRun?: (model: string | null) => Promise<string>;
  readRuntimeConfigFingerprint?: (cli: CliName, configId: string | null, workingDirectory?: string) => Promise<string>;
  prepareGeminiRunProfile?: GeminiNativeContextCompactionDeps["prepareGeminiRunProfile"];
  prepareOpenCodeRunProfile?: (
    selectedModel: string | null,
    cwd?: string,
    cli?: CliName
  ) => Promise<OpenCodeRuntimeOptions> | OpenCodeRuntimeOptions;
  setActiveProcess: (process: RunProcess | undefined) => void;
  appendAssistantChunk: (chunk: string) => void;
  adoptSessionId: (cli: CliName, sessionId: string, tabId: string | null) => void;
  runCliStream?: typeof runCliStream;
  buildProcessLabel?: typeof buildProcessLabel;
  parseOpenCodeRunOutput?: typeof parseOpenCodeRunOutput;
  buildOpenCodeRunFailureMessage?: typeof buildOpenCodeRunFailureMessage;
};

export type ContextCompactionStrategyCli = Exclude<CliName, "dsh">;

/** Explicit support result for callers that need to distinguish an unimplemented CLI. */
export type ContextCompactionCapability =
  | Readonly<{
      supported: true;
      cli: ContextCompactionStrategyCli;
      strategy: ContextCompactionStrategy;
    }>
  | Readonly<{
      supported: false;
      cli: CliName;
      reason: "not-implemented";
    }>;

export type ContextCompactionPreparedRun = {
  cli: CliName;
  tabId: string | null;
  sessionId: string;
  cwd: string | undefined;
  activeConfigId: string | null;
  selectedModel: string | null;
  thinkingMode: ThinkingMode;
  compactReviewThread: boolean;
  interactiveMode: InteractiveMode;
  args: string[];
  command: string;
  commandForRunner: string;
  claudeEntrypoint: string | undefined;
  messageTarget: ChatMessage[];
};

export type ContextCompactionStrategyHooks = {
  withCompactionTimeout: <T>(operation: Promise<T>) => Promise<T>;
  setStopCurrentTurn: (stop: (() => void) | null) => void;
};

export type ContextCompactionStrategy = {
  readonly cli: ContextCompactionStrategyCli;
  execute: (
    deps: ContextCompactionRunDeps,
    run: ContextCompactionPreparedRun,
    hooks: ContextCompactionStrategyHooks
  ) => Promise<boolean>;
};
