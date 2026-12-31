import { strict as assert } from "node:assert";
import { resolve } from "node:path";
import { test } from "node:test";
import { CLI_LIST, type CliName } from "../../cli/types";
import { createVibeDelegationCapabilities, toVibeResolvedRun } from "../../extensionHost/vibeDelegationCapabilities";
import type { VibeGrant, VibeRunRequest } from "../../vibeDelegationProtocol";
import { VibeDelegationRuntime, type VibeFinal, type VibeResolvedRun, type VibeTurn, type VibeTurnState } from "../../vibeDelegationRuntime";
import {
  createVibeDelegationChildExecutor,
  type VibeChildPromptInput,
  type VibeChildSendBinding,
  type VibeDelegationChildExecutorDeps,
} from "../../extensionHost/vibeDelegationChild";
import type { VibeWriteBoundary } from "../../extensionHost/vibeDelegationPermissions";

type Tab = { id: string; cli: CliName; sessionId: string | null; sessionIdByCli: Partial<Record<CliName, string>> };
type Options = Parameters<VibeDelegationChildExecutorDeps<Tab>["runPrompt"]>[1];
const workspace = resolve("workspace");
const scope: VibeGrant = { targets: "auto", permission: "read", maxCalls: 2, scope: "复核边界" };
const run: VibeResolvedRun = {
  workspaceKey: "workspace", configId: "active-profile", model: "selected-model", thinkingMode: "off",
  requiresSessionVerification: true,
};
const request: VibeRunRequest = { cli: "codex", revision: "revision", prompt: "保留这段任务原文。\n第二行", model: "selected-model", thinkingMode: "off" };

function fixture() {
  const tabs = new Map<string, Tab>();
  const releases: { tab: Tab; keepTab: boolean; stopped: boolean }[] = [];
  const stops: Tab[] = [];
  const sent: string[] = [];
  const promptInputs: VibeChildPromptInput[] = [];
  const started: string[] = [];
  const questions: (string | undefined)[] = [];
  let targetWriteRoots: readonly string[] | undefined;
  let serial = 0;
  const deps: VibeDelegationChildExecutorDeps<Tab> = {
    createTabId: () => `child-${++serial}`,
    getWorkspaceKey: () => "workspace",
    getWorkspaceBoundary: () => ({ kind: "workspace-write", writableRoots: [workspace] }),
    getParentBoundary: () => ({ kind: "workspace-write", writableRoots: [workspace] }),
    getTargetBoundary: ({ permission, taskWriteRoots, ceiling }) => {
      targetWriteRoots = taskWriteRoots;
      return permission === "read"
        ? { kind: "read-only" } : ceiling.kind === "workspace-write" ? ceiling : undefined;
    },
    getTab: id => tabs.get(id),
    openTab({ tabId, cli }) {
      const tab = { id: tabId, cli, sessionId: null, sessionIdByCli: {} };
      tabs.set(tabId, tab);
      return tab;
    },
    resetTabSession(tab, expectedSessionId) {
      assert.equal(tabs.get(tab.id), tab);
      assert.equal(tab.sessionId, expectedSessionId);
      tab.sessionId = null;
      tab.sessionIdByCli = {};
    },
    async runPrompt(input, options) {
      promptInputs.push(input);
      const tab = tabs.get(options.targetTabId)!;
      const sessionId = `native-${options.targetTabId}`;
      if (tab.cli === "pi") tab.sessionId = sessionId;
      await input.vibeChild.verifyBeforeSend({ ...proof(input, tab.cli), nativeSessionId: sessionId });
      sent.push(input.modelPrompt);
      input.vibeChild.onStarted();
      input.vibeChild.onWaitingUser("需要一个选择");
      input.vibeChild.onWaitingUser(undefined);
      tab.sessionId = sessionId;
      input.onVibeFinal?.({ status: "end", sessionId, content: "已完成" });
    },
    stopTab(tab) { stops.push(tab); },
    releaseTab(tab, options) {
      releases.push({ tab, ...options });
      if (!options.keepTab && tabs.get(tab.id) === tab) tabs.delete(tab.id);
    },
  };
  const executor = createVibeDelegationChildExecutor(deps);
  const signal = new AbortController().signal;
  const childInput = {
    signal, run, scope, request,
    recheckGrant: async () => {},
    verifyBeforeSend: async () => {},
    onWaitingUser: (question: string | undefined) => questions.push(question),
    onStarted: () => started.push("started"),
  };
  return {
    deps, executor, tabs, releases, stops, questions, sent, started, childInput, promptInputs,
    get targetWriteRoots() { return targetWriteRoots; },
    setTargetWriteRoots(value: readonly string[] | undefined) { targetWriteRoots = value; },
  };
}

function proof(input: VibeChildPromptInput, cli: CliName): VibeChildSendBinding {
  const nativeThinking = cli === "pi" && input.thinkingModeOverride === "ultra" ? "max" : input.thinkingModeOverride ?? null;
  return {
    cli, freshSession: true, configId: input.vibeChild.configId, workspaceKey: input.vibeChild.workspaceKey,
    sessionVerified: true,
    model: input.model ?? null, thinkingMode: nativeThinking,
    ...(["kimi-code", "zcode", "pi"].includes(cli) && nativeThinking !== null
      ? { thinkingLevels: [nativeThinking], thinkingStatus: "ready" as const } : {}),
    boundary: input.vibeChild.boundary,
  };
}

