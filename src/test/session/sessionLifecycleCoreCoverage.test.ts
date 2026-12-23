import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const {
  createSessionLifecycleController,
  extractSessionId,
  resolveCliSessionIdForResume,
} = require("../../sessionLifecycle") as typeof import("../../sessionLifecycle");

import { CLI_LIST, createCliRecord, type CliName } from "../../cli/types";
import type { SessionMetaStore } from "../../interactive/metaStore";
import type { SessionRecord, SessionStore } from "../../sessionStore";
import type { ConversationTabRecord, PendingSessionDraft } from "../../sessionTabs";
import type { PrimaryRunSessionState, ProcessTitleState } from "../../sessionLifecycle";
import type { ChatMessage } from "../../webview/types";

type LifecycleDeps = Parameters<typeof createSessionLifecycleController>[0];

type LifecycleHarness = {
  controller: ReturnType<typeof createSessionLifecycleController>;
  restart: () => ReturnType<typeof createSessionLifecycleController>;
  state: {
    store: SessionStore;
    tabs: ConversationTabRecord[];
    activeTabId: string | null;
    drafts: Map<string, PendingSessionDraft>;
    globalState: Map<string, unknown>;
    meta: SessionMetaStore;
    primary: PrimaryRunSessionState;
    primaryRunTabId: string | null;
    runtimeRuns: Array<{ tabId: string; cli: CliName; sessionId: string | null; messageTarget: ChatMessage[] }>;
    liveMessages: Map<string, ChatMessage[]>;
    processTitle: ProcessTitleState;
    isTimestampWithinHistoryRetention: (timestamp: number) => boolean;
    recoveredClaudeMessages: (sessionId: string, messages: ChatMessage[]) => ChatMessage[] | null;
    failGlobalStateUpdates: boolean;
    updateBackupBeforeFailure?: boolean;
    activeWorkspaceKey: string;
  };
  calls: {
    messageCacheReads: number;
    persistedStores: number;
    persistedTabs: number;
    panelStates: number;
    panelMessages: Record<string, unknown>[];
    surfacedLoadErrors: string[];
    logs: Array<{ level: "debug" | "info" | "essential" | "error"; event: string; payload?: unknown }>;
  };
  paths: {
    root: string;
    messageDirRoot: string;
    workspaceKey: string;
  };
  cleanup: () => void;
};

function createEmptyStore(): SessionStore {
  return createCliRecord(() => ({ currentId: null, sessions: [] }));
}

function createMessage(id: string, role: ChatMessage["role"], content: string): ChatMessage {
  return { id, role, content, createdAt: 100 };
}

