import { countAliveCodexAppServerConnections } from "../interactive/codexAppServerPool";
import { buildErrorDetail } from "../errorDisplay";
import { t } from "../i18n";
import { logError } from "../logger";
import { resolveNewTaskInteractiveMode } from "../toolSettings";
import {
  exportSessionHistoryMessagesToTxt,
} from "../webview/panelFileActions";
import type { PanelMessage } from "../webview/types";
import type { PanelMessageHandlerDeps } from "../sessionMessageHandlers";
import type { PanelMessageHandlerRegistry } from "../sessionMessageRouter";

type SessionPanelMessageDeps = Pick<
  PanelMessageHandlerDeps,
  | "postPanelState"
  | "sendSessionMessagesToPanel"
  | "getCurrentCli"
  | "setCurrentCliValue"
  | "getCurrentSessionId"
  | "showWebviewError"
  | "inspectModelManagerState"
  | "getActiveConversationTabBinding"
  | "setCurrentCli"
  | "setCurrentCliFromPanelSelection"
  | "disposeInteractiveRunnerIfUnused"
  | "syncCurrentSessionWithActiveTab"
  | "getActiveConfigIdForCli"
  | "selectCliModel"
  | "recordConversationTabModelSelection"
  | "getPiSessionOptions"
  | "setPiSessionModel"
  | "setPiThinkingLevel"
  | "selectCliLoopModel"
  | "selectLoopSubtaskCli"
  | "updateOpenCodeRoleModel"
  | "addCliModel"
  | "renameCliModel"
  | "deleteCliModel"
  | "moveCliModel"
  | "repairSupersededLocalSession"
  | "findConversationTabIdBySession"
  | "setActiveConversationTab"
  | "getConversationTabSelectionRevision"
  | "setConversationTabSelectionRevision"
  | "restoreConversationTabConfiguration"
  | "getActiveConversationTabId"
  | "updateStatusBar"
  | "getWorkspaceSettings"
  | "saveWorkspaceSettings"
  | "addConversationTab"
  | "startNewSession"
  | "getConversationTabById"
  | "hasAnyTaskRunning"
  | "disposeAllInteractiveRunners"
  | "maybePromptInstallOnCliGroupSwitch"
  | "closeConversationTabAndRefreshPanel"
  | "confirm"
  | "disposeInteractiveRunnerSession"
  | "deleteSession"
  | "detachConversationTabsFromSession"
  | "loadSessionMessages"
  | "pruneChatMessages"
  | "getSessionLoadError"
  | "postWebviewMessage"
  | "clearAllSessions"
  | "clearPromptHistory"
  | "setPromptHistoryFavorite"
  | "setPromptHistoryGlobal"
  | "setWorkspaceInteractiveModeForCli"
  | "readStoredToolSettings"
  | "resetConversationTabSession"
  | "getConfigManagerPanel"
  | "restoreConfigFocus"
  | "applyConfigById"
  | "waitForConfigApply"
  | "manageKimiCodeModelList"
>;

