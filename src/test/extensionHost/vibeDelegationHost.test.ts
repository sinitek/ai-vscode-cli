import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { createDshExampleProfileText, DSH_VERIFIED_MODEL_ID } from "../../cli/dshConfigModels";
import { CLI_LIST, type CliName } from "../../cli/types";
import type { createModelSettingsHost as CreateModelSettingsHost } from "../../extensionHost/modelSettings";
import { toVibeResolvedRun } from "../../extensionHost/vibeDelegationCapabilities";
import { createVibeDelegationChildExecutor } from "../../extensionHost/vibeDelegationChild";
import { DSH_VIBE_DELEGATION_PERMISSION_REASON, resolveDshVibeDelegationBoundary } from "../../extensionHost/vibeDelegationDsh";
import { createVibeDelegationHost } from "../../extensionHost/vibeDelegationHost";
import {
  resolveAutomaticVibeWriteScope,
  resolveVibeDelegationWriteScope,
} from "../../extensionHost/vibeDelegationWriteScope";
import { isThinkingMode } from "../../promptRunState";
import type { PromptRunInput } from "../../promptRunTypes";
import type { VibeGrant, VibeRunRequest, VibeToolCall } from "../../vibeDelegationProtocol";
import type { VibeFinal, VibeResolvedRun, VibeRuntimeDeps, VibeTaskState, VibeTurn } from "../../vibeDelegationRuntime";
import type { VibeDelegationRecoverySnapshot } from "../../webview/vibeDelegationProtocol";
import { installVscodeMock } from "../vscodeMock";

