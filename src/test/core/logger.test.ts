import test = require("node:test");
import assert = require("node:assert/strict");
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

function runLoggerScenario(scriptBody: string): { home: string; status: number | null; stderr: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-logger-test-"));
  const loggerPath = path.resolve(__dirname, "../../logger");
  const script = `(async () => { const logger = require(${JSON.stringify(loggerPath)}); await logger.initLogger(); ${scriptBody} })().catch((error) => { console.error(error); process.exitCode = 1; });`;
  const result = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf8",
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  return { home, status: result.status, stderr: result.stderr };
}

test("append diagnostics persist without debug and exclude prompt and arbitrary fields", () => {
  const result = runLoggerScenario(`
    logger.setDebugLogging(false);
    await logger.logPromptAppendDiagnostic("waiting", { sessionId: "session-1", turnId: "turn-1", eventCount: 2,
      lastMethod: "item/completed", prompt: "PRIVATE_SENTINEL", outcome: "PRIVATE SENTINEL" });
    await logger.logPromptAppendDiagnostic("unapproved", { sessionId: "session-2" });
  `);
  try {
    assert.equal(result.status, 0, result.stderr);
    const dir = path.join(result.home, ".sinitek_cli", "logs");
    const text = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), "utf8");
    assert.match(text, /"stage":"waiting"/);
    assert.match(text, /"sessionId":"session-1"/);
    assert.match(text, /"lastMethod":"item\/completed"/);
    assert.doesNotMatch(text, /PRIVATE|session-2|"prompt"/);
  } finally { fs.rmSync(result.home, { recursive: true, force: true }); }
});

test("debug logging defaults on and includes task and performance diagnostics", () => {
  const result = runLoggerScenario(`
    await logger.logInfo("loop-plus-dispatched", { taskId: "task-1" });
    await logger.writePerformanceLog({ traceId: "trace-1", mode: "loop_plus", role: "main", phase: "runner", outcome: "completed", durationMs: 5 });
  `);
  try {
    assert.equal(result.status, 0, result.stderr);
    const logsDir = path.join(result.home, ".sinitek_cli", "logs");
    const entries = fs.readFileSync(path.join(logsDir, fs.readdirSync(logsDir).find((name) => name.startsWith("sinitek-cli.") && !name.includes("performance"))!), "utf8");
    assert.match(entries, /loop-plus-dispatched/);
    assert.ok(fs.readdirSync(logsDir).some((name) => name.startsWith("sinitek-cli.performance.")));
    const packageJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8"));
    assert.equal(packageJson.contributes.configuration.properties["sinitek-cli-tools.debug"].default, true);
  } finally {
    fs.rmSync(result.home, { recursive: true, force: true });
  }
});

test("disabled debug suppresses non-errors and performance logs but preserves errors", () => {
  const result = runLoggerScenario(`
    logger.setDebugLogging(false);
    await logger.logInfo("ordinary-diagnostic");
    await logger.logDebug("assistant-chunk");
    await logger.logInfo("config-panel-save-failed");
    await logger.logError("task-run-error");
    await logger.writePerformanceLog({ traceId: "trace-off", mode: "vibe", phase: "runner", outcome: "threw", durationMs: 7 });
    logger.setDebugLogging(true);
    await logger.logInfo("debug-reenabled");
    await logger.writePerformanceLog({ traceId: "trace-on", mode: "loop_plus", phase: "attempt", outcome: "completed", durationMs: 9 });
  `);
  try {
    assert.equal(result.status, 0, result.stderr);
    const logsDir = path.join(result.home, ".sinitek_cli", "logs");
    const generalLog = fs.readFileSync(path.join(logsDir, fs.readdirSync(logsDir).find((name) => name.startsWith("sinitek-cli.") && !name.includes("performance"))!), "utf8");
    assert.match(generalLog, /\[ERROR\] config-panel-save-failed/);
    assert.match(generalLog, /\[ERROR\] task-run-error/);
    assert.match(generalLog, /debug-reenabled/);
    assert.doesNotMatch(generalLog, /ordinary-diagnostic|assistant-chunk/);
    const performanceLogs = fs.readdirSync(logsDir).filter((name) => name.startsWith("sinitek-cli.performance."));
    assert.equal(performanceLogs.length, 1);
    assert.match(fs.readFileSync(path.join(logsDir, performanceLogs[0]), "utf8"), /trace-on/);
    assert.doesNotMatch(fs.readFileSync(path.join(logsDir, performanceLogs[0]), "utf8"), /trace-off/);
  } finally {
    fs.rmSync(result.home, { recursive: true, force: true });
  }
});

test("Loop+ recovery diagnostics persist with debug logging disabled and keep only approved fields", () => {
  const result = runLoggerScenario(`
    logger.setDebugLogging(false);
    await logger.logLoopPlusRecoveryDiagnostic("loop-plus-main-recovery-deferred", {
      taskId: "task-1", reason: "owner-busy", ownerPid: 123, lockAgeMs: 456,
      sessionId: "must-not-be-written", rootPrompt: "must-not-be-written",
    });
    await logger.logLoopPlusRecoveryDiagnostic("unapproved-event", { taskId: "task-2" });
  `);
  try {
    assert.equal(result.status, 0, result.stderr);
    const logsDir = path.join(result.home, ".sinitek_cli", "logs");
    const generalLog = fs.readFileSync(path.join(logsDir, fs.readdirSync(logsDir).find((name) => name.startsWith("sinitek-cli.") && !name.includes("performance"))!), "utf8");
    assert.match(generalLog, /loop-plus-main-recovery-deferred/);
    assert.match(generalLog, /"taskId":"task-1"/);
    assert.match(generalLog, /"ownerPid":123/);
    assert.doesNotMatch(generalLog, /must-not-be-written|unapproved-event|sessionId|rootPrompt/);
  } finally {
    fs.rmSync(result.home, { recursive: true, force: true });
  }
});

