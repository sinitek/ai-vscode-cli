import { strict as assert } from "node:assert";
import { execFileSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import * as path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { after, before, describe, test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import type { CliName } from "../../cli/types";
import type { InteractiveTabRun } from "../../extensionHost/promptExecutionShared";
import type { createVibeDelegationHost as CreateVibeDelegationHost } from "../../extensionHost/vibeDelegationHost";
import type { PromptRunInput, PromptRunTarget } from "../../promptRunTypes";
import type { ConversationTabRecord } from "../../sessionTabs";
import type { VibeTaskState, VibeTurnState } from "../../vibeDelegationRuntime";
import type { VibeDelegationTaskControlAction } from "../../vibeDelegationTypes";
import type { ChatMessage } from "../../webview/types";
import { installVscodeMock } from "../vscodeMock";

type ProviderRequest = { model: string; messages: unknown[]; stream?: boolean; reasoning_effort?: string };
type NativeRequest = { payload: ProviderRequest; response: ServerResponse; closed: Promise<void> };
type NativeProcess = { child: ChildProcess; home: string; exited: Promise<void>; stderr: string; sessions: Set<string> };
type Tab = ConversationTabRecord;
type RunningTask = { task: VibeTaskState; request: NativeRequest; process: NativeProcess; tab: Tab; sessionId: string };
type ToolReply = { callId: string; tool: string; result?: { taskId: string; status?: VibeTaskState["status"]; summary?: string; action?: string; ok?: boolean; code?: string }; error?: { code: string } };
type PublishedState = Omit<VibeTurnState, "tasks"> & {
  sessionId: string | null;
  tasks: Array<VibeTaskState & { availableControls: VibeDelegationTaskControlAction[] }>;
};

const childPrompt = "DSH_INTEGRATION_CHILD_CASE_";
const childSuccess = "DSH_VIBE_CHILD_COMPLETED_";
const lateText = "DSH_VIBE_LATE_PROVIDER_RESULT";
const providerModel = "deepseek-v4.1-flash";
const providerWire = JSON.stringify(["sinitek-custom", providerModel]);
const virtualKey = "dsh-vibe-loopback-fixture";
const noop = () => undefined;
const controlCase = 6;
const supplement = `${childPrompt}9 请补查原任务的第二项。`;

async function waitFor<T>(read: () => T | undefined, description: string): Promise<T> {
  const deadline = Date.now() + 30000;
  let result = read();
  while (result === undefined) {
    assert.ok(Date.now() < deadline, description);
    await delay(50);
    result = read();
  }
  return result;
}

async function expectClosed(request: NativeRequest): Promise<void> {
  await Promise.race([request.closed, delay(12000, undefined, { ref: false }).then(() => assert.fail("DSH provider request stayed open after cancellation"))]);
  assert.equal(request.response.destroyed, true);
  assert.equal(request.response.writableEnded, false, "the provider connection must close before a late response");
}

function streamAnswer(response: ServerResponse, text: string): void {
  const chunks = [
    { id: "chatcmpl-dsh-vibe-fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
    { id: "chatcmpl-dsh-vibe-fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: text }, finish_reason: null }] },
    { id: "chatcmpl-dsh-vibe-fixture", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ];
  response.end(`${chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`);
}

function holdRequest(response: ServerResponse, heartbeatText: string): void {
  response.writeHead(200, { "content-type": "text/event-stream", connection: "keep-alive" }).flushHeaders();
  response.write(`data: ${JSON.stringify({ id: "chatcmpl-dsh-vibe-fixture", object: "chat.completion.chunk",
    choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] })}\n\n`);
  const heartbeat = setInterval(() => {
    if (!response.destroyed && !response.writableEnded) response.write(`data: ${JSON.stringify({ id: "chatcmpl-dsh-vibe-fixture",
      choices: [{ index: 0, delta: { content: heartbeatText }, finish_reason: null }] })}\n\n`);
  }, 250);
  heartbeat.unref();
  response.once("close", () => clearInterval(heartbeat));
}

function providerUserTexts(payload: ProviderRequest): string[] {
  const messages = payload.messages as Array<{ role?: string; content?: string | Array<{ text?: string }> }>;
  return messages.filter(message => message.role === "user").map(({ content }) =>
    typeof content === "string" ? content : content?.map(part => part.text ?? "").join("\n") ?? "");
}

function providerText(payload: ProviderRequest): string {
  return providerUserTexts(payload).at(-1) ?? "";
}

function toolReplies(request: NativeRequest): ToolReply[] {
  const line = providerText(request.payload).split("\n").find(value => value.startsWith('[{"callId":'));
  assert.ok(line, "the current native parent request must contain host tool results");
  return JSON.parse(line) as ToolReply[];
}

function answerWithCalls(request: NativeRequest, calls: Array<{ callId: string; tool: string; input: object }>): void {
  const challenge = challengeFor(request.payload);
  assert.ok(challenge, "the native parent request must contain the current host challenge");
  assert.equal(request.response.destroyed, false);
  streamAnswer(request.response, `[final_answer]\n[vibe_tool_calls:${challenge}]\n${JSON.stringify(calls)}\n[/vibe_tool_calls]`);
}

function challengeFor(payload: ProviderRequest): string | undefined {
  const all = JSON.stringify(payload.messages).matchAll(/\[vibe_tool_calls:([A-Za-z0-9_-]+)\]/gu);
  return [...all].at(-1)?.[1];
}

function parentCaseFor(payload: ProviderRequest): number | undefined {
  const all = JSON.stringify(payload.messages).matchAll(/PARENT_CASE_(\d+)/gu);
  const last = [...all].at(-1)?.[1];
  return last ? Number(last) : undefined;
}

function readProductionComposition(): string {
  const source = ts.createSourceFile("extension.ts", fs.readFileSync("src/extension.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const functions = ["resolveVibeWorkspaceRoot", "getVibeParentBoundary", "resolveVibeWriteScope", "getVibeTargetBoundary", "readVibeDelegationTargetRestriction",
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

const cliBinary = process.env.VIBE_DSH_INTEGRATION_BINARY;
const taskDirectory = process.env.VIBE_DSH_INTEGRATION_DIR;

async function createFixture(registerCleanup: (cleanup: () => Promise<void>) => void) {
  const root = fs.realpathSync(taskDirectory!);
  const binary = path.resolve(cliBinary!);
  assert.equal(path.basename(binary), "dsh");
  assert.ok(fs.statSync(fs.realpathSync(binary)).isFile());
  const version = execFileSync(binary, ["--version"], { encoding: "utf8", timeout: 10000 }).trim();
  assert.equal(version, "0.2.2-rc.5");

  const isolated = fs.mkdtempSync(path.join(root, "fixture-"));
  const home = path.join(isolated, "home");
  const workspace = path.join(isolated, "workspace");
  const temp = path.join(isolated, "tmp");
  for (const directory of [home, workspace, temp]) fs.mkdirSync(directory);
  const originalEnvironment = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, TMPDIR: temp, TMP: temp, TEMP: temp,
    PATH: [path.dirname(binary), path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter),
    DSH_HOME: path.join(home, ".dsh"), DSH_PERMISSION_MODE: "danger-full-access",
    SINITEK_DSH_API_KEY: virtualKey,
    DSH_DISABLE_AUTO_UPDATE: "1", NO_COLOR: "1",
  });
  const restoreEnvironment = () => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, originalEnvironment);
  };

  const nativeRequests = new Map<number, NativeRequest>();
  const controlRequests: NativeRequest[] = [];
  const providerEvents: string[] = [];
  const childRequestNumbers = new Set<number>([2, 4, 5, 6, 7, 8, 9]);
  const childRequestCounts = new Map<number, number>();
  const parentRequestCount = new Map<number, number>();
  const server = createServer((request, response) => {
    if (request.method !== "POST" || request.url?.split("?")[0] !== "/v1/chat/completions") {
      providerEvents.push(`${request.method ?? "?"} ${request.url ?? "?"}`);
      response.writeHead(404).end();
      return;
    }
    if (request.headers.authorization !== `Bearer ${virtualKey}`) {
      providerEvents.push("rejected synthetic provider authorization");
      response.writeHead(401).end();
      return;
    }
    let body = "";
    request.setEncoding("utf8").on("data", chunk => { body += chunk; });
    request.on("end", () => {
      const payload = JSON.parse(body) as ProviderRequest;
      providerEvents.push(`completion ${payload.model} stream=${String(payload.stream)}`);
      if (payload.model !== providerModel) {
        response.writeHead(400).end();
        return;
      }
      const requestText = JSON.stringify(payload.messages);
      const childMatch = [...requestText.matchAll(new RegExp(childPrompt + "(\\d+)", "gu"))].at(-1);
      const challenge = challengeFor(payload);
      const caseNumber = parentCaseFor(payload);
      const closed = new Promise<void>(resolve => response.once("close", resolve));
      if (challenge && caseNumber !== undefined) {
        if (caseNumber === controlCase) {
          controlRequests.push({ payload, response, closed });
          holdRequest(response, "");
          return;
        }
        const priorCount = parentRequestCount.get(caseNumber) ?? 0;
        parentRequestCount.set(caseNumber, priorCount + 1);
        const callsByCase: Record<number, number[]> = { 1: [2], 3: [4], 5: [5] };
        const children = priorCount === 0 ? callsByCase[caseNumber] ?? [] : [];
        const content = children.length
          ? `[final_answer]\n[vibe_tool_calls:${challenge}]\n${JSON.stringify(children.map(number => ({
            callId: `dsh-child-${number}`, tool: "vibe_run", input: {
              cli: "dsh", revision: currentRevision(), prompt: `${childPrompt}${number}`, model: providerModel, thinkingMode: "low",
            },
          })))}\n[/vibe_tool_calls]`
          : `[final_answer] 父 DSH 合成回合已完成 PARENT_CASE_${caseNumber}`;
        response.writeHead(200, { "content-type": "text/event-stream" }).flushHeaders();
        streamAnswer(response, content);
        return;
      }
      if (childMatch) {
        const number = Number(childMatch[1]);
        childRequestCounts.set(number, (childRequestCounts.get(number) ?? 0) + 1);
        if (!childRequestNumbers.has(number) || nativeRequests.has(number)) {
          response.writeHead(400).end();
          return;
        }
        nativeRequests.set(number, { payload, response, closed });
        response.once("close", () => providerEvents.push(`child-${number}-close destroyed=${String(response.destroyed)} ended=${String(response.writableEnded)}`));
        holdRequest(response, number === 8 || number === 9 ? "" : "waiting ");
        return;
      }
      response.writeHead(400).end();
    });
  });
  let activeRevision = "";
  const currentRevision = () => activeRevision;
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
  assert.equal(require("node:os").homedir(), home);
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const baseURL = `http://127.0.0.1:${address.port}/v1`;
  installVscodeMock();
  const nativeProcesses = new Map<string, NativeProcess[]>();
  const spawnEvents: Array<{ command: string; cwd?: string | URL; dshHome?: string }> = [];
  const wireEvents: string[] = [];
  const startupEvents: Array<{ command: string; cwd?: string }> = [];
  const sessions: string[] = [];
  const sessionByTab = new Map<string, string>();
  const tabs: Tab[] = [
    { id: "dsh-parent-tab", cli: "dsh", sessionId: null, sessionIdByCli: {}, createdAt: 1 },
    { id: "dsh-unrelated-tab", cli: "dsh", sessionId: null, sessionIdByCli: {}, createdAt: 2 },
  ];
  const getTab = (tabId: string) => tabs.find(tab => tab.id === tabId);
  const { createSessionTabsController, getConversationTabSessionIdForCli } = require("../../sessionTabs") as typeof import("../../sessionTabs");
  const sessionTabs = createSessionTabsController({
    state: { tabs, activeTabId: tabs[0]!.id },
    pendingDrafts: {},
    conversationTabPrefix: "dsh-fixture",
    getCurrentCli: () => "dsh", setCurrentCli: noop, getDefaultCli: () => "dsh",
    isCliName: (value): value is CliName => value === "dsh",
    getLatestSessionId: () => null, getSessionStore: () => undefined,
    getWorkspaceSettings: () => ({}), saveWorkspaceSettings: noop, setCurrentSession: noop,
    setWorkspaceInteractiveModeForCli: () => false, resolveAutoInteractiveModeForConversationTab: () => "coding",
    collectRunningLoopTaskIds: () => new Set(), readLoopTaskRunState: () => ({ isRunning: false, status: null }),
    resolveConversationTabLoopContext: () => ({ taskRole: null, loopTaskId: null }),
    buildSessionLabelFromPrompt: () => null,
  });
  const activeRunsByTabId = new Map<string, InteractiveTabRun>();
  const messages = new Map<string, ChatMessage[]>();
  const states: PublishedState[] = [];
  const invocations: Array<{ tabId: string; userMessageId?: string; turnId: string; tasks: VibeTaskState[] }> = [];
  const errors: string[] = [];
  const errorStacks: string[] = [];
  const runtimeStages: string[] = [];
  const parentTrace: Array<{ phase: string; fields: Record<string, unknown> }> = [];
  const childRunCalls: string[] = [];
  const failNextTabClose = new Set<string>();
  const tabCloseAttempts: Array<{ tabId: string; outcome: "injected-failure" | "closed" }> = [];
  const managerModule = require("../../interactive/manager") as typeof import("../../interactive/manager");
  const manager = new managerModule.InteractiveRunnerManager();
  const managerEvents: string[] = [];
  for (const key of ["setRunner", "disposeIfMatches", "disposeAll", "stopTurnAndRebuild", "endActiveRun"] as const) {
    const original = manager[key].bind(manager);
    (manager as unknown as Record<string, unknown>)[key] = (...args: unknown[]) => {
      managerEvents.push(`${key}:${args.map(value => typeof value === "string" ? value : value === null ? "null" : typeof value).join(",")}`);
      return (original as (...values: unknown[]) => unknown)(...args);
    };
  }
  const childProcesses: NativeProcess[] = [];
  const pendingRounds = new Set<Promise<void>>();
  let revokeParentTurns: () => void = noop;
  let processTracking: { stop(): void } | undefined;
  disposeRunners = async () => {
    try {
      revokeParentTurns();
      for (const run of activeRunsByTabId.values()) run.stop();
      manager.disposeAll();
      await Promise.allSettled(pendingRounds);
      for (const sessionId of sessions) await manager.waitForPendingDisposal("dsh", sessionId);
      // The manager requests DSH disposal synchronously. Wait for ACP processes to exit before removing their homes.
      await Promise.all(childProcesses.map(assertExited));
    } finally {
      processTracking?.stop();
    }
  };

  const send = (payload: Record<string, unknown>) => {
    if (payload.type === "vibeDelegationState") states.push(payload as unknown as typeof states[number]);
  };
  const getMessages = (key: string) => {
    if (!messages.has(key)) messages.set(key, []);
    return messages.get(key)!;
  };
  const configService = require("../../config/configService") as typeof import("../../config/configService");
  const dshModels = require("../../cli/dshConfigModels") as typeof import("../../cli/dshConfigModels");
  const dshDocument = dshModels.createDshExampleDocument(baseURL);
  dshDocument.apiKey = virtualKey;
  dshDocument.models = dshDocument.models.map(model => ({ ...model, reasoningEfforts: { low: "low" } }));
  const profileId = "vibe-dsh-local-integration";
  await configService.saveConfig({ id: profileId, name: "隔离 DSH Vibe 集成", platform: "dsh",
    content: dshModels.serializeDshProfile(dshDocument), createdAt: 1, updatedAt: 1 });
  await configService.activateSavedDshConfig(profileId);
  const selection = await configService.readSharedConfigSelection("dsh");
  assert.equal(selection?.ready, true);
  assert.equal(selection.configId, profileId);
  assert.ok(selection.revision);
  activeRevision = selection.revision;

  const { createModelSettingsHost } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
  const { toVibeResolvedRun } = require("../../extensionHost/vibeDelegationCapabilities") as typeof import("../../extensionHost/vibeDelegationCapabilities");
  const { createVibeDelegationHost } = require("../../extensionHost/vibeDelegationHost") as typeof import("../../extensionHost/vibeDelegationHost");
  const { createVibeDelegationChildExecutor: createNativeChildExecutor } = require("../../extensionHost/vibeDelegationChild") as typeof import("../../extensionHost/vibeDelegationChild");
  const { resolveVibeDelegationWriteScope } = require("../../extensionHost/vibeDelegationWriteScope") as typeof import("../../extensionHost/vibeDelegationWriteScope");
  const { resolveDshVibeDelegationBoundary } = require("../../extensionHost/vibeDelegationDsh") as typeof import("../../extensionHost/vibeDelegationDsh");
  const { createPromptInteractiveRuntimeHost } = require("../../extensionHost/promptInteractiveRuntime") as typeof import("../../extensionHost/promptInteractiveRuntime");
  const cliConfig = require("../../cli/config") as typeof import("../../cli/config");
  const { resolveCliCommand } = require("../../cli/commandResolution") as typeof import("../../cli/commandResolution");
  const { ensureCliModelStore } = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");
  const { isThinkingMode } = require("../../promptRunState") as typeof import("../../promptRunState");
  const { getErrorInfo, isAbortErrorInfo } = require("../../promptRetry") as typeof import("../../promptRetry");
  assert.equal(resolveCliCommand(cliConfig.getCliCommand("dsh"))?.command, binary);
  assert.deepEqual(resolveDshVibeDelegationBoundary({ cli: "dsh", configId: profileId, workspaceKey: workspace, permission: "read" }, binary), { kind: "read-only" });

  const crossSpawn = require("cross-spawn") as typeof import("cross-spawn");
  const nativeSpawn = crossSpawn.spawn;
  processTracking = { stop: noop };
  const replacement = (command: string, args: readonly string[], options: SpawnOptions) => {
    spawnEvents.push({ command, cwd: options.cwd, dshHome: options.env?.DSH_HOME });
    const child = nativeSpawn(command, args, options);
    if (command === binary) {
      const dshHome = options.env?.DSH_HOME;
      assert.ok(dshHome && dshHome.startsWith(temp + path.sep), "each DSH process must use the isolated test DSH_HOME");
      const record: NativeProcess = {
        child, home: dshHome, exited: new Promise<void>(resolve => child.once("exit", resolve)), stderr: "", sessions: new Set(),
      };
      child.stderr?.on("data", chunk => { record.stderr = (record.stderr + String(chunk)).slice(-4000); });
      assert.ok(child.stdin);
      const stdin = child.stdin;
      const write = stdin.write.bind(stdin);
      stdin.write = ((chunk: string | Uint8Array, ...args: unknown[]) => {
        wireEvents.push(`out:${String(chunk).trim()}`);
        return (write as (...values: unknown[]) => boolean)(chunk, ...args);
      }) as typeof stdin.write;
      let stdoutBuffer = "";
      child.stdout?.on("data", chunk => {
        stdoutBuffer += String(chunk);
        const lines = stdoutBuffer.split("\n");
        stdoutBuffer = lines.pop() ?? "";
        for (const line of lines) {
          try {
            const message = JSON.parse(line) as { id?: unknown; method?: unknown; result?: { stopReason?: unknown; sessionId?: unknown }; error?: { code?: unknown; message?: unknown } };
            if (typeof message.result?.sessionId === "string") record.sessions.add(message.result.sessionId);
            wireEvents.push(`in:${JSON.stringify({ id: message.id, method: message.method,
              stopReason: message.result?.stopReason, error: message.error?.code,
              errorType: typeof message.error?.message === "string" ? message.error.message.slice(0, 240) : undefined })}`);
          } catch {
            wireEvents.push(`in:invalid:${line.slice(0, 120)}`);
          }
        }
      });
      const list = nativeProcesses.get(dshHome) ?? [];
      list.push(record);
      nativeProcesses.set(dshHome, list);
      childProcesses.push(record);
    }
    return child;
  };
  const mutableCrossSpawn = crossSpawn as unknown as { spawn: typeof crossSpawn.spawn };
  const restoreSpawn = () => { mutableCrossSpawn.spawn = nativeSpawn; };
  mutableCrossSpawn.spawn = replacement as typeof crossSpawn.spawn;
  processTracking = { stop: restoreSpawn };

  const activeProfiles = new Map<CliName, string>([["dsh", profileId]]);
  const getActiveConfigIdForCli = (cli: CliName) => activeProfiles.get(cli) ?? null;
  const isTabRunActive = (tabId: string) => activeRunsByTabId.get(tabId)?.stopped === false;
  const unexpected = () => assert.fail("Unexpected DSH integration fixture branch");
  const runtime = createPromptInteractiveRuntimeHost({
    AI_TASK_RAW_OUTPUT_MAX_BYTES: 1024, activeRunsByTabId,
    adoptSessionId: (cli, sessionId, tabId) => {
      const tab = getTab(tabId!)!;
      if (!tab.sessionId) tab.sessionId = sessionId;
      tab.sessionIdByCli[cli] = sessionId;
      sessions.push(sessionId);
      sessionByTab.set(tab.id, sessionId);
    },
    applyProcessTitle: noop, applyThinkingWorkspaceFiles: noop, appendTaskRun: noop,
    buildSubagentProgressLabels: () => ({ provider: { codex: "Codex", loop: "Loop", opencode: "OpenCode" }, subagent: "subagent",
      status: { running: "running", completed: "completed", failed: "failed", interrupted: "interrupted" }, errorPrefix: "error: " }),
    buildTaskRunCompletionText: status => status, createMessageId: randomUUID, getActiveConfigIdForCli,
    getConversationTabById: getTab, getWorkspaceKey: () => workspace,
    getEffectiveCliArgs: (cli, model) => modelSettingsHost.getEffectiveCliArgs(cli, model),
    getEffectiveThinkingMode: () => "low", getGlobalHumanInteractionEnabled: () => false,
    getPendingSessionDraft: sessionTabs.getPendingSessionDraft, getSelectedCliModel: () => providerModel,
    getWorkspaceInteractiveMode: () => "coding", getInteractiveRunnerManager: () => manager,
    resolveDshModelWireForRun: (model, configId) => modelSettingsHost.resolveDshModelWireForRun(model, configId),
    loadSessionMessages: (_cli, sessionId) => getMessages(sessionId),
    logCliStartup: ({ command, cwd }) => { startupEvents.push({ command, cwd }); },
    maybeAutoCompactContextAfterPromptSuccess: async () => unexpected(), maybePersistLongTermMemoryFromRun: noop,
    migrateLocalSessionToTargetSession: unexpected, persistMessagesForTab: noop, preparePendingLabel: noop,
    resolveCodexInteractiveSelection: () => null, resolveInteractiveMappedId: () => null,
    resolveInteractiveSessionForResume: async (_cli: CliName, sessionId: string | null) => sessionId, resolveWorkspaceCwd: () => workspace,
    requestHumanInteraction: async () => unexpected(), cancelHumanInteractionForTab: noop, sendPanelMessage: send,
    sendRunStatusForTab: noop, shouldAutoCompactContextAfterRunForTarget: () => false,
    shouldRequireExplicitFinalAnswerForRun: () => true, t: key => key, updateProcessTitle: noop, upsertInteractiveMapping: noop,
  });
  type Options = { targetTabId: string; isAborted?: () => boolean; signal?: AbortSignal };
  let runPromptNow: (input: PromptRunInput, options: Options) => Promise<void>;
  const createVibeDelegationChildExecutor = ((deps: Parameters<typeof createNativeChildExecutor>[0]) => {
    const executor = createNativeChildExecutor(deps);
    const prepare = executor.prepareChild;
    executor.prepareChild = (...args) => {
      childRunCalls.push(`prepare:${args[0]}`);
      const child = prepare(...args);
      const run = child.run;
      child.run = async input => {
        childRunCalls.push(`executor:${child.tabId}`);
        return run(input);
      };
      return child;
    };
    return executor;
  }) as typeof createNativeChildExecutor;
  const createObservedVibeDelegationHost = ((deps: Parameters<typeof createVibeDelegationHost>[0]) => {
    const observed = { ...deps };
    const recordResult = (key: string, result: unknown): void => {
      if ((key === "validate" || key === "checkPermission") && result !== undefined) {
        const value = result as { ok?: unknown; error?: unknown; code?: unknown; message?: unknown };
        const nested = value.error as { code?: unknown; message?: unknown } | undefined;
        runtimeStages.push(`${key}:return:${JSON.stringify({ keys: Object.keys(value), ok: value.ok,
          code: value.code, errorKeys: nested && typeof nested === "object" ? Object.keys(nested) : undefined,
          nestedCode: nested?.code, messageLength: typeof (nested?.message ?? value.message) === "string"
            ? String(nested?.message ?? value.message).length : undefined })}`);
      }
      if (key === "validate" && result && typeof result === "object" && "ok" in result && !result.ok) {
        const error = (result as { error?: { code?: unknown; message?: unknown } }).error;
        runtimeStages.push(`validate:return-denied:${String(error?.code)}:${String(error?.message).slice(0, 240)}`);
      }
      if (key === "checkPermission" && result) {
        const error = result as { code?: unknown; message?: unknown };
        runtimeStages.push(`checkPermission:return-denied:${String(error.code)}:${String(error.message).slice(0, 240)}`);
      }
    };
    const recordThrow = (key: string, error: unknown): void => {
      const value = error as { name?: unknown; code?: unknown; message?: unknown } | null;
      runtimeStages.push(`${key}:throw:${typeof value?.name === "string" ? value.name : typeof error}`
        + `${typeof value?.code === "string" ? `:${value.code}` : ""}`
        + `${typeof value?.message === "string" ? `:${value.message.slice(0, 240)}` : ""}`);
    };
    for (const key of ["validate", "checkPermission", "verifyPermission", "prepareChild"] as const) {
      const operation = observed[key];
      (observed as Record<string, unknown>)[key] = (...args: unknown[]) => {
        runtimeStages.push(`${key}:called`);
        try {
          const result = (operation as (...values: unknown[]) => unknown)(...args);
          if (result && typeof result === "object" && "then" in result) {
            return Promise.resolve(result).then(value => { recordResult(key, value); return value; }, error => {
              recordThrow(key, error);
              throw error;
            });
          }
          recordResult(key, result);
          return result;
        } catch (error) {
          recordThrow(key, error);
          throw error;
        }
      };
    }
    return createVibeDelegationHost(observed);
  }) as typeof createVibeDelegationHost;
  const composition = runInNewContext(readProductionComposition(), {
    fs, vscode: { workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: workspace } }] } },
    activeWorkspaceKey: workspace, buildWorkspaceKey: (cwd: string) => cwd, resolveWorkspaceCwd: () => workspace,
    currentCli: "dsh", modelStore: ensureCliModelStore(), workspaceSettings: {},
    sessionStore: { dsh: { currentId: null, sessions: [] } },
    buildVibeModeTransitionPrompt: (input: PromptRunInput) => input.modelPrompt,
    getWorkspacePreferredConfigIdForCli: () => profileId,
    promptHistoryStore: { items: [] }, openCodeThinkingState: {}, openCodeSmallThinkingState: {},
    openCodeThinkingContextKey: "", openCodeThinkingConfigId: null, openCodeThinkingRequestId: 0,
    openCodeThinkingExactModels: { main: null, subtask: null }, openCodeModelsState: undefined,
    pendingConversationTaskSummarySubmissions: { remember: () => undefined, isCurrent: () => false },
    postPanelState: noop, updateStatusBar: noop,
    logError: (_event: string, data: { error?: string; errorCode?: string }) => {
      errors.push(`${data.errorCode ?? "RUN_ERROR"}:${data.error ?? ""}`);
      errorStacks.push(new Error("runPromptNow logged error").stack ?? "");
    },
    createModelSettingsHost, createVibeDelegationHost: createObservedVibeDelegationHost, createVibeDelegationChildExecutor,
    resolveDshVibeDelegationBoundary, resolveVibeDelegationWriteScope, createConversationTabId: randomUUID,
    getConversationTabById: getTab, resolveConversationTabLoopContext: () => ({}),
    getConversationTabSessionIdForCli,
    loadSessionMessages: (_cli: CliName, sessionId: string | null) => sessionId ? getMessages(sessionId) : [],
    getPendingSessionDraft: sessionTabs.getPendingSessionDraft,
    detachConversationTabsFromSession: sessionTabs.detachConversationTabsFromSession,
    clearPendingSessionDraft: sessionTabs.clearPendingSessionDraft,
    getActiveConfigIdForCli, isLocalSessionId: () => false, isTabRunActive, sendRunStatusForTab: noop, sendPanelMessage: send,
    resolveDshModelWireForRun: (model: string | null, configId?: string | null) => modelSettingsHost.resolveDshModelWireForRun(model, configId),
    logEssential: async (event: string, fields: Record<string, unknown>) => {
      if (event.startsWith("vibe-delegation-parent-")) parentTrace.push({ phase: event.slice("vibe-delegation-parent-".length), fields });
    },
    configService, isThinkingMode, toVibeResolvedRun, ensureConversationTabs: () => ({ tabs }),
    persistConversationTabsToWorkspaceSettings: noop, interactiveRunnerManager: manager, interactiveRunsByTabId: activeRunsByTabId,
    stopParallelRunForTab: () => false, getPrimaryRunTabId: () => null,
    closeConversationTabAndRefreshPanel: async (tabId: string) => {
      assert.equal(isTabRunActive(tabId), false);
      assert.ok(getTab(tabId), "the bound tab must exist at the release port");
      if (failNextTabClose.delete(tabId)) {
        tabCloseAttempts.push({ tabId, outcome: "injected-failure" });
        throw new Error("DSH integration fixture did not confirm Tab release");
      }
      sessionTabs.closeConversationTab(tabId);
      assert.equal(getTab(tabId), undefined);
      tabCloseAttempts.push({ tabId, outcome: "closed" });
    },
    isExtensionDeactivating: false, resolvePromptRunTarget: (tabId: string) => ({ tabId, ...getTab(tabId)! }),
    assertPromptTargetAvailable: noop, takeOverSessionForTab: async () => true, shouldAwaitCliCommandAutoRepair: () => false,
    promptAutoRepairController: {
      cancel: noop,
      async run(input: PromptRunInput, target: PromptRunTarget, options: { disableRepair: boolean; execute: (input: PromptRunInput, target: PromptRunTarget) => Promise<void> }) {
        assert.equal(options.disableRepair, Boolean(input.vibeChild || input.vibeContinuation));
        await options.execute(input, target);
      },
    },
    loopMainQuestionQueue: { getCompaction: () => undefined }, loopSubtaskAutoCompactions: { wait: async () => undefined },
    sessionLifecycleController: { prepareSessionForPromptRun: (_cli: CliName, sessionId: string | null) => sessionId },
    scheduleLogRetentionCleanup: noop, shouldUseClassicLoopProjectInstructions: () => false,
    configApplyQueue: { waitForIdle: async () => true },
    loadConfigState: async (cli: CliName) => ({ activeConfigId: (await configService.readSharedConfigSelection(cli))?.configId }),
    runPromptInteractive: runtime.runPromptInteractive,
    runPrompt: async (input: PromptRunInput, options: Options) => {
      childRunCalls.push(`${options.targetTabId}:${input.vibeChild ? "child" : "parent"}`);
      if (input.vibeChild) {
        assert.equal(input.vibeChild.profileRevision, selection.revision, "the child must receive the validated profile revision");
      }
      try { await runPromptNow(input, options); }
      catch (error) {
        if (error instanceof Error) errorStacks.push(error.stack ?? error.message);
        throw error;
      }
    },
    appendSystemMessageForPromptTarget: noop,
    getErrorInfo: (error: unknown) => {
      if (error instanceof Error) errorStacks.push(error.stack ?? error.message);
      return getErrorInfo(error);
    },
    isAbortErrorInfo,
    ...cliConfig, resolveCliCommand, ...require("../../extensionHost/interactiveLaunchStrategy"),
    ...require("../../extensionHost/vibeDelegationNativeOptions"),
  }) as { vibeDelegationHost: ReturnType<typeof CreateVibeDelegationHost>; modelSettingsHost: ReturnType<typeof createModelSettingsHost>;
    runPromptNow: typeof runPromptNow };
  const { vibeDelegationHost: host, modelSettingsHost } = composition;
  revokeParentTurns = host.revokeAll;
  runPromptNow = composition.runPromptNow;
  const capability = await modelSettingsHost.createVibeDelegationCapabilityService();
  const options = await capability.getOptions({ cli: "dsh" });
  activeRevision = options.revision;
  assert.notEqual(options.availability, "unavailable", options.reason);
  assert.ok(options.model.options.some(option => option.value === providerModel && option.enabled));
  assert.ok(options.thinkingMode.options.some(option => option.value === "low" && option.enabled));
  const validationProbe = await capability.validateRun({ cli: "dsh", revision: options.revision, model: providerModel, thinkingMode: "low" });
  assert.equal(validationProbe.ok, true, JSON.stringify(validationProbe));

  async function runRound(number: number, target: Tab, children: number[]) {
    const prompt = `请让 DSH 完成本轮检查。PARENT_CASE_${number}`;
    const grant = { targets: ["dsh" as const], maxCalls: children.length, permission: "read" as const, scope: prompt, revision: options.revision };
    const promise = host.runUserPrompt({ displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: `message-${number}` },
      { targetTabId: target.id, performanceMode: "vibe" }, { originalPrompt: prompt, expectedTabId: target.id, isAppend: false, grant });
    pendingRounds.add(promise);
    const settled = () => { pendingRounds.delete(promise); };
    void promise.then(settled, settled);
    return promise;
  }

  return { host, parent: tabs[0]!, other: tabs[1]!, getTab, states, nativeRequests, controlRequests, childRequestCounts,
    providerEvents, wireEvents, managerEvents, nativeProcesses, childProcesses, spawnEvents, failNextTabClose, tabCloseAttempts,
    sessions, sessionByTab, errors, errorStacks, runtimeStages, parentTrace, childRunCalls, activeRunsByTabId, manager, options, providerModel, providerWire, startupEvents,
    runRound, isolated, temp, workspace, baseURL, version, restoreSpawn: () => processTracking?.stop() };
}