function createLifecycleHarness(options: { messageDirIsFile?: boolean } = {}): LifecycleHarness {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "session-lifecycle-core-"));
  const messageDirRoot = path.join(root, "messages");
  if (options.messageDirIsFile) {
    fs.writeFileSync(messageDirRoot, "blocked", "utf8");
  }

  const workspaceKey = "workspace-a";
  const state: LifecycleHarness["state"] = {
    store: createEmptyStore(),
    tabs: [{
      id: "tab-1",
      cli: "codex",
      sessionId: null,
      sessionIdByCli: {},
      createdAt: 1,
    }],
    activeTabId: "tab-1",
    drafts: new Map(),
    globalState: new Map(),
    meta: {},
    primary: { cli: null, sessionId: null, tabId: null, messageTarget: null },
    primaryRunTabId: null,
    runtimeRuns: [],
    liveMessages: new Map(),
    processTitle: {
      activeCliForRun: null,
      activeProcessTitleRunId: null,
      activeProcessTitleBase: null,
    },
    isTimestampWithinHistoryRetention: () => true,
    recoveredClaudeMessages: () => null,
    failGlobalStateUpdates: false,
    activeWorkspaceKey: workspaceKey,
  };
  const calls: LifecycleHarness["calls"] = {
    messageCacheReads: 0,
    persistedStores: 0,
    persistedTabs: 0,
    panelStates: 0,
    panelMessages: [],
    surfacedLoadErrors: [],
    logs: [],
  };
  const draftKey = (tabId: string, cli: CliName = "codex"): string => `${tabId}:${cli}`;
  const getDraft = (tabId: string, cli: CliName = "codex"): PendingSessionDraft => {
    const key = draftKey(tabId, cli);
    const existing = state.drafts.get(key);
    if (existing) {
      return existing;
    }
    const draft: PendingSessionDraft = { label: null, firstPrompt: null, messages: [] };
    state.drafts.set(key, draft);
    return draft;
  };
  const log = (level: "debug" | "info" | "essential" | "error") => (event: string, payload?: unknown): void => {
    calls.logs.push({ level, event, payload });
  };

  const sessionMessageCache = new Map<string, ChatMessage[]>();
  const deps: LifecycleDeps = {
    activeWorkspaceKey: () => state.activeWorkspaceKey,
    workspaceKeyFallback: "default-workspace",
    legacyMessageDir: path.join(root, "legacy-messages"),
    messageDirRoot,
    frozenThreadLimit: 2,
    historyRetentionDays: 30,
    legacySessionFile: path.join(root, "legacy-sessions.json"),
    localSessionPrefix: "local_",
    sessionDir: path.join(root, "sessions"),
    sessionStoreKey: "session-store",
    sessionStore: () => state.store,
    globalStateGet: <T>(key: string): T | undefined => state.globalState.get(key) as T | undefined,
    globalStateKeys: () => Array.from(state.globalState.keys()),
    globalStateUpdate: async (key: string, value: unknown): Promise<void> => {
      if (!state.failGlobalStateUpdates || state.updateBackupBeforeFailure) {
        if (value === undefined) state.globalState.delete(key);
        else state.globalState.set(key, value);
      }
      if (state.failGlobalStateUpdates) throw new Error("mock global state update failure");
    },
    get sessionMessageCache() {
      calls.messageCacheReads += 1;
      return sessionMessageCache;
    },
    sessionMessageLoadErrors: new Map(),
    readSessionMetaStore: () => state.meta,
    writeSessionMetaStore: (meta) => {
      state.meta = meta;
    },
    getSessionMetaFilePath: (key) => path.join(root, `${key ?? workspaceKey}.meta.json`),
    getSessionStoreKey: (key) => `session-store:${key ?? state.activeWorkspaceKey}`,
    getCurrentSessionId: (cli) => state.store[cli].currentId,
    setCurrentSession: (cli, sessionId) => {
      state.store[cli].currentId = sessionId;
    },
    persistSessionStore: (store) => {
      state.store = store;
      calls.persistedStores += 1;
    },
    postPanelState: () => {
      calls.panelStates += 1;
    },
    sendPanelMessage: (payload) => {
      calls.panelMessages.push(payload);
    },
    showSessionLoadError: (detail) => {
      calls.surfacedLoadErrors.push(detail);
    },
    getActiveConversationTabId: () => state.activeTabId,
    getConversationTabById: (tabId) => state.tabs.find((tab) => tab.id === tabId) ?? null,
    getConversationTabs: () => state.tabs,
    persistConversationTabsToWorkspaceSettings: () => {
      calls.persistedTabs += 1;
    },
    getPendingSessionDraft: (tabId, cli) => getDraft(tabId, cli),
    updatePendingSessionDraft: (tabId, patch, cli) => Object.assign(getDraft(tabId, cli), patch),
    clearPendingSessionDraft: (tabId, cli) => {
      state.drafts.delete(draftKey(tabId, cli));
    },
    clearAllPendingSessionDrafts: () => {
      state.drafts.clear();
    },
    getLiveMessagesForTab: (tabId) => state.liveMessages.get(tabId) ?? null,
    recoverClaudeMessagesFromTranscript: (sessionId, messages) => state.recoveredClaudeMessages(sessionId, messages),
    isTimestampWithinHistoryRetention: (timestamp) => state.isTimestampWithinHistoryRetention(timestamp),
    buildSessionLabelFromPrompt: (prompt) => prompt?.trim() || null,
    shouldUseFallbackSessionLabel: (label) => !label || label === "Unnamed",
    getPrimaryRunTabId: () => state.primaryRunTabId,
    getPrimaryRunSessionState: () => state.primary,
    setPrimaryRunSessionState: (patch) => {
      if (patch.sessionId !== undefined) {
        state.primary.sessionId = patch.sessionId;
      }
      if (patch.messageTarget !== undefined) {
        state.primary.messageTarget = patch.messageTarget;
      }
      if (patch.messageIndex !== undefined) {
        state.primary.messageIndex = patch.messageIndex;
      }
    },
    getRuntimeSessionReferences: (tabId) => state.runtimeRuns
      .filter((run) => !tabId || run.tabId === tabId),
    getProcessTitleState: () => state.processTitle,
    setProcessTitleState: (patch) => {
      state.processTitle = { ...state.processTitle, ...patch };
    },
    t: (key) => key === "session.loadFailedTitle" ? "Session load failed" : "Unnamed",
    logInfo: log("info"),
    logEssential: log("essential"),
    logError: log("error"),
  };

  return {
    controller: createSessionLifecycleController(deps),
    restart: () => createSessionLifecycleController({ ...deps, sessionMessageCache: new Map() }),
    state,
    calls,
    paths: { root, messageDirRoot, workspaceKey },
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function createRecord(id: string, label: string = "Unnamed"): SessionRecord {
  return { id, label, createdAt: 1, lastUsedAt: 2 };
}

test("bubble pruning really deletes cached, live and persisted messages and preserves the active index", () => {
  const harness = createLifecycleHarness();
  try {
    const sessionId = "retained-session";
    harness.state.tabs[0].sessionId = sessionId;
    harness.state.tabs[0].sessionIdByCli.codex = sessionId;
    const messages: ChatMessage[] = [
      createMessage("user", "user", "请求"),
      { ...createMessage("thinking", "assistant", "旧思考"), kind: "thinking" },
      createMessage("command", "trace", "exec old"),
      { ...createMessage("final", "assistant", "最终答复"), codexFinalAnswer: true },
      createMessage("active", "assistant", "正在输出"),
    ];
    harness.controller.saveSessionMessages("codex", sessionId, messages);
    const cached = harness.controller.loadSessionMessages("codex", sessionId);
    harness.state.liveMessages.set("tab-1", messages);
    harness.state.primary = { cli: "codex", tabId: "tab-1", sessionId, messageTarget: messages, messageIndex: 4 };
    harness.state.runtimeRuns.push({ tabId: "tab-1", cli: "codex", sessionId, messageTarget: messages });
    harness.controller.pruneChatMessages({ type: "pruneChatMessages", requestId: "first", tabId: "tab-1", cli: "codex", sessionId, messages: messages.map(({ id, content }) => ({ id, content })) });
    assert.deepEqual(messages.map((message) => message.id), ["user", "final", "active"]);
    assert.deepEqual(cached.map((message) => message.id), ["user", "final", "active"]);
    assert.equal(harness.state.primary.messageIndex, 2);
    messages[2].content += "，继续";
    harness.controller.saveSessionMessages("codex", sessionId, messages);
    const reopened = harness.restart().loadSessionMessages("codex", sessionId);
    assert.deepEqual(reopened.map((message) => message.id), ["user", "final", "active"]);
    assert.equal(reopened[2].content, "正在输出，继续");
    const saved = JSON.parse(fs.readFileSync(path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex", `${sessionId}.json`), "utf8"));
    assert.equal(saved.retentionPruned, true);
    assert.deepEqual(saved.messages.map((message: ChatMessage) => message.id), ["user", "final", "active"]);
  } finally {
    harness.cleanup();
  }
});

test("bubble pruning permanently deletes JSON final bubbles but preserves text answers and active JSON", () => {
  const harness = createLifecycleHarness();
  try {
    const sessionId = "json-final-session";
    harness.state.tabs[0].sessionId = sessionId;
    harness.state.tabs[0].sessionIdByCli.codex = sessionId;
    const messages: ChatMessage[] = [
      createMessage("user-json", "user", '{"需求":"保留"}'),
      { ...createMessage("dispatch", "assistant", '{"status":"dispatch","subtasks":[{"id":"sub-1"}]}'), codexFinalAnswer: true, taskRole: "main", loopTaskId: "loop-1" },
      createMessage("marker-json", "assistant", '  [final_answer]\n{"status":"dispatch","subtasks":[]}'),
      { ...createMessage("fenced-json", "assistant", '```json\r\n{"status":"completed"}\r\n```'), loopAnswerConclusion: true },
      { ...createMessage("array-json", "assistant", '~~~json\n[]\n~~~'), loopFinalSummary: true },
      { ...createMessage("text-final", "assistant", "已完成"), codexFinalAnswer: true },
      createMessage("mixed-final", "assistant", '[final_answer]\n说明\n```json\n{}\n```'),
      { ...createMessage("invalid-final", "assistant", '{"status":'), loopFinalSummary: true },
      { ...createMessage("active-json", "assistant", '{"status":"dispatch","subtasks":[]}'), codexFinalAnswer: true },
    ];
    harness.controller.saveSessionMessages("codex", sessionId, messages);
    const cached = harness.controller.loadSessionMessages("codex", sessionId);
    harness.state.liveMessages.set("tab-1", messages);
    harness.state.primary = { cli: "codex", tabId: "tab-1", sessionId, messageTarget: messages, messageIndex: 8 };
    harness.state.runtimeRuns.push({ tabId: "tab-1", cli: "codex", sessionId, messageTarget: messages });
    const request = { type: "pruneChatMessages" as const, requestId: "json", tabId: "tab-1", cli: "codex" as const, sessionId, messages: messages.map(({ id, content }) => ({ id, content })) };
    harness.controller.pruneChatMessages(request);
    const expected = ["user-json", "text-final", "mixed-final", "invalid-final", "active-json"];
    assert.deepEqual(messages.map((message) => message.id), expected);
    assert.deepEqual(cached.map((message) => message.id), expected);
    assert.deepEqual(harness.restart().loadSessionMessages("codex", sessionId).map((message) => message.id), expected);
    assert.equal(harness.state.primary.messageIndex, 4);
    harness.state.primary = { cli: "codex", tabId: "tab-1", sessionId, messageTarget: null, messageIndex: null };
    harness.state.runtimeRuns.length = 0;
    harness.controller.pruneChatMessages({ ...request, requestId: "after-completion" });
    assert.deepEqual(harness.restart().loadSessionMessages("codex", sessionId).map((message) => message.id), expected.slice(0, -1));
  } finally {
    harness.cleanup();
  }
});

test("bubble pruning rejects stale session identities, changed snapshots and final-answer upgrades", () => {
  const harness = createLifecycleHarness();
  try {
    const messages = [createMessage("changed", "assistant", "new"), { ...createMessage("final", "assistant", "old"), loopFinalSummary: true }, createMessage("ordinary", "trace", "exec safe")];
    harness.state.drafts.set("tab-1:codex", { label: null, firstPrompt: null, messages });
    const request = { type: "pruneChatMessages" as const, requestId: "stale", tabId: "tab-1", cli: "codex" as const, sessionId: "old-session", messages: messages.map(({ id }) => ({ id, content: "old" })) };
    harness.controller.pruneChatMessages(request);
    assert.equal(messages.length, 3);
    harness.controller.pruneChatMessages({ ...request, sessionId: null });
    assert.equal(messages.length, 3);
    harness.controller.pruneChatMessages({ ...request, cli: "claude", sessionId: null });
    assert.equal(messages.length, 3);
    harness.controller.pruneChatMessages({ ...request, sessionId: null, messages: [{ id: "ordinary", content: "exec safe" }] });
    assert.deepEqual(messages.map((message) => message.id), ["changed", "final"]);
  } finally {
    harness.cleanup();
  }
});

test("bubble pruning leaves memory intact and reports failure when the history cannot be written", () => {
  const harness = createLifecycleHarness({ messageDirIsFile: true });
  try {
    harness.state.tabs[0].sessionId = "blocked";
    harness.state.tabs[0].sessionIdByCli.codex = "blocked";
    const messages = [createMessage("command", "trace", "exec old")];
    harness.controller.saveSessionMessages("codex", "blocked", messages);
    const cached = harness.controller.loadSessionMessages("codex", "blocked");
    harness.controller.pruneChatMessages({ type: "pruneChatMessages", requestId: "fail", tabId: "tab-1", cli: "codex", sessionId: "blocked", messages });
    assert.equal(cached.length, 1);
    assert.match(String(harness.calls.panelMessages.at(-1)?.error), /原消息未删除/);
    assert.equal((harness.calls.panelMessages.at(-1)?.messages as ChatMessage[]).length, 1);
  } finally {
    harness.cleanup();
  }
});

test("failed pruning leaves distinct stored, live, primary and runtime arrays and the active index intact", () => {
  const harness = createLifecycleHarness({ messageDirIsFile: true });
  try {
    const sessionId = "blocked-live";
    harness.state.tabs[0].sessionId = sessionId;
    harness.state.tabs[0].sessionIdByCli.codex = sessionId;
    const original = [createMessage("old", "trace", "old command"), createMessage("active", "assistant", "running")];
    harness.controller.saveSessionMessages("codex", sessionId, original);
    const stored = harness.controller.loadSessionMessages("codex", sessionId);
    const live = original.map((message) => ({ ...message }));
    const primary = original.map((message) => ({ ...message }));
    const runtime = original.map((message) => ({ ...message }));
    harness.state.liveMessages.set("tab-1", live);
    harness.state.primary = { cli: "codex", tabId: "tab-1", sessionId, messageTarget: primary, messageIndex: 1 };
    harness.state.runtimeRuns.push({ tabId: "tab-1", cli: "codex", sessionId, messageTarget: runtime });
    harness.controller.pruneChatMessages({ type: "pruneChatMessages", requestId: "fail-live", tabId: "tab-1", cli: "codex", sessionId,
      messages: [{ id: "old", content: "old command" }] });
    for (const messages of [stored, live, primary, runtime]) {
      assert.deepEqual(messages, original);
    }
    assert.equal(harness.controller.loadSessionMessages("codex", sessionId), stored);
    assert.equal(harness.state.primary.messageIndex, 1);
    assert.equal(harness.state.primary.messageTarget, primary);
    assert.equal(harness.state.runtimeRuns[0].messageTarget, runtime);
    assert.equal(harness.calls.panelMessages.at(-1)?.messages, live);
    assert.match(String(harness.calls.panelMessages.at(-1)?.error), /原消息未删除/);
  } finally {
    harness.cleanup();
  }
});

test("cache hits preserve the array and refresh lifecycle-owned session health after live mutation", () => {
  const harness = createLifecycleHarness();
  try {
    const record = createRecord("health-cache");
    harness.state.store.codex.sessions.push(record);
    harness.controller.saveSessionMessages("codex", record.id, [createMessage("failure", "system", "执行失败")]);
    const cached = harness.controller.loadSessionMessages("codex", record.id);
    assert.equal(record.health, "abnormal");
    cached.push(createMessage("answer", "assistant", "已完成"));
    const persisted = harness.calls.persistedStores;
    assert.equal(harness.controller.loadSessionMessages("codex", record.id), cached);
    assert.equal(record.health, "normal");
    assert.equal(harness.calls.persistedStores, persisted + 1);
  } finally {
    harness.cleanup();
  }
});

test("pruned draft history keeps its deletion marker through session binding and migration", () => {
  const harness = createLifecycleHarness();
  try {
    harness.state.tabs[0] = { ...harness.state.tabs[0], cli: "claude" };
    const messages = [createMessage("user", "user", "请求"), createMessage("thinking", "assistant", "旧过程")];
    harness.state.drafts.set("tab-1:claude", { label: null, firstPrompt: null, messages });
    harness.controller.pruneChatMessages({ type: "pruneChatMessages", requestId: "draft", tabId: "tab-1", cli: "claude", sessionId: null, messages: [{ id: "thinking", content: "旧过程" }] });
    assert.deepEqual(messages.map((message) => message.id), ["user"]);
    harness.controller.attachPendingMessages("claude", "tab-1", "local_pruned-draft");
    harness.state.store.claude.sessions.push(createRecord("local_pruned-draft"));
    harness.controller.migrateLocalSessionToTargetSession("claude", "local_pruned-draft", "native-pruned-draft", { notifyPanel: false });
    let recoveries = 0;
    harness.state.recoveredClaudeMessages = () => { recoveries++; return [createMessage("revived", "assistant", "不应恢复")]; };
    assert.deepEqual(harness.restart().loadSessionMessages("claude", "native-pruned-draft").map((message) => message.id), ["user"]);
    assert.equal(recoveries, 0);
  } finally {
    harness.cleanup();
  }
});

test("Claude transcript recovery does not resurrect intentionally pruned messages after restart", () => {
  const harness = createLifecycleHarness();
  try {
    harness.state.tabs[0] = { ...harness.state.tabs[0], cli: "claude", sessionId: "claude-pruned", sessionIdByCli: { claude: "claude-pruned" } };
    const messages = [createMessage("user", "user", "请求"), createMessage("thinking", "assistant", "旧过程")];
    harness.controller.saveSessionMessages("claude", "claude-pruned", messages);
    harness.controller.pruneChatMessages({ type: "pruneChatMessages", requestId: "claude", tabId: "tab-1", cli: "claude", sessionId: "claude-pruned", messages: [{ id: "thinking", content: "旧过程" }] });
    let recoveries = 0;
    harness.state.recoveredClaudeMessages = () => { recoveries++; return messages; };
    const restarted = harness.restart();
    const reopened = restarted.loadSessionMessages("claude", "claude-pruned");
    assert.deepEqual(reopened.map((message) => message.id), ["user"]);
    restarted.saveSessionMessages("claude", "claude-pruned", reopened);
    assert.deepEqual(harness.restart().loadSessionMessages("claude", "claude-pruned").map((message) => message.id), ["user"]);
    assert.equal(recoveries, 0);
  } finally {
    harness.cleanup();
  }
});

test("draft summary metadata binds to a local session and survives migration into an existing native record", () => {
  const harness = createLifecycleHarness();
  try {
    harness.state.store.codex.sessions.push(createRecord("local_summary"), createRecord("native-summary"));
    harness.state.drafts.set("tab-1:codex", {
      label: null, firstPrompt: null, messages: [],
      taskSummary: "归纳最初任务需求", taskSummaryAttempted: true,
    });
    harness.controller.assignPendingLabel("codex", "tab-1", "local_summary");
    assert.equal(harness.state.store.codex.sessions[0].taskSummary, "归纳最初任务需求");
    assert.equal(harness.state.store.codex.sessions[0].taskSummaryAttempted, true);
    harness.controller.migrateLocalSessionToTargetSession("codex", "local_summary", "native-summary");
    const native = harness.state.store.codex.sessions.find((session) => session.id === "native-summary")!;
    assert.equal(native.taskSummary, "归纳最初任务需求");
    assert.equal(native.taskSummaryAttempted, true);
  } finally { harness.cleanup(); }
});

test("replaces an error-only session for every CLI while retaining its bubbles in the new session", () => {
  for (const cli of CLI_LIST) {
    const harness = createLifecycleHarness();
    try {
      const sessionId = `${cli}-failed`;
      const tab = harness.state.tabs[0];
      tab.cli = cli;
      tab.sessionId = sessionId;
      tab.sessionIdByCli = { [cli]: sessionId };
      harness.state.store[cli] = { currentId: sessionId, sessions: [createRecord(sessionId)] };
      const messages = [
        createMessage("question", "user", "请完成任务"),
        createMessage("failure", "trace", "error\nAuthentication failed"),
        createMessage("retry", "system", "重试失败"),
      ];
      harness.controller.saveSessionMessages(cli, sessionId, messages);
      harness.state.drafts.set(`tab-1:${cli}`, { label: "旧标签", firstPrompt: "旧请求", messages });

      assert.equal(harness.controller.prepareSessionForPromptRun(cli, sessionId, "tab-1"), null);
      assert.equal(tab.sessionId, null);
      assert.equal(tab.sessionIdByCli?.[cli], undefined);
      assert.equal(harness.state.store[cli].currentId, null);
      assert.equal(harness.state.store[cli].sessions[0].health, "abnormal");
      assert.deepEqual(harness.controller.loadSessionMessages(cli, sessionId).map((message) => message.id), ["question", "failure", "retry"]);
      assert.deepEqual(harness.calls.panelMessages[harness.calls.panelMessages.length - 1], { type: "setMessages", messages, tabId: "tab-1" });
      assert.equal(harness.state.drafts.get(`tab-1:${cli}`)?.label, null);

      const draft = harness.state.drafts.get(`tab-1:${cli}`)!;
      assert.deepEqual(draft.messages, messages);
      assert.notEqual(draft.messages, harness.controller.loadSessionMessages(cli, sessionId));
      assert.notEqual(draft.messages[0], messages[0]);
      draft.messages.push(createMessage("new-question", "user", "再次执行"));
      harness.controller.adoptSessionId(cli, `${cli}-fresh`, "tab-1");
      assert.equal(tab.sessionId, `${cli}-fresh`);
      assert.deepEqual(harness.controller.loadSessionMessages(cli, `${cli}-fresh`).map((message) => message.id), ["question", "failure", "retry", "new-question"]);
      assert.deepEqual(harness.controller.loadSessionMessages(cli, sessionId).map((message) => message.id), ["question", "failure", "retry"]);
      const storedHistory = JSON.parse(fs.readFileSync(path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, cli, `${sessionId}.json`), "utf8"));
      assert.equal(storedHistory.messages.length, messages.length);
      const newHistory = JSON.parse(fs.readFileSync(path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, cli, `${cli}-fresh.json`), "utf8"));
      assert.deepEqual(newHistory.messages.map((message: ChatMessage) => message.id), ["question", "failure", "retry", "new-question"]);
    } finally {
      harness.cleanup();
    }
  }
});

test("retains the original request across repeated failures before the CLI provides a session id", () => {
  const harness = createLifecycleHarness();
  try {
    const tab = harness.state.tabs[0];
    const messageIds: string[] = [];
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const draft = harness.state.drafts.get(`${tab.id}:codex`) ?? { label: null, firstPrompt: null, messages: [] };
      draft.messages.push(
        createMessage(`question-${attempt}`, "user", `任务 ${attempt}`),
        createMessage(`failure-${attempt}`, "system", "启动失败"),
      );
      messageIds.push(`question-${attempt}`, `failure-${attempt}`);
      harness.state.drafts.set(`${tab.id}:codex`, draft);
      harness.controller.ensureLocalSession("codex", tab.id);
      const failedSessionId = tab.sessionId!;
      assert.match(failedSessionId, /^local_/);

      assert.equal(harness.controller.prepareSessionForPromptRun("codex", failedSessionId, tab.id), null);
      assert.deepEqual(harness.state.drafts.get(`${tab.id}:codex`)?.messages.map((message) => message.id), messageIds);
      assert.deepEqual(harness.controller.loadSessionMessages("codex", failedSessionId).map((message) => message.id), messageIds);
    }

    harness.state.drafts.get(`${tab.id}:codex`)!.messages.push(createMessage("question-3", "user", "再次执行"));
    harness.controller.adoptSessionId("codex", "remote-success", tab.id);
    assert.deepEqual(harness.controller.loadSessionMessages("codex", "remote-success").map((message) => message.id), [...messageIds, "question-3"]);
    assert.deepEqual(harness.state.drafts.get(`${tab.id}:codex`)?.messages, []);
  } finally {
    harness.cleanup();
  }
});