export function createSessionPanelMessageHandlers(
  deps: SessionPanelMessageDeps
): PanelMessageHandlerRegistry {
  return {
    pruneChatMessages: (message) => deps.pruneChatMessages?.(message),

    selectCli: async (message) => {
      const currentCli = deps.getCurrentCli();
      const currentSessionId = currentCli !== message.cli
        ? deps.getActiveConversationTabBinding(currentCli)?.sessionId
        : null;
      if (
        currentSessionId
        && !(await deps.confirm(t("session.confirmSwitchCli"), "确定"))
      ) {
        await deps.postPanelState();
        return;
      }
      const previousBinding = deps.getActiveConversationTabBinding();
      await deps.setCurrentCliFromPanelSelection(message.cli);
      deps.disposeInteractiveRunnerIfUnused(previousBinding);
      const activeSessionId = deps.syncCurrentSessionWithActiveTab();
      await deps.postPanelState();
      deps.sendSessionMessagesToPanel(deps.getCurrentCli(), activeSessionId);
    },

    selectCliModel: async (message) => {
      if (message.tabId && message.tabId !== deps.getActiveConversationTabId()) return;
      const configId = typeof message.configId === "string" && message.configId
        ? message.configId
        : deps.getActiveConfigIdForCli(message.cli);
      deps.selectCliModel(message.cli, message.model ?? null, configId);
      if (message.cli === "codex") {
        deps.recordConversationTabModelSelection?.("vibe", configId, { model: message.model ?? null });
      }
      await deps.postPanelState();
    },

    getPiSessionOptions: async (message) => {
      await deps.getPiSessionOptions?.(message.tabId, message.sessionId, message.configId).catch(() => undefined);
    },

    setPiSessionModel: async (message) => {
      try {
        await deps.setPiSessionModel?.(message.tabId, message.sessionId, message.configId, message.model);
      } catch (error) {
        deps.showWebviewError("Pi 模型切换失败", error);
      }
    },

    setPiThinkingLevel: async (message) => {
      try {
        await deps.setPiThinkingLevel?.(message.tabId, message.sessionId, message.configId, message.level);
      } catch (error) {
        deps.showWebviewError("Pi 思考力度切换失败", error);
      }
    },

    selectCliLoopModel: async (message) => {
      if (message.tabId && message.tabId !== deps.getActiveConversationTabId()) return;
      const role = message.role === "subtask" ? "subtask" : "main";
      const configId = typeof message.configId === "string" && message.configId
        ? message.configId
        : deps.getActiveConfigIdForCli(message.cli);
      deps.selectCliLoopModel?.(message.cli, role, message.model ?? null, configId);
      if (message.cli === "codex") {
        deps.recordConversationTabModelSelection?.(role, configId, { model: message.model ?? null });
      }
      await deps.postPanelState();
    },

    selectLoopSubtaskCli: async (message) => {
      const configId = typeof message.configId === "string" && message.configId.trim()
        ? message.configId.trim()
        : deps.getActiveConfigIdForCli(deps.getCurrentCli());
      deps.selectLoopSubtaskCli?.(configId, message.cli ?? null);
      await deps.postPanelState();
    },

    updateOpenCodeRoleModel: async (message) => {
      const configId = typeof message.configId === "string" && message.configId.trim()
        ? message.configId.trim()
        : deps.getActiveConfigIdForCli("opencode");
      const error = deps.updateOpenCodeRoleModel
        ? await deps.updateOpenCodeRoleModel(message.role, message.value ?? null, configId)
        : "OpenCode role model updates are unavailable.";
      if (error) {
        deps.showWebviewError(t("panel.runtimeError"), error);
      }
      await deps.postPanelState();
    },

    addCliModel: async (message) => {
      const configId = typeof message.configId === "string" && message.configId
        ? message.configId
        : deps.getActiveConfigIdForCli(message.cli);
      if (message.cli === "kimi-code") {
        await manageKimiCodeModel(deps, message, configId);
        return;
      }
      const addedModel = deps.addCliModel(message.cli, message.model, configId);
      if (!addedModel) {
        return;
      }
      await deps.postPanelState();
    },

    renameCliModel: async (message) => {
      const configId = typeof message.configId === "string" && message.configId
        ? message.configId
        : deps.getActiveConfigIdForCli(message.cli);
      if (message.cli === "kimi-code") {
        await manageKimiCodeModel(deps, message, configId);
        return;
      }
      const renamedModel = deps.renameCliModel(
        message.cli,
        message.previousModel,
        message.nextModel,
        configId
      );
      if (!renamedModel) {
        return;
      }
      await deps.postPanelState();
    },

    deleteCliModel: async (message) => {
      const configId = typeof message.configId === "string" && message.configId
        ? message.configId
        : deps.getActiveConfigIdForCli(message.cli);
      if (message.cli === "kimi-code") {
        await manageKimiCodeModel(deps, message, configId);
        return;
      }
      deps.deleteCliModel(message.cli, message.model, configId);
      await deps.postPanelState();
    },

    moveCliModel: async (message) => {
      const configId = typeof message.configId === "string" && message.configId
        ? message.configId
        : deps.getActiveConfigIdForCli(message.cli);
      if (message.cli === "kimi-code") {
        await manageKimiCodeModel(deps, message, configId);
        return;
      }
      const movedModel = deps.moveCliModel(message.cli, message.model, message.direction, configId);
      if (!movedModel) {
        return;
      }
      await deps.postPanelState();
    },

    selectSession: async (message) => {
      const previousBinding = deps.getActiveConversationTabBinding(message.cli);
      await deps.setCurrentCli(message.cli, { syncActiveTab: false });
      const selectedSessionId = message.sessionId
        ? deps.repairSupersededLocalSession(message.cli, message.sessionId)
        : null;
      if (selectedSessionId) {
        const existingTabId = deps.findConversationTabIdBySession(message.cli, selectedSessionId);
        if (existingTabId) {
          const switched = deps.setActiveConversationTab(existingTabId);
          if (switched && deps.getCurrentCli() !== switched.cli) {
            deps.setCurrentCliValue(switched.cli);
            deps.updateStatusBar();
            const workspaceSettings = deps.getWorkspaceSettings();
            workspaceSettings.currentCli = deps.getCurrentCli();
            deps.saveWorkspaceSettings(workspaceSettings);
          }
        } else {
          deps.addConversationTab(message.cli, selectedSessionId);
        }
      } else {
        deps.startNewSession(message.cli);
      }
      deps.disposeInteractiveRunnerIfUnused(previousBinding);
      const activeSessionId = deps.syncCurrentSessionWithActiveTab();
      const activeTabId = deps.getActiveConversationTabId();
      if (activeTabId) {
        await deps.restoreConversationTabConfiguration?.(activeTabId);
        if (deps.getActiveConversationTabId() !== activeTabId) {
          return;
        }
      }
      await deps.postPanelState();
      if (deps.getActiveConversationTabId() !== activeTabId) {
        return;
      }
      deps.sendSessionMessagesToPanel(deps.getCurrentCli(), activeSessionId);
    },

    selectConversationTab: async (message) => {
      if (!deps.getConversationTabById(message.tabId)) {
        return;
      }
      const currentSelectionRevision = deps.getConversationTabSelectionRevision?.() ?? 0;
      const requestedSelectionRevision = typeof message.selectionRevision === "number"
        && Number.isSafeInteger(message.selectionRevision)
        ? message.selectionRevision
        : currentSelectionRevision + 1;
      if (requestedSelectionRevision <= currentSelectionRevision) {
        return;
      }
      deps.setConversationTabSelectionRevision?.(requestedSelectionRevision);
      const previousCli = deps.getCurrentCli();
      if (!deps.hasAnyTaskRunning()) {
        deps.disposeAllInteractiveRunners();
      }
      const switched = deps.setActiveConversationTab(message.tabId);
      if (!switched) {
        return;
      }
      if (deps.getCurrentCli() !== switched.cli) {
        deps.setCurrentCliValue(switched.cli);
        deps.updateStatusBar();
        const workspaceSettings = deps.getWorkspaceSettings();
        workspaceSettings.currentCli = deps.getCurrentCli();
        deps.saveWorkspaceSettings(workspaceSettings);
      }
      // Render the selected conversation while configuration restoration runs.
      deps.sendSessionMessagesToPanel(switched.cli, switched.sessionId, message.tabId);
      if (previousCli !== switched.cli) {
        await deps.maybePromptInstallOnCliGroupSwitch(switched.cli);
      }
      await deps.restoreConversationTabConfiguration?.(message.tabId);
      if (deps.getActiveConversationTabId() !== message.tabId) {
        return;
      }
      await deps.postPanelState();
      if (deps.getActiveConversationTabId() !== message.tabId) {
        return;
      }
    },

    closeConversationTab: async (message) => {
      await deps.closeConversationTabAndRefreshPanel(message.tabId, {
        onRejected: () => deps.postWebviewMessage({ type: "conversationTabCloseRejected", tabId: message.tabId }),
      });
    },

    deleteSession: async (message) => {
      if (!(await deps.confirm(t("session.confirmDelete"), t("common.delete")))) {
        return;
      }
      deps.disposeInteractiveRunnerSession(message.cli, message.sessionId);
      deps.deleteSession(message.cli, message.sessionId);
      deps.detachConversationTabsFromSession(message.cli, message.sessionId);
      const activeSessionId = deps.syncCurrentSessionWithActiveTab();
      await deps.postPanelState();
      deps.sendSessionMessagesToPanel(deps.getCurrentCli(), activeSessionId);
    },

    loadHistorySessionMessages: async (message) => {
      const requestedSessionId = message.sessionId;
      const resolvedSessionId = deps.repairSupersededLocalSession(message.cli, requestedSessionId);
      try {
        const messages = deps.loadSessionMessages(message.cli, resolvedSessionId);
        const loadError = deps.getSessionLoadError(message.cli, resolvedSessionId);
        deps.postWebviewMessage({
          type: "historySessionMessages",
          cli: message.cli,
          sessionId: requestedSessionId,
          resolvedSessionId,
          messages,
          error: loadError ?? undefined,
        });
        if (loadError) {
          void logError("history-session-message-load-error", {
            cli: message.cli,
            sessionId: requestedSessionId,
            resolvedSessionId,
            detail: loadError,
          });
        }
      } catch (error) {
        const detail = buildErrorDetail(error);
        deps.postWebviewMessage({
          type: "historySessionMessages",
          cli: message.cli,
          sessionId: requestedSessionId,
          resolvedSessionId,
          messages: [],
          error: detail,
        });
        void logError("history-session-message-load-failed", {
          cli: message.cli,
          sessionId: requestedSessionId,
          resolvedSessionId,
          error: detail,
        });
      }
    },

    exportHistorySessionMessages: async (message) => {
      const requestedSessionId = message.sessionId;
      const resolvedSessionId = deps.repairSupersededLocalSession(message.cli, requestedSessionId);
      try {
        const messages = deps.loadSessionMessages(message.cli, resolvedSessionId);
        const exportResult = await exportSessionHistoryMessagesToTxt({
          cli: message.cli,
          sessionId: resolvedSessionId,
          messages,
        });
        deps.postWebviewMessage({
          type: "historySessionExportResult",
          cli: message.cli,
          sessionId: requestedSessionId,
          resolvedSessionId,
          path: exportResult.path,
          fileName: exportResult.fileName,
        });
      } catch (error) {
        const messageText = error instanceof Error && error.message
          ? error.message
          : t("historySession.exportFailed");
        deps.postWebviewMessage({
          type: "historySessionExportResult",
          cli: message.cli,
          sessionId: requestedSessionId,
          resolvedSessionId,
          error: messageText,
        });
        void logError("export history session messages failed", {
          cli: message.cli,
          sessionId: requestedSessionId,
          resolvedSessionId,
          error: buildErrorDetail(error),
        });
      }
    },

    clearAllSessions: async () => {
      if (!(await deps.confirm(t("session.confirmClearAll"), t("common.clear")))) {
        return;
      }
      deps.disposeAllInteractiveRunners();
      deps.clearAllSessions();
      const activeSessionId = deps.syncCurrentSessionWithActiveTab();
      await deps.postPanelState();
      deps.sendSessionMessagesToPanel(deps.getCurrentCli(), activeSessionId);
    },

    clearPromptHistory: async () => {
      if (!(await deps.confirm(t("session.confirmClearPromptHistory"), t("common.clear")))) {
        return;
      }
      deps.clearPromptHistory();
      await deps.postPanelState();
    },

    togglePromptHistoryFavorite: async (message) => {
      const id = typeof message.id === "string" ? message.id.trim() : "";
      if (!id) {
        return;
      }
      deps.setPromptHistoryFavorite(id, message.favorite);
      await deps.postPanelState();
    },

    togglePromptHistoryGlobal: async (message) => {
      const id = typeof message.id === "string" ? message.id.trim() : "";
      if (!id) {
        return;
      }
      deps.setPromptHistoryGlobal(id, message.global);
      await deps.postPanelState();
    },

    refreshPromptHistory: async () => {
      await deps.postPanelState();
    },

    newSession: async (message) => {
      const requestedTabId = message.tabId;
      let ready = false;
      try {
        if (requestedTabId !== undefined && (typeof requestedTabId !== "string"
          || !/^ui-tab-\d{1,16}-[a-z0-9]{1,16}$/.test(requestedTabId)
          || deps.getConversationTabById(requestedTabId))) {
          return;
        }
        const cli = deps.getCurrentCli();
        const sessionId = deps.addConversationTab(cli, null, requestedTabId ? { tabId: requestedTabId } : undefined);
        const tabId = requestedTabId ?? deps.getActiveConversationTabId();
        deps.setWorkspaceInteractiveModeForCli(cli, resolveNewTaskInteractiveMode(deps.readStoredToolSettings?.()?.newTaskInteractiveMode));
        await deps.postPanelState();
        if (!requestedTabId || deps.getConversationTabById(requestedTabId)?.cli === cli) {
          deps.sendSessionMessagesToPanel(cli, sessionId, tabId);
          ready = true;
        }
      } catch (error) {
        void logError("conversation-tab-create-failed", { error: String(error) });
      } finally {
        if (typeof requestedTabId === "string") {
          deps.postWebviewMessage({ type: "conversationTabCreateSettled", tabId: requestedTabId, ready });
        }
      }
    },

    queryCodexLongConnectionCount: (message) => {
      const token = typeof message.token === "number" && Number.isFinite(message.token)
        ? message.token
        : null;
      deps.postWebviewMessage({
        type: "codexLongConnectionCount",
        token,
        count: countAliveCodexAppServerConnections(),
      });
    },

    resetConversationTabSession: async () => {
      await deps.resetConversationTabSession();
    },

    openConfig: (message) => {
      const manager = deps.getConfigManagerPanel();
      manager?.show(
        message.cli && message.configId
          ? { cli: message.cli, configId: message.configId }
          : undefined,
        deps.restoreConfigFocus,
      );
      manager?.syncActiveConfig();
    },

    applyConfig: async (message) => {
      try {
        const applyResult = await deps.applyConfigById(message.cli, message.configId);
        if (applyResult === "superseded") {
          return;
        }
        if (deps.waitForConfigApply) {
          await deps.waitForConfigApply(message.cli);
        }
        await deps.postPanelState();
        deps.postWebviewMessage({
          type: "configApplyApplied",
          cli: message.cli,
          configId: message.configId,
        });
        deps.getConfigManagerPanel()?.syncActiveConfig();
      } catch (error) {
        const detail = buildErrorDetail(error);
        deps.postWebviewMessage({
          type: "configApplyError",
          error: detail,
          cli: message.cli,
          configId: message.configId,
        });
        deps.showWebviewError(
          t("config.applyFailedTitle"),
          error,
          { detailTitle: t("config.applyFailedTitle") }
        );
        if (deps.waitForConfigApply) {
          await deps.waitForConfigApply(message.cli);
        }
        await deps.postPanelState();
        deps.getConfigManagerPanel()?.syncActiveConfig();
      }
    },
  };
}

