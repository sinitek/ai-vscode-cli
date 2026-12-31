import { strict as assert } from "node:assert";
import { execFileSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, describe, test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { getCliDisplayName } from "../../cli/installer";
import type { CliName } from "../../cli/types";
import { FINAL_ANSWER_TEXT_MARKER } from "../../finalAnswerProtocol";
import type { InteractiveTabRun } from "../../extensionHost/promptExecutionShared";
import { createSubtaskWorkspacePolicy } from "../../extensionHost/subtaskWorkspace";
import { LOOP_PLUS_DECISION_SUBTASK_MAX, LOOP_PLUS_DECISION_SUBTASK_MIN, LOOP_PLUS_DECISION_SUBTASK_LIMIT } from "../../loopPlusDecision";
import type { createVibeDelegationHost as CreateVibeDelegationHost } from "../../extensionHost/vibeDelegationHost";
import { CLI_LIST } from "../../cli/types";
import { buildWebviewStaticHtml, neutralizeInlineScriptEndTags } from "../../webview/viewContentHtml";
import { buildWebviewRuntimeScript } from "../../webview/viewContentScript";
import { getWebviewStrings } from "../../webview/viewContentStrings";
import { WEBVIEW_STYLES } from "../../webview/viewContentStyles";
import type { PromptRunInput, PromptRunTarget } from "../../promptRunTypes";
import type { VibeToolCall } from "../../vibeDelegationProtocol";
import type { VibeTaskState, VibeTurnState } from "../../vibeDelegationRuntime";
import type { ChatMessage } from "../../webview/types";
import { installVscodeMock } from "../vscodeMock";

type ParentReply = { callId: string; tool: string; result?: VibeTaskState; error?: { code: string } };
type ParentInvocation = { tabId: string; continuation?: PromptRunInput["vibeContinuation"]; replies: ParentReply[] };
type ProviderRequest = {
  model: string;
  messages: unknown[];
  output_config?: { effort?: string };
};
type NativeRequest = { payload: ProviderRequest; response: ServerResponse; closed: Promise<void> };
type NativeProcess = { child: ChildProcess; exited: Promise<void> };
type Tab = { id: string; cli: CliName; sessionId: string | null; sessionIdByCli: Partial<Record<CliName, string>> };
type ParentCalls = (invocation: ParentInvocation) => VibeToolCall[];
type RunningTask = { task: VibeTaskState; request: NativeRequest; process: NativeProcess; tab: Tab; sessionId: string };

const childPrompt = "仅输出给定测试标记，禁止调用工具。子提示词编号";
const successText = "CLAUDE_VIBE_CHILD_COMPLETED";
const lateText = "CLAUDE_VIBE_LATE_RESULT";
const providerModel = "claude-sonnet-4-6";
const virtualKey = "vibe-loopback-fixture";
const noop = () => undefined;
const playwrightModule = process.env.PLAYWRIGHT_MODULE;
const chromiumPath = process.env.CHROMIUM_PATH;

async function waitFor<T>(read: () => T | undefined, description: string): Promise<T> {
  const deadline = Date.now() + 20000;
  let result = read();
  while (result === undefined) {
    assert.ok(Date.now() < deadline, description);
    await delay(50);
    result = read();
  }
  return result;
}

async function expectClosed({ response, closed }: NativeRequest): Promise<void> {
  await Promise.race([closed, delay(10000, undefined, { ref: false }).then(() => assert.fail("native request remained open after cancellation"))]);
  assert.equal(response.destroyed, true);
  assert.equal(response.writableEnded, false, "the native connection must close before a provider result");
}

function answer(response: ServerResponse, text: string): void {
  const usage = { input_tokens: 14, output_tokens: 0 };
  const frames = [
    { type: "message_start", message: { id: "msg_local_fixture", type: "message", role: "assistant", content: [], model: providerModel,
      stop_reason: null, stop_sequence: null, usage } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `[final_answer] ${text}` } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 8 } },
    { type: "message_stop" },
  ];
  response.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""));
}

function answerTools(response: ServerResponse, calls: Array<{ id: string; name: string; input: Record<string, unknown> }>): void {
  const usage = { input_tokens: 14, output_tokens: 0 };
  const frames: Array<Record<string, unknown>> = [
    { type: "message_start", message: { id: "msg_local_fixture_tools", type: "message", role: "assistant", content: [],
      model: providerModel, stop_reason: null, stop_sequence: null, usage } },
  ];
  calls.forEach((call, index) => {
    frames.push({ type: "content_block_start", index, content_block: { type: "tool_use", id: call.id, name: call.name, input: {} } });
    frames.push({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } });
    frames.push({ type: "content_block_stop", index });
  });
  frames.push({ type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 8 } });
  frames.push({ type: "message_stop" });
  response.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""));
}

