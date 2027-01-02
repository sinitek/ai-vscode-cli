import { buildLoopGroupChatFinalStatusSection, buildLoopMainSubChatTranscriptFile, buildLoopMainSubSubtaskTurnBody, formatLoopGroupChatMemberName, LOOP_MAIN_SUB_CHAT_ROUND_KEY, latestLoopGroupChatSubtaskStartedAt, parseLoopGroupChatTranscript, resolveLoopTaskRunControlState } from "./loopGroupChat";
import { getLoopMainSubChatMainTitle, getLoopSubtaskDisplayTitle, type LoopMainActivity } from "./loopConversationPresentation";
import { normalizeLoopPlusProgressPercent, normalizeLoopProgressPercent, type LoopRoundRecord, type LoopTaskRecord } from "./loopTaskStore";
import { type LoopPlusPanelProjection } from "./webview/loopGroupChatPanelTypes";
import { resolveLoopPlusDisplayPhase } from "./loopPlusDisplayPhase";
import { projectLoopPlusPanel, readLoopRouteCapabilityHold } from "./loopPlusPanelProjection";
import type { LoopGroupChatPanelRound, LoopGroupChatPanelState } from "./webview/loopGroupChatPanelTypes";

import { matchesRunningSubtaskTab, projectLiveLoopSubtasks, type LiveLoopSubtaskRun, type RunningSubtaskTab } from "./loopSubtaskActivity";

export type LoopGroupChatPanelStateBuilderDeps = {
  peerCommunication?: LoopGroupChatPanelState["peerCommunication"];
  collectRunningLoopTaskIds: () => ReadonlySet<string>;
  readTextFileIfNonEmpty: (filePath: string) => string | null;
  fileExists: (filePath: string) => boolean;
  writeTextFileEnsuringDir: (filePath: string, content: string) => boolean;
  getActiveLoopSubtaskIds: (task: LoopTaskRecord) => string[];
  waitingSplitEventIds?: readonly string[];
  activeSplitEventId?: string;
  getActiveReviewEventIds?: (taskId: string) => readonly string[];
  parallelReviewProgress?: import("./loopplusclonereview").CloneReviewProgress;
  parallelReviewPhase?: import("./loopplusclonereview").CloneReviewPhase;
  parallelReviewEnabled?: boolean;
  parallelReviewSupported?: boolean;
  mainModelRunning?: boolean;
  mainActivity?: LoopMainActivity;
  localExecutionInactive?: boolean;
  runningSubtaskTabs?: readonly RunningSubtaskTab[];
  classicLiveSubtaskRuns?: readonly LiveLoopSubtaskRun[];
  classicLaunchDependencies?: ReadonlyMap<string, string[]>;
  readOnlyTranscript?: boolean;
  taskStatusLabel?: string;
  buildLoopCompletedConclusionAndSummaryMarkdown: (task: LoopTaskRecord) => string;
  t: (key: any, params?: any) => string;
};

export type LoopGroupChatHistoryInput = "deferred" | { file: string; content: string };

