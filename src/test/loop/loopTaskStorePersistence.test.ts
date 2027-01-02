import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawnSync } from "node:child_process";

// Set HOME before loading the store, including in cold-module restart checks.
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const testHome = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-loop-store-persistence-"));
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;
assert.equal(os.homedir(), testHome);
const storeModulePath = require.resolve("../../loopTaskStore");
type StoreModule = typeof import("../../loopTaskStore");
type LoopTaskRecord = import("../../loopTaskStore").LoopTaskRecord;
const store = require(storeModulePath) as StoreModule;
assert.ok(store.getLoopCommunicationPaths("probe").dir.startsWith(testHome + path.sep));

test.after(() => {
  try {
    assert.equal(path.dirname(testHome), path.resolve(os.tmpdir()));
    assert.ok(path.basename(testHome).startsWith("sinitek-loop-store-persistence-"));
    fs.rmSync(testHome, { recursive: true, force: true });
    assert.equal(fs.existsSync(testHome), false);
  } finally {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
  }
});

test.beforeEach(() => fs.rmSync(path.join(testHome, ".sinitek_cli", "loop-task-identities"), { recursive: true, force: true }));
test("repair handoff reuses matching report content and distinguishes events", () => {
  const first = store.ensureLoopPlusReviewReport("handoff", "first", "第一次验收");
  assert.equal(store.ensureLoopPlusReviewReport("handoff", "first", "第一次验收"), first);
  const revised = store.ensureLoopPlusReviewReport("handoff", "first", "正式复核");
  const next = store.ensureLoopPlusReviewReport("handoff", "second", "正式复核");
  assert.equal(new Set([first, revised, next]).size, 3);
  assert.equal(fs.readFileSync(first, "utf8"), "第一次验收");
  assert.equal(fs.readFileSync(revised, "utf8"), "正式复核");
  assert.equal(fs.readFileSync(next, "utf8"), "正式复核");
});

let sequence = 0;
function createTask(): LoopTaskRecord {
  const id = `persistence-${++sequence}`;
  const now = Date.now();
  const communication = store.getLoopCommunicationPaths(id);
  return {
    id, cli: "codex", workspaceKey: id, sessionId: null,
    taskStoreFile: store.buildLoopTaskStoreFile("codex", id, null, id),
    rootPrompt: "Persist a Loop task.", worktreeEnabled: true, status: "running",
    createdAt: now, updatedAt: now, maxRounds: 5, currentRound: 0,
    communicationDir: communication.dir, mainCommunicationFile: communication.mainFile,
    activeSubtaskId: null, activeSubtaskIds: [], subTasks: [], rounds: [],
    supplementalRequirements: [], completionRoundSummaries: [], completionRequirementCoverage: [],
  };
}

test("Loop task worktree preference survives task-store persistence", () => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  assert.equal(store.readLoopTaskStore(task.taskStoreFile).tasks[0].worktreeEnabled, true);
});

function coldStore(): StoreModule {
  delete require.cache[storeModulePath];
  return require(storeModulePath) as StoreModule;
}

test("cold identity recovery scans real task stores strictly and keeps unreadable catalogs closed", () => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const catalogModule = require("../../loopTaskIdentityCatalog") as typeof import("../../loopTaskIdentityCatalog");
  const registeredRoot = path.join(testHome, ".sinitek_cli", "registered-empty-source");
  fs.mkdirSync(registeredRoot, { recursive: true });
  catalogModule.initializeLoopTaskIdentityCatalog(registeredRoot, () => new Map([[task.taskStoreFile, [task]]]));
  const catalogFile = path.join(testHome, ".sinitek_cli", "loop-task-identities", "catalog.json");
  const catalog = JSON.parse(fs.readFileSync(catalogFile, "utf8"));
  catalog.ready = false;
  fs.writeFileSync(catalogFile, JSON.stringify(catalog));
  assert.equal(store.recoverLoopTaskStoreIdentityCatalog(), true);
  assert.deepEqual(catalogModule.locateLoopTaskIdentity(task.id), {
    available: true, files: [task.taskStoreFile],
  });

  catalog.ready = false;
  fs.writeFileSync(catalogFile, JSON.stringify(catalog));
  fs.writeFileSync(task.taskStoreFile, "broken task data");
  assert.throws(() => store.recoverLoopTaskStoreIdentityCatalog());
  assert.equal(JSON.parse(fs.readFileSync(catalogFile, "utf8")).ready, false);
  fs.rmSync(task.taskStoreFile, { force: true });
});

test("经典主轮次在真实身份事务锁释放后继续，并只提交一次实际执行记录", async () => {
  const { createLoopOrchestrationHost } = require("../../extensionHost/loopOrchestration") as typeof import("../../extensionHost/loopOrchestration");
  const task = createTask();
  const lockFile = path.join(testHome, ".sinitek_cli", "loop-task-identities", "transaction.lock");
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  let launches = 0;
  let requests = 0;
  let terminal: import("../../promptRunState").TaskRunRecord | null = null;
  const holdLock = () => {
    fs.writeFileSync(lockFile, "", { flag: "wx" });
    return setTimeout(() => fs.unlinkSync(lockFile), 180);
  };
  let lockTimer: ReturnType<typeof holdLock> | undefined;
  const host = createLoopOrchestrationHost({
    ...store,
    getActiveLoopSubtaskIds: task => task.activeSubtaskIds ?? [],
    normalizeLoopContinuePromptForPrompt: () => null,
    buildLoopSupplementalRequirementsLines: () => [],
    resolvePromptRunModelForRole: () => undefined,
    resolvePromptRunThinkingModeForRole: () => undefined,
    refreshOpenLoopGroupChatPanelForTask: () => undefined,
    resolveLoopTaskSessionId: () => null,
    getLatestLoopRoundRunRecord: () => terminal,
    buildLoopRoundSummary: () => "主任务已返回决策",
    getLastLoopAssistantContent: () => JSON.stringify({
      status: "completed", estimatedRemainingRounds: 0, progressPercent: 100,
      answerConclusion: "完成", finalSummary: "已交付",
    }),
    applyLoopMainDecision: (id, decision) => {
      assert.equal(decision.status, "completed");
      const saved = store.updateLoopTaskRecord(id, { status: "completed" }, { throwOnIdentityLock: true });
      assert.ok(saved);
      return { status: "completed", task: saved };
    },
    runPrompt: async (_input, options) => {
      if (++requests === 1) lockTimer = holdLock();
      if (options?.isClassicMainParentInactive?.()) return;
      launches++;
      terminal = { id: "classic-run-21", status: "end" } as typeof terminal;
      lockTimer = holdLock();
    },
    logError: event => assert.fail(event),
    errorToMessage: error => String(error),
    markLoopTaskInterrupted: () => assert.fail("事务锁竞争不能中断主任务"),
  });
  try {
    const result = await host.runClassicLoopMainDecision({
      input: { displayPrompt: task.rootPrompt, modelPrompt: task.rootPrompt, contextTags: [] },
      target: { tabId: "main", cli: task.cli, sessionId: null },
      task,
      round: 21,
    });
    assert.equal(result.status, "completed");
    assert.ok(requests >= 2);
    assert.equal(launches, 1);
    const persisted = coldStore().readLoopTaskRecord(task.id);
    assert.equal(persisted?.status, "completed");
    assert.deepEqual(persisted?.rounds.map(round => [round.round, round.status]), [[21, "end"]]);
  } finally {
    if (lockTimer) clearTimeout(lockTimer);
    if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
  }
});

test("Loop+ 巡检提交拒绝过期版本和已手动中止的任务", () => {
  const task = { ...createTask(), schedulingMode: "event_driven" as const, status: "error" as const };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const wake = (expected: LoopTaskRecord) => store.updateLoopTaskRecord(task.id, { status: "running" }, {
    expectedOrdinaryRun: { taskStoreFile: expected.taskStoreFile, updatedAt: expected.updatedAt, wakeFrom: expected.status },
  });
  const failed = store.readLoopTaskRecord(task.id)!;
  const interrupted = store.updateLoopTaskRecord(task.id, { status: "stopped", runtimeInterrupted: true })!;
  assert.equal(wake(failed), null);
  assert.equal(wake(interrupted)?.status, "running");
  const stopped = store.updateLoopTaskRecord(task.id, { status: "stopped", userStopSource: "ai-panel" })!;
  assert.equal(wake(stopped), null);
});

test("经典 Loop 熔断恢复资格保留旧记录并集中判断任务级准入条件", () => {
  const task: LoopTaskRecord = { ...createTask(), status: "needs-review", schedulingMode: "classic", mainAiFailureCount: 0,
    finalSummary: "### 当前结论\n任务已熔断。" };
  assert.equal(store.isClassicLoopNeedsReviewRecoveryEligible(task), true);
  assert.equal(store.isClassicLoopNeedsReviewRecoveryEligible({ ...task, schedulingMode: undefined }), true,
    "旧记录缺少调度模式时仍按经典 Loop 处理");

  for (const patch of [
    { schedulingMode: "event_driven" as const },
    { status: "running" as const },
    { finalSummary: "用户拒绝了主任务澄清，任务已暂停。" },
    { userStopSource: "ai-panel" as const },
    { runtimeInterrupted: true },
    { pendingClarification: { interactionId: "pending" } as never },
    { mainAiFailureCount: 5 },
    { mainAiFailureLimitReached: true },
  ]) {
    assert.equal(store.isClassicLoopNeedsReviewRecoveryEligible({ ...task, ...patch }), false, JSON.stringify(patch));
  }
});

for (const mode of ["classic", "event_driven"] as const) {
  test(`${mode} 保存外部前置，巡检原子提交受阻而显式继续可清除`, () => {
    const task: LoopTaskRecord = {
      ...createTask(), schedulingMode: mode, status: "needs-review",
      finalSummary: "### 当前结论\n外部前置条件尚未满足，整体任务尚未完成。",
      loopExternalPrerequisite: { kind: "external_input", check: "查看原公开接口契约。", observed: "仍缺目标版本的请求字段定义。" },
    };
    store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
    const stored = store.readLoopTaskRecord(task.id)!;
    assert.deepEqual(stored.loopExternalPrerequisite, task.loopExternalPrerequisite);
    const version = { taskStoreFile: stored.taskStoreFile, updatedAt: stored.updatedAt };
    const patch = { status: "running" as const, loopExternalPrerequisite: undefined };
    assert.equal(store.updateLoopTaskRecord(task.id, patch, {
      expectedOrdinaryRun: { ...version, wakeFrom: "needs-review" },
    }), null);
    assert.equal(store.updateLoopTaskRecord(task.id, patch, {
      expectedOrdinaryRun: { ...version, explicitResumeFrom: "needs-review" },
    })?.status, "running");
    assert.equal(store.readLoopTaskRecord(task.id)?.loopExternalPrerequisite, undefined);
  });
}

test("经典 Loop 熔断巡检仅能从仍有效的 needs-review 版本原子恢复", () => {
  const task: LoopTaskRecord = { ...createTask(), status: "needs-review", mainAiFailureCount: 0,
    finalSummary: "### 当前结论\n任务已熔断。" };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const wake = (expected: LoopTaskRecord) => store.updateLoopTaskRecord(task.id, {
    status: "running", runtimeInterrupted: undefined, userStopSource: undefined,
  }, {
    expectedOrdinaryRun: { taskStoreFile: expected.taskStoreFile, updatedAt: expected.updatedAt, wakeFrom: "needs-review" },
  });
  const blocked = store.readLoopTaskRecord(task.id)!;
  assert.equal(wake(blocked)?.status, "running");
  assert.equal(wake(blocked), null, "并发或重复巡检不能二次取得同一 blocked 版本");

  const stopped = { ...task, userStopSource: "ai-panel" as const };
  store.writeLoopTaskStore(stopped.taskStoreFile, { tasks: [stopped] });
  assert.equal(wake(stopped), null, "存储门禁仍拒绝业务上不可恢复的任务");

  const stale = { ...task, ...createTask(), status: "needs-review" as const };
  store.writeLoopTaskStore(stale.taskStoreFile, { tasks: [stale] });
  assert.equal(store.updateLoopTaskRecord(stale.id, { status: "running" }, {
    expectedOrdinaryRun: { taskStoreFile: stale.taskStoreFile, updatedAt: stale.updatedAt - 1, wakeFrom: "needs-review" },
  }), null);
});

test("中断时间跨重载保留；写入新回执不刷新时间，显式继续后下次中断重新计时", () => {
  const original = { ...createTask(), schedulingMode: "event_driven" as const, updatedAt: Date.now() - 7_200_000 };
  store.writeLoopTaskStore(original.taskStoreFile, { tasks: [original] });
  const stopped = store.updateLoopTaskRecord(original.id, { status: "stopped", runtimeInterrupted: true, loopPlusInterruptedAt: original.updatedAt })!;
  assert.equal(stopped.loopPlusInterruptedAt, original.updatedAt);
  store.updateLoopTaskRecord(original.id, { finalSummary: "保留后到的回执" });
  assert.equal(coldStore().readLoopTaskRecord(original.id)?.loopPlusInterruptedAt, original.updatedAt);
  const autoResumed = store.updateLoopTaskRecord(original.id, {
    status: "running", runtimeInterrupted: undefined, loopPlusInterruptedAt: original.updatedAt,
  })!;
  assert.equal(autoResumed.loopPlusInterruptedAt, original.updatedAt);
  assert.equal(store.updateLoopTaskRecord(original.id, { finalSummary: "自动续跑中保持原期限" })?.loopPlusInterruptedAt, original.updatedAt);
  assert.equal(store.updateLoopTaskRecord(original.id, {
    status: "running", runtimeInterrupted: undefined, loopPlusInterruptedAt: undefined,
  })?.loopPlusInterruptedAt, undefined);
  assert.ok(store.updateLoopTaskRecord(original.id, { status: "error" })!.loopPlusInterruptedAt! > original.updatedAt);
});