test("the extension reports DSH grant availability and rejects invalid calls before allocating a child", async context => {
  installVscodeMock();
  const cliConfig = require("../../cli/config") as typeof import("../../cli/config");
  const commandResolution = require("../../cli/commandResolution") as typeof import("../../cli/commandResolution");
  const config = require("../../config/configService") as typeof import("../../config/configService");
  const toolSettings = require("../../toolSettings") as typeof import("../../toolSettings");
  const { createModelSettingsHost } = require("../../extensionHost/modelSettings") as typeof import("../../extensionHost/modelSettings");
  const { ensureCliModelStore } = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");
  const unexpected = () => assert.fail("Discovery and rejected delegation must not create a child or write settings");
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-vibe-host-"));
  context.after(() => fs.rmSync(fixtureRoot, { recursive: true, force: true }));
  const dshExecutable = path.join(fixtureRoot, "bin", "dsh.js");
  const missingDshExecutable = path.join(fixtureRoot, "missing-dsh.js");
  fs.mkdirSync(path.dirname(dshExecutable));
  fs.writeFileSync(dshExecutable, "", { mode: 0o700 });
  const setDshVersion = (version: string) => fs.writeFileSync(path.join(fixtureRoot, "package.json"), JSON.stringify({
    name: "@deepseek-ai/dsh", version,
  }));
  setDshVersion("0.2.2-rc.4");
  let dshRevision = "active-revision";
  context.mock.method(config, "applyConfig", unexpected);
  context.mock.method(config, "readSharedConfigSelection", async (cli: CliName, initialize?: unknown) => {
    assert.equal(initialize, undefined);
    return { ready: true, configId: cli + "-active", revision: cli === "dsh" ? dshRevision : "active-revision", profileDigest: null };
  });
  context.mock.method(config, "getConfigById", async (cli: CliName, id: string) => {
    assert.equal(id, cli + "-active");
    const configContent = cli === "dsh" ? createDshExampleProfileText()
      : cli === "codex" ? 'model = "configured-codex"'
      : cli === "opencode" ? JSON.stringify({
        model: "fixture/main", provider: { fixture: { models: { main: { name: "测试模型" } } } },
      }) : "";
    return { id, name: id, platform: cli, configContent };
  });
  context.mock.method(toolSettings, "readToolSettings", () => ({}));
  context.mock.method(cliConfig, "getCliCommand", (cli: CliName) => cli === "dsh" ? dshExecutable : cli);
  const dshCommand = context.mock.method(cliConfig, "getDshCommand", () => dshExecutable);
  context.mock.method(cliConfig, "getGrokCommand", () => "grok");
  context.mock.method(commandResolution, "resolveCliCommand", (command: string) => {
    if (command === missingDshExecutable || command === "zcode") return null;
    return {
      command: path.isAbsolute(command) ? command : path.join(process.cwd(), "fixture-bin", command),
      resolvedFrom: "config",
    };
  });
  context.mock.method(config, "readPiProfileModelConfig", async () => ({ schemaVersion: 2 }));

  const source = ts.createSourceFile("extension.ts", fs.readFileSync("src/extension.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const names = ["resolveVibeWorkspaceRoot", "getVibeParentBoundary", "getVibeTargetBoundary",
    "readVibeDelegationTargetRestriction", "resolveVibeWriteScope", "resolveVibeAutomaticWriteScope"];
  const functions = names.map(name => {
    const declaration = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    assert.ok(declaration, `missing production ${name}`);
    return declaration.getText(source);
  });
  const hostDeclarations = ["modelSettingsHost", "vibeChildExecutor", "vibeDelegationHost"].map(name => {
    const statement = source.statements.filter(ts.isVariableStatement)
      .find(node => node.declarationList.declarations.some(declaration => declaration.name.getText(source) === name));
    assert.ok(statement, `missing production ${name}`);
    return statement.getText(source);
  });
  const script = ts.transpileModule([...functions, ...hostDeclarations, "({ modelSettingsHost, vibeDelegationHost });"].join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const cwd = process.cwd();
  const workspaceFolders = [{ uri: { scheme: "file", fsPath: cwd } }];
  const parent = { id: "parent-tab", cli: "codex", sessionId: "parent-session" };
  const states: Record<string, unknown>[] = [];
  const continuations: string[] = [];
  const permissionCheckedRuns: VibeResolvedRun[] = [];
  let recoveryPersistCount = 0;
  let parentMessages: Array<Record<string, unknown>> = [];
  let parentCall: VibeToolCall | undefined;
  const { modelSettingsHost, vibeDelegationHost } = runInNewContext(script, {
    fs, vscode: { workspace: { workspaceFolders, isTrusted: true } },
    activeWorkspaceKey: "fixture-workspace", buildWorkspaceKey: () => "fixture-workspace", resolveWorkspaceCwd: () => cwd,
    sessionStore: { codex: { sessions: [{ id: parent.sessionId }] } },
    loadSessionMessages: () => parentMessages,
    saveSessionMessages: (_cli: CliName, sessionId: string, messages: Array<Record<string, unknown>>) => {
      assert.equal(sessionId, parent.sessionId);
      parentMessages = messages;
      recoveryPersistCount++;
    },
    currentCli: "codex", modelStore: ensureCliModelStore(), workspaceSettings: {},
    promptHistoryStore: { items: [] }, openCodeThinkingState: {}, openCodeSmallThinkingState: {},
    openCodeThinkingContextKey: "", openCodeThinkingConfigId: null,
    openCodeThinkingExactModels: { main: null, subtask: null }, openCodeThinkingRequestId: 0,
    openCodeModelsState: undefined,
    postPanelState: unexpected, updateStatusBar: unexpected, logError: unexpected,
    createModelSettingsHost, createVibeDelegationHost,
    createVibeDelegationChildExecutor(deps: Parameters<typeof createVibeDelegationChildExecutor>[0]) {
      const executor = createVibeDelegationChildExecutor(deps);
      return {
        ...executor,
        checkPermission(...args: Parameters<typeof executor.checkPermission>) {
          permissionCheckedRuns.push(args[3]);
          return executor.checkPermission(...args);
        },
      };
    },
    createConversationTabId: unexpected,
    getConversationTabById: (tabId: string) => tabId === parent.id ? parent : undefined,
    resolveConversationTabLoopContext: () => ({}),
    getConversationTabSessionIdForCli: () => parent.sessionId,
    getActiveConfigIdForCli: () => "codex-active",
    isLocalSessionId: () => false,
    isTabRunActive: () => false,
    sendRunStatusForTab: () => undefined,
    sendPanelMessage: (state: Record<string, unknown>) => states.push(state),
    logEssential: async () => undefined,
    configService: config,
    isThinkingMode,
    async runPrompt(input: PromptRunInput) {
      assert.ok(parentCall);
      assert.equal(input.vibeChild, undefined);
      const challenge = /\[vibe_tool_calls:([^\]]+)\]/.exec(input.modelPrompt)?.[1];
      assert.ok(challenge);
      if (input.vibeContinuation) continuations.push(input.modelPrompt);
      input.onVibeFinal?.({
        status: "end", sessionId: parent.sessionId,
        parentWriteBoundary: { kind: "workspace-write", writableRoots: [fs.realpathSync.native(cwd)] },
        content: input.vibeContinuation
          ? "已收到拒绝原因。" : `[vibe_tool_calls:${challenge}]\n${JSON.stringify([parentCall])}\n[/vibe_tool_calls]`,
      });
    },
    ...cliConfig,
    ...commandResolution,
    ...require("../../extensionHost/interactiveLaunchStrategy"),
    DSH_VIBE_DELEGATION_PERMISSION_REASON, resolveDshVibeDelegationBoundary,
    ...require("../../extensionHost/vibeDelegationNativeOptions"),
    resolveAutomaticVibeWriteScope,
    resolveVibeDelegationWriteScope,
    toVibeResolvedRun,
  }) as {
    modelSettingsHost: ReturnType<typeof CreateModelSettingsHost>;
    vibeDelegationHost: ReturnType<typeof createVibeDelegationHost>;
  };

  const service = await modelSettingsHost.createVibeDelegationCapabilityService();
  const directory = await service.listClis();
  assert.deepEqual(directory.map(row => row.cli), [...CLI_LIST]);
  for (const cli of ["codex", "claude"]) {
    assert.equal(directory.find(row => row.cli === cli)?.availability, "pending_verification", cli);
  }
  for (const cli of ["opencode", "grok", "dsh", "kimi-code", "zcode", "pi"] as const) {
    const row = directory.find(entry => entry.cli === cli);
    const options = await service.getOptions({ cli });
    assert.equal(row?.availability, "unavailable", cli);
    assert.equal(options.availability, "unavailable", cli);
    assert.equal(options.reason, row.reason);
    assert.ok(options.reason);
    assert.doesNotMatch(options.reason, /fixture-bin|active-revision|fixture-workspace/u);
    assert.ok(!options.reason.includes(fixtureRoot));
    const validation = await service.validateRun({ cli, revision: options.revision });
    assert.equal(!validation.ok && validation.code, "TARGET_UNAVAILABLE");
  }
  const openCode = await service.getOptions({ cli: "opencode" });
  assert.equal(openCode.model.options[0]?.value, "fixture/main");
  assert.equal(openCode.model.options[0]?.label, "测试模型");

  const blockedDsh = await service.getOptions({ cli: "dsh" });
  assert.equal(blockedDsh.reason, DSH_VIBE_DELEGATION_PERMISSION_REASON);

  async function assertDshRejection(
    callId: string, revision: string, code: string, message: string, options?: unknown,
    authorization: Pick<VibeGrant, "targets" | "permission"> = { targets: ["dsh"], permission: "read" },
  ) {
    parentCall = { tool: "vibe_run", callId, input: { cli: "dsh", prompt: "检查输入。", revision } };
    const prompt = "请让 DSH 检查输入。";
    parentMessages = [{ id: callId, role: "user", content: prompt }];
    await vibeDelegationHost.runUserPrompt({
      displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: callId,
    }, { targetTabId: parent.id, performanceMode: "vibe" }, {
      originalPrompt: prompt, isAppend: false, expectedTabId: parent.id,
      grant: { ...authorization, maxCalls: 1, scope: prompt, revision },
    });

    const final = states.at(-1);
    assert.equal(final?.userMessageId, callId);
    assert.equal(final?.sessionId, parent.sessionId);
    assert.equal(final?.error, undefined);
    assert.ok(final?.grant, "当前宿主状态继续保留本轮有效授权");
    assert.deepEqual(final?.tasks, []);
    assert.deepEqual(final?.rejectedCalls, [{ callId, cli: "dsh", error: { code, message } }]);
    assert.equal(parentMessages[0]?.id, callId);
    const snapshot = parentMessages[0]?.vibeDelegationRecovery as VibeDelegationRecoverySnapshot;
    assert.equal(snapshot?.userMessageId, callId);
    assert.equal(Object.prototype.hasOwnProperty.call(snapshot?.state, "grant"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(snapshot?.state, "proposal"), false);
    assert.ok(continuations.at(-1)?.includes(JSON.stringify([{
      callId, tool: "vibe_run", error: { code, message, ...(options ? { options } : {}) },
    }])));
  }

  await assertDshRejection("blocked-dsh", blockedDsh.revision, "TARGET_UNAVAILABLE", DSH_VIBE_DELEGATION_PERMISSION_REASON, blockedDsh);

  setDshVersion("0.2.2-rc.5");
  const pendingDsh = await service.getOptions({ cli: "dsh" });
  assert.equal(pendingDsh.availability, "pending_verification");
  assert.deepEqual(pendingDsh.model, blockedDsh.model);
  assert.deepEqual(pendingDsh.thinkingMode, blockedDsh.thinkingMode);
  assert.ok(pendingDsh.model.options.some(option => option.value === DSH_VERIFIED_MODEL_ID && option.enabled));
  assert.ok(pendingDsh.thinkingMode.options.some(option => option.value === "high" && option.enabled));
  await vibeDelegationHost.handleMessage({ type: "vibeDelegationListClis", tabId: parent.id, requestId: "list-1" });
  const directoryReply = states.at(-1);
  assert.equal(directoryReply?.type, "vibeDelegationClis");
  assert.equal(directoryReply?.requestId, "list-1");
  assert.equal(directoryReply?.tabId, parent.id);
  assert.ok(Array.isArray(directoryReply?.clis));
  assert.deepEqual(directoryReply.clis.map(row => row.cli), [...CLI_LIST]);
  assert.equal(directoryReply.clis.find(row => row.cli === "dsh")?.availability, "pending_verification");

  await assertDshRejection("write-dsh", pendingDsh.revision, "NOT_AUTHORIZED", "写入任务没有绑定可核验的工作区目录范围。",
    undefined, { targets: ["dsh"], permission: "write" });
  await assertDshRejection("outside-grant-dsh", pendingDsh.revision, "NOT_AUTHORIZED", "本轮授权未覆盖此次委派，或次数已用完。",
    undefined, { targets: ["codex"], permission: "read" });

  dshRevision = "updated-revision";
  const currentDsh = await service.getOptions({ cli: "dsh" });
  assert.equal(currentDsh.availability, "pending_verification");
  assert.notEqual(currentDsh.revision, pendingDsh.revision);
  await assertDshRejection("stale-dsh", pendingDsh.revision, "STALE_OPTIONS", "激活配置或选项已变化，请重新查询。", currentDsh);

  dshCommand.mock.mockImplementation(() => missingDshExecutable);
  const mismatchedDsh = await service.getOptions({ cli: "dsh" });
  assert.equal(mismatchedDsh.availability, "pending_verification");
  await assertDshRejection("denied-dsh", mismatchedDsh.revision, "PERMISSION_UNAVAILABLE", DSH_VIBE_DELEGATION_PERMISSION_REASON);
  assert.deepEqual(permissionCheckedRuns.map(run => run.profileRevision), [dshRevision]);
  assert.equal(continuations.length, 5);
  assert.ok(recoveryPersistCount >= 5);

  workspaceFolders.length = 0;
  assert.equal((await service.getOptions({ cli: "opencode" })).availability, "pending_verification");
});

function createHost(overrides: Record<string, unknown> = {}) {
  const target = { cli: "codex" as const, sessionId: "parent-session", configId: "profile", identity: {} };
  const states: Record<string, unknown>[] = [];
  let runs = 0;
  const host = createVibeDelegationHost({
    prepareChild: () => ({ tabId: "child-tab", run: async () => ({ status: "error" as const, sessionId: null }) }),
    stopChild: () => undefined,
    checkPermission: () => undefined,
    getTarget: (tabId: string) => tabId === "parent-tab" ? target : undefined,
    getWorkspaceKey: () => "workspace",
    readConfigRevision: async () => "parent-revision",
    validate: async () => ({ ok: false as const, error: { code: "TARGET_UNAVAILABLE", message: "unavailable" } }),
    listClis: async () => [],
    getOptions: async () => ({}),
    runPrompt: async (input: PromptRunInput) => {
      runs++;
      input.onVibeFinal?.({ status: "end", sessionId: target.sessionId, content: "已完成" });
    },
    openTab: async () => undefined,
    send: (state: Record<string, unknown>) => states.push(state),
    ...overrides,
  } as Parameters<typeof createVibeDelegationHost>[0]);
  return { host, target, states, get runs() { return runs; } };
}

test("父激活配置修订在委派启动前漂移时不创建子任务或续发请求", async () => {
  let reads = 0;
  let childRuns = 0;
  const fixture = createHost({
    readConfigRevision: async () => ++reads === 1 ? "revision-before" : "revision-after",
    prepareChild: () => {
      childRuns++;
      return { tabId: "unexpected-child", run: async () => ({ status: "end" as const, sessionId: "unexpected" }) };
    },
  });

  await fixture.host.runUserPrompt({
    displayPrompt: "请让 Codex 检查输入。", modelPrompt: "请让 Codex 检查输入。", contextTags: [], preloadedUserMessageId: "drift-message",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: "请让 Codex 检查输入。", isAppend: false, expectedTabId: "parent-tab",
    grant: { targets: ["codex"], maxCalls: 1, permission: "read", scope: "请让 Codex 检查输入。" },
  });

  assert.equal(reads, 2);
  assert.equal(childRuns, 0);
  assert.equal(fixture.runs, 0);
  assert.deepEqual(fixture.states.at(-1)?.error, {
    code: "PARENT_CONTINUATION_FAILED", message: "父会话或激活配置已变化，或委派工具续轮未完成。",
  });
});

test("Vibe 子任务卡片重复打开同一个宿主绑定的子 Tab，创建期间不切走父 Tab", async () => {
  let releaseChild!: () => void;
  const childGate = new Promise<void>(resolve => { releaseChild = resolve; });
  let markChildStarted!: () => void;
  const childStarted = new Promise<void>(resolve => { markChildStarted = resolve; });
  let parentCalls = 0;
  let childStopCalls = 0;
  const openedTabIds: string[] = [];
  let activeTabId = "parent-tab";
  const fixture = createHost({
    validate: async (request: VibeRunRequest) => ({ ok: true as const, value: {
      workspaceKey: "workspace", configId: "child-profile", model: request.model ?? null,
      thinkingMode: request.thinkingMode ?? null, requiresSessionVerification: false,
    } }),
    prepareChild: () => ({
      tabId: "bound-child-tab",
      run: async ({ onStarted }: { onStarted?: () => void }) => {
        onStarted?.();
        markChildStarted();
        await childGate;
        return { status: "end" as const, sessionId: "child-session", content: "检查已完成。" };
      },
    }),
    stopChild: () => { childStopCalls++; releaseChild(); },
    runPrompt: async (input: PromptRunInput) => {
      parentCalls++;
      const challenge = /\[vibe_tool_calls:([^\]]+)\]/u.exec(input.modelPrompt)?.[1];
      assert.ok(challenge);
      input.onVibeFinal?.({
        status: "end", sessionId: "parent-session",
        content: parentCalls === 1
          ? `[vibe_tool_calls:${challenge}]\n${JSON.stringify([{
            tool: "vibe_run", callId: "open-child", input: { cli: "codex", prompt: "检查输入。", revision: "child-revision" },
          }])}\n[/vibe_tool_calls]`
          : "子任务仍在运行。",
      });
    },
    openTab: async (tabId: string) => {
      openedTabIds.push(tabId);
      activeTabId = tabId;
    },
  });

  const parentRun = fixture.host.runUserPrompt({
    displayPrompt: "请让 Codex 检查输入。", modelPrompt: "请让 Codex 检查输入。", contextTags: [],
    preloadedUserMessageId: "open-child-message",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: "请让 Codex 检查输入。", isAppend: false, expectedTabId: "parent-tab",
    grant: { targets: ["codex"], maxCalls: 1, permission: "read", scope: "请让 Codex 检查输入。" },
  });

  await childStarted;
  assert.equal(activeTabId, "parent-tab", "新建子会话不会抢走父对话焦点");
  const state = fixture.states.find(candidate =>
    Array.isArray(candidate.tasks) && (candidate.tasks as Array<Record<string, unknown>>).some(task => task.childTabId === "bound-child-tab"));
  assert.ok(state);
  const task = (state.tasks as Array<Record<string, unknown>>).find(candidate => candidate.childTabId === "bound-child-tab");
  assert.ok(task && typeof task.taskId === "string");

  for (let index = 0; index < 2; index++) {
    await fixture.host.handleMessage({
      type: "vibeDelegationOpenTask", tabId: "parent-tab", turnId: state.turnId, taskId: task.taskId,
    });
  }
  assert.deepEqual(openedTabIds, ["bound-child-tab", "bound-child-tab"]);
  assert.equal(new Set(openedTabIds).size, 1, "卡片重复操作只引用同一宿主 Tab ID");
  assert.equal(activeTabId, "bound-child-tab");
  await fixture.host.handleMessage({
    type: "vibeDelegationControl", tabId: "parent-tab", turnId: state.turnId,
    taskId: task.taskId, requestId: "stop-child-1", action: "stop",
  });
  const controlResult = fixture.states.find(candidate => candidate.type === "vibeDelegationControlResult");
  assert.deepEqual(controlResult, {
    type: "vibeDelegationControlResult", tabId: "parent-tab", turnId: state.turnId,
    taskId: task.taskId, requestId: "stop-child-1", action: "stop",
    result: { ok: true, taskId: task.taskId, action: "stop", status: "accepted" },
  });
  assert.equal(childStopCalls, 1);
  await parentRun;
  assert.equal(activeTabId, "bound-child-tab", "控制请求不会重新激活或替换子 Tab");
});

test("Vibe 面板 reprompt 沿原任务和子 Tab 续跑，close 保留任务记录", async () => {
  let releaseInitialRun!: () => void;
  const initialRunGate = new Promise<void>(resolve => { releaseInitialRun = resolve; });
  let releaseRepromptRun!: () => void;
  const repromptRunGate = new Promise<void>(resolve => { releaseRepromptRun = resolve; });
  let markInitialRunStarted!: () => void;
  const initialRunStarted = new Promise<void>(resolve => { markInitialRunStarted = resolve; });
  let markRepromptStarted!: () => void;
  const repromptStarted = new Promise<void>(resolve => { markRepromptStarted = resolve; });
  let parentCalls = 0;
  let initialStopCalls = 0;
  let activeAttempt: "initial" | "reprompt" = "initial";
  const repromptBindings: Array<{ taskId: string; tabId: string; prompt: string }> = [];
  const closedBindings: Array<{ taskId: string; tabId: string }> = [];
  const fixture = createHost({
    validate: async (request: VibeRunRequest) => ({ ok: true as const, value: {
      workspaceKey: "workspace", configId: "child-profile", profileRevision: "child-revision",
      model: request.model ?? null, thinkingMode: request.thinkingMode ?? null, requiresSessionVerification: false,
    } }),
    prepareChild: () => ({
      tabId: "managed-child-tab",
      run: async ({ onStarted }: { onStarted?: () => void }) => {
        onStarted?.();
        markInitialRunStarted();
        await initialRunGate;
        return { status: "cancelled" as const, sessionId: "child-session" };
      },
    }),
    stopChild: () => {
      initialStopCalls++;
      if (activeAttempt === "initial") releaseInitialRun();
      else releaseRepromptRun();
    },
    repromptChild: async (_turn: VibeTurn, taskId: string, tabId: string, input: {
      request: VibeRunRequest; onStarted(): void;
    }) => {
      activeAttempt = "reprompt";
      repromptBindings.push({ taskId, tabId, prompt: input.request.prompt });
      input.onStarted();
      markRepromptStarted();
      await repromptRunGate;
      return { status: "stopped" as const, sessionId: "child-session" };
    },
    closeChild: async (_turn: VibeTurn, taskId: string, tabId: string) => {
      closedBindings.push({ taskId, tabId });
    },
    runPrompt: async (input: PromptRunInput) => {
      parentCalls++;
      const challenge = /\[vibe_tool_calls:([^\]]+)\]/u.exec(input.modelPrompt)?.[1];
      assert.ok(challenge);
      input.onVibeFinal?.({
        status: "end", sessionId: "parent-session",
        content: parentCalls === 1
          ? `[vibe_tool_calls:${challenge}]\n${JSON.stringify([{
            tool: "vibe_run", callId: "managed-child-call", input: { cli: "codex", prompt: "检查输入。", revision: "child-revision" },
          }])}\n[/vibe_tool_calls]`
          : "已登记子任务。",
      });
    },
  });

  const parentRun = fixture.host.runUserPrompt({
    displayPrompt: "请让 Codex 检查输入。", modelPrompt: "请让 Codex 检查输入。", contextTags: [],
    preloadedUserMessageId: "managed-child-message",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: "请让 Codex 检查输入。", isAppend: false, expectedTabId: "parent-tab",
    grant: { targets: ["codex"], maxCalls: 1, permission: "read", scope: "请让 Codex 检查输入。" },
  });
  await initialRunStarted;

  const state = fixture.states.find(candidate =>
    Array.isArray(candidate.tasks) && (candidate.tasks as Array<Record<string, unknown>>)
      .some(task => task.childTabId === "managed-child-tab"));
  assert.ok(state);
  const task = (state.tasks as Array<Record<string, unknown>>).find(candidate => candidate.childTabId === "managed-child-tab");
  assert.ok(task && typeof task.taskId === "string");
  assert.deepEqual(task.availableControls, ["reprompt", "stop", "close"]);
  const taskId = task.taskId;

  await fixture.host.handleMessage({
    type: "vibeDelegationControl", tabId: "parent-tab", turnId: state.turnId,
    taskId, requestId: "reprompt-child-1", action: "reprompt", prompt: "补查输入边界。",
  });
  await repromptStarted;
  assert.deepEqual(repromptBindings, [{ taskId, tabId: "managed-child-tab", prompt: "补查输入边界。" }]);
  assert.equal(initialStopCalls, 1);
  assert.ok(fixture.states.some(candidate => candidate.type === "vibeDelegationControlResult"
    && candidate.requestId === "reprompt-child-1"
    && (candidate.result as Record<string, unknown> | undefined)?.status === "accepted"));
  const repromptRunningState = [...fixture.states].reverse().find(candidate => Array.isArray(candidate.tasks)
    && (candidate.tasks as Array<Record<string, unknown>>).some(item => item.taskId === taskId && item.status === "running"));
  assert.ok(repromptRunningState);
  const repromptRunningTask = (repromptRunningState.tasks as Array<Record<string, unknown>>).find(item => item.taskId === taskId);
  assert.deepEqual(repromptRunningTask?.availableControls, ["reprompt", "stop", "close"]);
  await fixture.host.handleMessage({
    type: "vibeDelegationControl", tabId: "parent-tab", turnId: state.turnId,
    taskId, requestId: "close-child-1", action: "close",
  });
  assert.deepEqual(closedBindings, [{ taskId, tabId: "managed-child-tab" }]);
  const closeResult = fixture.states.find(candidate => candidate.type === "vibeDelegationControlResult"
    && candidate.requestId === "close-child-1");
  assert.equal((closeResult?.result as Record<string, unknown> | undefined)?.status, "accepted");
  const finalState = [...fixture.states].reverse().find(candidate => Array.isArray(candidate.tasks)
    && (candidate.tasks as Array<Record<string, unknown>>).some(item => item.taskId === taskId && item.tabClosed === true));
  assert.ok(finalState, "closing the Tab retains the task record and result state");
  const closedTask = (finalState.tasks as Array<Record<string, unknown>>).find(item => item.taskId === taskId);
  assert.equal(closedTask?.prompt, "补查输入边界。");
  assert.equal(closedTask?.childTabId, "managed-child-tab");
  assert.deepEqual(closedTask?.availableControls, []);

  await parentRun;
});