test("主任务中断在首条助手回复前时，只有原主任务能保留异常会话", () => {
  const harness = createLifecycleHarness();
  try {
    const tab = harness.state.tabs[0];
    const cli = tab.cli;
    const sessionId = "native-before-first-reply";
    tab.sessionId = sessionId;
    tab.sessionIdByCli = { [cli]: sessionId };
    harness.state.store[cli] = { currentId: sessionId, sessions: [createRecord(sessionId)] };
    harness.controller.saveSessionMessages(cli, sessionId, [{ ...createMessage("question", "user", "继续"), taskRole: "main", loopTaskId: "original" }]);
    assert.equal(harness.controller.prepareSessionForPromptRun(cli, sessionId, tab.id, { loopMainTaskId: "original" }), sessionId);
    assert.equal(tab.sessionId, sessionId);
    assert.equal(harness.controller.prepareSessionForPromptRun(cli, sessionId, tab.id, { loopMainTaskId: "another" }), null);
  } finally { harness.cleanup(); }
});

test("首轮系统消息转草稿时只交接本标签所属主任务的临时会话", () => {
  const harness = createLifecycleHarness();
  try {
    const tab = harness.state.tabs[0];
    const sources: string[] = [];
    for (const taskId of ["other-leader", "original-leader"]) {
      const sessionId = `local_${taskId}`;
      tab.sessionId = sessionId;
      tab.sessionIdByCli = { [tab.cli]: sessionId };
      harness.state.store[tab.cli] = { currentId: sessionId, sessions: [createRecord(sessionId)] };
      harness.controller.saveSessionMessages(tab.cli, sessionId, [{ ...createMessage("seed", "system", "组长任务已启动"),
        taskRole: "main", loopTaskId: "original-leader" }]);
      assert.equal(harness.controller.prepareSessionForPromptRun(tab.cli, sessionId, tab.id, {
        loopMainTaskId: taskId, onLoopMainDraft: (source) => sources.push(source),
      }), null);
      assert.equal(tab.sessionId, null);
    }
    assert.deepEqual(sources, ["local_original-leader"]);
  } finally { harness.cleanup(); }
});

test("automatic command repair forces a fresh session even when previous history is healthy", () => {
  const harness = createLifecycleHarness();
  try {
    const tab = harness.state.tabs[0];
    tab.cli = "codex";
    tab.sessionId = "healthy-session";
    tab.sessionIdByCli = { codex: "healthy-session" };
    harness.state.store.codex = { currentId: "healthy-session", sessions: [createRecord("healthy-session")] };
    const messages = [createMessage("answer", "assistant", "已有有效答复")];
    harness.controller.saveSessionMessages("codex", "healthy-session", messages);

    assert.equal(harness.controller.prepareSessionForPromptRun("codex", "healthy-session", tab.id, { forceNewSession: true }), null);
    assert.equal(tab.sessionId, null);
    assert.equal(harness.state.store.codex.currentId, null);
    assert.deepEqual(harness.controller.loadSessionMessages("codex", "healthy-session"), messages);
    assert.deepEqual(harness.state.drafts.get(`${tab.id}:codex`)?.messages, []);
    assert.deepEqual(harness.calls.panelMessages.at(-1), { type: "setMessages", messages: [], tabId: tab.id });
    harness.state.drafts.set(`${tab.id}:codex`, { label: "旧请求", firstPrompt: "旧请求", messages });
    assert.equal(harness.controller.prepareSessionForPromptRun("codex", null, tab.id, { forceNewSession: true }), null);
    assert.equal(harness.state.drafts.get(`${tab.id}:codex`)?.label, null);
  } finally {
    harness.cleanup();
  }
});

test("backfills legacy session health and keeps normal sessions reusable after later errors", () => {
  const harness = createLifecycleHarness();
  try {
    const record = createRecord("legacy-session");
    harness.state.store.codex.sessions.push(record);
    harness.state.tabs[0].sessionId = record.id;
    harness.state.tabs[0].sessionIdByCli = { codex: record.id };
    const directory = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, `${record.id}.json`), JSON.stringify({ messages: [
      { ...createMessage("thought", "assistant", "先检查源码"), kind: "thinking" },
      createMessage("failure", "system", "执行失败"),
    ] }), "utf8");

    assert.equal(harness.controller.prepareSessionForPromptRun("codex", record.id, "tab-1"), record.id);
    assert.equal(record.health, "normal");
    assert.ok(harness.calls.persistedStores > 0);
    harness.controller.saveSessionMessages("codex", record.id, [createMessage("failure", "system", "再次失败")]);
    assert.equal(harness.controller.prepareSessionForPromptRun("codex", record.id, "tab-1"), record.id);
    assert.equal(record.health, "normal");
    assert.equal(harness.calls.persistedTabs, 0);
    assert.equal(harness.controller.prepareSessionForPromptRun("codex", null, "tab-1"), null);
  } finally {
    harness.cleanup();
  }
});

test("replacing an abnormal background target leaves the active tab and other CLI bindings untouched", () => {
  const harness = createLifecycleHarness();
  try {
    harness.state.store.codex.currentId = "foreground-session";
    harness.state.store.codex.sessions.push(createRecord("failed-background"));
    harness.state.tabs.push({
      id: "background-tab",
      cli: "codex",
      sessionId: "failed-background",
      sessionIdByCli: { codex: "failed-background", claude: "healthy-claude" },
      createdAt: 1,
    });
    harness.state.drafts.set("background-tab:claude", { label: "保留", firstPrompt: null, messages: [] });
    const failedMessages = [
      createMessage("background-question", "user", "后台任务"),
      createMessage("background-error", "system", "启动失败"),
    ];
    harness.controller.saveSessionMessages("codex", "failed-background", failedMessages);

    assert.equal(harness.controller.prepareSessionForPromptRun("codex", "failed-background", "background-tab"), null);
    assert.deepEqual(harness.state.drafts.get("background-tab:codex")?.messages, failedMessages);
    assert.deepEqual(harness.calls.panelMessages.at(-1), { type: "setMessages", messages: failedMessages, tabId: "background-tab" });
    assert.equal(harness.state.activeTabId, "tab-1");
    assert.equal(harness.state.store.codex.currentId, "foreground-session");
    assert.equal(harness.state.tabs[1].sessionIdByCli?.claude, "healthy-claude");
    assert.equal(harness.state.drafts.get("background-tab:claude")?.label, "保留");
    assert.equal(harness.controller.prepareSessionForPromptRun("codex", "missing-session", "missing-tab"), null);
    assert.equal(harness.state.tabs.length, 2);
  } finally {
    harness.cleanup();
  }
});

test("parses CLI-specific session ids and rejects local OpenCode resume ids", () => {
  const uuid = "123e4567-e89b-12d3-a456-426614174000";

  assert.equal(extractSessionId("codex", `session id: ${uuid}`), uuid);
  assert.equal(extractSessionId("claude", '{"session_id":"claude-session"}'), "claude-session");
  assert.equal(extractSessionId("opencode", '{"sessionID":"opencode-session"}'), "opencode-session");
  assert.equal(extractSessionId("codex", "no session here"), undefined);

  assert.equal(resolveCliSessionIdForResume("opencode", " local_123_abc "), null);
  assert.equal(resolveCliSessionIdForResume("codex", " local_123_abc "), "local_123_abc");
  assert.equal(resolveCliSessionIdForResume("opencode", " remote-session "), "remote-session");
  assert.equal(resolveCliSessionIdForResume("claude", "   "), null);
});

test("restores and normalizes the persisted session store from workspace state", () => {
  const harness = createLifecycleHarness();
  try {
    harness.state.globalState.set("session-store:workspace-a", {
      codex: {
        currentId: "missing-id",
        sessions: [{ ...createRecord("codex-1", ""), firstPrompt: " First prompt " }],
      },
    } satisfies Partial<SessionStore>);

    const restored = harness.controller.loadSessionStore();

    assert.equal(restored.codex.currentId, "codex-1");
    assert.equal(restored.codex.sessions[0].label, "First prompt");
    assert.equal(restored.claude.sessions.length, 0);
    assert.deepEqual(restored.pi, { currentId: null, sessions: [] });
    assert.equal(harness.state.store, restored);
    assert.equal(harness.calls.persistedStores, 1);
  } finally {
    harness.cleanup();
  }
});

