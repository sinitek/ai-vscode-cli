import test = require("node:test");
import assert = require("node:assert/strict");
import { createHash } from "crypto";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as logger from "../../logger";
import { createPerformanceTrace, type PerformanceEntry } from "../../performanceLog";

test("performance traces record settled stages once without capturing execution content", async (context) => {
  const entries: PerformanceEntry[] = [];
  context.mock.method(logger, "writePerformanceLog", async (entry: PerformanceEntry) => {
    entries.push(entry);
  });

  const trace = createPerformanceTrace("loop_plus", "codex", "subtask", {
    schedulingMode: "event_driven", taskId: "parent-private-id", logicalSubtaskId: "member-private-id",
    attemptId: "attempt-private-id", round: 4,
  });
  const finishAdmission = trace.start("attempt-admission");
  finishAdmission("denied");
  finishAdmission("returned");
  assert.equal(await trace.measure("attempt-execution", async () => "done"), "done");
  assert.equal(await trace.measure("main-turn", async () => "done", () => { throw new Error("bad outcome mapping"); }), "done");
  await assert.rejects(trace.measure("runner", async () => { throw new Error("private prompt"); }));

  assert.equal(entries.length, 4);
  assert.deepEqual(entries.map(({ phase, outcome }) => ({ phase, outcome })), [
    { phase: "attempt-admission", outcome: "denied" },
    { phase: "attempt-execution", outcome: "returned" },
    { phase: "main-turn", outcome: "returned" },
    { phase: "runner", outcome: "threw" },
  ]);
  assert.ok(entries.every((entry) => entry.durationMs >= 0 && !("prompt" in entry)));
  assert.equal(new Set(entries.map((entry) => entry.traceId)).size, 1);
  const expectedKey = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);
  assert.ok(entries.every((entry) => entry.schedulingMode === "event_driven" && entry.round === 4));
  assert.ok(entries.every((entry) => entry.taskCorrelationId === expectedKey("parent-private-id")));
  assert.ok(entries.every((entry) => entry.logicalSubtaskId === expectedKey("member-private-id")));
  assert.ok(entries.every((entry) => entry.attemptId === expectedKey("attempt-private-id")));
  const serialized = JSON.stringify(entries);
  for (const privateId of ["parent-private-id", "member-private-id", "attempt-private-id", "private prompt"]) {
    assert.equal(serialized.includes(privateId), false);
  }
});

test("performance attempt traces add only controlled failure fields at settlement", async (context) => {
  const entries: PerformanceEntry[] = [];
  context.mock.method(logger, "writePerformanceLog", async (entry: PerformanceEntry) => { entries.push(entry); });
  const trace = createPerformanceTrace("loop_plus", "grok", "subtask", {
    schedulingMode: "event_driven", taskId: "private-task-id", logicalSubtaskId: "private-subtask-id",
    attemptId: "private-attempt-id", round: 1, routeFingerprint: "loop-route-v1-0123456789abcdef",
  });
  trace.start("attempt")("failed", {
    failureCode: "GROK_RESPONSES_STREAM_INCOMPATIBLE",
    failureCategory: "protocol_incompatible",
    routeFingerprint: "loop-route-v1-0123456789abcdef",
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.failureCode, "GROK_RESPONSES_STREAM_INCOMPATIBLE");
  assert.equal(entries[0]?.failureCategory, "protocol_incompatible");
  assert.equal(entries[0]?.routeFingerprint, "loop-route-v1-0123456789abcdef");
  const key = (id: string) => createHash("sha256").update(id).digest("hex").slice(0, 24);
  assert.equal(entries[0]?.taskCorrelationId, key("private-task-id"));
  assert.equal(entries[0]?.logicalSubtaskId, key("private-subtask-id"));
  assert.equal(entries[0]?.attemptId, key("private-attempt-id"));
  const serialized = JSON.stringify(entries[0]);
  assert.doesNotMatch(serialized, /private-task-id|private-subtask-id|private-attempt-id|prompt|workspace/u);
});

test("performance logs follow the default-on debug gate and history retention", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-performance-log-"));
  const dataDir = path.join(home, ".sinitek_cli");
  const logsDir = path.join(dataDir, "logs");
  const expiredLog = path.join(logsDir, "sinitek-cli.expired.log");
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ historyRetentionDays: 1 }));
  fs.writeFileSync(expiredLog, "expired");
  const expiredAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  fs.utimesSync(expiredLog, expiredAt, expiredAt);

  const loggerPath = path.resolve(__dirname, "../../logger");
  const script = `
    (async () => {
      const logger = require(${JSON.stringify(loggerPath)});
      await logger.initLogger();
      await logger.writePerformanceLog({ traceId: "trace-test", mode: "vibe", cli: "codex", role: "main",
        phase: "runner", outcome: "completed", durationMs: 12.5, schedulingMode: "classic",
        taskCorrelationId: "0123456789abcdef01234567", logicalSubtaskId: "89abcdef0123456789abcdef",
        attemptId: "abcdef0123456789abcdef01", round: 3, failureCode: "SAFE_CODE",
        failureCategory: "execution", routeFingerprint: "fedcba9876543210fedcba98",
        taskId: "raw-private-parent-id", prompt: "raw private prompt" });
      await logger.scheduleLogRetentionCleanup();
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `;
  try {
    const result = spawnSync(process.execPath, ["-e", script], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.existsSync(expiredLog), false);
    const performanceFile = fs.readdirSync(logsDir).find((name) => name.startsWith("sinitek-cli.performance."));
    assert.ok(performanceFile);
    const entry = JSON.parse(fs.readFileSync(path.join(logsDir, performanceFile), "utf8").trim());
    assert.equal(entry.traceId, "trace-test");
    assert.equal(entry.phase, "runner");
    assert.equal(entry.durationMs, 12.5);
    assert.equal(entry.schedulingMode, "classic");
    assert.equal(entry.taskCorrelationId, "0123456789abcdef01234567");
    assert.equal(entry.logicalSubtaskId, "89abcdef0123456789abcdef");
    assert.equal(entry.attemptId, "abcdef0123456789abcdef01");
    assert.equal(entry.round, 3);
    assert.equal(entry.failureCode, "SAFE_CODE");
    assert.equal(entry.failureCategory, "execution");
    assert.equal(entry.routeFingerprint, "fedcba9876543210fedcba98");
    assert.equal("taskId" in entry, false);
    assert.equal("prompt" in entry, false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