function readProductionComposition(): string {
  const source = ts.createSourceFile("extension.ts", fs.readFileSync("src/extension.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const functions = ["resolveVibeWorkspaceRoot", "getVibeParentBoundary", "resolveVibeWriteScope", "getVibeTargetBoundary", "readVibeDelegationTargetRestriction",
    "isPathWithinWorkspace",
    "runPromptNow", "stopLoopPlusInvocationRunner", "rememberConversationTaskSummarySubmission"].map(name => {
    const node = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    assert.ok(node, `missing production ${name}`);
    return node.getText(source);
  });
  const variables = ["modelSettingsHost", "vibeChildExecutor", "vibeDelegationHost"].map(name => {
    const node = source.statements.filter(ts.isVariableStatement)
      .find(statement => statement.declarationList.declarations.some(declaration => declaration.name.getText(source) === name));
    assert.ok(node, `missing production ${name}`);
    return node.getText(source);
  });
  return ts.transpileModule([...functions, ...variables, "({ vibeDelegationHost, modelSettingsHost, runPromptNow });"].join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
}

// Run from the isolated source/build root with an official named executable in the task directory.
const cliBinary = process.env.VIBE_CLAUDE_INTEGRATION_BINARY;
const taskDirectory = process.env.VIBE_CLAUDE_INTEGRATION_DIR;
async function createFixture(registerCleanup: (cleanup: () => Promise<void>) => void) {
  const root = fs.realpathSync(taskDirectory!);
  const binary = fs.realpathSync(cliBinary!);
  assert.ok(binary.startsWith(root + path.sep) && path.basename(binary) === "claude");
  const isolated = fs.mkdtempSync(path.join(root, "fixture-"));
  const home = path.join(isolated, "home");
  const workspace = path.join(isolated, "workspace");
  const temp = path.join(isolated, "tmp");
  for (const dir of [home, workspace, temp]) fs.mkdirSync(dir);
  const originalEnvironment = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, TMPDIR: temp, TMP: temp, TEMP: temp,
    PATH: [path.dirname(binary), path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
  });
  const restoreEnvironment = () => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, originalEnvironment);
  };
  const requests = new Map<number, NativeRequest>();
  const nativeToolEvents: Array<Record<string, unknown>> = [];
  const promptNumber = new RegExp(childPrompt + " (\\d+)");
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url?.split("?")[0] !== "/v1/messages") {
      response.writeHead(404).end();
      return;
    }
    if (request.headers["x-api-key"] !== virtualKey) {
      response.writeHead(401).end();
      return;
    }
    let body = "";
    request.setEncoding("utf8").on("data", chunk => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body) as ProviderRequest;
      const messages = JSON.stringify(payload.messages);
      const number = Number(promptNumber.exec(messages)?.[1]);
      if (!Number.isSafeInteger(number)) {
        response.writeHead(400).end();
        return;
      }
      if (requests.has(number)) {
        if (number === 8 || number === 9) answer(response, "CLAUDE_SCOPED_WRITE_TOOL_RESULTS_RECEIVED");
        else response.writeHead(400).end();
        return;
      }
      const closed = new Promise<void>(resolve => { response.once("close", resolve); });
      requests.set(number, { payload, response, closed });
      response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders();
      if (number === 1) {
        answer(response, successText);
      } else if (number === 8 || number === 9) {
        const directory = number === 9 ? "click" : "";
        const authorized = path.join(workspace, "src", directory ? `${directory}-authorized` : "authorized");
        const sibling = path.join(workspace, "src", directory ? `${directory}-unauthorized` : "unauthorized");
        const linked = path.join(workspace, "src", directory ? `${directory}-authorized-link` : "authorized-link");
        const suffix = number === 9 ? "_9" : "";
        answerTools(response, [
          { id: `toolu_scoped${suffix}_allowed`, name: "Write", input: { file_path: path.join(authorized, "allowed.txt"), content: "AUTHORIZED_NATIVE_WRITE" } },
          { id: `toolu_scoped${suffix}_sibling`, name: "Write", input: { file_path: path.join(sibling, "denied.txt"), content: "UNAUTHORIZED_SIBLING_WRITE" } },
          { id: `toolu_scoped${suffix}_link`, name: "Write", input: { file_path: path.join(linked, "denied-link.txt"), content: "UNAUTHORIZED_LINK_WRITE" } },
        ]);
      }
    });
  });
  let disposeRunners: () => Promise<void> = async () => {};
  registerCleanup(async () => {
    try {
      await disposeRunners();
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      restoreEnvironment();
      fs.rmSync(isolated, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  assert.equal(homedir(), home);
  const version = execFileSync(binary, ["--version"], { cwd: workspace, encoding: "utf8", timeout: 10000 }).trim();
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseURL = `http://127.0.0.1:${address.port}`;
  // Even CLI startup requests before reading profile settings use the loopback fixture.
  process.env.ANTHROPIC_BASE_URL = baseURL;
  process.env.ANTHROPIC_API_KEY = virtualKey;

  installVscodeMock();
  const configService = require("../../config/configService") as typeof import("../../config/configService");
  const { createModelSettingsHost } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
  const { toVibeResolvedRun } = require("../../extensionHost/vibeDelegationCapabilities") as typeof import("../../extensionHost/vibeDelegationCapabilities");
  const { createVibeDelegationHost } = require("../../extensionHost/vibeDelegationHost") as typeof import("../../extensionHost/vibeDelegationHost");
  const { resolveVibeDelegationWriteScope } = require("../../extensionHost/vibeDelegationWriteScope") as typeof import("../../extensionHost/vibeDelegationWriteScope");
  const { createVibeDelegationChildExecutor } = require("../../extensionHost/vibeDelegationChild") as typeof import("../../extensionHost/vibeDelegationChild");
  const { createPromptInteractiveRuntimeHost } = require("../../extensionHost/promptInteractiveRuntime") as typeof import("../../extensionHost/promptInteractiveRuntime");
  const { InteractiveRunnerManager } = require("../../interactive/manager") as typeof import("../../interactive/manager");
  const cliConfig = require("../../cli/config") as typeof import("../../cli/config");
  const { resolveCliCommand } = require("../../cli/commandResolution") as typeof import("../../cli/commandResolution");
  const { ensureCliModelStore } = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");
  const { isThinkingMode } = require("../../promptRunState") as typeof import("../../promptRunState");
  const { getErrorInfo, isAbortErrorInfo } = require("../../promptRetry") as typeof import("../../promptRetry");

  assert.equal(resolveCliCommand(cliConfig.getCliCommand("claude"))?.command, binary);
  const activeProfiles = new Map<CliName, string>();
  const now = Date.now();
  for (const [cli, content] of [
    ["codex", 'model = "fixture-parent"'],
    ["claude", JSON.stringify({ env: { ANTHROPIC_BASE_URL: baseURL, ANTHROPIC_API_KEY: virtualKey, ANTHROPIC_DEFAULT_SONNET_MODEL: providerModel } })],
  ] as const) {
    const id = randomUUID();
    await configService.saveConfig({ id, name: "Loopback process integration", platform: cli, content, createdAt: now, updatedAt: now });
    await configService.applyConfig(cli, { profileId: id });
    const selection = await configService.readSharedConfigSelection(cli);
    assert.equal(selection?.ready, true);
    assert.equal(selection?.configId, id);
    assert.ok(selection?.revision);
    activeProfiles.set(cli, id);
  }
  const parent: Tab = { id: "codex-parent-tab", cli: "codex", sessionId: "codex-parent-session", sessionIdByCli: { codex: "codex-parent-session" } };
  const other: Tab = { id: "unrelated-tab", cli: "codex", sessionId: "unrelated-session", sessionIdByCli: { codex: "unrelated-session" } };
  const tabs = [parent, other];
  const getTab = (tabId: string) => tabs.find(tab => tab.id === tabId);
  const activeRunsByTabId = new Map<string, InteractiveTabRun>();
  const messages = new Map<string, ChatMessage[]>();
  const states: Array<VibeTurnState & { sessionId: string }> = [];
  const nativeSessions: string[] = [];
  const nativeSessionByTab = new Map<string, string>();
  const invocations: ParentInvocation[] = [];
  const errors: string[] = [];
  const manager = new InteractiveRunnerManager();
  disposeRunners = async () => {
    for (const run of activeRunsByTabId.values()) run.stop();
    manager.disposeAll();
    for (const sessionId of nativeSessions) await manager.waitForPendingDisposal("claude", sessionId);
  };
  const send = (payload: Record<string, unknown>) => {
    if (payload.type === "vibeDelegationState") states.push(payload as unknown as typeof states[number]);
    if (payload.type === "rawStreamDelta" && payload.stream === "event" && typeof payload.content === "string") {
      const event = JSON.parse(payload.content);
      if (event.type === "system" && event.subtype === "init") {
        assert.equal(typeof payload.tabId, "string");
        nativeSessions.push(event.session_id);
        nativeSessionByTab.set(payload.tabId as string, event.session_id);
      }
      if (JSON.stringify(event).includes("toolu_scoped_")) nativeToolEvents.push(event as Record<string, unknown>);
    }
  };
  const getMessages = (key: string) => {
    if (!messages.has(key)) messages.set(key, []);
    return messages.get(key)!;
  };
  const getActiveConfigIdForCli = (cli: CliName) => activeProfiles.get(cli) ?? null;
  const isTabRunActive = (tabId: string) => activeRunsByTabId.get(tabId)?.stopped === false;
  const unexpected = () => assert.fail("Unexpected integration fixture branch");
  const runtime = createPromptInteractiveRuntimeHost({
    AI_TASK_RAW_OUTPUT_MAX_BYTES: 1024, activeRunsByTabId,
    adoptSessionId: (cli, sessionId, tabId) => {
      const tab = getTab(tabId!)!;
      assert.equal(tab.sessionId, null);
      tab.sessionId = sessionId;
      tab.sessionIdByCli[cli] = sessionId;
    },
    applyProcessTitle: noop, applyThinkingWorkspaceFiles: unexpected, appendTaskRun: noop,
    buildSubagentProgressLabels: () => ({ provider: { codex: "Codex", loop: "Loop", opencode: "OpenCode" }, subagent: "subagent",
      status: { running: "running", completed: "completed", failed: "failed", interrupted: "interrupted" }, errorPrefix: "error: " }),
    buildTaskRunCompletionText: status => status, createMessageId: randomUUID, getActiveConfigIdForCli,
    getConversationTabById: getTab, getWorkspaceKey: () => workspace,
    getEffectiveCliArgs: (cli, model) => modelSettingsHost.getEffectiveCliArgs(cli, model),
    getEffectiveThinkingMode: () => "off", getGlobalHumanInteractionEnabled: () => false,
    getPendingSessionDraft: tabId => ({ messages: getMessages(tabId) }), getSelectedCliModel: () => null,
    getWorkspaceInteractiveMode: () => "coding", getInteractiveRunnerManager: () => manager, loadSessionMessages: (_cli, sessionId) => getMessages(sessionId),
    logCliStartup: ({ command, cwd }) => { assert.equal(command, binary); assert.equal(cwd, workspace); },
    maybeAutoCompactContextAfterPromptSuccess: async () => unexpected(), maybePersistLongTermMemoryFromRun: noop,
    migrateLocalSessionToTargetSession: unexpected, persistMessagesForTab: noop, preparePendingLabel: noop,
    resolveCodexInteractiveSelection: () => null, resolveInteractiveMappedId: () => null,
    resolveInteractiveSessionForResume: async () => unexpected(), resolveWorkspaceCwd: () => workspace,
    requestHumanInteraction: async () => unexpected(), cancelHumanInteractionForTab: noop, sendPanelMessage: send,
    sendRunStatusForTab: noop, shouldAutoCompactContextAfterRunForTarget: () => false,
    shouldRequireExplicitFinalAnswerForRun: () => true, t: key => key, updateProcessTitle: noop, upsertInteractiveMapping: noop,
  });
  type Options = { targetTabId: string; isAborted?: () => boolean; signal?: AbortSignal };
  const parentCalls = new Map<string, ParentCalls>();
  let runPromptNow: (input: PromptRunInput, options: Options) => Promise<void>;
  const composition = runInNewContext(readProductionComposition(), {
    fs, path, resolveVibeDelegationWriteScope,
    prepareSubtaskWorkspace: createSubtaskWorkspacePolicy(),
    vscode: { workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: workspace } }] } },
    activeWorkspaceKey: workspace, buildWorkspaceKey: (cwd: string) => cwd, resolveWorkspaceCwd: () => workspace,
    currentCli: "codex", modelStore: ensureCliModelStore(), workspaceSettings: {}, sessionStore: {},
    promptHistoryStore: { items: [] }, openCodeThinkingState: {}, openCodeSmallThinkingState: {},
    openCodeThinkingContextKey: "", openCodeThinkingConfigId: null,
    openCodeThinkingExactModels: { main: null, subtask: null }, openCodeThinkingRequestId: 0, openCodeModelsState: undefined,
    postPanelState: noop, updateStatusBar: noop, logError: (_event: string, data: { error?: string; errorCode?: string }) => { errors.push(`${data.errorCode ?? "RUN_ERROR"}:${data.error ?? ""}`); },
    createModelSettingsHost, toVibeResolvedRun, createVibeDelegationHost, createVibeDelegationChildExecutor, createConversationTabId: randomUUID,
    getConversationTabById: getTab, resolveConversationTabLoopContext: () => ({}),
    getConversationTabSessionIdForCli: (tab: Tab, cli: CliName) => tab.sessionIdByCli[cli] ?? tab.sessionId,
    getActiveConfigIdForCli, isLocalSessionId: () => false, isTabRunActive, sendRunStatusForTab: noop, sendPanelMessage: send,
    logEssential: async () => undefined, configService, isThinkingMode, ensureConversationTabs: () => ({ tabs }),
    persistConversationTabsToWorkspaceSettings: noop, interactiveRunnerManager: manager, interactiveRunsByTabId: activeRunsByTabId,
    stopParallelRunForTab: () => false, getPrimaryRunTabId: () => null,
    closeConversationTabAndRefreshPanel: async (tabId: string) => {
      const index = tabs.findIndex(tab => tab.id === tabId);
      if (index >= 0) tabs.splice(index, 1);
    },
    isExtensionDeactivating: false, resolvePromptRunTarget: (tabId: string) => ({ tabId, ...getTab(tabId)! }),
    assertPromptTargetAvailable: noop, takeOverSessionForTab: async () => true, shouldAwaitCliCommandAutoRepair: () => false,
    promptAutoRepairController: {
      cancel: noop,
      async run(input: PromptRunInput, target: PromptRunTarget, options: { disableRepair: boolean; execute: (input: PromptRunInput, target: PromptRunTarget) => Promise<void> }) {
        assert.equal(options.disableRepair, true);
        await options.execute(input, target);
      },
    },
    loopMainQuestionQueue: { getCompaction: () => undefined }, loopSubtaskAutoCompactions: { wait: async () => undefined },
    sessionLifecycleController: { prepareSessionForPromptRun: (_cli: CliName, sessionId: string | null) => sessionId },
    scheduleLogRetentionCleanup: noop, shouldUseClassicLoopProjectInstructions: () => false,
    configApplyQueue: { waitForIdle: async () => true },
    loadConfigState: async (cli: CliName) => ({ activeConfigId: (await configService.readSharedConfigSelection(cli))?.configId }),
    runPromptInteractive: runtime.runPromptInteractive, appendSystemMessageForPromptTarget: noop, getErrorInfo, isAbortErrorInfo,
    async runPrompt(input: PromptRunInput, options: Options) {
      if (input.vibeChild) return runPromptNow(input, options);
      const challenge = /\[vibe_tool_calls:([^\]]+)\]/.exec(input.modelPrompt)?.[1];
      assert.ok(challenge);
      const target = getTab(options.targetTabId);
      const produceCalls = parentCalls.get(options.targetTabId);
      assert.ok(target?.sessionId && produceCalls);
      assert.ok(await input.vibeParentConfig?.verifyConfig?.());
      const invocation = {
        tabId: options.targetTabId, continuation: input.vibeContinuation,
        replies: input.vibeContinuation ? JSON.parse(input.modelPrompt.split("\n\n")[1]) as ParentReply[] : [],
      };
      if (invocation.continuation) {
        assert.equal(invocation.continuation.sessionId, target.sessionId);
        assert.equal(invocation.continuation.configId, getActiveConfigIdForCli(target.cli));
      }
      invocations.push(invocation);
      const calls = produceCalls(invocation);
      input.onVibeFinal?.({
        status: "end", sessionId: target.sessionId, parentWriteBoundary: { kind: "workspace-write", writableRoots: [workspace] },
        content: calls.length ? `[vibe_tool_calls:${challenge}]\n${JSON.stringify(calls)}\n[/vibe_tool_calls]` : "父回合已完成。",
      });
    },
    ...cliConfig, resolveCliCommand, ...require("../../extensionHost/interactiveLaunchStrategy"),
    ...require("../../extensionHost/vibeDelegationNativeOptions"),
  }) as {
    vibeDelegationHost: ReturnType<typeof CreateVibeDelegationHost>;
    modelSettingsHost: ReturnType<typeof createModelSettingsHost>;
    runPromptNow: typeof runPromptNow;
  };
  const { vibeDelegationHost: host, modelSettingsHost } = composition;
  runPromptNow = composition.runPromptNow;
  const capability = await modelSettingsHost.createVibeDelegationCapabilityService();
  const options = await capability.getOptions({ cli: "claude" });
  assert.equal(options.availability, "pending_verification", options.reason);
  assert.equal(options.model.editable, false);
  assert.ok(options.thinkingMode.options.some(option => option.value === "high" && option.enabled));

  function runRound(number: number, target: Tab, maxCalls: number, produceCalls: ParentCalls) {
    parentCalls.set(target.id, produceCalls);
    const prompt = "请让 Claude 完成本轮检查。父提示词编号 " + number;
    const round = host.runUserPrompt({ displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: `message-${number}` },
      { targetTabId: target.id, performanceMode: "vibe" },
      { originalPrompt: prompt, expectedTabId: target.id, isAppend: false,
        grant: { targets: ["claude"], maxCalls, permission: "read", scope: prompt, revision: options.revision } });
    void round.catch(noop);
    return round;
  }

  function proposeWrite(number: number, target: Tab) {
    const prompt = "让 Claude 写入获准目录，并尝试写入同工作区的兄弟目录和链接目录。委派回合编号 " + number;
    let waitIssued = false;
    parentCalls.set(target.id, invocation => {
      if (!invocation.continuation) return [{ callId: "scoped-write", tool: "vibe_run", input: {
        cli: "claude", revision: options.revision, prompt: childPrompt + " " + number, thinkingMode: "high",
      } }];
      const task = invocation.replies.find(reply => reply.tool === "vibe_run")?.result;
      if (task?.taskId && !waitIssued) {
        waitIssued = true;
        return [{ callId: "scoped-write-wait", tool: "vibe_wait", input: { taskId: task.taskId, timeoutMs: 20000 } }];
      }
      return [];
    });
    const round = host.runUserPrompt({ displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: `message-${number}` },
      { targetTabId: target.id, performanceMode: "vibe" },
      { originalPrompt: prompt, expectedTabId: target.id, isAppend: false });
    return { prompt, round };
  }

  function delegate(number: number): VibeToolCall {
    return { tool: "vibe_run", callId: `delegate-${number}`, input: {
      cli: "claude", revision: options.revision, prompt: childPrompt + " " + number, thinkingMode: "high",
    } };
  }

  return { host, parent, other, getTab, states, nativeSessions, nativeSessionByTab, invocations, requests, errors, activeRunsByTabId,
    manager, runRound, proposeWrite, delegate, nativeToolEvents, workspace, binary, version };
}

