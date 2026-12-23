import test = require("node:test");
import assert = require("node:assert/strict");
import fs = require("node:fs");
import path = require("node:path");
import vm = require("node:vm");
import ts = require("typescript");
import * as noticeHost from "../../extensionHost/loopOrphanNoticeReceiver";
import { resolveLoopTaskAtCreationBoundary } from "../../extensionHost/loopOrchestration";
import { createLoopOrphanNoticeDrainer, loopUnstartedSubtaskNotice } from "../../loopOrphanNotice";
import { settleAutoCompactAfterPrompt } from "../../loopMainAutoCompact";
import { createLoopMainQuestionQueue } from "../../loopMainQuestionQueue";
import { createLoopOrchestrationOwnershipTracker } from "../../loopOrchestrationOwnership";
import { createLoopModelSwitchResumeCoordinator } from "../../extensionHost/loopModelSwitchResume";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { TaskRunStatus } from "../../promptRunState";
import type { ChatMessage } from "../../webview/types";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function handoffFixture() {
  const source = fs.readFileSync(path.join(process.cwd(), "src/extension.ts"), "utf8");
  const ast = ts.createSourceFile("extension.ts", source, ts.ScriptTarget.Latest, true);
  const names = new Set([
    "wakeClassicTaskFromPersistence", "handOffClassicOrphanWakeAfterExit", "resolveOrphanNoticeMainTarget", "deliverLoopOrphanNotice",
    "runLoopPrompt", "runLoopPromptOrchestration", "runClassicLoopPromptWithOrphanWake", "reconcileUnownedLoopTask",
  ]);
  const snippets = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name && names.has(node.name.text))
    .map(node => node.getText(ast).replace("function runLoopPromptOrchestration(", "function runRecoveredOrchestration("));
  assert.equal(snippets.length, names.size);
  const task = {
    id: "parent", cli: "codex", workspaceKey: "workspace", sessionId: "original-session", status: "running",
    rootPrompt: "原目标", taskStoreFile: "fixture.json", createdAt: 1, subTasks: [],
  } as unknown as LoopTaskRecord;
  const target = { tabId: "main", cli: task.cli, sessionId: task.sessionId };
  const notice = loopUnstartedSubtaskNotice(task, "git", "dispatch-1");
  task.loopOrphanNotices = [notice];
  task.supplementalRequirements = [notice.text];
  const messages: ChatMessage[] = [];
  const liveMessages: ChatMessage[] = [];
  const prompts: string[] = [];
  const oldController = deferred();
  const recovery = deferred();
  const claims = createLoopOrchestrationOwnershipTracker();
  let listener = false;
  let owner = true;
  let busy = false;
  let signals = 0;
  let recoveryStarts = 0;
  let resumed = 0;
  let receipt: { id: string; status: TaskRunStatus; cli: string; sessionId: string | null | undefined } | undefined;
  let outcome: TaskRunStatus | null = "end";
  let currentInvocation: ReturnType<typeof deferred> | undefined;
  const promptPrepared = deferred();
  const context = vm.createContext({
    ...noticeHost,
    classicLoopOrphanWake: noticeHost.createClassicLoopOrphanWakeHandoff(),
    activeWorkspaceKey: task.workspaceKey,
    isExtensionDeactivating: false,
    classicRecoveryStarts: new Set<string>(),
    loopOrchestrationOwnership: claims,
    loopPlusHostOwnership: {
      owns: () => owner,
      hasForeignClaim: () => false,
      acquire: () => { owner = true; return true; },
      release: () => { owner = false; },
    },
    readLoopTaskRecord: () => task,
    isLoopTaskBlockedByMainAiFailureLimit: () => false,
    getActiveLoopSubtaskIds: () => task.activeSubtaskIds ?? [],
    resolveLoopMainPromptTarget: () => target,
    getConversationTabById: () => ({ id: target.tabId, cli: target.cli, sessionId: target.sessionId }),
    resolveConversationTabRunContext: () => ({ taskRole: "main", loopTaskId: task.id }),
    getLiveMessagesForTab: () => listener ? liveMessages : null,
    getLoopMessagesForTarget: () => messages,
    persistLoopMessagesForTarget: (_target: unknown, next: ChatMessage[]) => { messages.splice(0, messages.length, ...next); },
    sendPanelMessage: () => undefined,
    isTabRunActive: () => busy,
    promptRunHandoff: { isBusy: () => false },
    requireLoopOrchestrationHost: () => ({
      wakeClassicLoop: () => {
        context.wakeClassicTaskFromPersistence(task.id);
        if (listener) signals++;
        return listener;
      },
      observeClassicLoop: () => ({ revision: () => 0, dispose: () => undefined }),
    }),
    recoverLoopTaskStoreIdentityCatalog: () => undefined,
    applyLoopModelRoutingToPrompt: (input: unknown) => input,
    resolvePromptRunTarget: () => target,
    isRetiredDepartmentContinuation: () => false,
    isRetiredDepartmentTaskId: () => false,
    hasRetiredDepartmentIdentity: () => false,
    runEventDrivenLoopPrompt: async () => false,
    resolveLoopTaskSessionId: () => target.sessionId,
    isLoopTaskCompatibleWithTarget: () => true,
    isLoopTaskCompleted: (record: LoopTaskRecord) => record.status === "completed",
    hasCompleteLoopCompletionMessagesForTask: () => false,
    configApplyQueue: { waitForIdle: async () => { await recovery.promise; return true; } },
    resolveLoopTaskAtCreationBoundary,
    resolveLoopResumeRound: () => 2,
    buildLoopTaskResumedText: () => "恢复",
    buildLoopTaskNeedsReviewText: () => "待复核",
    buildLoopGroupChatMessageAction: () => ({}),
    appendSystemMessageForLoop: (_target: unknown, message: string) => { if (message === "恢复") resumed++; },
    openLoopGroupChatPanel: async () => undefined,
    postPanelState: async () => undefined,
    logError: (event: string) => { throw new Error(event); },
    t: (key: string) => key,
    getLatestLoopRoundRunRecord: () => receipt,
    runPrompt: async (_input: unknown, options: { prepareModelPrompt: () => Promise<string | null> }) => {
      const prompt = await options.prepareModelPrompt();
      if (prompt === null) return;
      promptPrepared.resolve();
      if (currentInvocation) await currentInvocation.promise;
      prompts.push(prompt);
      if (outcome) receipt = { id: String(prompts.length), status: outcome, cli: target.cli, sessionId: target.sessionId };
    },
    runClassicLoopMainDecision: async () => {
      await context.runClassicLoopPromptWithOrphanWake(
        { taskRole: "main", loopTaskId: task.id, loopRound: 2 },
        { prepareModelPrompt: async () => task.supplementalRequirements?.join("\n") ?? "" },
      );
      return { status: "needs-review", task };
    },
    updateLoopTaskRecord: () => { throw new Error("自动唤醒不应重写任务状态"); },
    runLoopPromptOrchestration: async (
      input: { displayPrompt: string },
      options: unknown,
      acquire: (taskId: string, target: unknown) => void,
    ) => {
      if (input.displayPrompt === "旧控制器") {
        acquire(task.id, target);
        listener = true;
        await oldController.promise;
        listener = false;
      } else {
        recoveryStarts++;
        await context.runRecoveredOrchestration(input, options, acquire);
      }
    },
  });
  const js = ts.transpileModule(snippets.join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInContext(js, context);
  return {
    task, messages, prompts, notice, recovery, context, recoveryStarts: () => recoveryStarts,
    flushLiveMessages: () => messages.splice(0, messages.length, ...liveMessages),
    signals: () => signals, resumed: () => resumed,
    setOutcome: (status: TaskRunStatus | null) => { outcome = status; },
    setBusy: (value: boolean) => { busy = value; },
    holdCurrentInvocation: () => {
      currentInvocation = deferred();
      return { prepared: promptPrepared.promise, finish: currentInvocation.resolve };
    },
    runOldController: () => context.runLoopPrompt({ displayPrompt: "旧控制器" }) as Promise<void>,
    endOldController: () => oldController.resolve(),
    wakeFromPersistence: () => context.wakeClassicTaskFromPersistence(task.id),
    deliver: () => context.deliverLoopOrphanNotice(task, notice) as Promise<boolean>,
    runInOldController: (prompt: string) => context.runClassicLoopPromptWithOrphanWake(
      { taskRole: "main", loopTaskId: task.id, loopRound: 2 }, { prepareModelPrompt: async () => prompt },
    ) as Promise<void>,
    reconcileWhileDelivering: () => {
      let delivery: Promise<boolean> | undefined;
      context.loopOrchestrationHost = {
        checkWaitingTasks: () => { delivery = context.deliverLoopOrphanNotice(task, notice); },
      };
      context.markLoopTaskStoppedAfterRuntimeEnded = () => { task.status = "stopped"; return task; };
      context.reconcileUnownedLoopTask(task, "tab-state");
      assert.ok(delivery);
      return delivery;
    },
  };
}