test("Loop+ provider diagnosis persists its safe cause with debug logging disabled", () => {
  const diagnosticsPath = path.resolve(__dirname, "../../extensionHost/loopplusclonereviewdiagnostics");
  const providerPath = path.resolve(__dirname, "../../extensionHost/loopPlusReviewProvider");
  const result = runLoggerScenario(`
    logger.setDebugLogging(false);
    const { CloneReviewDiagnostics } = require(${JSON.stringify(diagnosticsPath)});
    const diagnostics = new CloneReviewDiagnostics(logger.logLoopPlusCloneReviewDiagnostic, "task-1");
    diagnostics.record("transport", "provider-message-phase-invalid", 1, 1, 1, undefined, {
      protocol: "responses", phase: "validate", field: "response.output[type=message].phase",
      expected: "commentary followed by final answer", actual: "invalid phase sequence", providerCall: 1,
    });
    diagnostics.record("transport", "provider-json-invalid", 1, 1, 1, undefined, {
      protocol: "responses", phase: "parse", field: "response.body", expected: "valid JSON",
      actual: "PRIVATE_SENTINEL_RESPONSE", providerCall: 2, errorOrigin: "/PRIVATE_SENTINEL/loopPlusReviewProvider.js:1",
    });
    const { responseText } = require(${JSON.stringify(providerPath)});
    const upstreamErrors = [
      { type: "error", code: "unsupported_parameter", param: "service_tier", message: "PRIVATE_SENTINEL" },
      { type: "error", error: { type: "private_gateway_failure", code: "edge_timeout_4917",
        message: "upstream timeout PRIVATE_SENTINEL" } },
    ];
    let currentUpstream;
    const providerRequest = async (_url, _init) => new Response("data: " + JSON.stringify(currentUpstream) + "\\n\\n", { headers: {
      "content-type": "text/event-stream", "x-request-id": "req_0123456789abcdef0123456789abcdef",
    } });
    for (const [index, upstream] of upstreamErrors.entries()) {
      currentUpstream = upstream;
      await require("node:assert/strict").rejects(responseText({ model: "fixture", apiKey: "PRIVATE_SENTINEL" },
        "PRIVATE_SENTINEL", "low", new AbortController().signal, undefined, (reason, detail) =>
          diagnostics.record("transport", reason, 3, 2, 1, undefined, { ...detail, providerCall: index + 2 }), 1, providerRequest));
    }
    await new Promise((resolve) => setImmediate(resolve));
  `);
  try {
    assert.equal(result.status, 0, result.stderr);
    const logsDir = path.join(result.home, ".sinitek_cli", "logs");
    const generalLog = fs.readFileSync(path.join(logsDir, fs.readdirSync(logsDir).find((name) =>
      name.startsWith("sinitek-cli.") && !name.includes("performance"))!), "utf8");
    assert.match(generalLog, /loop-plus-clone-review-transport/);
    assert.match(generalLog, /"reason":"provider-message-phase-invalid"/);
    assert.match(generalLog, /"expected":"commentary followed by final answer"/);
    assert.match(generalLog, /"actual":"invalid phase sequence"/);
    assert.match(generalLog, /"reason":"provider-json-invalid"/);
    const upstreamLine = generalLog.split("\n").find(line => line.includes('"reason":"provider-bad-request"'));
    assert.ok(upstreamLine);
    const entry = JSON.parse(upstreamLine.split(" | ")[1]);
    assert.ok(entry.taskRef && entry.batch);
    assert.equal(entry.count, 3);
    assert.equal(entry.slot, 2);
    assert.equal(entry.providerDiagnostic.providerCall, 2);
    assert.equal(entry.providerDiagnostic.protocol, "responses-sse");
    assert.equal(entry.providerDiagnostic.phase, "stream");
    assert.equal(entry.providerDiagnostic.expected, "response.completed");
    assert.equal(entry.providerDiagnostic.providerErrorParam, "service_tier");
    assert.equal(entry.providerDiagnostic.providerErrorCode, "unsupported_parameter");
    assert.equal(entry.providerDiagnostic.providerRequestId, "req_0123456789abcdef0123456789abcdef");
    assert.match(entry.providerDiagnostic.clientRequestId, /^[a-f0-9-]{36}$/u);
    const unknownLine = generalLog.split("\n").find(line => line.includes('"reason":"provider-stream-failed"'));
    assert.ok(unknownLine);
    const unknown = JSON.parse(unknownLine.split(" | ")[1]).providerDiagnostic;
    assert.equal(unknown.providerCall, 3);
    assert.equal(unknown.providerErrorCode, "other");
    assert.equal(unknown.providerErrorType, "other");
    assert.equal(unknown.providerMessageHint, "timeout");
    assert.equal(unknown.providerRequestId, "req_0123456789abcdef0123456789abcdef");
    assert.match(unknown.providerErrorSignature, /^[a-f0-9]{16}$/u);
    assert.doesNotMatch(generalLog, /PRIVATE_SENTINEL|upstream timeout|edge_timeout_4917|private_gateway_failure/u);
  } finally {
    fs.rmSync(result.home, { recursive: true, force: true });
  }
});