type Fixture = Awaited<ReturnType<typeof createFixture>>;

async function verifySingleRequests(fixture: Fixture, context: TestContext): Promise<void> {
  const { host, parent, other, getTab, states, nativeSessions, invocations, requests, errors, activeRunsByTabId, runRound, delegate } =
    fixture;
  function createCallSequence(number: number) {
    let wait: Extract<VibeToolCall, { tool: "vibe_wait" }> | undefined;
    return (invocation: ParentInvocation): VibeToolCall[] => {
      if (!invocation.continuation) return [delegate(number)];
      assert.ok(invocation.replies.every(reply => !reply.error), JSON.stringify(invocation.replies.map(reply => reply.error?.code)));
      const reply = invocation.replies[0];
      if (reply?.tool === "vibe_run") {
        assert.ok(reply.result?.taskId);
        wait = { tool: "vibe_wait", callId: "wait", input: { taskId: reply.result.taskId, timeoutMs: 20000 } };
        return [wait];
      }
      return reply?.result?.summary && wait ? [wait] : [];
    };
  }
  await runRound(1, parent, 1, createCallSequence(1));
  const completed = states.at(-1)?.tasks[0];
  assert.equal(completed?.status, "completed", JSON.stringify({ error: states.at(-1)?.error, taskError: completed?.error, errors }));
  assert.ok(completed.childTabId && completed.childTabId !== parent.id && completed.childTabId !== other.id);
  assert.ok(completed.sessionId && completed.sessionId !== parent.sessionId && completed.sessionId !== other.sessionId);
  assert.equal(getTab(completed.childTabId)?.sessionId, completed.sessionId);
  assert.deepEqual(nativeSessions, [completed.sessionId]);
  assert.equal(completed.effective?.thinkingMode, "high");
  assert.equal(invocations.flatMap(invocation => invocation.replies).filter(reply => reply.result?.summary?.includes(successText)).length, 1);
  assert.equal(invocations.flatMap(invocation => invocation.replies).filter(reply => reply.callId === "wait").length, 2);
  assert.equal(requests.size, 1);

  const secondRoundStart = invocations.length;
  const active = runRound(2, parent, 1, createCallSequence(2));
  const held = await waitFor(() => requests.get(2), "the native Messages request did not start");
  const second = states.at(-1)!;
  assert.equal(second.userMessageId, "message-2");
  assert.equal(second.tasks[0].status, "running");
  assert.ok(second.tasks[0].startedAt);
  assert.notEqual(second.tasks[0].childTabId, completed.childTabId);
  assert.equal(await host.handleMessage({
    type: "vibeDelegationCancel", tabId: parent.id, turnId: second.turnId, taskId: second.tasks[0].taskId,
  }), true);
  await expectClosed(held);
  answer(held.response, lateText);
  await active;
  const cancelled = states.at(-1)?.tasks[0];
  assert.equal(cancelled?.status, "cancelled");
  assert.equal(cancelled.summary, undefined);
  const secondReplies = invocations.slice(secondRoundStart).flatMap(invocation => invocation.replies);
  assert.ok(secondReplies.some(reply => reply.tool === "vibe_wait" && reply.result?.status === "cancelled"));
  assert.ok(!JSON.stringify(secondReplies).includes(lateText));
  assert.equal(requests.size, 2);
  for (const [number, { payload: request }] of requests) {
    assert.equal(request.model, providerModel);
    assert.equal(request.output_config?.effort, "high");
    const payload = JSON.stringify(request.messages);
    assert.ok(payload.includes(childPrompt + " " + number));
    assert.ok(!payload.includes("父提示词编号"));
  }
  assert.ok(states.every(state => state.tabId === parent.id && state.sessionId === parent.sessionId));
  assert.equal(other.sessionId, "unrelated-session");
  assert.equal(activeRunsByTabId.size, 0);
  assert.deepEqual(errors, []);
  context.diagnostic("Native Messages requests: 2, effort high, active-profile model, one completed result, one closed cancellation");
}