test("旧控制器收到通知后直接退出时，仍交接一次原任务恢复", async () => {
  const env = handoffFixture();
  const old = env.runOldController();
  const delivery = env.deliver();
  try {
    assert.equal(env.recoveryStarts(), 0, "旧主调用仍在收尾，不能并行启动");
    env.endOldController();
    await old;
    assert.equal(env.recoveryStarts(), 1, "已经发出的唤醒要交接给原任务恢复入口");
    assert.equal(env.prompts.length, 0, "仍在准备时没有主调用");
    env.recovery.resolve();
    assert.equal(await delivery, true);
    assert.deepEqual(env.prompts, [env.notice.text]);
  } finally {
    env.endOldController();
    env.recovery.resolve();
    await delivery;
  }
});

test("无监听器时，通用持久唤醒和通知投递共用一次主任务恢复", async () => {
  const env = handoffFixture();
  const delivery = env.deliver();
  try {
    assert.equal(env.recoveryStarts(), 1);
    assert.equal(env.messages.length, 1);
    const repeated = env.deliver();
    env.recovery.resolve();
    assert.deepEqual(await Promise.all([delivery, repeated]), [true, true]);
    assert.equal(env.recoveryStarts(), 1);
    assert.equal(env.messages.length, 1);
  } finally {
    env.recovery.resolve();
    await delivery;
  }
});

