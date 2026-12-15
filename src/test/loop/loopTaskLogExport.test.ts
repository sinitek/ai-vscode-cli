import assert = require("node:assert/strict");
import test = require("node:test");
import type { TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fromBufferPromise } from "yauzl";
import { exportLoopTaskLogArchive } from "../../extensionHost/loopTaskLogExport";
import { formatLocalDate } from "../../logger";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { TaskRunRecord } from "../../promptRunState";

async function readArchive(file: string): Promise<Map<string, string>> {
  const archive = await fromBufferPromise(await fs.readFile(file), { lazyEntries: true, strictFileNames: true });
  const entries = new Map<string, string>();
  return new Promise((resolve, reject) => {
    archive.on("error", reject);
    archive.on("end", () => resolve(entries));
    archive.on("entry", (entry) => {
      void (async () => {
        const stream = (await archive.openReadStreamPromise(entry)).setEncoding("utf8");
        let content = "";
        for await (const text of stream) content += text;
        entries.set(entry.fileName, content);
        archive.readEntry();
      })().catch((error) => {
        archive.close();
        reject(error);
      });
    });
    archive.readEntry();
  });
}

async function makeFixture(t: TestContext) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "sinitek-loop-export-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const data = path.join(home, ".sinitek_cli");
  const logs = path.join(data, "logs");
  const communicationDir = path.join(data, "loop-communications", "test-task");
  const mainCommunicationFile = path.join(communicationDir, "main-task.md");
  await fs.mkdir(logs, { recursive: true });
  await fs.mkdir(path.join(communicationDir, "reviews"), { recursive: true });
  await fs.writeFile(mainCommunicationFile, "群聊和主任务诊断");
  await fs.writeFile(path.join(communicationDir, "reviews", "验收.md"), "验收反馈");
  const now = Date.now();
  const task: LoopTaskRecord = {
    id: "test-task", cli: "codex", workspaceKey: "test-workspace", taskStoreFile: "",
    status: "stopped", schedulingMode: "event_driven", currentRound: 2, rootPrompt: "导出诊断",
    createdAt: now - 1000, updatedAt: now, communicationDir, mainCommunicationFile, subTasks: [], rounds: [],
    completionRoundSummaries: [], completionRequirementCoverage: [],
  };
  const mainRun: TaskRunRecord = {
    id: "test-run", cli: "codex", sessionId: "shared-session", prompt: "主任务",
    startedAt: now - 500, endedAt: now, durationMs: 500, status: "stopped", loopTaskId: task.id, taskRole: "main",
  };
  const unrelatedRun: TaskRunRecord = {
    ...mainRun, id: "other-run", loopTaskId: "other-task", startedAt: now - 100, endedAt: now + 500,
  };
  const date = formatLocalDate(new Date(now));
  const logTime = new Date(now - 250).toISOString();
  await fs.writeFile(path.join(logs, `sinitek-cli.${date}.2.log`), [
    `[${logTime}] [INFO] this-task | {"taskId":"test-task"}`,
    `[${logTime}] [INFO] this-run | {"runId":"test-run"}`,
    `[${logTime}] [INFO] wrong-workspace | {"taskId":"test-task","workspaceKey":"other-workspace"}`,
    `[${logTime}] [INFO] other-task | {"taskId":"test-task-2","runId":"test-run"}`,
    `[${logTime}] [ERROR] unrelated-payload | {"message":"test-task"}`,
    "",
  ].join("\n"));
  await fs.writeFile(path.join(logs, `sinitek-cli.codex.${date}.2.log`), [
    `[${logTime}] [session:shared-session] [event] 历史回放`,
    `[${new Date(now - 50).toISOString()}] [session:shared-session] [event] overlapping-run`,
    `[${new Date(now + 100).toISOString()}] [session:shared-session] [stdout] unrelated-session-use`,
    `[${logTime}] [session:other-session] [event] unrelated-session`,
    "",
  ].join("\n"));
  return { home, data, logs, task, mainRun, unrelatedRun };
}

