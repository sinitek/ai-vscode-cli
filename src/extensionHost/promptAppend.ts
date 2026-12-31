import type { PanelMessage, PromptContextOptions } from "../webview/types";
import type { InteractiveTabRun } from "./promptExecutionShared";
import type { ConversationTabRecord } from "../sessionTabs";
import { logPromptAppendDiagnostic } from "../logger";

export type AppendPromptMessage = Extract<PanelMessage, { type: "appendPrompt" }>;

type PromptAppendDeps = {
  runs: Map<string, InteractiveTabRun>;
  getTab: (tabId: string) => Pick<ConversationTabRecord, "cli" | "sessionId" | "loopReview"> | null | undefined;
  buildContext: (prompt: string, options?: PromptContextOptions) => { modelPrompt: string; contextTags: string[] };
  resolveImages: (prompt: string) => Promise<string[]>;
  beforeAppend?: () => void;
};

export async function appendPromptToRunningTab(message: AppendPromptMessage, deps: PromptAppendDeps): Promise<void> {
  const run = deps.runs.get(message.tabId);
  const diagnostic = { requestId: message.requestId, tabId: message.tabId, sessionId: message.sessionId, runId: run?.runId, startedAt: message.startedAt };
  void logPromptAppendDiagnostic("received", diagnostic).catch(() => undefined);
  const append = run?.appendPrompt;
  const checkCurrent = (): void => {
    const tab = deps.getTab(message.tabId);
    if (!message.prompt.trim() || !message.requestId || !message.sessionId || !Number.isFinite(message.startedAt)
      || !run || deps.runs.get(message.tabId) !== run || (run.cli !== "codex" && run.cli !== "pi")
      || run.stopped || run.terminal || run.taskRole || run.loopTaskId || run.appendPrompt !== append
      || run.sessionId !== message.sessionId || run.startedAt !== message.startedAt
      || tab?.cli !== run.cli || tab.sessionId !== message.sessionId || tab.loopReview) {
      throw new Error("当前会话不支持不中断追加，或运行中的任务已变化；输入已保留，请重新发送。");
    }
    if (!append || !run.appendPromptReady) {
      throw new Error(`${run.cli === "pi" ? "Pi" : "Codex"} 当前回合仍在准备或重试，暂时无法不中断追加；输入已保留，请稍后重试。`);
    }
  };
  checkCurrent();
  const prompt = message.prompt.trim();
  const context = deps.buildContext(prompt, message.contextOptions);
  const imagePaths = await deps.resolveImages(prompt);
  checkCurrent();
  deps.beforeAppend?.();
  void logPromptAppendDiagnostic("prepared", diagnostic).catch(() => undefined);
  await append!({ displayPrompt: prompt, modelPrompt: context.modelPrompt, contextTags: context.contextTags,
    ...(imagePaths.length ? { imagePaths } : {}) }, message.requestId);
}
