import type { LoopModelSwitchState } from "../loopModelSwitch";
import type { LoopMainActivity } from "../loopConversationPresentation";
import type { LoopPlusStatusSummary } from "../loopPlusStatusSummary";
import type { LoopPlusAcceptancePlan, LoopPlusAcceptancePlanSnapshot } from "../loopPlusAcceptancePlan";

export type LoopGroupChatPanelParticipant = {
  blockingDependencyLabels?: string[];
  id: string;
  /** Stable Loop+ subtask identity when the participant id differs from its subtask id. */
  subtaskId?: string;
  executionAttemptId?: string;
  title: string;
  role: string;
  status: string;
  sessionId?: string | null;
  summary?: string;
  updatedAt?: number;
  lastStartedAt?: number | null;
  executionOutcome?: LoopPlusPanelReviewItem["outcome"];
  resumeTarget?: { round: number; attemptId?: string; sessionToken: string };
};

export type LoopGroupChatPanelActiveSpeaker = {
  kind: "main" | "subtask";
  id: string;
  title: string;
  updatedAt?: number;
};

export type LoopGroupChatPanelRound = {
  key: string;
  kind?: "execution";
  label?: string;
  loopRound: number;
  status: string;
  chatFile?: string;
  activeSpeaker?: LoopGroupChatPanelActiveSpeaker;
  startedAt: number;
  completedAt?: number;
  participants: LoopGroupChatPanelParticipant[];
};

export type LoopPlusPanelExecutionItem = {
  subtaskId: string;
  attemptId: string;
  title: string | null;
  state: "running" | "pending";
  interrupted?: boolean;
  waitingForStorage?: boolean;
  waitingForTab?: boolean;
  /** An execution attempt that continues a failed review. */
  repairing?: boolean;
  blockingDependencyLabels?: string[];
};

export type LoopPlusPanelReviewItem = {
  eventId: string;
  subtaskId: string;
  attemptId: string;
  outcome: "completed" | "failed" | "stopped" | "unconfirmed";
  detail: string | null;
  /** 1-based rework round of this attempt. It does not count as 修复中. */
  repairRound?: number;
  waitingSplit?: true;
};

export type LoopPlusPanelSeenAttempt = {
  acceptanceEventId?: string;
  parallelReviewed?: true;
  splitStatus?: "splitting" | "waiting_split";
  waitingRepair?: true;
  repairDiscarded?: true;
  subtaskId: string;
  attemptId: string;
  requiresAcceptance?: boolean;
  disposition: "open" | "finished" | "reviewed" | "reported" | "closed";
  /** This failed delivery was retired and replaced by individually reviewed work. */
  splitInto?: string[];
  outcome?: "completed" | "failed" | "stopped" | "unconfirmed";
  acceptance?: "passed" | "failed" | "cancelled";
  recordedAcceptance?: "passed" | "failed" | "cancelled";
  acceptanceReason?: string;
  noRepairReason?: string;
  replacesAttemptId?: string;
};

export type LoopPlusPanelActivity =
  | "running"
  | "waiting"
  | "review_pending"
  | "reviewing"
  | "paused"
  | "stopped"
  | "completed"
  | "decomposing"
  | "idle"
  | "invalid";

export type LoopPlusPanelPhase =
  | "idle"
  | "waiting"
  | "review_ready"
  | "reviewing"
  | "stopped"
  | "completed"
  | "invalid";

export type LoopRouteCapabilityHold = { reason: "awaiting_route_change" };

export type LoopPlusPanelProjection = {
  ok: true;
  schedulingMode: "event_driven";
  activity: Exclude<LoopPlusPanelActivity, "invalid">;
  phase: Exclude<LoopPlusPanelPhase, "invalid">;
  wakePending: boolean;
  routeCapabilityHold?: LoopRouteCapabilityHold;
  currentReview: LoopPlusPanelReviewItem | null;
  reviewQueue: LoopPlusPanelReviewItem[];
  activeSplitEventId?: string;
  activeReviewEventIds?: string[];
  parallelReviewProgress?: import("../loopplusclonereview").CloneReviewProgress;
  parallelReviewPhase?: import("../loopplusclonereview").CloneReviewPhase;
  parallelReviewEnabled?: boolean;
  parallelReviewSupported?: true;
  currentReviewCount: number;
  reviewQueueCount: number;
  visibleReviewCount: number;
  running: LoopPlusPanelExecutionItem[];
  pending: LoopPlusPanelExecutionItem[];
  runningCount: number;
  pendingCount: number;
  repairRoundsBySubtask?: Readonly<Record<string, number>>;
  seenAttempts: LoopPlusPanelSeenAttempt[];
} | {
  ok: false;
  schedulingMode: "event_driven";
  activity: "invalid";
  phase: "invalid";
  error: string;
};