test("exports a scoped ZIP with persisted main and child replay after the writer process exits", async (t) => {
  const { home, data, logs, task, mainRun, unrelatedRun } = await makeFixture(t);
  const privateFile = path.join(home, "private.md");
  await fs.writeFile(privateFile, "unrelated-file");
  if (process.platform !== "win32") {
    await fs.symlink(privateFile, path.join(task.communicationDir, "linked.md"));
  }
  const loggerFile = path.resolve(__dirname, "../../logger");
  execFileSync(process.execPath, ["-e", `
    const logger = require(${JSON.stringify(loggerFile)});
    (async () => {
      await logger.initLogger();
      logger.setDebugLogging(false);
      const run = { cli: "codex", sessionId: "shared-session", taskRole: "main", runId: "test-run", loopRound: 1 };
      logger.logLoopReplay("test-workspace", "test-task", run, "main-tab", "event", "主任务回放");
      logger.logLoopReplay("test-workspace", "test-task", { ...run, taskRole: "subtask", runId: "child-run",
        loopRound: 2, loopSubtaskId: "child", loopAttemptId: "attempt" }, "child-tab", "stderr", "子任务回放");
      logger.logLoopReplay("other-workspace", "test-task", run, "main-tab", "event", "unrelated-workspace-replay");
      logger.logLoopReplay("test-workspace", "other-task", run, "main-tab", "event", "unrelated-task-replay");
      await logger.flushLoopReplayLogs();
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `], { env: { ...process.env, HOME: home, USERPROFILE: home } });
  assert.equal((await fs.readdir(logs)).filter((name) => name.startsWith("loop-replay.")).length, 3);

  const destination = path.join(home, "任务诊断 ZIP.zip");
  assert.deepEqual(await exportLoopTaskLogArchive(task, [mainRun, unrelatedRun], destination, data), { replay: "recorded" });
  const files = await readArchive(destination);
  assert.equal(JSON.parse(files.get("loop-tasks/task.json")!).id, task.id);
  assert.deepEqual(JSON.parse(files.get("loop-tasks/runs.json")!), [mainRun]);
  assert.equal(files.get("loop-communications/main-task.md"), "群聊和主任务诊断");
  assert.equal(files.get("loop-communications/reviews/验收.md"), "验收反馈");
  assert.equal(files.has("loop-communications/linked.md"), false);
  assert.match(files.get("logs/runtime.log")!, /this-task.*\n.*this-run/u);
  const replay = [...files].find(([name]) => /^replay\/\d/u.test(name))?.[1];
  const [main, subtask] = replay?.trim().split("\n").map((line) => JSON.parse(line)) ?? [];
  assert.equal(main.content, "主任务回放");
  assert.equal(subtask.content, "子任务回放");
  assert.equal(subtask.attemptId, "attempt");
  assert.match(files.get("replay/cli-history.jsonl")!, /历史回放/u);
  assert.doesNotMatch([...files.values()].join("\n"), /(?:unrelated-|wrong-workspace|other-task|overlapping-run)/u);
});

test("exports older tasks with attributable CLI output and reports missing replay when no records remain", async (t) => {
  const { home, data, task, mainRun } = await makeFixture(t);
  const destination = path.join(home, "history.zip");
  assert.deepEqual(await exportLoopTaskLogArchive(task, [mainRun], destination, data), { replay: "historical" });
  assert.match((await readArchive(destination)).get("replay/cli-history.jsonl")!, /历史回放/u);
  assert.deepEqual(await exportLoopTaskLogArchive(task, [], destination, data), { replay: "unavailable" });
  assert.equal((await readArchive(destination)).get("replay/cli-history.jsonl"), "");
  await assert.rejects(exportLoopTaskLogArchive(task, [], data, data));
  assert.ok(!(await fs.readdir(home)).some((name) => name.startsWith(".sinitek-loop-export-")));
});