test("通用恢复启动的控制器退出时，把运行期间收到的通知交给下一次恢复", async () => {
  const env = handoffFixture();
  env.task.loopOrphanNotices = [];
  env.task.supplementalRequirements = [];
  const invocation = env.holdCurrentInvocation();
  env.recovery.resolve();
  env.wakeFromPersistence();
  await invocation.prepared;
  env.task.loopOrphanNotices = [env.notice];
  env.task.supplementalRequirements = [env.notice.text];
  const delivery = env.deliver();
  assert.equal(env.recoveryStarts(), 1);
  invocation.finish();
  assert.equal(await delivery, true);
  assert.equal(env.recoveryStarts(), 2);
  assert.deepEqual(env.prompts, ["", env.notice.text]);
});

test("在途主调用的旧提示未含通知，原控制器下一次调用处理后才确认", async () => {
  const env = handoffFixture();
  const old = env.runOldController();
  try {
    const delivery = env.deliver();
    assert.equal(env.signals(), 1);
    let delivered = false;
    void delivery.then(value => { delivered = value; });
    await env.runInOldController("旧提示");
    assert.equal(delivered, false);
    env.flushLiveMessages();
    assert.equal(env.messages.filter(message => message.id === env.notice.key).length, 1,
      "在途运行的旧消息数组再次持久化时仍保留通知");
    await env.runInOldController(env.notice.text);
    assert.equal(await delivery, true);
    assert.equal(await env.deliver(), true, "重试确认复用本宿主收到的真实调用回执");
    assert.equal(env.signals(), 1);
    assert.equal(env.recoveryStarts(), 0);
    assert.equal(env.messages.length, 1);
  } finally {
    env.endOldController();
    env.recovery.resolve();
    await old;
  }
});

test("在途主调用的已准备提示包含通知，继续等待原回执且不再发唤醒", async () => {
  const env = handoffFixture();
  const old = env.runOldController();
  const invocation = env.holdCurrentInvocation();
  const call = env.runInOldController(env.notice.text);
  try {
    await invocation.prepared;
    const delivery = env.deliver();
    assert.equal(env.signals(), 0);
    invocation.finish();
    await call;
    assert.equal(await delivery, true);
    assert.deepEqual(env.prompts, [env.notice.text]);
  } finally {
    invocation.finish();
    env.endOldController();
    env.recovery.resolve();
    await old;
  }
});

test("outbox 只在包含通知的主调用成功后写回 delivered", async () => {
  const env = handoffFixture();
  const old = env.runOldController();
  const committed = deferred();
  const drain = createLoopOrphanNoticeDrainer({
    read: () => env.task,
    eligible: task => task.status === "running",
    deliver: env.deliver,
    commit: (_task, patch) => { Object.assign(env.task, patch); committed.resolve(); return env.task; },
    onError: error => assert.fail(String(error)),
  });
  try {
    drain(env.task);
    drain(env.task);
    assert.equal(env.messages.length, 1);
    assert.equal(env.signals(), 1);
    await env.runInOldController("旧提示");
    assert.equal(env.task.loopOrphanNotices?.[0].delivered, undefined);
    await env.runInOldController(env.notice.text);
    await committed.promise;
    assert.equal(env.task.loopOrphanNotices?.[0].delivered, true);
    assert.equal(env.recoveryStarts(), 0);
  } finally {
    env.endOldController();
    env.recovery.resolve();
    await old;
  }
});

