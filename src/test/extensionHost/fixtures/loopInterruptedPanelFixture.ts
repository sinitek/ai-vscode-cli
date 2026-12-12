import assert = require("node:assert/strict");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import vm = require("node:vm");
import ts = require("typescript");
import { createHash } from "node:crypto";
import { withLoopPlusAcceptReviews } from "../../loopPlusAcceptFixture";
import { createLoopPlusScheduler } from "../../../loopPlusScheduler";
import { installVscodeMock } from "../../vscodeMock";
import type { LoopTaskRecord } from "../../../loopTaskStore";
import type { PromptRunInput } from "../../../promptRunTypes";
import type { LoopGroupChatPanelMessage } from "../../../webview/loopGroupChatPanelTypes";
import { normalizeLoopSubtaskSession } from "../../../loopSubtaskSession";
import { resolveLoopSubtaskConversationContextFromMessages } from "../../../loopConversationPresentation";
import { applyLoopModelRoutingToPrompt } from "../../../loopModelSwitch";
import { createLoopPlusRuntimeFixture, waitForLoopPlus } from "./loopPlusRuntimeFixture";

installVscodeMock();
const { LoopGroupChatPanel, buildLoopGroupChatPanelHtml } = require("../../../webview/loopGroupChatPanel") as typeof import("../../../webview/loopGroupChatPanel");
const { createLoopGroupChatPanelCoordinator, buildLoopGroupChatPanelState } = require("../../../extensionHost/loopGroupChatPanelCoordinator") as typeof import("../../../extensionHost/loopGroupChatPanelCoordinator");
const { createLoopModelSwitchResumeCoordinator } = require("../../../extensionHost/loopModelSwitchResume") as typeof import("../../../extensionHost/loopModelSwitchResume");
const { createLoopOrchestrationHost } = require("../../../extensionHost/loopOrchestration") as typeof import("../../../extensionHost/loopOrchestration");

