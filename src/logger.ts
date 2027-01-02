import { promises as fs } from "fs";
import * as path from "path";
import * as os from "os";
import { createHash } from "node:crypto";
import { getHistoryRetentionCutoff } from "./historyRetention";
import { DEBUG_LOGGING_DEFAULT, normalizeHistoryRetentionDays, readToolSettingsFromDisk } from "./toolSettings";
import type { PerformanceEntry } from "./performanceLog";
import type { ReviewDiagnosticSink } from "./extensionHost/loopplusclonereviewdiagnostics";
import type { TaskRunDraft } from "./promptRunState";

let logsDirPath: string | undefined;
let debugLoggingEnabled = DEBUG_LOGGING_DEFAULT;
let logRetentionCleanupPromise: Promise<void> | null = null;
const logWriteQueues = new Map<string, Promise<void>>();
const loopReplayBatches = new Map<string, { lines: string[]; bytes: number; timer: NodeJS.Timeout }>();
const LOOP_REPLAY_BATCH_BYTES = 64 * 1024;
const LOOP_REPLAY_BATCH_INTERVAL_MS = 100;

const ENV_REDACT_PATTERN = /(KEY|TOKEN|SECRET|PASSWORD|PASS|AUTH)/i;
const MAX_LOG_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const LOOP_PLUS_RECOVERY_EVENTS = new Set([
  "loop-plus-host-lifecycle",
  "loop-plus-host-ownership",
  "loop-plus-main-recovery-patrol",
  "loop-plus-main-recovery-deferred",
  "loop-plus-main-recovery-started",
  "loop-plus-runtime-reconciled",
]);
const LOOP_PLUS_RECOVERY_FIELDS = new Set([
  "action", "version", "pid", "taskId", "change", "stage", "reason", "recoveryWindow", "taskStatus",
  "runtimeInterrupted", "hasRuntime", "runtimeActivity", "ownerClaimed", "ownerPid", "lockAgeMs", "tabActivity",
  "candidateCount", "activeCount", "errorType", "phase", "interruptedAt", "manualStop", "idMatches",
  "workspaceMatches", "eventDriven", "identityRetired", "cliMatches", "sessionMatches", "targetIsMain",
  "tabsScanned", "excludedSubtaskTabs", "missingTaskIdentity", "roleMismatch", "staleTaskBinding",
  "source", "previousStatus", "nextStatus", "alreadyOwned", "activeSubtaskCount", "previousUpdatedAt",
]);

export async function initLogger(): Promise<void> {
  const logsDir = resolveLogsDir();
  await fs.mkdir(logsDir, { recursive: true });
  logsDirPath = logsDir;
}

export function setDebugLogging(enabled: boolean): void {
  debugLoggingEnabled = enabled;
}

export function scheduleLogRetentionCleanup(): Promise<void> | undefined {
  if (!logsDirPath) return;
  logRetentionCleanupPromise ??= pruneExpiredLogs(logsDirPath)
    .catch((error) => {
      return appendLog("ERROR", "logs-retention-cleanup-failed", {
        reason: error instanceof SyntaxError ? "invalid-settings" : "io-error",
      }).catch(() => undefined);
    })
    .finally(() => {
      logRetentionCleanupPromise = null;
    });
  return logRetentionCleanupPromise;
}

export function sanitizeEnv(env: Record<string, string | undefined>): Record<string, string> {
  const entries = Object.entries(env)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => {
      const normalized = String(value);
      const redacted = ENV_REDACT_PATTERN.test(key) ? "[redacted]" : normalized;
      return [key, redacted] as const;
    })
    .sort((a, b) => a[0].localeCompare(b[0]));
  return Object.fromEntries(entries);
}

export async function logInfo(message: string, data?: unknown): Promise<void> {
  await appendLog(isErrorEvent(message) ? "ERROR" : "INFO", message, data);
}

export async function logDebug(message: string, data?: unknown): Promise<void> {
  await appendLog(isErrorEvent(message) ? "ERROR" : "DEBUG", message, data);
}

export async function logError(message: string, data?: unknown): Promise<void> {
  await appendLog("ERROR", message, data);
}

