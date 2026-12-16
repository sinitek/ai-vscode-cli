import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const testHome = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-loop-identity-transaction-"));
process.env.HOME = testHome;
process.env.USERPROFILE = testHome;

const store = require("../../loopTaskStore") as typeof import("../../loopTaskStore");
type LoopTaskRecord = import("../../loopTaskStore").LoopTaskRecord;

let sequence = 0;
function createTask(): LoopTaskRecord {
  const id = `identity-transaction-${++sequence}`;
  const communication = store.getLoopCommunicationPaths(id);
  return {
    id,
    cli: "codex",
    workspaceKey: id,
    sessionId: null,
    taskStoreFile: store.buildLoopTaskStoreFile("codex", id, null, id),
    rootPrompt: "Complete one Loop task.",
    status: "running",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    maxRounds: 1,
    currentRound: 1,
    communicationDir: communication.dir,
    mainCommunicationFile: communication.mainFile,
    activeSubtaskId: null,
    activeSubtaskIds: [],
    subTasks: [],
    rounds: [],
    supplementalRequirements: [],
    completionRoundSummaries: [],
    completionRequirementCoverage: [],
  };
}

test.after(() => {
  fs.rmSync(testHome, { recursive: true, force: true });
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalUserProfile;
});

test("ordinary terminal update retries a transient identity lock and persists the successful end state", () => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });

  const lockFile = path.join(testHome, ".sinitek_cli", "loop-task-identities", "transaction.lock");
  fs.writeFileSync(lockFile, "concurrent identity transaction", { flag: "wx" });
  const wait = Atomics.wait;
  let persistenceAttempts = 0;
  Atomics.wait = (() => {
    persistenceAttempts++;
    fs.unlinkSync(lockFile);
    return "timed-out";
  }) as typeof Atomics.wait;

  try {
    const committed = store.updateLoopTaskRecord(task.id, {
      status: "completed",
      finalSummary: "CLI 已成功结束",
    });

    assert.equal(persistenceAttempts, 1);
    assert.equal(committed?.status, "completed");
    assert.equal(store.readLoopTaskRecord(task.id)?.status, "completed");
    assert.equal(store.readLoopTaskRecord(task.id)?.finalSummary, "CLI 已成功结束");
  } finally {
    Atomics.wait = wait;
  }
});

test("ordinary writer distinguishes a transient identity lock from a controlled owner identity", () => {
  const task = createTask();
  store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] });

  const lockFile = path.join(testHome, ".sinitek_cli", "loop-task-identities", "transaction.lock");
  fs.writeFileSync(lockFile, "concurrent identity transaction", { flag: "wx" });
  assert.throws(
    () => store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] }),
    (error: unknown) => error instanceof store.OrdinaryUpdateIdentityLockBusy,
  );
  fs.unlinkSync(lockFile);

  const identities = require("../../loopTaskIdentityCatalog") as typeof import("../../loopTaskIdentityCatalog");
  const ownedRoot = path.join(testHome, ".sinitek_cli", "owned-tasks");
  fs.mkdirSync(ownedRoot, { recursive: true });
  const ownedFile = path.join(ownedRoot, "loop-tasks.json");
  identities.initializeLoopTaskIdentityCatalog(ownedRoot, () => new Map([[ownedFile, [{ id: task.id }]] ]));

  assert.throws(
    () => store.writeLoopTaskStore(task.taskStoreFile, { tasks: [task] }),
    /Controlled task identities require owner transactions/,
  );
  assert.equal(JSON.parse(fs.readFileSync(task.taskStoreFile, "utf8")).tasks[0].status, "running");
});
