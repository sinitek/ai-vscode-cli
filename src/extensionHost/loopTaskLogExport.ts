import { constants, createWriteStream, promises as fs } from "node:fs";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import { CLI_LIST, type CliName } from "../cli/types";
import { flushLoopReplayLogs, formatLocalDate, loopReplayLogPrefix, resolveLogsDir } from "../logger";
import type { LoopTaskRecord } from "../loopTaskStore";
import type { TaskRunRecord } from "../promptRunState";

type FileEntry = { file: string; name: string };
const SHARED_LOG_NAME = /^sinitek-cli\.(?:([\w-]+)\.)?(\d{4}-\d{2}-\d{2})(?:\.\d+)?\.log$/u;
const RUN_LOG_LINE = /^\[([^\]]+)\] \[(?:INFO|DEBUG|ERROR)\] [^|]+ \| (\{.*\})$/u;
const CLI_LOG_LINE = /^\[([^\]]+)\] \[session:([^\]]+)\](?: \[([^\]]+)\] (.*))?$/u;

export async function exportLoopTaskLogArchive(
  task: LoopTaskRecord,
  runs: readonly TaskRunRecord[],
  destination: string,
  dataDir = path.dirname(resolveLogsDir()),
): Promise<{ replay: "recorded" | "historical" | "unavailable" }> {
  const taskRuns = runs.filter((run) => run.loopTaskId === task.id);
  const runIds = new Set(taskRuns.map((run) => run.id));
  const historicalClis = new Set<CliName>();
  const runsByCliSession = new Map<string, TaskRunRecord[]>();
  for (const run of taskRuns) {
    if (!run.sessionId || run.sessionId === "new") continue;
    historicalClis.add(run.cli);
    const key = JSON.stringify([run.cli, run.sessionId]);
    runsByCliSession.set(key, []);
  }
  for (const run of runs) {
    if (run.sessionId) runsByCliSession.get(JSON.stringify([run.cli, run.sessionId]))?.push(run);
  }

  await flushLoopReplayLogs(task);
  const logsDir = path.join(dataDir, "logs");
  const startDate = formatLocalDate(new Date(task.createdAt));
  const replayPrefix = loopReplayLogPrefix(task.workspaceKey, task.id);
  const runtimeLogFiles: string[] = [];
  const cliLogFiles: Array<{ file: string; cli: CliName }> = [];
  const replayFiles: FileEntry[] = [];
  for (const entry of (await listDirectory(logsDir)).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))) {
    if (!entry.isFile()) continue;
    const file = path.join(logsDir, entry.name);
    if (entry.name.startsWith(replayPrefix) && /^\d{4}-\d{2}-\d{2}(?:\.\d+)?\.log$/u.test(entry.name.slice(replayPrefix.length))) {
      const name = entry.name.slice(replayPrefix.length).replace(/\.log$/u, ".jsonl");
      replayFiles.push({ file, name: `replay/${name}` });
      continue;
    }
    const match = SHARED_LOG_NAME.exec(entry.name);
    if (!match || match[2] < startDate) continue;
    const cli = CLI_LIST.find((value) => value === match[1]);
    if (cli && historicalClis.has(cli)) cliLogFiles.push({ file, cli });
    else if (!match[1]) runtimeLogFiles.push(file);
  }
  const communicationFiles: FileEntry[] = [];
  if (task.id !== "." && task.id !== ".." && !/[\\/:\u0000]/u.test(task.id)) {
    const communicationRoot = path.join(dataDir, "loop-communications");
    if (await isDirectory(communicationRoot)) {
      await collectCommunicationFiles(path.join(communicationRoot, task.id), "loop-communications", communicationFiles);
    }
  }

  const hasReplay = replayFiles.length > 0;
  const scratch = await fs.mkdtemp(path.join(path.dirname(destination), ".sinitek-loop-export-"));
  const temporaryArchive = path.join(scratch, "logs.zip");
  const zip = new ZipFile();
  const inputs: Readable[] = [];
  const archive = pipeline(zip.outputStream, createWriteStream(temporaryArchive, { mode: 0o600 }));
  const addStream = (source: AsyncIterable<Buffer | string>, name: string): void => {
    const input = Readable.from(source);
    input.once("error", (error) => zip.outputStream.destroy(error));
    inputs.push(input);
    zip.addReadStream(input, name);
  };
  try {
    zip.addBuffer(Buffer.from(JSON.stringify(task, null, 2)), "loop-tasks/task.json");
    zip.addBuffer(Buffer.from(JSON.stringify(taskRuns, null, 2)), "loop-tasks/runs.json");
    zip.addBuffer(Buffer.from(
      "replay/ 中的日期文件记录任务回放。cli-history.jsonl 记录仍留存且能关联到本任务的历史 CLI 输出，可能为空。\n"
      + "logs/runtime.log 包含通过任务或运行 ID 关联的宿主日志。历史记录受日志开关与保留期限影响。\n",
    ), "说明.txt");
    addStream(selectRuntimeLogLines(runtimeLogFiles, task, runIds), "logs/runtime.log");
    let hasHistoricalReplay = false;
    addStream(selectCliLogLines(cliLogFiles, runsByCliSession, task.id, () => { hasHistoricalReplay = true; }), "replay/cli-history.jsonl");
    for (const { file, name } of [...communicationFiles, ...replayFiles]) {
      addStream(readFileSnapshot(file), name);
    }
    zip.end();
    await archive;
    await fs.rename(temporaryArchive, destination);
    return { replay: hasReplay ? "recorded" : hasHistoricalReplay ? "historical" : "unavailable" };
  } finally {
    zip.outputStream.destroy();
    for (const input of inputs) input.destroy();
    await archive.catch(() => undefined);
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

async function isDirectory(directory: string): Promise<boolean> {
  try {
    return (await fs.lstat(directory)).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function listDirectory(directory: string) {
  return await isDirectory(directory) ? fs.readdir(directory, { withFileTypes: true }) : [];
}

async function collectCommunicationFiles(directory: string, parentName: string, output: FileEntry[]): Promise<void> {
  for (const entry of await listDirectory(directory)) {
    if (/[\\:]/u.test(entry.name)) continue;
    const file = path.join(directory, entry.name);
    const name = `${parentName}/${entry.name}`;
    if (entry.isDirectory()) await collectCommunicationFiles(file, name, output);
    else if (entry.isFile() && path.extname(entry.name).toLowerCase() === ".md") output.push({ file, name });
  }
}

async function* readFileSnapshot(file: string): AsyncGenerator<Buffer> {
  const listStat = await fs.lstat(file).catch(ignoreDisappearedFile);
  if (!listStat?.isFile()) return;
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(ignoreDisappearedFile);
  if (!handle) return;
  try {
    const stat = await handle.stat();
    if (stat.isFile() && stat.size && stat.dev === listStat.dev && stat.ino === listStat.ino) {
      // Log writers may still append while the export reads a segment.
      yield* handle.createReadStream({ autoClose: false, end: stat.size - 1 });
    }
  } finally {
    await handle.close();
  }
}

function ignoreDisappearedFile(error: NodeJS.ErrnoException): undefined {
  if (error.code === "ENOENT" || error.code === "ELOOP") return undefined;
  throw error;
}

async function* readLogLines(file: string): AsyncGenerator<string> {
  let pending = "";
  for await (const text of Readable.from(readFileSnapshot(file)).setEncoding("utf8")) {
    const lines = (pending + text).split("\n");
    pending = lines.pop() ?? "";
    yield* lines;
  }
}

function parseLogFields(data: string): Record<string, unknown> | undefined {
  try {
    const fields: unknown = JSON.parse(data);
    return fields && typeof fields === "object" && !Array.isArray(fields) ? fields as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

async function* selectRuntimeLogLines(files: readonly string[], task: LoopTaskRecord, runIds: ReadonlySet<string>): AsyncGenerator<string> {
  for (const file of files) {
    for await (const line of readLogLines(file)) {
      const match = RUN_LOG_LINE.exec(line);
      if (!match || !(Date.parse(match[1]) >= task.createdAt)) continue;
      const fields = parseLogFields(match[2]);
      if (!fields || (typeof fields.workspaceKey === "string" && fields.workspaceKey !== task.workspaceKey)) continue;
      const taskIds = [fields.taskId, fields.loopTaskId].filter((value): value is string => typeof value === "string" && !!value);
      if (taskIds.length ? taskIds.every((id) => id === task.id) : typeof fields.runId === "string" && runIds.has(fields.runId)) {
        yield line + "\n";
      }
    }
  }
}

async function* selectCliLogLines(
  files: readonly { file: string; cli: CliName }[],
  runsByCliSession: ReadonlyMap<string, readonly TaskRunRecord[]>,
  taskId: string,
  onReplay: () => void,
): AsyncGenerator<string> {
  for (const { file, cli } of files) {
    for await (const line of readLogLines(file)) {
      const match = CLI_LOG_LINE.exec(line);
      const fields = !match && line.startsWith("{") ? parseLogFields(line) : undefined;
      const sessionId = match?.[2] ?? fields?.sessionId;
      const time = match?.[1] ?? fields?.time;
      if (typeof sessionId !== "string" || typeof time !== "string") continue;
      const createdAt = Date.parse(time);
      const runs = runsByCliSession.get(JSON.stringify([cli, sessionId]));
      const matching = runs?.filter((run) => createdAt >= run.startedAt && createdAt <= run.endedAt);
      if (matching?.length !== 1 || matching[0].loopTaskId !== taskId) continue;
      const run = matching[0];
      const source = match?.[3] ?? fields?.stream ?? "raw";
      const content = match?.[4] ?? fields?.content ?? fields?.raw ?? line;
      if (["event", "stdout", "stderr", "raw"].includes(String(source)) && content !== line) onReplay();
      yield JSON.stringify({
        createdAt, taskId, runId: run.id, cli, sessionId, role: run.taskRole, round: run.loopRound,
        subtaskId: run.loopSubtaskId, attemptId: run.loopAttemptId, source, content,
      }) + "\n";
    }
  }
}