// Like the existing extension stop harness: execute current composition-root closures,
// rather than copying the workspace/session checks into the test.
function extensionClosures() {
  const file = path.join(process.cwd(), "src/extension.ts");
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  let resolver = "";
  const wired = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === "resolvePanelSubtaskSessionToken") resolver = node.getText(source);
    if (ts.isCallExpression(node) && ["createLoopGroupChatPanelCoordinator", "createLoopModelSwitchResumeCoordinator"].includes(node.expression.getText(source))) {
      const object = node.arguments[0];
      assert.ok(object && ts.isObjectLiteralExpression(object));
      for (const member of object.properties) {
        if (ts.isPropertyAssignment(member) && ["resumeInterruptedSubtask", "runClassicSubtask"].includes(member.name.getText(source))) {
          wired.set(member.name.getText(source), member.initializer.getText(source));
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(resolver && wired.size === 2, "extension resume composition must remain wired");
  return ts.transpileModule(`${resolver}\n({ resolvePanelSubtaskSessionToken, resume: ${wired.get("resumeInterruptedSubtask")}, runClassic: ${wired.get("runClassicSubtask")} })`,
    { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS } }).outputText;
}

export async function createInterruptedPanelFixture(mode: "classic" | "plus") {
  const temporaryRoot = path.join(os.homedir(), "work", "tmp");
  fs.mkdirSync(temporaryRoot, { recursive: true });
  const root = fs.mkdtempSync(path.join(temporaryRoot, "interrupted-panel-"));
  const storeFile = path.join(root, "tasks.json");
  const sessions = new Map<string, import("../../../webview/types").ChatMessage[]>();
  const sessionReads: string[] = [];
  const warnings: string[] = [];
  const notices: string[] = [];
  const posted: any[] = [];
  const classicCalls: Array<{ input: PromptRunInput; tabId: string | null | undefined; sessionId: string | null | undefined }> = [];
  const targets = new Map<string, { tabId: string; cli: "codex"; sessionId: string | null }>();
  let failWrite = false;
  const read = (): LoopTaskRecord => JSON.parse(fs.readFileSync(storeFile, "utf8"));
  const save = (task: LoopTaskRecord): void => fs.writeFileSync(storeFile, JSON.stringify(task));
  const update = (_id: string, patch: Partial<LoopTaskRecord>): LoopTaskRecord => {
    if (failWrite) throw new Error("fixture ENOSPC: resume transition");
    const task = { ...read(), ...patch };
    save(task);
    return task;
  };
  let releaseClassic: (() => void) | undefined;
  const runtime = mode === "plus" ? createLoopPlusRuntimeFixture({
    taskPersistence: { create: task => { save({ ...task, taskStoreFile: storeFile }); return read(); }, read: id => fs.existsSync(storeFile) && read().id === id ? read() : null,
      save, update, remove: () => undefined },
  }) : undefined;
  const classic = createLoopOrchestrationHost({
    readLoopTaskRecord: read, updateLoopTaskRecord: update,
    getActiveLoopSubtaskIds: task => [...(task.activeSubtaskIds ?? [])],
    isLoopTaskExecutionInterrupted: () => read().status !== "running",
    createMessageId: () => "progress", getLoopMessagesForTarget: () => [], appendMessageToStore: () => undefined,
    persistLoopMessagesForTarget: () => undefined, sendPanelMessage: () => undefined,
    buildSubagentProgressLabels: () => ({} as never),
    createSubagentProgressController: () => ({ getMessage: () => null, update: () => undefined } as never),
    createLoopSubtaskProgressMonitor: () => ({ start: () => undefined, sync: () => undefined, finish: () => undefined } as never),
    createLoopSubtaskRunTarget: (_cli, options) => {
      const target = { tabId: `classic-${options?.loopSubtaskId}`, cli: "codex" as const, sessionId: options?.sessionId ?? null };
      targets.set(target.tabId, target);
      return target;
    },
    prepareLoopSubtaskCommunicationFile: (_task, subtask) => path.join(root, `${subtask.id}.md`),
    buildLoopSubtaskStartedText: () => "启动", buildLoopSubtaskRetryText: () => "重试",
    appendSystemMessageForLoop: () => undefined, getLoopSubtaskDisplayTitle: (_i, subtask) => subtask.title,
    formatLoopGroupChatMemberName: title => title ?? "成员", ensureLoopMainSubChatTranscript: () => path.join(root, "chat.md"),
    resolvePromptRunTargetSessionId: target => target.sessionId ?? null,
    switchVisibleConversationTabForLoop: async () => null,
    getActiveConfigIdForCli: () => "fixture-config", resolvePromptRunModelForRole: () => "coding-model",
    resolvePromptRunThinkingModeForRole: () => undefined, refreshOpenLoopGroupChatPanelForTask: () => undefined,
    runPrompt: (input, options) => {
      classicCalls.push({ input, tabId: options?.targetTabId, sessionId: targets.get(options?.targetTabId ?? "")?.sessionId });
      options?.onStarted?.();
      return new Promise<void>(resolve => { releaseClassic = resolve; });
    },
    getLoopRoundRunStatus: () => "stopped", appendLoopRound: () => null, buildLoopRoundSummary: () => "中断",
    getLastLoopAssistantContent: () => null, mapLoopRunStatusToSubagentStatus: () => "interrupted",
    finalizeLoopSubtaskRun: async () => "committed", logError: (_event, payload) => { warnings.push(JSON.stringify(payload)); },
    errorToMessage: String, t: () => "等待",
  });
  let taskId = "classic-panel-parent";
  let run: Promise<unknown> | undefined;
  if (runtime) {
    runtime.queueMain((input, tabId) => runtime.publish(input, tabId, { status: "end", content: JSON.stringify({
      status: "dispatch", progressEstimate: { delivered: 0, implementation: 100, verification: 0, rework: 0 },
      subtasks: ["repair", "sibling"].map(id => ({ id, title: id, progressWeightPercent: 10, writeFiles: [`src/${id}.ts`],
        prompt: `Implement the independent ${id} task, preserve the original requirements and report concrete changes and verification.` })),
    }) }));
    runtime.queueMain((input, tabId) => {
      const event = createLoopPlusScheduler({ snapshot: read().loopPlus }).snapshot().currentReview!;
      runtime.publish(input, tabId, { status: "end", content: JSON.stringify(withLoopPlusAcceptReviews({
        status: "accept", progressPercent: 0,
        progressEstimate: { delivered: 0, implementation: 80, verification: 10, rework: 10 },
        reviewEventId: event.eventId, subtasks: [],
        reviews: [{ reviewEventId: event.eventId, acceptance: "failed", reason: "返修上下文：首次交付缺少失败恢复验证",
          repairGuidance: "保留原始目标，补失败恢复测试并复验。" }],
      })) });
    });
    run = runtime.adapter.runEventDriven({ displayPrompt: "只续跑所选返修任务", modelPrompt: "只续跑所选返修任务", contextTags: [],
      loopSubtaskMode: "fullstack", loopSubtaskConfigId: "fixture-config", loopSubtaskModel: "coding-model" }, { schedulingMode: "event_driven" }, runtime.target);
    await waitForLoopPlus(() => runtime.parkedSubtaskIds().length === 2, "two members start");
    taskId = runtime.createdTaskIds[0];
    const initialAttempt = runtime.peekParked("repair")!.input.loopAttemptId;
    runtime.finishParked("repair", { status: "error", failureDetail: "首次交付失败" });
    await waitForLoopPlus(() => Boolean(runtime.peekParked("repair") && runtime.peekParked("repair")!.input.loopAttemptId !== initialAttempt), "failed review creates an actual rework attempt");
    runtime.finishParked("repair", { status: "stopped", content: "返修中断" });
    runtime.finishParked("sibling", { status: "stopped", content: "兄弟中断" });
    await waitForLoopPlus(() => read().subTasks.every(item => item.status === "blocked"), "both members interrupted");
  } else {
    save({ id: taskId, cli: "codex", workspaceKey: "workspace", taskStoreFile: storeFile,
      rootPrompt: "经典 Loop 只恢复原成员", status: "stopped", runtimeInterrupted: true, createdAt: 1, updatedAt: 1,
      currentRound: 3, maxRounds: 10, communicationDir: root, mainCommunicationFile: path.join(root, "main.md"), sessionId: "main-session",
      subTasks: ["repair", "sibling"].map(id => ({ id, title: id, prompt: `只处理 ${id}`, status: "blocked" })),
      activeSubtaskIds: ["repair", "sibling"], rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [] });
  }
  const original = read();
  const repairAttempt = runtime ? createLoopPlusScheduler({ snapshot: original.loopPlus }).snapshot().seenAttempts.find(item => item.subtaskId === "repair" && item.disposition === "open") : undefined;
  if (runtime) assert.ok(repairAttempt?.repairOfAttemptId, "selected member is a real failed-review rework");
  // The fixture bypasses runPromptNow, which persists the first main round in the extension.
  save({ ...original, ...(runtime ? { currentRound: 1 } : {}), originProfile: { configId: "fixture-config" }, subTasks: original.subTasks.map(item => ({ ...item,
    executionSession: { cli: "codex", configId: "fixture-config", sessionId: `original-${item.id}-session` },
  })) });
  for (const subtask of read().subTasks) {
    const attemptId = runtime ? createLoopPlusScheduler({ snapshot: read().loopPlus }).snapshot().running.find(item => item.subtaskId === subtask.id)?.attemptId : undefined;
    sessions.set(`original-${subtask.id}-session`, [{ id: `history-${subtask.id}`, role: "user", content: "原始执行上下文",
      taskRole: "subtask", loopTaskId: taskId, loopSubtaskId: subtask.id, loopRound: read().currentRound, ...(attemptId ? { loopAttemptId: attemptId } : {}) }]);
  }
  const sandbox: Record<string, any> = {
    activeWorkspaceKey: "workspace", readLoopTaskRecord: read, createHash, normalizeLoopSubtaskSession,
    resolveLoopSubtaskConversationContextFromMessages, applyLoopModelRoutingToPrompt,
    getLoopPlusOrchestrationHost: () => runtime!.adapter.host(), requireLoopOrchestrationHost: () => classic,
    loopOrchestrationOwnership: { getCount: () => 0 }, ensureConversationTabs: () => ({ tabs: [] }),
    resolveLoopSubtaskConversationContext: () => null, isTabRunActive: () => false,
    loadSessionMessages: (_cli: string, sessionId: string) => { sessionReads.push(sessionId); return sessions.get(sessionId) ?? []; },
    resolveLoopMainPromptTarget: () => ({ tabId: "main", cli: "codex", sessionId: "main-session" }), t: () => "继续",
  };
  const wiring = vm.runInNewContext(extensionClosures(), sandbox) as {
    resolvePanelSubtaskSessionToken: (task: LoopTaskRecord, id: string, round: number, attemptId?: string) => string | null;
    resume: (task: LoopTaskRecord, input: any) => boolean | Promise<boolean>;
    runClassic: Parameters<typeof createLoopModelSwitchResumeCoordinator>[0]["runClassicSubtask"];
  };
  sandbox.loopModelSwitchResumeCoordinator = createLoopModelSwitchResumeCoordinator({
    readTask: read, updateTask: update, resumeEventDrivenSubtasks: () => false,
    hasClassicController: () => false, waitForClassicIdle: async () => undefined,
    isSubtaskRunning: (id, child) => classic.isSubtaskRunning(id, child), runClassicSubtask: wiring.runClassic,
    onError: error => warnings.push(String(error)),
  });
  let receive!: (message: LoopGroupChatPanelMessage) => Promise<void>;
  let pending = Promise.resolve();
  const native = { webview: { html: "", options: {}, cspSource: "'self'",
    postMessage: async (message: unknown) => { posted.push(message); return true; },
    onDidReceiveMessage: (handler: typeof receive) => { receive = handler; } }, onDidDispose: () => undefined,
    reveal: () => undefined, dispose: () => undefined } as unknown as import("vscode").WebviewPanel;
  const binding = { taskId, workspaceKey: "workspace", cli: "codex" as const, sessionId: read().sessionId ?? null };
  const panels = new Map<string, InstanceType<typeof LoopGroupChatPanel>>();
  const deps: Parameters<typeof createLoopGroupChatPanelCoordinator>[0] = {
    getExtensionUri: () => ({ fsPath: process.cwd() } as any), panelsByTaskId: panels,
    normalizeTaskId: value => typeof value === "string" ? value : null, normalizeSupplementalRequirement: () => null,
    appendSupplementalRequirement: value => [...(value ?? [])], appendSupplementalRequirementToCommunication: () => undefined,
    recordPromptHistory: () => undefined,
    readTaskRecord: (id, source) => id === taskId && (!source || source.workspaceKey === sandbox.activeWorkspaceKey
      && source.taskId === taskId && source.cli === read().cli && source.sessionId === read().sessionId) ? read() : null,
    updateTaskRecord: update, listTaskStoreFiles: () => [], readTaskStoreTasks: () => [],
    collectRunningTaskIds: () => new Set(runtime ? [taskId] : []), readTextFileIfNonEmpty: () => null,
    fileExists: fs.existsSync, writeTextFileEnsuringDir: () => true, getActiveSubtaskIds: task => [...(task.activeSubtaskIds ?? [])],
    buildCompletedConclusionAndSummaryMarkdown: () => "", resolveMainPromptTarget: () => null,
    revealPanelView: async () => undefined, switchVisibleConversationTabForLoop: async () => undefined, isTabRunActive: () => false,
    getActiveConfigIdForCli: () => "fixture-config", getSelectedCliModel: () => "coding-model", runLoopPrompt: async () => { throw new Error("must not run main"); },
    stopRunsForTask: () => undefined, markTaskStoppedByUser: read, postPanelState: async () => undefined,
    getActiveConversationTaskId: () => taskId, showInformationMessage: message => { notices.push(message); },
    showWarningMessage: message => { warnings.push(message); }, pickTask: async () => read(), t: ((key: string) => key) as any,
    resolveResumableSubtaskSession: wiring.resolvePanelSubtaskSessionToken, resumeInterruptedSubtask: wiring.resume,
  };
  const coordinator = createLoopGroupChatPanelCoordinator(deps);
  const panel = new LoopGroupChatPanel({ fsPath: process.cwd() } as any, {
    onMessage: message => { pending = coordinator.handleMessage(taskId, message, panel); },
  }, binding);
  panels.set(taskId, panel);
  const ready = panel.showLoading(taskId, mode === "plus", true, native);
  await receive({ type: "loopGroupChatChat:loadingReady" });
  await ready;
  panel.update(buildLoopGroupChatPanelState(read(), deps));
  await receive({ type: "loopGroupChatChat:domReady", generation: 1 });
  return {
    root, taskId, panel, runtime, read, save, sessions, sessionReads, notices, warnings, posted, classicCalls, repairAttempt,
    state: () => buildLoopGroupChatPanelState(read(), deps), html: () => buildLoopGroupChatPanelHtml(native.webview, panel.getState()!),
    refresh: () => coordinator.refresh(taskId),
    setSessionResolver: (resolver: typeof deps.resolveResumableSubtaskSession) => { deps.resolveResumableSubtaskSession = resolver; },
    failWrites: (value: boolean) => { failWrite = value; }, setWorkspace: (value: string) => { sandbox.activeWorkspaceKey = value; },
    send: async (message: LoopGroupChatPanelMessage) => { await receive(message); await pending; },
    dispose: async () => {
      failWrite = false;
      releaseClassic?.();
      if (runtime) { runtime.adapter.host().stopParent(taskId); runtime.dispose(); await run; }
      for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve));
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Execute the click listener emitted by the real Webview with attributes from its real button. */
export function clickInterruptedMember(html: string, subtaskId = "repair") {
  const buttons = html.match(/<button class="member-resume-button"[^>]*>/gu) ?? [];
  const button = buttons.find(text => text.includes(`data-subtask-id="${subtaskId}"`));
  assert.ok(button, `missing resume button for ${subtaskId}`);
  const attrs = new Map([...button.matchAll(/([\w-]+)="([^"]*)"/gu)].map(match => [match[1], match[2]]));
  const target = { disabled: false, textContent: "↻", title: attrs.get("title"),
    getAttribute: (name: string) => attrs.get(name) ?? null, setAttribute: (name: string, value: string) => attrs.set(name, value) };
  let listener = "";
  for (const match of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gu)) {
    const source = ts.createSourceFile("webview.js", match[1], ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 'document.addEventListener'
        && node.arguments[0]?.getText(source) === '"click"' && node.arguments[1]?.getText(source).includes('action === "resumeInterruptedSubtask"')) {
        listener = node.arguments[1].getText(source);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.ok(listener, "real Webview resume listener must exist");
  const messages: LoopGroupChatPanelMessage[] = [];
  const click = vm.runInNewContext(`(${listener})`, { handleChatImageClick: () => false, handleChatLinkClick: () => false,
    vscode: { postMessage: (message: LoopGroupChatPanelMessage) => messages.push(JSON.parse(JSON.stringify(message))) } });
  click({ target: { closest: () => target } });
  click({ target: { closest: () => target } });
  assert.equal(messages.length, 1, "the disabled button blocks repeated clicks before host feedback");
  assert.equal(target.disabled, true);
  assert.equal(target.textContent, "…");
  return messages[0];
}
