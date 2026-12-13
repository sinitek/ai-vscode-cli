import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { LoopGroupChatPanel } from "../../webview/loopGroupChatPanel";

installVscodeMock();

const { createLoopGroupChatPanelCoordinator } = require("../../extensionHost/loopGroupChatPanelCoordinator") as typeof import("../../extensionHost/loopGroupChatPanelCoordinator");
const { createLoopPlusScheduler } = require("../../loopPlusScheduler") as typeof import("../../loopPlusScheduler");

function restoredPanel() {
  let receiveMessage: (message: unknown) => void = () => undefined;
  let disposeListener: (() => void) | undefined;
  const native = {
    webview: {
      html: "",
      options: {},
      cspSource: "self",
      onDidReceiveMessage: (listener: (message: unknown) => void) => { receiveMessage = listener; },
      postMessage: async () => true,
    },
    title: "",
    active: false,
    reveal: () => undefined,
    onDidDispose: (listener: () => void) => { disposeListener = listener; return { dispose: () => undefined }; },
    dispose: () => disposeListener?.(),
  };
  return {
    native: native as unknown as import("vscode").WebviewPanel,
    html: () => native.webview.html,
    send: (message: unknown) => receiveMessage(message),
  };
}

function taskRecord(id: string, mode: "classic" | "event_driven"): LoopTaskRecord {
  const now = Date.now();
  const task: LoopTaskRecord = {
    id,
    cli: "codex",
    sessionId: `session-${id}`,
    workspaceKey: "workspace-recovery",
    taskStoreFile: `/tasks/${id}.json`,
    rootPrompt: `任务 ${id}`,
    schedulingMode: mode,
    status: "stopped",
    runtimeInterrupted: true,
    createdAt: now,
    updatedAt: now,
    maxRounds: 10,
    currentRound: 1,
    communicationDir: `/communications/${id}`,
    mainCommunicationFile: `/communications/${id}/main.md`,
    subTasks: mode === "classic" ? [{ id: `child-${id}`, title: "中断成员", status: "blocked",
      classicAttemptId: `attempt-${id}`, classicAttemptPhase: "running" }]
      : [{ id: `child-${id}`, title: "中断成员", status: "running", launchReservation: {
        attemptId: `attempt-${id}`, state: "waiting",
      } }],
    rounds: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
    originProfile: { configId: `config-${id}` },
    modelRouting: { main: { cli: "codex", model: `model-${id}` }, subtask: { cli: "codex", model: `subtask-${id}` } },
  };
  if (mode === "event_driven") {
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
    scheduler.dispatch([{ subtaskId: `child-${id}`, attemptId: `attempt-${id}`, writeFiles: [`${id}.ts`] }]);
    task.loopPlus = scheduler.snapshot();
  }
  return task;
}