export function buildLoopGroupChatPanelStateWithDeps(
  task: LoopTaskRecord,
  deps: LoopGroupChatPanelStateBuilderDeps,
  history?: LoopGroupChatHistoryInput,
): LoopGroupChatPanelState {
  const runningTaskIds = deps.collectRunningLoopTaskIds();
  const controlState = resolveLoopTaskRunControlState(task, runningTaskIds);
  const routeCapabilityHold = readLoopRouteCapabilityHold((task as unknown as Record<string, unknown>).routeCapabilityHold);
  const loopPlus = projectLoopPlusPanel(
    task,
    deps.getActiveReviewEventIds?.(task.id) ?? [],
    deps.mainModelRunning === true,
    deps.localExecutionInactive,
    deps.parallelReviewPhase,
    deps.activeSplitEventId,
    deps.waitingSplitEventIds,
    deps.runningSubtaskTabs,
  );
  if (loopPlus?.ok) {
    if (loopPlus.parallelReviewPhase && deps.parallelReviewProgress) loopPlus.parallelReviewProgress = deps.parallelReviewProgress;
    loopPlus.parallelReviewEnabled = deps.parallelReviewEnabled !== false;
    if (deps.parallelReviewSupported) loopPlus.parallelReviewSupported = true;
  }
  const historyLoading = history === "deferred";
  const chatFile = historyLoading ? buildLoopMainSubChatTranscriptFile(task.communicationDir) : ensureLoopMainSubChatTranscriptWithDeps(task, deps);
  const content = historyLoading ? null : history?.file === chatFile ? history.content : deps.readTextFileIfNonEmpty(chatFile);
  const statusLabel = deps.taskStatusLabel ?? task.status;
  const chatMarkdown = historyLoading ? "" : content
    ? appendLoopGroupChatFinalStatusMarkdown(content, task, statusLabel)
    : renderLoopGroupChatFinalStatusMarkdown(task, statusLabel);
  const segments = parseLoopGroupChatTranscript(chatMarkdown).segments;
  const rounds = [buildLoopMainSubChatPanelRound(
    task, loopPlus ? "Loop+ 群聊" : "主从群聊", deps, loopPlus, chatFile,
    loopPlus ? latestLoopGroupChatSubtaskStartedAt(segments) : undefined,
  )];
  const mainActivity = resolveMainActivity(task, rounds[0], deps);
  const error = !historyLoading && !content && !chatMarkdown.trim()
    ? deps.t("loopGroupChatChat.transcriptMissing", { path: chatFile })
    : null;
  return {
    ...(historyLoading ? { historyLoading } : {}),
    ...(deps.peerCommunication ? { peerCommunication: deps.peerCommunication } : {}),
    ...(task.status === "completed"
      ? { completionReportMarkdown: deps.buildLoopCompletedConclusionAndSummaryMarkdown(task) }
      : {}),
    parsedHistory: { source: chatMarkdown, segments },
    ...(loopPlus ? { loopPlus } : {}),
    ...(routeCapabilityHold ? { routeCapabilityHold } : {}),
    ...(mainActivity ? { mainActivity } : {}),
    task: {
      id: task.id,
      workspaceKey: task.workspaceKey,
      cli: task.cli,
      status: task.status,
      rootPrompt: task.rootPrompt,
      progressPercent: resolveLoopPanelProgressPercent(task, loopPlus),
      ...(task.userStopSource ? { userStopSource: task.userStopSource } : {}),
      taskStoreFile: task.taskStoreFile,
      mainCommunicationFile: task.mainCommunicationFile,
      currentRound: task.currentRound,
      updatedAt: task.updatedAt,
      canSupplement: controlState.canSupplement,
      canContinue: controlState.canContinue,
      canStop: controlState.canStop,
    },
    rounds,
    chatMarkdown,
    error,
    ...(task.pendingClarification ? { clarification: task.pendingClarification } : {}),
  };
}

function resolveMainActivity(task: LoopTaskRecord, round: LoopGroupChatPanelRound, deps: LoopGroupChatPanelStateBuilderDeps): LoopMainActivity | undefined {
  if (task.status !== "running" || deps.localExecutionInactive || task.userStopSource) return;
  const status = round.participants.find(member => member.role === "main")?.status;
  if (status === "decomposing") return deps.activeSplitEventId ? "decomposing" : deps.mainActivity ?? "decomposing";
  if (status === "running") return deps.mainModelRunning ? deps.mainActivity : undefined;
  if (status !== "waiting" && status !== "idle") return;
  if (deps.mainActivity === "compacting") return "compacting";
  const waitingForChildren = status === "waiting" && round.participants.some(member => member.role === "subtask"
    && (member.status === "running" || member.status === "repairing" || member.status === "reporting"));
  return waitingForChildren ? "waiting_subtasks" : undefined;
}

function renderLoopGroupChatFinalStatusMarkdown(task: LoopTaskRecord, statusLabel: string): string {
  const finalStatusSection = buildLoopGroupChatFinalStatusSection(task);
  if (!finalStatusSection) {
    return "";
  }
  return `## ${finalStatusSection.heading}\n${finalStatusSection.body}\n`;
}

function appendLoopGroupChatFinalStatusMarkdown(markdown: string, task: LoopTaskRecord, statusLabel: string): string {
  const currentMarkdown = markdown.replace(/^- 任务状态：.*$/mu, `- 任务状态：${statusLabel}`);
  const finalStatusSection = buildLoopGroupChatFinalStatusSection(task);
  if (!finalStatusSection) {
    return currentMarkdown;
  }
  if (hasLoopGroupChatFinalStatusSection(currentMarkdown, finalStatusSection.heading)) {
    return currentMarkdown.endsWith("\n") ? currentMarkdown : `${currentMarkdown}\n`;
  }
  const prefix = currentMarkdown.trimEnd();
  const section = `## ${finalStatusSection.heading}\n${finalStatusSection.body}`;
  return prefix ? `${prefix}\n\n${section}\n` : `${section}\n`;
}

