import type { OpenCodeTaskListItem } from "../cli/openCodeTaskList";
import type { CliCapabilityResult, CliName, InteractiveMode, ThinkingMode } from "../cli/types";
import type { I18nKey } from "../i18n";
import type { CodexStreamHandlers } from "../interactive/codexRunner";
import type { CodexRunSelection } from "../interactive/codexThreadSelection";
import type { InteractiveRunnerManager } from "../interactive/manager";
import type { PiInteractiveRunner } from "../interactive/piRunner";
import type { SubagentProgressUpdate } from "../subagentProgress";
import type { TraceMessageKind } from "../traceDisplay";
import type { ChatMessage } from "../webview/types";
import type { InteractiveTabRun } from "./promptExecutionShared";
import type { InteractiveLaunchCli } from "./interactiveLaunchStrategy";
import type { DshInteractiveLaunch } from "./dshInteractiveLaunch";
import type { KimiInteractiveLaunch } from "./kimiInteractiveLaunch";
import type { ZcodeInteractiveLaunch } from "./zcodeInteractiveLaunch";
import { createClaudeInteractiveTurnStrategy } from "./interactiveTurnClaude";
import { createCodexInteractiveTurnStrategy } from "./interactiveTurnCodex";
import { createDshInteractiveTurnStrategy } from "./interactiveTurnDsh";
import { createKimiCodeInteractiveTurnStrategy } from "./interactiveTurnKimi";
import { createZcodeInteractiveTurnStrategy } from "./interactiveTurnZcode";
import { createGrokInteractiveTurnStrategy } from "./interactiveTurnGrok";
import { createPiInteractiveTurnStrategy } from "./interactiveTurnPi";

export type InteractiveTurnCli = InteractiveLaunchCli;

export type InteractiveAttemptDisposition = "continue" | "return";

export type InteractiveTraceMessageOptions = {
  id?: string;
  merge?: boolean;
  persist?: boolean;
  forceTraceBubble?: boolean;
  taskListItems?: OpenCodeTaskListItem[];
};

export type InteractiveAssistantChunkOptions = {
  codexFinalAnswer?: boolean;
  assistantItemId?: string;
  assistantItemIdentity?: string;
  assistantItemSnapshot?: boolean;
  reasoningItemId?: string;
};

export type InteractiveTurnAttemptPort = {
  readonly vibeCodexChild?: import("../interactive/codexRunner").CodexRunnerOptions["vibeChild"];
  readonly vibeClaudeTurn?: import("./vibeDelegationClaude").ClaudeVibeDelegationTurn;
  readonly vibeDshChild?: import("./vibeDelegationDsh").DshVibeChildAttempt;
  readonly vibeGrokChild?: import("./vibeDelegationGrok").GrokVibeChildAttempt;
  readonly vibeNativeTurn?: import("./vibeDelegationNativeOptions").VibeDelegationNativeTurn;
  readonly originalCodexThreadTurn?: import("../interactive/codexRunner").OriginalCodexThreadTurn;
  readonly loopPeerMcp?: import("../loopPeerCommunication").LoopPeerMcpLaunch;
  readonly loopPeerPi?: import("../loopPeerCommunication").LoopPeerPiLaunch;
  readonly loopPeerTool?: import("../loopPeerCommunication").LoopPeerToolLaunch;
  readonly claudeLoopPeer?: import("../loopPeerCommunication").LoopPeerToolLaunch;
  readonly loopPlusMain?: CodexStreamHandlers["loopPlusMain"];
  readonly loopPlusReviewBinding?: CodexStreamHandlers["loopPlusReviewBinding"];
  readonly cli: InteractiveTurnCli;
  readonly tabId: string;
  readonly runId: string;
  readonly attemptPrompt: string;
  readonly command: string;
  readonly commandForRunner: string;
  readonly args: string[];
  readonly grokAgentArgs: string[];
  readonly grokSandboxProfile?: import("../cli/config").GrokSandboxProfile;
  readonly dshModelWire: string | null;
  readonly dshLaunch: Pick<DshInteractiveLaunch, "agentArgs" | "env" | "isolatedHome"> | null;
  readonly kimiModelWire: string | null;
  readonly kimiLaunch: Pick<KimiInteractiveLaunch, "agentArgs" | "env" | "modeId" | "modelAlias" | "thinkingValue"> | null;
  readonly zcodeModelWire: string | null;
  readonly zcodeLaunch: Pick<ZcodeInteractiveLaunch, "agentArgs" | "env" | "modeId" | "modelRef" | "thinkingValue" | "delegation"> | null;
  readonly piSession?: import("../config/piAgentConfig").PiSessionLaunch | null;
  readonly piContinuationSessionPath?: string | null;
  readonly piSelection?: import("./piSessionOptions").PiPendingSelection;
  readonly piProfile: import("../config/piConfig").ResolvedPiProfile | null;
  readonly piEnvOverrides: Record<string, string> | null;
  capturePiCompactionRunner?(runner: PiInteractiveRunner): void;
  readonly autoCompactionEnabled: boolean;
  readonly cwd: string | undefined;
  readonly workspaceCwd?: string;
  readonly grokLoopResumeSessionId?: string | null;
  readonly thinkingMode: ThinkingMode;
  readonly interactiveMode: InteractiveMode;
  readonly selectedModel: string | null;
  readonly activeConfigId: string | null;
  readonly configFingerprint?: string;
  readonly claudeEntrypoint: string | undefined;
  readonly isolateProjectInstructions: boolean | undefined;
  readonly originalSessionId: string | null;
  readonly uiSessionId: string | null;
  readonly stopFn: () => void;
  readonly interactiveRunnerManager: InteractiveRunnerManager;
  readonly interactiveRunsByTabId: Map<string, InteractiveTabRun>;
  attemptHadNormalReply: boolean;
  claudeSawAssistantText: boolean;
  claudeToolAfterAssistantText: boolean;
  claudeResultFailed: boolean;
  claudeSawSuccessfulResult: boolean;
  claudeSawEndTurn: boolean;
  observedCodexFinalAnswer: boolean;
  observedCodexPrimaryTurnCompleted: boolean;
  observedClaudeFinalAnswer: boolean;
  observedGrokFinalAnswer: boolean;
  observedDshFinalAnswer: boolean;
  observedKimiFinalAnswer: boolean;
  observedZcodeFinalAnswer: boolean;
  observedPiFinalAnswer: boolean;
  settleInteractiveAttempt(cli: InteractiveTurnCli): Promise<InteractiveAttemptDisposition>;
  appendAssistantChunkForTab(
    chunk: string,
    kind?: ChatMessage["kind"],
    options?: InteractiveAssistantChunkOptions,
  ): void;
  /** Supply a known message kind. Leave it undefined for legacy text classification. */
  appendTraceMessageForTab(
    content: string,
    kind?: TraceMessageKind,
    options?: InteractiveTraceMessageOptions,
  ): void;
  appendDebugStdout(chunk: string): void;
  appendTraceLog(content: string): void;
  appendDebugEvent(event: unknown): void;
  appendSystemMessageForTab(content: string): void;
  sendPanelMessage(payload: Record<string, unknown>): void;
  updateSessionForNewRun(
    newId: string,
    options?: { freezePrevious?: string | null; codexSelection?: CodexRunSelection | null },
  ): void;
  syncInteractiveRunEntry(stop?: () => void): void;
  isCurrentRunActive(): boolean;
  setStopCurrentTurn(stop: () => void): void;
  setPromptAppender?(append?: (
    prompt: string, imagePaths: string[], onAccepted: () => void, verifyBeforeSend?: () => void,
  ) => Promise<void>): void;
  setPromptAppenderReady?(ready: boolean): void;
  updateProcessTitle(cli: CliName, sessionId: string): void;
  updateSubagentProgress(update: SubagentProgressUpdate): void;
  handleStructuredHumanInteractionRequest: NonNullable<CodexStreamHandlers["onRequest"]>;
  canHandleStructuredHumanInteractionRequest(): boolean;
  resolveInteractiveMappedId(cli: CliName, sessionId: string): string | null;
  upsertInteractiveMapping(cli: CliName, localSessionId: string, mappedSessionId: string): void;
  resolveCodexInteractiveSelection(sessionId: string): CodexRunSelection | null;
  getConversationTabById(tabId: string): { sessionId?: string | null; cli?: CliName } | null | undefined;
  createMessageId(): string;
  logInfo(message: string, data?: unknown): void;
  t(key: I18nKey, params?: Record<string, string | number | boolean>): string;
};