test("Loop+ 管理员介入阻塞类型跨冷重载保留，并能在显式继续时清除", () => {
  const task: LoopTaskRecord = {
    ...createTask(),
    schedulingMode: "event_driven",
    status: "needs-review",
    loopPlusBlockerKind: "admin_required",
  };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });

  const restartedStore = coldStore();
  assert.equal(restartedStore.readLoopTaskRecord(task.id)?.loopPlusBlockerKind, "admin_required");
  const resumed = restartedStore.updateLoopTaskRecord(task.id, {
    status: "running",
    loopPlusBlockerKind: undefined,
  });
  assert.equal(resumed?.loopPlusBlockerKind, undefined);
  assert.equal(coldStore().readLoopTaskRecord(task.id)?.loopPlusBlockerKind, undefined);
});

test("冷恢复不会把旧记录缺失的活动时间归一化为新的中断", () => {
  const task = { ...createTask(), schedulingMode: "event_driven" as const };
  const { createdAt, updatedAt, ...legacy } = task;
  const normalized = store.normalizeLoopTaskRecord(legacy)!;
  assert.equal(normalized.loopPlusInterruptedAt, 0);
  store.writeLoopTaskStore(normalized.taskStoreFile, { tasks: [normalized] });
  assert.equal(coldStore().readLoopTaskRecord(task.id)?.loopPlusInterruptedAt, 0);
  assert.equal(store.normalizeLoopTaskRecord({ ...legacy, createdAt })?.loopPlusInterruptedAt, 0);
  assert.equal(store.normalizeLoopTaskRecord({ ...legacy, loopPlusInterruptedAt: updatedAt })?.loopPlusInterruptedAt, updatedAt);
});

function assertNoTempFiles(filePath: string): void {
  assert.deepEqual(fs.readdirSync(path.dirname(filePath)).filter((name) => name.endsWith(".tmp") || name.endsWith(".stage")), []);
}

test("主任务等待真实事务锁释放后重新读取父记录并打开一次运行", async () => {
  const { withLoopPlusMainAdmission } = await import("../../extensionHost/loopPlusMainAdmission");
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const lock = path.join(testHome, ".sinitek_cli", "loop-task-identities", "transaction.lock");
  let preparations = 0;
  let opened = 0;
  let release: NodeJS.Timeout | undefined;
  try {
    const result = await withLoopPlusMainAdmission(task.id, store.readLoopTaskRecord, new AbortController().signal,
      async (parent, admission) => {
        preparations++;
        if (preparations === 1) {
          fs.writeFileSync(lock, "fixture writer", { flag: "wx" });
          release = setTimeout(() => fs.unlinkSync(lock), 125);
          assert.equal(admission.isParentInactive(), true);
          return null;
        }
        assert.equal(parent.taskStoreFile, task.taskStoreFile);
        admission.onRunOpened();
        opened++;
        return "验收就绪";
      });
    assert.equal(result, "验收就绪");
    assert.equal(preparations, 2);
    assert.equal(opened, 1);
    assert.equal(store.readLoopTaskRecord(task.id)?.status, "running");
  } finally {
    clearTimeout(release);
    fs.rmSync(lock, { force: true });
  }
});

test("身份读取被取消或运行已打开时保护现有锁和执行次数", async () => {
  const { withLoopPlusMainAdmission } = await import("../../extensionHost/loopPlusMainAdmission");
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const lock = path.join(testHome, ".sinitek_cli", "loop-task-identities", "transaction.lock");
  let calls = 0;
  try {
    await assert.rejects(withLoopPlusMainAdmission(task.id, store.readLoopTaskRecord, new AbortController().signal,
      async (_parent, admission) => {
        admission.onRunOpened();
        calls++;
        fs.writeFileSync(lock, "fixture writer", { flag: "wx" });
        assert.equal(admission.isParentInactive(), true);
        return null;
      }), { code: "LOOP_PLUS_RUN_UNCONFIRMED" });
    const cancellation = new AbortController();
    const waiting = withLoopPlusMainAdmission(task.id, store.readLoopTaskRecord, cancellation.signal,
      async () => { calls++; return "unexpected"; });
    cancellation.abort();
    await assert.rejects(waiting, { name: "AbortError" });
    assert.equal(calls, 1);
    assert.equal(fs.readFileSync(lock, "utf8"), "fixture writer");
  } finally { fs.rmSync(lock, { force: true }); }
});

test("延迟暂停提交核对源文件、版本与运行状态", () => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const expected = store.readLoopTaskRecord(task.id)!;
  const patch = { status: "needs-review" as const };
  assert.equal(store.updateLoopTaskRecord(task.id, patch, { expectedOrdinaryRun: { ...expected, taskStoreFile: "other" } }), null);
  const changed = store.updateLoopTaskRecord(task.id, { supplementalRequirements: ["新增要求"] })!;
  assert.equal(store.updateLoopTaskRecord(task.id, patch, { expectedOrdinaryRun: expected }), null);
  assert.equal(store.updateLoopTaskRecord(task.id, patch, { expectedOrdinaryRun: changed })?.status, "needs-review");
  const stopped = store.updateLoopTaskRecord(task.id, { status: "stopped" })!;
  assert.equal(store.updateLoopTaskRecord(task.id, patch, { expectedOrdinaryRun: stopped }), null);
  assert.equal(store.readLoopTaskRecord(task.id)?.status, "stopped");
});

test("review reads retry a transient identity lock and observe a concurrent stop before admission", t => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const lock = path.join(testHome, ".sinitek_cli", "loop-task-identities", "transaction.lock");
  const reasons: string[] = [];
  fs.writeFileSync(lock, "writer", { flag: "wx" });
  try {
    assert.equal(store.readLoopTaskRecord(task.id, { onUnavailable: reason => reasons.push(reason) }), null);
    const wait = t.mock.method(Atomics, "wait", () => {
      fs.unlinkSync(lock);
      assert.ok(store.updateLoopTaskRecord(task.id, { status: "stopped" }));
      return "ok";
    });
    const options = { waitForIdentityLock: true, onUnavailable: (reason: string) => reasons.push(reason) };
    const latest = store.readLoopTaskRecord(task.id, options);
    assert.equal(wait.mock.callCount(), 1);
    assert.equal(latest?.status, "stopped");
    assert.deepEqual(reasons, ["identity-lock-present"]);
    wait.mock.restore();
    fs.writeFileSync(lock, "still held", { flag: "wx" });
    assert.equal(store.readLoopTaskRecord(task.id, options), null);
    assert.equal(reasons.at(-1), "identity-lock-present");
    assert.equal(fs.readFileSync(lock, "utf8"), "still held");
  } finally {
    fs.rmSync(lock, { force: true });
  }
});

for (const withSibling of [false, true]) {
  for (const aliasKind of ["dot", "relative", "absolute"] as const) {
    test(`same file through ${aliasKind} alias preserves the committed task${withSibling ? " and sibling" : ""}`, () => {
      const task = createTask();
      const sibling = { ...createTask(), taskStoreFile: task.taskStoreFile };
      const alias = aliasKind === "dot"
        ? path.dirname(task.taskStoreFile) + path.sep + "." + path.sep + path.basename(task.taskStoreFile)
        : aliasKind === "relative" ? path.relative(process.cwd(), task.taskStoreFile) : task.taskStoreFile;
      // Also cover a relative source with an absolute patch target.
      if (aliasKind === "absolute") task.taskStoreFile = path.relative(process.cwd(), task.taskStoreFile);
      store.writeLoopTaskStore(task.taskStoreFile, { tasks: withSibling ? [task, sibling] : [task] });
      const committed = store.updateLoopTaskRecord(task.id, { taskStoreFile: alias, status: "completed" });
      assert.equal(committed?.status, "completed");
      assert.equal(fs.existsSync(task.taskStoreFile), true);
      const persisted = store.readLoopTaskStore(task.taskStoreFile).tasks;
      assert.equal(persisted.find((item) => item.id === task.id)?.status, "completed");
      assert.equal(persisted.length, withSibling ? 2 : 1);
      assert.equal(store.readLoopTaskRecord(task.id)?.status, "completed");
      assert.equal(coldStore().readLoopTaskRecord(task.id)?.status, "completed");
      assertNoTempFiles(task.taskStoreFile);
    });
  }
}

test("case aliases follow the actual volume identity without lowercasing distinct paths", (t) => {
  const task = createTask();
  const target = task.taskStoreFile.replace(task.id, task.id.toUpperCase());
  const sibling = { ...createTask(), taskStoreFile: task.taskStoreFile };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task, sibling] });
  const aliasesSameFile = fs.existsSync(target);
  t.diagnostic(`native volume case aliases refer to ${aliasesSameFile ? "the same" : "distinct"} files`);
  if (!aliasesSameFile) {
    const targetSibling = { ...createTask(), taskStoreFile: target };
    store.writeLoopTaskStore(target, { tasks: [targetSibling] });
  }
  const committed = store.updateLoopTaskRecord(task.id, { taskStoreFile: target, status: "completed" });
  assert.equal(committed?.status, "completed");
  const sourceTasks = store.readLoopTaskStore(task.taskStoreFile).tasks;
  const targetTasks = store.readLoopTaskStore(target).tasks;
  assert.equal(targetTasks.find((item) => item.id === task.id)?.status, "completed");
  assert.equal(sourceTasks.length, aliasesSameFile ? 2 : 1);
  assert.equal(sourceTasks[aliasesSameFile ? 1 : 0].id, sibling.id);
  assert.equal(targetTasks.length, 2);
  assert.equal(coldStore().readLoopTaskRecord(task.id)?.status, "completed");
});

test("distinct case-sensitive file identities are migrated even on a case-insensitive test volume", (t) => {
  const task = createTask();
  const caseTarget = task.taskStoreFile.replace(task.id, task.id.toUpperCase());
  const backing = createTask().taskStoreFile;
  const sibling = { ...createTask(), taskStoreFile: caseTarget };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  store.writeLoopTaskStore(backing, { tasks: [sibling] });
  assert.ok(store.readLoopTaskRecord(task.id));
  // Model a case-sensitive volume by routing the differently cased target to a
  // distinct real file. Reads, identity and atomic rename share that mapping.
  const originalStat = fs.statSync;
  const originalRealpath = fs.realpathSync;
  const originalRead = fs.readFileSync;
  const originalRename = fs.renameSync;
  t.mock.method(fs, "statSync", ((file: fs.PathLike, ...args: unknown[]) =>
    originalStat(String(file) === caseTarget ? backing : file, ...args as [])) as typeof fs.statSync);
  t.mock.method(fs, "realpathSync", ((file: fs.PathLike, ...args: unknown[]) =>
    originalRealpath(String(file) === caseTarget ? backing : file, ...args as [])) as typeof fs.realpathSync);
  t.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) =>
    originalRead(String(args[0]) === caseTarget ? backing : args[0], args[1]));
  t.mock.method(fs, "renameSync", (source: fs.PathLike, target: fs.PathLike) =>
    originalRename(source, String(target) === caseTarget ? backing : target));
  const committed = store.updateLoopTaskRecord(task.id, { taskStoreFile: caseTarget, status: "completed" });
  assert.equal(committed?.taskStoreFile, caseTarget);
  assert.equal(fs.existsSync(task.taskStoreFile), false);
  const persisted = JSON.parse(originalRead(backing, "utf8")).tasks as LoopTaskRecord[];
  assert.equal(persisted.find((item) => item.id === task.id)?.status, "completed");
  assert.equal(persisted.find((item) => item.id === sibling.id)?.status, "running");
  assert.equal(store.readLoopTaskRecord(task.id)?.status, "completed");
});

for (const failure of ["EACCES", "syntax", "shape", "record"] as const) {
  test(`migration target ${failure} fails before replacing either file or dropping its sibling`, (t) => {
    const task = createTask();
    const target = store.getLoopTaskStoreSessionFile(task.workspaceKey, task.cli, "read-boundary");
    const sibling = { ...createTask(), taskStoreFile: target };
    store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
    store.writeLoopTaskStore(target, { tasks: [sibling] });
    const error = Object.assign(new Error("target read denied"), { code: "EACCES" });
    const originalRead = fs.readFileSync;
    // Warm the task location before a corrupt or unreadable merge target exists.
    assert.equal(store.readLoopTaskRecord(task.id)?.taskStoreFile, task.taskStoreFile);
    if (failure !== "EACCES") fs.writeFileSync(target,
      failure === "syntax" ? "{broken JSON" : failure === "shape" ? '{"tasks":{}}' : '{"tasks":[null]}', "utf8");
    const sourceBytes = fs.readFileSync(task.taskStoreFile, "utf8");
    const targetBytes = fs.readFileSync(target, "utf8");
    if (failure === "EACCES") {
      t.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
        if (String(args[0]) === target) throw error;
        return originalRead(...args);
      });
    }
    const rename = t.mock.method(fs, "renameSync", fs.renameSync);
    assert.throws(() => store.bindLoopTaskToSession(task.id, "read-boundary"), (caught: unknown) =>
      failure === "EACCES" ? caught === error : failure === "syntax" ? caught instanceof SyntaxError : caught instanceof Error);
    assert.equal(rename.mock.callCount(), 0);
    assert.deepEqual(store.readLoopTaskStore(target), { tasks: [] }); // query compatibility
    assert.equal(originalRead(task.taskStoreFile, "utf8"), sourceBytes);
    assert.equal(originalRead(target, "utf8"), targetBytes);
    assertNoTempFiles(task.taskStoreFile);
    assertNoTempFiles(target);
    t.mock.restoreAll();
    // Repairing the input permits a genuine migration; existing siblings survive.
    store.writeLoopTaskStore(target, { tasks: [sibling] });
    assert.equal(store.bindLoopTaskToSession(task.id, "read-boundary")?.taskStoreFile, target);
    assert.equal(store.readLoopTaskStore(target).tasks.length, 2);
    assert.equal(fs.existsSync(task.taskStoreFile), false);
  });
}

