import type { CliName, ThinkingMode } from "./cli/types";
import type { ConfigApplyResult } from "./config/configApplyQueue";
import type { LoopTaskRecord } from "./loopTaskStore";
import { isThinkingMode } from "./promptRunState";
import type { ChatMessage, ConversationExecutionProfile, PanelState } from "./webview/types";

export type ConversationModelRole = "vibe" | "main" | "subtask";

export type ConversationModelRoute = {
  cli: CliName;
  configId: string | null;
  model?: string | null;
  thinkingMode?: ThinkingMode;
  openCodeVariant?: string | null;
};

export type ConversationTabConfiguration = {
  main: ConversationModelRoute;
  mainRole?: ConversationModelRole;
  subtask?: ConversationModelRoute;
};

export function buildConversationExecutionProfile(
  configId: string | null | undefined,
  model: string | null,
  thinkingMode?: ThinkingMode,
  openCodeVariant?: string | null,
): ConversationExecutionProfile | undefined {
  if (!configId?.trim()) {
    return undefined;
  }
  return {
    configId: configId.trim(),
    model,
    ...(thinkingMode !== undefined ? { thinkingMode } : {}),
    ...(openCodeVariant !== undefined ? { openCodeVariant } : {}),
  };
}

export function resolveConversationTabConfiguration(input: {
  cli: CliName;
  taskRole?: "main" | "subtask" | null;
  task?: Pick<LoopTaskRecord, "cli" | "modelRouting" | "originProfile"> | null;
  messages: readonly ChatMessage[];
}): ConversationTabConfiguration | null {
  const reversedMessages = [...input.messages].reverse();
  const latestUserMessage = reversedMessages.find((message) => message.role === "user");
  const snapshot = input.cli === "codex"
    ? reversedMessages.find((message) => message.role === "user" && message.executionProfile)?.executionProfile
    : latestUserMessage?.executionProfile;
  const task = input.task;
  if (input.taskRole === "main" && task?.cli === input.cli) {
    const routing = task.modelRouting;
    const origin = task.originProfile;
    const configId = snapshot?.configId ?? routing?.main.configId ?? origin?.configId ?? null;
    const subtaskCli = routing?.subtask.cli ?? task.cli;
    return {
      mainRole: "main",
      main: {
        cli: task.cli,
        configId,
        model: snapshot ? snapshot.model : routing?.main.model ?? routing?.main.fallback,
        thinkingMode: snapshot?.thinkingMode ?? origin?.mainThinkingMode,
        openCodeVariant: snapshot?.openCodeVariant ?? origin?.mainOpenCodeVariant,
      },
      ...(routing ? {
        subtask: {
          cli: subtaskCli,
          configId: routing.subtask.configId ?? (subtaskCli === task.cli ? configId : null),
          model: routing.subtask.model ?? routing.subtask.fallback ?? (subtaskCli === "claude" ? null : undefined),
          thinkingMode: origin?.subtaskThinkingMode,
          openCodeVariant: origin?.subtaskOpenCodeVariant,
        },
      } : {}),
    };
  }
  if (snapshot) {
    return { main: { cli: input.cli, ...snapshot } };
  }
  if (input.taskRole === "subtask" && task) {
    const route = task.modelRouting?.subtask;
    const subtaskCli = route?.cli ?? task.cli;
    if (subtaskCli !== input.cli) {
      return null;
    }
    return {
      main: {
        cli: subtaskCli,
        configId: route?.configId ?? (subtaskCli === task.cli ? task.originProfile?.configId ?? null : null),
        model: input.cli === "grok"
          ? route?.model ?? route?.fallback
          : latestUserMessage?.executionModel !== undefined
            ? latestUserMessage.executionModel
            : route?.model ?? route?.fallback,
        thinkingMode: task.originProfile?.subtaskThinkingMode,
        openCodeVariant: task.originProfile?.subtaskOpenCodeVariant,
      },
    };
  }
  return null;
}

export type CodexTabSelection = { model?: string | null; thinkingMode?: ThinkingMode };

export type CodexTabSelectionDraft = CodexTabSelection & { configId: string | null };

export function createConversationTabSelectionDrafts() {
  const drafts = new Map<string, CodexTabSelectionDraft>();
  const keyFor = (workspaceKey: string, tabId: string, role: ConversationModelRole): string => (
    `${workspaceKey}\u0000${tabId}\u0000${role}`
  );
  return {
    set(
      workspaceKey: string,
      tabId: string,
      role: ConversationModelRole,
      configId: string | null,
      patch: CodexTabSelection,
    ): void {
      const key = keyFor(workspaceKey, tabId, role);
      const previous = drafts.get(key);
      drafts.set(key, {
        ...(previous?.configId === configId ? previous : { configId }),
        ...patch,
        configId,
      });
    },
    get(workspaceKey: string, tabId: string, role: ConversationModelRole, configId: string | null): CodexTabSelection | undefined {
      const draft = drafts.get(keyFor(workspaceKey, tabId, role));
      return draft?.configId === configId ? draft : undefined;
    },
    clear(workspaceKey: string, tabId: string): void {
      for (const role of ["vibe", "main", "subtask"] as const) {
        drafts.delete(keyFor(workspaceKey, tabId, role));
      }
    },
  };
}