function hasLoopGroupChatFinalStatusSection(markdown: string, heading: string): boolean {
  const escapedHeading = heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|\\n)##\\s+${escapedHeading}\\s*(?:\\n|$)`, "u").test(markdown);
}

function mainMemberLastStartedAt(recorded: number | undefined, status: string, updatedAt: number | undefined): number | null {
  if (status === "pending" || status === "skipped") {
    return recorded ?? null;
  }
  if (typeof recorded === "number") {
    if (
      status === "running"
      && typeof updatedAt === "number"
      && Number.isFinite(updatedAt)
      && updatedAt > recorded
    ) {
      return updatedAt;
    }
    return recorded;
  }
  return typeof updatedAt === "number" && Number.isFinite(updatedAt) ? updatedAt : null;
}

export function resolveLoopPanelProgressPercent(task: LoopTaskRecord, loopPlus?: LoopPlusPanelProjection | null): number {
  const completed = loopPlus ? loopPlus.ok && loopPlus.phase === "completed" : task.status === "completed";
  const storedProgress = loopPlus ? task.loopPlusProgressPercent : task.loopProgressPercent;
  const progress = loopPlus
    ? normalizeLoopPlusProgressPercent(storedProgress)
    : normalizeLoopProgressPercent(storedProgress);
  return completed ? 100 : Math.min(progress ?? 0, 99);
}