type Fixture = Awaited<ReturnType<typeof createFixture>>;

function latestState(fixture: Fixture, userMessageId: string): PublishedState | undefined {
  return fixture.states.filter(state => state.userMessageId === userMessageId).at(-1);
}

function processForSession(fixture: Fixture, sessionId: string): NativeProcess {
  const markerName = `.sinitek-acp-session-${sessionId.replace(/[^A-Za-z0-9._-]/gu, "_")}`;
  const entries = fs.readdirSync(path.join(fixture.temp, "sinitek-dsh-acp"), { withFileTypes: true }).filter(entry => entry.isDirectory());
  const owner = entries.find(entry => {
    const marker = path.join(fixture.temp, "sinitek-dsh-acp", entry.name, markerName);
    return fs.existsSync(marker) && fs.readFileSync(marker, "utf8").trim() === sessionId;
  });
  assert.ok(owner, `missing isolated DSH session marker for ${sessionId}`);
  const home = path.join(fixture.temp, "sinitek-dsh-acp", owner.name);
  const process = fixture.nativeProcesses.get(home)?.filter(process => process.sessions.has(sessionId)).at(-1);
  assert.ok(process, `missing real DSH process for session ${sessionId}`);
  return process;
}

async function assertExited(process: NativeProcess): Promise<void> {
  await Promise.race([process.exited, delay(12000, undefined, { ref: false }).then(() => assert.fail("DSH ACP process did not exit"))]);
  assert.ok(process.child.exitCode !== null || process.child.signalCode !== null);
}

