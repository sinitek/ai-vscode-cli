import assert = require("node:assert/strict");
import test = require("node:test");
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskStore } from "../../promptRunState";

const WORKERS = 12;
const APPENDS_PER_WORKER = 8;

const workerSource = `
const { appendTaskRunToStore, cleanupTaskStoreRetention } = require(process.argv[1]);
const taskStoreFile = process.argv[2];
const worker = process.argv[3];
const deps = {
  taskStoreFile,
  isCliName: value => value === "codex",
  isLoopTaskRole: value => value === "main" || value === "subtask",
  isTimestampWithinHistoryRetention: () => true,
  logError: (event, payload) => { console.error(event, JSON.stringify(payload)); process.exitCode = 1; },
};
for (let index = 0; index < ${APPENDS_PER_WORKER}; index += 1) {
  const attemptId = worker + "-" + index;
  const now = Date.now();
  if (!appendTaskRunToStore({ id: attemptId, cli: "codex", sessionId: worker, prompt: "parallel append",
    startedAt: now, endedAt: now, durationMs: 0, status: "end", taskRole: "subtask", loopTaskId: "parent",
    loopRound: 1, loopSubtaskId: worker, loopAttemptId: attemptId, loopPlusNativeFinal: true }, deps)) process.exitCode = 1;
  if (Number(worker) % 2 === 0) cleanupTaskStoreRetention(deps);
}
`;

function runWorker(modulePath: string, storePath: string, worker: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", workerSource, modulePath, storePath, String(worker)], { stdio: "ignore" });
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(`任务记录追加进程退出码为 ${code}`)));
  });
}

test("parallel extension hosts retain every native completion run during concurrent retention cleanup", async t => {
  const root = mkdtempSync(join(tmpdir(), "sinitek-task-run-race-"));
  const storePath = join(root, "tasks.json");
  writeFileSync(storePath, JSON.stringify({ runs: [] }), "utf8");
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const modulePath = join(__dirname, "../../promptRunState.js");
  await Promise.all(Array.from({ length: WORKERS }, (_, worker) => runWorker(modulePath, storePath, worker)));

  const store = JSON.parse(readFileSync(storePath, "utf8")) as TaskStore;
  assert.equal(store.runs.length, WORKERS * APPENDS_PER_WORKER);
  assert.equal(new Set(store.runs.map(run => run.id)).size, store.runs.length);
  assert.ok(store.runs.every(run => run.status === "end" && run.loopPlusNativeFinal === true));
});