test("does not replace an invalid global session index when the disk index is missing", () => {
  const harness = createLifecycleHarness();
  try {
    const invalidBackup = { codex: { currentId: 9, sessions: [] } };
    harness.state.globalState.set(`session-store:${harness.paths.workspaceKey}`, invalidBackup);

    const restored = harness.controller.loadSessionStore();

    assert.deepEqual(restored, createEmptyStore());
    assert.equal(harness.calls.persistedStores, 0);
    assert.deepEqual(harness.state.globalState.get(`session-store:${harness.paths.workspaceKey}`), invalidBackup);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-store-recovery-unavailable"));
  } finally {
    harness.cleanup();
  }
});

test("recovers a damaged active session index from valid global state without replacing or pruning uncertain data", async () => {
  const harness = createLifecycleHarness();
  try {
    const sessionId = "backup-session";
    const store = createEmptyStore();
    store.codex.currentId = sessionId;
    store.codex.sessions.push(createRecord(sessionId, "Recovered"));
    const indexPath = path.join(harness.paths.root, "sessions", `${harness.paths.workspaceKey}.json`);
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(indexPath, "{ truncated index", "utf8");
    const damagedIndex = fs.readFileSync(indexPath, "utf8");
    harness.state.globalState.set(`session-store:${harness.paths.workspaceKey}`, store);

    const messageDir = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex");
    fs.mkdirSync(messageDir, { recursive: true });
    const messagePath = path.join(messageDir, `${sessionId}.json`);
    fs.writeFileSync(messagePath, JSON.stringify({ messages: [createMessage("kept", "user", "Keep this") ] }), "utf8");

    const restored = harness.controller.loadSessionStore();
    assert.equal(restored.codex.currentId, sessionId);
    assert.equal(restored.codex.sessions[0]?.id, sessionId);
    assert.equal(harness.calls.persistedStores, 0);

    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();

    assert.equal(fs.readFileSync(indexPath, "utf8"), damagedIndex);
    assert.equal(fs.existsSync(messagePath), true);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-store-recovered-from-global-state"));
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-retention-workspace-skipped"));
  } finally {
    harness.cleanup();
  }
});

test("retention cleanup preserves messages when both the index and its backup are untrustworthy", async () => {
  const harness = createLifecycleHarness();
  try {
    const workspace = harness.paths.workspaceKey;
    const indexPath = path.join(harness.paths.root, "sessions", `${workspace}.json`);
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(indexPath, "not-json", "utf8");
    const messageDir = path.join(harness.paths.messageDirRoot, workspace, "codex");
    fs.mkdirSync(messageDir, { recursive: true });
    const messagePath = path.join(messageDir, "unconfirmed-live-session.json");
    fs.writeFileSync(messagePath, JSON.stringify({ messages: [createMessage("live", "user", "Live") ] }), "utf8");
    const invalidBackup = { codex: { currentId: 7, sessions: [] } };
    harness.state.globalState.set(`session-store:${workspace}`, invalidBackup);

    const restored = harness.controller.loadSessionStore();
    assert.deepEqual(restored, createEmptyStore());
    assert.equal(harness.calls.persistedStores, 0);

    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();

    assert.equal(fs.readFileSync(indexPath, "utf8"), "not-json");
    assert.equal(fs.existsSync(messagePath), true);
    assert.deepEqual(harness.state.globalState.get(`session-store:${workspace}`), invalidBackup);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-retention-workspace-skipped"));
  } finally {
    harness.cleanup();
  }
});

test("persists a pending run by creating and adopting a local session", () => {
  const harness = createLifecycleHarness();
  try {
    const pending = createMessage("pending-1", "user", "Start an unsaved run");
    harness.state.primary = {
      cli: "codex",
      sessionId: null,
      tabId: "tab-1",
      messageTarget: [pending],
    };
    harness.state.primaryRunTabId = "tab-1";

    harness.controller.persistActiveMessages();

    const sessionId = harness.state.store.codex.currentId;
    assert.match(sessionId ?? "", /^local_/);
    assert.equal(harness.state.tabs[0].sessionId, sessionId);
    assert.equal(harness.state.tabs[0].sessionIdByCli.codex, sessionId);
    assert.deepEqual(harness.controller.loadSessionMessages("codex", sessionId!), [
      { ...pending, sequence: 0 },
    ]);
    assert.deepEqual(harness.state.drafts.get("tab-1:codex")?.messages, []);
  } finally {
    harness.cleanup();
  }
});

test("adopting a server session advances tabs, active runs, labels, and runtime references", () => {
  const harness = createLifecycleHarness();
  try {
    harness.state.store.codex.sessions.push(createRecord("remote-1"));
    harness.state.tabs[0] = {
      ...harness.state.tabs[0],
      cli: "claude",
      sessionId: "old-claude",
      sessionIdByCli: { claude: "old-claude" },
    };
    harness.state.primary = {
      cli: "codex",
      sessionId: null,
      tabId: "tab-1",
      messageTarget: [createMessage("active-1", "user", "Active prompt")],
    };
    harness.state.primaryRunTabId = "tab-1";
    harness.state.runtimeRuns.push({
      tabId: "tab-1",
      cli: "codex",
      sessionId: null,
      messageTarget: [createMessage("runtime-1", "assistant", "Runtime answer")],
    });
    harness.state.drafts.set("tab-1:codex", {
      label: "Useful label",
      firstPrompt: "First remote prompt",
      messages: [],
    });

    harness.controller.adoptSessionId("codex", "remote-1", "tab-1");

    assert.equal(harness.state.store.codex.currentId, "remote-1");
    assert.equal(harness.state.tabs[0].cli, "codex");
    assert.equal(harness.state.tabs[0].sessionId, "remote-1");
    assert.equal(harness.state.store.codex.sessions[0].label, "Useful label");
    assert.equal(harness.state.store.codex.sessions[0].firstPrompt, "First remote prompt");
    assert.equal(harness.state.primary.sessionId, "remote-1");
    assert.equal(harness.state.runtimeRuns[0].sessionId, "remote-1");
    assert.equal(harness.state.primary.messageTarget?.[0].id, "runtime-1");
    assert.equal(harness.calls.persistedTabs, 1);
  } finally {
    harness.cleanup();
  }
});

test("migrates a local session into its remote target without losing messages or bindings", async () => {
  const harness = createLifecycleHarness();
  try {
    const localId = "local_100_abc";
    const targetId = "remote-1";
    harness.state.store.codex.sessions.push(createRecord(localId, "Local"), createRecord(targetId, "Remote"));
    harness.state.store.codex.currentId = localId;
    harness.state.tabs[0].sessionId = localId;
    harness.state.tabs[0].sessionIdByCli = { codex: localId };
    harness.state.primary = { cli: "codex", sessionId: localId, tabId: "tab-1", messageTarget: [] };
    harness.state.runtimeRuns.push({ tabId: "tab-1", cli: "codex", sessionId: localId, messageTarget: [] });
    harness.controller.saveSessionMessages("codex", localId, [createMessage("local-message", "user", "Local work")]);
    harness.controller.saveSessionMessages("codex", targetId, [createMessage("target-message", "assistant", "Remote work")]);

    const sourcePath = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex", `${localId}.json`);
    harness.controller.upsertInteractiveMapping("codex", localId, targetId);
    assert.equal(harness.controller.migrateLocalSessionToTargetSession("codex", localId, targetId), true);
    assert.equal(fs.existsSync(sourcePath), true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(fs.existsSync(sourcePath), false);
    assert.equal(harness.state.meta.byCli?.codex?.[localId], undefined);

    assert.deepEqual(harness.state.store.codex.sessions.map((session) => session.id), [targetId]);
    assert.equal(harness.state.store.codex.currentId, targetId);
    assert.equal(harness.state.tabs[0].sessionId, targetId);
    assert.equal(harness.state.runtimeRuns[0].sessionId, targetId);
    assert.deepEqual(
      harness.controller.loadSessionMessages("codex", targetId).map((message) => message.id),
      ["target-message", "local-message"],
    );

    const persistedCount = harness.calls.persistedStores;
    harness.controller.migrateLocalSessionToTargetSession("codex", "", targetId);
    assert.equal(harness.calls.persistedStores, persistedCount);
  } finally {
    harness.cleanup();
  }
});

test("unreadable source or target history blocks migration even when both histories are cached", (t) => {
  const harness = createLifecycleHarness();
  try {
    const source = "local_read_error";
    const target = "native-read-error";
    const messagePath = (id: string) => path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex", `${id}.json`);
    harness.state.store.codex.sessions.push(createRecord(source), createRecord(target));
    harness.state.store.codex.currentId = source;
    harness.controller.upsertInteractiveMapping("codex", source, target);
    harness.controller.saveSessionMessages("codex", source, [createMessage("local", "user", "Local")]);
    harness.controller.saveSessionMessages("codex", target, [createMessage("remote", "assistant", "Remote")]);

    for (const [id, invalid] of [[source, "{ broken"], [target, '{"messages":[null]}']]) {
      const previous = fs.readFileSync(messagePath(id), "utf8");
      fs.writeFileSync(messagePath(id), invalid);
      assert.equal(harness.controller.repairSupersededLocalSession("codex", source), source);
      assert.equal(fs.readFileSync(messagePath(id), "utf8"), invalid);
      fs.writeFileSync(messagePath(id), previous);
    }
    const realFs = require("node:fs") as typeof fs;
    const readFileSync = realFs.readFileSync;
    let blockedPath = messagePath(source);
    t.mock.method(realFs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
      if (args[0] === blockedPath) throw Object.assign(new Error("synthetic EACCES"), { code: "EACCES" });
      return readFileSync(...args);
    });
    assert.equal(harness.controller.repairSupersededLocalSession("codex", source), source);
    blockedPath = messagePath(target);
    assert.equal(harness.controller.repairSupersededLocalSession("codex", source), source);
    assert.equal(harness.state.store.codex.currentId, source);
    assert.deepEqual(harness.state.store.codex.sessions.map((record) => record.id), [source, target]);
    assert.equal(harness.state.meta.byCli?.codex?.[source]?.threadId, target);
    assert.equal(harness.calls.logs.some((entry) => entry.event === "session-local-promoted"), false);
  } finally {
    harness.cleanup();
  }
});

test("migration preserves the source across target and index write failures and retries from disk without duplicates", async (t) => {
  const harness = createLifecycleHarness();
  try {
    const source = "local_write_error";
    const target = "native-write-error";
    const messagePath = (id: string) => path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex", `${id}.json`);
    const indexPath = path.join(harness.paths.root, "sessions", `${harness.paths.workspaceKey}.json`);
    const backupKey = `session-store:${harness.paths.workspaceKey}`;
    harness.state.store.codex.sessions.push(createRecord(source), createRecord(target));
    harness.state.store.codex.currentId = source;
    harness.state.tabs[0].sessionId = source;
    harness.state.tabs[0].sessionIdByCli.codex = source;
    harness.controller.upsertInteractiveMapping("codex", source, target);
    harness.controller.saveSessionMessages("codex", source, [
      createMessage("local", "user", "Local"),
      createMessage("", "trace", "same legacy entry"),
      createMessage("", "trace", "same legacy entry"),
    ]);
    harness.controller.saveSessionMessages("codex", target, [createMessage("remote", "assistant", "Remote")]);
    fs.mkdirSync(path.dirname(indexPath));
    fs.writeFileSync(indexPath, JSON.stringify(harness.state.store));
    harness.state.globalState.set(backupKey, structuredClone(harness.state.store));
    const originalIndex = fs.readFileSync(indexPath, "utf8");
    const originalSource = fs.readFileSync(messagePath(source), "utf8");
    const originalTarget = fs.readFileSync(messagePath(target), "utf8");

    const realFs = require("node:fs") as typeof fs;
    const realRename = realFs.renameSync;
    let blockedPath = messagePath(target);
    const rename = t.mock.method(realFs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
      if (to === blockedPath) throw Object.assign(new Error("synthetic ENOSPC"), { code: "ENOSPC" });
      realRename(from, to);
    });
    assert.equal(harness.controller.migrateLocalSessionToTargetSession("codex", source, target), false);
    assert.equal(fs.readFileSync(messagePath(target), "utf8"), originalTarget);
    blockedPath = indexPath;
    assert.equal(harness.controller.repairSupersededLocalSession("codex", source), source);
    assert.equal(fs.readFileSync(indexPath, "utf8"), originalIndex);
    assert.equal(fs.readFileSync(messagePath(source), "utf8"), originalSource);
    assert.equal(harness.state.tabs[0].sessionId, source);
    assert.equal(harness.state.meta.byCli?.codex?.[source]?.threadId, target);
    assert.equal(harness.calls.logs.some((entry) => entry.event === "session-local-promoted"), false);
    rename.mock.restore();

    const restarted = harness.restart();
    harness.state.store = restarted.loadSessionStore();
    assert.equal(restarted.repairSupersededLocalSession("codex", source), target);
    assert.equal(JSON.parse(fs.readFileSync(indexPath, "utf8")).codex.currentId, target);
    assert.equal(harness.state.tabs[0].sessionId, target);
    assert.deepEqual(harness.restart().loadSessionMessages("codex", target).map((message) => message.content),
      ["Remote", "Local", "same legacy entry", "same legacy entry"]);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(fs.existsSync(messagePath(source)), false);
    assert.equal(harness.state.meta.byCli?.codex?.[source], undefined);
  } finally {
    harness.cleanup();
  }
});