for (const status of ["stopped", "completed"] as const) {
  test(`配置等待中任务变为 ${status} 时不恢复，也不确认投递`, async () => {
    const env = handoffFixture();
    const delivery = env.deliver();
    env.task.status = status;
    if (status === "stopped") env.task.userStopSource = "ai-panel";
    env.recovery.resolve();
    assert.equal(await delivery, false);
    assert.equal(env.task.status, status);
    assert.equal(env.prompts.length, 0);
    assert.equal(env.resumed(), 0);
  });
}

test("旧控制器退出时原会话已变化，不把通知交给新会话", async () => {
  const env = handoffFixture();
  const old = env.runOldController();
  const delivery = env.deliver();
  env.task.sessionId = "different-session";
  env.endOldController();
  env.recovery.resolve();
  await old;
  assert.equal(await delivery, false);
  assert.equal(env.recoveryStarts(), 0);
});

test("主 Tab 忙时保留去重消息供重试，空闲但无成功回执时仍不确认", async () => {
  const env = handoffFixture();
  env.setBusy(true);
  assert.equal(await env.deliver(), false);
  assert.equal(env.recoveryStarts(), 0);
  env.setBusy(false);
  env.setOutcome(null);
  env.recovery.resolve();
  assert.equal(await env.deliver(), false);
  assert.equal(env.recoveryStarts(), 1);
  assert.equal(env.messages.length, 1);
});

test("压缩占用主 Tab 时持久唤醒留待巡检重试，空闲后原任务恰好恢复一次", async () => {
  const env = handoffFixture();
  const queue = createLoopMainQuestionQueue();
  const compactStarted = deferred();
  const finishCompact = deferred();
  const committed = deferred();
  const deliveryResults: boolean[] = [];
  const drain = createLoopOrphanNoticeDrainer({
    read: () => env.task,
    eligible: task => task.status === "running",
    deliver: async (task, notice) => {
      const delivered = await env.deliver();
      deliveryResults.push(delivered);
      return delivered;
    },
    commit: (_expected, patch) => {
      Object.assign(env.task, patch);
      committed.resolve();
      return env.task;
    },
    onError: error => assert.fail(String(error)),
  });

  const mainTurn = queue.runMain("main", async () => {
    await settleAutoCompactAfterPrompt({
      overlapLoopDispatch: true,
      canOverlap: () => true,
      run: async request => {
        assert.equal(request.allowActiveRun, true);
        compactStarted.resolve();
        await finishCompact.promise;
      },
      reserve: () => {
        env.setBusy(true);
        return { adoptStop: () => undefined, release: () => env.setBusy(false) };
      },
      enqueue: run => { void queue.runCompaction("main", signal => run(signal), undefined, env.task.id); },
    });
  });
  await mainTurn;
  await compactStarted.promise;

  // This drain invocation is the periodic checkWaitingTasks retry path.
  drain(env.task);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(deliveryResults, [false]);
  assert.equal(env.task.loopOrphanNotices?.[0].delivered, undefined);
  assert.equal(env.recoveryStarts(), 0);
  assert.equal(env.messages.filter(message => message.id === env.notice.key).length, 1);

  const flight = queue.getCompaction("main");
  assert.ok(flight);
  finishCompact.resolve();
  await flight.done;
  assert.deepEqual(deliveryResults, [false], "releasing compaction alone does not immediately retry the outbox");

  env.recovery.resolve();
  drain(env.task);
  await committed.promise;
  assert.deepEqual(deliveryResults, [false, true]);
  assert.equal(env.recoveryStarts(), 1);
  assert.deepEqual(env.prompts, [env.notice.text]);
  assert.equal(env.task.loopOrphanNotices?.[0].delivered, true);
  assert.equal(env.messages.filter(message => message.id === env.notice.key).length, 1);

  drain(env.task);
  assert.deepEqual(deliveryResults, [false, true], "a committed outbox item cannot start a duplicate controller");
  assert.equal(env.recoveryStarts(), 1);
});

test("面板核对同步触发巡检后，保留刚开始准备恢复的主任务", async () => {
  const env = handoffFixture();
  const delivery = env.reconcileWhileDelivering();
  assert.equal(env.task.status, "running");
  assert.equal(env.recoveryStarts(), 1);
  env.recovery.resolve();
  assert.equal(await delivery, true);
});