test("cold recovery keeps a Classic Loop and Loop+ panel bound to their distinct full task identities", async () => {
    const ids = ["classic-recovered-task", "loop-plus-recovered-task"];
    const modes = new Map([[ids[0]!, "classic" as const], [ids[1]!, "event_driven" as const]]);
    const records = new Map(ids.map(id => [id, taskRecord(id, modes.get(id)!)]));
    const panelsByTaskId = new Map<string, LoopGroupChatPanel>();
    const stopped: string[] = [];
    const continuations: Array<{ taskId: string | undefined; mode: unknown; attempts: string[] }> = [];
    const classicResumptions: Array<{ taskId: string; attempts: string[] }> = [];
    let running = new Set<string>();
    const coordinator = createLoopGroupChatPanelCoordinator({
      panelsByTaskId,
      getExtensionUri: () => ({ fsPath: "/extension" } as any),
      normalizeTaskId: (value: unknown) => typeof value === "string" ? value : null,
      normalizeSupplementalRequirement: () => null,
      appendSupplementalRequirement: () => [],
      appendSupplementalRequirementToCommunication: () => undefined,
      recordPromptHistory: () => undefined,
      readTaskRecord: (id: string) => records.get(id) ?? null,
      readDisplaySnapshot: (id: string) => records.get(id) ?? null,
      updateTaskRecord: (id: string, patch: Partial<LoopTaskRecord>) => {
        const current = records.get(id);
        if (!current) return null;
        const updated = { ...current, ...patch, updatedAt: current.updatedAt + 1 };
        records.set(id, updated);
        return updated;
      },
      listTaskStoreFiles: () => [],
      readTaskStoreTasks: () => [],
      collectRunningTaskIds: () => running,
      readTextFileIfNonEmpty: () => null,
      fileExists: () => false,
      writeTextFileEnsuringDir: () => true,
      getActiveSubtaskIds: () => [],
      buildCompletedConclusionAndSummaryMarkdown: () => "",
      resolveMainPromptTarget: (task: LoopTaskRecord) => ({ tabId: `main-${task.id}`, cli: task.cli, sessionId: task.sessionId }),
      isTabRunActive: () => false,
      revealPanelView: async () => undefined,
      switchVisibleConversationTabForLoop: async () => undefined,
      restoreOriginalLoopRuntime: async (task: LoopTaskRecord) => ({
        ok: true,
        target: { tabId: `main-${task.id}`, cli: task.cli, sessionId: task.sessionId },
      }),
      resumeLoopSubtasks: async (id: string) => {
        classicResumptions.push({ taskId: id, attempts: records.get(id)?.subTasks.map(child => child.classicAttemptId ?? "") ?? [] });
        return false;
      },
      runLoopPrompt: async (_input: unknown, options: Record<string, unknown>) => {
        const task = records.get(String(options.resumeTaskId));
        continuations.push({
          taskId: options.resumeTaskId as string | undefined,
          mode: options.schedulingMode,
          attempts: (task?.loopPlus as { running?: Array<{ attemptId: string }> } | undefined)?.running?.map(attempt => attempt.attemptId) ?? [],
        });
      },
      stopRunsForTask: (id: string) => { stopped.push(id); },
      markTaskStoppedByUser: (id: string) => {
        const current = records.get(id);
        if (!current) return null;
        const updated = { ...current, status: "stopped" as const, userStopSource: "group-chat" as const };
        records.set(id, updated);
        return updated;
      },
      postPanelState: async () => undefined,
      getActiveConversationTaskId: () => null,
      showInformationMessage: () => undefined,
      showWarningMessage: (message: string) => { throw new Error(message); },
      pickTask: async () => null,
      getSelectedCliModel: () => "model",
      getActiveConfigIdForCli: () => "config",
      t: (key: string) => key,
    } as any);

    const editors = [restoredPanel(), restoredPanel()];
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index]!;
      const editor = editors[index]!;
      coordinator.restore(editor.native, { loopGroupChat: {
        taskId: id, workspaceKey: "workspace-recovery", cli: "codex", sessionId: `session-${id}`,
      } }, "workspace-recovery");
      editor.send({ type: "loopGroupChatChat:loadingReady" });
    }
    await new Promise((resolve) => setImmediate(resolve));

    const observedBindings = [...panelsByTaskId.entries()].map(([id, panel]) => [id, panel.binding?.taskId,
      panel.binding?.workspaceKey, panel.getState()?.task.id]);
    assert.deepEqual(observedBindings, ids.map(id => [id, id, "workspace-recovery", id]));
    assert.match(editors[0]!.html(), new RegExp(ids[0]!));
    assert.match(editors[1]!.html(), new RegExp(ids[1]!));

    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index]!;
      editors[index]!.send({ type: "loopGroupChatChat:continueTask", requestId: `continue-${id}`, prompt: "继续" });
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(continuations, [
      { taskId: ids[0], mode: undefined, attempts: [] },
      { taskId: ids[1], mode: "event_driven", attempts: [`attempt-${ids[1]}`] },
    ]);
    assert.deepEqual(classicResumptions, [{ taskId: ids[0], attempts: [`attempt-${ids[0]}`] }]);
    assert.equal(records.get(ids[0]!)?.subTasks[0]?.classicAttemptId, `attempt-${ids[0]}`);

    // The explicit task-tab open path is the known-good comparison and must
    // leave each cold-restored panel on the same authoritative task state.
    for (const id of ids) {
      const before = panelsByTaskId.get(id)?.getState()?.task.id;
      await coordinator.open(id, { focus: true });
      assert.equal(panelsByTaskId.get(id)?.getState()?.task.id, before);
    }

    running = new Set(ids);
    for (let index = 0; index < ids.length; index += 1) {
      const id = ids[index]!;
      const current = records.get(id)!;
      records.set(id, { ...current, status: "running", runtimeInterrupted: undefined,
        activeSubtaskId: `child-${id}`, activeSubtaskIds: [`child-${id}`] });
      editors[index]!.send({ type: "loopGroupChatChat:stopTask" });
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(stopped, ids);
    assert.deepEqual(ids.map(id => records.get(id)?.userStopSource), ["group-chat", "group-chat"]);
    for (const editor of editors) (editor.native as any).dispose();
});