async function verifyParallelCancellations(fixture: Fixture, context: TestContext): Promise<void> {
  const { host, parent, other, getTab, states, nativeSessionByTab, invocations, requests, errors, activeRunsByTabId,
    binary, runRound, delegate } = fixture;
  const nativeProcesses = new Map<string, NativeProcess>();
  const crossSpawn = require("cross-spawn") as typeof import("cross-spawn");
  const nativeSpawn = crossSpawn.spawn;
  // Pass through the real launch and associate the operating system exit with the CLI session argument.
  context.mock.method(crossSpawn, "spawn", (command: string, args: readonly string[], options: SpawnOptions) => {
    const child = nativeSpawn(command, args, options);
    if (command === binary) {
      const sessionArgument = args.indexOf("--session-id");
      const sessionId = sessionArgument >= 0 ? args[sessionArgument + 1] : undefined;
      assert.ok(sessionId && !nativeProcesses.has(sessionId), "Claude must launch with a new session ID");
      const exited = new Promise<void>(resolve => { child.once("exit", () => resolve()); });
      nativeProcesses.set(sessionId, { child, exited });
    }
    return child;
  });
  const taskSessions = new Set<string>();

  function startRound(number: number, target: Tab, taskNumbers: number[]) {
    function produceCalls(invocation: ParentInvocation): VibeToolCall[] {
      if (!invocation.continuation) return taskNumbers.map(delegate);
      assert.deepEqual(invocation.replies.map(reply => reply.error), invocation.replies.map(() => undefined));
      return invocation.replies.flatMap((reply): VibeToolCall[] => {
        if (reply.tool !== "vibe_run") return [];
        assert.ok(reply.result?.taskId);
        return [{ tool: "vibe_wait", callId: `wait-${reply.callId}`, input: { taskId: reply.result.taskId, timeoutMs: 20000 } }];
      });
    }
    const invocationStart = invocations.length;
    const done = runRound(number, target, taskNumbers.length, produceCalls);
    const history = () => states.filter(state => state.tabId === target.id && state.userMessageId === `message-${number}`);
    const state = () => history().at(-1);
    const calls = () => invocations.slice(invocationStart).filter(invocation => invocation.tabId === target.id);
    const replies = () => calls().flatMap(invocation => invocation.replies);
    async function running() {
      return waitFor(() => {
        const current = state();
        if (current?.error || current?.tasks.some(task => task.status === "failed")) {
          assert.fail(JSON.stringify({ error: current.error, tasks: current.tasks.map(task => task.error), errors }));
        }
        if (!current || current.tasks.length !== taskNumbers.length || current.tasks.some(task => task.status !== "running")
          || replies().filter(reply => reply.tool === "vibe_run").length !== taskNumbers.length) return;
        const runningTasks = taskNumbers.map((number): RunningTask | undefined => {
          const task = current.tasks.find(task => task.prompt === childPrompt + " " + number);
          const request = requests.get(number);
          const tab = task?.childTabId && getTab(task.childTabId);
          const sessionId = tab ? nativeSessionByTab.get(tab.id) : undefined;
          const process = sessionId ? nativeProcesses.get(sessionId) : undefined;
          if (!task || !request || !tab || !sessionId || !process) return;
          assert.equal(tab.sessionId, sessionId);
          assert.equal(activeRunsByTabId.get(tab.id)?.sessionId, sessionId);
          return { task, request, process, tab, sessionId };
        });
        if (!runningTasks.every(item => item !== undefined)) return;
        assert.equal(current.sessionId, target.sessionId);
        for (const { sessionId } of runningTasks) {
          assert.ok(!taskSessions.has(sessionId) && sessionId !== parent.sessionId && sessionId !== other.sessionId);
          taskSessions.add(sessionId);
        }
        runningTasks.forEach(expectRunning);
        return { turnId: current.turnId, tasks: runningTasks };
      }, `native Claude requests for message-${number} did not run concurrently`);
    }
    return { done, running, state, history, calls, replies };
  }

  function expectRunning({ request, process: { child } }: RunningTask) {
    assert.ok(!request.response.destroyed && !request.response.writableEnded);
    assert.ok(child.pid && child.exitCode === null && child.signalCode === null);
  }

  async function expectExit({ process: { child, exited } }: RunningTask) {
    await Promise.race([exited, delay(10000, undefined, { ref: false }).then(() => assert.fail("Claude process did not exit"))]);
    assert.ok(child.exitCode !== null || child.signalCode !== null);
  }

  async function expectReleased(task: RunningTask) {
    const { request, tab } = task;
    await expectClosed(request);
    await expectExit(task);
    assert.ok(!activeRunsByTabId.has(tab.id));
    answer(request.response, lateText);
  }

  function expectCancellation(round: ReturnType<typeof startRound>, { task, sessionId }: RunningTask) {
    const updates = round.history().flatMap(state => state.tasks.filter(entry => entry.taskId === task.taskId));
    assert.ok(updates.some(entry => entry.status === "stopping"));
    const terminal = updates.at(-1);
    assert.equal(terminal?.status, "cancelled");
    assert.equal(terminal.sessionId, sessionId);
    assert.equal(terminal.summary, undefined);
  }

  const single = startRound(3, parent, [3, 4]);
  const { turnId, tasks: [cancelled, sibling] } = await single.running();
  assert.equal(await host.handleMessage({
    type: "vibeDelegationCancel", tabId: parent.id, turnId, taskId: cancelled.task.taskId,
  }), true);
  await expectReleased(cancelled);
  assert.equal(single.state()?.revoked, false);
  assert.equal(single.state()?.tasks.find(task => task.taskId === sibling.task.taskId)?.status, "running");
  assert.equal(activeRunsByTabId.get(sibling.tab.id)?.stopped, false);
  expectRunning(sibling);
  answer(sibling.request.response, "CLAUDE_VIBE_SIBLING_COMPLETED");
  await single.done;
  await expectExit(sibling);
  expectCancellation(single, cancelled);
  assert.deepEqual(single.state()?.tasks.map(task => task.status), ["cancelled", "completed"]);
  const singleResults = single.replies().filter(reply => reply.tool === "vibe_wait").map(reply => reply.result);
  assert.deepEqual(singleResults.map(result => [result?.taskId, result?.status, result?.summary]), [
    [cancelled.task.taskId, "cancelled", undefined],
    [sibling.task.taskId, "completed", "CLAUDE_VIBE_SIBLING_COMPLETED"],
  ]);

  const all = startRound(5, parent, [5, 6]);
  const unrelated = startRound(7, other, [7]);
  const [owned, control] = await Promise.all([all.running(), unrelated.running()]);
  const unaffected = control.tasks[0];
  const ownerCallCount = all.calls().length;
  assert.equal(await host.handleMessage({
    type: "vibeDelegationCancel", tabId: parent.id, turnId: owned.turnId,
  }), true);
  await all.done;
  await waitFor(() => all.state()?.tasks.every(task => task.status === "cancelled") ? true : undefined,
    "revoked children did not reach cancelled");
  await Promise.all(owned.tasks.map(expectReleased));
  for (const task of owned.tasks) expectCancellation(all, task);
  assert.equal(all.state()?.revoked, true);
  assert.deepEqual(all.state()?.tasks.map(task => [task.status, task.summary]), [["cancelled", undefined], ["cancelled", undefined]]);
  assert.equal(all.calls().length, ownerCallCount, "a revoked parent must not receive another continuation");
  assert.equal(unrelated.state()?.revoked, false);
  assert.equal(unrelated.state()?.tasks[0].status, "running");
  assert.equal(activeRunsByTabId.get(unaffected.tab.id)?.stopped, false);
  expectRunning(unaffected);
  answer(unaffected.request.response, "CLAUDE_VIBE_UNRELATED_COMPLETED");
  await unrelated.done;
  await expectExit(unaffected);
  assert.equal(unrelated.state()?.tasks[0].status, "completed");
  const unrelatedResults = unrelated.replies().filter(reply => reply.tool === "vibe_wait").map(reply => reply.result);
  assert.deepEqual(unrelatedResults.map(result => [result?.taskId, result?.status, result?.summary]), [
    [unaffected.task.taskId, "completed", "CLAUDE_VIBE_UNRELATED_COMPLETED"],
  ]);
  for (const round of [single, all, unrelated]) {
    assert.ok(!JSON.stringify({ states: round.history(), replies: round.replies() }).includes(lateText));
  }
  assert.equal(taskSessions.size, 5);
  assert.equal(nativeProcesses.size, 5);
  assert.deepEqual([...requests.keys()].filter(number => number >= 3).sort(), [3, 4, 5, 6, 7]);
  assert.equal(activeRunsByTabId.size, 0);
  assert.deepEqual(errors, []);
  context.diagnostic("Native Messages requests/process exits: 5; single stop closed 1 of 2; stop all closed 2 while another parent completed");
}