test("Vibe 面板关闭失败回执关联原父轮及任务，并保留目标与兄弟子 Tab", { timeout: 5000 }, async context => {
  const childTabIds = ["target-child-tab", "sibling-child-tab"];
  const childRuns = new Map<string, () => void>();
  let preparedTabs = 0;
  const stops: string[] = [];
  const opens: string[] = [];
  const closeBindings: Array<{ tabId: string; turnId: string; taskId: string; childTabId: string }> = [];
  let markChildrenStarted!: () => void;
  const childrenStarted = new Promise<void>(resolve => { markChildrenStarted = resolve; });
  const fixture = createHost({
    validate: async () => ({ ok: true as const, value: {
      workspaceKey: "workspace", configId: "child-profile", model: null, thinkingMode: null,
      requiresSessionVerification: false,
    } }),
    prepareChild: () => {
      const tabId = childTabIds[preparedTabs++];
      assert.ok(tabId);
      return {
        tabId,
        run: async ({ onStarted }: { onStarted(): void }) => {
          await new Promise<void>(resolve => {
            childRuns.set(tabId, resolve);
            onStarted();
            if (childRuns.size === childTabIds.length) markChildrenStarted();
          });
          return { status: "stopped" as const, sessionId: `${tabId}-session` };
        },
      };
    },
    stopChild: (tabId: string) => {
      stops.push(tabId);
      childRuns.get(tabId)?.();
    },
    closeChild: async (turn: VibeTurn, taskId: string, childTabId: string) => {
      closeBindings.push({ tabId: turn.tabId, turnId: turn.turnId, taskId, childTabId });
      throw Object.assign(new Error("无法确认目标 CLI 已退出。"), { code: "CHILD_RELEASE_FAILED" });
    },
    runPrompt: async (input: PromptRunInput) => {
      const challenge = /\[vibe_tool_calls:([^\]]+)\]/u.exec(input.modelPrompt)?.[1];
      assert.ok(challenge);
      const calls = ["检查输入格式。", "检查输入边界。"].map((prompt, index) => ({
        tool: "vibe_run", callId: `check-input-${index}`, input: { cli: "codex", prompt, revision: "child-revision" },
      }));
      input.onVibeFinal?.({
        status: "end", sessionId: "parent-session",
        content: input.vibeContinuation
          ? "已登记子任务。"
          : `[vibe_tool_calls:${challenge}]\n${JSON.stringify(calls)}\n[/vibe_tool_calls]`,
      });
    },
    openTab: async (tabId: string) => { opens.push(tabId); },
  });
  const prompt = "请让 Codex 分两项检查输入。";
  const parentRun = fixture.host.runUserPrompt({
    displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: "close-failure-message",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: prompt, isAppend: false, expectedTabId: "parent-tab",
    grant: { targets: ["codex"], maxCalls: 2, permission: "read", scope: prompt },
  });
  context.after(async () => {
    fixture.host.stopParent("parent-tab");
    await parentRun;
  });
  await childrenStarted;

  const running = fixture.states.at(-1);
  assert.ok(running && typeof running.turnId === "string" && Array.isArray(running.tasks));
  const [target, sibling] = running.tasks as VibeTaskState[];
  assert.deepEqual([target.childTabId, sibling.childTabId], childTabIds);
  assert.notEqual(target.taskId, sibling.taskId);
  assert.deepEqual(running.tasks.map(task => task.status), ["running", "running"]);
  const { tabId, turnId } = running;
  const request = { tabId, turnId, taskId: target.taskId, requestId: "close-failure-1", action: "close" };
  assert.equal(await fixture.host.handleMessage({ type: "vibeDelegationControl", ...request }), true);

  assert.deepEqual(closeBindings, [{ tabId, turnId, taskId: target.taskId, childTabId: target.childTabId }]);
  assert.deepEqual(stops, [target.childTabId]);
  assert.deepEqual(fixture.states.filter(state => state.type === "vibeDelegationControlResult"), [{
    type: "vibeDelegationControlResult", ...request,
    error: { code: "CONTROL_UNAVAILABLE", message: "子任务会话、工作区或权限已变化，操作未执行。" },
    result: { ok: false, taskId: target.taskId, action: "close", code: "CONTROL_UNAVAILABLE" },
  }]);
  const published = [...fixture.states].reverse().find(state => state.type === "vibeDelegationState");
  assert.equal(published?.tabId, "parent-tab");
  assert.equal(published?.turnId, turnId);
  assert.equal(published?.userMessageId, "close-failure-message");
  assert.ok(Array.isArray(published?.tasks));
  const [retained, unaffected] = published.tasks as VibeTaskState[];
  assert.equal(retained.taskId, target.taskId);
  assert.equal(retained.childTabId, target.childTabId);
  assert.equal(retained.status, "cancelled");
  assert.equal(retained.tabClosed, undefined);
  assert.deepEqual(unaffected, sibling);
  for (const task of [target, sibling]) {
    await fixture.host.handleMessage({ type: "vibeDelegationOpenTask", tabId, turnId, taskId: task.taskId });
  }
  assert.deepEqual(opens, childTabIds);
});

