import * as assert from "node:assert/strict";
import { test } from "node:test";
import { createLoopPlusUserMessages } from "../../extensionHost/loopPlusUserMessages";
import { buildLoopPlusIdleSupplement } from "../../extensionHost/loopPlusPromptBuilders";
import { createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopTaskRecord, OrdinaryLoopTaskVersion } from "../../loopTaskStore";

function fixture(status: LoopTaskRecord["status"] = "running") {
  const maxConcurrency = 3;
  const runtime = {
    taskId: "parent",
    scheduler: createLoopPlusScheduler({ maxConcurrency }),
    createScheduler: createLoopPlusScheduler,
    released: false,
    stopRequested: false,
    stopping: false,
    autoPaused: false,
    pauseStatus: "error" as const,
    supplementCommitBlocked: false,
    forcePrompt: true,
    pumpRequested: true,
    currentMain: null as object | null,
    interruptedMain: null as object | null,
    claimedMainRecovery: null as object | null,
  };
  let stored: LoopTaskRecord = {
    id: runtime.taskId, cli: "codex", workspaceKey: "workspace", taskStoreFile: "tasks.json", rootPrompt: "initial",
    schedulingMode: "event_driven", status, currentRound: 1,
    createdAt: 1, updatedAt: 1, communicationDir: "communications", mainCommunicationFile: "main.md",
    subTasks: [], rounds: [], completionRoundSummaries: [], completionRequirementCoverage: [],
    loopPlus: runtime.scheduler.snapshot(),
  };
  const readQueue = () => createLoopPlusScheduler({ snapshot: stored.loopPlus }).snapshot().userMessageQueue;
  const events: string[] = [];
  let live = true;
  let writeResult: "commit" | "reject" | "throw" = "commit";
  const updateTask = (taskId: string, patch: Partial<LoopTaskRecord>) => {
    assert.equal(taskId, stored.id);
    stored = { ...stored, ...patch };
    return stored;
  };
  const messages = createLoopPlusUserMessages({
    getRuntime: (taskId) => live && taskId === runtime.taskId ? runtime : undefined,
    readTask: (taskId) => taskId === stored.id ? stored : null,
    updateTask,
    writeIdleTask: updateTask,
    commitOrdinaryRun: (expected, patch, retainedStatus?: OrdinaryLoopTaskVersion["retainedStatus"]) => {
      assert.equal(expected, stored);
      assert.deepEqual(runtime.scheduler.snapshot().userMessageQueue, readQueue());
      events.push(`commit:${retainedStatus ?? "-"}`);
      if (writeResult === "throw") throw new Error("write outcome unknown");
      if (writeResult === "reject") return null;
      return updateTask(expected.id, patch);
    },
    now: () => 42,
    maxConcurrency: () => maxConcurrency,
    armLifecycle: () => {
      assert.deepEqual(runtime.scheduler.snapshot().userMessageQueue, readQueue());
      events.push("arm");
    },
    supersedeMainRecovery: () => {
      runtime.interruptedMain = null;
      runtime.claimedMainRecovery = null;
      events.push("supersede");
    },
    requestPump: () => { events.push("pump"); },
    appendSupplementalRequirementToCommunication: (_task, requirement) => { events.push(`append:${requirement}`); },
  });
  return {
    runtime, messages, events, updateTask, readQueue, read: () => stored,
    setLive: (value: boolean) => { live = value; },
    setWriteResult: (result: typeof writeResult) => { writeResult = result; },
  };
}

test("a live supplement commits the queue and requirements before rearming and superseding recovery", () => {
  const { runtime, messages, events, read } = fixture("needs-review");
  runtime.autoPaused = true;
  runtime.supplementCommitBlocked = true;
  runtime.interruptedMain = {};
  assert.equal(messages.submitSupplementalRequirement(" parent ", "  follow up  "), "live");
  assert.deepEqual(events, ["commit:needs-review", "arm", "supersede", "pump"]);
  assert.equal(runtime.autoPaused, false);
  assert.equal(runtime.supplementCommitBlocked, false);
  assert.equal(read().status, "running");
  assert.equal(read().updatedAt, 42);
  assert.deepEqual(read().supplementalRequirements, ["follow up"]);
  assert.deepEqual(runtime.scheduler.snapshot().userMessageQueue, ["follow up"]);

  runtime.currentMain = {};
  assert.equal(messages.submitSupplementalRequirement("parent", "follow up"), "live");
  assert.deepEqual(events, ["commit:needs-review", "arm", "supersede", "pump", "commit:-"]);
  assert.deepEqual(runtime.scheduler.snapshot().userMessageQueue, ["follow up", "follow up"]);
});

test("uncommitted supplements preserve the scheduler and block automatic progress on indeterminate writes", () => {
  const env = fixture();
  const scheduler = env.runtime.scheduler;
  env.setWriteResult("reject");
  assert.equal(env.messages.submitSupplementalRequirement("parent", "definite rejection"), "rejected");
  assert.equal(env.runtime.scheduler, scheduler);
  assert.equal(env.runtime.supplementCommitBlocked, false);

  env.setWriteResult("throw");
  assert.equal(env.messages.submitSupplementalRequirement("parent", "unknown write"), "rejected");
  assert.equal(env.runtime.scheduler, scheduler);
  assert.deepEqual(env.readQueue(), []);
  assert.equal(env.read().supplementalRequirements, undefined);
  assert.equal(env.runtime.supplementCommitBlocked, true);
  assert.equal(env.runtime.autoPaused, true);
  assert.equal(env.runtime.forcePrompt, false);
  assert.equal(env.runtime.pumpRequested, false);
  assert.deepEqual(env.events, ["commit:-", "commit:-"]);
});

test("a held supplement is durable without a wake and survives a detached runtime", () => {
  const env = fixture("needs-review");
  env.updateTask("parent", { loopPlusBlockerKind: "admin_required", loopPlusBlockReview: { state: "pending" } });
  assert.equal(env.messages.submitSupplementalRequirement("parent", "held"), "stored");
  assert.equal(env.messages.submitUserMessage("parent", "generic wake"), false);
  assert.deepEqual(env.runtime.scheduler.snapshot().userMessageQueue, ["held"]);
  assert.deepEqual(env.read().loopPlusBlockReview, { state: "pending" });
  env.setLive(false);
  assert.equal(env.messages.submitSupplementalRequirement("parent", "detached"), "stored");
  assert.equal(env.messages.submitSupplementalRequirement("parent", "  "), "rejected");
  assert.equal(env.messages.submitSupplementalRequirement("unknown", "ignored"), "rejected");
  assert.deepEqual(env.readQueue(), ["held", "detached"]);
  assert.deepEqual(env.read().supplementalRequirements, ["held", "detached"]);
  assert.equal(env.read().status, "needs-review");
  assert.deepEqual(env.events, ["commit:needs-review", "commit:needs-review"]);
});

test("idle recovery persists its notice once and can wake again from the durable queue", () => {
  const { messages, runtime, events, updateTask, readQueue, read } = fixture();
  updateTask("parent", { runtimeInterrupted: true });
  const notice = buildLoopPlusIdleSupplement([]);
  messages.submitIdleSupplement(runtime, read(), runtime.scheduler.snapshot());
  messages.submitIdleSupplement(runtime, read(), runtime.scheduler.snapshot());
  assert.deepEqual(read().supplementalRequirements, [notice]);
  assert.deepEqual(readQueue(), [notice]);
  assert.equal(read().runtimeInterrupted, undefined);
  assert.deepEqual(events, ["commit:-", "pump", `append:${notice}`, "pump"]);
});