for (const warmCache of [false, true]) {
  test(`source EACCES propagates through every commit entry with a ${warmCache ? "warm" : "cold"} cache`, (t) => {
    const task = createTask();
    store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
    const original = fs.readFileSync(task.taskStoreFile, "utf8");
    const module = coldStore();
    if (warmCache) assert.ok(module.readLoopTaskRecord(task.id));
    const error = Object.assign(new Error("source read denied"), { code: "EACCES" });
    const originalRead = fs.readFileSync;
    t.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
      if (String(args[0]) === task.taskStoreFile) throw error;
      return originalRead(...args);
    });
    for (const action of [
      () => module.updateLoopTaskRecord(task.id, { status: "completed" }),
      () => module.appendLoopRound(task.id, { round: 1, role: "main", status: "end", startedAt: 1, endedAt: 2 }),
      () => module.bindLoopTaskToSession(task.id, "source-unreadable"),
      () => module.bindLoopTaskToRuntimeTarget(task.id, "opencode", "source-unreadable"),
    ]) assert.throws(action, (caught: unknown) => caught === error);
    assert.equal(module.readLoopTaskRecord(task.id), null); // tolerant queries remain compatible
    module.cleanupLoopTaskStoreRetention(); // maintenance contains the error without deleting the file
    assert.equal(originalRead(task.taskStoreFile, "utf8"), original);
    assertNoTempFiles(task.taskStoreFile);
  });
}

test("a source that becomes unreadable after lookup cannot be returned as a missing task", (t) => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  assert.ok(store.readLoopTaskRecord(task.id));
  const error = Object.assign(new Error("source read race"), { code: "EACCES" });
  const originalRead = fs.readFileSync;
  let reads = 0;
  t.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
    if (String(args[0]) === task.taskStoreFile && ++reads >= 2) throw error;
    return originalRead(...args);
  });
  assert.throws(() => store.updateLoopTaskRecord(task.id, { status: "completed" }), (caught: unknown) => caught === error);
  assert.equal(JSON.parse(originalRead(task.taskStoreFile, "utf8")).tasks[0].status, "running");
});

for (const raw of ["{broken JSON", '{"tasks":{}}']) {
  test(`corrupt source ${raw} stops update and retention without replacing original bytes`, () => {
    const task = createTask();
    store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
    assert.ok(store.readLoopTaskRecord(task.id));
    fs.writeFileSync(task.taskStoreFile, raw, "utf8");
    assert.throws(() => store.updateLoopTaskRecord(task.id, { status: "completed" }));
    store.cleanupLoopTaskStoreRetention();
    assert.equal(fs.readFileSync(task.taskStoreFile, "utf8"), raw);
    // Remove just this isolated corrupt fixture so later cold lookups stay meaningful.
    fs.unlinkSync(task.taskStoreFile);
  });
}

test("cold commit lookup propagates a directory read failure instead of returning a missing task", (t) => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const module = coldStore();
  const original = fs.readFileSync(task.taskStoreFile, "utf8");
  const originalReaddir = fs.readdirSync;
  const root = path.join(testHome, ".sinitek_cli", "loop-tasks");
  const error = Object.assign(new Error("store directory denied"), { code: "EACCES" });
  t.mock.method(fs, "readdirSync", ((file: fs.PathLike, ...args: unknown[]) => {
    if (String(file) === root) throw error;
    return originalReaddir(file, ...args as []);
  }) as typeof fs.readdirSync);
  assert.throws(() => module.updateLoopTaskRecord(task.id, { status: "completed" }), (caught: unknown) => caught === error);
  assert.equal(fs.readFileSync(task.taskStoreFile, "utf8"), original);
});

test("legacy target read failure stays within maintenance and preserves both original files", (t) => {
  const { getLegacyLoopStoragePaths } = require("../../loopLegacyMigration") as typeof import("../../loopLegacyMigration");
  const legacyFile = getLegacyLoopStoragePaths(path.join(testHome, ".sinitek_cli")).taskStoreFlatFile;
  const task = createTask();
  const sibling = { ...createTask(), taskStoreFile: task.taskStoreFile };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [sibling] });
  fs.writeFileSync(legacyFile, JSON.stringify({ tasks: [{ ...task, taskStoreFile: legacyFile }] }), "utf8");
  const sourceBytes = fs.readFileSync(legacyFile, "utf8");
  const targetBytes = fs.readFileSync(task.taskStoreFile, "utf8");
  const originalRead = fs.readFileSync;
  const error = Object.assign(new Error("legacy target read denied"), { code: "EACCES" });
  t.mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
    if (String(args[0]) === task.taskStoreFile) throw error;
    return originalRead(...args);
  });
  assert.ok(store.listLoopTaskStoreFiles().includes(legacyFile));
  assert.equal(originalRead(legacyFile, "utf8"), sourceBytes);
  assert.equal(originalRead(task.taskStoreFile, "utf8"), targetBytes);
  assertNoTempFiles(task.taskStoreFile);
  t.mock.restoreAll();
  store.listLoopTaskStoreFiles();
  assert.equal(fs.existsSync(legacyFile), false);
  assert.equal(store.readLoopTaskStore(task.taskStoreFile).tasks.length, 2);
});

test("an invalid legacy source record is retained rather than normalized away and deleted", () => {
  const { getLegacyLoopStoragePaths } = require("../../loopLegacyMigration") as typeof import("../../loopLegacyMigration");
  const legacyFile = getLegacyLoopStoragePaths(path.join(testHome, ".sinitek_cli")).taskStoreFlatFile;
  const original = '{"tasks":[null]}';
  fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
  fs.writeFileSync(legacyFile, original, "utf8");
  assert.ok(store.listLoopTaskStoreFiles().includes(legacyFile));
  assert.equal(fs.readFileSync(legacyFile, "utf8"), original);
  fs.unlinkSync(legacyFile);
});

for (const clockOffset of [0, -1000]) {
  test(`legacy retry preserves committed update and append when the clock offset is ${clockOffset}ms`, (t) => {
    const { getLegacyLoopStoragePaths } = require("../../loopLegacyMigration") as typeof import("../../loopLegacyMigration");
    const legacyFile = getLegacyLoopStoragePaths(path.join(testHome, ".sinitek_cli")).taskStoreFlatFile;
    const task = createTask();
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    fs.writeFileSync(legacyFile, JSON.stringify({ tasks: [{ ...task, taskStoreFile: legacyFile }] }), "utf8");
    const originalUnlink = fs.unlinkSync;
    t.mock.method(fs, "unlinkSync", (...args: Parameters<typeof fs.unlinkSync>) => {
      if (String(args[0]) === legacyFile) throw new Error("legacy cleanup denied");
      return originalUnlink(...args);
    });
    store.listLoopTaskStoreFiles();
    t.mock.method(Date, "now", () => task.updatedAt + clockOffset);
    assert.equal(store.updateLoopTaskRecord(task.id, { status: "completed", finalSummary: "committed conclusion" })?.status, "completed");
    store.listLoopTaskStoreFiles();
    for (const module of [store, coldStore()]) {
      assert.equal(module.readLoopTaskRecord(task.id)?.status, "completed");
      assert.equal(module.readLoopTaskRecord(task.id)?.finalSummary, "committed conclusion");
    }
    store.appendLoopRound(task.id, { round: 1, role: "main", status: "end", startedAt: task.updatedAt, endedAt: task.updatedAt });
    store.listLoopTaskStoreFiles();
    const after = coldStore().readLoopTaskRecord(task.id);
    assert.equal(after?.status, "completed");
    assert.equal(after?.finalSummary, "committed conclusion");
    assert.equal(after?.rounds.length, 1);
    assert.equal(after?.taskStoreFile, task.taskStoreFile);
    t.mock.restoreAll();
    store.listLoopTaskStoreFiles();
    assert.equal(fs.existsSync(legacyFile), false);
    assert.equal(coldStore().readLoopTaskRecord(task.id)?.rounds.length, 1);
  });
}

test("normal return commits readable JSON, and only a missing task returns null", () => {
  const task = createTask();
  assert.equal(store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] }), undefined);
  const updated = store.updateLoopTaskRecord(task.id, { status: "completed" });
  assert.equal(updated?.status, "completed");
  const raw = JSON.parse(fs.readFileSync(task.taskStoreFile, "utf8"));
  assert.deepEqual(Object.keys(raw), ["tasks"]);
  assert.equal(raw.tasks[0].status, "completed");
  assert.equal(store.updateLoopTaskRecord(task.id, { status: "running" })?.status, "completed");
  assert.equal(store.updateLoopTaskRecord("missing-persistence-task", { status: "completed" }), null);
  assertNoTempFiles(task.taskStoreFile);
});

test("Loop+ recovery failures and their reset survive cold store reads", () => {
  const task: LoopTaskRecord = { ...createTask(), schedulingMode: "event_driven" };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  assert.equal(coldStore().readLoopTaskRecord(task.id)?.loopPlusMainRecoveryFailureCount, undefined);
  store.updateLoopTaskRecord(task.id, { loopPlusMainRecoveryFailureCount: 2 });
  assert.equal(coldStore().readLoopTaskRecord(task.id)?.loopPlusMainRecoveryFailureCount, 2);
  store.updateLoopTaskRecord(task.id, { loopPlusMainRecoveryFailureCount: 0 });
  assert.equal(coldStore().readLoopTaskRecord(task.id)?.loopPlusMainRecoveryFailureCount, 0);
  store.updateLoopTaskRecord(task.id, { loopPlusMainRecoveryFailureCount: 3, status: "needs-review" });
  const paused = coldStore().readLoopTaskRecord(task.id);
  assert.equal(paused?.loopPlusMainRecoveryFailureCount, 3);
  assert.equal(paused?.status, "needs-review");
});

test("rejects damaged dependency writes before replacing existing store bytes", () => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const original = fs.readFileSync(task.taskStoreFile, "utf8");
  const malformedDependencies: unknown[] = [
    null,
    "dependency",
    [1],
    ["   "],
    ["persist-subtask"],
    ["dependency", " dependency "],
  ];

  for (const dependsOn of malformedDependencies) {
    const damaged = {
      ...task,
      subTasks: [{
        id: "persist-subtask",
        title: "Persist task metadata",
        prompt: "Do not lose this prompt when dependency data is corrupt.",
        status: "pending" as const,
        dependsOn,
      }],
    } as unknown as LoopTaskRecord;
    assert.throws(
      () => store.writeLoopTaskStore(task.taskStoreFile, { tasks: [damaged] }),
      /subTasks\[0\]\.dependsOn/,
      `must reject ${JSON.stringify(dependsOn)}`,
    );
    assert.equal(fs.readFileSync(task.taskStoreFile, "utf8"), original);
  }
  assertNoTempFiles(task.taskStoreFile);
});

test("task creation append rejects a damaged sibling record without replacing stored bytes", () => {
  const task = createTask();
  const sibling = { ...createTask(), taskStoreFile: task.taskStoreFile };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task, sibling] });
  const original = fs.readFileSync(task.taskStoreFile, "utf8");
  const raw = JSON.parse(original) as { tasks: Array<Record<string, unknown>> };
  raw.tasks[0] = {
    ...raw.tasks[0],
    subTasks: [{ id: "bad-subtask", title: "Bad", prompt: "Keep raw", status: "pending", dependsOn: null }],
  };
  const damagedOriginal = JSON.stringify(raw);
  fs.writeFileSync(task.taskStoreFile, damagedOriginal, "utf8");

  assert.throws(
    () => store.appendLoopTaskRecord(task.taskStoreFile, createTask()),
    /subTasks\[0\]\.dependsOn/,
  );
  assert.equal(fs.readFileSync(task.taskStoreFile, "utf8"), damagedOriginal);
  assert.equal(store.readLoopTaskStore(task.taskStoreFile).tasks.some((record) => record.id === sibling.id), true);
  assertNoTempFiles(task.taskStoreFile);
  fs.unlinkSync(task.taskStoreFile);
});

test("task creation append preserves valid siblings, legacy dependencies, and dependency order", () => {
  const task = createTask();
  const sibling = { ...createTask(), taskStoreFile: task.taskStoreFile };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task, sibling] });
  const legacy = { ...createTask(), taskStoreFile: task.taskStoreFile };
  const beforeAppend = JSON.parse(fs.readFileSync(task.taskStoreFile, "utf8")) as { tasks: Array<Record<string, unknown>> };
  beforeAppend.tasks[0].subTasks = [{
    id: "legacy-subtask",
    title: "Legacy subtask",
    prompt: "Retain a pre-dependencies task record.",
    status: "pending",
  }];
  beforeAppend.tasks.push(legacy as unknown as Record<string, unknown>);
  fs.writeFileSync(task.taskStoreFile, JSON.stringify(beforeAppend), "utf8");

  const created = { ...createTask(), taskStoreFile: task.taskStoreFile };
  created.subTasks = [{
    id: "new-subtask",
    title: "Keep dependency data",
    prompt: "Append without rewriting other records.",
    status: "pending",
    dependsOn: [" first ", "second"],
  }];
  store.appendLoopTaskRecord(task.taskStoreFile, created);

  const persisted = store.readLoopTaskStore(task.taskStoreFile).tasks;
  assert.deepEqual(persisted.map((record) => record.id), [task.id, sibling.id, legacy.id, created.id]);
  assert.equal(persisted[0].subTasks[0]?.dependsOn, undefined);
  assert.deepEqual(persisted[persisted.length - 1]?.subTasks[0]?.dependsOn, ["first", "second"]);
});

test("task creation append creates a new store file", () => {
  const task = createTask();
  assert.equal(fs.existsSync(task.taskStoreFile), false);
  store.appendLoopTaskRecord(task.taskStoreFile, task);
  assert.deepEqual(store.readLoopTaskStore(task.taskStoreFile).tasks.map((record) => record.id), [task.id]);
});

for (const failure of ["write", "rename"] as const) {
  test(`${failure} failure propagates the original error, preserves the running record and removes temporary files`, (t) => {
    const task = createTask();
    store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
    assert.equal(store.readLoopTaskRecord(task.id)?.status, "running");
    const original = fs.readFileSync(task.taskStoreFile, "utf8");
    const error = Object.assign(new Error(`injected ${failure} failure`), { code: failure === "write" ? "ENOSPC" : "EACCES" });
    if (failure === "write") {
      const originalWrite = fs.writeFileSync;
      t.mock.method(fs, "writeFileSync", (...args: Parameters<typeof fs.writeFileSync>) => {
        if (typeof args[0] === "number" || String(args[0]).endsWith(".stage")) {
          originalWrite(args[0], "partial JSON", "utf8");
          throw error;
        }
        return originalWrite(...args);
      });
    } else {
      const originalRename = fs.renameSync;
      t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
        if (String(args[1]) === task.taskStoreFile) throw error;
        return originalRename(...args);
      });
    }
    assert.throws(() => store.writeLoopTaskStore(task.taskStoreFile, { tasks: [{ ...task, status: "completed" }] }),
      (caught: unknown) => caught === error);
    assert.throws(() => store.updateLoopTaskRecord(task.id, { status: "completed" }),
      (caught: unknown) => caught === error);
    assert.equal(fs.readFileSync(task.taskStoreFile, "utf8"), original);
    assert.equal(store.readLoopTaskRecord(task.id)?.status, "running");
    assertNoTempFiles(task.taskStoreFile);
    t.mock.restoreAll();
    assert.equal(store.updateLoopTaskRecord(task.id, { status: "completed" })?.status, "completed");
  });
}

