import type { CliName, ThinkingMode } from "../cli/types";
import {
  formatHumanInteractionSubmittedText,
  type HumanInteractionRequest,
  type HumanInteractionSubmission,
} from "../humanInteraction";
import type { buildThinkingPrompt } from "../promptRuntime";
import type { ChatMessage } from "../webview/types";

/** The caller owns message selection/removal, run admission and rejection cleanup. */
export async function requestPromptHumanInteraction(
  request: HumanInteractionRequest,
  ports: {
    showWaiting: () => void;
    requestHumanInteraction: (request: HumanInteractionRequest) => Promise<HumanInteractionSubmission>;
    appendSubmission: (submission: HumanInteractionSubmission, request: HumanInteractionRequest) => void;
  },
): Promise<HumanInteractionSubmission> {
  ports.showWaiting();
  const submission = await ports.requestHumanInteraction(request);
  // Echo both accepted and rejected submissions before the caller resumes or stops.
  ports.appendSubmission(submission, request);
  return submission;
}

export function buildPromptHumanInteractionSubmissionMessage(
  id: string,
  executionModel: string | null,
  submission: HumanInteractionSubmission,
  request: HumanInteractionRequest,
): ChatMessage {
  return {
    id,
    role: "user",
    content: formatHumanInteractionSubmittedText(submission, request.formFields),
    executionModel,
    createdAt: Date.now(),
    merge: false,
  };
}

export function buildPromptHumanInteractionContinuation(
  submission: HumanInteractionSubmission,
  request: HumanInteractionRequest,
  context: {
    cli: CliName;
    thinkingMode: ThinkingMode;
    includeFinalAnswerInstruction: boolean;
    includeHumanInteractionInstruction: boolean;
    buildThinkingPrompt: typeof buildThinkingPrompt;
  },
): string {
  return context.buildThinkingPrompt(context.cli, context.thinkingMode, [
    formatHumanInteractionSubmittedText(submission, request.formFields),
    "",
    "请根据以上补充信息继续完成原始任务。",
  ].join("\n"), {
    includePrefix: false,
    includeSuffix: false,
    includeFinalAnswerInstruction: context.includeFinalAnswerInstruction,
    includeHumanInteractionInstruction: context.includeHumanInteractionInstruction,
  });
}