async function verifyDelegationAndCancellation(fixture: Fixture, context: TestContext): Promise<void> {
  const { host, parent, other, getTab, nativeRequests, states, sessionByTab, activeRunsByTabId, errors, runRound } = fixture;
  const first = runRound(1, parent, [2]);
  const firstRequest = await waitFor(() => nativeRequests.get(2), "real DSH child ACP session did not reach the loopback provider").catch(error => {
    context.diagnostic(JSON.stringify({ parentTrace: fixture.parentTrace, runtimeStages: fixture.runtimeStages,
      providerEvents: fixture.providerEvents, errors: fixture.errors }));
    throw error;
  });
  const firstState = await waitFor(() => {
    const state = latestState(fixture, "message-1");
    return state?.tasks.length === 1 && state.tasks[0]?.status === "running"
      && state.tasks[0].childTabId ? state : undefined;
  }, "first DSH child task was not registered as running").catch(error => {
    context.diagnostic(JSON.stringify({ states: fixture.states, runtimeStages: fixture.runtimeStages, childRunCalls: fixture.childRunCalls,
      processes: fixture.childProcesses.map(process => ({ home: path.basename(process.home), exitCode: process.child.exitCode,
        signalCode: process.child.signalCode, stderr: process.stderr })), providerEvents: fixture.providerEvents,
      wireEvents: fixture.wireEvents, managerEvents: fixture.managerEvents }));
    throw error;
  });
  const task = firstState.tasks[0]!;
  assert.ok(task.childTabId);
  const childTab = getTab(task.childTabId);
  assert.ok(childTab);
  assert.equal(childTab.cli, "dsh");
  assert.ok(childTab.sessionId, "the child Tab must bind its ACP session before the running state is observed");
  const childSessionId = childTab.sessionId;
  assert.equal(sessionByTab.get(childTab.id), childSessionId);
  const childProcess = processForSession(fixture, childSessionId);
  assert.equal(activeRunsByTabId.get(childTab.id)?.sessionId, childSessionId);
  assert.ok(childProcess.child.pid && childProcess.child.exitCode === null && childProcess.child.signalCode === null);
  assert.notEqual(childSessionId, parent.sessionId);
  const ownerTurnId = firstState.turnId;

  assert.equal(await host.handleMessage({ type: "vibeDelegationCancel", tabId: parent.id, turnId: ownerTurnId, taskId: task.taskId }), true);
  await expectClosed(firstRequest);
  streamAnswer(firstRequest.response, `[final_answer] ${lateText}`);
  await first;
  await assertExited(childProcess);
  assert.equal(activeRunsByTabId.has(childTab.id), false);
  const firstReplies = latestState(fixture, "message-1")?.tasks ?? [];
  assert.equal(firstReplies.find(item => item.taskId === task.taskId)?.status, "cancelled");
  assert.equal(firstReplies.some(item => item.summary?.includes(lateText)), false);
  assert.ok(states.filter(state => state.userMessageId === "message-1").every(state => state.tabId === parent.id));

  const all = runRound(3, parent, [4]);
  const unaffectedRound = runRound(5, other, [5]);
  const activeParents = await waitFor(() => {
    const owner = latestState(fixture, "message-3");
    const unaffected = latestState(fixture, "message-5");
    return owner?.tasks.length === 1 && owner.tasks[0]?.status === "running" && owner.tasks[0].childTabId
      && unaffected?.tasks.length === 1 && unaffected.tasks[0]?.status === "running" && unaffected.tasks[0].childTabId
      ? { owner, unaffected } : undefined;
  }, "second parent and unrelated DSH parent did not both reach active native children");
  await waitFor(() => nativeRequests.has(4) && nativeRequests.has(5) ? true : undefined, "local provider did not hold all cancellation requests");
  const ownerTask = activeParents.owner.tasks[0]!;
  const unaffectedTask = activeParents.unaffected.tasks[0]!;
  assert.ok(ownerTask.childTabId && unaffectedTask.childTabId);
  const ownerTab = getTab(ownerTask.childTabId);
  const unaffectedTab = getTab(unaffectedTask.childTabId);
  assert.ok(ownerTab && unaffectedTab);
  assert.ok(ownerTab.sessionId && unaffectedTab.sessionId);
  const ownerSessionId = ownerTab.sessionId;
  const unaffectedSessionId = unaffectedTab.sessionId;
  const ownerProcess = processForSession(fixture, ownerSessionId);
  const unaffectedProcess = processForSession(fixture, unaffectedSessionId);
  assert.notEqual(ownerSessionId, unaffectedSessionId);

  assert.equal(await host.handleMessage({ type: "vibeDelegationCancel", tabId: parent.id, turnId: activeParents.owner.turnId }), true);
  await all;
  await expectClosed(nativeRequests.get(4)!);
  streamAnswer(nativeRequests.get(4)!.response, `[final_answer] ${lateText}`);
  await assertExited(ownerProcess);
  assert.equal(activeRunsByTabId.has(ownerTab.id), false);
  assert.equal(latestState(fixture, "message-3")?.revoked, true);
  assert.equal(latestState(fixture, "message-3")?.tasks[0]?.status, "cancelled");
  assert.equal(latestState(fixture, "message-5")?.revoked, false);
  assert.equal(latestState(fixture, "message-5")?.tasks[0]?.status, "running");
  assert.equal(unaffectedProcess.child.exitCode, null);
  assert.equal(unaffectedTab.sessionId, unaffectedSessionId);
  streamAnswer(nativeRequests.get(5)!.response, `[final_answer] {"summary":"${childSuccess}5","evidence":["local synthetic provider response"]}`);
  await unaffectedRound;
  await assertExited(unaffectedProcess);
  const completedSummary = `${childSuccess}5`;
  assert.equal(latestState(fixture, "message-5")?.tasks[0]?.summary, completedSummary);
  const summaryStates = states.filter(state => state.tasks.some(item => item.summary === completedSummary));
  assert.ok(summaryStates.every(state => state.tabId === other.id && state.sessionId === other.sessionId
    && state.turnId === activeParents.unaffected.turnId && state.userMessageId === "message-5"));
  assert.equal(errors.length, 0, JSON.stringify(errors));
  assert.equal(fixture.nativeRequests.size, 3);
  assert.equal(fixture.childProcesses.length, 5, "two parent processes and three independent DSH child processes should be observed");
  assert.equal(activeRunsByTabId.size, 0);
  context.diagnostic("Real DSH 0.2.2-rc.5 ACP parent and child processes, local OpenAI-compatible SSE only: 3 child requests, one task cancel, one parent cancel, unrelated parent completed.");
}