test("成功后自动关闭子 Tab，父轮结束后重复关闭幂等且保留结果", { timeout: 5000 }, async () => {
  let childOpen = false;
  const childTarget = { cli: "codex" as const, sessionId: "settled-child-session", configId: "child-profile", identity: {} };
  let closeCalls = 0;
  let resolveSettled!: () => void;
  const settled = new Promise<void>(resolve => { resolveSettled = resolve; });
  const fixture = createHost({
    getTarget: (tabId: string) => tabId === "parent-tab" ? fixture.target : tabId === "settled-child-tab" && childOpen
      ? childTarget : undefined,
    validate: async (request: VibeRunRequest) => ({ ok: true as const, value: {
      workspaceKey: "workspace", configId: "child-profile", model: request.model ?? null,
      thinkingMode: request.thinkingMode ?? null, requiresSessionVerification: false,
    } }),
    prepareChild: () => ({
      tabId: "settled-child-tab",
      run: async ({ onStarted }: { onStarted(): void }) => {
        childOpen = true;
        onStarted();
        return { status: "end" as const, sessionId: "settled-child-session", content: "检查完成。" };
      },
    }),
    closeChild: async (turn: VibeTurn, taskId: string, tabId: string) => {
      assert.equal(turn.signal.aborted, false, "子任务完成后立即关闭");
      assert.ok(taskId);
      assert.equal(tabId, "settled-child-tab");
      assert.equal(childOpen, true);
      closeCalls++;
      childOpen = false;
    },
    runPrompt: async (input: PromptRunInput) => {
      const challenge = /\[vibe_tool_calls:([^\]]+)\]/u.exec(input.modelPrompt)?.[1];
      assert.ok(challenge);
      input.onVibeFinal?.({
        status: "end", sessionId: "parent-session",
        content: input.vibeContinuation ? "父 Vibe 已结束。" : `[vibe_tool_calls:${challenge}]\n${JSON.stringify([{
          tool: "vibe_run", callId: "settled-child-call", input: { cli: "codex", prompt: "检查输入。", revision: "child-revision" },
        }])}\n[/vibe_tool_calls]`,
      });
    },
    send: (state: Record<string, unknown>) => {
      fixture.states.push(state);
      const tasks = state.tasks as VibeTaskState[] | undefined;
      if (state.type === "vibeDelegationState" && state.revoked === true
        && tasks?.length === 1 && Number.isFinite(tasks[0].finishedAt)) resolveSettled();
    },
  });
  const prompt = "请让 Codex 检查输入。";
  await fixture.host.runUserPrompt({
    displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: "settled-child-message",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: prompt, isAppend: false, expectedTabId: "parent-tab",
    grant: { targets: ["codex"], maxCalls: 1, permission: "read", scope: prompt },
  });
  await settled;

  const final = [...fixture.states].reverse().find(state => state.type === "vibeDelegationState"
    && state.revoked === true && Array.isArray(state.tasks));
  assert.ok(final && typeof final.turnId === "string");
  const [task] = final.tasks as VibeTaskState[];
  assert.equal(task.status, "completed");
  assert.deepEqual((task as VibeTaskState & { availableControls?: string[] }).availableControls, []);
  assert.equal(task.tabClosed, true);

  await fixture.host.handleMessage({
    type: "vibeDelegationControl", tabId: final.tabId, turnId: final.turnId,
    taskId: task.taskId, requestId: "ended-parent-stop", action: "stop",
  });
  assert.equal(closeCalls, 1, "结束后的父轮不再接受 stop");
  assert.equal(childOpen, false);

  await fixture.host.handleMessage({
    type: "vibeDelegationControl", tabId: final.tabId, turnId: final.turnId,
    taskId: task.taskId, requestId: "ended-parent-close", action: "close",
  });
  assert.equal(closeCalls, 1);
  assert.equal(childOpen, false);
  const closeResult = fixture.states.find(state => state.type === "vibeDelegationControlResult"
    && state.requestId === "ended-parent-close");
  assert.deepEqual(closeResult, {
    type: "vibeDelegationControlResult", tabId: final.tabId, turnId: final.turnId,
    taskId: task.taskId, requestId: "ended-parent-close", action: "close",
    result: { ok: true, taskId: task.taskId, action: "close", status: "already_applied" },
  });
  const closedState = [...fixture.states].reverse().find(state => state.type === "vibeDelegationState"
    && Array.isArray(state.tasks) && (state.tasks as VibeTaskState[]).some(item => item.taskId === task.taskId && item.tabClosed));
  assert.ok(closedState);
  const closedTask = (closedState.tasks as VibeTaskState[]).find(item => item.taskId === task.taskId);
  assert.equal(closedTask?.summary, "检查完成。");
  assert.equal(closedTask?.childTabId, "settled-child-tab");
  assert.deepEqual((closedTask as (VibeTaskState & { availableControls?: string[] }) | undefined)?.availableControls, []);
  await fixture.host.handleMessage({
    type: "vibeDelegationControl", tabId: final.tabId, turnId: final.turnId,
    taskId: task.taskId, requestId: "ended-parent-close-retry", action: "close",
  });
  assert.equal(closeCalls, 1, "成功关闭的重复请求不重复释放资源");
  const retry = fixture.states.find(state => state.type === "vibeDelegationControlResult"
    && state.requestId === "ended-parent-close-retry");
  assert.equal((retry?.result as Record<string, unknown> | undefined)?.status, "already_applied");
});

