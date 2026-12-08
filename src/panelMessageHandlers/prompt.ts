import { t } from "../i18n";
import type { PanelMessageHandlerDeps } from "../sessionMessageHandlers";
import type { PanelMessageHandlerRegistry } from "../sessionMessageRouter";
import { logPromptAppendDiagnostic } from "../logger";

type PromptPanelMessageDeps = Pick<
  PanelMessageHandlerDeps,
  | "isCliName"
  | "updatePendingPromptQueueState"
  | "getActiveConversationTab"
  | "getCurrentCli"
  | "recordPromptHistory"
  | "postPanelState"
  | "schedulePromptTask"
  | "deleteScheduledTask"
  | "postWebviewMessage"
  | "appendUserMessageForCli"
  | "getCurrentSessionId"
  | "runContextCompactionCommand"
  | "openLoopGroupChatPanel"
  | "getActiveConversationTabId"
  | "stopRunForTab"
  | "appendPromptToRunningTab"
>;

export function createPromptPanelMessageHandlers(
  deps: PromptPanelMessageDeps
): PanelMessageHandlerRegistry {
  return {
    appendPrompt: async (message) => {
      let error: string | undefined;
      try {
        if (!deps.appendPromptToRunningTab) throw new Error("当前无法不中断追加，输入已保留。");
        await deps.appendPromptToRunningTab(message);
      } catch (failure) {
        error = failure instanceof Error ? failure.message : String(failure);
      }
      void logPromptAppendDiagnostic("result", { requestId: message.requestId, tabId: message.tabId,
        sessionId: message.sessionId, outcome: error ? "failed" : "accepted" }).catch(() => undefined);
      deps.postWebviewMessage({ type: "promptAppendResult", requestId: message.requestId, tabId: message.tabId,
        sessionId: message.sessionId, prompt: message.prompt, ...(error ? { error } : {}) });
      if (!error) deps.recordPromptHistory(message.prompt.trim(), "codex");
    },

    pendingPromptQueueChanged: (message) => {
      if (typeof message.hasPendingPrompts === "boolean") {
        deps.updatePendingPromptQueueState?.(message.hasPendingPrompts);
      }
    },

    recordPromptHistory: async (message) => {
      if (typeof message.prompt !== "string") {
        return;
      }
      const prompt = message.prompt.trim();
      if (!prompt) {
        return;
      }
      const messageCli = typeof message.cli === "string" && deps.isCliName(message.cli)
        ? message.cli
        : null;
      const targetCli = messageCli ?? deps.getActiveConversationTab()?.cli ?? deps.getCurrentCli();
      deps.recordPromptHistory(prompt, targetCli);
      await deps.postPanelState();
    },

    scheduleTask: async (message) => {
      const result = deps.schedulePromptTask
        ? await deps.schedulePromptTask(message)
        : { error: t("scheduledTaskUnavailable") };
      deps.postWebviewMessage({
        type: "scheduledTaskSaved",
        ...(result.task ? { task: result.task } : {}),
        ...(result.error ? { error: result.error } : {}),
      });
      await deps.postPanelState();
    },

    deleteScheduledTask: async (message) => {
      const id = typeof message.id === "string" ? message.id.trim() : "";
      if (!id || !deps.deleteScheduledTask?.(id)) {
        return;
      }
      await deps.postPanelState();
    },

    runCommonCommand: async (message) => {
      if (message.command !== "compactContext") {
        return;
      }
      const label = t("common.compactContext");
      deps.appendUserMessageForCli(
        deps.getCurrentCli(),
        deps.getCurrentSessionId(deps.getCurrentCli()),
        t("common.commonCommandPrefix", { label }),
        { merge: false }
      );
      await deps.runContextCompactionCommand();
    },

    openLoopGroupChat: async (message) => {
      await deps.openLoopGroupChatPanel({
        taskId: typeof message.taskId === "string" ? message.taskId : undefined,
        roundKey: typeof message.roundKey === "string" ? message.roundKey : undefined,
      });
    },

    stopRun: (message) => {
      deps.stopRunForTab(message.tabId === undefined ? deps.getActiveConversationTabId() : message.tabId);
    },
  };
}