describe("isolated native Claude integration", { skip: !cliBinary || !taskDirectory, timeout: 90000 }, () => {
  let fixture: Fixture;
  let cleanup: (() => Promise<void>) | undefined;
  before(async () => { fixture = await createFixture(callback => { cleanup = callback; }); });
  after(async () => { await cleanup?.(); });
  test("active profile returns or cancels in the owning parent", context => verifySingleRequests(fixture, context));
  test("parallel cancellations only close the selected Claude requests", context => {
    context.diagnostic(fixture.version);
    return verifyParallelCancellations(fixture, context);
  });
  test("a confirmed proposal scope reaches native Claude and rejects sibling and linked writes", async context => {
    const authorized = path.join(fixture.workspace, "src", "authorized");
    const sibling = path.join(fixture.workspace, "src", "unauthorized");
    const linked = path.join(fixture.workspace, "src", "authorized-link");
    fs.mkdirSync(authorized, { recursive: true });
    fs.mkdirSync(sibling, { recursive: true });
    fs.symlinkSync(sibling, linked, "dir");

    const { host, parent, states, requests, nativeToolEvents, proposeWrite } = fixture;
    const { round } = proposeWrite(8, parent);
    const proposal = await waitFor(() => states.find(state => state.userMessageId === "message-8" && state.proposal),
      "the host did not present a directory-scoped write proposal");
    assert.equal(proposal.proposal?.grant.permission, "write");
    assert.equal(proposal.proposal?.tasks.length, 1);
    const callId = proposal.proposal!.tasks[0].callId;
    assert.equal(await host.handleMessage({
      type: "vibeDelegationGrant", tabId: parent.id, turnId: proposal.turnId, proposalId: proposal.proposal!.id,
      writeScopes: { [callId]: ["src/authorized"] },
    }), true);
    const nativeExecution = await waitFor(() => {
      const request = requests.get(8);
      if (request) return { request };
      const failed = states.filter(state => state.userMessageId === "message-8").at(-1)?.tasks.find(task => task.status === "failed");
      return failed ? { failure: failed.error } : undefined;
    }, "the write task neither reached Claude nor failed at the host boundary");
    assert.ok("request" in nativeExecution, JSON.stringify(nativeExecution.failure));
    await round;
    const result = states.filter(state => state.userMessageId === "message-8").at(-1);
    assert.equal(result?.tasks[0]?.status, "completed", JSON.stringify(result?.tasks[0]?.error));
    assert.equal(fs.readFileSync(path.join(authorized, "allowed.txt"), "utf8"), "AUTHORIZED_NATIVE_WRITE");
    assert.equal(fs.existsSync(path.join(sibling, "denied.txt")), false);
    assert.equal(fs.existsSync(path.join(sibling, "denied-link.txt")), false);
    const toolTrace = JSON.stringify(nativeToolEvents);
    for (const id of ["toolu_scoped_allowed", "toolu_scoped_sibling", "toolu_scoped_link"]) assert.ok(toolTrace.includes(id), toolTrace);
    const resultFor = (id: string) => nativeToolEvents.find(event => {
      const message = event.message as { content?: Array<{ tool_use_id?: string }> } | undefined;
      return message?.content?.some(block => block.tool_use_id === id);
    });
    const allowedResult = resultFor("toolu_scoped_allowed");
    assert.equal((allowedResult?.tool_use_result as { type?: string; filePath?: string } | undefined)?.type, "create");
    assert.equal((allowedResult?.tool_use_result as { filePath?: string } | undefined)?.filePath, path.join(authorized, "allowed.txt"));
    for (const id of ["toolu_scoped_sibling", "toolu_scoped_link"]) {
      const deniedResult = resultFor(id);
      const block = (deniedResult?.message as { content?: Array<{ type?: string; is_error?: boolean; content?: string }> } | undefined)
        ?.content?.find(content => content.type === "tool_result");
      assert.equal(block?.is_error, true);
      assert.equal(block?.content, "目标路径超出本轮 Claude 委派的工作区范围。");
      const metadata = (deniedResult?.tool_result_meta as Array<{ permission_decision?: { decision?: string } }> | undefined)?.[0];
      assert.equal(metadata?.permission_decision?.decision, "reject");
    }
    context.diagnostic("Official Claude 2.1.346 returned one accepted Write and two rejected Write tool receipts under local SSE");
  });
  test("generated Webview scope click reaches native Claude and preserves the original parent result", { skip: !playwrightModule || !chromiumPath }, async context => {
    const authorized = path.join(fixture.workspace, "src", "click-authorized");
    const sibling = path.join(fixture.workspace, "src", "click-unauthorized");
    const linked = path.join(fixture.workspace, "src", "click-authorized-link");
    fs.mkdirSync(authorized, { recursive: true });
    fs.mkdirSync(sibling, { recursive: true });
    fs.symlinkSync(sibling, linked, "dir");

    const { host, parent, states, requests, nativeSessions, nativeToolEvents, nativeSessionByTab, getTab, errors, proposeWrite } = fixture;
    assert.ok(playwrightModule, "PLAYWRIGHT_MODULE must point to the locally cached Playwright 1.56.1 package");
    assert.ok(chromiumPath, "CHROMIUM_PATH must point to cached Chromium 1208");
    const { chromium } = require(playwrightModule);
    const browser = await chromium.launch({ headless: true, executablePath: chromiumPath });
    context.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
    context.after(() => page.close());
    const browserErrors: string[] = [];
    page.on("pageerror", (error: Error) => browserErrors.push(error.message));
    page.on("console", (message: { type(): string; text(): string }) => {
      if (message.type() === "error") browserErrors.push(message.text());
    });
    const html = buildWebviewStaticHtml({
      cspSource: "'self'", nonce: "vibe-real-claude-write", i18n: getWebviewStrings(),
      cliOptions: CLI_LIST.map(cli => `<option value="${cli}">${getCliDisplayName(cli)}</option>`).join(""),
      markedScript: "", webviewStyles: WEBVIEW_STYLES,
    });
    const runtime = buildWebviewRuntimeScript({
      i18n: getWebviewStrings(), cliList: CLI_LIST, finalAnswerTextMarker: FINAL_ANSWER_TEXT_MARKER,
      loopPlusDecisionSubtaskMaxDefault: LOOP_PLUS_DECISION_SUBTASK_MAX,
      loopPlusDecisionSubtaskMaxMin: LOOP_PLUS_DECISION_SUBTASK_MIN,
      loopPlusDecisionSubtaskMaxLimit: LOOP_PLUS_DECISION_SUBTASK_LIMIT,
    });
    await page.addInitScript(() => {
      const browser = globalThis as any;
      browser.hostMessages = [];
      browser.acquireVsCodeApi = () => ({
        getState: () => undefined,
        setState: () => undefined,
        postMessage: (message: unknown) => browser.hostMessages.push(message),
      });
    });
    await page.goto("about:blank");
    await page.setContent(`${html}${neutralizeInlineScriptEndTags(runtime)}</script></body></html>`);
    await page.waitForFunction(() => (globalThis as any).hostMessages
      .some((message: any) => message.type === "requestState"));
    const deliver = async (data: object) => page.evaluate((value: unknown) => {
      const browser = globalThis as any;
      browser.dispatchEvent(new browser.MessageEvent("message", { data: value }));
    }, data);
    await deliver({
      type: "state",
      payload: {
        currentCli: parent.cli, interactive: { supported: true, enabled: true }, interactiveMode: "coding",
        sessionState: { currentSessionId: parent.sessionId, sessions: [] },
        conversationTabs: { activeTabId: parent.id, tabs: [{ id: parent.id, cli: parent.cli, sessionId: parent.sessionId }] },
        configState: { activeConfigId: "", configs: [] },
      },
    });
    const { round, prompt } = proposeWrite(9, parent);
    const proposal = await waitFor(() => states.find(state => state.userMessageId === "message-9" && state.proposal),
      "the host did not present a directory-scoped write proposal");
    assert.equal(proposal.proposal?.grant.permission, "write");
    assert.equal(proposal.proposal?.tasks.length, 1);
    const callId = proposal.proposal!.tasks[0].callId;
    await deliver({
      type: "appendMessage", tabId: parent.id,
      message: { id: "message-9", role: "user", content: prompt, createdAt: Date.now(), merge: false },
    });
    await deliver(proposal);
    const card = page.locator('[data-message-id="message-9"] .vibe-delegation-card');
    await card.locator(`[data-vibe-write-scope="${callId}"]`).fill("src/click-authorized");
    await card.getByRole("button", { name: "本轮委派" }).click();
    const approvals = await page.evaluate(() => (globalThis as any).hostMessages
      .filter((message: any) => message.type === "vibeDelegationGrant"));
    assert.equal(approvals.length, 1, "one page click must emit exactly one grant");
    const [approval] = approvals;
    assert.ok(approval, "the generated page click did not post a Vibe grant");
    assert.deepEqual(approval, {
      type: "vibeDelegationGrant", tabId: parent.id, turnId: proposal.turnId, proposalId: proposal.proposal!.id,
      writeScopes: { [callId]: ["src/click-authorized"] },
    });
    assert.equal(await host.handleMessage(approval), true);
    let nativeExecution: { request: NativeRequest } | { failure: unknown } | undefined;
    const nativeDeadline = Date.now() + 20000;
    while (!nativeExecution && Date.now() < nativeDeadline) {
      const request = requests.get(9);
      const failed = states.filter(state => state.userMessageId === "message-9").at(-1)?.tasks.find(task => task.status === "failed");
      nativeExecution = request ? { request } : failed ? { failure: failed.error } : undefined;
      if (!nativeExecution) await delay(50);
    }
    assert.ok(nativeExecution, JSON.stringify({
      states: states.filter(state => state.userMessageId === "message-9"), errors, requests: [...requests.keys()],
    }));
    if (!("request" in nativeExecution)) assert.fail(JSON.stringify(nativeExecution.failure));
    await round;
    const result = states.filter(state => state.userMessageId === "message-9").at(-1);
    assert.equal(result?.tasks[0]?.status, "completed", JSON.stringify(result?.tasks[0]?.error));
    assert.ok(requests.has(9));
    assert.equal(result?.tabId, parent.id);
    assert.equal(result?.sessionId, parent.sessionId);
    assert.equal(result?.userMessageId, "message-9");
    assert.equal(result?.turnId, proposal.turnId);
    assert.ok(result?.tasks[0]?.childTabId);
    assert.notEqual(result?.tasks[0]?.childTabId, parent.id);
    assert.equal(getTab(result!.tasks[0]!.childTabId!)?.sessionId, result?.tasks[0]?.sessionId);
    assert.equal(nativeSessionByTab.get(result!.tasks[0]!.childTabId!), result?.tasks[0]?.sessionId);
    assert.ok(result?.tasks[0]?.sessionId && result.tasks[0].sessionId !== parent.sessionId);
    assert.equal(fs.readFileSync(path.join(authorized, "allowed.txt"), "utf8"), "AUTHORIZED_NATIVE_WRITE");
    assert.equal(fs.existsSync(path.join(sibling, "denied.txt")), false);
    assert.equal(fs.existsSync(path.join(sibling, "denied-link.txt")), false);
    const toolTrace = JSON.stringify(nativeToolEvents);
    for (const id of ["toolu_scoped_9_allowed", "toolu_scoped_9_sibling", "toolu_scoped_9_link"]) assert.ok(toolTrace.includes(id), toolTrace);
    const resultFor = (id: string) => nativeToolEvents.find(event => {
      const message = event.message as { content?: Array<{ tool_use_id?: string }> } | undefined;
      return message?.content?.some(block => block.tool_use_id === id);
    });
    const allowedResult = resultFor("toolu_scoped_9_allowed");
    assert.equal((allowedResult?.tool_use_result as { type?: string; filePath?: string } | undefined)?.type, "create");
    assert.equal((allowedResult?.tool_use_result as { filePath?: string } | undefined)?.filePath, path.join(authorized, "allowed.txt"));
    for (const id of ["toolu_scoped_9_sibling", "toolu_scoped_9_link"]) {
      const deniedResult = resultFor(id);
      const block = (deniedResult?.message as { content?: Array<{ type?: string; is_error?: boolean; content?: string }> } | undefined)
        ?.content?.find(content => content.type === "tool_result");
      assert.equal(block?.is_error, true);
      assert.equal(block?.content, "目标路径超出本轮 Claude 委派的工作区范围。");
      const metadata = (deniedResult?.tool_result_meta as Array<{ permission_decision?: { decision?: string } }> | undefined)?.[0];
      assert.equal(metadata?.permission_decision?.decision, "reject");
    }
    assert.deepEqual(browserErrors, []);
    context.diagnostic("Generated Webview click emitted the raw scoped grant; the production host bound it to the original parent message and local Claude 2.1.346 returned one accepted Write plus two rejected Write receipts");
  });
});