test("a real rename failure leaves its existing destination intact and no temporary file", () => {
  const task = createTask();
  const blockedFile = path.join(testHome, "rename-destination-directory");
  fs.mkdirSync(blockedFile);
  fs.writeFileSync(path.join(blockedFile, "original"), "keep", "utf8");
  assert.throws(() => store.writeLoopTaskStore(blockedFile, { tasks: [task] }));
  assert.equal(fs.readFileSync(path.join(blockedFile, "original"), "utf8"), "keep");
  assertNoTempFiles(blockedFile);
});

for (const withSibling of [false, true]) {
  test(`migration target failure retains the source${withSibling ? " and its sibling" : ""}, then a retry commits`, (t) => {
    const task = createTask();
    const sibling = { ...createTask(), taskStoreFile: task.taskStoreFile };
    const tasks = withSibling ? [task, sibling] : [task];
    store.writeLoopTaskStore(task.taskStoreFile, { tasks });
    const original = fs.readFileSync(task.taskStoreFile, "utf8");
    const target = store.getLoopTaskStoreSessionFile(task.workspaceKey, "codex", "bound");
    const targetSibling = { ...createTask(), taskStoreFile: target };
    store.writeLoopTaskStore(target, { tasks: [targetSibling] });
    const originalTarget = fs.readFileSync(target, "utf8");
    const error = new Error("target commit failed");
    const originalRename = fs.renameSync;
    t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
      if (String(args[1]) === target) throw error;
      return originalRename(...args);
    });
    assert.throws(() => store.bindLoopTaskToSession(task.id, "bound"), (caught: unknown) => caught === error);
    assert.equal(fs.readFileSync(task.taskStoreFile, "utf8"), original);
    assert.equal(fs.readFileSync(target, "utf8"), originalTarget);
    assert.equal(store.readLoopTaskRecord(task.id)?.taskStoreFile, task.taskStoreFile);
    assertNoTempFiles(target);
    t.mock.restoreAll();
    const moved = store.bindLoopTaskToSession(task.id, "bound");
    assert.equal(moved?.taskStoreFile, target);
    assert.equal(moved?.sessionId, "bound");
    assert.ok(moved!.updatedAt > task.updatedAt);
    assert.equal(store.readLoopTaskStore(target).tasks.length, 2);
    assert.equal(store.readLoopTaskStore(task.taskStoreFile).tasks.some((item) => item.id === task.id), false);
    assert.equal(fs.existsSync(task.taskStoreFile), withSibling);
    if (withSibling) assert.equal(store.readLoopTaskStore(task.taskStoreFile).tasks[0].id, sibling.id);
    assert.equal(coldStore().readLoopTaskRecord(task.id)?.taskStoreFile, target);
  });
}

test("legacy migration retains its source on target failure and cannot recache an old copy after relocation", (t) => {
  const { getLegacyLoopStoragePaths } = require("../../loopLegacyMigration") as typeof import("../../loopLegacyMigration");
  const legacyFile = getLegacyLoopStoragePaths(path.join(testHome, ".sinitek_cli")).taskStoreFlatFile;
  const task = createTask();
  const target = task.taskStoreFile;
  fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
  fs.writeFileSync(legacyFile, JSON.stringify({ tasks: [{ ...task, taskStoreFile: legacyFile }] }), "utf8");
  const original = fs.readFileSync(legacyFile, "utf8");
  const originalRename = fs.renameSync;
  t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
    if (String(args[1]) === target) throw new Error("legacy target commit blocked");
    return originalRename(...args);
  });
  assert.ok(store.listLoopTaskStoreFiles().includes(legacyFile));
  assert.equal(fs.readFileSync(legacyFile, "utf8"), original);
  assert.equal(fs.existsSync(target), false);
  assertNoTempFiles(target);
  t.mock.restoreAll();

  const originalUnlink = fs.unlinkSync;
  t.mock.method(fs, "unlinkSync", (...args: Parameters<typeof fs.unlinkSync>) => {
    if (String(args[0]) === legacyFile) throw new Error("legacy source cleanup blocked");
    return originalUnlink(...args);
  });
  store.listLoopTaskStoreFiles();
  assert.equal(store.readLoopTaskRecord(task.id)?.taskStoreFile, target);
  const moved = store.bindLoopTaskToSession(task.id, "after-legacy");
  assert.ok(moved);
  store.listLoopTaskStoreFiles(); // Retry the retained legacy source after moving again.
  assert.equal(store.readLoopTaskRecord(task.id)?.taskStoreFile, moved.taskStoreFile);
  assert.equal(coldStore().readLoopTaskRecord(task.id)?.taskStoreFile, moved.taskStoreFile);
  t.mock.restoreAll();
  store.listLoopTaskStoreFiles();
  assert.equal(fs.existsSync(legacyFile), false);
  assert.equal(coldStore().readLoopTaskRecord(task.id)?.taskStoreFile, moved.taskStoreFile);
});

for (const withSibling of [false, true]) {
  test(`committed migration survives source ${withSibling ? "rewrite" : "unlink"} failure, retention and cold retry`, (t) => {
    const task = createTask();
    const sibling = { ...createTask(), taskStoreFile: task.taskStoreFile };
    store.writeLoopTaskStore(task.taskStoreFile, { tasks: withSibling ? [task, sibling] : [task] });
    const original = fs.readFileSync(task.taskStoreFile, "utf8");
    const target = store.getLoopTaskStoreSessionFile(task.workspaceKey, "opencode", "moved");
    if (withSibling) {
      const originalRename = fs.renameSync;
      t.mock.method(fs, "renameSync", (...args: Parameters<typeof fs.renameSync>) => {
        if (String(args[1]) === task.taskStoreFile) throw new Error("source rewrite blocked");
        return originalRename(...args);
      });
    } else {
      const originalUnlink = fs.unlinkSync;
      t.mock.method(fs, "unlinkSync", (...args: Parameters<typeof fs.unlinkSync>) => {
        if (String(args[0]) === task.taskStoreFile) throw new Error("source unlink blocked");
        return originalUnlink(...args);
      });
    }
    const committed = store.updateLoopTaskRecord(task.id, {
      cli: "opencode", sessionId: "moved", taskStoreFile: target, status: "completed", updatedAt: task.updatedAt,
    });
    assert.equal(committed?.status, "completed");
    assert.equal(fs.readFileSync(task.taskStoreFile, "utf8"), original);
    assert.equal(store.readLoopTaskRecord(task.id)?.taskStoreFile, target);
    assertNoTempFiles(task.taskStoreFile);
    t.mock.restoreAll();
    store.cleanupLoopTaskStoreRetention();
    assert.equal(store.readLoopTaskRecord(task.id)?.taskStoreFile, target);
    const restarted = coldStore();
    assert.equal(restarted.readLoopTaskRecord(task.id)?.taskStoreFile, target);
    // Same-target binding is idempotent. Old source cleanup may remain pending;
    // subsequent patches must apply to the committed copy, even with an old clock.
    assert.equal(restarted.bindLoopTaskToRuntimeTarget(task.id, "opencode", "moved")?.status, "completed");
    const retried = restarted.updateLoopTaskRecord(task.id, { status: "running", finalSummary: "keep latest", updatedAt: task.updatedAt });
    assert.equal(retried?.status, "completed");
    assert.equal(retried?.taskStoreFile, target);
    restarted.cleanupLoopTaskStoreRetention();
    assert.equal(coldStore().readLoopTaskRecord(task.id)?.finalSummary, "keep latest");
    t.mock.method(Date, "now", () => task.updatedAt);
    restarted.appendLoopRound(task.id, {
      round: 1, role: "main", status: "end", startedAt: task.updatedAt, endedAt: task.updatedAt,
    });
    const afterRound = coldStore().readLoopTaskRecord(task.id);
    assert.equal(afterRound?.taskStoreFile, target);
    assert.equal(afterRound?.rounds.length, 1);
    assert.ok(afterRound!.updatedAt > retried!.updatedAt);
    assert.equal(store.readLoopTaskStore(task.taskStoreFile).tasks.find((item) => item.id === task.id), undefined);
  });
}

test("invalid source records reject strict commits and retention without dropping valid siblings", () => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const raw = JSON.stringify({ tasks: [task, { id: "invalid-sibling" }] });
  fs.writeFileSync(task.taskStoreFile, raw);
  assert.throws(() => store.updateLoopTaskRecord(task.id, { finalSummary: "uncommitted" }), /Invalid Loop task record/);
  assert.throws(() => store.appendLoopRound(task.id, { round: 1, role: "main", status: "end", startedAt: 1, endedAt: 2 }), /Invalid Loop task record/);
  assert.equal(store.tryAppendLoopRound(task.id, { round: 1, role: "main", status: "end", startedAt: 1, endedAt: 2 }), false);
  store.cleanupLoopTaskStoreRetention();
  assert.equal(fs.readFileSync(task.taskStoreFile, "utf8"), raw);
  assert.equal(store.readLoopTaskStore(task.taskStoreFile).tasks[0]?.id, task.id, "tolerant queries retain compatibility");
});


// Separate HOME and module instance model another supported host without any real CLI.
function checkOrdinaryAuthority(body: string): void {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "loop-store-authority-"));
  const child = spawnSync(process.execPath, ["-e", `
    const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
    const store=require(${JSON.stringify(storeModulePath)});
    const catalog=require(${JSON.stringify(require.resolve("../../loopTaskIdentityCatalog"))});
    const directory=path.join(process.env.HOME,'.sinitek_cli','loop-task-identities');
    const catalogFile=path.join(directory,'catalog.json'),lock=path.join(directory,'transaction.lock');
    function task(id,file) {
      return {id,cli:'codex',workspaceKey:id,sessionId:null,
        taskStoreFile:file??store.buildLoopTaskStoreFile('codex',id,null,id),
        rootPrompt:'ordinary authority',status:'running',createdAt:Date.now(),updatedAt:Date.now(),
        maxRounds:5,currentRound:0,communicationDir:process.env.HOME,mainCommunicationFile:path.join(process.env.HOME,'main.md'),
        subTasks:[],rounds:[],completionRoundSummaries:[],completionRequirementCoverage:[]};
    }
    ${body}
  `], { env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });
  try { assert.equal(child.status, 0, child.stdout + child.stderr); }
  finally { fs.rmSync(home, { recursive: true, force: true }); }
}

test("locked parent remains visible and a restarted host and competing host claim the same reservation once", () => {
  checkOrdinaryAuthority(`
    const {fork} = require('node:child_process');
    const {once} = require('node:events');
    const {createLoopPlusScheduler} = require(${JSON.stringify(require.resolve("../../loopPlusScheduler"))});
    const modulePath = ${JSON.stringify(require.resolve("./fixtures/loopPlusStorageClaimChild"))};
    const scheduler = createLoopPlusScheduler({maxConcurrency:1});
    scheduler.dispatch([{ subtaskId: 'plot', attemptId: 'plot-2' }]);
    const parent = { ...task('storage-restart'), schedulingMode: 'event_driven', loopPlus: scheduler.snapshot(),
      subTasks: [{id:'plot', title:'绘图', status:'running', launchReservation:{attemptId:'plot-2', state:'waiting'}}] };
    store.writeLoopTaskStore(parent.taskStoreFile, {tasks:[parent]});
    catalog.initializeLoopTaskIdentityCatalog(path.join(process.env.HOME,'owned'), () => new Map([[parent.taskStoreFile,[parent]]]));
    const catalogVersion = fs.statSync(catalogFile, {bigint:true}).ino;
    const children = [];
    function startHost() {
      const child = fork(modulePath, [], {stdio:['ignore','ignore','inherit','ipc']});
      children.push(child);
      const waiting = once(child, 'message').then(([message]) => message);
      child.send(parent);
      return {child, waiting};
    }
    (async () => {
      fs.writeFileSync(lock, 'another host', {flag:'wx'});
      try {
        const first = startHost();
        assert.equal(await first.waiting, 'waiting');
        const closed = once(first.child, 'exit');
        first.child.kill();
        await closed;
        assert.equal(store.readKnownOrdinaryLoopTaskRecord(parent.id, parent, true).subTasks[0].launchReservation.state, 'waiting');
        const hosts = [startHost(), startHost()];
        assert.deepEqual(await Promise.all(hosts.map(host => host.waiting)), ['waiting', 'waiting']);
        const results = hosts.map(host => once(host.child,'message').then(([message]) => message));
        const exits = hosts.map(host => once(host.child,'exit'));
        fs.unlinkSync(lock);
        assert.deepEqual((await Promise.all(results)).sort(), ['already-claimed', 'started']);
        assert.deepEqual(await Promise.all(exits), [[0,null],[0,null]]);
        const saved = store.readLoopTaskRecord(parent.id);
        assert.equal(saved.subTasks[0].launchReservation.state,'claimed');
        assert.equal(saved.status,'running');
        assert.equal(saved.loopPlus.reviewQueue.length,0);
        assert.equal(fs.statSync(catalogFile,{bigint:true}).ino,catalogVersion);
        assert.equal(store.updateLoopTaskRecord(parent.id,{subTasks:parent.subTasks}).subTasks[0].launchReservation.state,'claimed');
      } finally { for(const child of children) if(child.exitCode === null && !child.signalCode) child.kill(); }
    })().catch(error => {console.error(error);process.exitCode=1});
  `);
});