export function resolveCodexTabSelection(
  route: ConversationModelRoute | undefined,
  configId: string | null,
  draft?: CodexTabSelection,
): CodexTabSelection | undefined {
  if (route?.cli !== "codex") return undefined;
  const routeMatchesConfig = route.configId === configId;
  if (!routeMatchesConfig && !draft) return undefined;
  const model = draft?.model !== undefined ? draft.model : routeMatchesConfig ? route.model : undefined;
  const thinkingMode = draft?.thinkingMode
    ?? (routeMatchesConfig && model === route.model ? route.thinkingMode : undefined);
  return {
    model: model === null ? null : model?.trim() || undefined,
    thinkingMode: isThinkingMode(thinkingMode) && thinkingMode !== "off" ? thinkingMode : undefined,
  };
}

export function projectCodexTabSelection(
  state: PanelState,
  role: ConversationModelRole,
  selection: CodexTabSelection,
  fallbackThinking: (model: string | null) => ThinkingMode | null,
): void {
  const models = state.modelState;
  const { model, thinkingMode } = selection;
  if (role === "vibe") {
    if (model !== undefined) {
      models.selectedByCli.codex = model;
      if (model && !models.optionsByCli.codex.includes(model)) {
        models.optionsByCli.codex = [...models.optionsByCli.codex, model];
      }
    }
    const effort = thinkingMode ?? fallbackThinking(models.selectedByCli.codex);
    if (effort) {
      state.thinkingMode = effort;
      (models.thinkingModeByCli ??= {}).codex = effort;
    }
    return;
  }
  const selected = ((models.selectedLoopByCli ??= {}).codex ??= {});
  if (model !== undefined) {
    selected[role] = model;
    const options = ((models.loopOptionsByCli ??= {}).codex ??= { main: [], subtask: [] });
    if (model && !options[role].includes(model)) options[role] = [...options[role], model];
  }
  const effort = thinkingMode ?? fallbackThinking(selected[role] ?? null);
  if (effort) (((models.selectedLoopThinkingByCli ??= {}).codex ??= {}))[role] = effort;
}

export function createConversationTabConfigurationRestorer(deps: {
  getActiveTabId: () => string | null;
  getWorkspaceKey: () => string;
  getConfiguration: (tabId: string) => ConversationTabConfiguration | null;
  configExists: (cli: CliName, configId: string) => Promise<boolean>;
  waitForConfigApply: (cli: CliName) => Promise<boolean>;
  getActiveConfigId: (cli: CliName) => string | null;
  applyConfig: (cli: CliName, configId: string) => Promise<ConfigApplyResult>;
  getModelOptions: (cli: CliName, configId: string, role: ConversationModelRole) => Promise<string[]>;
  selectModel: (route: ConversationModelRoute, role: ConversationModelRole) => void;
  restoreThinking: (route: ConversationModelRoute, role: ConversationModelRole) => void;
  selectSubtaskCli: (configId: string, cli: CliName) => void;
  onError: (error: unknown) => void;
}) {
  let requestId = 0;
  return async (tabId: string): Promise<void> => {
    const currentRequestId = ++requestId;
    const workspaceKey = deps.getWorkspaceKey();
    const isCurrent = (): boolean => currentRequestId === requestId
      && deps.getActiveTabId() === tabId
      && deps.getWorkspaceKey() === workspaceKey;
    const restoreRoute = async (route: ConversationModelRoute, role: ConversationModelRole): Promise<boolean> => {
      const configId = route.configId;
      if (!configId || !isCurrent() || !(await deps.configExists(route.cli, configId))) {
        return false;
      }
      await deps.waitForConfigApply(route.cli);
      if (!isCurrent()) {
        return false;
      }
      if (deps.getActiveConfigId(route.cli) !== configId) {
        return false;
      }
      if (route.model !== undefined && route.cli !== "claude" && route.cli !== "codex") {
        const options = route.model === null ? [] : await deps.getModelOptions(route.cli, configId, role);
        if (!isCurrent()) {
          return false;
        }
        if (route.model !== null && !options.includes(route.model)) {
          return true;
        }
        deps.selectModel(route, role);
      }
      if (isCurrent() && route.cli !== "codex" && (route.model !== undefined || route.cli === "claude")) {
        deps.restoreThinking(route, role);
      }
      return isCurrent();
    };
    try {
      const configuration = deps.getConfiguration(tabId);
      if (!configuration) {
        return;
      }
      const mainRole = configuration.mainRole ?? "vibe";
      if (!(await restoreRoute(configuration.main, mainRole)) || !configuration.subtask) {
        return;
      }
      const subtask = configuration.subtask;
      if (await restoreRoute(subtask, "subtask") && isCurrent() && configuration.main.configId) {
        deps.selectSubtaskCli(configuration.main.configId, subtask.cli);
      }
    } catch (error) {
      deps.onError(error);
    }
  };
}