function buildLoopMainSubChatPanelRound(
  task: LoopTaskRecord,
  label: string,
  deps: LoopGroupChatPanelStateBuilderDeps,
  loopPlus: LoopPlusPanelProjection | null,
  chatFile: string,
  joinedAtBySubtaskId?: ReadonlyMap<string, number>,
): LoopGroupChatPanelRound {
  const recordedStarts = new Map<string | undefined, number>();
  for (const round of task.rounds) {
    if (!Number.isFinite(round.startedAt) || (round.role !== "main" && !round.subtaskId)) continue;
    // A failed or stopped classic round may have ended during launch preparation.
    if (!loopPlus && round.role === "subtask" && round.status !== "end") continue;
    const key = round.role === "main" ? undefined : round.subtaskId;
    recordedStarts.set(key, Math.max(recordedStarts.get(key) ?? -Infinity, round.startedAt));
  }
  const subtaskStart = (subtask: LoopTaskRecord["subTasks"][number]) =>
    typeof subtask.lastStartedAt === "number" && Number.isFinite(subtask.lastStartedAt)
      ? subtask.lastStartedAt : recordedStarts.get(subtask.id) ?? joinedAtBySubtaskId?.get(subtask.id) ?? null;
  if (loopPlus) {
    const latestAttemptByMember = new Map<string, string>();
    if (loopPlus.ok) {
      for (const attempt of loopPlus.seenAttempts) latestAttemptByMember.set(attempt.subtaskId, attempt.attemptId);
    }
    const progressPercent = resolveLoopPanelProgressPercent(task, loopPlus);
    const mainTitle = `${getLoopMainSubChatMainTitle()} ${progressPercent}%`;
    const display = resolveLoopPlusDisplayPhase({ projection: loopPlus, task, mainModelRunning: deps.mainModelRunning });
    const mainStatus = display.mainStatus;
    return {
      key: LOOP_MAIN_SUB_CHAT_ROUND_KEY,
      kind: "execution",
      label,
      loopRound: Math.max(1, task.currentRound || 1),
      status: loopPlus.ok ? loopPlus.phase : "invalid",
      chatFile,
      startedAt: task.createdAt,
      completedAt: loopPlus.ok && loopPlus.phase === "completed" ? task.updatedAt : undefined,
      participants: [
        {
          id: "main",
          title: mainTitle,
          role: "main",
          status: mainStatus,
          sessionId: task.sessionId ?? null,
          summary: task.finalSummary,
          updatedAt: task.updatedAt,
          lastStartedAt: mainMemberLastStartedAt(recordedStarts.get(undefined), mainStatus, task.updatedAt),
        },
        ...task.subTasks.map((subtask, index) => {
          const status = display.subtaskStatus(subtask.id, subtask.status);
          const executionAttemptId = latestAttemptByMember.get(subtask.id);
          return {
            id: subtask.id,
            ...(executionAttemptId ? { executionAttemptId } : {}),
            title: getLoopSubtaskDisplayTitle(index, subtask),
            role: "subtask",
            status,
            sessionId: null,
            summary: display.subtaskWaitingForStorage(subtask.id) ? "等待任务存储确认启动" : subtask.summary,
            updatedAt: subtask.updatedAt,
            lastStartedAt: subtaskStart(subtask),
          };
        }),
      ],
    };
  }
  const activeSubtaskIds = new Set(deps.getActiveLoopSubtaskIds(task));
  const executionAvailable = !deps.localExecutionInactive && !task.userStopSource;
  const liveRuns = executionAvailable ? deps.classicLiveSubtaskRuns : undefined;
  const resumedMembers = projectLiveLoopSubtasks(task, liveRuns).subTasks;
  const mainTitle = `${getLoopMainSubChatMainTitle()} ${resolveLoopPanelProgressPercent(task)}%`;
  const mainStatus = task.status === "running" && !deps.mainModelRunning ? "waiting" : task.status;
  const mainParticipant: LoopGroupChatPanelRound["participants"][number] = {
    id: "main",
    title: mainTitle,
    role: "main",
    status: mainStatus,
    sessionId: task.sessionId ?? null,
    summary: task.finalSummary,
    updatedAt: task.updatedAt,
    lastStartedAt: mainMemberLastStartedAt(recordedStarts.get(undefined), mainStatus, task.updatedAt),
  };
  const memberTitles = new Map(task.subTasks.map((member, index) => [member.id, getLoopSubtaskDisplayTitle(index, member)]));
  const subtaskParticipants = task.subTasks.map((subtask, index) => {
    const active = activeSubtaskIds.has(subtask.id);
    const attemptId = subtask.classicAttemptId;
    const liveRun = active ? liveRuns?.find(run => run.taskRole === "subtask" && !run.stopped
      && run.loopTaskId === task.id && run.loopSubtaskId === subtask.id && run.loopAttemptId === attemptId
      && (attemptId !== undefined || run.loopRound === task.currentRound)) : undefined;
    const resumed = resumedMembers[index];
    let status: string = subtask.status;
    if (subtask.status === "blocked") {
      if (resumed.status === "running") status = "running";
      else if (active) status = "waiting_continuation";
    } else if (subtask.status === "running" || subtask.status === "pending") {
      if (task.status !== "running" || task.userStopSource) status = "stopped";
      else if (deps.localExecutionInactive && subtask.status === "running") status = "waiting_continuation";
      else if (subtask.classicAttemptPhase === "finishing") {
        status = active && attemptId && subtask.status === "running" ? "reporting" : "pending";
      } else if (executionAvailable && active && (attemptId
        ? matchesRunningSubtaskTab(deps.runningSubtaskTabs ?? [], subtask.id, attemptId)
        : subtask.status === "running" && liveRun)) {
        status = "running";
      } else {
        status = subtask.classicAttemptPhase === "running" ? "awaiting_patrol" : "pending";
      }
    }
    return {
      id: subtask.id,
      ...(attemptId ? { executionAttemptId: attemptId } : {}),
      title: getLoopSubtaskDisplayTitle(index, subtask),
      role: "subtask" as const,
      status,
      blockingDependencyLabels: deps.classicLaunchDependencies?.get(subtask.id)?.map(id => memberTitles.get(id) ?? id),
      sessionId: null,
      summary: subtask.summary,
      updatedAt: subtask.updatedAt,
      lastStartedAt: status === "running" && liveRun && Number.isFinite(liveRun.startedAt)
        ? liveRun.startedAt : subtaskStart(resumed),
    };
  });
  return {
    key: LOOP_MAIN_SUB_CHAT_ROUND_KEY,
    kind: "execution",
    label,
    loopRound: Math.max(1, task.currentRound || 1),
    status: task.status,
    chatFile,
    activeSpeaker: executionAvailable ? buildLoopMainSubChatActiveSpeaker(task, subtaskParticipants, deps.mainModelRunning) : undefined,
    startedAt: task.createdAt,
    completedAt: task.status === "completed" ? task.updatedAt : undefined,
    participants: [mainParticipant, ...subtaskParticipants],
  };
}