async function verifyParentControls(fixture: Fixture, context: TestContext): Promise<void> {
  const { parent, states, getTab, nativeRequests, controlRequests, childRequestCounts, activeRunsByTabId } = fixture;
  const userMessageId = `message-${controlCase}`;
  const numbers = [6, 7, 8];
  const round = fixture.runRound(controlCase, parent, numbers);
  let ended = false;
  void round.then(() => { ended = true; }, () => { ended = true; });
  let nextRequestIndex = 0;
  const nextParentRequest = async (stage: string) => {
    const index = nextRequestIndex++;
    const request = await waitFor(() => {
      const invalid = fixture.parentTrace.some(({ phase, fields }) =>
        phase === "reply" && fields.userMessageId === userMessageId && fields.iteration === index && fields.invalidFrame === true);
      if (invalid) assert.fail(`production parser rejected the native final frame for ${stage}`);
      return controlRequests[index] ?? (ended ? null : undefined);
    }, `native DSH parent did not request continuation after ${stage}`);
    if (!request) await round;
    assert.ok(request, `native DSH parent ended before ${stage}`);
    return request;
  };
  const taskState = (taskId: string) => latestState(fixture, userMessageId)?.tasks.find(task => task.taskId === taskId);
  const runningTask = async (number: number, taskId: string): Promise<RunningTask> => {
    const request = await waitFor(() => {
      const current = taskState(taskId);
      if (current?.status === "failed") assert.fail(`DSH child ${number} failed before provider request: ${current.error?.code}`);
      return nativeRequests.get(number);
    }, `DSH child request ${number} did not reach provider`);
    const task = await waitFor(() => {
      const current = taskState(taskId);
      return current?.status === "running" && current.childTabId ? current : undefined;
    }, `task for DSH request ${number} did not enter running state`);
    const tab = getTab(task.childTabId!);
    assert.ok(tab?.sessionId);
    assert.notEqual(tab.sessionId, parent.sessionId);
    assert.equal(activeRunsByTabId.get(tab.id)?.sessionId, tab.sessionId);
    const process = processForSession(fixture, tab.sessionId);
    assert.ok(process.child.pid && process.child.exitCode === null && process.child.signalCode === null);
    assert.equal(request.response.destroyed, false);
    return { task, request, process, tab, sessionId: tab.sessionId };
  };
  const expectReply = (request: NativeRequest, callId: string, tool: string): NonNullable<ToolReply["result"]> => {
    const reply = toolReplies(request).find(item => item.callId === callId);
    assert.ok(reply, `the real parent continuation must include the host reply to ${callId}`);
    assert.equal(reply.tool, tool);
    assert.equal(reply.error, undefined, `${callId}: ${JSON.stringify(reply.error)}`);
    assert.ok(reply.result?.taskId, `missing task result for ${callId}`);
    return reply.result;
  };

  const first = await nextParentRequest("initial submission");
  answerWithCalls(first, numbers.map(number => ({
    callId: `run-${number}`, tool: "vibe_run", input: {
      cli: "dsh", revision: fixture.options.revision, prompt: `${childPrompt}${number}`, model: providerModel, thinkingMode: "low",
    },
  })));
  const registered = await nextParentRequest("task registration");
  const [replaceId, stopId, keepId] = numbers.map(number => expectReply(registered, `run-${number}`, "vibe_run").taskId);
  assert.equal(new Set([replaceId, stopId, keepId]).size, 3);
  const [original, stopped, unaffected] = await Promise.all([
    runningTask(6, replaceId), runningTask(7, stopId), runningTask(8, keepId),
  ]);
  const owner = latestState(fixture, userMessageId);
  assert.ok(owner && parent.sessionId);
  const parentSessionId = parent.sessionId;
  assert.equal(new Set([original.sessionId, stopped.sessionId, unaffected.sessionId, parentSessionId]).size, 4);
  context.diagnostic("Real DSH parent received three registered task IDs and each bound child opened an independent ACP session.");

  const reprompt = { callId: "reprompt-child", tool: "vibe_control", input: { taskId: replaceId, action: "reprompt", prompt: supplement } };
  const stop = { callId: "stop-child", tool: "vibe_control", input: { taskId: stopId, action: "stop" } };
  const close = { callId: "close-child", tool: "vibe_control", input: { taskId: replaceId, action: "close" } };
  const expectControlReply = (request: NativeRequest, call: typeof reprompt | typeof stop | typeof close) => {
    const result = expectReply(request, call.callId, call.tool);
    assert.equal(result.taskId, call.input.taskId);
    assert.equal(result.action, call.input.action);
    assert.equal(result.ok, true, JSON.stringify(result));
  };
  answerWithCalls(registered, [stop, reprompt]);
  const reprompted = await nextParentRequest("vibe_control stop and reprompt");
  expectControlReply(reprompted, stop);
  expectControlReply(reprompted, reprompt);
  assert.match(providerText(registered.payload), /\bvibe_control\b/u, "the native model prompt must advertise task control");
  assert.ok([original, stopped, unaffected].every(child => child.tab.vibeDelegationChild === true),
    "production composition must register managed child Tabs");
  await expectClosed(stopped.request);
  streamAnswer(stopped.request.response, `[final_answer] ${lateText}`);
  await assertExited(stopped.process);
  await waitFor(() => taskState(stopId)?.status === "cancelled" ? true : undefined, "stopped task did not settle");
  assert.equal(activeRunsByTabId.has(stopped.tab.id), false);
  assert.equal(getTab(stopped.tab.id), stopped.tab);
  assert.equal(unaffected.request.response.destroyed, false);
  context.diagnostic("The native parent stop call terminated only its selected child request and process, leaving the child Tab and sibling request available.");

  await expectClosed(original.request);
  streamAnswer(original.request.response, `[final_answer] ${lateText}`);
  await assertExited(original.process);
  const replacement = await runningTask(9, replaceId);
  assert.ok(providerUserTexts(replacement.request.payload).some(text => text.includes(supplement)),
    "the exact supplementary prompt reached the real child");
  assert.equal(replacement.tab, original.tab, "reprompt must preserve the bound child Tab");
  assert.notEqual(replacement.process, original.process);
  assert.notEqual(replacement.sessionId, original.sessionId);
  assert.notEqual(replacement.sessionId, unaffected.sessionId);
  assert.notEqual(replacement.sessionId, stopped.sessionId);
  let replacementExits = 0;
  replacement.process.child.on("exit", () => { replacementExits++; });

  answerWithCalls(reprompted, [reprompt]);
  const duplicate = await nextParentRequest("duplicate reprompt");
  expectControlReply(duplicate, reprompt);
  assert.equal(replacement.request.response.destroyed, false);
  assert.equal(unaffected.request.response.destroyed, false);

  const summary = `${childSuccess}9`;
  streamAnswer(replacement.request.response, `[final_answer] {"summary":"${summary}"}`);
  const wait = (taskId: string, callId: string) => ({ callId, tool: "vibe_wait", input: { taskId } });
  answerWithCalls(duplicate, [wait(replaceId, "wait-reprompt"), wait(replaceId, "wait-reprompt-again")]);
  const result = await nextParentRequest("replacement result");
  assert.equal(expectReply(result, "wait-reprompt", "vibe_wait").summary, summary);
  assert.equal(expectReply(result, "wait-reprompt-again", "vibe_wait").summary, undefined);
  const replacementTabId = replacement.tab.id;
  const completedState = latestState(fixture, userMessageId);
  const completedTask = taskState(replaceId);
  assert.ok(completedState && completedTask);
  assert.equal(completedTask.status, "completed");
  assert.equal(completedTask.sessionId, replacement.sessionId);
  assert.equal(completedTask.childTabId, replacementTabId);
  assert.equal(completedTask.summary, summary);
  await assertExited(replacement.process);
  assert.equal(replacementExits, 1);
  const nativeShutdownFrames = () => fixture.wireEvents.filter(event => event.startsWith("out:")
    && (event.includes('"method":"session/cancel"') || event.includes('"method":"session/close"'))
    && event.includes(JSON.stringify(replacement.sessionId)));
  const shutdownFrames = nativeShutdownFrames();

  fixture.failNextTabClose.add(replacementTabId);
  answerWithCalls(result, [close]);
  const failedClose = await nextParentRequest("vibe_control close with injected Tab release failure");
  const rejected = expectReply(failedClose, close.callId, close.tool);
  assert.deepEqual(rejected, { ok: false, taskId: replaceId, action: "close", code: "CONTROL_UNAVAILABLE" });
  const retainedState = latestState(fixture, userMessageId);
  assert.ok(retainedState && retainedState.sequence > completedState.sequence);
  assert.equal(retainedState.turnId, owner.turnId);
  assert.equal(retainedState.tabId, parent.id);
  assert.equal(retainedState.sessionId, parentSessionId);
  assert.deepEqual(taskState(replaceId), completedTask);
  assert.ok(taskState(replaceId)?.availableControls.includes("close"));
  assert.equal(getTab(replacementTabId), replacement.tab);
  const firstAttempt = { tabId: replacementTabId, outcome: "injected-failure" };
  assert.deepEqual(fixture.tabCloseAttempts, [firstAttempt]);

  answerWithCalls(failedClose, [close]);
  const replayedClose = await nextParentRequest("replay of failed close callId");
  assert.deepEqual(expectReply(replayedClose, close.callId, close.tool), rejected);
  assert.deepEqual(fixture.tabCloseAttempts, [firstAttempt]);
  assert.deepEqual(taskState(replaceId), completedTask);
  assert.equal(getTab(replacementTabId), replacement.tab);

  const retryClose = { ...close, callId: "retry-close-child" };
  answerWithCalls(replayedClose, [retryClose, wait(replaceId, "wait-after-close-retry")]);
  const closed = await nextParentRequest("vibe_control close with a new callId");
  expectControlReply(closed, retryClose);
  const afterRetry = expectReply(closed, "wait-after-close-retry", "vibe_wait");
  assert.equal(afterRetry.taskId, replaceId);
  assert.equal(afterRetry.status, "completed");
  assert.equal(afterRetry.summary, undefined);
  await waitFor(() => !getTab(replacementTabId) && taskState(replaceId)?.tabClosed ? true : undefined,
    "close did not remove the managed child Tab and publish closure");
  assert.deepEqual(taskState(replaceId), { ...completedTask, tabClosed: true, availableControls: [] });
  assert.deepEqual(fixture.tabCloseAttempts, [firstAttempt, { tabId: replacementTabId, outcome: "closed" }]);
  assert.equal(replacementExits, 1);
  assert.deepEqual(nativeShutdownFrames(), shutdownFrames, "closing or retrying a settled child must not stop it again");
  assert.equal(activeRunsByTabId.has(replacementTabId), false);
  assert.equal(getTab(stopped.tab.id), stopped.tab);
  assert.equal(getTab(unaffected.tab.id), unaffected.tab);
  assert.equal(taskState(keepId)?.status, "running");
  assert.equal(unaffected.request.response.destroyed, false);

  const independentSummary = `${childSuccess}8`;
  streamAnswer(unaffected.request.response, `[final_answer] {"summary":"${independentSummary}"}`);
  answerWithCalls(closed, [wait(keepId, "wait-unaffected"), wait(stopId, "wait-stopped")]);
  const finished = await nextParentRequest("unaffected result");
  assert.equal(expectReply(finished, "wait-unaffected", "vibe_wait").summary, independentSummary);
  const stoppedResult = expectReply(finished, "wait-stopped", "vibe_wait");
  assert.equal(stoppedResult.taskId, stopId);
  assert.equal(stoppedResult.status, "cancelled");
  streamAnswer(finished.response, "[final_answer] DSH control integration completed.");
  await round;
  await assertExited(unaffected.process);
  assert.equal(parent.sessionId, parentSessionId);
  assert.equal(latestState(fixture, userMessageId)?.error, undefined);
  const controlChildCounts = [...childRequestCounts].filter(([number]) => number >= controlCase).sort(([left], [right]) => left - right);
  assert.deepEqual(controlChildCounts, [[6, 1], [7, 1], [8, 1], [9, 1]]);
  assert.equal(fixture.errors.length, 0, JSON.stringify(fixture.errors));
  assert.equal(activeRunsByTabId.size, 0);
  const resultStates = states.filter(state => state.tasks.some(task => task.summary === summary || task.summary === independentSummary));
  assert.ok(resultStates.length);
  assert.ok(resultStates.every(state => state.tabId === parent.id && state.sessionId === parentSessionId
    && state.turnId === owner.turnId && state.userMessageId === userMessageId));
  assert.equal(states.some(state => state.tasks.some(task => task.summary?.includes(lateText))), false);
  const parentPrompts = controlRequests.map(request => providerText(request.payload));
  assert.equal(parentPrompts.flatMap(prompt => prompt.match(new RegExp(summary, "gu")) ?? []).length, 1);
  assert.equal(parentPrompts.some(prompt => prompt.includes(lateText)), false);
  assert.deepEqual(fixture.tabCloseAttempts, [firstAttempt, { tabId: replacementTabId, outcome: "closed" }]);
  context.diagnostic("Real DSH replacement exited once. One injected Tab release failure preserved its terminal result and Tab; the old callId replay made no release attempt, and a new callId closed the Tab once. The replacement result was delivered once and the unrelated child completed.");
}