export type LoopGroupChatPanelState = {
  peerCommunication?: import("../loopGroupChat").LoopGroupChatPeerCommunication;
  dispatchLimit?: { effective: number; overridden: boolean };
  messageLimit?: number;
  mainModelBusy?: boolean;
  mainActivity?: LoopMainActivity;
  routeCapabilityHold?: LoopRouteCapabilityHold;
  loopPlus?: LoopPlusPanelProjection;
  modelSwitch?: LoopModelSwitchState;
  task: {
    id: string;
    workspaceKey?: string;
    cli: string;
    status: string;
    rootPrompt: string;
    progressPercent?: number;
    userStopSource?: import("../loopTaskStore").LoopTaskUserStopSource;
    taskStoreFile: string;
    mainCommunicationFile: string;
    currentRound: number;
    updatedAt: number;
    canSupplement: boolean;
    canContinue: boolean;
    canStop: boolean;
    canStopMainCompaction?: boolean;
  };
  completionReportMarkdown?: string;
  rounds: LoopGroupChatPanelRound[];
  chatMarkdown: string;
  historyLoading?: boolean;
  parsedHistory?: { source: string; segments: import("../loopGroupChat").LoopGroupChatSegment[] };
  error?: string | null;
  clarification?: import("../orchestratorClarification").OrchestratorClarification | null;
  /** Loop+ 群聊可修改的验收方案模板与当前任务快照。 */
  acceptancePlanReadOnly?: boolean;
  acceptancePlans?: LoopPlusAcceptancePlan[];
  acceptancePlanSelection?: string;
  acceptancePlan?: LoopPlusAcceptancePlanSnapshot | null;
};

export type LoopGroupChatPanelBaseMessage =
  | import("./chatImageHost").ChatImageMessage
  | import("./chatLinkHost").ChatLinkMessage
  | { type: "loopGroupChatChat:uploadFiles"; requestId: string; taskId: string; files: import("./types").UploadFilePayload[] }
  | { type: "loopGroupChatChat:uploadResult"; requestId: string; taskId: string; paths: string[]; error?: string }
  | { type: "loopGroupChatChat:setParallelReviewEnabled"; value: boolean }
  | { type: "loopGroupChatChat:parallelReviewEnabledSettled"; taskId: string; value: boolean }
  | { type: "loopGroupChatChat:setDispatchLimit"; requestId: string; value: number }
  | { type: "loopGroupChatChat:dispatchLimitSettled"; taskId: string; requestId: string; effective: number; overridden: boolean }
  | { type: "loopGroupChatChat:refresh"; continueRequestId?: string }
  | { type: "loopGroupChatChat:openMainConversation" }
  | { type: "loopGroupChatChat:openSubtaskConversation"; subtaskId?: string }
  | { type: "loopGroupChatChat:resumeInterruptedSubtask"; taskId?: string; subtaskId?: string; round?: number; attemptId?: string; sessionToken?: string }
  | { type: "loopGroupChatChat:resumeInterruptedSubtaskSettled"; taskId?: string; subtaskId?: string; round?: number; attemptId?: string; result: "failed" | "accepted" }
  | { type: "loopGroupChatChat:cancelSubtask"; subtaskId?: string }
  | { type: "loopGroupChatChat:domReady"; generation?: number }
  | { type: "loopGroupChatChat:loadingReady" }
  | { type: "loopGroupChatChat:olderMessages"; generation: number; remaining: number }
  | { type: "loopGroupChatChat:copyText"; text: string }
  | { type: "loopGroupChatChat:copyTooLarge" }
  | { type: "loopGroupChatChat:continueTask"; prompt?: string; requestId?: string }
  | { type: "loopGroupChatChat:newTaskContinue" }
  | { type: "loopGroupChatChat:exportLogs" }
  | { type: "loopGroupChatChat:exportLogsSettled"; taskId: string }
  | { type: "loopGroupChatChat:switchModels"; models?: Record<string, string>; thinkingModes?: Record<string, string> }
  | { type: "loopGroupChatChat:supplementTask"; prompt?: string }
  | { type: "loopGroupChatChat:askMainModel"; prompt?: string; requestId?: string }
  | { type: "loopGroupChatChat:abortMainModelQuestion" }
  | { type: "loopGroupChatChat:openAskDialog" }
  | { type: "loopGroupChatChat:closeAskDialog" }
  | { type: "loopGroupChatChat:dismissMainModelAnswer" }
  | { type: "loopGroupChatChat:stopTask" }
  | { type: "loopGroupChatChat:openCommunicationFile"; requestId?: string; path?: string }
  | { type: "loopGroupChatChat:submitClarification"; interactionId?: string; values?: Record<string, unknown> }
  | { type: "loopGroupChatChat:rejectClarification"; interactionId?: string }
  | { type: "saveLoopPlusAcceptancePlan"; planId?: string | null; name?: unknown; checks?: unknown; otherText?: unknown; select?: boolean }
  | { type: "selectLoopPlusAcceptancePlan"; planId?: unknown }
  | { type: "deleteLoopPlusAcceptancePlan"; planId?: unknown }
  | { type: "loopGroupChatChat:updateAcceptancePlan"; plan?: unknown };

export type LoopCommunicationFilePreviewMessage = {
  type: "loopGroupChatChat:communicationFile";
  requestId: string;
  path: string;
  ok: boolean;
  html?: string;
  error?: "invalid" | "forbidden" | "missing" | "unreadable" | "empty" | "too_large";
};

export type LoopGroupChatPanelMessage = LoopGroupChatPanelBaseMessage;