for (const release of ["before-acquire", "after-refusal"]) {
  test(`retention preserves valid tasks and siblings when an unknown writer lock releases ${release}`, () => {
    checkOrdinaryAuthority(`
      const a=task('retained'),b=task('sibling',a.taskStoreFile);
      store.writeLoopTaskStore(a.taskStoreFile,{tasks:[a,b]});
      catalog.initializeLoopTaskIdentityCatalog(path.join(process.env.HOME,'owned'),()=>new Map([[a.taskStoreFile,[a,b]]]));
      const before=fs.readFileSync(a.taskStoreFile,'utf8');
      fs.writeFileSync(lock,'another supported writer');
      const open=fs.openSync;let acquired=0;
      fs.openSync=(file,...args)=>{
        if(file===lock && ++acquired===1) {
          if(${JSON.stringify(release)}==='before-acquire') fs.unlinkSync(lock);
          else { try { return open(file,...args); } finally { fs.unlinkSync(lock); } }
        }
        return open(file,...args);
      };
      store.cleanupLoopTaskStoreRetention();fs.openSync=open;
      assert.equal(acquired,1,'one gate attempt for the file; never retry with a stale classification');
      assert.equal(fs.readFileSync(a.taskStoreFile,'utf8'),before);
      assert.deepEqual(store.readLoopTaskStore(a.taskStoreFile).tasks.map(t=>t.id),[a.id,b.id]);
      assert.equal(fs.existsSync(lock),false,'the other writer released its own lock');
      store.cleanupLoopTaskStoreRetention();
      assert.deepEqual(store.readLoopTaskStore(a.taskStoreFile).tasks.map(t=>t.id),[a.id,b.id]);
    `);
  });
}

test("a cold group chat can recover a pending or established ordinary source without store enumeration", () => {
  checkOrdinaryAuthority(`
    const pending = task('pending');
    const established = { ...task('established'), schedulingMode: 'classic', sessionId: 'original-session' };
    established.taskStoreFile = store.buildLoopTaskStoreFile(established.cli, established.workspaceKey, established.sessionId, established.id);
    const newer = { ...established, id: 'newer-task', status: 'completed', updatedAt: established.updatedAt + 1 };
    store.writeLoopTaskStore(pending.taskStoreFile, { tasks: [pending] });
    store.writeLoopTaskStore(established.taskStoreFile, { tasks: [newer, established] });
    delete require.cache[require.resolve(${JSON.stringify(storeModulePath)})];
    const cold = require(${JSON.stringify(storeModulePath)});
    fs.readdirSync = () => assert.fail('no store enumeration');
    for (const record of [pending, established, newer]) {
      assert.equal(cold.readKnownOrdinaryLoopTaskRecord(record.id), null);
      assert.equal(cold.readKnownOrdinaryLoopTaskRecord(record.id, {...record, workspaceKey:'foreign'}), null);
      const binding = { taskId: record.id, workspaceKey: record.workspaceKey, cli: record.cli, sessionId: record.sessionId };
      const recovered = cold.readKnownOrdinaryLoopTaskRecord(record.id, binding);
      assert.equal(recovered.id, record.id);
      assert.equal(recovered.status, record.status);
      assert.equal(recovered.taskStoreFile, record.taskStoreFile);
      assert.equal(cold.readKnownOrdinaryLoopTaskRecord(record.id).id, record.id);
    }
    assert.equal(cold.readKnownOrdinaryLoopTaskRecord('missing', { ...established, id: 'missing' }), null);
  `);
});

test("a cold pending binding reaches its native session only through a committed ordinary migration", () => {
  checkOrdinaryAuthority(`
    const pending = { ...task('pending-migration'), schedulingMode: 'classic' };
    const binding = { workspaceKey: pending.workspaceKey, cli: pending.cli, sessionId: null };
    const nativeSession = 'native-session';
    const target = store.buildLoopTaskStoreFile(pending.cli, pending.workspaceKey, nativeSession, pending.id);
    const unlinked = { ...pending, id: 'native-only', sessionId: nativeSession, taskStoreFile: target };
    store.writeLoopTaskStore(pending.taskStoreFile, { tasks: [pending] });
    store.writeLoopTaskStore(target, { tasks: [unlinked] });
    const moved = store.bindLoopTaskToSession(pending.id, nativeSession);
    assert.equal(moved?.taskStoreFile, target);
    assert.equal(fs.existsSync(pending.taskStoreFile), false);
    assert.deepEqual(catalog.locateOrdinaryLoopTaskMove(pending.id), { available: true, file: target });
    assert.deepEqual(catalog.locateOrdinaryLoopTaskMove(unlinked.id), { available: true, file: undefined });

    delete require.cache[require.resolve(${JSON.stringify(storeModulePath)})];
    const cold = require(${JSON.stringify(storeModulePath)});
    fs.readdirSync = () => assert.fail('the old binding must not enumerate stores');
    delete require.cache[require.resolve(${JSON.stringify(storeModulePath)})];
    const displayOnlyCold = require(${JSON.stringify(storeModulePath)});
    const displayed = displayOnlyCold.readKnownOrdinaryLoopTaskRecord(pending.id, binding, true);
    assert.equal(displayed?.taskStoreFile, target);
    const catalogSnapshot = fs.readFileSync(catalogFile, 'utf8');
    const catalogState = JSON.parse(catalogSnapshot);
    catalogState.ready = false;
    fs.writeFileSync(catalogFile, JSON.stringify(catalogState));
    assert.equal(displayOnlyCold.readKnownOrdinaryLoopTaskRecord(pending.id), null,
      'a display-only migration lookup must not establish an execution-path cache entry');
    fs.writeFileSync(catalogFile, catalogSnapshot);
    for (const displayOnly of [true, false]) {
      assert.equal(cold.readKnownOrdinaryLoopTaskRecord(unlinked.id, binding, displayOnly), null,
        'a task in the same native file needs its own migration');
      assert.equal(cold.readKnownOrdinaryLoopTaskRecord(pending.id, { ...binding, workspaceKey: 'foreign' }, displayOnly), null);
      assert.equal(cold.readKnownOrdinaryLoopTaskRecord(pending.id, { ...binding, cli: 'opencode' }, displayOnly), null);
      assert.equal(cold.readKnownOrdinaryLoopTaskRecord(pending.id, { ...binding, sessionId: 'unrelated' }, displayOnly), null);
      const recovered = cold.readKnownOrdinaryLoopTaskRecord(pending.id, binding, displayOnly);
      assert.equal(recovered?.id, pending.id);
      assert.equal(recovered?.cli, pending.cli);
      assert.equal(recovered?.sessionId, nativeSession);
      assert.equal(recovered?.taskStoreFile, target);
      assert.equal(cold.readKnownOrdinaryLoopTaskRecord(pending.id, { ...binding, sessionId: nativeSession }, displayOnly)?.id, pending.id);
      assert.equal(cold.readKnownOrdinaryLoopTaskRecord(unlinked.id, { ...binding, sessionId: nativeSession }, displayOnly)?.id, unlinked.id);
      assert.equal(cold.readKnownOrdinaryLoopTaskRecord(unlinked.id, binding, displayOnly), null,
        'a cached location does not prove a pending binding');
    }
  `);
});

test("committed old session paths prove only unambiguous bindings across multiple moves", () => {
  checkOrdinaryAuthority(`
    const pending = task('move-chain');
    const binding = { workspaceKey: pending.workspaceKey, cli: pending.cli };
    store.writeLoopTaskStore(pending.taskStoreFile, { tasks: [pending] });
    for (const sessionId of ['original-native', 'shared_name', 'last-native']) {
      assert.equal(store.bindLoopTaskToSession(pending.id, sessionId)?.sessionId, sessionId);
    }
    delete require.cache[require.resolve(${JSON.stringify(storeModulePath)})];
    const cold = require(${JSON.stringify(storeModulePath)});
    fs.readdirSync = () => assert.fail('the old binding must not enumerate stores');
    for (const displayOnly of [true, false]) {
      for (const sessionId of [null, 'original-native', 'last-native']) {
        assert.equal(cold.readKnownOrdinaryLoopTaskRecord(pending.id, { ...binding, sessionId }, displayOnly)?.sessionId, 'last-native');
      }
      for (const sessionId of ['shared_name', 'shared/name', 'unrelated']) {
        assert.equal(cold.readKnownOrdinaryLoopTaskRecord(pending.id, { ...binding, sessionId }, displayOnly), null);
      }
    }
  `);
});

test("known ordinary reads follow migration authority across stale host cache and sibling rewrites without enumeration", () => {
  checkOrdinaryAuthority(`
    const a=task('moving'),b=task('sibling',a.taskStoreFile);
    store.writeLoopTaskStore(a.taskStoreFile,{tasks:[a,b]});
    delete require.cache[require.resolve(${JSON.stringify(storeModulePath)})];
    const other=require(${JSON.stringify(storeModulePath)});
    assert.equal(other.readLoopTaskRecord(a.id).taskStoreFile,a.taskStoreFile);
    const target=store.getLoopTaskStoreSessionFile(a.workspaceKey,'codex','moved');
    const rename=fs.renameSync;
    fs.renameSync=(from,to)=>{if(to===a.taskStoreFile)throw Error('keep stale source');return rename(from,to)};
    const moved=store.updateLoopTaskRecord(a.id,{taskStoreFile:target,sessionId:'moved',finalSummary:'committed target'});
    fs.renameSync=rename;
    assert.equal(fs.existsSync(a.taskStoreFile),true);
    const readdir=fs.readdirSync;
    fs.readdirSync=()=>assert.fail('known fallback must not enumerate stores');
    assert.equal(other.readKnownOrdinaryLoopTaskRecord(a.id).finalSummary,'committed target');
    assert.equal(other.readKnownOrdinaryLoopTaskRecord(a.id).taskStoreFile,target);
    // A supported whole-source sibling write reintroduces the stale cache entry locally.
    store.writeLoopTaskStore(a.taskStoreFile,{tasks:[a,{...b,finalSummary:'sibling edit'}]});
    assert.equal(store.readKnownOrdinaryLoopTaskRecord(a.id).finalSummary,'committed target');
    fs.writeFileSync(lock,'unknown');
    assert.equal(store.readKnownOrdinaryLoopTaskRecord(a.id),null);
    assert.equal(other.readKnownOrdinaryLoopTaskRecord(a.id),null);
    assert.equal(other.readKnownOrdinaryLoopTaskRecord(a.id, undefined, true).finalSummary,'committed target');
    fs.unlinkSync(lock);
    const read=fs.readFileSync;
    fs.readFileSync=(file,...args)=>{if(file===target)throw Object.assign(Error('target unavailable'),{code:'EACCES'});return read(file,...args)};
    assert.equal(other.readKnownOrdinaryLoopTaskRecord(a.id),null,'unconfirmed target must not fall back');
    fs.readFileSync=read;
    const before=fs.readFileSync(target,'utf8');fs.writeFileSync(target,JSON.stringify({tasks:[b]}));
    assert.equal(other.readKnownOrdinaryLoopTaskRecord(a.id),null,'missing exact task must not fall back');
    fs.writeFileSync(target,before);
    const snapshot=fs.readFileSync(catalogFile,'utf8');fs.writeFileSync(catalogFile,'broken');
    assert.equal(other.readKnownOrdinaryLoopTaskRecord(a.id),null);fs.writeFileSync(catalogFile,snapshot);
    assert.equal(other.readKnownOrdinaryLoopTaskRecord(a.id).finalSummary,'committed target');
    fs.readdirSync=readdir;
  `);
});

for (const contentionStage of ["host-route", "store-resolution", "identity-check", "identity-commit"]) {
  test(`ordinary update retries ${contentionStage} contention with fresh task and sibling records`, () => {
    checkOrdinaryAuthority(`
      const current={...task('contended-update'),schedulingMode:'event_driven'};
      const sibling=task('sibling',current.taskStoreFile);
      store.writeLoopTaskStore(current.taskStoreFile,{tasks:[current,sibling]});
      catalog.initializeLoopTaskIdentityCatalog(path.join(process.env.HOME,'owned'),()=>new Map([[current.taskStoreFile,[current,sibling]]]));
      const stage=${JSON.stringify(contentionStage)};
      const holdLock=()=>fs.writeFileSync(lock,'concurrent writer',{flag:'wx'});
      const inspect=catalog.inspectLoopTaskIdentityOwnership,locate=catalog.locateOrdinaryLoopTaskMove,open=fs.openSync,wait=Atomics.wait;
      let inspections=0,releases=0;
      if(stage==='host-route') holdLock();
      if(stage==='store-resolution') catalog.locateOrdinaryLoopTaskMove=(...args)=>{
        catalog.locateOrdinaryLoopTaskMove=locate;
        holdLock();
        return locate(...args);
      };
      if(stage==='identity-check') catalog.inspectLoopTaskIdentityOwnership=(...args)=>{
        if(++inspections===2) holdLock();
        return inspect(...args);
      };
      if(stage==='identity-commit') fs.openSync=(file,...args)=>{
        if(file===lock) {
          fs.openSync=open;
          holdLock();
        }
        return open(file,...args);
      };
      Atomics.wait=()=>{
        Atomics.wait=wait;
        assert.equal(fs.readFileSync(lock,'utf8'),'concurrent writer');
        fs.unlinkSync(lock);
        releases++;
        store.writeLoopTaskStore(current.taskStoreFile,{tasks:[{...current,currentRound:2},{...sibling,finalSummary:'sibling update'}]});
        return 'timed-out';
      };
      const result=store.updateLoopTaskRecord(current.id,{status:'completed'});
      assert.equal(releases,1);
      assert.equal(result?.status,'completed');
      assert.equal(result?.currentRound,2);
      const fresh=store.readLoopTaskRecord(current.id);
      assert.equal(fresh?.status,'completed');
      assert.equal(fresh?.currentRound,2);
      assert.equal(store.readLoopTaskRecord(sibling.id)?.finalSummary,'sibling update');
      assert.equal(fs.existsSync(lock),false);
    `);
  });
}