describe("isolated production DSH Vibe parent-child integration", {
  skip: !cliBinary || !taskDirectory ? "VIBE_DSH_INTEGRATION_BINARY and VIBE_DSH_INTEGRATION_DIR are required"
    : process.env.VIBE_DSH_INTEGRATION_ENABLE !== "1" ? "set VIBE_DSH_INTEGRATION_ENABLE=1 to run the real DSH integration"
      : false,
  timeout: 180000,
}, () => {
  let fixture: Fixture;
  let cleanup: (() => Promise<void>) | undefined;
  before(async () => { fixture = await createFixture(callback => { cleanup = callback; }); });
  after(async () => { await cleanup?.(); });
  test("real DSH parent routes, returns and cancels only its owned children", async context => verifyDelegationAndCancellation(fixture, context));
  test("real DSH parent model reprompts, stops and retries a child's Tab close through Vibe tools", async context => {
    try { await verifyParentControls(fixture, context); }
    catch (error) {
      const userMessageId = `message-${controlCase}`;
      const nativeReplies = fixture.parentTrace.filter(({ phase, fields }) =>
        fields.userMessageId === userMessageId && ["reply", "tools", "terminal"].includes(phase))
        .map(({ phase, fields }) => ({ phase, iteration: fields.iteration, status: fields.status,
          invalidFrame: fields.invalidFrame, tools: fields.tools, responses: fields.responses, code: fields.code }));
      const tasks = latestState(fixture, userMessageId)?.tasks.map(task => ({ status: task.status, code: task.error?.code }));
      context.diagnostic(JSON.stringify({ nativeReplies, tasks, runtimeFailures: fixture.runtimeStages.filter(stage =>
        stage.includes(":throw:") || stage.includes("-denied:")), errors: fixture.errors }));
      throw error;
    }
  });
});