test("a live-only source remains recoverable when the target write fails", (t) => {
  const harness = createLifecycleHarness();
  try {
    const source = "local_only_in_memory";
    const target = "native-unwritable";
    const sessionDir = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex");
    const sourcePath = path.join(sessionDir, `${source}.json`);
    const targetPath = path.join(sessionDir, `${target}.json`);
    harness.state.store.codex.sessions.push(createRecord(source));
    harness.state.store.codex.currentId = source;
    harness.controller.upsertInteractiveMapping("codex", source, target);
    const sourceMessages = [createMessage("live", "user", "Still recoverable")];
    const realFs = require("node:fs") as typeof fs;
    const renameSync = realFs.renameSync;
    t.mock.method(realFs, "renameSync", (from: fs.PathLike, to: fs.PathLike) => {
      if (to === targetPath) throw Object.assign(new Error("synthetic ENOSPC"), { code: "ENOSPC" });
      renameSync(from, to);
    });

    assert.equal(harness.controller.migrateLocalSessionToTargetSession("codex", source, target, { sourceMessages }), false);
    assert.equal(JSON.parse(fs.readFileSync(sourcePath, "utf8")).messages[0].id, "live");
    assert.equal(harness.state.store.codex.currentId, source);
    assert.equal(harness.state.meta.byCli?.codex?.[source]?.threadId, target);
  } finally {
    harness.cleanup();
  }
});

test("a failed backup update retains the old history and mapping for recovery", async () => {
  const harness = createLifecycleHarness();
  try {
    const source = "local_backup_error";
    const target = "native-backup-error";
    const messagePath = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex", `${source}.json`);
    const backupKey = `session-store:${harness.paths.workspaceKey}`;
    harness.state.store.codex.sessions.push(createRecord(source));
    harness.state.store.codex.currentId = source;
    harness.controller.upsertInteractiveMapping("codex", source, target);
    harness.controller.saveSessionMessages("codex", source, [createMessage("local", "user", "Local")]);
    harness.state.globalState.set(backupKey, structuredClone(harness.state.store));
    harness.state.failGlobalStateUpdates = true;
    assert.equal(harness.controller.migrateLocalSessionToTargetSession("codex", source, target), true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(fs.existsSync(messagePath), true);
    assert.equal(harness.state.meta.byCli?.codex?.[source]?.threadId, target);
    assert.equal(harness.calls.logs.some((entry) => entry.event === "session-migration-cleanup-deferred"), true);

    harness.state.failGlobalStateUpdates = false;
    const restarted = harness.restart();
    harness.state.store = restarted.loadSessionStore();
    assert.equal(restarted.repairSupersededLocalSession("codex", source), target);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(fs.existsSync(messagePath), false);
    assert.deepEqual(harness.restart().loadSessionMessages("codex", target).map((message) => message.id), ["local"]);
  } finally {
    harness.cleanup();
  }
});

test("an optimistic backup update cannot let retention remove a recovery source", async () => {
  const harness = createLifecycleHarness();
  try {
    const source = "local_optimistic_backup";
    const target = "native-optimistic-backup";
    const sourcePath = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex", `${source}.json`);
    harness.state.store.codex.sessions.push(createRecord(source));
    harness.controller.upsertInteractiveMapping("codex", source, target);
    harness.controller.saveSessionMessages("codex", source, [createMessage("local", "user", "Local")]);
    harness.state.updateBackupBeforeFailure = true;
    harness.state.failGlobalStateUpdates = true;
    assert.equal(harness.controller.migrateLocalSessionToTargetSession("codex", source, target), true);
    await new Promise<void>((resolve) => setImmediate(resolve));
    harness.state.failGlobalStateUpdates = false;

    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();

    assert.equal(fs.existsSync(sourcePath), true);
    assert.equal(harness.state.meta.byCli?.codex?.[source]?.threadId, target);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-retention-workspace-skipped"));

    assert.equal(harness.controller.repairSupersededLocalSession("codex", source), target);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(fs.existsSync(sourcePath), false);
  } finally {
    harness.cleanup();
  }
});

test("backup completion after a workspace switch leaves both workspaces' source files alone", async () => {
  const harness = createLifecycleHarness();
  try {
    const source = "local_switch";
    const target = "native-switch";
    const messagePath = (workspace: string) => path.join(harness.paths.messageDirRoot, workspace, "codex", `${source}.json`);
    harness.state.store.codex.sessions.push(createRecord(source));
    harness.controller.upsertInteractiveMapping("codex", source, target);
    harness.controller.saveSessionMessages("codex", source, [createMessage("a", "user", "A")]);
    harness.state.activeWorkspaceKey = "workspace-b";
    harness.controller.saveSessionMessages("codex", source, [createMessage("b", "user", "B")]);
    harness.state.activeWorkspaceKey = harness.paths.workspaceKey;

    assert.equal(harness.controller.migrateLocalSessionToTargetSession("codex", source, target), true);
    harness.state.activeWorkspaceKey = "workspace-b";
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(fs.existsSync(messagePath(harness.paths.workspaceKey)), true);
    assert.equal(JSON.parse(fs.readFileSync(messagePath("workspace-b"), "utf8")).messages[0].content, "B");
    assert.equal(harness.state.meta.byCli?.codex?.[source]?.threadId, target);
  } finally {
    harness.cleanup();
  }
});

test("a retention commit overtaken by migration does not delete the new target", async () => {
  const harness = createLifecycleHarness();
  try {
    const source = "local_retention_race";
    const target = "native-retention-race";
    const indexPath = path.join(harness.paths.root, "sessions", `${harness.paths.workspaceKey}.json`);
    const targetPath = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex", `${target}.json`);
    harness.state.store.codex.sessions.push(createRecord(source));
    harness.controller.saveSessionMessages("codex", source, [createMessage("local", "user", "Local")]);
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(indexPath, JSON.stringify(harness.state.store), "utf8");

    const retention = harness.controller.cleanupSessionRetentionAcrossWorkspaces();
    assert.equal(harness.controller.migrateLocalSessionToTargetSession("codex", source, target), true);
    await retention;

    assert.equal(JSON.parse(fs.readFileSync(targetPath, "utf8")).messages[0].id, "local");
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-retention-cleanup-skipped"));
  } finally {
    harness.cleanup();
  }
});

test("repairs mapped local histories in one batch and migrates records into absent targets", () => {
  const harness = createLifecycleHarness();
  try {
    const pairs = [
      ["local_batch_one", "native_batch_one"],
      ["local_batch_two", "native_batch_two"],
    ] as const;
    for (const [localId, targetId] of pairs) {
      harness.state.store.codex.sessions.push(createRecord(localId, `Local ${localId}`));
      harness.controller.saveSessionMessages("codex", localId, [createMessage(`${localId}-message`, "user", localId)]);
      harness.controller.upsertInteractiveMapping("codex", localId, targetId);
    }

    harness.controller.repairSupersededLocalSessions({ notifyPanel: false });

    assert.deepEqual(
      harness.state.store.codex.sessions.map((session) => session.id).filter((id) => id.startsWith("native_")),
      pairs.map(([, targetId]) => targetId),
    );
    for (const [localId, targetId] of pairs) {
      assert.equal(harness.state.store.codex.sessions.some((session) => session.id === localId), false);
      assert.deepEqual(harness.controller.loadSessionMessages("codex", targetId).map((message) => message.id), [`${localId}-message`]);
    }

    const beforeNoop = harness.calls.persistedStores;
    assert.equal(harness.controller.repairSupersededLocalSession("codex", "local_without_record", { notifyPanel: false }), "local_without_record");
    harness.controller.migrateLocalSessionToTargetSession("codex", "local_without_record", "native_without_record", { notifyPanel: false });
    assert.equal(harness.calls.persistedStores, beforeNoop);
  } finally {
    harness.cleanup();
  }
});

test("history repair keeps pruning provenance from the lifecycle repository", () => {
  const harness = createLifecycleHarness();
  try {
    const localId = "local_repair_pruned";
    const targetId = "native_repair_pruned";
    harness.state.store.claude.sessions.push(createRecord(localId), createRecord(targetId));
    harness.state.tabs[0].cli = "claude";
    harness.state.tabs[0].sessionId = localId;
    harness.state.tabs[0].sessionIdByCli = { claude: localId };
    harness.state.drafts.set("tab-1:claude", {
      label: "Kept draft label",
      firstPrompt: "Kept first prompt",
      messages: [],
    });
    harness.controller.saveSessionMessages("claude", localId, [
      createMessage("kept-message", "user", "Kept content"),
      createMessage("remove-message", "assistant", "Removed content"),
    ]);
    harness.controller.pruneChatMessages({
      type: "pruneChatMessages",
      requestId: "repair-prune",
      tabId: "tab-1",
      cli: "claude",
      sessionId: localId,
      messages: [{ id: "remove-message", content: "Removed content" }],
    });
    harness.controller.upsertInteractiveMapping("claude", localId, targetId);

    assert.equal(harness.controller.repairSupersededLocalSession("claude", localId, { notifyPanel: false }), targetId);

    const targetFile = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "claude", `${targetId}.json`);
    assert.equal(JSON.parse(fs.readFileSync(targetFile, "utf8")).retentionPruned, true);
    assert.deepEqual(harness.controller.loadSessionMessages("claude", targetId).map((message) => message.id), ["kept-message"]);
    assert.equal(harness.state.tabs[0].sessionId, targetId);
    assert.equal(harness.state.drafts.get("tab-1:claude")?.label, "Kept draft label");
  } finally {
    harness.cleanup();
  }
});

