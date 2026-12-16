import type { CliName, ThinkingMode } from "./cli/types";
import type { OpenCodeCanonicalModelRole } from "./cli/opencodeconfigmodels";
import type { LoopTaskRole } from "./promptRunState";
import type { ConversationExecutionProfile } from "./webview/types";
import type { LoopPlusAcceptancePlanSnapshot } from "./loopPlusAcceptancePlan";

export type LoopPlusFinalAssistantHandoff = {
  runId: string;
  sessionId: string | null;
  taskId: string;
  round: number;
  role: "main";
  attemptId?: string;
  content: string;
};

export type ClassicLoopMainReply = {
  messageId: string;
  sessionId: string | null;
  content: string;
};

export type LoopPlusInteractiveStartupStage = "take-over-target" | "read-config" | "resolve-model"
  | "resolve-session" | "prepare-launch" | "take-over-session" | "register-run" | "run-registered";

export type PromptRunInput = {
  onClassicLoopMainReply?: (reply: ClassicLoopMainReply | null) => void;
  onLoopPlusInteractiveStage?: (stage: LoopPlusInteractiveStartupStage) => void;
  onLoopPlusAssistantReply?: (text: string) => void;
  loopPlusMainAdmission?: { isParentInactive: () => boolean; onRunOpened: () => void };
  loopPlusNativeFinalObserved?: () => void;
  loopPlusNativeSubtaskFinalObserved?: () => void;
  loopPlusFinalAssistantHandoff?: (handoff: LoopPlusFinalAssistantHandoff) => void;
  loopPlusReviewScope?: import("./loopPlusReviewScope").LoopPlusReviewScope;
  loopPlusReviewBinding?: true;
  loopPlusReviewCreation?: Promise<void>;
  loopPlusMainRuntime?: {
    onUnexpectedExit: (nativeSessionId: string) => void;
    recovery?: {
      target: PromptRunTarget;
      nativeSessionId: string;
      canSend: () => boolean;
    };
  };
  displayPrompt: string;
  modelPrompt: string;
  contextTags: string[];
  preloadedUserMessageId?: string;
  executionModel?: string | null;
  executionProfile?: ConversationExecutionProfile;
  model?: string;
  loopMainModel?: string;
  loopSubtaskModel?: string;
  loopSubtaskCli?: CliName;
  loopSubtaskConfigId?: string;
  loopMainThinkingMode?: ThinkingMode;
  loopSubtaskThinkingMode?: ThinkingMode;
  loopSubtaskFrontendCli?: CliName;
  loopSubtaskFrontendConfigId?: string;
  loopSubtaskFrontendModel?: string;
  loopSubtaskFrontendThinkingMode?: ThinkingMode;
  loopSubtaskFullstackCli?: CliName;
  loopSubtaskFullstackConfigId?: string;
  loopSubtaskFullstackModel?: string;
  loopSubtaskFullstackThinkingMode?: ThinkingMode;
  loopSubtaskMode?: import("./loopPlusSubtaskMode").LoopSubtaskMode;
  loopMainModelFallback?: string;
  loopSubtaskModelFallback?: string;
  loopContinuePrompt?: string;
  loopPlusAcceptancePlan?: LoopPlusAcceptancePlanSnapshot;
  imagePaths?: string[];
  taskRole?: LoopTaskRole;
  loopTaskId?: string;
  loopAsk?: boolean;
  loopRound?: number;
  loopSubtaskId?: string;
  loopAttemptId?: string;
  executionCwd?: string;
  grokLoopExecutionRootId?: string;
  grokLoopExecutionCwd?: string;
  grokLoopResumeSessionId?: string | null;
  grokLoopRecoveredLegacySessionId?: string;
  grokLoopLegacySessionFallbackFromSessionId?: string;
  isolateProjectInstructions?: boolean;
  skipLongTermMemoryPersist?: boolean;
  thinkingModeOverride?: ThinkingMode;
  throwOnError?: boolean;
  cliCommandRepairAttempted?: boolean;
};

export type PromptRunTarget = {
  tabId: string;
  cli: CliName;
  sessionId: string | null;
};

export type ResolvedOpenCodeRoleModels = {
  main: string | null;
  subtask: string | null;
  fallback: Partial<Record<OpenCodeCanonicalModelRole, string>>;
};
