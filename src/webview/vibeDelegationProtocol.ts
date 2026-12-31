import type { CliName } from "../cli/types";
import type {
  VibeCliCapability, VibeDelegationOptions, VibeDelegationTaskControlAction, VibeDelegationTaskControlResult,
} from "../vibeDelegationTypes";

export type VibeDelegationGrantInput = {
  targets: CliName[] | "auto";
  maxCalls: number;
  permission: "read" | "write";
  scope: string;
  revision?: string;
  model?: string;
  thinkingMode?: string;
};

export type VibeDelegationControlAction = VibeDelegationTaskControlAction;

type VibeDelegationControlBinding = {
  tabId: string;
  turnId: string;
  taskId: string;
  requestId: string;
};

export type VibeDelegationControlRequest = VibeDelegationControlBinding & { type: "vibeDelegationControl" } & (
  | { action: "reprompt"; prompt: string }
  | { action: "stop" | "close" }
);

export type VibeDelegationPanelRequest =
  | { type: "vibeDelegationListClis"; tabId: string; requestId: string }
  | { type: "vibeDelegationGetOptions"; tabId: string; requestId: string; cli: CliName; model?: string }
  | { type: "vibeDelegationStatus"; tabId: string; turnId?: string }
  | { type: "vibeDelegationGrant"; tabId: string; turnId: string; proposalId: string; writeScopes?: Readonly<Record<string, readonly string[]>> }
  | { type: "vibeDelegationCancel"; tabId: string; turnId: string; taskId?: string }
  | { type: "vibeDelegationOpenTask"; tabId: string; turnId: string; taskId: string }
  | VibeDelegationControlRequest;

type VibeDelegationError = { code: string; message: string };

export type VibeDelegationControlResult = VibeDelegationControlBinding & {
  type: "vibeDelegationControlResult";
  action: VibeDelegationControlAction;
  error?: VibeDelegationError;
  result?: VibeDelegationTaskControlResult;
};

export type VibeDelegationTaskView = {
  taskId: string;
  cli: CliName;
  prompt: string;
  status: "queued" | "running" | "waiting_user" | "stopping" | "completed" | "failed" | "cancelled" | "unknown";
  childTabId?: string;
  tabClosed?: boolean;
  sessionId?: string;
  effective?: { model?: string | null; thinkingMode?: string | null };
  startedAt?: number;
  finishedAt?: number;
  summary?: string;
  evidence?: string[];
  changes?: string[];
  unresolved?: string[];
  availableControls?: VibeDelegationControlAction[];
  error?: VibeDelegationError;
};

export type VibeDelegationStateMessage = {
  type: "vibeDelegationState";
  tabId: string;
  turnId: string;
  userMessageId?: string;
  sessionId?: string | null;
  sequence?: number;
  recovery?: "restarted";
  grant?: VibeDelegationGrantInput;
  proposal?: {
    id: string;
    grant: VibeDelegationGrantInput;
    tasks: Array<{
      callId: string;
      cli: CliName;
      revision: string;
      prompt: string;
      model?: string;
      thinkingMode?: string;
    }>;
  };
  tasks: VibeDelegationTaskView[];
  revoked: boolean;
  error?: VibeDelegationError;
};

/** Durable, display-only Vibe history anchored to the original parent user message. */
export type VibeDelegationRecoverySnapshot = {
  version: 1;
  workspaceKey: string;
  parentCli: CliName;
  parentSessionId: string;
  userMessageId: string;
  state: Omit<VibeDelegationStateMessage, "grant" | "proposal">;
};

export type VibeDelegationPanelResponse =
  | VibeDelegationStateMessage
  | VibeDelegationControlResult
  | { type: "vibeDelegationClis"; tabId: string; requestId: string; clis?: VibeCliCapability[]; error?: VibeDelegationError }
  | { type: "vibeDelegationOptions"; tabId: string; requestId: string; cli: CliName; options?: VibeDelegationOptions; error?: VibeDelegationError };
