import assert = require("node:assert/strict");
import test = require("node:test");

const {
  buildLoopGroupChatPanelStateWithDeps,
  ensureLoopMainSubChatTranscriptWithDeps,
  resolveLoopPlusSubtaskMemberStatus,
} = require("../../loopGroupChatPanelState") as typeof import("../../loopGroupChatPanelState");
const { projectLoopPlusPanel } = require("../../loopPlusPanelProjection") as typeof import("../../loopPlusPanelProjection");
const { resolveLoopPlusDisplayPhase } = require("../../loopPlusDisplayPhase") as typeof import("../../loopPlusDisplayPhase");
const { createLoopPlusScheduler } = require("../../loopPlusScheduler") as typeof import("../../loopPlusScheduler");
type LoopTaskRecord = import("../../loopTaskStore").LoopTaskRecord;

function task(loopPlus: unknown): LoopTaskRecord {
  return {
    id: "direct-panel-state",
    cli: "codex",
    workspaceKey: "workspace",
    taskStoreFile: "/tmp/task.json",
    rootPrompt: "prompt",
    schedulingMode: "event_driven",
    status: "running",
    createdAt: 10,
    updatedAt: 20,
    maxRounds: 2,
    currentRound: 1,
    communicationDir: "/tmp/loop-chat",
    mainCommunicationFile: "/tmp/main.md",
    activeSubtaskIds: [],
    subTasks: [],
    rounds: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
    loopPlus,
  };
}

function dependencies(fileExists = true, content: string | null = "# transcript\n") {
  const writes: Array<{ path: string; content: string }> = [];
  return {
    writes,
    deps: {
      collectRunningLoopTaskIds: () => new Set<string>(),
      readTextFileIfNonEmpty: () => content,
      fileExists: () => fileExists,
      writeTextFileEnsuringDir: (path: string, value: string) => {
        writes.push({ path, content: value });
        return true;
      },
      getActiveLoopSubtaskIds: () => [],
      buildLoopCompletedConclusionAndSummaryMarkdown: () => "done",
      t: (key: string) => key,
    },
  };
}

test("compatibility facade re-exports the original function objects", () => {
  require("../vscodeMock").installVscodeMock();
  const facade = require("../../panelStateBuilder") as typeof import("../../panelStateBuilder");
  assert.equal(facade.buildLoopGroupChatPanelStateWithDeps, buildLoopGroupChatPanelStateWithDeps);
  assert.equal(facade.projectLoopPlusPanel, projectLoopPlusPanel);
  assert.equal(facade.ensureLoopMainSubChatTranscriptWithDeps, ensureLoopMainSubChatTranscriptWithDeps);
});

test("direct Loop+ projection reads a scheduler copy without mutating the snapshot", () => {
  const snapshot = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const source = task(snapshot);
  const before = JSON.stringify(source);
  const projection = projectLoopPlusPanel(source);
  assert.ok(projection?.ok);
  assert.equal(JSON.stringify(source), before);
});

test("Loop+ panel state preserves weighted progress to one decimal place", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const source = task(scheduler);
  source.loopPlusProgressPercent = 47.7;
  const { deps } = dependencies();
  const state = buildLoopGroupChatPanelStateWithDeps(source, deps);
  assert.equal(state.task.progressPercent, 47.7);
  assert.equal(state.loopPlus?.ok, true);
});

test("Classic panel state projects valid top-level route holds and ignores legacy or malformed values", () => {
  const source = task(undefined);
  source.schedulingMode = "classic";
  source.routeCapabilityHold = {
    reason: "awaiting_route_change", code: "PRIVATE_CODE", routeFingerprint: "PRIVATE_FINGERPRINT", sourceAttemptId: "PRIVATE_ATTEMPT",
  };
  const { deps } = dependencies();
  const state = buildLoopGroupChatPanelStateWithDeps(source, deps);
  assert.deepEqual(state.routeCapabilityHold, { reason: "awaiting_route_change" });

  for (const value of [
    undefined,
    { reason: "other", code: "C", routeFingerprint: "F", sourceAttemptId: "A" },
    { reason: "awaiting_route_change", code: "C", routeFingerprint: "F" },
    { reason: "awaiting_route_change", code: " ", routeFingerprint: "F", sourceAttemptId: "A" },
  ]) {
    const persisted = { ...source, routeCapabilityHold: value } as LoopTaskRecord;
    assert.equal(buildLoopGroupChatPanelStateWithDeps(persisted, deps).routeCapabilityHold, undefined);
  }
});