test("实际档案校验结果的 profileRevision 到达 Vibe 子提示词", async () => {
  const capabilities = createVibeDelegationCapabilities({
    readTarget: async cli => ({
      workspaceKey: "workspace", configId: "active-zcode-profile", profileRevision: "active-profile-revision",
      capability: { cli, displayName: cli, enabled: true, installed: true, active: true, availability: "ready" },
    }),
    readOptions: async (_target, input) => ({
      source: "profile",
      model: { selected: input.model ?? "selected-model", editable: false,
        options: [{ value: "selected-model", label: "Selected model", enabled: true }] },
      thinkingMode: { selected: "off", editable: true,
        options: [{ value: "off", label: "Off", enabled: true }] },
    }),
  });
  const options = await capabilities.getOptions({ cli: "zcode", model: "selected-model" });
  const child = fixture();
  const runtime = new VibeDelegationRuntime({
    ...child.executor,
    listClis: async () => [],
    getOptions: async () => options,
    validate: async request => {
      const result = await capabilities.validateRun(request);
      if (!result.ok) return { ok: false, error: { code: result.code, message: result.reason } };
      return { ok: true, value: toVibeResolvedRun(result, result.thinkingMode === "off" ? "off" : null) };
    },
    isCurrent: () => true,
    publish: () => {},
  });
  const turn = runtime.open({
    tabId: "parent", workspaceKey: "workspace", parentCli: "codex", originalPrompt: "只读检查", userMessageId: "parent-message",
  }, scope);

  const [response] = await runtime.process(turn, [{
    callId: "validated-zcode-call", tool: "vibe_run",
    input: { cli: "zcode", prompt: "检查边界", revision: options.revision, model: "selected-model", thinkingMode: "off" },
  }]);
  assert.equal(response.error, undefined);
  await runtime.remainingResults(turn);

  assert.equal(child.promptInputs.length, 1);
  assert.equal(child.promptInputs[0].vibeChild.configId, "active-zcode-profile");
  assert.equal(child.promptInputs[0].vibeChild.profileRevision, "active-profile-revision");
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("受信续派等待对应任务停止与释放，沿用标签并隔离旧原生会话回调", { timeout: 2000 }, async () => {
  const { deps, executor, tabs, childInput, questions, started, sent, stops } = fixture();
  const turn: VibeTurn = {
    tabId: "parent", turnId: "owner", parentCli: "claude", workspaceKey: run.workspaceKey,
    originalPrompt: "原父请求", signal: childInput.signal,
  };
  const stopped = deferred();
  const firstStarted = deferred();
  const releasing = deferred();
  const releaseReady = deferred();
  const release = deps.releaseTab;
  const sibling = executor.prepareChild("dsh", turn, "sibling");
  const input = { ...childInput, request: { ...request, cli: "dsh" as const } };
  await sibling.run(input);
  const child = executor.prepareChild("dsh", turn, "selected");
  let originalInput: VibeChildPromptInput | undefined;
  deps.runPrompt = async (prompt, { targetTabId, signal }) => {
    assert.equal(targetTabId, child.tabId);
    const tab = tabs.get(targetTabId)!;
    const prior = originalInput;
    assert.equal(tab.sessionId, null);
    const sessionId = prior ? "second-session" : "first-session";
    await prompt.vibeChild.verifyBeforeSend({ ...proof(prompt, tab.cli), nativeSessionId: sessionId });
    tab.sessionId = sessionId;
    sent.push(prompt.modelPrompt);
    prompt.vibeChild.onStarted();
    if (!prior) {
      originalInput = prompt;
      firstStarted.resolve();
      await stopped.promise;
      assert.equal(signal.aborted, true);
      return;
    }
    prior.vibeChild.onStarted();
    prior.vibeChild.onWaitingUser("旧回合提问");
    prior.onVibeFinal?.({ status: "end", sessionId: "first-session", content: "旧回合回复" });
    prompt.onVibeFinal?.({ status: "end", sessionId, content: "后续回复" });
  };
  deps.stopTab = tab => { stops.push(tab); stopped.resolve(); };
  deps.releaseTab = async (tab, options) => {
    if (options.stopped) {
      releasing.resolve();
      await releaseReady.promise;
    }
    await release(tab, options);
  };
  const first = child.run(input);
  await firstStarted.promise;
  const tab = tabs.get(child.tabId)!;
  const next = { ...input, request: { ...input.request, prompt: "继续检查新要求" } };
  await assert.rejects(executor.repromptChild(turn, "sibling", child.tabId, next), { code: "INVALID_CHILD_TARGET" });
  await assert.rejects(executor.closeChild({ ...turn }, "selected", child.tabId), { code: "INVALID_CHILD_TARGET" });
  assert.equal(await executor.tryAppendChild(turn, "selected", child.tabId, next), false);
  executor.stopChild(child.tabId);
  await releasing.promise;
  try {
    await assert.rejects(executor.repromptChild(turn, "selected", child.tabId, next), { code: "INVALID_CHILD_TARGET" });
  } finally {
    releaseReady.resolve();
  }
  assert.deepEqual(await first, { status: "stopped", sessionId: "first-session" });
  assert.deepEqual(stops, [tab]);
  assert.deepEqual(await executor.repromptChild(turn, "selected", child.tabId, next), {
    status: "end", sessionId: "second-session", content: "后续回复",
  });
  assert.ok(sent[2].includes(request.prompt));
  assert.ok(sent[2].endsWith(next.request.prompt));
  assert.equal(started.length, 3);
  assert.equal(questions.includes("旧回合提问"), false);
  assert.equal(tabs.get(child.tabId), tab);
  await executor.closeChild(turn, "selected", child.tabId);
  assert.equal(tabs.has(child.tabId), false);
  assert.equal(tabs.has(sibling.tabId), true);
});

test("Pi 原生补充保留活动会话并在发送前拒绝撤销授权和错误原生身份", { timeout: 2000 }, async () => {
  const { deps, executor, tabs, childInput, started, sent, stops } = fixture();
  const turn: VibeTurn = {
    tabId: "parent", turnId: "owner", parentCli: "dsh", workspaceKey: run.workspaceKey,
    originalPrompt: "原父请求", signal: childInput.signal,
  };
  const input = { ...childInput, request: { ...request, cli: "pi" as const } };
  const child = executor.prepareChild("pi", turn, "original-task");
  const firstStarted = deferred();
  const finish = deferred();
  let actualSessionId = "running-pi";
  deps.runPrompt = async (prompt, { targetTabId }) => {
    const tab = tabs.get(targetTabId)!;
    tab.sessionId = "running-pi";
    const actual = { ...proof(prompt, "pi"), nativeSessionId: tab.sessionId };
    await prompt.vibeChild.verifyBeforeSend(actual);
    prompt.vibeChild.registerAppend?.(async (addition, verify) => {
      await verify({ ...actual, nativeSessionId: actualSessionId });
      sent.push(addition);
      return true;
    });
    prompt.vibeChild.onStarted();
    firstStarted.resolve();
    await finish.promise;
    prompt.onVibeFinal?.({ status: "end", sessionId: tab.sessionId, content: "同一回合回复" });
  };
  const first = child.run(input);
  await firstStarted.promise;
  const next = { ...input, request: { ...input.request, prompt: "Pi 同回合补充" } };
  try {
    await assert.rejects(executor.tryAppendChild(turn, "original-task", child.tabId, {
      ...next, verifyBeforeSend: async () => { throw Object.assign(new Error("已撤销"), { code: "NOT_AUTHORIZED" }); },
    }), { code: "NOT_AUTHORIZED" });
    actualSessionId = "wrong-session";
    await assert.rejects(executor.tryAppendChild(turn, "original-task", child.tabId, next), { code: "INVALID_CHILD_TARGET" });
    assert.deepEqual(sent, []);
    actualSessionId = "running-pi";
    assert.equal(await executor.tryAppendChild(turn, "original-task", child.tabId, next), true);
    assert.deepEqual(sent, [next.request.prompt]);
    assert.equal(started.length, 1);
    assert.deepEqual(stops, []);
  } finally {
    finish.resolve();
  }
  assert.deepEqual(await first, { status: "end", sessionId: "running-pi", content: "同一回合回复" });
});

test("Pi 续派仅在新尝试就绪后向新原生会话追加，并串行化发送", { timeout: 2000 }, async () => {
  const { deps, executor, tabs, childInput, stops } = fixture();
  const turn: VibeTurn = {
    tabId: "parent", turnId: "owner", parentCli: "dsh", workspaceKey: run.workspaceKey,
    originalPrompt: "原父请求", signal: childInput.signal,
  };
  const input = { ...childInput, request: { ...request, cli: "pi" as const } };
  const taskId = "original-task";
  const child = executor.prepareChild("pi", turn, taskId);
  const { tabId } = child;
  const readyToStart = deferred();
  const start = deferred();
  const started = deferred();
  const finish = deferred();
  const releasing = deferred();
  const released = deferred();
  const verifying = deferred();
  const resumeVerification = deferred();
  const frames: { sessionId: string; prompt: string }[] = [];
  let attempts = 0;
  let actualSessionId = "pi-2";
  let staleInput: VibeChildPromptInput | undefined;
  deps.runPrompt = async (prompt, { targetTabId }) => {
    const tab = tabs.get(targetTabId)!;
    const sessionId = `pi-${++attempts}`;
    tab.sessionId = sessionId;
    const actual = { ...proof(prompt, "pi"), nativeSessionId: sessionId };
    await prompt.vibeChild.verifyBeforeSend(actual);
    const first = attempts === 1;
    prompt.vibeChild.registerAppend?.(async (addition, verify) => {
      await verify({ ...actual, nativeSessionId: first ? sessionId : actualSessionId });
      frames.push({ sessionId, prompt: addition });
      return true;
    });
    if (first) {
      staleInput = prompt;
    } else {
      readyToStart.resolve();
      await start.promise;
    }
    prompt.vibeChild.onStarted();
    if (!first) {
      started.resolve();
      await finish.promise;
    }
    prompt.onVibeFinal?.({ status: "end", sessionId, content: `结束 ${sessionId}` });
  };
  const releaseTab = deps.releaseTab;
  deps.releaseTab = async (tab, options) => {
    if (tab.sessionId === "pi-2") {
      releasing.resolve();
      await released.promise;
    }
    await releaseTab(tab, options);
  };
  assert.equal((await child.run(input))?.sessionId, "pi-1");
  const tab = tabs.get(tabId);
  const next = { ...input, request: { ...input.request, prompt: "续派正文" } };
  const addition = { ...input, request: { ...input.request, prompt: "仅向新尝试追加" } };
  const continued = executor.repromptChild(turn, taskId, tabId, next);
  try {
    await readyToStart.promise;
    await assert.rejects(executor.tryAppendChild(turn, taskId, tabId, addition), { code: "INVALID_CHILD_TARGET" });
    start.resolve();
    await started.promise;
    staleInput?.vibeChild.registerAppend?.(async () => assert.fail("旧尝试不能替代当前追加入口"));
    actualSessionId = "pi-1";
    await assert.rejects(executor.tryAppendChild(turn, taskId, tabId, addition), { code: "INVALID_CHILD_TARGET" });
    actualSessionId = "pi-2";

    const appending = executor.tryAppendChild(turn, taskId, tabId, {
      ...addition,
      verifyBeforeSend: async () => {
        verifying.resolve();
        await resumeVerification.promise;
      },
    });
    await Promise.race([verifying.promise, appending.then(() => assert.fail("追加未经过发送复核"))]);
    await assert.rejects(executor.tryAppendChild(turn, taskId, tabId, addition), { code: "INVALID_CHILD_TARGET" });
    await assert.rejects(executor.repromptChild(turn, taskId, tabId, next), { code: "INVALID_CHILD_TARGET" });
    assert.deepEqual(frames, []);
    resumeVerification.resolve();
    assert.equal(await appending, true);
    finish.resolve();
    await releasing.promise;
    await assert.rejects(executor.tryAppendChild(turn, taskId, tabId, addition), { code: "INVALID_CHILD_TARGET" });
    await assert.rejects(executor.repromptChild(turn, taskId, tabId, next), { code: "INVALID_CHILD_TARGET" });
  } finally {
    start.resolve();
    resumeVerification.resolve();
    finish.resolve();
    released.resolve();
    assert.deepEqual(await continued, { status: "end", sessionId: "pi-2", content: "结束 pi-2" });
  }
  assert.deepEqual(frames, [{ sessionId: "pi-2", prompt: addition.request.prompt }]);
  assert.equal(tabs.get(tabId), tab);
  assert.equal(attempts, 2);
  assert.deepEqual(stops, []);
});

test("续派拒绝变化的档案，并在退出确认失败时保留原标签", async () => {
  const { deps, executor, tabs, childInput, sent } = fixture();
  const turn: VibeTurn = {
    tabId: "parent", turnId: "owner", parentCli: "claude", workspaceKey: run.workspaceKey,
    originalPrompt: "原父请求", signal: childInput.signal,
  };
  const child = executor.prepareChild("codex", turn, "controlled");
  await child.run(childInput);
  let resetCount = 0;
  const reset = deps.resetTabSession;
  deps.resetTabSession = (...args) => { resetCount++; reset?.(...args); };
  const next = { ...childInput, request: { ...request, prompt: "不应发送" } };
  await assert.rejects(executor.repromptChild(turn, "controlled", child.tabId, {
    ...next, run: { ...run, profileRevision: "changed" },
  }), { code: "STALE_OPTIONS" });
  await assert.rejects(executor.repromptChild(turn, "controlled", child.tabId, {
    ...next, recheckGrant: async () => { throw Object.assign(new Error("已撤销"), { code: "NOT_AUTHORIZED" }); },
  }), { code: "NOT_AUTHORIZED" });
  assert.equal(resetCount, 0);
  assert.deepEqual(sent, [request.prompt]);
  deps.releaseTab = async () => { throw new Error("未观察到实际进程退出"); };
  await assert.rejects(executor.closeChild(turn, "controlled", child.tabId), { code: "CHILD_RELEASE_FAILED" });
  assert.equal(tabs.has(child.tabId), true);
});

test("关闭活动子任务在释放期间保留标签并拒绝续派", { timeout: 2000 }, async () => {
  const { deps, executor, tabs, childInput, stops, releases } = fixture();
  const turn: VibeTurn = {
    tabId: "parent", turnId: "owner", parentCli: "claude", workspaceKey: run.workspaceKey,
    originalPrompt: "原父请求", signal: childInput.signal,
  };
  const child = executor.prepareChild("codex", turn, "controlled");
  const started = deferred();
  const stopped = deferred();
  const draining = deferred();
  const drained = deferred();
  deps.runPrompt = async (input, { targetTabId }) => {
    const tab = tabs.get(targetTabId)!;
    await input.vibeChild.verifyBeforeSend(proof(input, tab.cli));
    input.vibeChild.onStarted();
    started.resolve();
    await stopped.promise;
  };
  deps.stopTab = tab => { stops.push(tab); stopped.resolve(); };
  const release = deps.releaseTab;
  deps.releaseTab = async (tab, options) => {
    if (options.stopped) {
      draining.resolve();
      await drained.promise;
    }
    await release(tab, options);
  };
  const invocation = child.run(childInput);
  await started.promise;
  const tab = tabs.get(child.tabId);
  const close = executor.closeChild(turn, "controlled", child.tabId);
  await draining.promise;
  try {
    assert.equal(tabs.get(child.tabId), tab);
    await assert.rejects(executor.repromptChild(turn, "controlled", child.tabId, childInput), { code: "INVALID_CHILD_TARGET" });
  } finally {
    drained.resolve();
  }
  assert.equal((await invocation)?.status, "stopped");
  await close;
  assert.equal(tabs.has(child.tabId), false);
  assert.deepEqual(stops, [tab]);
  assert.deepEqual(releases.map(release => release.keepTab), [true, false]);
});

for (const failedStage of ["尝试退出", "关闭标签"] as const) {
  test(`运行时显式重试因${failedStage}未确认而失败的正式子执行器关闭`, { timeout: 5000 }, async () => {
    const { deps, executor, tabs, stops, releases, sent } = fixture();
    const started = deferred();
    const stopped = deferred();
    const nativeSessionId = "active-child-session";
    deps.runPrompt = async (input, { targetTabId }) => {
      const tab = tabs.get(targetTabId)!;
      await input.vibeChild.verifyBeforeSend({ ...proof(input, tab.cli), nativeSessionId });
      tab.sessionId = nativeSessionId;
      sent.push(input.modelPrompt);
      input.vibeChild.onStarted();
      started.resolve();
      await stopped.promise;
    };
    deps.stopTab = tab => { stops.push(tab); stopped.resolve(); };
    const releaseTab = deps.releaseTab;
    const releaseRequests: typeof releases = [];
    let closeReleaseConfirmed = false;
    deps.releaseTab = async (tab, options) => {
      releaseRequests.push({ tab, ...options });
      if (options.keepTab && failedStage === "尝试退出") throw new Error("尝试退出未确认");
      if (!options.keepTab && !closeReleaseConfirmed) {
        throw new Error("关闭标签的资源释放未确认");
      }
      await releaseTab(tab, options);
    };
    const closeCalls: Parameters<typeof executor.closeChild>[] = [];
    const closeFailures: unknown[] = [];
    const runtime = new VibeDelegationRuntime({
      ...executor,
      async closeChild(...args) {
        closeCalls.push(args);
        try {
          await executor.closeChild(...args);
        } catch (error) {
          closeFailures.push(error);
          throw error;
        }
      },
      listClis: async () => [], getOptions: async () => undefined,
      validate: async () => ({ ok: true, value: run }),
      isCurrent: () => true, publish: () => {},
    });
    const turn = runtime.open({
      tabId: "parent", userMessageId: "close-owner", parentCli: "dsh",
      workspaceKey: run.workspaceKey, originalPrompt: scope.scope,
    }, scope);
    const [receipt] = await runtime.process(turn, [{ callId: "run", tool: "vibe_run", input: request }]);
    assert.equal(receipt.error, undefined);
    await started.promise;
    const task = runtime.state(turn.tabId, turn.turnId)?.tasks[0];
    assert.ok(task?.childTabId && task.status === "running");
    const { taskId, childTabId } = task;
    const tab = tabs.get(childTabId);
    assert.ok(tab);
    const submitClose = (callId: string) => runtime.process(turn, [{
      callId, tool: "vibe_control", input: { taskId, action: "close" },
    }]);

    const first = await submitClose("first-close");
    const rejected = { ok: false, taskId, action: "close", code: "CONTROL_UNAVAILABLE" };
    assert.deepEqual(first, [{ callId: "first-close", tool: "vibe_control", result: rejected }]);
    assert.deepEqual(await submitClose("first-close"), first);
    assert.equal(closeCalls.length, 1);
    assert.deepEqual((await submitClose("second-close"))[0]?.result, rejected);
    assert.deepEqual(closeCalls, [[turn, taskId, childTabId], [turn, taskId, childTabId]]);
    assert.ok(closeCalls.every(([owner]) => owner === turn));
    assert.equal(closeFailures.length, 2);
    for (const error of closeFailures) {
      assert.ok(error instanceof Error && "code" in error && error.code === "CHILD_RELEASE_FAILED");
    }
    assert.equal(tabs.get(childTabId), tab);
    assert.equal(tab.sessionId, nativeSessionId);
    assert.ok(runtime.availableControls(turn, taskId).includes("close"));
    assert.equal(runtime.state(turn.tabId, turn.turnId)?.tasks[0].tabClosed, undefined);
    const [settled] = await runtime.remainingResults(turn);
    assert.equal(settled.taskId, taskId);
    assert.equal(settled.status, "cancelled");

    const drain = { tab, keepTab: true, stopped: true };
    const releaseForClose = { tab, keepTab: false, stopped: false };
    if (failedStage === "关闭标签") {
      assert.deepEqual(releaseRequests, [drain, releaseForClose, releaseForClose]);
      closeReleaseConfirmed = true;
      assert.deepEqual((await submitClose("confirmed-close"))[0]?.result, {
        ok: true, taskId, action: "close", status: "accepted",
      });
      assert.equal(closeCalls.length, 3);
      assert.deepEqual(releaseRequests, [drain, releaseForClose, releaseForClose, releaseForClose]);
      assert.equal(tabs.has(childTabId), false);
      assert.equal(runtime.state(turn.tabId, turn.turnId)?.tasks[0].tabClosed, true);
      assert.equal(releases.filter(release => !release.keepTab).length, 1);
    } else {
      assert.deepEqual(releaseRequests, [drain]);
      assert.deepEqual(releases, []);
    }
    assert.deepEqual(await submitClose("first-close"), first);
    assert.deepEqual(await runtime.remainingResults(turn), []);
    assert.deepEqual(stops, [tab]);
    assert.deepEqual(sent, [request.prompt]);
  });
}

test("运行时通过可信任务绑定续派，结果仅交给所属父消息一次", async () => {
  const { deps, executor, tabs } = fixture();
  const states: VibeTurnState[] = [];
  let count = 0;
  deps.runPrompt = async (input, { targetTabId }) => {
    const tab = tabs.get(targetTabId)!;
    const sessionId = `restricted-${++count}`;
    const content = count === 1 ? "初始回复" : "补充后的回复";
    await input.vibeChild.verifyBeforeSend({ ...proof(input, tab.cli), nativeSessionId: sessionId });
    input.vibeChild.onStarted();
    tab.sessionId = sessionId;
    input.onVibeFinal?.({ status: "end", sessionId, content });
  };
  const runtime = new VibeDelegationRuntime({
    ...executor,
    listClis: async () => [], getOptions: async () => undefined,
    validate: async () => ({ ok: true, value: run }),
    isCurrent: () => true, publish: state => { states.push(state); },
  });
  const parent = {
    tabId: "parent", userMessageId: "owned-user-message", parentCli: "dsh" as const,
    workspaceKey: run.workspaceKey, originalPrompt: scope.scope,
  };
  const turn = runtime.open(parent, scope);
  const other = runtime.open({ ...parent, tabId: "other", userMessageId: "unrelated-user-message" }, scope);
  const [receipt] = await runtime.process(turn, [{ callId: "run", tool: "vibe_run", input: { ...request, cli: "dsh" } }]);
  assert.equal(receipt.error, undefined);
  const [initial] = await runtime.remainingResults(turn);
  const action = { taskId: initial.taskId, action: "reprompt" as const, prompt: "在原任务上补查" };
  assert.equal((await runtime.controlTask(other, action)).ok, false);
  assert.equal((await runtime.controlTask(turn, action)).ok, true);
  const [continued] = await runtime.remainingResults(turn);
  assert.equal(continued.taskId, initial.taskId);
  assert.equal(continued.childTabId, initial.childTabId);
  assert.equal(continued.sessionId, "restricted-2");
  assert.equal(continued.summary, "补充后的回复");
  assert.deepEqual(await runtime.remainingResults(turn), []);
  assert.deepEqual(await runtime.remainingResults(other), []);
  assert.equal(states.at(-1)?.userMessageId, parent.userMessageId);
});

test("closing a preparation tab preserves the send refusal unless the tab was closed independently", async t => {
  for (const closeDuringPreparation of [false, true]) {
    await t.test(closeDuringPreparation ? "independent close cancels" : "executor discard preserves failure", async () => {
      const { deps, executor, tabs, releases, stops } = fixture();
      const states: VibeTurnState[] = [];
      const prepared = deferred();
      const failPreparation = deferred();
      let preparedTabId: string | undefined;
      const runtime = new VibeDelegationRuntime({
        ...executor,
        listClis: async () => [], getOptions: async () => undefined,
        validate: async () => ({ ok: true, value: run }),
        isCurrent: () => true,
        publish: state => states.push(state),
      });
      const releaseTab = deps.releaseTab;
      deps.releaseTab = async (tab, options) => {
        await releaseTab(tab, options);
        if (!options.keepTab) runtime.close(tab.id);
      };
      deps.runPrompt = async (_input, { targetTabId, signal }) => {
        preparedTabId = targetTabId;
        prepared.resolve();
        await failPreparation.promise;
        assert.equal(signal.aborted, closeDuringPreparation);
        throw Object.assign(new Error("原生准备阶段拒绝发送"), { code: "PERMISSION_UNAVAILABLE" });
      };
      const turn = runtime.open({
        tabId: "parent", userMessageId: "original-message", parentCli: "dsh",
        workspaceKey: run.workspaceKey, originalPrompt: scope.scope,
      }, scope);
      const [receipt] = await runtime.process(turn, [{ callId: "run", tool: "vibe_run", input: request }]);
      assert.equal(receipt.error, undefined);
      await prepared.promise;
      assert.ok(preparedTabId);
      assert.ok(tabs.has(preparedTabId));
      if (closeDuringPreparation) runtime.close(preparedTabId);
      failPreparation.resolve();

      const [result] = await runtime.remainingResults(turn);
      assert.equal(result.status, closeDuringPreparation ? "cancelled" : "failed");
      assert.equal(result.error?.code, closeDuringPreparation ? undefined : "PERMISSION_UNAVAILABLE");
      assert.equal(result.startedAt, undefined);
      assert.equal(result.sessionId, undefined);
      if (!closeDuringPreparation) assert.equal(result.childTabId, undefined);
      assert.equal(tabs.size, 0);
      assert.deepEqual(releases.map(({ keepTab, stopped }) => ({ keepTab, stopped })),
        [{ keepTab: false, stopped: closeDuringPreparation }]);
      assert.equal(stops.length, closeDuringPreparation ? 1 : 0);
      assert.deepEqual([...new Set(states.flatMap(state => state.tasks.map(task => task.status)))],
        closeDuringPreparation ? ["queued", "stopping", "cancelled"] : ["queued", "failed"]);
      assert.equal(states.at(-1)?.userMessageId, "original-message");
    });
  }
});

test("a write child is bound to the exact parent and cannot send after its permission shrinks during verification", async () => {
  const child = fixture();
  const { deps, executor, childInput, tabs, releases, sent, started } = child;
  const source = resolve(workspace, "src");
  const reduced = resolve(source, "test");
  const turn: VibeTurn = {
    tabId: "parent", turnId: "write-turn", workspaceKey: run.workspaceKey, parentCli: "codex",
    originalPrompt: "限定范围修改", signal: childInput.signal,
  };
  let allowedRoot = source;
  deps.getParentBoundary = parent => parent === turn ? { kind: "workspace-write", writableRoots: [allowedRoot] } : undefined;
  deps.getTargetBoundary = ({ ceiling, taskWriteRoots }) => {
    child.setTargetWriteRoots(taskWriteRoots);
    return ceiling.kind === "workspace-write" ? ceiling : undefined;
  };
  const childInputWithWrite = {
    ...childInput,
    request: { ...childInput.request, writeFiles: ["src/file.ts"], conflictGroup: "shared" },
    siblingWriteConflict: true,
    scope: { ...scope, permission: "write" as const, taskWriteRoots: [source] },
  };
  await assert.rejects(executor.prepareChild("codex").run(childInputWithWrite), { code: "NOT_AUTHORIZED" });
  assert.equal(tabs.size, 0);

  const ordinaryRun = deps.runPrompt;
  deps.runPrompt = async (input, options) => {
    assert.deepEqual(input.vibeChild.boundary, { kind: "workspace-write", writableRoots: [source] });
    assert.deepEqual(input.vibeChild.writeScope, { writeFiles: ["src/file.ts"], conflictGroup: "shared" });
    assert.equal(input.vibeChild.siblingWriteConflict, true);
    await ordinaryRun(input, options);
  };
  const entered = deferred();
  const finishVerification = deferred();
  const invocation = executor.prepareChild("codex", turn).run({
    ...childInputWithWrite,
    verifyBeforeSend: async () => {
      entered.resolve();
      await finishVerification.promise;
    },
  });
  await Promise.race([entered.promise, invocation]);
  assert.deepEqual(child.targetWriteRoots, [source]);
  allowedRoot = reduced;
  finishVerification.resolve();
  await assert.rejects(invocation, { code: "PERMISSION_UNAVAILABLE" });
  assert.deepEqual(sent, []);
  assert.deepEqual(started, []);
  assert.equal(tabs.size, 0);
  assert.equal(releases[0].keepTab, false);
});

test("structured native policy errors are reported without exposing raw diagnostics", async () => {
  const { deps, executor, childInput } = fixture();
  deps.runPrompt = async () => {
    throw Object.assign(new Error("raw diagnostic"), { code: "PERMISSION_UNAVAILABLE" });
  };
  await assert.rejects(executor.prepareChild("codex").run(childInput), {
    code: "PERMISSION_UNAVAILABLE", message: "目标 CLI 当前无法强制执行本次委派所需的读写权限。",
  });
});

test("all registered CLI targets use separate empty Vibe tabs, including same CLI and explicit off", async () => {
  const { deps, executor, childInput, tabs, releases, sent, started, questions, stops } = fixture();
  const parent: Tab = { id: "parent", cli: "codex", sessionId: "parent-native", sessionIdByCli: { codex: "parent-native" } };
  tabs.set(parent.id, parent);
  const ordinaryRun = deps.runPrompt;
  deps.runPrompt = async (input, options) => {
    const tab = tabs.get(options.targetTabId)!;
    assert.equal(tab.sessionId, null);
    assert.equal(options.performanceMode, "vibe");
    assert.equal(input.displayPrompt, request.prompt);
    assert.equal(input.modelPrompt, request.prompt);
    assert.equal(input.model, request.model);
    assert.equal(input.thinkingModeOverride, "off");
    assert.deepEqual(input.executionProfile, {
      configId: run.configId, model: request.model, thinkingMode: "off",
      ...(tab.cli === "opencode" ? { openCodeVariant: "off" } : {}),
    });
    assert.equal(input.loopTaskId, undefined);
    assert.equal(input.taskRole, undefined);
    assert.equal(input.vibeChild.requiresSessionVerification, true);
    assert.equal(tabs.get(parent.id), parent);
    await ordinaryRun(input, options);
  };
  const turn: VibeTurn = {
    tabId: parent.id, turnId: "parent-turn", parentCli: parent.cli, workspaceKey: run.workspaceKey,
    originalPrompt: "复核边界", signal: childInput.signal,
  };
  const children = CLI_LIST.map(cli => ({ cli, child: executor.prepareChild(cli, turn) }));
  assert.equal(tabs.size, 1);
  await Promise.all(children.map(async ({ cli, child }) => {
    const final = await child.run({ ...childInput, request: { ...request, cli } });
    assert.deepEqual(final, { status: "end", sessionId: `native-${child.tabId}`, content: "已完成" });
  }));
  assert.equal(new Set([...tabs.values()].map(tab => tab.sessionId)).size, CLI_LIST.length + 1);
  assert.deepEqual(sent, CLI_LIST.map(() => request.prompt));
  assert.equal(started.length, CLI_LIST.length);
  assert.equal(releases.length, CLI_LIST.length);
  assert.ok(releases.every(release => release.keepTab && !release.stopped));
  assert.equal(stops.length, 0);
  assert.equal(questions.filter(value => value === "需要一个选择").length, CLI_LIST.length);
  assert.equal(questions.filter(value => value === undefined).length, CLI_LIST.length);
});

test("Pi rechecks the restricted native session, selection and live parent before sending", async t => {
  for (const [label, code] of [
    ["matching proof", undefined],
    ["missing boundary", "PERMISSION_UNAVAILABLE"],
    ["lost target boundary", "PERMISSION_UNAVAILABLE"],
    ["wrong session", "STALE_OPTIONS"],
    ["unverified native session", "STALE_OPTIONS"],
    ["stale profile revision", "STALE_OPTIONS"],
    ["unapplied thinking", "INVALID_OPTION"],
    ["revoked parent", "NOT_AUTHORIZED"],
  ] as const) {
    await t.test(label, async () => {
      const { deps, executor, tabs, childInput, started, releases } = fixture();
      const parent = new AbortController();
      const turn: VibeTurn = {
        tabId: "parent", turnId: "dsh-to-pi", parentCli: "dsh", workspaceKey: run.workspaceKey,
        originalPrompt: "只读复核", signal: parent.signal,
      };
      const child = executor.prepareChild("pi", turn);
      let delivered = 0;
      deps.runPrompt = async (input, { targetTabId }) => {
        const tab = tabs.get(targetTabId)!;
        assert.equal(tab.sessionId, null);
        assert.equal(input.thinkingModeOverride, "ultra");
        tab.sessionId = "new-native-pi";
        const actual = {
          ...proof(input, "pi"),
          nativeSessionId: label === "wrong session" ? "another-native-pi" : tab.sessionId,
          sessionVerified: label !== "unverified native session",
          ...(label === "unapplied thinking" ? { thinkingMode: "high" } : {}),
        };
        if (label === "missing boundary") Reflect.deleteProperty(actual, "boundary");
        await input.vibeChild.verifyBeforeSend(actual);
        input.vibeChild.onStarted();
        delivered++;
        input.onVibeFinal?.({ status: "end", sessionId: tab.sessionId, content: "只读完成" });
      };
      const result = child.run({
        ...childInput,
        run: { ...run, thinkingMode: "ultra" },
        request: { ...request, cli: "pi", thinkingMode: "ultra" },
        verifyBeforeSend: async () => {
          if (label === "revoked parent") parent.abort();
          if (label === "lost target boundary") deps.getTargetBoundary = () => undefined;
          if (label === "stale profile revision") throw Object.assign(new Error("配置已变化"), { code });
        },
      });
      if (code) {
        await assert.rejects(result, { code });
        assert.equal(tabs.size, 0);
      } else {
        assert.deepEqual(await result, { status: "end", sessionId: "new-native-pi", content: "只读完成" });
      }
      assert.equal(delivered, code ? 0 : 1);
      assert.equal(started.length, delivered);
      assert.equal(releases[0].keepTab, !code);
    });
  }
});

test("fixed profile defaults are left to the target, with no synthetic thinking override", async () => {
  const { deps, executor, childInput } = fixture();
  const ordinaryRun = deps.runPrompt;
  deps.runPrompt = async (input, options) => {
    assert.equal(input.model, undefined);
    assert.equal(input.thinkingModeOverride, undefined);
    assert.deepEqual(input.executionProfile, { configId: run.configId, model: null });
    await ordinaryRun(input, options);
  };
  const result = await executor.prepareChild("codex").run({
    ...childInput,
    run: { ...run, model: null, thinkingMode: null },
    request: { ...request, model: undefined, thinkingMode: undefined },
  });
  assert.equal(result?.status, "end");
});

test("checks fail closed for absent enforcement, workspace changes, and writes outside the parent ceiling", () => {
  const { deps, executor, childInput } = fixture();
  const turn: VibeTurn = {
    tabId: "parent", turnId: "turn", workspaceKey: run.workspaceKey, parentCli: "codex",
    originalPrompt: "复核边界", signal: childInput.signal,
  };
  const write: VibeGrant = {
    ...scope,
    permission: "write",
    taskWriteRoots: [resolve(workspace, "src")],
  };
  const check = () => executor.checkPermission("codex", turn, write, run)?.code;
  assert.equal(check(), undefined);
  let parent: VibeWriteBoundary = { kind: "read-only" };
  deps.getParentBoundary = () => parent;
  assert.equal(check(), "NOT_AUTHORIZED");
  parent = { kind: "workspace-write", writableRoots: [resolve(workspace, "src")] };
  assert.equal(check(), undefined);
  deps.getTargetBoundary = () => ({ kind: "workspace-write", writableRoots: [resolve(workspace, "src2")] });
  assert.equal(check(), "NOT_AUTHORIZED");
  deps.getTargetBoundary = () => ({ kind: "workspace-write", writableRoots: [resolve(workspace, "src", "test")] });
  assert.equal(check(), undefined);
  deps.getTargetBoundary = () => ({ kind: "workspace-write", writableRoots: [`${workspace}-other`] });
  assert.equal(check(), "PERMISSION_UNAVAILABLE");
  deps.getTargetBoundary = () => undefined;
  assert.equal(check(), "PERMISSION_UNAVAILABLE");
  deps.getWorkspaceKey = () => "other";
  assert.equal(check(), "STALE_OPTIONS");
});

test("only sends after current revision and equivalent native execution have been proven", async t => {
  for (const [label, change, code] of [
    ["no receipt", () => undefined, "STALE_OPTIONS"],
    ["unconfirmed native selection", (actual: VibeChildSendBinding) => ({ ...actual, sessionVerified: false }), "STALE_OPTIONS"],
    ["wrong active profile", (actual: VibeChildSendBinding) => ({ ...actual, configId: "other-profile" }), "STALE_OPTIONS"],
    ["downgraded thinking", (actual: VibeChildSendBinding) => ({ ...actual, thinkingMode: "medium" }), "INVALID_OPTION"],
    ["different model", (actual: VibeChildSendBinding) => ({ ...actual, model: "other-model" }), "INVALID_OPTION"],
    ["broader write access", (actual: VibeChildSendBinding) => ({
      ...actual, boundary: { kind: "workspace-write", writableRoots: [workspace] } as const,
    }), "PERMISSION_UNAVAILABLE"],
  ] as const) {
    await t.test(label, async () => {
      const { deps, executor, childInput, releases, tabs, started } = fixture();
      deps.runPrompt = async (input) => {
        await input.vibeChild.verifyBeforeSend(change(proof(input, "codex")));
        assert.fail("不应发送委派提示词");
      };
      await assert.rejects(executor.prepareChild("codex").run(childInput), { code });
      assert.equal(tabs.size, 0);
      assert.equal(started.length, 0);
      assert.equal(releases[0].keepTab, false);
    });
  }
  const { executor, childInput, tabs } = fixture();
  await assert.rejects(executor.prepareChild("codex").run({
    ...childInput, verifyBeforeSend: async () => { throw Object.assign(new Error("选项已过期"), { code: "STALE_OPTIONS" }); },
  }), { code: "STALE_OPTIONS" });
  assert.equal(tabs.size, 0);
});

test("revocation or a deferred permission denial during send verification prevents delivery and startup", async t => {
  for (const revoked of [true, false]) {
    await t.test(revoked ? "revoked while awaiting verification" : "async permission denial", async () => {
      const { executor, childInput, tabs, releases, sent, started, stops } = fixture();
      const entered = deferred();
      const finishVerification = deferred();
      const abort = new AbortController();
      const invocation = executor.prepareChild("codex").run({
        ...childInput,
        signal: abort.signal,
        verifyBeforeSend: async () => {
          entered.resolve();
          await finishVerification.promise;
          if (!revoked) throw Object.assign(new Error("权限复核拒绝"), { code: "PERMISSION_UNAVAILABLE" });
        },
      });
      await Promise.race([entered.promise, invocation]);
      assert.equal(tabs.size, 1);
      assert.deepEqual(sent, []);
      assert.deepEqual(started, []);
      if (revoked) abort.abort();
      finishVerification.resolve();
      await assert.rejects(invocation, { code: revoked ? "NOT_AUTHORIZED" : "PERMISSION_UNAVAILABLE" });
      assert.deepEqual(sent, []);
      assert.deepEqual(started, []);
      assert.equal(tabs.size, 0);
      assert.equal(stops.length, revoked ? 1 : 0);
      assert.deepEqual(releases.map(({ stopped, keepTab }) => ({ stopped, keepTab })), [{ stopped: revoked, keepTab: false }]);
    });
  }
});

test("defaults are verified by the prepared native session without applying omitted overrides", async t => {
  for (const [label, field] of [
    ["model", "model"], ["thinking", "thinkingMode"],
  ] as const) {
    await t.test(label, async () => {
      const { deps, executor, childInput, releases, tabs } = fixture();
      deps.runPrompt = async input => {
        await input.vibeChild.verifyBeforeSend({
          ...proof(input, "codex"),
          [field]: "unreported-default",
        });
        input.vibeChild.onStarted();
      };
      const defaultRun = { ...run, model: null, thinkingMode: null };
      await executor.prepareChild("codex").run({
        ...childInput,
        run: defaultRun,
        request: { ...request, model: undefined, thinkingMode: undefined },
      });
      assert.equal(tabs.size, 1);
      assert.equal(releases[0].keepTab, true);
    });
  }
});

test("cancellation during native preparation blocks prompt delivery and releases the temporary tab", async () => {
  const { deps, executor, childInput, tabs, stops, releases } = fixture();
  const preparing = deferred();
  const dropPreparation = deferred();
  const abort = new AbortController();
  const child = executor.prepareChild("codex");
  deps.runPrompt = async (input, options) => {
    preparing.resolve();
    await dropPreparation.promise;
    assert.ok(options.signal.aborted);
    await assert.rejects(input.vibeChild.verifyBeforeSend(proof(input, "codex")), { code: "NOT_AUTHORIZED" });
  };
  const invocation = child.run({ ...childInput, signal: abort.signal });
  await preparing.promise;
  abort.abort();
  executor.stopChild(child.tabId);
  assert.equal(releases.length, 0);
  dropPreparation.resolve();
  assert.equal((await invocation)?.status, "stopped");
  assert.equal(stops.length, 1);
  assert.equal(tabs.size, 0);
  assert.deepEqual(releases.map(({ stopped, keepTab }) => ({ stopped, keepTab })), [{ stopped: true, keepTab: false }]);
});

test("the final native-send check cannot pass twice when concurrent adapter callbacks race", async () => {
  const { deps, executor, childInput, releases, tabs } = fixture();
  const entered = deferred();
  const finishValidation = deferred();
  let passes = 0;
  deps.runPrompt = async input => {
    const actual = proof(input, "codex");
    const checks = [
      input.vibeChild.verifyBeforeSend(actual),
      input.vibeChild.verifyBeforeSend(actual),
    ];
    await entered.promise;
    finishValidation.resolve();
    const results = await Promise.allSettled(checks);
    passes = results.filter(result => result.status === "fulfilled").length;
    assert.equal(results.filter(result => result.status === "rejected").length, 1);
    input.vibeChild.onStarted();
  };
  const child = executor.prepareChild("codex");
  const invocation = child.run({
    ...childInput,
    verifyBeforeSend: async () => {
      entered.resolve();
      await finishValidation.promise;
    },
  });
  await invocation;
  assert.equal(passes, 1);
  assert.equal(tabs.size, 1);
  assert.equal(releases[0].keepTab, true);
});

test("grant rechecks can repeat without consuming the one-time native send check", async () => {
  const { deps, executor, childInput, tabs, releases } = fixture();
  let grantRechecks = 0;
  let sendChecks = 0;
  deps.runPrompt = async (input, options) => {
    await input.vibeChild.recheckGrant();
    await input.vibeChild.recheckGrant();
    await input.vibeChild.verifyBeforeSend(proof(input, "codex"));
    sendChecks += 1;
    await assert.rejects(input.vibeChild.verifyBeforeSend(proof(input, "codex")), { code: "DUPLICATE_CHILD_SEND" });
    input.vibeChild.onStarted();
    const tab = tabs.get(options.targetTabId)!;
    tab.sessionId = `native-${options.targetTabId}`;
    input.onVibeFinal?.({ status: "end", sessionId: tab.sessionId, content: "完成" });
  };
  const result = await executor.prepareChild("codex").run({
    ...childInput,
    recheckGrant: async () => { grantRechecks += 1; },
  });
  assert.equal(grantRechecks, 2);
  assert.equal(sendChecks, 1);
  assert.equal(result?.status, "end");
  assert.equal(tabs.size, 1);
  assert.equal(releases[0].keepTab, true);
});

test("stop during an active run awaits both native invocation and release; the tab remains available", async () => {
  const { deps, executor, childInput, tabs, stops, releases } = fixture();
  const running = deferred();
  const nativeDone = deferred();
  const releaseEntered = deferred();
  const releaseDone = deferred();
  const nativeRelease = deps.releaseTab;
  const child = executor.prepareChild("codex");
  deps.runPrompt = async (input: VibeChildPromptInput, options: Options) => {
    await input.vibeChild.verifyBeforeSend(proof(input, "codex"));
    input.vibeChild.onStarted();
    tabs.get(options.targetTabId)!.sessionId = "child-native";
    running.resolve();
    await nativeDone.promise;
    assert.ok(options.isAborted());
    input.onVibeFinal?.({ status: "end", sessionId: "child-native", content: "迟到结果" });
  };
  deps.releaseTab = async (tab, options) => {
    releaseEntered.resolve();
    await releaseDone.promise;
    await nativeRelease(tab, options);
  };
  let settled = false;
  const invocation = child.run(childInput).finally(() => { settled = true; });
  await running.promise;
  executor.stopChild(child.tabId);
  await Promise.resolve();
  assert.equal(stops.length, 1);
  assert.equal(settled, false);
  nativeDone.resolve();
  await releaseEntered.promise;
  assert.equal(settled, false);
  releaseDone.resolve();
  assert.deepEqual(await invocation, { status: "stopped", sessionId: "child-native" });
  assert.equal(tabs.has(child.tabId), true);
  assert.equal(releases[0].keepTab, true);
  executor.stopChild(child.tabId);
  assert.equal(stops.length, 1);
});

test("never accepts a success for another session, and consumes each prepared target once", async () => {
  const { deps, executor, childInput, releases } = fixture();
  const child = executor.prepareChild("codex");
  deps.runPrompt = async (input) => {
    await input.vibeChild.verifyBeforeSend(proof(input, "codex"));
    input.vibeChild.onStarted();
    const stale: VibeFinal = { status: "end", sessionId: "parent-native", content: "错误归属" };
    input.onVibeFinal?.(stale);
  };
  await assert.rejects(child.run(childInput), { code: "INVALID_CHILD_TARGET" });
  assert.equal(releases[0].keepTab, true);
  await assert.rejects(child.run(childInput), { code: "INVALID_CHILD_TARGET" });
});

test("checks the completed result against the native Claude session binding as well as its Tab", async () => {
  const { deps, executor, childInput, tabs, releases } = fixture();
  deps.runPrompt = async (input, options) => {
    await input.vibeChild.verifyBeforeSend({ ...proof(input, "claude"), nativeSessionId: "prepared-native" });
    input.vibeChild.onStarted();
    tabs.get(options.targetTabId)!.sessionId = "prepared-native";
    input.onVibeFinal?.({ status: "end", sessionId: "different-native", content: "不应回传" });
  };
  const error = await executor.prepareChild("claude").run({ ...childInput, request: { ...request, cli: "claude" } })
    .then(() => undefined, reason => reason as Error & { code?: string });
  assert.equal(error?.code, "INVALID_CHILD_TARGET");
  assert.equal(releases[0].keepTab, true);
});