test("ordinary update that contends at commit follows the migration published during the wait", () => {
  checkOrdinaryAuthority(`
    const current=task('move-during-wait');
    const source=current.taskStoreFile;
    const target=store.getLoopTaskStoreSessionFile(current.workspaceKey,'codex','moved');
    store.writeLoopTaskStore(source,{tasks:[current]});
    catalog.initializeLoopTaskIdentityCatalog(path.join(process.env.HOME,'owned'),()=>new Map([[source,[current]]]));
    const before=fs.readFileSync(source,'utf8');
    const open=fs.openSync,wait=Atomics.wait;
    fs.openSync=(file,...args)=>{
      if(file===lock) {
        fs.openSync=open;
        fs.writeFileSync(lock,'moving writer',{flag:'wx'});
      }
      return open(file,...args);
    };
    Atomics.wait=()=>{
      Atomics.wait=wait;
      fs.unlinkSync(lock);
      const moved={...current,taskStoreFile:target,sessionId:'moved',currentRound:2};
      assert.equal(catalog.commitLoopTaskIdentities(new Map([[target,[moved]]]),()=>{
        fs.mkdirSync(path.dirname(target),{recursive:true});
        fs.writeFileSync(target,JSON.stringify({tasks:[moved]}),{flag:'wx'});
        return true;
      },undefined,{atomicWrite:true,move:{taskId:current.id,sourceFile:source,sourceTasks:[],targetFile:target}}),true);
      return 'timed-out';
    };
    const result=store.updateLoopTaskRecord(current.id,{status:'completed'});
    assert.equal(result?.taskStoreFile,target);
    assert.equal(result?.currentRound,2);
    assert.equal(store.readLoopTaskRecord(current.id)?.status,'completed');
    assert.equal(store.readLoopTaskStore(target).tasks[0].status,'completed');
    assert.equal(fs.readFileSync(source,'utf8'),before);
  `);
});

test("repeated short-lived acquisition contention reaches the retry cap without writing", () => {
  checkOrdinaryAuthority(`
    const current=task('retry-cap');
    store.writeLoopTaskStore(current.taskStoreFile,{tasks:[current]});
    const before=fs.readFileSync(current.taskStoreFile,'utf8');
    const timestamp=performance.now();
    Object.defineProperty(performance,'now',{value:()=>timestamp});
    const open=fs.openSync;
    let attempts=0;
    fs.openSync=(file,...args)=>{
      if(file!==lock) return open(file,...args);
      attempts++;
      fs.closeSync(open(lock,'wx'));
      try { return open(file,...args); }
      finally { fs.unlinkSync(lock); }
    };
    assert.equal(store.updateLoopTaskRecord(current.id,{status:'completed'}),null);
    assert.equal(attempts,4);
    assert.equal(fs.readFileSync(current.taskStoreFile,'utf8'),before);
  `);
});

test("ordinary update rejects a stale file snapshot when the competing transaction finishes before lock acquisition", () => {
  checkOrdinaryAuthority(`
    const current=task('fast-writer');
    const sibling=task('sibling',current.taskStoreFile);
    store.writeLoopTaskStore(current.taskStoreFile,{tasks:[current,sibling]});
    const open=fs.openSync;
    fs.openSync=(file,...args)=>{
      if(file===lock) {
        fs.openSync=open;
        store.writeLoopTaskStore(current.taskStoreFile,{tasks:[{...current,currentRound:2},{...sibling,finalSummary:'new sibling state'}]});
      }
      return open(file,...args);
    };
    assert.throws(()=>store.updateLoopTaskRecord(current.id,{status:'completed'}),/update input changed before commit/);
    assert.equal(store.readLoopTaskRecord(current.id)?.status,'running');
    assert.equal(store.readLoopTaskRecord(current.id)?.currentRound,2);
    assert.equal(store.readLoopTaskRecord(sibling.id)?.finalSummary,'new sibling state');
  `);
});

for (const state of ["department-owned", "corrupt", "unready"]) {
  test(`ordinary update remains rejected when a released lock exposes ${state}`, () => {
    checkOrdinaryAuthority(`
      const current=task('refused-update');
      store.writeLoopTaskStore(current.taskStoreFile,{tasks:[current]});
      const before=fs.readFileSync(current.taskStoreFile,'utf8');
      const wait=Atomics.wait;
      let waits=0;
      fs.writeFileSync(lock,'concurrent writer',{flag:'wx'});
      Atomics.wait=()=>{
        waits++;
        fs.unlinkSync(lock);
        const root=path.join(process.env.HOME,'owned');
        const ownedFile=path.join(root,'loop-tasks.json');
        const state=${JSON.stringify(state)};
        catalog.initializeLoopTaskIdentityCatalog(root,()=>new Map([[ownedFile,[current]]]));
        if(state==='corrupt') fs.writeFileSync(catalogFile,'{broken');
        if(state==='unready') fs.writeFileSync(catalogFile,JSON.stringify({...JSON.parse(fs.readFileSync(catalogFile,'utf8')),ready:false}));
        return 'timed-out';
      };
      assert.equal(store.updateLoopTaskRecord(current.id,{status:'completed'}),null);
      assert.equal(store.updateLoopTaskRecord(current.id,{status:'completed'}),null);
      Atomics.wait=wait;
      assert.equal(waits,1);
      assert.equal(fs.readFileSync(current.taskStoreFile,'utf8'),before);
    `);
  });
}

test("ordinary update never replays an uncertain write even when publication throws a lock-shaped error", () => {
  checkOrdinaryAuthority(`
    const current=task('uncertain-update');
    store.writeLoopTaskStore(current.taskStoreFile,{tasks:[current]});
    catalog.initializeLoopTaskIdentityCatalog(path.join(process.env.HOME,'owned'),()=>new Map([[current.taskStoreFile,[current]]]));
    const target=store.getLoopTaskStoreSessionFile(current.workspaceKey,'codex','target');
    const fault=Object.assign(new Error('publication failed'),{code:'EEXIST',syscall:'open',path:lock});
    const rename=fs.renameSync,open=fs.openSync;
    let gateAttempts=0,catalogWrites=0,storeWrites=0;
    fs.openSync=(file,...args)=>{
      if(file===lock) gateAttempts++;
      return open(file,...args);
    };
    fs.renameSync=(source,target)=>{
      if(target===catalogFile && ++catalogWrites===2) throw fault;
      if(target!==catalogFile) storeWrites++;
      return rename(source,target);
    };
    assert.throws(()=>store.updateLoopTaskRecord(current.id,{status:'completed',taskStoreFile:target,sessionId:'target'}),error=>error===fault);
    assert.equal(gateAttempts,1);
    assert.equal(storeWrites,1);
    assert.equal(JSON.parse(fs.readFileSync(target,'utf8')).tasks[0].status,'completed');
    assert.equal(JSON.parse(fs.readFileSync(catalogFile,'utf8')).ready,false);
    assert.equal(store.readLoopTaskRecord(current.id),null);
    const binding = { workspaceKey: current.workspaceKey, cli: current.cli, sessionId: null };
    delete require.cache[require.resolve(${JSON.stringify(storeModulePath)})];
    const cold = require(${JSON.stringify(storeModulePath)});
    assert.equal(cold.readKnownOrdinaryLoopTaskRecord(current.id, binding, true), null, 'an unpublished target is unavailable for display');
    assert.equal(cold.readKnownOrdinaryLoopTaskRecord(current.id, binding), null, 'an unpublished target cannot authorize continuation');
  `);
});

test("ordinary task update emits classified identity-lock and owner-transaction failures", async (t) => {
  const logger = require("../../logger") as typeof import("../../logger");
  await logger.initLogger();
  logger.setDebugLogging(false);
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  await store.cleanupLoopTaskStoreRetention();
  const logFile = path.join(testHome, ".sinitek_cli", "logs", `sinitek-cli.${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}-${String(new Date().getDate()).padStart(2, "0")}.log`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const originalError = console.error;
  t.after(() => { console.error = originalError; });
  console.error = () => undefined;

  const identityDirectory = path.join(testHome, ".sinitek_cli", "loop-task-identities");
  fs.writeFileSync(path.join(identityDirectory, "transaction.lock"), "unknown");
  const original = fs.readFileSync(task.taskStoreFile, "utf8");
  assert.equal(store.updateLoopTaskRecord(task.id, { finalSummary: "lock" }), null);
  assert.equal(fs.readFileSync(task.taskStoreFile, "utf8"), original);
  assert.equal(fs.readFileSync(path.join(identityDirectory, "transaction.lock"), "utf8"), "unknown");
  try {
    assert.throws(() => store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] }),
      (error: unknown) => error instanceof store.OrdinaryUpdateIdentityLockBusy);
    assert.equal(fs.readFileSync(task.taskStoreFile, "utf8"), original);
  } finally {
    fs.unlinkSync(path.join(identityDirectory, "transaction.lock"));
  }

  const departmentRoot = path.join(testHome, ".sinitek_cli", "owned-tasks");
  fs.mkdirSync(departmentRoot);
  const identities = require("../../loopTaskIdentityCatalog") as typeof import("../../loopTaskIdentityCatalog");
  const ownedTaskFile = path.join(departmentRoot, "loop-tasks.json");
  identities.initializeLoopTaskIdentityCatalog(departmentRoot, () => new Map([[ownedTaskFile, [{ id: task.id }]]]));
  assert.equal(identities.inspectLoopTaskIdentityOwnership(task.id), "department-owned");
  assert.throws(() => store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] }), /Controlled task identities require owner transactions/);
  await logger.logError("fixture-log-write-barrier");

  const entries = fs.readFileSync(logFile, "utf8").split("\n").filter((line) => line.includes(" | "))
    .map((line) => ({ event: line.split("] ")[2].split(" | ")[0], data: JSON.parse(line.slice(line.indexOf(" | ") + 3)) }));
  assert.equal(entries.some((entry) => entry.event === "loop-task-store-update-rejected"
    && entry.data.stage === "host-route" && entry.data.reason === "identity-lock-present"), true);
  assert.equal(entries.some((entry) => entry.event === "loop-task-store-write-error"
    && entry.data.stage === "identity-check" && entry.data.reason === "department-owned"), true);
});

test("retention holds the writer gate from authority classification through cleanup and reads one catalog per file batch", () => {
  checkOrdinaryAuthority(`
    const a=task('batch-0');const tasks=Array.from({length:24},(_,i)=>task('batch-'+i,a.taskStoreFile));
    store.writeLoopTaskStore(a.taskStoreFile,{tasks});
    catalog.initializeLoopTaskIdentityCatalog(path.join(process.env.HOME,'owned'),()=>new Map([[a.taskStoreFile,tasks]]));
    const read=fs.readFileSync,open=fs.openSync;let catalogReads=0,gateAttempts=0,competingWrites=0;
    fs.openSync=(file,...args)=>{if(file===lock)gateAttempts++;return open(file,...args)};
    fs.readFileSync=(file,...args)=>{
      if(file===catalogFile)catalogReads++;
      const bytes=read(file,...args);
      if(file===a.taskStoreFile) {
        // A competing supported migration cannot change authority after this read
        // but before destructive filtering/replacement. No reentrant gate is allowed.
        assert.equal(fs.existsSync(lock),true);
        assert.throws(()=>catalog.commitLoopTaskIdentities(new Map([[a.taskStoreFile,[]]]),()=>{competingWrites++;return true}),e=>e.code==='EEXIST');
      }
      return bytes;
    };
    store.cleanupLoopTaskStoreRetention();fs.readFileSync=read;fs.openSync=open;
    assert.equal(competingWrites,0);assert.equal(gateAttempts,2,'one retention gate plus the rejected competing writer');
    assert.equal(catalogReads,1,'24 tasks share one current snapshot, including publication');
    assert.deepEqual(store.readLoopTaskStore(a.taskStoreFile).tasks.map(t=>t.id),tasks.map(t=>t.id));
    // A later complete transaction is visible in the next call, never a cached snapshot.
    const destination=store.getLoopTaskStoreSessionFile(a.workspaceKey,'codex','next');
    store.updateLoopTaskRecord(a.id,{taskStoreFile:destination,sessionId:'next'});
    store.cleanupLoopTaskStoreRetention();
    assert.equal(store.readKnownOrdinaryLoopTaskRecord(a.id).taskStoreFile,destination);
    assert.equal(store.readLoopTaskStore(a.taskStoreFile).tasks.some(t=>t.id===a.id),false);
  `);
});

test("撤销验收及原因经过实际文件存储和冷加载后保留", () => {
  const { createLoopPlusScheduler } = require("../../loopPlusScheduler") as typeof import("../../loopPlusScheduler");
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ subtaskId: "obsolete", attemptId: "old-1" }]);
  scheduler.finish({ subtaskId: "obsolete", attemptId: "old-1", outcome: "completed" });
  const { eventId, acceptancePolicyVersion } = scheduler.prepareReviewBatch(4).items[0];
  assert.equal(scheduler.submitReviewBatch([eventId], [{
    eventId, acceptance: "cancelled", acceptancePolicyVersion, reason: "用户取消旧需求",
  }]).ok, true);
  const task = { ...createTask(), schedulingMode: "event_driven" as const, loopPlus: scheduler.snapshot() };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const loaded = coldStore().readLoopTaskStore(task.taskStoreFile).tasks[0];
  const restored = createLoopPlusScheduler({ snapshot: loaded.loopPlus as ReturnType<typeof scheduler.snapshot> });
  assert.equal(restored.wait().view.visibleReviewCount, 0);
  assert.equal(restored.snapshot().seenAttempts[0].acceptance, "cancelled");
  assert.equal(restored.snapshot().seenAttempts[0].acceptanceReason, "用户取消旧需求");
});

test("per-call read failures do not share causes across interleaved reads", () => {
  checkOrdinaryAuthority(`
    const readable = task('readable');
    store.writeLoopTaskStore(readable.taskStoreFile, { tasks: [readable] });
    let successNotified = false;
    const loaded = store.readLoopTaskRecord(readable.id, { onUnavailable() { successNotified = true; } });
    assert.equal(successNotified, false);
    assert.equal(loaded.status, 'running');

    const readFile = fs.readFileSync;
    let reads = 0;
    fs.readFileSync = (file, ...args) => {
      if (file === readable.taskStoreFile && ++reads > 1) {
        const error = new Error('SYNTHETIC_READ_BODY /tmp/secret');
        error.code = 'EIO';
        throw error;
      }
      return readFile(file, ...args);
    };
    let readFailure;
    try {
      assert.equal(store.readLoopTaskRecord(readable.id, { onUnavailable(reason) { readFailure = reason; } }), null);
    } finally { fs.readFileSync = readFile; }
    assert.equal(readFailure, 'store-read-rejected');
    assert.equal(String(readFailure).includes('SYNTHETIC'), false);

    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(lock, 'held');
    const exists = fs.existsSync;
    let nestedReason;
    let outerReason;
    let armed = true;
    fs.existsSync = (file) => {
      const present = exists(file);
      if (armed && file === lock && present) {
        armed = false;
        fs.unlinkSync(lock);
        store.readLoopTaskRecord('missing-b', { onUnavailable(reason) { nestedReason = reason; } });
        fs.writeFileSync(lock, 'held');
        return true;
      }
      return exists(file);
    };
    try {
      assert.equal(store.readLoopTaskRecord('missing-a', { onUnavailable(reason) { outerReason = reason; } }), null);
    } finally { fs.existsSync = exists; }
    assert.equal(nestedReason, 'task-not-found');
    assert.equal(outerReason, 'identity-lock-present');
    fs.unlinkSync(lock);

  `);
});