test("session adoption reuses its lifecycle repository and preserves pruned drafts and active references", () => {
  const harness = createLifecycleHarness();
  try {
    const sessionId = "native-adopted";
    const messages = [
      createMessage("prompt", "user", "First prompt"),
      { ...createMessage("thinking", "assistant", "Discarded thinking"), kind: "thinking" as const },
      createMessage("active", "assistant", "Active answer"),
    ];
    const tab = harness.state.tabs[0];
    tab.cli = "claude";
    harness.state.store.claude.sessions.push(createRecord(sessionId));
    harness.state.drafts.set("tab-1:claude", { label: "Draft label", firstPrompt: "First prompt", messages });
    harness.state.primaryRunTabId = tab.id;
    harness.state.primary = { cli: "claude", tabId: tab.id, sessionId: null, messageTarget: messages, messageIndex: 2 };
    const run = { cli: "claude" as const, tabId: tab.id, sessionId: null, messageTarget: messages };
    harness.state.runtimeRuns.push(run);
    harness.controller.pruneChatMessages({
      type: "pruneChatMessages", requestId: "adoption-prune", tabId: tab.id, cli: "claude", sessionId: null,
      messages: [{ id: "thinking", content: "Discarded thinking" }],
    });
    // Adoption must sync the active arrays before attaching the stale pending draft.
    const draft = harness.state.drafts.get("tab-1:claude")!;
    draft.messages = [createMessage("stale", "user", "Stale draft")];
    tab.cli = "codex";
    tab.sessionId = "other-cli-session";
    tab.sessionIdByCli.codex = "other-cli-session";
    assert.equal(harness.calls.messageCacheReads, 1);

    harness.controller.adoptSessionId("claude", sessionId, tab.id);

    // Reading the repository dependency again would reveal a rebuilt controller.
    assert.equal(harness.calls.messageCacheReads, 1);
    const stored = harness.controller.loadSessionMessages("claude", sessionId);
    assert.deepEqual(stored, [messages[0], messages[1]]);
    assert.deepEqual(stored.map((message) => message.id), ["prompt", "active"]);
    assert.equal(harness.state.primary.sessionId, sessionId);
    assert.equal(harness.state.primary.messageTarget, stored);
    assert.equal(harness.state.primary.messageIndex, 1);
    assert.equal(run.sessionId, sessionId);
    assert.equal(run.messageTarget, stored);
    assert.equal(tab.cli, "claude");
    assert.equal(tab.sessionId, sessionId);
    assert.deepEqual(tab.sessionIdByCli, { codex: "other-cli-session", claude: sessionId });
    assert.equal(harness.state.store.claude.currentId, sessionId);
    assert.equal(harness.state.store.claude.sessions[0].label, "Draft label");
    assert.equal(harness.state.store.claude.sessions[0].firstPrompt, "First prompt");
    assert.deepEqual(draft, { label: null, firstPrompt: null, messages: [] });
    assert.equal(harness.calls.persistedTabs, 1);
    assert.equal(harness.calls.panelStates, 2);
    const messageFile = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "claude", `${sessionId}.json`);
    assert.equal(JSON.parse(fs.readFileSync(messageFile, "utf8")).retentionPruned, true);
    assert.deepEqual(harness.restart().loadSessionMessages("claude", sessionId), stored);
  } finally {
    harness.cleanup();
  }
});

test("persists the Pi native session file separately from UI session identity", () => {
  const harness = createLifecycleHarness();
  try {
    const uiSessionId = "pi-ui-session";
    const sessionFile = path.join(harness.paths.root, "native", "pi-session.jsonl");
    harness.controller.upsertInteractiveMapping("pi", uiSessionId, sessionFile);

    // Match the JSON round trip used by the extension on reload.
    harness.state.meta = JSON.parse(JSON.stringify(harness.state.meta));
    const restarted = harness.restart();
    assert.equal(restarted.resolveInteractiveMappedId("pi", uiSessionId), sessionFile);
    assert.equal(restarted.resolveInteractiveMappedId("codex", uiSessionId), uiSessionId);

    restarted.deleteInteractiveMapping("pi", uiSessionId);
    assert.equal(harness.restart().resolveInteractiveMappedId("pi", uiSessionId), uiSessionId);
  } finally {
    harness.cleanup();
  }
});

test("keeps interactive mappings CLI-specific and recovers from Claude transcript errors", () => {
  const harness = createLifecycleHarness();
  try {
    harness.controller.upsertInteractiveMapping("codex", "local-codex", "thread-1", {
      freezePrevious: "thread-0",
      codexSelection: { configId: "config-a", model: "gpt-5.5" },
    });
    harness.controller.upsertInteractiveMapping("claude", "local-claude", "session-1");

    assert.equal(harness.controller.resolveInteractiveMappedId("codex", "local-codex"), "thread-1");
    assert.deepEqual(harness.controller.resolveCodexInteractiveSelection("local-codex"), {
      configId: "config-a",
      model: "gpt-5.5",
    });
    assert.equal(harness.controller.resolveInteractiveMappedId("claude", "local-claude"), "session-1");
    assert.equal(harness.controller.resolveCodexInteractiveSelection("local-claude"), null);
    assert.equal(harness.controller.resolveInteractiveMappedId("opencode", "local-opencode"), "local-opencode");

    const claudeDir = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "claude");
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, "claude-1.json"),
      JSON.stringify({ messages: [createMessage("question", "user", "Recover this")] }),
      "utf8",
    );
    harness.state.recoveredClaudeMessages = () => {
      throw new Error("transcript unavailable");
    };

    assert.equal(harness.controller.loadSessionMessages("claude", "claude-1")[0].id, "question");
    assert.ok(harness.calls.logs.some((entry) => entry.event === "claude-session-recover-failed"));

    fs.writeFileSync(
      path.join(claudeDir, "claude-2.json"),
      JSON.stringify({ messages: [createMessage("recoverable", "user", "Recover this successfully")] }),
      "utf8",
    );
    harness.state.recoveredClaudeMessages = () => [createMessage("recovered", "assistant", "Recovered answer")];
    assert.equal(harness.controller.loadSessionMessages("claude", "claude-2")[0].id, "recovered");
    assert.ok(harness.calls.logs.some((entry) => entry.event === "claude-session-recovered-from-transcript"));

    fs.writeFileSync(
      path.join(claudeDir, "claude-write-fails.json"),
      JSON.stringify({ messages: [createMessage("write-fails", "user", "Recover but fail to persist")] }),
      "utf8",
    );
    const fsModule = require("fs") as typeof import("fs");
    const originalWriteFileSync = fsModule.writeFileSync;
    fsModule.writeFileSync = ((target: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, options?: fs.WriteFileOptions) => {
      if (String(target).endsWith("claude-write-fails.json")) {
        throw new Error("mock recovered write failure");
      }
      return originalWriteFileSync(target, data, options);
    }) as typeof fs.writeFileSync;
    try {
      assert.equal(harness.controller.loadSessionMessages("claude", "claude-write-fails")[0].id, "recovered");
    } finally {
      fsModule.writeFileSync = originalWriteFileSync;
    }
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-messages-write-error"));

    fs.writeFileSync(
      path.join(claudeDir, "claude-non-error.json"),
      JSON.stringify({ messages: [createMessage("non-error", "user", "Recover with non-error throw")] }),
      "utf8",
    );
    harness.state.recoveredClaudeMessages = () => {
      throw "string transcript failure";
    };
    assert.equal(harness.controller.loadSessionMessages("claude", "claude-non-error")[0].id, "non-error");

    fs.writeFileSync(
      path.join(claudeDir, "claude-assistant.json"),
      JSON.stringify({ messages: [createMessage("already-answer", "assistant", "Already answered")] }),
      "utf8",
    );
    assert.equal(harness.controller.loadSessionMessages("claude", "claude-assistant")[0].id, "already-answer");

    fs.writeFileSync(
      path.join(claudeDir, "claude-blank-user.json"),
      JSON.stringify({ messages: [createMessage("blank-user", "user", "   ")] }),
      "utf8",
    );
    assert.equal(harness.controller.loadSessionMessages("claude", "claude-blank-user")[0].id, "blank-user");

    harness.controller.deleteInteractiveMapping("claude", "local-claude");
    assert.equal(harness.state.meta.byCli?.claude?.["local-claude"], undefined);
  } finally {
    harness.cleanup();
  }
});

test("surfaces missing, live, draft, and failed session-message loads to the panel", () => {
  const harness = createLifecycleHarness();
  try {
    harness.state.activeTabId = null;
    harness.controller.sendSessionMessagesToPanel("codex", "ignored");
    assert.deepEqual(harness.calls.panelMessages.pop(), { type: "setMessages", messages: [], tabId: null });

    harness.state.activeTabId = "tab-1";
    const live = [createMessage("live-1", "assistant", "Still running")];
    harness.state.liveMessages.set("tab-1", live);
    harness.controller.sendSessionMessagesToPanel("codex", "session-1");
    assert.deepEqual(harness.calls.panelMessages.pop(), { type: "setMessages", messages: live, tabId: "tab-1" });

    harness.state.liveMessages.clear();
    harness.state.drafts.set("tab-1:codex", { label: null, firstPrompt: null, messages: [createMessage("draft-1", "user", "Draft")] });
    harness.controller.sendSessionMessagesToPanel("codex", null);
    assert.equal((harness.calls.panelMessages.pop()?.messages as ChatMessage[])[0].id, "draft-1");

    harness.controller.saveSessionMessages("codex", "normal-session", [
      createMessage("normal-1", "assistant", "Normal answer"),
      { id: "normal-2", content: "Recovered malformed role", createdAt: 100 } as ChatMessage,
    ]);
    harness.controller.sendSessionMessagesToPanel("codex", "normal-session");
    const delivered = harness.calls.panelMessages.pop()?.messages as ChatMessage[];
    assert.deepEqual(delivered.map((message) => message.id), ["normal-1", "normal-2"]);
    assert.ok(!harness.calls.logs.some((entry) => entry.event.startsWith("setMessages-")));

    const codexDir = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex");
    fs.mkdirSync(codexDir, { recursive: true });
    fs.writeFileSync(
      path.join(codexDir, "from-disk.json"),
      JSON.stringify({ messages: [createMessage("from-disk", "assistant", "Loaded from disk")] }),
      "utf8",
    );
    harness.controller.sendSessionMessagesToPanel("codex", "from-disk");
    assert.equal((harness.calls.panelMessages.at(-1)?.messages as ChatMessage[])[0]?.id, "from-disk");

    fs.writeFileSync(path.join(codexDir, "broken.json"), "{not-json", "utf8");
    harness.controller.sendSessionMessagesToPanel("codex", "broken");

    const lastMessageIndex = harness.calls.panelMessages.length - 1;
    assert.equal((harness.calls.panelMessages[lastMessageIndex - 1]?.messages as ChatMessage[]).length, 0);
    assert.equal(harness.calls.panelMessages[lastMessageIndex]?.type, "sessionLoadError");
    assert.equal(harness.calls.surfacedLoadErrors.length, 1);
    assert.ok(harness.calls.logs.some((entry) => entry.level === "error" && entry.event === "session-load-surface-error"));
  } finally {
    harness.cleanup();
  }
});

test("keeps in-memory messages usable when isolated message persistence fails", () => {
  const harness = createLifecycleHarness({ messageDirIsFile: true });
  try {
    const message = createMessage("memory-only", "user", "Do not lose this");

    harness.controller.saveSessionMessages("opencode", "op-1", [message]);

    assert.deepEqual(harness.controller.loadSessionMessages("opencode", "op-1"), [
      { ...message, sequence: 0 },
    ]);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-messages-write-error"));
  } finally {
    harness.cleanup();
  }
});