export async function logEssential(message: string, data?: unknown): Promise<void> {
  await logInfo(message, data);
}

/** Append diagnostics deliberately exclude prompt text, paths and server error messages. */
export async function logPromptAppendDiagnostic(stage: string, data: Record<string, unknown>): Promise<void> {
  const stages = new Set(["ui-submit", "ui-result", "received", "prepared", "native-sending", "native-accepted", "native-failed", "saved", "result", "waiting", "settled"]);
  if (!stages.has(stage)) return;
  const fields: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(data)) {
    if (["requestId", "tabId", "sessionId", "runId", "turnId", "lastMethod", "outcome"].includes(key)
      && typeof value === "string" && value.length <= 256 && /^[\w.\/:#-]+$/.test(value)) fields[key] = value;
    if (["startedAt", "elapsedMs", "idleMs", "eventCount"].includes(key) && typeof value === "number" && Number.isFinite(value)) fields[key] = value;
  }
  await appendLog("INFO", "prompt-append-diagnostic", { stage, ...fields }, true);
}

/** CloneReviewDiagnostics constructs these bounded, redacted fields at the source. */
export const logLoopPlusCloneReviewDiagnostic: ReviewDiagnosticSink = (event, fields) => appendLog("INFO", event, fields, true);

export async function logLoopPlusRecoveryDiagnostic(event: string, data: Record<string, unknown>): Promise<void> {
  if (!LOOP_PLUS_RECOVERY_EVENTS.has(event)) return;
  const fields = Object.fromEntries(Object.entries(data).filter(([key, value]) => {
    if (!LOOP_PLUS_RECOVERY_FIELDS.has(key)) return false;
    if (typeof value === "string") return value.length <= (key === "taskId" ? 256 : 128);
    return typeof value === "number" || typeof value === "boolean";
  }));
  await appendLog("INFO", event, fields, true);
}

const PI_LIFECYCLE_FIELDS = {
  method: new Set(["prompt", "compact", "unknown"]),
  phase: new Set(["written", "ack", "timeout", "late-response", "unmatched-response", "command-mismatch",
    "event", "agent-settled", "settled", "process-exit", "process-error", "rpc-failure"]),
  reason: new Set(["manual", "threshold", "overflow", "unknown"]),
  result: new Set(["started", "success", "aborted", "error", "missing-result"]),
  disposition: new Set(["started", "handled", "invalid"]),
  stopReason: new Set(["stop", "aborted", "error", "length", "toolUse", "unknown"]),
  errorKind: new Set(["timeout", "rpc-rejected", "process-error", "stdout-ended", "stdout-error", "stdin-write",
    "invalid-frame", "frame-limit", "busy"]),
};

/** Fixed-field Pi lifecycle telemetry. Raw protocol values, errors and identifiers never pass through. */
export async function logPiPromptLifecycle(data: Readonly<Record<string, unknown>>): Promise<void> {
  const fields: Record<string, string | number | boolean> = {};
  for (const [key, values] of Object.entries(PI_LIFECYCLE_FIELDS)) {
    const value = data[key];
    if (typeof value === "string" && values.has(value)) fields[key] = value;
  }
  if (!fields.method || !fields.phase) return;
  if (typeof data.correlationId === "string" && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/iu.test(data.correlationId)) {
    fields.correlationId = data.correlationId;
  }
  for (const key of ["elapsedMs", "lastStopElapsedMs", "exitCode"] as const) {
    const value = data[key];
    if (typeof value === "number" && Number.isSafeInteger(value)) fields[key] = value;
  }
  if (typeof data.signal === "string" && Object.prototype.hasOwnProperty.call(os.constants.signals, data.signal)) fields.signal = data.signal;
  for (const key of ["aborted", "teardownStarted"] as const) {
    if (typeof data[key] === "boolean") fields[key] = data[key];
  }
  await appendLog("INFO", "pi-prompt-lifecycle", fields, true);
}

/** Bounded correlation data for tracing a tab even when verbose CLI logging is off. */
export async function logSubtaskTabDiagnostic(phase: string, data: unknown): Promise<void> {
  if (!data || typeof data !== "object") return;
  const fields: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(data)) {
    switch (key) {
      case "taskKey": case "subtaskKey": case "taskId": case "subtaskId": case "attemptId": case "currentAttemptId": case "tabId":
      case "sessionId": case "runId": case "messageId": case "viewId": case "reason": case "cli":
      case "runStatus": case "outcome": case "errorCode": case "source": case "stage":
        if (typeof value === "string" && value.length <= 256 && /^[\p{L}\p{N}_.:#-]+$/u.test(value)) fields[key] = value;
        break;
      case "errored": case "hasFinalResponse": case "nativeFinal": case "thrown": case "aborted":
      case "ready": case "visible": case "present": case "active": case "rendered": case "redBorder":
        if (typeof value === "boolean") fields[key] = value;
        break;
      case "round": case "httpStatus": case "groupIndex":
        if (typeof value === "number" && Number.isSafeInteger(value)) fields[key] = value;
        break;
    }
  }
  await appendLog("INFO", "loop-subtask-tab", { phase, ...fields, pid: process.pid }, true);
}

export async function writePerformanceLog(entry: PerformanceEntry): Promise<void> {
  if (!logsDirPath || !debugLoggingEnabled) return;
  const now = new Date();
  const {
    traceId, mode, cli, role, phase, outcome, durationMs, schedulingMode,
    taskCorrelationId, logicalSubtaskId, attemptId, round, failureCode, failureCategory, routeFingerprint,
  } = entry;
  await appendToSegmentedLog(`sinitek-cli.performance.${formatLocalDate(now)}.log`,
    `${JSON.stringify({
      time: now.toISOString(), traceId, mode, cli, role, phase, outcome, durationMs,
      ...(schedulingMode === "classic" || schedulingMode === "event_driven" ? { schedulingMode } : {}),
      ...(isPerformanceCorrelationKey(taskCorrelationId) ? { taskCorrelationId } : {}),
      ...(isPerformanceCorrelationKey(logicalSubtaskId) ? { logicalSubtaskId } : {}),
      ...(isPerformanceCorrelationKey(attemptId) ? { attemptId } : {}),
      ...(Number.isSafeInteger(round) && (round ?? -1) >= 0 ? { round } : {}),
      ...(isPerformanceFailureCode(failureCode) ? { failureCode } : {}),
      ...(isPerformanceFailureCategory(failureCategory) ? { failureCategory } : {}),
      ...(isPerformanceRouteFingerprint(routeFingerprint) ? { routeFingerprint } : {}),
    })}\n`);
}

function isPerformanceCorrelationKey(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
}

function isPerformanceFailureCode(value: unknown): value is string {
  return typeof value === "string" && value.length <= 96 && /^[A-Z][A-Z0-9_]*$/.test(value);
}

function isPerformanceFailureCategory(value: unknown): value is NonNullable<PerformanceEntry["failureCategory"]> {
  return value === "protocol_incompatible" || value === "configuration" || value === "permission"
    || value === "transient_transport" || value === "execution" || value === "cancelled" || value === "unknown";
}

function isPerformanceRouteFingerprint(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && /^[A-Za-z0-9_.:-]+$/.test(value);
}

export function loopReplayLogPrefix(workspaceKey: string, taskId: string): string {
  return `loop-replay.${createHash("sha256").update(JSON.stringify([workspaceKey, taskId])).digest("hex")}.`;
}

type LoopReplayRun = Pick<TaskRunDraft,
  "cli" | "sessionId" | "taskRole" | "loopRound" | "loopSubtaskId" | "loopAttemptId"> & ({ runId: string } | { id: string });

export function logLoopReplay(
  workspaceKey: string,
  taskId: string,
  run: LoopReplayRun,
  tabId: string,
  source: "stdout" | "stderr" | "event",
  content: string,
): void {
  if (!logsDirPath || !content) return;
  const now = new Date();
  const file = `${loopReplayLogPrefix(workspaceKey, taskId)}${formatLocalDate(now)}.log`;
  const line = JSON.stringify({
    createdAt: now.getTime(), taskId, tabId, runId: "runId" in run ? run.runId : run.id, cli: run.cli, sessionId: run.sessionId,
    role: run.taskRole, round: run.loopRound, subtaskId: run.loopSubtaskId, attemptId: run.loopAttemptId, source, content,
  }) + "\n";
  let batch = loopReplayBatches.get(file);
  if (!batch) {
    const timer = setTimeout(() => { void flushLoopReplayBatch(file); }, LOOP_REPLAY_BATCH_INTERVAL_MS);
    timer.unref();
    batch = { lines: [], bytes: 0, timer };
    loopReplayBatches.set(file, batch);
  }
  batch.lines.push(line);
  batch.bytes += Buffer.byteLength(line);
  if (batch.bytes >= LOOP_REPLAY_BATCH_BYTES) void flushLoopReplayBatch(file);
}

function flushLoopReplayBatch(file: string): Promise<void> | undefined {
  const batch = loopReplayBatches.get(file);
  if (!batch) return logWriteQueues.get(file);
  clearTimeout(batch.timer);
  loopReplayBatches.delete(file);
  return appendToSegmentedLog(file, batch.lines.join("")).catch(() => {
    // Keep logging failures independent from the live conversation and its replay UI.
    void logError("loop-replay-write-failed").catch(() => undefined);
  });
}

export async function flushLoopReplayLogs(task?: { workspaceKey: string; id: string }): Promise<void> {
  const prefix = task ? loopReplayLogPrefix(task.workspaceKey, task.id) : "loop-replay.";
  const files = new Set([...loopReplayBatches.keys(), ...logWriteQueues.keys()]);
  await Promise.allSettled([...files].filter((file) => file.startsWith(prefix)).map(flushLoopReplayBatch));
}

export async function logAssistantRaw(
  cli: string,
  content: string,
  sessionId?: string | null
): Promise<void> {
  if (!logsDirPath || !debugLoggingEnabled || !content) {
    return;
  }
  const date = formatLocalDate(new Date());
  const filename = `sinitek-cli.${cli}.${date}.log`;
  const time = new Date().toISOString();
  const sessionLabel = sessionId ? sessionId : "new";
  const line = `[${time}] [session:${sessionLabel}]\n${content}\n\n`;
  await appendToSegmentedLog(filename, line);
}

type CliRawLog = {
  time: string;
  sessionId: string;
  command: string;
  args: string[];
  cwd?: string;
  exitCode?: number | null;
  error?: string;
  stdin?: string;
  stdout?: string;
  raw: string;
  stderr?: string;
};

export async function logCliRaw(
  cli: string,
  sessionId: string | null | undefined,
  payload: Omit<CliRawLog, "time" | "sessionId">
): Promise<void> {
  if (!logsDirPath || !debugLoggingEnabled) {
    return;
  }
  const date = formatLocalDate(new Date());
  const filename = `sinitek-cli.${cli}.${date}.log`;
  const time = new Date().toISOString();
  const sessionLabel = sessionId ?? "new";
  const entry: CliRawLog = {
    time,
    sessionId: sessionLabel,
    command: payload.command,
    args: payload.args,
    cwd: payload.cwd,
    exitCode: payload.exitCode,
    error: payload.error,
    stdin: payload.stdin,
    stdout: payload.stdout ?? payload.raw,
    raw: payload.raw,
    stderr: payload.stderr,
  };
  await appendToSegmentedLog(filename, `${JSON.stringify(entry)}\n`);
}

const STREAM_LOG_PREVIEW_LIMIT = 400;

type CliStreamLog = {
  time: string;
  sessionId: string;
  stream: "stdout" | "stderr";
  preview: string;
  content: string;
};

export async function logCliStream(
  cli: string,
  sessionId: string | null | undefined,
  stream: "stdout" | "stderr",
  content: string
): Promise<void> {
  if (!logsDirPath || !debugLoggingEnabled) {
    return;
  }
  const date = formatLocalDate(new Date());
  const filename = `sinitek-cli.${cli}.${date}.log`;
  const time = new Date().toISOString();
  const sessionLabel = sessionId ?? "new";
  const normalized = content.replace(/\r\n/g, "\n");
  const preview =
    normalized.length <= STREAM_LOG_PREVIEW_LIMIT
      ? normalized
      : normalized.slice(0, STREAM_LOG_PREVIEW_LIMIT) + "...";
  const entry: CliStreamLog = {
    time,
    sessionId: sessionLabel,
    stream,
    preview,
    content: normalized,
  };
  await appendToSegmentedLog(filename, `${JSON.stringify(entry)}\n`);
}

type CliInteractiveStart = {
  command: string;
  args: string[];
  cwd?: string;
  stdin?: string;
  resolvedCommand?: string;
  resolvedFrom?: string;
  execPath?: string;
  entrypoint?: string;
};

function formatCliPrefix(sessionLabel: string, tag: string, time: string): string {
  return `[${time}] [session:${sessionLabel}] [${tag}]`;
}

function normalizeCliContent(content: string): string {
  return content.replace(/\r\n/g, "\n");
}

function prefixCliContent(prefix: string, content: string): string {
  const normalized = normalizeCliContent(content);
  const lines = normalized.split("\n");
  return lines.map((line) => `${prefix} ${line}`).join("\n");
}

export async function logCliInteractiveStart(
  cli: string,
  sessionId: string | null | undefined,
  payload: CliInteractiveStart
): Promise<void> {
  if (!logsDirPath || !debugLoggingEnabled) {
    return;
  }
  const date = formatLocalDate(new Date());
  const filename = `sinitek-cli.${cli}.${date}.log`;
  const time = new Date().toISOString();
  const sessionLabel = sessionId ?? "new";
  const commandLine = [payload.command, ...payload.args].join(" ").trim();
  const lines: string[] = [];
  lines.push(`${formatCliPrefix(sessionLabel, "command", time)} ${commandLine}`);
  if (payload.resolvedCommand) {
    lines.push(`${formatCliPrefix(sessionLabel, "resolved", time)} ${payload.resolvedCommand}`);
  }
  if (payload.resolvedFrom) {
    lines.push(`${formatCliPrefix(sessionLabel, "resolved-from", time)} ${payload.resolvedFrom}`);
  }
  if (payload.execPath) {
    lines.push(`${formatCliPrefix(sessionLabel, "exec", time)} ${payload.execPath}`);
  }
  if (payload.entrypoint) {
    lines.push(`${formatCliPrefix(sessionLabel, "entrypoint", time)} ${payload.entrypoint}`);
  }
  if (payload.cwd) {
    lines.push(`${formatCliPrefix(sessionLabel, "cwd", time)} ${payload.cwd}`);
  }
  if (payload.stdin !== undefined) {
    lines.push(prefixCliContent(formatCliPrefix(sessionLabel, "stdin", time), payload.stdin));
  }
  await appendToSegmentedLog(filename, `${lines.join("\n")}\n`);
}

export async function logCliInteractiveOutput(
  cli: string,
  sessionId: string | null | undefined,
  stream: "stdout" | "stderr" | "event" | "trace",
  content: string
): Promise<void> {
  if (!logsDirPath || !debugLoggingEnabled || !content) {
    return;
  }
  const date = formatLocalDate(new Date());
  const filename = `sinitek-cli.${cli}.${date}.log`;
  const time = new Date().toISOString();
  const sessionLabel = sessionId ?? "new";
  const prefixed = prefixCliContent(formatCliPrefix(sessionLabel, stream, time), content);
  await appendToSegmentedLog(filename, `${prefixed}\n`);
}

async function appendLog(
  level: "DEBUG" | "INFO" | "ERROR",
  message: string,
  data?: unknown,
  persistWhenDebugDisabled = false
): Promise<void> {
  if (!logsDirPath) {
    return;
  }
  if (!debugLoggingEnabled && level !== "ERROR" && !persistWhenDebugDisabled) {
    return;
  }
  const time = new Date().toISOString();
  const payload = formatData(data);
  const date = formatLocalDate(new Date());
  const filename = `sinitek-cli.${date}.log`;
  const line = `[${time}] [${level}] ${message}${payload}\n`;
  await appendToSegmentedLog(filename, line);
}

function isErrorEvent(message: string): boolean {
  return /(?:^|[-_])(error|failed|failure|unconfirmed|refused)$/.test(message);
}

async function pruneExpiredLogs(dirPath: string): Promise<void> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const retentionDays = normalizeHistoryRetentionDays(readToolSettingsFromDisk().historyRetentionDays);
  const cutoffMs = getHistoryRetentionCutoff(Date.now(), retentionDays);
  await Promise.all(entries.map(async (entry) => {
    if (!entry.isFile() || !entry.name.endsWith(".log")) {
      return;
    }
    const filePath = path.join(dirPath, entry.name);
    try {
      const stat = await fs.stat(filePath);
      if (stat.mtimeMs < cutoffMs) {
        await fs.unlink(filePath);
      }
    } catch {
      // Ignore races where files are removed between readdir/stat/unlink.
    }
  }));
}

async function appendToSegmentedLog(baseFilename: string, content: string): Promise<void> {
  if (!logsDirPath) {
    return;
  }
  const queueKey = baseFilename;
  const previous = logWriteQueues.get(queueKey) ?? Promise.resolve();
  const current = previous
    .catch(() => undefined)
    .then(async () => {
      if (!logsDirPath) {
        return;
      }
      const contentSize = Buffer.byteLength(content, "utf8");
      const target = await resolveSegmentedLogPath(logsDirPath, baseFilename, contentSize);
      await fs.appendFile(target, content, "utf8");
    });
  logWriteQueues.set(queueKey, current);
  try {
    await current;
  } finally {
    if (logWriteQueues.get(queueKey) === current) {
      logWriteQueues.delete(queueKey);
    }
  }
}

async function resolveSegmentedLogPath(
  dirPath: string,
  baseFilename: string,
  incomingBytes: number
): Promise<string> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  const indexes = entries
    .filter((entry) => entry.isFile())
    .map((entry) => parseLogSegmentIndex(baseFilename, entry.name))
    .filter((value): value is number => value !== null);

  const latestIndex = indexes.length ? Math.max(...indexes) : 0;
  const latestFilename = buildSegmentFilename(baseFilename, latestIndex);
  const latestPath = path.join(dirPath, latestFilename);
  const latestSize = await getFileSizeSafe(latestPath);
  if (latestSize + incomingBytes <= MAX_LOG_FILE_SIZE_BYTES) {
    return latestPath;
  }
  const nextIndex = latestIndex + 1;
  return path.join(dirPath, buildSegmentFilename(baseFilename, nextIndex));
}