test("Loop+ display defers history indexing until a member query and reuses it", () => {
  let historyIterations = 0;
  const seenAttempts = new Proxy([
    { subtaskId: "old", attemptId: "old-1", disposition: "reviewed" as const, outcome: "completed" as const, acceptance: "passed" as const },
    { subtaskId: "new", attemptId: "new-1", disposition: "reviewed" as const, outcome: "completed" as const, acceptance: "failed" as const },
    { subtaskId: "new", attemptId: "new-2", disposition: "reviewed" as const, outcome: "completed" as const, acceptance: "passed" as const },
  ], {
    get(target, property, receiver) {
      if (property === Symbol.iterator) historyIterations += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  const projection = {
    ok: true as const,
    schedulingMode: "event_driven" as const,
    activity: "waiting" as const,
    phase: "waiting" as const,
    wakePending: false,
    currentReview: null,
    reviewQueue: [],
    activeReviewEventIds: [],
    currentReviewCount: 0,
    reviewQueueCount: 0,
    visibleReviewCount: 0,
    running: [],
    pending: [],
    runningCount: 0,
    pendingCount: 0,
    seenAttempts,
  };
  const display = resolveLoopPlusDisplayPhase({ projection });
  assert.equal(display.mainStatus, "waiting");
  assert.equal(display.activityCopy.awaitingContinuation, false);
  assert.equal(historyIterations, 0);
  assert.equal(display.subtaskStatus("old", "completed"), "acceptance_passed");
  assert.equal(display.subtaskStatus("new", "completed"), "acceptance_passed");
  assert.equal(display.subtaskStatus("new", "completed"), "acceptance_passed");
  assert.equal(historyIterations, 1);
});

test("ordinary stopped task refreshes transcript status and preserves its final summary", () => {
  const source = task(undefined);
  source.status = "stopped";
  source.finalSummary = "用户请求停止，已保留当前进度。";
  const { deps } = dependencies(true, "# transcript\n\n- 任务状态：running\n");

  const state = buildLoopGroupChatPanelStateWithDeps(source, {
    ...deps,
    taskStatusLabel: "已停止",
  });

  assert.match(state.chatMarkdown, /- 任务状态：已停止/u);
  assert.match(state.chatMarkdown, /## 任务中断/u);
  assert.match(state.chatMarkdown, /用户请求停止，已保留当前进度/u);
});

test("completed task state exposes the final conclusion Markdown for the report dialog", () => {
  const source = task(undefined);
  source.status = "completed";
  const { deps } = dependencies();

  const state = buildLoopGroupChatPanelStateWithDeps(source, {
    ...deps,
    buildLoopCompletedConclusionAndSummaryMarkdown: (completedTask) => `结论：${completedTask.id}`,
  });

  assert.equal(state.completionReportMarkdown, "结论：direct-panel-state");

  source.status = "running";
  const runningState = buildLoopGroupChatPanelStateWithDeps(source, deps);
  assert.equal(runningState.completionReportMarkdown, undefined);
});

test("主任务只投影本次运行阶段，空闲、已停止和无效快照不沿用上次决策", () => {
  const { deps } = dependencies();
  const active = { ...deps, mainModelRunning: true, mainActivity: "deciding" as const };
  for (const schedulingMode of ["classic", "event_driven"] as const) {
    const source = task(createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot());
    source.schedulingMode = schedulingMode;
    assert.equal(buildLoopGroupChatPanelStateWithDeps(source, active).mainActivity, "deciding");
    assert.equal(buildLoopGroupChatPanelStateWithDeps(source, { ...active, mainModelRunning: false }).mainActivity, undefined);
    assert.equal(buildLoopGroupChatPanelStateWithDeps(source, { ...active, localExecutionInactive: true }).mainActivity, undefined);
    assert.equal(buildLoopGroupChatPanelStateWithDeps({ ...source, status: "stopped" }, active).mainActivity, undefined);
  }
  assert.equal(buildLoopGroupChatPanelStateWithDeps(task(null), active).mainActivity, undefined);
});

test("main activity stays visible beside a running child attempt", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const dispatched = scheduler.dispatch([{
    subtaskId: "child",
    attemptId: "child-attempt",
    title: "子任务",
    writeFiles: ["src/child.ts"],
  }]);
  assert.equal(dispatched.started.length, 1);
  const source = task(scheduler.snapshot());
  source.subTasks = [{ id: "child", title: "子任务", status: "running", updatedAt: 30 }];
  const { deps } = dependencies();
  const state = buildLoopGroupChatPanelStateWithDeps(source, { ...deps, mainModelRunning: true });
  assert.equal(state.loopPlus?.activity, "running");
  assert.equal(state.loopPlus?.runningCount, 1);
  assert.equal(state.rounds[0]?.participants.find((participant) => participant.id === "main")?.status, "running");
  assert.equal(state.rounds[0]?.participants.find((participant) => participant.id === "child")?.status, "running");
});

test("经典 Loop 子任务运行而主模型空闲时显示主任务等待中", () => {
  const source = task(undefined);
  source.schedulingMode = "classic";
  source.activeSubtaskId = "child";
  source.activeSubtaskIds = ["child"];
  source.subTasks = [{ id: "child", title: "子任务", status: "running", classicAttemptId: "child-attempt" }];
  const { deps } = dependencies();
  const state = buildLoopGroupChatPanelStateWithDeps(source, {
    ...deps,
    getActiveLoopSubtaskIds: () => ["child"],
    runningSubtaskTabs: [{ tabId: "child-tab", subtaskId: "child", attemptId: "child-attempt" }],
  });
  const participants = state.rounds[0]?.participants;

  assert.equal(participants?.find((participant) => participant.id === "main")?.status, "waiting");
  assert.equal(state.mainActivity, "waiting_subtasks");
  assert.equal(participants?.find((participant) => participant.id === "child")?.status, "running");
});

test("经典 Loop 只把匹配活动 Tab 的执行项显示为运行中，并给排队项标注前置任务", () => {
  const source = task(undefined);
  source.schedulingMode = "classic";
  source.loopPlus = undefined;
  source.activeSubtaskId = "front";
  source.activeSubtaskIds = ["front", "later"];
  source.subTasks = [
    { id: "front", title: "前置子任务", status: "running", classicAttemptId: "front-attempt", classicAttemptPhase: "running" },
    { id: "later", title: "后续子任务", status: "pending" },
  ];
  const { deps } = dependencies();
  const state = buildLoopGroupChatPanelStateWithDeps(source, {
    ...deps,
    getActiveLoopSubtaskIds: () => ["front", "later"],
    runningSubtaskTabs: [{ tabId: "front-tab", subtaskId: "front", attemptId: "front-attempt" }],
    classicLaunchDependencies: new Map([["later", ["front"]]]),
  });
  const participants = state.rounds[0]?.participants;
  assert.equal(participants?.find((item) => item.id === "front")?.status, "running");
  assert.equal(participants?.find((item) => item.id === "later")?.status, "pending");
  assert.deepEqual(participants?.find((item) => item.id === "later")?.blockingDependencyLabels, ["子任务 1：前置子任务"]);

  const missingTabState = buildLoopGroupChatPanelStateWithDeps(source, {
    ...deps,
    getActiveLoopSubtaskIds: () => ["front", "later"],
    runningSubtaskTabs: [],
    classicLaunchDependencies: new Map([["later", ["front"]]]),
  });
  assert.equal(missingTabState.rounds[0]?.participants.find((item) => item.id === "front")?.status, "awaiting_patrol");
  assert.equal(missingTabState.rounds[0]?.participants.find((item) => item.id === "later")?.status, "pending");
});

test("Loop+ 执行记录缺少匹配 Tab 时投影为待启动", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  scheduler.dispatch([{ subtaskId: "child", attemptId: "child-attempt", title: "子任务", writeFiles: ["src/child.ts"] }]);
  const source = task(scheduler.snapshot());
  source.subTasks = [{ id: "child", title: "子任务", status: "running", updatedAt: 30 }];
  const { deps } = dependencies();
  const state = buildLoopGroupChatPanelStateWithDeps(source, { ...deps, runningSubtaskTabs: [] });

  assert.equal(state.loopPlus?.ok, true);
  if (state.loopPlus?.ok) {
    assert.equal(state.loopPlus.runningCount, 0);
    assert.equal(state.loopPlus.pendingCount, 1);
  }
  assert.equal(state.rounds[0]?.participants.find((participant) => participant.id === "child")?.status, "pending");
});

test("projects parallel-review capability only for supported CLIs", () => {
  const snapshot = createLoopPlusScheduler({ maxConcurrency: 1 }).snapshot();
  const source = task(snapshot);
  const { deps } = dependencies();
  for (const supported of [true, false, undefined]) {
    const state = buildLoopGroupChatPanelStateWithDeps(source, { ...deps, parallelReviewSupported: supported });
    assert.ok(state.loopPlus?.ok);
    assert.equal(state.loopPlus.parallelReviewSupported, supported ? true : undefined);
  }
});

test("direct Loop+ projection preserves invalid snapshot and classic shapes", () => {
  assert.deepEqual(projectLoopPlusPanel(task(undefined)), {
    ok: false, schedulingMode: "event_driven", activity: "invalid", phase: "invalid", error: "missing",
  });
  assert.equal(projectLoopPlusPanel({ ...task({}), schedulingMode: "classic" }), null);
});

test("direct group chat state creates the initial transcript and reports a missing transcript", () => {
  const missing = dependencies(false, null);
  const state = buildLoopGroupChatPanelStateWithDeps(task(undefined), missing.deps);
  assert.equal(missing.writes.length, 1);
  assert.match(missing.writes[0]!.content, /^# Loop 主从群聊记录/mu);
  assert.match(state.error ?? "", /loopGroupChatChat\.transcriptMissing/u);

  const readOnly = dependencies(false, null);
  const readOnlyState = buildLoopGroupChatPanelStateWithDeps(task(undefined), {
    ...readOnly.deps,
    readOnlyTranscript: true,
  });
  assert.equal(readOnly.writes.length, 0);
  assert.match(readOnlyState.error ?? "", /loopGroupChatChat\.transcriptMissing/u);
});

test("one state build reads each transcript once while a later refresh sees updated content", () => {
  const env = dependencies();
  let reads = 0;
  let content: string | null = "# 群聊\n\n## 任务事件\n首次内容\n";
  env.deps.readTextFileIfNonEmpty = () => { reads += 1; return content; };
  const source = task(undefined);
  const first = buildLoopGroupChatPanelStateWithDeps(source, env.deps);
  assert.match(first.chatMarkdown, /首次内容/u);
  assert.equal(reads, 1);
  content = "# 群聊\n\n## 任务事件\n刷新内容\n";
  assert.match(buildLoopGroupChatPanelStateWithDeps(source, env.deps).chatMarkdown, /刷新内容/u);
  assert.equal(reads, 2);
  content = null;
  const missing = buildLoopGroupChatPanelStateWithDeps(source, env.deps);
  assert.match(missing.error ?? "", /transcriptMissing/u);
  assert.equal(reads, 3);
});

test("repairing member status follows the live phase instead of pending or historical flags", () => {
  const projection = {
    ok: true as const,
    schedulingMode: "event_driven" as const,
    activity: "idle" as const,
    phase: "idle" as const,
    wakePending: false,
    currentReview: {
      eventId: "review-d",
      subtaskId: "D",
      attemptId: "d-2",
      outcome: "completed" as const,
      detail: null,
      repairRound: 2,
    },
    reviewQueue: [],
    activeReviewEventIds: [] as string[],
    currentReviewCount: 1,
    reviewQueueCount: 0,
    visibleReviewCount: 1,
    running: [
      { subtaskId: "A", attemptId: "a-2", title: "返工", state: "running" as const, repairing: true },
      { subtaskId: "E", attemptId: "e-1", title: "首次", state: "running" as const },
      { subtaskId: "F", attemptId: "f-2", title: "中断返工", state: "running" as const, interrupted: true, repairing: true },
    ],
    pending: [
      { subtaskId: "B", attemptId: "b-2", title: "排队返工", state: "pending" as const, repairing: true },
    ],
    runningCount: 2,
    pendingCount: 1,
    repairRoundsBySubtask: { A: 1, B: 2, D: 2, F: 1, H: 3 },
    seenAttempts: [
      { subtaskId: "C", attemptId: "c-1", disposition: "reviewed" as const, outcome: "completed" as const, acceptance: "failed" as const },
      { subtaskId: "H", attemptId: "h-4", disposition: "reviewed" as const, outcome: "failed" as const, acceptance: "failed" as const },
    ],
  };
  assert.equal(resolveLoopPlusSubtaskMemberStatus(projection, "A", "running"), "repairing");
  assert.equal(resolveLoopPlusSubtaskMemberStatus(projection, "B", "pending"), "waiting_repair");
  assert.equal(resolveLoopPlusSubtaskMemberStatus(projection, "C", "completed"), "acceptance_failed");
  assert.equal(resolveLoopPlusSubtaskMemberStatus(projection, "D", "completed"), "queued_review");
  assert.equal(resolveLoopPlusSubtaskMemberStatus(projection, "E", "running"), "running");
  assert.equal(resolveLoopPlusSubtaskMemberStatus(projection, "F", "running"), "waiting_continuation");
  assert.equal(resolveLoopPlusSubtaskMemberStatus(projection, "H", "blocked"), "acceptance_failed");

  const classic = task(undefined);
  classic.schedulingMode = "classic";
  classic.loopPlus = undefined;
  classic.subTasks = [{ id: "classic-child", title: "经典", status: "running", updatedAt: 30 }];
  const { deps } = dependencies();
  const state = buildLoopGroupChatPanelStateWithDeps(classic, deps);
  assert.equal(state.loopPlus, undefined);
  assert.equal(state.rounds[0]?.participants.find((item) => item.id === "classic-child")?.status, "pending");
});

test("经典 Loop 保留旧群聊加入气泡，但仅用执行证据显示最后启动", () => {
  const source = { ...task(undefined), schedulingMode: "classic" as const };
  source.subTasks = [
    { id: "queued", title: "仅加入", status: "pending" },
    { id: "previous", title: "已重派", status: "pending" },
    { id: "started", title: "已停止的调用", status: "blocked", lastStartedAt: 25 },
    { id: "failed", title: "准备失败", status: "blocked" },
  ];
  source.rounds = [
    { round: 1, role: "subtask", subtaskId: "previous", status: "end", startedAt: 10, endedAt: 20 },
    { round: 2, role: "subtask", subtaskId: "previous", status: "error", startedAt: 30, endedAt: 40 },
    { round: 2, role: "subtask", subtaskId: "started", status: "stopped", startedAt: 21, endedAt: 40 },
    { round: 2, role: "subtask", subtaskId: "failed", status: "error", startedAt: 30, endedAt: 40 },
  ];
  const { deps } = dependencies(true, [
    "## 子任务加入：子任务 1（queued）",
    "- 时间：2026-12-15T00:00:00.000Z",
    "- 状态：running",
    "",
    "## 子任务加入：【子任务 2：已重派】",
    "- 成员 ID：previous",
    "- 时间：2026-12-15T00:01:00.000Z",
    "- 状态：running",
  ].join("\n"));
  const state = buildLoopGroupChatPanelStateWithDeps(source, deps);
  assert.deepEqual(state.rounds[0].participants.slice(1).map(row => [row.title, row.lastStartedAt]), [
    ["子任务 1：仅加入", null], ["子任务 2：已重派", 10], ["子任务 3：已停止的调用", 25], ["子任务 4：准备失败", null],
  ]);
  assert.deepEqual(state.parsedHistory?.segments.filter(segment => segment.kind === "subtask-joined").map(segment => segment.actorId),
    ["queued", "previous"]);
});

test("Loop+ 仍可把群聊加入时间用作历史启动时间", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const source = task(scheduler.snapshot());
  source.subTasks = [{ id: "child", title: "旧子任务", status: "completed" }];
  const joinedAt = "2026-12-15T00:00:00.000Z";
  const { deps } = dependencies(true, `## 子任务加入：旧子任务（child）\n- 时间：${joinedAt}\n- 状态：running`);
  const state = buildLoopGroupChatPanelStateWithDeps(source, deps);
  assert.equal(state.rounds[0].participants[1].lastStartedAt, Date.parse(joinedAt));
});