test("manages session artifacts, draft adoption, retention, and process title through public lifecycle methods", async () => {
  const harness = createLifecycleHarness();
  const originalTitle = process.title;
  try {
    harness.state.store.codex.sessions.push(createRecord("session-1", "Unnamed"));
    harness.state.drafts.set("tab-1:codex", {
      label: null,
      firstPrompt: "First prompt",
      messages: [createMessage("pending-1", "user", "Pending")],
    });
    harness.controller.assignPendingLabel("codex", "tab-1", "session-1");
    assert.equal(harness.state.store.codex.sessions[0].firstPrompt, "First prompt");

    harness.state.drafts.set("tab-1:codex", {
      label: "Draft label",
      firstPrompt: "Second prompt",
      messages: [createMessage("pending-2", "assistant", "Pending answer")],
    });
    harness.controller.assignPendingLabel("codex", "tab-1", "session-1");
    harness.controller.attachPendingMessages("codex", "tab-1", "session-1");
    assert.equal(harness.state.store.codex.sessions[0].label, "Draft label");
    assert.equal(harness.controller.loadSessionMessages("codex", "session-1").length, 1);

    harness.state.tabs[0].sessionId = "session-1";
    harness.state.tabs[0].sessionIdByCli = { codex: "session-1" };
    harness.controller.replaceConversationTabSessionReferences("codex", "session-1", "session-2");
    assert.equal(harness.state.tabs[0].sessionId, "session-2");
    harness.controller.replaceConversationTabSessionReferences("codex", "session-2", "session-2");

    harness.controller.upsertInteractiveMapping("codex", "local_123_mapped", "remote-mapped");
    assert.equal(harness.controller.findSupersedingLocalSessionTarget("codex", "local_123_mapped"), "remote-mapped");
    assert.equal(harness.controller.findSupersedingLocalSessionTarget("codex", "remote-mapped"), null);
    assert.equal(harness.controller.repairSupersededLocalSession("codex", "local_123_mapped", { notifyPanel: false }), "remote-mapped");
    harness.state.store.codex.sessions.push(createRecord("local_321_batch", "Batch Local"), createRecord("remote-batch", "Batch Remote"));
    harness.controller.saveSessionMessages("codex", "local_321_batch", [createMessage("batch-local", "user", "Batch local")]);
    harness.controller.upsertInteractiveMapping("codex", "local_321_batch", "remote-batch");
    harness.controller.repairSupersededLocalSessions({ notifyPanel: false });
    assert.equal(harness.state.store.codex.sessions.some((session) => session.id === "local_321_batch"), false);

    harness.state.primary = {
      cli: "codex",
      sessionId: null,
      tabId: "tab-1",
      messageTarget: [createMessage("primary-pending", "user", "Primary")],
    };
    harness.state.primaryRunTabId = "tab-1";
    harness.state.runtimeRuns.push({
      tabId: "tab-1",
      cli: "codex",
      sessionId: null,
      messageTarget: [createMessage("runtime-pending", "assistant", "Runtime")],
    });
    harness.controller.syncPendingDraftMessagesForSessionAdoption("codex", null);
    harness.controller.syncPendingDraftMessagesForSessionAdoption("codex", "tab-1");
    assert.equal(harness.state.drafts.get("tab-1:codex")?.messages[0]?.id, "runtime-pending");

    harness.state.processTitle = {
      activeRunId: "run-1",
      activeCliForRun: "codex",
      activeProcessTitleRunId: "run-1",
      activeProcessTitleBase: null,
    };
    harness.controller.applyProcessTitle("run-1", "codex", "session-1");
    assert.match(process.title, /codex/i);
    harness.controller.updateProcessTitle("codex", "session-2");
    assert.match(process.title, /session-2/u);
    harness.controller.applyProcessTitle("run-null-session", "codex", null);
    assert.match(process.title, /run-null-session/u);
    harness.controller.restoreProcessTitle();
    assert.equal(process.title, originalTitle);

    harness.controller.sendSessionLoadErrorToPanel("codex", "session-1", "load failed", null);
    assert.equal(harness.calls.panelMessages.at(-1)?.type, "sessionLoadError");

    harness.controller.saveSessionMessages("codex", "delete-me", [createMessage("delete-message", "user", "Delete")]);
    harness.state.store.codex.sessions.push(createRecord("delete-me"));
    harness.controller.deleteSession("codex", "delete-me");
    harness.controller.deleteSession("codex", "missing");
    harness.controller.deleteInteractiveMapping("codex", "local_123_mapped");
    harness.controller.deleteSessionMessageArtifacts("codex", "missing-artifact");
    assert.equal(harness.state.store.codex.sessions.some((session) => session.id === "delete-me"), false);

    harness.state.globalState.set("session-store:cleanup-empty", createEmptyStore());
    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();
    assert.equal(harness.state.globalState.has("session-store:cleanup-empty"), false);

    fs.writeFileSync(path.join(harness.paths.root, `${harness.paths.workspaceKey}.meta.json`), "{}", "utf8");
    harness.controller.clearAllSessions();
    assert.deepEqual(harness.state.store, createEmptyStore());
    assert.equal(harness.state.drafts.size, 0);
  } finally {
    process.title = originalTitle;
    harness.cleanup();
  }
});

test("records local session promotion source and tab references without changing repair behavior", () => {
  const harness = createLifecycleHarness();
  harness.state.store.codex.sessions.push(createRecord("local_department", "Department"), createRecord("native-thread", "Native"));
  harness.state.tabs[0].sessionId = "local_department";
  harness.state.tabs[0].sessionIdByCli = { codex: "local_department" };
  harness.controller.upsertInteractiveMapping("codex", "local_department", "native-thread");

  assert.equal(harness.controller.repairSupersededLocalSession("codex", "local_department", {
    notifyPanel: false,
    source: "activation",
  }), "native-thread");

  assert.equal(harness.state.tabs[0].sessionIdByCli?.codex, "native-thread");
  assert.equal(harness.state.store.codex.sessions.some((session) => session.id === "local_department"), false);
  const promotion = harness.calls.logs.find((entry) => entry.event === "session-local-promoted");
  assert.equal(promotion?.level, "essential");
  assert.deepEqual(promotion?.payload, {
    cli: "codex",
    localSessionId: "local_department",
    targetSessionId: "native-thread",
    source: "activation",
    updatedTabIds: ["tab-1"],
    mergedMessageCount: 0,
  });
});

test("cleans expired workspace artifacts and contains malformed session-message data", async () => {
  const harness = createLifecycleHarness();
  try {
    const expiredWorkspace = "expired-workspace";
    const staleId = "stale-session";
    const staleMetaFile = path.join(harness.paths.root, `${expiredWorkspace}.meta.json`);
    const staleMessageDir = path.join(harness.paths.messageDirRoot, expiredWorkspace, "codex");
    harness.state.isTimestampWithinHistoryRetention = () => false;
    harness.state.globalState.set(`session-store:${expiredWorkspace}`, {
      ...createEmptyStore(),
      codex: { currentId: staleId, sessions: [{ ...createRecord(staleId), lastUsedAt: 1 }] },
    });
    harness.state.meta = {
      byCli: { codex: { [staleId]: { threadId: "thread-1", frozenThreadIds: [], updatedAt: 1 } } },
    } as SessionMetaStore;
    fs.mkdirSync(staleMessageDir, { recursive: true });
    const staleMessageFile = path.join(staleMessageDir, `${staleId}.json`);
    fs.writeFileSync(staleMessageFile, JSON.stringify({ messages: [] }), "utf8");
    fs.writeFileSync(staleMetaFile, "{}", "utf8");
    const fsModule = require("fs") as typeof import("fs");
    const originalUnlinkSync = fsModule.unlinkSync;
    fsModule.unlinkSync = ((target: fs.PathLike) => {
      if (String(target) === staleMessageFile) {
        throw new Error("mock stale message delete failure");
      }
      return originalUnlinkSync(target);
    }) as typeof fs.unlinkSync;

    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();
    fsModule.unlinkSync = originalUnlinkSync;

    assert.equal(harness.state.globalState.has(`session-store:${expiredWorkspace}`), false);
    assert.equal(fs.existsSync(staleMessageFile), true);
    assert.equal(fs.existsSync(staleMetaFile), false);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-messages-retention-delete-error"));
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-history-retention-pruned"));
    fs.rmSync(staleMessageFile, { force: true });
    fs.rmSync(path.join(harness.paths.messageDirRoot, expiredWorkspace), { recursive: true, force: true });


    harness.state.isTimestampWithinHistoryRetention = () => false;
    harness.state.globalState.set("session-store:claude-only-stale", {
      ...createEmptyStore(),
      claude: { currentId: "stale-claude", sessions: [{ ...createRecord("stale-claude"), lastUsedAt: 1 }] },
    });
    harness.state.meta = {
      byCli: {
        claude: { "stale-claude": { sessionId: "stale-session", frozenSessionIds: [], updatedAt: 1 } },
      },
    } as SessionMetaStore;
    const claudeOnlyMetaFile = path.join(harness.paths.root, "claude-only-stale.meta.json");
    fs.writeFileSync(claudeOnlyMetaFile, "{}", "utf8");
    const fsModuleForMeta = require("fs") as typeof import("fs");
    const originalMetaUnlinkSync = fsModuleForMeta.unlinkSync;
    fsModuleForMeta.unlinkSync = ((target: fs.PathLike) => {
      if (String(target) === claudeOnlyMetaFile) {
        throw new Error("mock session meta delete failure");
      }
      return originalMetaUnlinkSync(target);
    }) as typeof fs.unlinkSync;
    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();
    fsModuleForMeta.unlinkSync = originalMetaUnlinkSync;
    assert.equal(harness.state.meta.byCli, undefined);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-meta-delete-error"));
    harness.state.isTimestampWithinHistoryRetention = () => true;
    harness.state.primary = { cli: null, sessionId: null, tabId: null, messageTarget: null };
    harness.controller.persistActiveMessages();
    harness.state.primary = {
      cli: "codex",
      sessionId: null,
      tabId: null,
      messageTarget: [createMessage("no-tab", "user", "No active tab")],
    };
    harness.controller.persistActiveMessages();
    harness.controller.ensureLocalSession("codex", "tab-1");
    harness.controller.updateProcessTitle("codex", "ignored");
    harness.controller.restoreProcessTitle();

    const malformedDir = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex");
    fs.mkdirSync(malformedDir, { recursive: true });
    fs.writeFileSync(path.join(malformedDir, "malformed-items.json"), JSON.stringify({ messages: [null] }), "utf8");
    harness.controller.sendSessionMessagesToPanel("codex", "malformed-items", "tab-1");

    assert.equal(harness.calls.panelMessages.at(-1)?.type, "sessionLoadError");
    assert.equal(harness.calls.surfacedLoadErrors.length, 1);
  } finally {
    harness.cleanup();
  }
});


test("writes pruned session metadata when retained mappings remain", async () => {
  const harness = createLifecycleHarness();
  try {
    const workspace = "mixed-retention-workspace";
    harness.state.isTimestampWithinHistoryRetention = (timestamp) => timestamp === 999;
    harness.state.globalState.set(`session-store:${workspace}`, {
      ...createEmptyStore(),
      codex: { currentId: "stale-codex", sessions: [{ ...createRecord("stale-codex"), lastUsedAt: 1 }] },
      claude: { currentId: "kept-claude", sessions: [{ ...createRecord("kept-claude"), lastUsedAt: 999 }] },
    });
    harness.state.meta = {
      byCli: {
        codex: { "stale-codex": { threadId: "thread-stale", frozenThreadIds: [], updatedAt: 1 } },
        claude: { "kept-claude": { sessionId: "session-kept", frozenSessionIds: [], updatedAt: 999 } },
      },
    } as SessionMetaStore;

    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();

    assert.equal(harness.state.meta.byCli?.codex, undefined);
    assert.equal(harness.state.meta.byCli?.claude?.["kept-claude"]?.sessionId, "session-kept");
  } finally {
    harness.cleanup();
  }
});

test("merges divergent healthy snapshots for loading and skips destructive cleanup", async () => {
  const harness = createLifecycleHarness();
  try {
    const diskStore = createEmptyStore();
    diskStore.codex.currentId = "disk-session";
    diskStore.codex.sessions.push(createRecord("disk-session", "Disk"));
    const backupStore = createEmptyStore();
    backupStore.codex.currentId = "backup-session";
    backupStore.codex.sessions.push(createRecord("backup-session", "Backup"));
    const indexPath = path.join(harness.paths.root, "sessions", `${harness.paths.workspaceKey}.json`);
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(indexPath, JSON.stringify(diskStore), "utf8");
    const originalIndex = fs.readFileSync(indexPath, "utf8");
    harness.state.globalState.set(`session-store:${harness.paths.workspaceKey}`, backupStore);
    const messageDir = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex");
    fs.mkdirSync(messageDir, { recursive: true });
    const diskMessage = path.join(messageDir, "disk-session.json");
    const backupMessage = path.join(messageDir, "backup-session.json");
    fs.writeFileSync(diskMessage, JSON.stringify({ messages: [createMessage("disk", "user", "Disk") ] }), "utf8");
    fs.writeFileSync(backupMessage, JSON.stringify({ messages: [createMessage("backup", "user", "Backup") ] }), "utf8");

    const restored = harness.controller.loadSessionStore();
    assert.deepEqual(restored.codex.sessions.map((session) => session.id).sort(), ["backup-session", "disk-session"]);
    assert.equal(harness.calls.persistedStores, 0);
    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();

    assert.equal(fs.readFileSync(indexPath, "utf8"), originalIndex);
    assert.equal(fs.existsSync(diskMessage), true);
    assert.equal(fs.existsSync(backupMessage), true);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-store-divergent-snapshots-merged"));
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-retention-workspace-skipped"));
  } finally {
    harness.cleanup();
  }
});