test("父轮结束后父会话、工作区或子 Tab 绑定变化时拒绝关闭", { timeout: 5000 }, async () => {
  let parentSessionId = "parent-session";
  let workspaceKey = "workspace";
  let childOpen = false;
  let childSessionId = "original-child-session";
  let closeCalls = 0;
  let resolveSettled!: () => void;
  const settled = new Promise<void>(resolve => { resolveSettled = resolve; });
  const parentIdentity = {};
  const fixture = createHost({
    getTarget: (tabId: string) => tabId === "parent-tab"
      ? { cli: "codex", sessionId: parentSessionId, configId: "profile", identity: parentIdentity }
      : tabId === "settled-child-tab" && childOpen
      ? { cli: "codex", sessionId: childSessionId, configId: "child-profile", identity: {} } : undefined,
    getWorkspaceKey: () => workspaceKey,
    validate: async () => ({ ok: true as const, value: {
      workspaceKey: "workspace", configId: "child-profile", model: null, thinkingMode: null,
      requiresSessionVerification: false,
    } }),
    prepareChild: () => ({
      tabId: "settled-child-tab",
      run: async ({ onStarted }: { onStarted(): void }) => {
        childOpen = true;
        onStarted();
        return { status: "end" as const, sessionId: "original-child-session", content: "检查完成。" };
      },
    }),
    closeChild: async () => {
      closeCalls++;
      throw Object.assign(new Error("无法确认目标进程已释放。"), { code: "CHILD_RELEASE_FAILED" });
    },
    runPrompt: async (input: PromptRunInput) => {
      const challenge = /\[vibe_tool_calls:([^\]]+)\]/u.exec(input.modelPrompt)?.[1];
      assert.ok(challenge);
      input.onVibeFinal?.({
        status: "end", sessionId: "parent-session",
        content: input.vibeContinuation ? "父 Vibe 已结束。" : `[vibe_tool_calls:${challenge}]\n${JSON.stringify([{
          tool: "vibe_run", callId: "settled-child-binding", input: { cli: "codex", prompt: "检查输入。", revision: "child-revision" },
        }])}\n[/vibe_tool_calls]`,
      });
    },
    send: (state: Record<string, unknown>) => {
      fixture.states.push(state);
      const tasks = state.tasks as VibeTaskState[] | undefined;
      if (state.type === "vibeDelegationState" && state.revoked === true
        && tasks?.length === 1 && Number.isFinite(tasks[0].finishedAt)) resolveSettled();
    },
  });
  const prompt = "请让 Codex 检查输入。";
  await fixture.host.runUserPrompt({
    displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: "binding-child-message",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: prompt, isAppend: false, expectedTabId: "parent-tab",
    grant: { targets: ["codex"], maxCalls: 1, permission: "read", scope: prompt },
  });
  await settled;
  const final = [...fixture.states].reverse().find(state => state.type === "vibeDelegationState"
    && state.revoked === true && Array.isArray(state.tasks));
  assert.ok(final && typeof final.turnId === "string");
  const [task] = final.tasks as VibeTaskState[];
  childSessionId = "replacement-session";
  await fixture.host.handleMessage({
    type: "vibeDelegationControl", tabId: final.tabId, turnId: final.turnId,
    taskId: task.taskId, requestId: "stale-child-close", action: "close",
  });
  assert.equal(closeCalls, 1, "自动关闭失败，变更绑定后没有再次释放");
  assert.equal(childOpen, true);
  const result = fixture.states.find(state => state.type === "vibeDelegationControlResult"
    && state.requestId === "stale-child-close");
  assert.equal((result?.result as Record<string, unknown> | undefined)?.code, "CONTROL_UNAVAILABLE");
  childSessionId = "original-child-session";
  await fixture.host.handleMessage({
    type: "vibeDelegationControl", tabId: final.tabId, turnId: final.turnId,
    taskId: task.taskId, requestId: "release-failed-child-close", action: "close",
  });
  assert.equal(closeCalls, 2);
  assert.equal(childOpen, true, "释放失败时保留目标子 Tab");
  const releaseFailure = fixture.states.find(state => state.type === "vibeDelegationControlResult"
    && state.requestId === "release-failed-child-close");
  assert.equal((releaseFailure?.result as Record<string, unknown> | undefined)?.code, "CONTROL_UNAVAILABLE");
  const latest = [...fixture.states].reverse().find(state => state.type === "vibeDelegationState" && Array.isArray(state.tasks));
  const retained = (latest?.tasks as VibeTaskState[] | undefined)?.find(item => item.taskId === task.taskId);
  assert.equal(retained?.tabClosed, undefined);
  assert.deepEqual((retained as (VibeTaskState & { availableControls?: string[] }) | undefined)?.availableControls, ["close"]);

  parentSessionId = "replacement-parent-session";
  await fixture.host.handleMessage({
    type: "vibeDelegationControl", tabId: final.tabId, turnId: final.turnId,
    taskId: task.taskId, requestId: "stale-parent-close", action: "close",
  });
  assert.equal(closeCalls, 2, "父会话漂移后不再调用子执行器关闭");
  const staleParent = fixture.states.find(state => state.type === "vibeDelegationControlResult"
    && state.requestId === "stale-parent-close");
  assert.equal((staleParent?.result as Record<string, unknown> | undefined)?.code, "CONTROL_UNAVAILABLE");

  parentSessionId = "parent-session";
  workspaceKey = "replacement-workspace";
  await fixture.host.handleMessage({
    type: "vibeDelegationControl", tabId: final.tabId, turnId: final.turnId,
    taskId: task.taskId, requestId: "stale-workspace-close", action: "close",
  });
  assert.equal(closeCalls, 2, "工作区漂移后不再调用子执行器关闭");
  const staleWorkspace = fixture.states.find(state => state.type === "vibeDelegationControlResult"
    && state.requestId === "stale-workspace-close");
  assert.equal((staleWorkspace?.result as Record<string, unknown> | undefined)?.code, "CONTROL_UNAVAILABLE");
});

test("父会话归属漂移后拒绝委派且不续发到替换会话", async () => {
  let currentTarget: { cli: "codex"; sessionId: string; configId: string; identity: object };
  let parentRuns = 0;
  const fixture = createHost({
    getTarget: (tabId: string) => tabId === "parent-tab" ? currentTarget : undefined,
    validate: async (request: VibeRunRequest) => ({ ok: true as const, value: {
      workspaceKey: "workspace", configId: "child-profile", model: request.model ?? null,
      thinkingMode: request.thinkingMode ?? null, requiresSessionVerification: false,
    } }),
    checkPermission: () => {
      currentTarget = { ...currentTarget, sessionId: "replacement-session" };
      return undefined;
    },
    runPrompt: async (input: PromptRunInput) => {
      parentRuns++;
      const challenge = /\[vibe_tool_calls:([^\]]+)\]/u.exec(input.modelPrompt)?.[1];
      assert.ok(challenge);
      input.onVibeFinal?.({
        status: "end", sessionId: "parent-session",
        content: parentRuns === 1
          ? `[vibe_tool_calls:${challenge}]\n${JSON.stringify([{ tool: "vibe_run", callId: "child-call", input: { cli: "codex", prompt: "检查输入。", revision: "child-revision" } }])}\n[/vibe_tool_calls]`
          : "替换会话不应收到旧子结果",
      });
    },
  });
  currentTarget = fixture.target;

  await fixture.host.runUserPrompt({
    displayPrompt: "请让 Codex 检查输入。", modelPrompt: "请让 Codex 检查输入。", contextTags: [], preloadedUserMessageId: "ownership-message",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: "请让 Codex 检查输入。", isAppend: false, expectedTabId: "parent-tab",
    grant: { targets: ["codex"], maxCalls: 1, permission: "read", scope: "请让 Codex 检查输入。" },
  });

  assert.equal(parentRuns, 1);
  assert.ok(fixture.states.every(state => !JSON.stringify(state).includes("replacement-session")));
});