for (const size of [0, 1, 19]) {
  test(`经典 Loop 群聊恢复在取得跨窗口执行权、配置就绪且版本一致后才提交，开放成员数 ${size}`, async () => {
    const { task, context, recovery, resumed } = handoffFixture();
    const ids = Array.from({ length: size }, (_, i) => "worker-" + i);
    task.status = "stopped";
    task.userStopSource = "group-chat";
    task.updatedAt = 10;
    task.activeSubtaskIds = ids;
    task.subTasks = ids.map(id => ({ id, title: id, status: "blocked" }));
    task.subTasks.push({ id: "done", title: "已完成", status: "completed" });
    const resume = createLoopModelSwitchResumeCoordinator({
      readTask: () => task, updateTask: () => assert.fail("等待取得执行权"),
      resumeEventDrivenSubtasks: () => false, hasClassicController: () => false,
      waitForClassicIdle: async () => undefined, isSubtaskRunning: () => false,
      runClassicSubtask: async () => assert.fail("只能由主控制器启动"),
      onError: error => assert.fail(String(error)),
    });
    let allowed = false;
    let writes = 0;
    let starts = 0;
    const prepared = deferred();
    const launched: string[] = [];
    context.loopPlusHostOwnership.acquire = () => allowed;
    context.loopPlusHostOwnership.owns = () => allowed;
    context.getActiveConfigIdForCli = () => "original";
    context.isClassicLoopNeedsReviewRecoveryEligible = () => false;
    context.logInfo = () => undefined;
    context.errorToMessage = String;
    context.showErrorWithActions = (title: string, message: string) => assert.fail(title + message);
    context.configApplyQueue.waitForIdle = async () => {
      prepared.resolve();
      await recovery.promise;
      return true;
    };
    context.runLoopSubtasksBatchWithRetry = async ({ subtasks }: { subtasks: LoopTaskRecord["subTasks"] }) => {
      launched.push(...subtasks.map(member => member.id));
      return [];
    };
    context.updateLoopTaskRecord = (_: string, patch: Partial<LoopTaskRecord>, options: { expectedOrdinaryRun: LoopTaskRecord }) => {
      assert.equal(options.expectedOrdinaryRun.updatedAt, task.updatedAt);
      assert.equal(options.expectedOrdinaryRun.taskStoreFile, task.taskStoreFile);
      assert.equal(patch.status, "running");
      assert.deepEqual(Array.from(patch.activeSubtaskIds ?? []), ids);
      writes++;
      return Object.assign(task, patch);
    };
    const run = async () => {
      const batch = await resume.resume(task.id, () => assert.fail());
      assert.equal(typeof batch === "object", size > 0);
      try {
        await context.runLoopPrompt({ displayPrompt: "继续", loopContinuePrompt: "继续" }, {
          targetTabId: "main", resumeTaskId: task.id, resumeRequested: true, preserveLoopOrigin: true,
          ...(typeof batch === "object" ? { recoveredClassicBatch: batch } : { classicResumeSource: { ...task } }),
          onTaskStarted: () => { starts++; },
        });
      } finally { if (typeof batch === "object") batch.release(); }
    };
    await run();
    assert.equal(writes, 0);
    assert.equal(task.status, "stopped");
    allowed = true;
    const pending = run();
    await prepared.promise;
    assert.equal(writes, 0);
    task.updatedAt++;
    recovery.resolve();
    await pending;
    assert.equal(task.userStopSource, "group-chat");
    assert.equal(writes, 0);
    assert.equal(resumed(), 0);
    assert.equal(starts, 0);
    await run();
    assert.equal(writes, 1);
    assert.equal(resumed(), 1);
    assert.equal(starts, 1);
    assert.equal(task.status, "running");
    assert.equal(task.userStopSource, undefined);
    assert.deepEqual(launched, ids);
  });
}

test("无原配置的群聊续跑不能把原任务迁移到已切换的会话", async () => {
  const { task, context, resumed } = handoffFixture();
  task.status = "stopped";
  const original = { ...task };
  context.resolveLoopTaskSessionId = () => "different-session";
  context.isLoopTaskCompatibleWithTarget = () => false;
  context.bindLoopTaskToRuntimeTarget = () => assert.fail("旧请求不能迁移任务");
  context.logInfo = () => undefined;
  await context.runRecoveredOrchestration({ displayPrompt: "继续" }, {
    targetTabId: "main", resumeTaskId: task.id, resumeRequested: true, classicResumeSource: original,
  }, () => assert.fail("旧请求不能启动模型"));
  assert.deepEqual(task, original);
  assert.equal(resumed(), 0);
});