test("task-not-found requires a finished candidate scan and does not hide a discovery failure", (t) => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const root = path.join(testHome, ".sinitek_cli", "loop-tasks");
  const blocked = path.join(root, "blocked-candidate");
  fs.mkdirSync(blocked);
  const logs: Array<{ event: string; data: unknown }> = [];
  const logger = require("../../logger") as typeof import("../../logger");
  t.mock.method(logger, "logError", (event: string, data?: unknown) => {
    logs.push({ event, data });
    return Promise.resolve();
  });
  const originalReaddir = fs.readdirSync;
  const originalRead = fs.readFileSync;
  const readdirMock = t.mock.method(fs, "readdirSync", originalReaddir);
  const readMock = t.mock.method(fs, "readFileSync", originalRead);
  const assertSafe = (text: string, extra: string[] = []) => {
    for (const secret of ["SYNTHETIC", "/tmp", "private", "Error", blocked, task.taskStoreFile, ...extra]) {
      assert.equal(text.includes(secret), false, secret);
    }
  };
  try {
    let missingReason: string | undefined;
    assert.equal(coldStore().readLoopTaskRecord("complete-scan-absent", {
      onUnavailable(reason) { missingReason = reason; },
    }), null);
    assert.equal(missingReason, "task-not-found");
    assert.equal(logs.some((entry) => entry.event === "loop-task-store-readdir-error"), false);

    const scanError = Object.assign(new Error("SYNTHETIC_SCAN_BODY /tmp/private-scan"), { code: "EACCES" });
    readdirMock.mock.mockImplementation(((file: fs.PathLike, ...args: unknown[]) => {
      if (String(file) === blocked) throw scanError;
      return originalReaddir(file, ...(args as []));
    }) as typeof fs.readdirSync);
    logs.length = 0;
    let scanReason: string | undefined;
    assert.equal(coldStore().readLoopTaskRecord(task.id, {
      onUnavailable(reason) { scanReason = reason; },
    }), null);
    assert.equal(scanReason, "candidate-scan-unavailable");
    assert.notEqual(scanReason, "task-not-found");
    assert.ok(logs.some((entry) => entry.event === "loop-task-store-readdir-error"));
    assertSafe(JSON.stringify(logs));

    readdirMock.mock.mockImplementation(originalReaddir);
    const target = store.getLoopTaskStoreSessionFile(task.workspaceKey, task.cli, "authoritative-move");
    const moved = store.updateLoopTaskRecord(task.id, {
      taskStoreFile: target, sessionId: "authoritative-move", finalSummary: "committed target",
    });
    assert.equal(moved?.taskStoreFile, target);
    readdirMock.mock.mockImplementation(((file: fs.PathLike, ...args: unknown[]) => {
      if (String(file) === root || String(file) === blocked) throw scanError;
      return originalReaddir(file, ...(args as []));
    }) as typeof fs.readdirSync);
    logs.length = 0;
    let moveNotified = false;
    const loaded = coldStore().readLoopTaskRecord(task.id, { onUnavailable() { moveNotified = true; } });
    assert.equal(moveNotified, false);
    assert.equal(loaded?.finalSummary, "committed target");
    assert.equal(loaded?.taskStoreFile, target);
    assert.equal(logs.some((entry) => entry.event === "loop-task-store-readdir-error"), false);

    readdirMock.mock.mockImplementation(originalReaddir);
    const older = createTask();
    older.updatedAt = 10;
    const hiddenFile = store.getLoopTaskStoreSessionFile(older.workspaceKey, older.cli, "hidden-candidate");
    store.writeLoopTaskStore(older.taskStoreFile, { tasks: [older] });
    const hiddenTask = createTask();
    hiddenTask.taskStoreFile = hiddenFile;
    hiddenTask.updatedAt = older.updatedAt + 50;
    store.writeLoopTaskStore(hiddenFile, { tasks: [hiddenTask] });
    const storeError = Object.assign(new Error("SYNTHETIC_STORE_BODY /tmp/private-store"), { code: "EIO" });
    readMock.mock.mockImplementation(((file: fs.PathLike, ...args: unknown[]) => {
      if (String(file) === hiddenFile) throw storeError;
      return originalRead(file, ...(args as []));
    }) as typeof fs.readFileSync);
    logs.length = 0;
    let storeReason: string | undefined;
    assert.equal(coldStore().readLoopTaskRecord(older.id, {
      onUnavailable(reason) { storeReason = reason; },
    }), null);
    assert.equal(storeReason, "store-read-rejected");
    assert.notEqual(storeReason, "task-not-found");
    assertSafe(JSON.stringify(logs), [hiddenFile, older.taskStoreFile]);
  } finally {
    readdirMock.mock.restore();
    readMock.mock.restore();
  }
});

test("partial legacy scan stops before migration and a cache hit does not reparse stores", (t) => {
  const { getLegacyLoopStoragePaths } = require("../../loopLegacyMigration") as typeof import("../../loopLegacyMigration");
  const legacy = getLegacyLoopStoragePaths(path.join(testHome, ".sinitek_cli"));
  const legacyTask = createTask();
  const migratedPath = legacyTask.taskStoreFile;
  const legacyFile = path.join(legacy.taskStoreDir, "kept", "lobster-tasks.json");
  const emptyDir = path.join(legacy.taskStoreDir, "empty-child");
  const blocked = path.join(legacy.taskStoreDir, "blocked");
  const legacyBytes = JSON.stringify({ tasks: [{ ...legacyTask, taskStoreFile: legacyFile }] });
  fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
  fs.mkdirSync(emptyDir, { recursive: true });
  fs.mkdirSync(blocked, { recursive: true });
  fs.writeFileSync(legacyFile, legacyBytes, "utf8");
  const communicationDir = legacy.communicationDir;
  fs.mkdirSync(communicationDir, { recursive: true });
  fs.writeFileSync(path.join(communicationDir, "keep.txt"), "keep", "utf8");
  const logs: Array<{ event: string; data: unknown }> = [];
  const logger = require("../../logger") as typeof import("../../logger");
  t.mock.method(logger, "logError", (event: string, data?: unknown) => {
    logs.push({ event, data });
    return Promise.resolve();
  });
  const originalReaddir = fs.readdirSync;
  const originalRead = fs.readFileSync;
  const originalRmdir = fs.rmdirSync;
  const scanError = Object.assign(new Error("SYNTHETIC_SCAN_BODY /tmp/private-legacy prompt=secret token=abc"), { code: "EACCES" });
  let failLegacyScan = true;
  let allowCleanup = false;
  const readdirMock = t.mock.method(fs, "readdirSync", ((file: fs.PathLike, ...args: unknown[]) => {
    if (failLegacyScan && String(file) === blocked) throw scanError;
    return originalReaddir(file, ...(args as []));
  }) as typeof fs.readdirSync);
  const rmdirMock = t.mock.method(fs, "rmdirSync", ((dir: fs.PathLike, ...args: unknown[]) => {
    if (!allowCleanup && String(dir) === emptyDir) throw new Error("empty legacy directory was cleaned");
    return originalRmdir(dir, ...(args as []));
  }) as typeof fs.rmdirSync);
  const assertSafe = (text: string) => {
    for (const secret of ["SYNTHETIC", "/tmp", "private", "prompt", "token", "secret", blocked, legacyFile]) {
      assert.equal(text.includes(secret), false, secret);
    }
  };
  try {
    logs.length = 0;
    let partialReason: string | undefined;
    assert.equal(store.readLoopTaskRecord(legacyTask.id, {
      onUnavailable(reason) { partialReason = reason; },
    }), null);
    assert.equal(partialReason, "candidate-scan-unavailable");
    assert.notEqual(partialReason, "task-not-found");
    assert.equal(fs.readFileSync(legacyFile, "utf8"), legacyBytes);
    assert.equal(fs.existsSync(emptyDir), true);
    assert.equal(fs.existsSync(path.join(communicationDir, "keep.txt")), true);
    assert.equal(fs.existsSync(migratedPath), false);
    assertSafe(JSON.stringify(logs));

    failLegacyScan = false;
    allowCleanup = true;
    const migrated = store.readLoopTaskRecord(legacyTask.id);
    assert.equal(migrated?.taskStoreFile, migratedPath);
    assert.equal(fs.existsSync(legacyFile), false);

    const movedTask = createTask();
    store.writeLoopTaskStore(movedTask.taskStoreFile, { tasks: [movedTask] });
    const movedTarget = store.getLoopTaskStoreSessionFile(movedTask.workspaceKey, movedTask.cli, "committed-legacy-scan");
    const moved = store.updateLoopTaskRecord(movedTask.id, {
      taskStoreFile: movedTarget, sessionId: "committed-legacy-scan", finalSummary: "committed target",
    });
    assert.equal(moved?.taskStoreFile, movedTarget);
    fs.mkdirSync(blocked, { recursive: true });
    const retainedLegacy = path.join(legacy.taskStoreDir, "retained", "lobster-tasks.json");
    const retainedTask = createTask();
    const retainedBytes = JSON.stringify({ tasks: [{ ...retainedTask, taskStoreFile: retainedLegacy }] });
    fs.mkdirSync(path.dirname(retainedLegacy), { recursive: true });
    fs.writeFileSync(retainedLegacy, retainedBytes, "utf8");
    failLegacyScan = true;
    let moveNotified = false;
    const loaded = store.readLoopTaskRecord(movedTask.id, { onUnavailable() { moveNotified = true; } });
    assert.equal(moveNotified, false);
    assert.equal(loaded?.finalSummary, "committed target");
    assert.equal(loaded?.taskStoreFile, movedTarget);
    assert.equal(fs.readFileSync(retainedLegacy, "utf8"), retainedBytes);

    const cached = createTask();
    const sibling = createTask();
    store.writeLoopTaskStore(cached.taskStoreFile, { tasks: [cached] });
    store.writeLoopTaskStore(sibling.taskStoreFile, { tasks: [sibling] });
    let siblingReads = 0;
    const readMock = t.mock.method(fs, "readFileSync", ((file: fs.PathLike, ...args: unknown[]) => {
      if (String(file) === sibling.taskStoreFile) siblingReads += 1;
      return originalRead(file, ...(args as []));
    }) as typeof fs.readFileSync);
    logs.length = 0;
    let cacheReason: string | undefined;
    assert.equal(store.readLoopTaskRecord(cached.id, {
      onUnavailable(reason) { cacheReason = reason; },
    }), null);
    assert.equal(cacheReason, "candidate-scan-unavailable");
    assert.equal(siblingReads, 0);
    assertSafe(JSON.stringify(logs));
    readMock.mock.restore();
  } finally {
    failLegacyScan = false;
    allowCleanup = true;
    readdirMock.mock.restore();
    rmdirMock.mock.restore();
  }
});

test("a one-time legacy rename failure still resolves the migrated target on the next read", () => {
  checkOrdinaryAuthority(`
    const legacy = require(${JSON.stringify(require.resolve("../../loopLegacyMigration"))});
    const logger = require(${JSON.stringify(require.resolve("../../logger"))});
    const logs = [];
    logger.logError = (event, data) => { logs.push({ event, data }); return Promise.resolve(); };
    const legacyFile = legacy.getLegacyLoopStoragePaths(path.join(process.env.HOME, ".sinitek_cli")).taskStoreFlatFile;
    const record = task("legacy-rename-once");
    const target = record.taskStoreFile;
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    fs.writeFileSync(legacyFile, JSON.stringify({ tasks: [{ ...record, taskStoreFile: legacyFile }] }));
    const rename = fs.renameSync;
    let failed = false;
    fs.renameSync = (from, to) => {
      if (!failed && String(to) === target) {
        failed = true;
        throw Object.assign(new Error("SYNTHETIC_RENAME /tmp/private prompt=secret token=abc"), { code: "EIO" });
      }
      return rename(from, to);
    };
    let firstReason;
    const first = store.readLoopTaskRecord(record.id, { onUnavailable(reason) { firstReason = reason; } });
    assert.equal(firstReason, undefined);
    assert.equal(first && first.taskStoreFile, legacyFile);
    assert.equal(fs.existsSync(legacyFile), true);
    assert.equal(fs.existsSync(target), false);
    fs.renameSync = rename;
    const unrelated = task("unrelated-eio");
    store.writeLoopTaskStore(unrelated.taskStoreFile, { tasks: [unrelated] });
    const readFile = fs.readFileSync;
    let unrelatedReads = 0;
    fs.readFileSync = (file, ...args) => {
      if (String(file) === unrelated.taskStoreFile) {
        unrelatedReads += 1;
        throw Object.assign(new Error("SYNTHETIC_CANDIDATE /tmp/faulty prompt=secret token=abc"), { code: "EIO" });
      }
      return readFile(file, ...args);
    };
    let secondReason;
    const second = store.readLoopTaskRecord(record.id, { onUnavailable(reason) { secondReason = reason; } });
    fs.readFileSync = readFile;
    assert.equal(secondReason, undefined);
    assert.equal(unrelatedReads, 0);
    assert.ok(second);
    assert.equal(second.taskStoreFile, target);
    assert.notEqual(secondReason, "task-not-found");
    assert.equal(fs.existsSync(legacyFile), false);
    assert.equal(readFile(target, "utf8").includes(record.id), true);
    const text = JSON.stringify(logs);
    for (const secret of ["SYNTHETIC", "/tmp", "private", "prompt", "token", "secret", legacyFile, target]) {
      assert.equal(text.includes(secret), false, secret);
    }
  `);
});