async function manageKimiCodeModel(
  deps: SessionPanelMessageDeps,
  message: Extract<PanelMessage, { type: "addCliModel" | "renameCliModel" | "deleteCliModel" | "moveCliModel" }>,
  configId: string | null,
): Promise<void> {
  if (!configId || !deps.manageKimiCodeModelList) return;
  const change = message.type === "addCliModel"
    ? { type: "add" as const, model: message.model }
    : message.type === "renameCliModel"
      ? { type: "rename" as const, model: message.previousModel, nextModel: message.nextModel }
      : message.type === "deleteCliModel"
        ? { type: "delete" as const, model: message.model }
        : { type: "move" as const, model: message.model, direction: message.direction };
  try {
    const result = await deps.manageKimiCodeModelList(change, configId);
    if (!result.applied) return;
    if (change.type === "rename") {
      deps.renameCliModel("kimi-code", change.model, change.nextModel, configId);
    } else if (change.type === "delete") {
      deps.deleteCliModel("kimi-code", change.model, configId);
      deps.selectCliModel("kimi-code", result.model, configId);
    }
  } catch (error) {
    deps.showWebviewError(t("panel.runtimeError"), error instanceof Error ? error.message : error);
  } finally {
    await deps.postPanelState();
  }
}

export type SessionPanelMessage = Extract<
  PanelMessage,
  | { type: "selectCli" }
  | { type: "selectCliModel" }
  | { type: "selectCliLoopModel" }
  | { type: "updateOpenCodeRoleModel" }
  | { type: "addCliModel" }
  | { type: "renameCliModel" }
  | { type: "deleteCliModel" }
  | { type: "moveCliModel" }
  | { type: "selectSession" }
  | { type: "selectConversationTab" }
  | { type: "closeConversationTab" }
  | { type: "deleteSession" }
  | { type: "loadHistorySessionMessages" }
  | { type: "exportHistorySessionMessages" }
  | { type: "clearAllSessions" }
  | { type: "clearPromptHistory" }
  | { type: "togglePromptHistoryFavorite" }
  | { type: "togglePromptHistoryGlobal" }
  | { type: "refreshPromptHistory" }
  | { type: "newSession" }
  | { type: "queryCodexLongConnectionCount" }
  | { type: "resetConversationTabSession" }
  | { type: "openConfig" }
  | { type: "applyConfig" }
>;
