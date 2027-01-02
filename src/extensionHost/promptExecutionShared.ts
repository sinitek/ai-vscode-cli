import type { OpenCodeSubagentConnection } from "../cli/openCodeSubagentMonitor";
import type { OpenCodeCanonicalModelRole, OpenCodeModelRoleInput } from "../cli/opencodeconfigmodels";
import type { CliName } from "../cli/types";
import type { CodexRuntimeConfigEvidence } from "../config/codexRuntimeConfigIdentity";
import type { LoopTaskRecord } from "../loopTaskStore";
import type { LoopTaskRole } from "../promptRunState";
import type { ChatMessage } from "../webview/types";
import type { PromptRunInput } from "../promptRunTypes";
import type { PreparedLoopMainExecution } from "./promptRunHandoff";

export type ClassicSubtaskRunnerEvidence = "interactive-runner-registered" | "opencode-process-handle";

export type PromptRunExecutionOptions = {
  loopMainDraftSessionId?: string;
  onRunRegistered?: () => void;
  loopPeerMcp?: import("../loopPeerCommunication").LoopPeerMcpLaunch;
  loopPeerPi?: import("../loopPeerCommunication").LoopPeerPiLaunch;
  loopPeerTool?: import("../loopPeerCommunication").LoopPeerToolLaunch;
  onClassicSubtaskRunnerObserved?: (evidence: ClassicSubtaskRunnerEvidence) => void;
  registerQuestionRun?: (runId: string) => void;
  requireOriginalSession?: boolean;
  prepareOriginalSession?: {
    configId: string;
    codexConfigEvidence: CodexRuntimeConfigEvidence;
    isConfigCurrent: () => boolean;
    prepare: () => PreparedLoopMainExecution | Promise<PreparedLoopMainExecution>;
  };
  onOriginalTurnStartRejected?: () => void;
  originalSessionPreparationSignal?: AbortSignal;
  signal?: AbortSignal;
  cwd?: string;
  isolateProjectInstructions?: boolean;
  isAborted?: () => boolean;
};

export function shouldUseClassicLoopProjectInstructions(
  input: Pick<PromptRunInput, "taskRole" | "loopTaskId">,
  task: Pick<LoopTaskRecord, "schedulingMode"> | null,
): boolean {
  return input.taskRole === "subtask"
    && Boolean(input.loopTaskId)
    && task !== null
    && (task.schedulingMode === "classic" || task.schedulingMode === undefined);
}

export type InteractiveTabRun = {
  runId: string;
  tabId: string;
  cli: CliName;
  sessionId: string | null;
  configId?: string | null;
  prompt: string;
  startedAt: number;
  stop: (reason?: string) => void;
  messageTarget: ChatMessage[];
  stopped: boolean;
  terminal?: boolean;
  interactiveMode?: import("../cli/types").InteractiveMode;
  /** Native receipt only. Loop main callers own requirement/history persistence;
   * they must match run/tab/session/task identity before delivery. */
  appendPrompt?: (input: PromptRunInput, messageId: string) => Promise<void>;
  appendPromptReady?: boolean;
  taskRole?: LoopTaskRole;
  loopTaskId?: string;
  loopRound?: number;
  loopSubtaskId?: string;
  loopAttemptId?: string;
};

export type OpenCodeRuntimePreparationInput = {
  configId?: string | null;
  role?: OpenCodeModelRoleInput;
  model?: string | null;
  variant?: string | null;
  requiresSubtaskModel?: boolean;
};

export type OpenCodeRuntimePreparation = {
  configId?: string | null;
  envOverrides: Record<string, string>;
  configContent: string;
  role: OpenCodeCanonicalModelRole;
  mainModel: string;
  subtaskModel: string | null;
  effectiveModel: string;
  mainVariant: string | null;
  subtaskVariant: string | null;
  effectiveVariant: string | null;
  modelFallback: string;
  primaryModel: string;
  smallModel: string | null;
  primaryVariant: string | null;
  smallVariant: string | null;
};

export type PreparedOpenCodeSubagentRuntime = {
  connection: OpenCodeSubagentConnection | null;
  endpointSource: "managed-server" | "configured-attach" | "unavailable";
  error: Error | null;
  dispose: () => void;
  release?: () => Promise<boolean>;
  isOwned?: () => boolean;
  verifyOwnership?: () => Promise<boolean>;
};