test("a strict legacy directory scan throws the original error and a tolerant read stays unavailable", () => {
  checkOrdinaryAuthority(`
    const legacy = require(${JSON.stringify(require.resolve("../../loopLegacyMigration"))});
    const logger = require(${JSON.stringify(require.resolve("../../logger"))});
    const logs = [];
    logger.logError = (event, data) => { logs.push({ event, data }); return Promise.resolve(); };
    const root = legacy.getLegacyLoopStoragePaths(path.join(process.env.HOME, ".sinitek_cli")).taskStoreDir;
    const blocked = path.join(root, "blocked");
    const emptyDir = path.join(root, "empty-child");
    const legacyFile = path.join(root, "kept", "lobster-tasks.json");
    const record = task("strict-legacy-scan");
    const bytes = JSON.stringify({ tasks: [{ ...record, taskStoreFile: legacyFile }] });
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    fs.mkdirSync(emptyDir, { recursive: true });
    fs.mkdirSync(blocked, { recursive: true });
    fs.writeFileSync(legacyFile, bytes, "utf8");
    const original = fs.readdirSync;
    const scanError = Object.assign(new Error("SYNTHETIC_STRICT_SCAN /tmp/private prompt=secret token=abc"), { code: "EIO" });
    fs.readdirSync = (file, ...args) => {
      if (String(file) === blocked) throw scanError;
      return original(file, ...args);
    };
    let strictReason;
    assert.throws(() => store.readLoopTaskRecord(record.id, {
      throwOnError: true,
      onUnavailable(reason) { strictReason = reason; },
    }), (error) => error === scanError);
    assert.equal(strictReason, undefined);
    let ordinaryReason;
    assert.equal(store.readLoopTaskRecord(record.id, {
      onUnavailable(reason) { ordinaryReason = reason; },
    }), null);
    assert.equal(ordinaryReason, "candidate-scan-unavailable");
    assert.notEqual(ordinaryReason, "task-not-found");
    assert.equal(fs.readFileSync(legacyFile, "utf8"), bytes);
    assert.equal(fs.existsSync(emptyDir), true);
    assert.equal(fs.existsSync(record.taskStoreFile), false);
    fs.readdirSync = original;
    const text = JSON.stringify(logs);
    for (const secret of ["SYNTHETIC", "/tmp", "private", "prompt", "token", "secret", blocked, legacyFile]) {
      assert.equal(text.includes(secret), false, secret);
    }
  `);
});

test("a cold read returns a target committed during discovery without parsing an unreadable candidate", () => {
  checkOrdinaryAuthority(`
    const legacy = require(${JSON.stringify(require.resolve("../../loopLegacyMigration"))});
    const logger = require(${JSON.stringify(require.resolve("../../logger"))});
    const logs = [];
    logger.logError = (event, data) => { logs.push({ event, data }); return Promise.resolve(); };
    const legacyFile = legacy.getLegacyLoopStoragePaths(path.join(process.env.HOME, ".sinitek_cli")).taskStoreFlatFile;
    const record = task("legacy-cold-migrate");
    const target = record.taskStoreFile;
    const unrelated = task("unrelated-cold-eio");
    store.writeLoopTaskStore(unrelated.taskStoreFile, { tasks: [unrelated] });
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    fs.writeFileSync(legacyFile, JSON.stringify({ tasks: [{ ...record, taskStoreFile: legacyFile }] }));
    const readFile = fs.readFileSync;
    let unrelatedReads = 0;
    fs.readFileSync = (file, ...args) => {
      if (String(file) === unrelated.taskStoreFile) {
        unrelatedReads += 1;
        throw Object.assign(new Error("SYNTHETIC_COLD /tmp/faulty prompt=secret token=abc"), { code: "EIO" });
      }
      return readFile(file, ...args);
    };
    let reason;
    const loaded = store.readLoopTaskRecord(record.id, { onUnavailable(next) { reason = next; } });
    fs.readFileSync = readFile;
    assert.equal(reason, undefined);
    assert.equal(unrelatedReads, 0);
    assert.ok(loaded);
    assert.equal(loaded.id, record.id);
    assert.equal(loaded.taskStoreFile, target);
    assert.equal(fs.existsSync(legacyFile), false);
    assert.equal(readFile(target, "utf8").includes(record.id), true);
    const text = JSON.stringify(logs);
    for (const secret of ["SYNTHETIC", "/tmp", "faulty", "prompt", "token", "secret", legacyFile, target, unrelated.taskStoreFile]) {
      assert.equal(text.includes(secret), false, secret);
    }
  `);
});

test("reads retired history without updating it or migrating its legacy source", () => {
  const logger = require("../../logger");
  const originalLogError = logger.logError;
  logger.logError = () => Promise.resolve();
  try {
  const record = createTask();
  const currentBytes = JSON.stringify({ tasks: [{ ...record, department: { role: "director" } }] });
  store.writeLoopTaskStore(record.taskStoreFile, { tasks: [record] });
  fs.mkdirSync(path.dirname(record.taskStoreFile), { recursive: true });
  fs.writeFileSync(record.taskStoreFile, currentBytes, "utf8");
  assert.equal(store.readLoopTaskStoreResult(record.taskStoreFile).ok, true);
  assert.equal(store.updateLoopTaskRecord(record.id, { status: "running" }), null);
  assert.equal(fs.readFileSync(record.taskStoreFile, "utf8"), currentBytes);

  const legacy = require("../../loopLegacyMigration");
  const legacyFile = legacy.getLegacyLoopStoragePaths(path.join(testHome, ".sinitek_cli")).taskStoreFlatFile;
  const legacyBytes = JSON.stringify({ tasks: [{ ...record, id: `${record.id}-legacy`, taskStoreFile: legacyFile, departmentInvalid: true }] });
  const legacyTarget = store.buildLoopTaskStoreFile(record.cli, record.workspaceKey, record.sessionId ?? null, `${record.id}-legacy`);
  fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
  fs.writeFileSync(legacyFile, legacyBytes, "utf8");
  assert.equal(store.listLoopTaskStoreFiles().includes(legacyFile), true);
  assert.equal(fs.readFileSync(legacyFile, "utf8"), legacyBytes);
  assert.equal(fs.existsSync(legacyTarget), false);
  } finally {
    logger.logError = originalLogError;
  }
});

test("需求12 classic attempt、共享完成回执和待投递补充跨重载且拒绝过期确认", () => {
  const task = createTask();
  const { loopOrphanNotice, orphanNoticePatch } = require("../../loopOrphanNotice") as typeof import("../../loopOrphanNotice");
  task.sessionId = "original-main-session";
  task.subTasks = [{ id: "orphan", title: "orphan", status: "running", classicAttemptId: "attempt-current",
    classicAttemptPhase: "finishing", lastStartedAt: 1 }];
  task.loopPlusAttemptCompletionReceipts = [{ subtaskId: "orphan", attemptId: "attempt-current", detail: "匹配回执" }];
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });
  const before = coldStore().readLoopTaskRecord(task.id)!;
  assert.equal(before.subTasks[0].classicAttemptPhase, "finishing");
  assert.equal(before.subTasks[0].classicAttemptId, "attempt-current");
  assert.equal(before.loopPlusAttemptCompletionReceipts?.[0].detail, "匹配回执");
  const notice = loopOrphanNotice(before, "orphan", "attempt-current");
  const completed = store.updateLoopTaskRecord(task.id, {
    ...orphanNoticePatch(before, [notice]),
    subTasks: [{ ...before.subTasks[0], status: "completed", classicAttemptPhase: undefined }],
  }, { expectedOrdinaryRun: { taskStoreFile: before.taskStoreFile, updatedAt: before.updatedAt } })!;
  assert.equal(completed.status, "running");
  const restarted = coldStore().readLoopTaskRecord(task.id)!;
  assert.equal(restarted.loopOrphanNotices?.[0].key, notice.key);
  assert.equal(restarted.loopOrphanNotices?.[0].delivered, undefined);
  assert.equal(restarted.supplementalRequirements?.[0], notice.text);
  assert.equal(store.updateLoopTaskRecord(task.id, { loopOrphanNotices: [{ ...notice, delivered: true }] }, {
    expectedOrdinaryRun: { taskStoreFile: before.taskStoreFile, updatedAt: before.updatedAt },
  }), null, "过期确认不能覆盖并发修改");
  assert.equal(coldStore().readLoopTaskRecord(task.id)?.loopOrphanNotices?.[0].delivered, undefined);
  const ack = store.updateLoopTaskRecord(task.id, { loopOrphanNotices: [{ ...notice, delivered: true }] }, {
    expectedOrdinaryRun: { taskStoreFile: restarted.taskStoreFile, updatedAt: restarted.updatedAt },
  });
  assert.equal(ack?.loopOrphanNotices?.[0].delivered, true);
});


test("Loop+ preserves historical and archived reports while materializing committed report content", t => {
  const taskId = "review-report-ownership";
  const eventId = "finish:任务:attempt";
  const oldBody = "历史验收报告";
  const archiveBody = "并行验收的初始意见";
  const committedBody = "主任务确认的修复与复验要求";
  const legacy = path.join(store.getLoopCommunicationPaths(taskId).dir, "reviews", Buffer.from(eventId).toString("base64url") + ".md");
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.writeFileSync(legacy, oldBody);
  const archived = store.archiveLoopPlusReviewerReport(taskId, eventId, archiveBody);
  const committed = store.ensureLoopPlusReviewReport(taskId, eventId, committedBody);
  assert.equal(new Set([legacy, archived, committed]).size, 3);
  assert.equal(fs.readFileSync(legacy, "utf8"), oldBody);
  assert.equal(fs.readFileSync(archived, "utf8"), archiveBody);
  assert.equal(fs.readFileSync(committed, "utf8"), committedBody);

  const rename = t.mock.method(fs, "renameSync");
  assert.equal(store.archiveLoopPlusReviewerReport(taskId, eventId, archiveBody), archived);
  assert.equal(store.ensureLoopPlusReviewReport(taskId, eventId, committedBody), committed);
  assert.equal(rename.mock.callCount(), 0);
  fs.writeFileSync(committed, "被替换的正文");
  assert.equal(store.ensureLoopPlusReviewReport(taskId, eventId, committedBody), committed);
  assert.equal(rename.mock.callCount(), 1);
  assert.equal(fs.readFileSync(committed, "utf8"), committedBody);
});

test("经典 Loop 旧版续跑残留中止摘要不会在失联核对时变成新停止，提交须命中同一版本", () => {
  const original = { ...createTask(), finalSummary: "用户已从 Loop 群聊 中止任务。" };
  assert.equal(store.normalizeLoopTaskRecord({ ...original, status: "stopped" })?.userStopSource, "group-chat");
  store.writeLoopTaskStore(original.taskStoreFile, { tasks: [original] });
  const current = store.readLoopTaskRecord(original.id)!;
  assert.equal(current.finalSummary, undefined);
  const interrupted = store.updateLoopTaskRecord(original.id, { status: "stopped", runtimeInterrupted: true },
    { expectedOrdinaryRun: current })!;
  assert.equal(store.readLoopTaskRecord(original.id)?.userStopSource, undefined);
  const stop = store.updateLoopTaskRecord(original.id, { status: "stopped", userStopSource: "ai-panel" })!;
  const resume = (version: LoopTaskRecord) => store.updateLoopTaskRecord(original.id,
    { status: "running", runtimeInterrupted: undefined, userStopSource: undefined },
    { expectedOrdinaryRun: { ...version, explicitResumeFrom: "stopped" } });
  assert.equal(resume(interrupted), null);
  assert.equal(store.readLoopTaskRecord(original.id)?.userStopSource, "ai-panel");
  assert.equal(resume(stop)?.status, "running");
});

test("经典路由等待与历史经冷读持久化，用户停止只清除当前等待", () => {
  const task = createTask();
  const { buildLoopSubtaskRouteFingerprint } = require("../../loopSubtaskRouteFingerprint") as typeof import("../../loopSubtaskRouteFingerprint");
  const { transitionLoopTaskStop } = require("../../extensionHost/loopTaskStateMachine") as typeof import("../../extensionHost/loopTaskStateMachine");
  const legacy = { ...task, subTasks: [{ id: "legacy", title: "旧子任务", status: "blocked" as const,
    executionFailure: "GROK_RESPONSES_STREAM_INCOMPATIBLE" }] };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [legacy] });
  const loadedLegacy = coldStore().readLoopTaskStore(task.taskStoreFile).tasks[0];
  assert.equal(loadedLegacy.routeCapabilityBlocks, undefined);
  assert.equal(loadedLegacy.routeCapabilityHold, undefined);
  assert.equal(loadedLegacy.subTasks[0].failure, undefined);

  const key = {
    code: "GROK_RESPONSES_STREAM_INCOMPATIBLE",
    routeFingerprint: buildLoopSubtaskRouteFingerprint({ cli: "grok", configId: "test", model: "grok-4", apiProtocol: "responses" })!,
    sourceAttemptId: "attempt-source",
  };
  const hold = { reason: "awaiting_route_change" as const, ...key };
  const history = [{ ...key, hitCount: 2 }];
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [{
    ...task, routeCapabilityBlocks: history, routeCapabilityHold: hold,
    subTasks: [{ id: "held", title: "待续跑子任务", status: "pending", routeCapabilityHold: hold }],
  }] });
  const reloaded = coldStore().readLoopTaskStore(task.taskStoreFile).tasks[0];
  assert.deepEqual(reloaded.routeCapabilityBlocks, history);
  assert.deepEqual(reloaded.routeCapabilityHold, hold);
  assert.deepEqual(reloaded.subTasks[0].routeCapabilityHold, hold);
  const stop = transitionLoopTaskStop(reloaded.schedulingMode, { task: reloaded, now: Date.now(), userStopSource: "group-chat" });
  const stopped = { ...reloaded, ...stop.patch, userStopSource: "group-chat" as const };
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [stopped] });
  const recoveredStop = coldStore().readLoopTaskStore(task.taskStoreFile).tasks[0];
  assert.equal(recoveredStop.status, "stopped");
  assert.equal(recoveredStop.routeCapabilityHold, undefined);
  assert.deepEqual(recoveredStop.routeCapabilityBlocks, history);
  assert.deepEqual(recoveredStop.subTasks[0].routeCapabilityHold, hold);
});