test("prunes expired messages after a healthy disk index is committed", async () => {
  const harness = createLifecycleHarness();
  try {
    const workspace = "healthy-expired-index";
    const expiredId = "expired-session";
    harness.state.isTimestampWithinHistoryRetention = () => false;
    const store = createEmptyStore();
    store.codex.currentId = expiredId;
    store.codex.sessions.push({ ...createRecord(expiredId), lastUsedAt: 1 });
    const indexPath = path.join(harness.paths.root, "sessions", `${workspace}.json`);
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(indexPath, JSON.stringify(store), "utf8");
    harness.state.globalState.set(`session-store:${workspace}`, store);
    const messageDir = path.join(harness.paths.messageDirRoot, workspace, "codex");
    fs.mkdirSync(messageDir, { recursive: true });
    const messagePath = path.join(messageDir, `${expiredId}.json`);
    fs.writeFileSync(messagePath, JSON.stringify({ messages: [createMessage("old", "user", "Expired") ] }), "utf8");

    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();

    assert.equal(fs.existsSync(messagePath), false);
    assert.equal(fs.existsSync(indexPath), false);
    assert.equal(harness.state.globalState.has(`session-store:${workspace}`), false);
  } finally {
    harness.cleanup();
  }
});

test("skips retained cleanup when the workspace session index cannot be read", async () => {
  const harness = createLifecycleHarness();
  try {
    const sessionFile = path.join(harness.paths.root, "sessions", "blocked-read.json");
    fs.mkdirSync(sessionFile, { recursive: true });
    const messageDir = path.join(harness.paths.messageDirRoot, "blocked-read", "codex");
    fs.mkdirSync(messageDir, { recursive: true });
    const messageFile = path.join(messageDir, "live.json");
    fs.writeFileSync(messageFile, JSON.stringify({ messages: [createMessage("live", "user", "Preserve") ] }), "utf8");

    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();

    assert.equal(fs.existsSync(messageFile), true);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-file-read-error"));
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-retention-workspace-skipped"));
  } finally {
    harness.cleanup();
  }
});

test("does not prune message files when both session index persistence paths fail", async () => {
  const harness = createLifecycleHarness();
  const fsModule = require("fs") as typeof import("fs");
  const originalRenameSync = fsModule.renameSync;
  const workspace = "persistence-failure";
  const indexPath = path.join(harness.paths.root, "sessions", `${workspace}.json`);
  try {
    const store = createEmptyStore();
    store.codex.currentId = "missing-current";
    store.codex.sessions.push(createRecord("kept"));
    fs.mkdirSync(path.dirname(indexPath), { recursive: true });
    fs.writeFileSync(indexPath, JSON.stringify(store), "utf8");
    const originalIndex = fs.readFileSync(indexPath, "utf8");
    harness.state.globalState.set(`session-store:${workspace}`, store);
    harness.state.failGlobalStateUpdates = true;
    const messageDir = path.join(harness.paths.messageDirRoot, workspace, "codex");
    fs.mkdirSync(messageDir, { recursive: true });
    const orphanPath = path.join(messageDir, "unconfirmed-orphan.json");
    fs.writeFileSync(orphanPath, JSON.stringify({ messages: [createMessage("orphan", "user", "Preserve") ] }), "utf8");
    fsModule.renameSync = ((source: fs.PathLike, destination: fs.PathLike) => {
      if (String(destination) === indexPath) {
        throw new Error("mock session index write failure");
      }
      return originalRenameSync(source, destination);
    }) as typeof fs.renameSync;

    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();

    assert.equal(fs.readFileSync(indexPath, "utf8"), originalIndex);
    assert.equal(fs.existsSync(orphanPath), true);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-file-write-error"));
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-store-global-state-write-error"));
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-retention-cleanup-skipped"));
  } finally {
    fsModule.renameSync = originalRenameSync;
    harness.cleanup();
  }
});

test("contains clear-all message and metadata cleanup failures", () => {
  const harness = createLifecycleHarness();
  const fsModule = require("fs") as typeof import("fs");
  const originalRmSync = fsModule.rmSync;
  const originalUnlinkSync = fsModule.unlinkSync;
  const messageDir = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey);
  const metaFile = path.join(harness.paths.root, `${harness.paths.workspaceKey}.meta.json`);
  try {
    fs.mkdirSync(messageDir, { recursive: true });
    fs.writeFileSync(path.join(messageDir, "kept.tmp"), "message", "utf8");
    fs.writeFileSync(metaFile, "{}", "utf8");
    fsModule.rmSync = ((target: fs.PathLike, options?: fs.RmOptions) => {
      if (String(target) === messageDir) {
        throw new Error("mock message cleanup failure");
      }
      return originalRmSync(target, options);
    }) as typeof fs.rmSync;

    harness.controller.clearAllSessions();
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-messages-clear-error"));
    assert.equal(fs.existsSync(metaFile), false);

    fs.writeFileSync(metaFile, "{}", "utf8");
    fsModule.unlinkSync = ((target: fs.PathLike) => {
      if (String(target) === metaFile) {
        throw new Error("mock metadata cleanup failure");
      }
      return originalUnlinkSync(target);
    }) as typeof fs.unlinkSync;

    harness.controller.clearAllSessions();
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-meta-clear-error"));
  } finally {
    fsModule.rmSync = originalRmSync;
    fsModule.unlinkSync = originalUnlinkSync;
    harness.cleanup();
  }
});

test("contains session message artifact deletion failures", () => {
  const harness = createLifecycleHarness();
  const fsModule = require("fs") as typeof import("fs");
  const originalUnlinkSync = fsModule.unlinkSync;
  const sessionId = "delete-error";
  const messageFile = path.join(harness.paths.messageDirRoot, harness.paths.workspaceKey, "codex", `${sessionId}.json`);
  try {
    harness.controller.saveSessionMessages("codex", sessionId, [createMessage("delete-error-message", "user", "Delete me")]);
    harness.state.store.codex.sessions.push(createRecord(sessionId));
    fsModule.unlinkSync = ((target: fs.PathLike) => {
      if (String(target) === messageFile) {
        throw new Error("mock session message delete failure");
      }
      return originalUnlinkSync(target);
    }) as typeof fs.unlinkSync;

    harness.controller.deleteSession("codex", sessionId);
    assert.ok(harness.calls.logs.some((entry) => entry.event === "session-messages-delete-error"));
  } finally {
    fsModule.unlinkSync = originalUnlinkSync;
    harness.cleanup();
  }
});

test("covers retained stores, deletion, no-op drafts, local promotion, and fallback session IDs", async () => {
  const harness = createLifecycleHarness();
  try {
    assert.equal(extractSessionId("opencode", 'notice: {"session_id":"pattern-fallback"}'), "pattern-fallback");
    assert.equal(resolveCliSessionIdForResume("codex", undefined), null);

    harness.controller.ensureLocalSession("codex", "tab-1");
    harness.state.store.codex.currentId = "existing";
    harness.state.drafts.set("tab-1:codex", { label: null, firstPrompt: null, messages: [createMessage("ignored", "user", "Ignored")] });
    harness.controller.ensureLocalSession("codex", "tab-1");
    harness.state.store.codex.currentId = null;
    harness.state.drafts.set("tab-1:codex", { label: null, firstPrompt: null, messages: [] });
    harness.controller.attachPendingMessages("codex", "tab-1", "missing-session");

    harness.state.store.codex.sessions.push(createRecord("delete-current"));
    harness.state.store.codex.currentId = "delete-current";
    harness.controller.deleteSession("codex", "delete-current");
    assert.equal(harness.state.store.codex.currentId, null);

    const localId = "local_200_local";
    harness.state.store.codex.sessions.push(createRecord(localId, "Local"));
    harness.state.store.codex.currentId = localId;
    harness.controller.saveSessionMessages("codex", localId, [createMessage("local", "user", "Local")]);
    harness.controller.migrateLocalSessionToTargetSession("codex", localId, "remote-created", { notifyPanel: false });
    assert.equal(harness.state.store.codex.sessions.some((session) => session.id === "remote-created"), true);
    assert.equal(harness.controller.repairSupersededLocalSession("codex", "local_404_missing", { notifyPanel: false }), "local_404_missing");
    assert.equal(harness.controller.resolveInteractiveMappedId("codex", "local_unmapped"), null);

    const inferredLocal = "local_300_infer";
    const inferredRemote = "remote-inferred";
    harness.state.store.codex.sessions.push(
      { ...createRecord(inferredLocal, "Infer"), createdAt: 10, lastUsedAt: 20, firstPrompt: "Same prompt" },
      { ...createRecord(inferredRemote, "Infer"), createdAt: 11, lastUsedAt: 30, firstPrompt: "Same prompt" },
    );
    harness.controller.saveSessionMessages("codex", inferredLocal, [createMessage("shared-message", "user", "Same prompt")]);
    harness.controller.saveSessionMessages("codex", inferredRemote, [
      createMessage("shared-message", "user", "Same prompt"),
      createMessage("remote-answer", "assistant", "Answer"),
    ]);
    assert.equal(harness.controller.findSupersedingLocalSessionTarget("codex", inferredLocal), inferredRemote);

    const emptyLocal = "local_400_empty";
    harness.state.store.codex.sessions.push(createRecord(emptyLocal, "Empty"));
    harness.state.primary = { cli: "codex", sessionId: emptyLocal, tabId: "tab-1", messageTarget: [] };
    harness.state.runtimeRuns.push({ tabId: "tab-1", cli: "codex", sessionId: emptyLocal, messageTarget: [] });
    harness.controller.migrateLocalSessionToTargetSession("codex", emptyLocal, "remote-empty", { notifyPanel: false });
    assert.equal(harness.state.primary.messageTarget?.length, 0);

    harness.state.store.codex.sessions.push(createRecord("adopt-empty"));
    harness.state.activeTabId = "tab-1";
    harness.state.tabs[0] = {
      ...harness.state.tabs[0],
      cli: "codex",
      sessionId: "adopt-empty",
      sessionIdByCli: { codex: "adopt-empty" },
    };
    harness.state.primary = { cli: "codex", sessionId: null, tabId: "tab-1", messageTarget: [] };
    harness.state.primaryRunTabId = "tab-1";
    harness.controller.adoptSessionId("codex", "adopt-empty");
    assert.equal(harness.state.primary.messageTarget?.length, 0);

    const persistedMessage = createMessage("persisted", "assistant", "Persisted");
    harness.state.primary = { cli: "codex", sessionId: "remote-created", tabId: "tab-1", messageTarget: [persistedMessage] };
    harness.controller.persistActiveMessages();
    assert.equal(harness.controller.loadSessionMessages("codex", "remote-created")[0]?.id, "persisted");

    harness.state.globalState.set("session-store:retained-workspace", {
      ...createEmptyStore(),
      codex: { currentId: "kept", sessions: [createRecord("kept")] },
    });
    await harness.controller.cleanupSessionRetentionAcrossWorkspaces();
    assert.ok(harness.state.globalState.get("session-store:retained-workspace"));
  } finally {
    harness.cleanup();
  }
});

test("explicit department preparation creates one durable local session for an empty target tab", () => {
  const harness = createLifecycleHarness();
  try {
    const tab = harness.state.tabs[0];
    harness.state.store.codex.sessions.push(createRecord("unrelated-current"));
    harness.state.store.codex.currentId = "unrelated-current";
    harness.state.drafts.set(`${tab.id}:codex`, { label: null, firstPrompt: null, messages: [] });

    harness.controller.ensureLocalSession("codex", tab.id, true);
    const sessionId = tab.sessionId;
    assert.match(sessionId ?? "", /^local_/);
    assert.notEqual(sessionId, "unrelated-current");
    assert.equal(harness.state.store.codex.currentId, sessionId);
    assert.equal(harness.calls.persistedTabs, 1);
    harness.controller.ensureLocalSession("codex", tab.id, true);
    assert.equal(tab.sessionId, sessionId);
    assert.equal(harness.calls.persistedTabs, 1);
  } finally {
    harness.cleanup();
  }
});