export function resolveInteractiveTurnMappedSessionId(port: InteractiveTurnAttemptPort): string | null {
  return port.uiSessionId ? port.resolveInteractiveMappedId(port.cli, port.uiSessionId) : null;
}

export type InteractiveTurnStrategy = {
  runAttempt(port: InteractiveTurnAttemptPort): Promise<InteractiveAttemptDisposition>;
};

type InteractiveTurnSupportedCapability = Extract<
  CliCapabilityResult<CliName, "interactive-turn">,
  { supported: true }
>;
type InteractiveTurnUnsupportedCapability = Extract<
  CliCapabilityResult<CliName, "interactive-turn">,
  { supported: false }
>;

export type InteractiveTurnCapability =
  | (InteractiveTurnSupportedCapability & { readonly strategy: InteractiveTurnStrategy })
  | InteractiveTurnUnsupportedCapability;

export type InteractiveTurnRegistry = Record<InteractiveTurnCli, InteractiveTurnStrategy>
  & Partial<Record<CliName, InteractiveTurnStrategy>>;

export function resolveInteractiveTurnCapability(
  cli: CliName,
  strategies: InteractiveTurnRegistry = createInteractiveTurnStrategies(),
): InteractiveTurnCapability {
  const strategy = strategies[cli];
  if (strategy) return { supported: true, cli, feature: "interactive-turn", strategy };
  return {
    supported: false,
    cli,
    feature: "interactive-turn",
    reason: `${cli} CLI 不支持交互式回合执行。`,
  };
}

export async function runInteractiveTurn(
  strategies: InteractiveTurnRegistry,
  port: InteractiveTurnAttemptPort,
): Promise<InteractiveAttemptDisposition> {
  const capability = resolveInteractiveTurnCapability(port.cli, strategies);
  if (!capability.supported) {
    throw Object.assign(new Error(capability.reason), {
      code: "UNSUPPORTED_CLI_FEATURE",
      cli: capability.cli,
      feature: capability.feature,
    });
  }
  return capability.strategy.runAttempt(port);
}

export function createInteractiveTurnStrategies(): InteractiveTurnRegistry {
  return {
    codex: createCodexInteractiveTurnStrategy(),
    claude: createClaudeInteractiveTurnStrategy(),
    grok: createGrokInteractiveTurnStrategy(),
    dsh: createDshInteractiveTurnStrategy(),
    "kimi-code": createKimiCodeInteractiveTurnStrategy(),
    zcode: createZcodeInteractiveTurnStrategy(),
    pi: createPiInteractiveTurnStrategy(),
  };
}