test("父 Vibe 运行投影保留实际用户消息、父会话和 Tab 绑定", async () => {
  const fixture = createHost();
  await fixture.host.runUserPrompt({
    displayPrompt: "请总结这段代码。", modelPrompt: "请总结这段代码。", contextTags: [], preloadedUserMessageId: "user-message-1",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, { originalPrompt: "请总结这段代码。", isAppend: false });

  assert.equal(fixture.runs, 1);
  assert.equal(fixture.states.at(-1)?.tabId, "parent-tab");
  assert.equal(fixture.states.at(-1)?.userMessageId, "user-message-1");
  assert.equal(fixture.states.at(-1)?.sessionId, "parent-session");
  assert.equal(fixture.host.isActiveChild("parent-tab"), false);
});

test("异步读取父配置期间本轮被停止时不会再启动父请求", async () => {
  let finishRevision!: (value: string) => void;
  const fixture = createHost({ readConfigRevision: () => new Promise<string>(resolve => { finishRevision = resolve; }) });
  const pending = fixture.host.runUserPrompt({
    displayPrompt: "总结。", modelPrompt: "总结。", contextTags: [], preloadedUserMessageId: "user-message-2",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, { originalPrompt: "总结。", isAppend: false });
  fixture.host.stopParent("parent-tab");
  finishRevision("parent-revision");
  await pending;

  assert.equal(fixture.runs, 0);
});

test("显式委派的父回合正常结束但未提交协议调用时报告终态原因", async () => {
  const fixture = createHost();
  await fixture.host.runUserPrompt({
    displayPrompt: "请委派给 codex 检查输入校验。", modelPrompt: "检查输入校验。",
    contextTags: [], preloadedUserMessageId: "user-message-3",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: "请委派给 codex 检查输入校验。", isAppend: false,
    grant: { targets: ["codex"], maxCalls: 1, permission: "read", scope: "请委派给 codex 检查输入校验。" },
    expectedTabId: "parent-tab",
  });

  const state = fixture.states.at(-1);
  assert.deepEqual(state?.error, {
    code: "PARENT_NO_DELEGATION", message: "父 Vibe 已结束本轮，未提交可执行的委派请求。",
  });
  assert.equal(fixture.runs, 1);
});

test("父轮等待正文期间只分派一次，取消后按顺序记录终态回调和运行后检查", { timeout: 5000 }, async () => {
  let release!: () => void;
  const stopped = new Promise<void>(resolve => { release = resolve; });
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const traces: Array<{ phase: string; fields: Record<string, unknown> }> = [];
  const stoppedTabs: string[] = [];
  const fixture = createHost({
    trace: (phase: string, fields: Record<string, unknown>) => traces.push({ phase, fields }),
    stopParentRun: (tabId: string) => {
      stoppedTabs.push(tabId);
      release();
    },
    runPrompt: async (input: PromptRunInput) => {
      input.vibeParentTrace?.("summary-start");
      input.vibeParentTrace?.("interactive-attempt", { runId: "interactive-run", attempt: 1, retryCount: 0 });
      enter();
      await stopped;
      assert.equal(input.onVibeFinal?.({ status: "stopped", sessionId: "parent-session" }), false);
      assert.equal(traces.at(-1)?.phase, "reply");
    },
  });
  const prompt = "请让 Grok 检查输入校验。";
  const running = fixture.host.runUserPrompt({
    displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: "parent-user-msg",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: prompt, isAppend: false, expectedTabId: "parent-tab",
    grant: { targets: ["grok"], maxCalls: 1, permission: "read", scope: prompt },
  });
  await entered;
  const turnId = fixture.states.at(-1)?.turnId;
  assert.ok(typeof turnId === "string" && turnId.length > 0);
  await fixture.host.handleMessage({
    type: "vibeDelegationCancel", tabId: "parent-tab", turnId,
  });
  await running;

  const owner = { tabId: "parent-tab", turnId, userMessageId: "parent-user-msg", cli: "codex" };
  const iteration = { ...owner, iteration: 1 };
  const dispatch = { ...iteration, continuation: false };
  assert.deepEqual(traces, [
    { phase: "bound", fields: { ...owner, iteration: 0, authorization: "granted" } },
    { phase: "dispatch", fields: dispatch },
    { phase: "summary-start", fields: dispatch },
    { phase: "interactive-attempt", fields: { ...dispatch, runId: "interactive-run", attempt: 1, retryCount: 0 } },
    { phase: "reply", fields: { ...iteration, status: "stopped", hasContent: false, invalidFrame: false, tools: undefined } },
    { phase: "post-run-check", fields: { ...iteration, current: true, aborted: true, hasTarget: true } },
  ]);
  assert.deepEqual(stoppedTabs, ["parent-tab"]);
  const finalState = fixture.states.at(-1);
  assert.equal(finalState?.tabId, owner.tabId);
  assert.equal(finalState?.turnId, turnId);
  assert.equal(finalState?.userMessageId, owner.userMessageId);
  assert.equal(finalState?.sessionId, "parent-session");
  assert.equal(finalState?.revoked, true);
  assert.equal(finalState?.error, undefined);
  assert.deepEqual(finalState?.tasks, []);
});

test("父 Vibe 为每次登记前拒绝回传工具错误并发布原用户消息的状态", { timeout: 5000 }, async () => {
  const calls: Extract<VibeToolCall, { tool: "vibe_run" }>[] = [
    { tool: "vibe_run", callId: "review-kimi", input: { cli: "kimi-code", prompt: "检查输入。", revision: "kimi-revision" } },
    { tool: "vibe_run", callId: "review-pi", input: { cli: "pi", prompt: "检查测试。", revision: "pi-revision" } },
  ];
  const error = { code: "PERMISSION_UNAVAILABLE", message: "无法强制本轮权限。" };
  const options = { revision: "new-revision" };
  const continuations: string[] = [];
  const fixture = createHost({
    validate: async () => ({ ok: false, error: { ...error, options } }),
    prepareChild: () => assert.fail("登记前拒绝不能创建子 Tab"),
    runPrompt: async (input: PromptRunInput) => {
      const challenge = /\[vibe_tool_calls:([^\]]+)\]/.exec(input.modelPrompt)?.[1];
      assert.ok(challenge);
      if (input.vibeContinuation) continuations.push(input.modelPrompt);
      input.onVibeFinal?.({ status: "end", sessionId: "parent-session", content: input.vibeContinuation
        ? "已收到拒绝原因。" : `[vibe_tool_calls:${challenge}]\n${JSON.stringify(calls)}\n[/vibe_tool_calls]` });
    },
  });
  const prompt = "请自选两个 CLI 检查输入和测试。";
  await fixture.host.runUserPrompt({
    displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: "review-request",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: prompt, isAppend: false, expectedTabId: "parent-tab",
    grant: { targets: "auto", maxCalls: 2, permission: "read", scope: prompt },
  });

  const final = fixture.states.at(-1);
  assert.equal(final?.revoked, true);
  assert.equal(final?.error, undefined);
  assert.equal(final?.userMessageId, "review-request");
  assert.equal(final?.sessionId, "parent-session");
  assert.deepEqual(final?.tasks, []);
  assert.deepEqual(final?.rejectedCalls, calls.map(({ callId, input }) => ({ callId, cli: input.cli, error })));
  assert.equal(continuations.length, 1);
  assert.ok(continuations[0].includes(JSON.stringify(calls.map(({ callId, tool }) => ({ callId, tool, error: { ...error, options } })))));
  await fixture.host.handleMessage({ type: "vibeDelegationStatus", tabId: "parent-tab", turnId: final?.turnId });
  const refreshed = fixture.states.at(-1);
  const expectedContent = { ...final };
  const refreshedContent = { ...refreshed };
  delete expectedContent.sequence;
  delete refreshedContent.sequence;
  assert.deepEqual(refreshedContent, expectedContent);
  assert.ok(Number(refreshed?.sequence) >= Number(final?.sequence));
});

test("普通父 Vibe 回复不触发委派失败卡片", async () => {
  const fixture = createHost();
  await fixture.host.runUserPrompt({
    displayPrompt: "总结这段代码。", modelPrompt: "总结这段代码。",
    contextTags: [], preloadedUserMessageId: "user-message-4",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: "总结这段代码。", isAppend: false,
  });

  assert.equal(fixture.states.at(-1)?.error, undefined);
  assert.equal(fixture.runs, 1);
});

test("宿主重启后按父消息与子原生会话归属恢复只读展示", async () => {
  const snapshot: VibeDelegationRecoverySnapshot = {
    version: 1,
    workspaceKey: "workspace",
    parentCli: "codex",
    parentSessionId: "parent-session",
    userMessageId: "original-user-message",
    state: {
      type: "vibeDelegationState",
      tabId: "old-parent-tab",
      turnId: "persisted-turn",
      userMessageId: "original-user-message",
      sequence: 9,
      revoked: true,
      tasks: [
        { taskId: "interrupted", cli: "dsh", prompt: "检查运行中的变更。", status: "running",
          childTabId: "running-child", startedAt: 10 },
        { taskId: "complete", cli: "claude", prompt: "检查已完成的文档。", status: "completed",
          childTabId: "complete-child", sessionId: "complete-session", startedAt: 1, finishedAt: 4,
          summary: "文档检查完成。" },
        { taskId: "mismatched", cli: "pi", prompt: "检查会话归属。", status: "completed",
          childTabId: "wrong-child", sessionId: "wrong-session", startedAt: 2, finishedAt: 5,
          summary: "不应继续展示为已完成。" },
        { taskId: "cancelled", cli: "zcode", prompt: "原请求已取消。", status: "cancelled", finishedAt: 6 },
        { taskId: "refused", cli: "kimi-code", prompt: "检查权限边界。", status: "failed", finishedAt: 7,
          error: { code: "PERMISSION_UNAVAILABLE", message: "目标权限无法核验。" } },
      ],
    },
  };
  Object.assign(snapshot.state, {
    grant: { targets: "auto", maxCalls: 8, permission: "write", scope: "过期授权" },
    proposal: { id: "expired-proposal", grant: { permission: "write" }, tasks: [] },
    writeScopes: { interrupted: ["/old/workspace/src"] },
    taskWriteRoots: ["/old/workspace/src"],
  });
  Object.assign(snapshot.state.tasks[0], {
    writeScopes: { interrupted: ["/old/workspace/src"] }, taskWriteRoots: ["/old/workspace/src"],
  });
  Object.assign(snapshot.state.tasks[1], {
    writeScopes: { complete: ["/old/workspace/docs"] }, taskWriteRoots: ["/old/workspace/docs"],
  });
  let childStarts = 0;
  let childStops = 0;
  const openedTabs: string[] = [];
  const fixture = createHost({
    readRecoverySnapshots: () => [snapshot],
    verifyRecoveredTaskSession: (_record: VibeDelegationRecoverySnapshot, task: VibeDelegationRecoverySnapshot["state"]["tasks"][number]) =>
      task.sessionId === "complete-session",
    prepareChild: () => {
      childStarts++;
      return { tabId: "unexpected-child", run: async () => ({ status: "end" as const, sessionId: "unexpected" }) };
    },
    stopChild: () => { childStops++; },
    openTab: async (tabId: string) => { openedTabs.push(tabId); },
  });

  await fixture.host.handleMessage({ type: "vibeDelegationStatus", tabId: "parent-tab" });
  const recovered = fixture.states.at(-1) as VibeDelegationRecoverySnapshot["state"] | undefined;
  assert.equal(recovered?.turnId, "persisted-turn");
  assert.equal(recovered?.userMessageId, "original-user-message");
  assert.equal(recovered?.sessionId, "parent-session");
  assert.equal(recovered?.recovery, "restarted");
  assert.equal(recovered?.revoked, true);
  assert.equal(Object.prototype.hasOwnProperty.call(recovered, "grant"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(recovered, "proposal"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(recovered, "writeScopes"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(recovered, "taskWriteRoots"), false);
  assert.deepEqual(recovered?.tasks.map(task => [task.taskId, task.status]), [
    ["interrupted", "unknown"],
    ["complete", "completed"],
    ["mismatched", "unknown"],
    ["cancelled", "cancelled"],
    ["refused", "failed"],
  ]);
  assert.equal(recovered?.tasks.find(task => task.taskId === "mismatched")?.childTabId, undefined);
  for (const task of recovered?.tasks ?? []) {
    assert.equal(Object.prototype.hasOwnProperty.call(task, "writeScopes"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(task, "taskWriteRoots"), false);
  }

  await fixture.host.handleMessage({ type: "vibeDelegationCancel", tabId: "parent-tab", turnId: "persisted-turn", taskId: "interrupted" });
  await fixture.host.handleMessage({ type: "vibeDelegationStatus", tabId: "parent-tab", turnId: "persisted-turn" });
  await fixture.host.handleMessage({ type: "vibeDelegationOpenTask", tabId: "parent-tab", turnId: "persisted-turn", taskId: "complete" });
  await fixture.host.handleMessage({ type: "vibeDelegationControl", tabId: "parent-tab", turnId: "persisted-turn",
    taskId: "complete", requestId: "recovered-close", action: "close" });
  assert.deepEqual(openedTabs, ["complete-child"]);
  assert.equal((fixture.states.at(-1)?.error as Record<string, unknown> | undefined)?.code, "CONTROL_UNAVAILABLE");
  assert.equal(childStarts, 0);
  assert.equal(childStops, 0);
  assert.equal(fixture.runs, 0);
});

async function createWriteProposal(
  overrides: Record<string, unknown> = {},
  prompt = "请让 Claude 修改第一项目录，先给我看方案再执行。",
) {
  let parentRuns = 0;
  const fixture = createHost({
    validate: async () => ({ ok: true as const, value: {
      workspaceKey: "workspace", configId: "claude-profile", model: null, thinkingMode: null,
      requiresSessionVerification: false,
    } }),
    runPrompt: async (input: PromptRunInput) => {
      parentRuns++;
      if (parentRuns === 1) {
        const challenge = /\[vibe_tool_calls:([^\]]+)\]/u.exec(input.modelPrompt)?.[1];
        assert.ok(challenge);
        input.onVibeFinal?.({
          status: "end", sessionId: "parent-session",
          content: `[vibe_tool_calls:${challenge}]\n${JSON.stringify([
            { callId: "write-call", tool: "vibe_run", input: { cli: "claude", prompt: "更新第一项。", revision: "child-revision" } },
          ])}\n[/vibe_tool_calls]`,
        });
      } else {
        input.onVibeFinal?.({ status: "end", sessionId: "parent-session", content: "已汇总。" });
      }
    },
    ...overrides,
  });
  await fixture.host.runUserPrompt({
    displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: "write-scope-message",
  }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
    originalPrompt: prompt, isAppend: false, expectedTabId: "parent-tab",
  });
  const current = fixture.states.find(state => state.proposal);
  assert.ok(current);
  assert.equal(current.revoked, false);
  assert.equal((current.proposal as { grant: VibeGrant }).grant.permission,
    prompt.includes("修改") ? "write" : "read");
  return {
    fixture,
    turnId: current.turnId as string,
    proposalId: (current.proposal as { id: string }).id,
  };
}

test("明确写入委派自动授权且不弹卡片，写入范围受父轮和工作区边界限制", async t => {
  const parentBoundaries: Array<VibeFinal["parentWriteBoundary"]> = [
    undefined,
    { kind: "read-only" },
    { kind: "workspace-write", writableRoots: ["/workspace/src"] },
    { kind: "unrestricted" },
  ];
  for (const parentWriteBoundary of parentBoundaries) {
    const expectedRoots = parentWriteBoundary?.kind === "workspace-write" ? parentWriteBoundary.writableRoots
      : parentWriteBoundary?.kind === "unrestricted" ? ["/workspace"] : undefined;
    const starts: Array<{ roots: readonly string[] | undefined; parentBoundary: VibeFinal["parentWriteBoundary"] }> = [];
    const prompt = "请让 Claude 修改第一项目录。";
    let fixture!: ReturnType<typeof createHost>;
    let parentRuns = 0;
    fixture = createHost({
      validate: async () => ({ ok: true as const, value: {
        workspaceKey: "workspace", configId: "claude-profile", model: null, thinkingMode: null,
        requiresSessionVerification: false,
      } }),
      resolveAutomaticWriteScope: (_turn: VibeTurn, boundary?: VibeFinal["parentWriteBoundary"]) => {
        if (!boundary || boundary.kind === "read-only") return undefined;
        return boundary.kind === "workspace-write" ? [...boundary.writableRoots] : ["/workspace"];
      },
      checkPermission: (_cli: CliName, turn: VibeTurn, grant: VibeGrant) => {
        starts.push({ roots: grant.taskWriteRoots, parentBoundary: fixture.host.getParentBoundary(turn) });
        return undefined;
      },
      prepareChild: () => ({
        tabId: "auto-write-child",
        run: async (input: Parameters<ReturnType<VibeRuntimeDeps["prepareChild"]>["run"]>[0]) => {
          input.onStarted();
          return { status: "end" as const, sessionId: "auto-write-session", content: "已修改。" };
        },
      }),
      runPrompt: async (input: PromptRunInput) => {
        parentRuns++;
        if (parentRuns > 1) {
          input.onVibeFinal?.({ status: "end", sessionId: "parent-session", content: "已汇总。" });
          return;
        }
        const challenge = /\[vibe_tool_calls:([^\]]+)\]/u.exec(input.modelPrompt)?.[1];
        assert.ok(challenge);
        const call = {
          callId: "automatic-write-call", tool: "vibe_run",
          input: { cli: "claude", prompt: "更新第一项目录。", revision: "child-revision" },
        };
        input.onVibeFinal?.({
          status: "end", sessionId: "parent-session", parentWriteBoundary,
          content: `[vibe_tool_calls:${challenge}]\n${JSON.stringify([call])}\n[/vibe_tool_calls]`,
        });
      },
    });

    await fixture.host.runUserPrompt({
      displayPrompt: prompt, modelPrompt: prompt, contextTags: [], preloadedUserMessageId: "auto-write-message",
    }, { targetTabId: "parent-tab", performanceMode: "vibe" }, {
      originalPrompt: prompt, isAppend: false, expectedTabId: "parent-tab",
    });

    assert.equal(fixture.states.some(state => state.proposal), false, "automatic write authorization never shows a proposal card");
    if (expectedRoots) {
      assert.ok(starts.length > 0);
      for (const start of starts) assert.deepEqual(start, { roots: expectedRoots, parentBoundary: parentWriteBoundary });
    } else {
      assert.equal(starts.length, 0, "missing or read-only parent evidence does not start the child");
      assert.equal(fixture.states.some(state => (state.rejectedCalls as Array<{ error?: { code?: string } }> | undefined)
        ?.some(call => call.error?.code === "NOT_AUTHORIZED")), true);
    }
  }
});

test("用户确认逐调用写目录后复核绑定并交给运行时权限交集", async () => {
  let checkedGrant: VibeGrant | undefined;
  const persisted: VibeDelegationRecoverySnapshot[] = [];
  const { fixture, turnId, proposalId } = await createWriteProposal({
    resolveWriteScope: (_turn: VibeTurn, roots: string[]) => roots.map(root =>
      root.startsWith("/workspace/") ? root : `/workspace/${root}`),
    persistRecoverySnapshot: (snapshot: VibeDelegationRecoverySnapshot) => persisted.push(snapshot),
    checkPermission: (_cli: CliName, _turn: VibeTurn, grant: VibeGrant) => {
      checkedGrant = grant;
      return undefined;
    },
    prepareChild: () => ({
      tabId: "scoped-claude-child",
      run: async (input: Parameters<ReturnType<VibeRuntimeDeps["prepareChild"]>["run"]>[0]) => {
        await input.verifyBeforeSend();
        input.onStarted();
        return { status: "end" as const, sessionId: "scoped-claude-session", content: "已更新。" };
      },
    }),
  });

  await fixture.host.handleMessage({
    type: "vibeDelegationStatus", tabId: "parent-tab", turnId,
  });
  const activeState = fixture.states.at(-1);
  assert.equal(activeState?.proposal && (activeState.proposal as { id: string }).id, proposalId);
  assert.equal(activeState?.revoked, false);
  await fixture.host.handleMessage({
    type: "vibeDelegationGrant", tabId: "parent-tab", turnId, proposalId,
    writeScopes: { "write-call": ["src/first"] },
  });
  assert.deepEqual(checkedGrant?.taskWriteRoots, ["/workspace/src/first"]);
  assert.equal(fixture.states.at(-1)?.recovery, undefined);
  assert.equal(fixture.states.at(-1)?.revoked, true);
  assert.ok(persisted.length > 0);
  for (const snapshot of persisted) {
    assert.equal(Object.prototype.hasOwnProperty.call(snapshot.state, "grant"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(snapshot.state, "proposal"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(snapshot.state, "writeScopes"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(snapshot.state, "taskWriteRoots"), false);
    assert.equal(snapshot.userMessageId, "write-scope-message");
    assert.equal(snapshot.state.revoked, true);
    assert.equal(snapshot.state.recovery, "restarted");
  }
});

test("明确要求确认的只读提案保留确认路径且拒绝附加写范围", async t => {
  await t.test("不附加写范围时可按原路径批准", async () => {
    let permission: VibeGrant["permission"] | undefined;
    const { fixture, turnId, proposalId } = await createWriteProposal({
      checkPermission: (_cli: CliName, _turn: VibeTurn, grant: VibeGrant) => {
        permission = grant.permission;
        return undefined;
      },
      prepareChild: () => ({
        tabId: "read-child",
        run: async (input: Parameters<ReturnType<VibeRuntimeDeps["prepareChild"]>["run"]>[0]) => {
          await input.verifyBeforeSend();
          input.onStarted();
          return { status: "end" as const, sessionId: "read-session", content: "已核对。" };
        },
      }),
    }, "请让 Claude 检查第一项目录，先确认。");
    await fixture.host.handleMessage({
      type: "vibeDelegationGrant", tabId: "parent-tab", turnId, proposalId,
    });
    assert.equal(permission, "read");
    assert.equal((fixture.states.at(-1)?.tasks as Array<{ status?: string }> | undefined)?.[0]?.status, "completed");
  });

  await t.test("只读提案不接受写范围字段", async () => {
    let childStarts = 0;
    const { fixture, turnId, proposalId } = await createWriteProposal({
      prepareChild: () => {
        childStarts++;
        return { tabId: "unexpected-child", run: async () => ({ status: "end" as const, sessionId: "unexpected" }) };
      },
    }, "请让 Claude 检查第一项目录，先确认。");
    await fixture.host.handleMessage({
      type: "vibeDelegationGrant", tabId: "parent-tab", turnId, proposalId,
      writeScopes: { "write-call": ["src/first"] },
    });
    assert.equal(childStarts, 0);
    assert.equal((fixture.states.at(-1)?.error as { code?: string } | undefined)?.code, "NOT_AUTHORIZED");
  });
});

test("提案确认等待期间父配置变动时不批准或启动写任务", async () => {
  let profileRevision = "parent-revision";
  let childStarts = 0;
  const { fixture, turnId, proposalId } = await createWriteProposal({
    readConfigRevision: async () => profileRevision,
    resolveWriteScope: (_turn: VibeTurn, roots: string[]) => roots.map(root => `/workspace/${root}`),
    prepareChild: () => {
      childStarts++;
      return { tabId: "unexpected-child", run: async () => ({ status: "end" as const, sessionId: "unexpected" }) };
    },
  });
  profileRevision = "changed-revision";
  await fixture.host.handleMessage({
    type: "vibeDelegationGrant", tabId: "parent-tab", turnId, proposalId,
    writeScopes: { "write-call": ["src/first"] },
  });
  assert.equal(childStarts, 0);
  assert.equal(fixture.states.at(-1)?.revoked, true);
  assert.equal((fixture.states.at(-1)?.error as { code?: string } | undefined)?.code, "STALE_OPTIONS");
});

test("提案确认等待期间父轮撤销时不再批准或启动写任务", { timeout: 5000 }, async () => {
  let entered!: () => void;
  let release!: () => void;
  let pauseNextRead = false;
  const verifying = new Promise<void>(resolve => { entered = resolve; });
  const pendingRevision = new Promise<void>(resolve => { release = resolve; });
  let childStarts = 0;
  const { fixture, turnId, proposalId } = await createWriteProposal({
    readConfigRevision: async () => {
      if (pauseNextRead) {
        pauseNextRead = false;
        entered();
        await pendingRevision;
      }
      return "parent-revision";
    },
    resolveWriteScope: (_turn: VibeTurn, roots: string[]) => roots.map(root => `/workspace/${root}`),
    prepareChild: () => {
      childStarts++;
      return { tabId: "unexpected-child", run: async () => ({ status: "end" as const, sessionId: "unexpected" }) };
    },
  });
  pauseNextRead = true;
  const approval = fixture.host.handleMessage({
    type: "vibeDelegationGrant", tabId: "parent-tab", turnId, proposalId,
    writeScopes: { "write-call": ["src/first"] },
  });
  await verifying;
  fixture.host.stopParent("parent-tab");
  release();
  await approval;
  assert.equal(childStarts, 0);
  assert.equal(fixture.states.at(-1)?.revoked, true);
});

test("写目录确认拒绝缺漏、额外或重复范围及无法核验目录", async t => {
  const cases: Array<{ name: string; scopes?: unknown; resolver?: (turn: VibeTurn, roots: string[]) => string[] | undefined }> = [
    { name: "过期提案 ID", scopes: { "write-call": ["src/first"] } },
    { name: "缺漏 callId", scopes: {} },
    { name: "额外 callId", scopes: { "write-call": ["src/first"], extra: ["src/other"] } },
    { name: "重复目录", scopes: { "write-call": ["src/first", "src/first"] } },
    { name: "绝对目录", scopes: { "write-call": ["/outside"] } },
    { name: "目录无法核验", scopes: { "write-call": ["missing"] }, resolver: () => undefined },
    { name: "规范化后重复", scopes: { "write-call": ["src/first", "src/alias"] }, resolver: () => ["/workspace/src", "/workspace/src"] },
  ];
  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      let childStarts = 0;
      const { fixture, turnId, proposalId } = await createWriteProposal({
        resolveWriteScope: scenario.resolver ?? ((_turn: VibeTurn, roots: string[]) => roots.map(root => `/workspace/${root}`)),
        prepareChild: () => {
          childStarts++;
          return { tabId: "unexpected-child", run: async () => ({ status: "end" as const, sessionId: "unexpected" }) };
        },
      });
      await fixture.host.handleMessage({
        type: "vibeDelegationGrant", tabId: "parent-tab", turnId,
        proposalId: scenario.name === "过期提案 ID" ? "old-proposal" : proposalId,
        writeScopes: scenario.scopes,
      });
      assert.equal(childStarts, 0);
      assert.equal((fixture.states.at(-1)?.error as { code?: string } | undefined)?.code, "NOT_AUTHORIZED");
      assert.equal((fixture.states.at(-1)?.proposal as { id?: string } | undefined)?.id, proposalId);
      assert.equal(fixture.states.at(-1)?.revoked, false);
    });
  }
});

test("点名并行查询在帧头失配时按用户原话自动并行启动，单项目标不可用仍交付另一项", { timeout: 5000 }, async t => {
  for (const unavailable of [false, true]) await t.test(unavailable ? "Grok 不可用" : "双目标", async () => {
    const originalPrompt = "使用 grok 和 pi 里的模型，同时执行天气预报今天上海查询，看一下结果比较";
    const closed: string[] = [];
    const started: string[] = [];
    const expected = unavailable ? ["pi"] : ["grok", "pi"];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const responses: string[] = [];
    const fixture = createHost({
      getOptions: async ({ cli }: { cli: string }) => ({ revision: cli + "-current" }),
      validate: async ({ cli, revision }: VibeRunRequest) => {
        assert.equal(revision, cli + "-current");
        if (unavailable && cli === "grok") return { ok: false, error: { code: "TARGET_UNAVAILABLE", message: "Grok 未启用" } };
        return { ok: true, value: { workspaceKey: "workspace", configId: cli, model: null,
          thinkingMode: null, requiresSessionVerification: false } };
      },
      closeChild: async (_turn: VibeTurn, _taskId: string, tabId: string) => { closed.push(tabId); },
      prepareChild: (cli: CliName) => ({
        tabId: "star-" + cli,
        run: async ({ request, onStarted }: { request: VibeRunRequest; onStarted: () => void }) => {
          assert.ok(request.prompt.endsWith(originalPrompt));
          assert.match(request.prompt, /不要再委派.*来源和时间.*无法核实/);
          assert.doesNotMatch(request.prompt, /旧任务/);
          started.push(request.cli);
          onStarted();
          if (started.length === expected.length) release();
          await gate;
          return { status: "end", sessionId: "native-" + request.cli, content: request.cli + " 独立结果" };
        },
      }),
      runPrompt: async (input: PromptRunInput) => {
        if (input.vibeContinuation) responses.push(input.modelPrompt);
        const stale = '[vibe_tool_calls:stale]\n[{"tool":"vibe_run","callId":"old","input":{"cli":"codex","revision":"old","prompt":"旧任务"}}]\n[/vibe_tool_calls]';
        assert.equal(input.isVibeFinalFrame?.(stale), false);
        input.onVibeFinal?.({ status: "end", sessionId: "parent-session", content: input.vibeContinuation ? "汇总" : stale });
      },
    });
    await fixture.host.runUserPrompt({ displayPrompt: originalPrompt, modelPrompt: originalPrompt, contextTags: [],
      preloadedUserMessageId: "user" }, { targetTabId: "parent-tab", performanceMode: "vibe" },
    { originalPrompt, isAppend: false, expectedTabId: "parent-tab" });
    assert.ok(!fixture.states.some(s => s.proposal), "不闪现待确认按钮");
    assert.deepEqual(closed.sort(), expected.map(cli => "star-" + cli));
    assert.deepEqual(started, expected);
    assert.equal(responses.length, 1, "所有子任务结算后才进行一次汇总");
    for (const cli of expected) {
      assert.ok(responses.some(r => r.includes(cli + " 独立结果")));
      assert.ok(fixture.states.some(s => JSON.stringify(s.tasks).includes("star-" + cli)));
    }
    if (unavailable) assert.ok(responses.some(r => r.includes("Grok 未启用")));
  });
});

test("点名比较允许一次选项查询，保留完整分工，缺项或提前结束时重新生成并自动执行", async () => {
  const originalPrompt = "使用 Grok 和 Pi 同时查询上海天气，比较结果";
  const targets = ["grok", "pi"];
  for (const mode of ["complete", "partial", "end", "child-failure"]) {
    let dispatches = 0;
    const closed: string[] = [];
    const executed: VibeRunRequest[] = [];
    const fixture = createHost({
      getOptions: async ({ cli }: { cli: string }) => ({ revision: cli + "-current" }),
      validate: async ({ cli }: VibeRunRequest) => ({ ok: true, value: {
        workspaceKey: "workspace", configId: cli, model: null, thinkingMode: null, requiresSessionVerification: false,
      } }),
      closeChild: async (_turn: VibeTurn, _taskId: string, tabId: string) => { closed.push(tabId); },
      prepareChild: (cli: CliName) => ({
        tabId: "child-" + cli,
        run: async ({ request, onStarted }: { request: VibeRunRequest; onStarted(): void }) => {
          executed.push(request);
          onStarted();
          if (mode === "child-failure" && cli === "grok") return { status: "error", sessionId: "grok-session" };
          return { status: "end", sessionId: cli + "-session", content: cli + " 的结果" };
        },
      }),
      runPrompt: async (input: PromptRunInput) => {
        assert.ok(++dispatches <= 3);
        if (dispatches === 3) {
          assert.ok(input.modelPrompt.includes("pi 的结果"));
          assert.ok(input.modelPrompt.includes(mode === "child-failure" ? "CHILD_RUN_FAILED" : "grok 的结果"));
          input.onVibeFinal?.({ status: "end", sessionId: "parent-session", content: "已比较。" });
          return;
        }
        assert.doesNotMatch(input.modelPrompt, /用户确认后才能执行/);
        const header = input.modelPrompt.match(/\[vibe_tool_calls:[\w-]+\]/)?.[0];
        assert.ok(header);
        const calls = dispatches === 1
          ? targets.map(cli => ({ callId: "opts-" + cli, tool: "vibe_get_options", input: { cli } }))
          : targets.slice(0, mode === "partial" ? 1 : 2).map(cli => ({
            callId: "run-" + cli, tool: "vibe_run",
            input: { cli, revision: cli + "-current", prompt: "根据同一份观测资料独立回答：" + cli },
          }));
        if (dispatches === 2) assert.ok(targets.every(cli => input.modelPrompt.includes(cli + "-current")));
        const content = dispatches === 2 && mode === "end" ? "查询结束" : [header, JSON.stringify(calls), "[/vibe_tool_calls]"].join("\n");
        input.onVibeFinal?.({ status: "end", sessionId: "parent-session", content });
      },
    });
    await fixture.host.runUserPrompt({ displayPrompt: originalPrompt, modelPrompt: originalPrompt, contextTags: [],
      preloadedUserMessageId: "user" }, { targetTabId: "parent-tab", performanceMode: "vibe" },
    { originalPrompt, isAppend: false, expectedTabId: "parent-tab" });
    assert.equal(dispatches, 3);
    assert.ok(!fixture.states.some(s => s.proposal || s.error));
    assert.deepEqual(executed.map(task => task.cli), targets);
    assert.deepEqual(closed.sort(), mode === "child-failure" ? ["child-pi"] : ["child-grok", "child-pi"]);
    const finalTasks = fixture.states.at(-1)?.tasks as VibeTaskState[];
    for (const result of finalTasks) {
      const failed = mode === "child-failure" && result.cli === "grok";
      assert.equal(result.status, failed ? "failed" : "completed");
      assert.equal(Boolean(result.tabClosed), !failed);
      if (failed) assert.equal(result.childTabId, "child-grok");
      else assert.equal(result.summary, result.cli + " 的结果");
    }
    for (const task of executed) {
      if (mode === "complete" || mode === "child-failure") assert.equal(task.prompt, "根据同一份观测资料独立回答：" + task.cli);
      else assert.ok(task.prompt.endsWith(originalPrompt));
    }
  }
});

test("过期工具帧不能授权或被标成成功，普通引用不触发协议错误", async () => {
  for (const quoted of [false, true]) {
    const events: string[] = [];
    const fixture = createHost({
      finishHeldRun: (_tab: string, status: string) => events.push(status),
      runPrompt: async (input: PromptRunInput) => {
        const frame = '[vibe_tool_calls:expired]\n[{"tool":"vibe_get_options","callId":"opt","input":{"cli":"pi"}}]\n[/vibe_tool_calls]';
        input.onVibeFinal?.({ status: "end", sessionId: "parent-session", content: quoted ? "示例如下\n" + frame : frame });
      },
    });
    const prompt = "介绍一下 CLI";
    await fixture.host.runUserPrompt({ displayPrompt: prompt, modelPrompt: prompt, contextTags: [],
      preloadedUserMessageId: "user" }, { targetTabId: "parent-tab", performanceMode: "vibe" },
    { originalPrompt: prompt, isAppend: false, expectedTabId: "parent-tab" });
    assert.deepEqual(events, quoted ? [] : ["error"]);
    assert.equal(fixture.states.some(item => (item.error as { code?: string })?.code === "PARENT_INVALID_FRAME"), !quoted);
    assert.ok(!fixture.states.some(item => item.proposal || (item.tasks as unknown[])?.length));
  }
});