async function getFileSizeSafe(filePath: string): Promise<number> {
  try {
    const stat = await fs.stat(filePath);
    return stat.size;
  } catch {
    return 0;
  }
}

function parseLogSegmentIndex(baseFilename: string, fileName: string): number | null {
  if (fileName === baseFilename) {
    return 0;
  }
  if (!baseFilename.endsWith(".log")) {
    return null;
  }
  const stem = baseFilename.slice(0, -4);
  if (!fileName.startsWith(`${stem}.`) || !fileName.endsWith(".log")) {
    return null;
  }
  const suffix = fileName.slice(stem.length + 1, -4);
  if (!/^\d+$/.test(suffix)) {
    return null;
  }
  return Number(suffix);
}

function buildSegmentFilename(baseFilename: string, index: number): string {
  if (index <= 0) {
    return baseFilename;
  }
  if (!baseFilename.endsWith(".log")) {
    return `${baseFilename}.${index}`;
  }
  const stem = baseFilename.slice(0, -4);
  return `${stem}.${index}.log`;
}

function formatData(data?: unknown): string {
  if (data === undefined) {
    return "";
  }
  try {
    return ` | ${JSON.stringify(data)}`;
  } catch {
    return " | [unserializable]";
  }
}

export function resolveLogsDir(): string {
  return path.join(os.homedir(), ".sinitek_cli", "logs");
}

export function formatLocalDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