function buildLoopMainSubChatActiveSpeaker(
  task: LoopTaskRecord,
  subtasks: LoopGroupChatPanelRound["participants"],
  mainModelRunning?: boolean,
): LoopGroupChatPanelRound["activeSpeaker"] {
  if (task.status !== "running") {
    return undefined;
  }
  const activeSubtask = subtasks.find(subtask => subtask.status === "running");
  if (activeSubtask) {
    return {
      kind: "subtask",
      id: activeSubtask.id,
      title: activeSubtask.title,
      updatedAt: activeSubtask.updatedAt ?? task.updatedAt,
    };
  }
  if (mainModelRunning) {
    return {
      kind: "main",
      id: "main",
      title: getLoopMainSubChatMainTitle(),
      updatedAt: task.updatedAt,
    };
  }
  return undefined;
}

export function resolveLoopPlusMainMemberStatus(task: LoopTaskRecord, projection: LoopPlusPanelProjection, mainModelRunning = false): string {
  return resolveLoopPlusDisplayPhase({ projection, task, mainModelRunning }).mainStatus;
}

export function resolveLoopPlusSubtaskMemberStatus(
  projection: LoopPlusPanelProjection,
  subtaskId: string,
  recordedStatus: string,
): string {
  return resolveLoopPlusDisplayPhase({ projection }).subtaskStatus(subtaskId, recordedStatus);
}

export function ensureLoopMainSubChatTranscriptWithDeps(
  task: LoopTaskRecord,
  deps: LoopGroupChatPanelStateBuilderDeps,
): string {
  const chatFile = buildLoopMainSubChatTranscriptFile(task.communicationDir);
  if (deps.fileExists(chatFile)) {
    return chatFile;
  }
  if (!deps.readOnlyTranscript) {
    deps.writeTextFileEnsuringDir(chatFile, buildInitialLoopMainSubChatTranscript(task, deps));
  }
  return chatFile;
}

function buildInitialLoopMainSubChatTranscript(
  task: LoopTaskRecord,
  deps: LoopGroupChatPanelStateBuilderDeps,
): string {
  const mainTitle = getLoopMainSubChatMainTitle();
  const lines: string[] = [
    "# Loop 主从群聊记录",
    "",
    `- 任务 ID：${task.id}`,
    `- CLI：${task.cli}`,
    `- 任务状态：${deps.taskStatusLabel ?? task.status}`,
    `- 创建时间：${new Date(task.createdAt).toISOString()}`,
    `- 任务记录：${task.taskStoreFile}`,
    `- 主任务沟通文件：${task.mainCommunicationFile}`,
    "",
    "## 群聊规则",
    "- 主任务负责拆分、派发、复核。",
    "- 子任务会在派发和执行时动态加入群聊，并以“子任务 1~N”标记。",
    "- 本页面只读，真实执行仍以任务记录、主任务沟通文件和子任务沟通文件为准。",
    "",
    "## 任务事件",
    `Loop 主从任务已创建。当前轮次：${task.currentRound || 0}。`,
  ];

  task.rounds
    .slice()
    .sort((left, right) => left.startedAt - right.startedAt)
    .forEach((round) => {
      if (round.role === "main") {
        lines.push(
          "",
          `## 主任务发言：第 ${round.round} 轮${formatLoopGroupChatMemberName(mainTitle)}`,
          ["- 成员 ID：main", "", formatLoopRoundRecordForChat(round)].join("\n"),
        );
        return;
      }
      const subtask = task.subTasks.find((item) => item.id === round.subtaskId);
      const index = subtask ? task.subTasks.findIndex((item) => item.id === subtask.id) : -1;
      const title = subtask ? getLoopSubtaskDisplayTitle(index, subtask) : `子任务 ${round.subtaskId ?? "unknown"}`;
      lines.push(
        "",
        `## 子任务发言：${formatLoopGroupChatMemberName(title)}`,
        [
          `- 成员 ID：${round.subtaskId ?? "unknown"}`,
          "",
          buildLoopMainSubSubtaskTurnBody({
            runStatus: round.status,
            assistantContent: subtask?.summary,
            communicationFile: subtask?.communicationFile,
          }),
        ].join("\n"),
      );
    });

  if (task.status === "completed") {
    lines.push("", "## 群聊收束", deps.buildLoopCompletedConclusionAndSummaryMarkdown(task));
  }
  return `${lines.join("\n")}\n`;
}

function formatLoopRoundRecordForChat(round: LoopRoundRecord): string {
  return [
    `- 状态：${round.status}`,
    `- 开始：${new Date(round.startedAt).toISOString()}`,
    `- 结束：${new Date(round.endedAt).toISOString()}`,
    round.summary ? `- 摘要：${round.summary}` : null,
  ].filter((line): line is string => Boolean(line)).join("\n");
}

