import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { installVscodeMock } from "../vscodeMock";
import { getLegacyLoopStoragePaths } from "../../loopLegacyMigration";
import { hasRetiredDepartmentIdentity, isRetiredDepartmentTab } from "../../retiredDepartmentIdentity";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { PromptRunTarget } from "../../promptRunTypes";
import type { PanelMessageHandlerDeps } from "../../sessionMessageHandlers";
import type { ConversationTabRecord } from "../../sessionTabs";

installVscodeMock();
const home = fs.mkdtempSync(path.join(os.tmpdir(), "retired-department-resume-"));
const homeMock = test.mock.method(os, "homedir", () => home);
const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
const { createPromptRunRuntimeHost } = require("../../extensionHost/promptRunRuntime") as typeof import("../../extensionHost/promptRunRuntime");
const { handleSendPromptMessage } = require("../../sessionMessageActions") as typeof import("../../sessionMessageActions");
homeMock.mock.restore();
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const currentTime = Date.now();
const tab: ConversationTabRecord = { id: "tab", cli: "codex", sessionId: "session", sessionIdByCli: { codex: "session" }, createdAt: 1 };
const target: PromptRunTarget = { tabId: tab.id, cli: tab.cli, sessionId: tab.sessionId };

function task(id: string, ageMs: number, overrides: Partial<LoopTaskRecord> = {}): LoopTaskRecord {
  const updatedAt = currentTime - ageMs;
  return {
    id,
    cli: "codex",
    workspaceKey: "workspace",
    taskStoreFile: store.getLoopTaskStoreSessionFile("workspace", "codex", "session"),
    rootPrompt: id,
    status: "stopped",
    createdAt: updatedAt,
    updatedAt,
    currentRound: 1,
    communicationDir: path.join(home, id),
    mainCommunicationFile: path.join(home, id, "main.md"),
    sessionId: "session",
    subTasks: [],
    rounds: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
    ...overrides,
  };
}

function selector() {
  const deps: Partial<Parameters<typeof createPromptRunRuntimeHost>[0]> = {
    getActiveWorkspaceKey: () => "workspace",
    getConversationTabById: () => tab,
    getConversationTabs: () => [tab],
    loadSessionMessages: () => [],
    getPendingSessionDraft: () => ({ messages: [] }),
    resolveLoopTaskSessionId: (candidate: PromptRunTarget) => candidate.sessionId,
  };
  return createPromptRunRuntimeHost(deps as Parameters<typeof createPromptRunRuntimeHost>[0]);
}

function writeTasks(tasks: LoopTaskRecord[]): void {
  const file = store.getLoopTaskStoreSessionFile("workspace", "codex", "session");
  store.writeLoopTaskStore(file, { tasks });
  assert.equal(store.readLoopTaskStore(file).tasks.length, tasks.length);
}

test("ordinary resumable session task wins over an older retired history record", () => {
  const ordinary = task("ordinary", 10, { schedulingMode: "event_driven" });
  const olderOrdinary = task("older-ordinary", 20);
  const retired = task("retired", 30, { status: "completed", departmentInvalid: true });
  const runtime = selector();
  writeTasks([ordinary]);
  assert.equal(runtime.findResumableLoopTaskForTarget(target)?.id, ordinary.id);
  writeTasks([retired, olderOrdinary, ordinary]);
  assert.equal(runtime.findResumableLoopTaskForTarget(target)?.id, ordinary.id);
});

test("real store rejects explicitly bound and retired-only targets before writes, migration or runner entry", async () => {
  const retired = task("retired-only", 20, { status: "completed", departmentInvalid: true });
  const ordinary = task("resumable", 10, { schedulingMode: "event_driven" });
  const legacy = getLegacyLoopStoragePaths(path.join(home, ".sinitek_cli"));
  const oldOrdinary = task("migratable", 30, { sessionId: "migratable-session", taskStoreFile: legacy.taskStoreFlatFile });
  const legacyBytes = JSON.stringify({ tasks: [oldOrdinary] });
  fs.writeFileSync(legacy.taskStoreFlatFile, legacyBytes);
  const migratedFile = store.getLoopTaskStoreSessionFile(oldOrdinary.workspaceKey, oldOrdinary.cli, oldOrdinary.sessionId!);
  const runtime = selector();
  for (const explicitlyBound of [true, false]) {
    writeTasks(explicitlyBound ? [retired, ordinary] : [retired]);
    const storeBytes = fs.readFileSync(retired.taskStoreFile, "utf8");
    const boundTab = explicitlyBound ? { ...tab, loopTaskId: retired.id } : tab;
    const errors: string[] = [];
    let bindingChecks = 0;
    let candidateChecks = 0;
    const unexpected = () => assert.fail("refused submission reached a mutation or execution port");
    const deps: Partial<PanelMessageHandlerDeps> = {
      isInteractiveMode: (value: unknown): value is "loop_plus" => value === "loop_plus",
      normalizeVisibleInteractiveMode: (value) => value,
      getConversationTabById: () => boundTab,
      getCurrentCli: () => "codex",
      isRetiredDepartmentTab: () => {
        bindingChecks += 1;
        return isRetiredDepartmentTab(boundTab, null, (id) =>
          hasRetiredDepartmentIdentity(store.readLoopTaskRecord(id, { skipLegacyMigration: true })));
      },
      resolveLoopResumeTaskFromPrompt: () => {
        candidateChecks += 1;
        return runtime.findResumableLoopTaskForTarget(target);
      },
      showWebviewError: (_title, message) => { errors.push(String(message)); },
      setActiveConversationTab: unexpected,
      setWorkspaceInteractiveModeForCli: unexpected,
      recordPromptHistory: unexpected,
      pausePromptForTab: unexpected,
      preloadUserMessageForPrompt: unexpected,
      runLoopPrompt: unexpected,
      runPrompt: unexpected,
    };
    await handleSendPromptMessage({ type: "sendPrompt", tabId: tab.id, prompt: "继续", interactiveMode: "loop_plus" }, deps as PanelMessageHandlerDeps);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /已退役/);
    assert.equal(bindingChecks, 1);
    assert.equal(candidateChecks, explicitlyBound ? 0 : 1);
    assert.equal(fs.readFileSync(retired.taskStoreFile, "utf8"), storeBytes);
    assert.equal(fs.readFileSync(legacy.taskStoreFlatFile, "utf8"), legacyBytes);
    assert.equal(fs.existsSync(migratedFile), false);
  }
  store.listLoopTaskStoreFiles();
  assert.equal(fs.existsSync(legacy.taskStoreFlatFile), false);
  assert.equal(store.readLoopTaskStore(migratedFile).tasks[0]?.id, oldOrdinary.id);
});
