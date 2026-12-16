"use strict";

const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..");
const sourceFixture = path.join(repoRoot, "scripts/fixtures/loop_plus_group_continue_ui.cjs");
const sourceHelpers = path.join(repoRoot, "scripts/fixtures/vscode_smoke_args.cjs");
const startupLogPattern = /^\[[^\]]+\] \[INFO\] loop-subtask-tab \| (\{.*\})$/;

function parseArgs(argv) {
  const options = {};
  for (const arg of argv) {
    const match = arg.match(/^--(product|temporary-root|evidence-dir)=(.+)$/);
    if (!match) throw new Error(`未知参数：${arg}`);
    const key = match[1] === "temporary-root" ? "temporaryRoot"
      : match[1] === "evidence-dir" ? "evidenceDir" : match[1];
    options[key] = path.resolve(match[2]);
  }
  for (const [required, key] of [["product", "product"], ["temporary-root", "temporaryRoot"], ["evidence-dir", "evidenceDir"]]) {
    if (!options[key]) throw new Error(`缺少 --${required}=绝对路径`);
  }
  return options;
}

function replaceOnce(source, before, after, label) {
  assert.equal(source.split(before).length - 1, 1, `fixture source shape changed at ${label}`);
  return source.replace(before, after);
}

function prepareDispatchFixture(directory) {
  fs.mkdirSync(directory, { recursive: true });
  fs.copyFileSync(sourceHelpers, path.join(directory, "vscode_smoke_args.cjs"));
  let source = fs.readFileSync(sourceFixture, "utf8");
  source = replaceOnce(source,
    `    if (!decision) {
      publish("side", "open");
      reply(id, message.params, "本地夹具已结束。");
      return;
    }`,
    `    if (!decision) {
      const successAttempt = text.includes("SYNTHETIC_SUCCESS_SUBTASK");
      publish("classic-subtask-prompt", successAttempt ? "success" : "held");
      if (successAttempt) reply(id, message.params, "合成子任务已完成并提交结果。 ");
      else holdThenReply(id, message.params, true);
      return;
    }`, "subtask result");
  source = replaceOnce(source,
    `    publish("setup", "open");
    holdThenReply(id, message.params, true);`,
    `    publish("setup", "open");
    const decisionCount = Number(process.env.SINITEK_CLASSIC_DECISION_COUNT || 0);
    process.env.SINITEK_CLASSIC_DECISION_COUNT = String(decisionCount + 1);
    if (decisionCount === 0) {
      reply(id, message.params, JSON.stringify({
        status: "continue", estimatedRemainingRounds: 1,
        progressEstimate: { delivered: 0, implementation: 10, verification: 0, rework: 0 },
        batchDelivery: "none",
        subtasks: [
          { id: "synthetic-success", title: "合成成功 attempt", prompt: "SYNTHETIC_SUCCESS_SUBTASK 完成独立合成交付并报告结果。".repeat(8), progressWeightPercent: 5 },
          { id: "synthetic-held", title: "合成在途 attempt", prompt: "SYNTHETIC_HELD_SUBTASK 保持运行以便采集 attempt 启动日志。".repeat(8), progressWeightPercent: 5 },
        ],
      }));
    } else holdThenReply(id, message.params, true);`, "main decision dispatch");
  source = replaceOnce(source,
    `      report.stopClick = await groupEvaluate`,
    `      await waitUntil(() => readFixtureLedger(root).continueCalls >= 0
        && fs.readFileSync(path.join(root, "fixture-events.jsonl"), "utf8").includes("classic-subtask-prompt"),
      "classic subtask prompts reached the local CLI stub", 60000);
      report.localStubDispatchObserved = true;
      report.stopClick = await groupEvaluate`, "wait before stop");
  source = replaceOnce(source,
    `/loop-plus-(started|protocol|main-terminal|main-interrupted|invocation)|loop-group-chat-continue|hiddenRetry|main-ai/i`,
    `/loop-plus-(started|protocol|main-terminal|main-interrupted|invocation)|loop-group-chat-continue|loop-subtask-tab|hiddenRetry|main-ai/i`, "capture startup log");
  source = replaceOnce(source,
    `lines.push(line.replace(/\\/Users\\/[^ "']+/g, "<path>").slice(0, 360));`,
    `lines.push(line.replace(/\\/Users\\/[^ "']+/g, "<path>").slice(0, 2000));`, "retain complete bounded startup records");
  source = replaceOnce(source,
    `return lines.slice(-40);`,
    `return lines;`, "retain all matching isolated-host log lines");
  source = replaceOnce(source,
    `taskEventsAfterDispatch: productLoopLines(home).filter(line => line.includes(task.id)),`,
    `rawStartupLogSnapshots: { afterDispatch: captureClassicStartupLogSnapshot(home) },
      taskEventsAfterDispatch: productLoopLines(home).filter(line => line.includes(task.id) || line.includes("classic-attempt-startup")),`, "capture raw startup log snapshot after dispatch");
  source = replaceOnce(source,
    `report.taskLifecycle.settledEvents = productLoopLines(home).filter(line => line.includes(task.id));`,
    `report.taskLifecycle.rawStartupLogSnapshots.settled = captureClassicStartupLogSnapshot(home);
    report.taskLifecycle.settledEvents = productLoopLines(home).filter(line => line.includes(task.id) || line.includes("classic-attempt-startup"));
    const taskStore = readJson(path.join(home, ".sinitek_cli", task.file));
    report.classicSubtasksFinal = taskStore?.tasks?.find(item => item.id === task.id)?.subTasks || [];
    report.localStubSubtaskPromptEvents = fs.readFileSync(path.join(root, "fixture-events.jsonl"), "utf8")
      .split("\\n").filter(Boolean).map(line => JSON.parse(line))
      .filter(event => event.kind === "classic-subtask-prompt")
      .map(event => ({ pid: event.pid, member: event.interval, at: event.at }));`,
    "capture subtask terminal state");
  source = replaceOnce(source,
    `function productLoopLines(home) {`,
    `function captureClassicStartupLogSnapshot(home) {
  const directory = path.join(home, ".sinitek_cli", "logs");
  const files = fs.existsSync(directory)
    ? fs.readdirSync(directory).filter(name => name.endsWith(".log")).sort()
    : [];
  const snapshots = files.map(name => {
    const file = path.join(directory, name);
    const before = fs.statSync(file);
    const contents = fs.readFileSync(file);
    const startupLines = [];
    let lineStart = 0;
    let lineNumber = 1;
    for (let offset = 0; offset <= contents.length; offset += 1) {
      if (offset < contents.length && contents[offset] !== 10) continue;
      const line = contents.subarray(lineStart, offset).toString("utf8").replace(/\\r$/, "");
      if (line.includes("classic-attempt-startup")) {
        startupLines.push({
          lineNumber,
          startByte: lineStart,
          endByte: offset,
          preFilterSanitizedLine: line.replace(/\\/Users\\/[^ "']+/g, "<path>"),
        });
      }
      lineStart = offset + 1;
      lineNumber += 1;
    }
    const after = fs.statSync(file);
    return {
      file: name,
      sizeBytes: contents.length,
      mtimeMsBeforeRead: before.mtimeMs,
      mtimeMsAfterRead: after.mtimeMs,
      stableDuringRead: before.size === after.size && before.mtimeMs === after.mtimeMs && contents.length === after.size,
      startupLineCount: startupLines.length,
      startupLines,
    };
  });
  return {
    capturedAt: new Date().toISOString(),
    source: "isolated HOME .sinitek_cli/logs/*.log",
    selection: "all lines containing classic-attempt-startup, before productLoopLines filtering",
    truncation: "none",
    files: snapshots,
  };
}

function productLoopLines(home) {`, "capture all startup records before filtering and truncation");
  source = replaceOnce(source,
    `const retain = report.blockSignal === true || report.sampleFailed === true || report.cleanup?.retain === true`,
    `const retain = report.blockSignal === true || report.sampleFailed === true || report.cleanup?.retain === true || report.exit?.exitCode === 1`,
    "retain failed host startup evidence");
  fs.writeFileSync(path.join(directory, "loop_plus_group_continue_ui.cjs"), source);
}

function readStartupEvents(report) {
  const lines = [...(report.productLoopLines || []), ...(report.taskLifecycle?.taskEventsAfterDispatch || []), ...(report.taskLifecycle?.settledEvents || [])];
  return [...new Set(lines)].flatMap((line) => {
    const match = line.match(startupLogPattern);
    if (!match) return [];
    try {
      const value = JSON.parse(match[1]);
      return value.phase === "classic-attempt-startup" ? [value] : [];
    } catch {
      return [];
    }
  });
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(fs.readFileSync(path.join(options.product, "package.json"), "utf8"));
  if (manifest.version !== "1.11.5") throw new Error(`候选版本应为 1.11.5，实际为 ${manifest.version}`);
  const fixtureDir = path.join(options.temporaryRoot, "fixture-module");
  prepareDispatchFixture(fixtureDir);
  const { runGroupContinueHost } = require(path.join(fixtureDir, "loop_plus_group_continue_ui.cjs"));
  const report = await runGroupContinueHost({
    product: options.product,
    classicLoop: true,
    scenarioName: "classic-loop-startup-observability",
    timeoutMs: 240000,
    temporaryRoot: options.temporaryRoot,
    evidenceDir: options.evidenceDir,
  });
  if (!report.ok) throw new Error(report.error || report.pluginError || "isolated Extension Development Host failed");

  const events = readStartupEvents(report);
  const rawSnapshots = report.taskLifecycle?.rawStartupLogSnapshots || {};
  const parseRawStartupEvents = snapshot => (snapshot?.files || []).flatMap(file => file.startupLines || [])
    .map(record => {
      const match = record.preFilterSanitizedLine.match(startupLogPattern);
      if (!match) return null;
      try { return JSON.parse(match[1]); } catch { return null; }
    }).filter(Boolean);
  const rawSettledEvents = parseRawStartupEvents(rawSnapshots.settled);
  const uniqueEventKey = event => JSON.stringify(event);
  assert.ok(rawSnapshots.afterDispatch && rawSnapshots.settled, "missing pre-filter startup log snapshots");
  assert.ok([...rawSnapshots.afterDispatch.files, ...rawSnapshots.settled.files].every(file => file.stableDuringRead), "a log file changed while a raw startup snapshot was read");
  assert.deepEqual(new Set(rawSettledEvents.map(uniqueEventKey)), new Set(events.map(uniqueEventKey)), "pre-filter startup records differ from the parsed event summary");
  assert.deepEqual(new Set(parseRawStartupEvents(rawSnapshots.afterDispatch).map(uniqueEventKey)), new Set(rawSettledEvents.map(uniqueEventKey)), "startup event set changed between after-dispatch and settled samples");
  assert.ok(report.localStubSubtaskPromptEvents?.some(event => event.member === "success"), "local CLI stub did not record the synthetic-success prompt");
  assert.ok(report.localStubSubtaskPromptEvents?.some(event => event.member === "held"), "local CLI stub did not record the synthetic-held prompt");
  const byAttempt = new Map();
  for (const event of events) {
    if (!event.attemptId) continue;
    const key = [event.taskKey, event.subtaskKey, event.attemptId, event.tabId].join("|");
    const sequence = byAttempt.get(key) || [];
    sequence.push(event);
    byAttempt.set(key, sequence);
  }
  const completedAttempts = new Set((report.classicSubtasksFinal || [])
    .filter(item => item.status === "completed").map(item => item.classicAttemptId));
  const successful = [...byAttempt.values()].find(sequence => sequence.some(event => event.stage === "interactive-runner-registered")
    && sequence.some(event => event.stage === "attempt-reserved")
    && completedAttempts.has(sequence.find(event => event.attemptId)?.attemptId));
  const terminalAttempts = (report.classicSubtasksFinal || []).map(item => ({
    subtaskId: item.id,
    status: item.status,
    attemptId: item.classicAttemptId ?? null,
  }));
  const syntheticMemberCorrelations = terminalAttempts.map(item => {
    const subtaskKey = createHash("sha256").update(item.subtaskId).digest("hex").slice(0, 24);
    const memberAttempts = [...byAttempt.values()].filter(sequence => sequence[0]?.subtaskKey === subtaskKey);
    const attemptIds = memberAttempts.map(sequence => sequence.find(event => event.attemptId)?.attemptId).filter(Boolean);
    return {
      subtaskId: item.subtaskId,
      subtaskKey,
      terminalStatus: item.status,
      terminalAttemptId: item.attemptId,
      observedAttemptIds: attemptIds,
      terminalAttemptHasStartupEvidence: item.attemptId ? attemptIds.includes(item.attemptId) : false,
    };
  });
  const terminalAttemptIds = new Set(terminalAttempts.map(item => item.attemptId).filter(Boolean));
  const startupAttemptsWithoutTerminal = [...byAttempt.values()]
    .map(sequence => sequence.find(event => event.attemptId)?.attemptId)
    .filter(attemptId => attemptId && !terminalAttemptIds.has(attemptId));
  const successfulAttemptId = successful?.find(event => event.attemptId)?.attemptId ?? null;
  const successfulTerminal = terminalAttempts.find(item => item.attemptId === successfulAttemptId) ?? null;
  const pendingStart = events.filter(event => event.stage === "attempt-reserved" || event.stage === "interactive-runner-registered");
  const evidence = {
    candidate: { version: manifest.version, extensionJsSha256: report.fingerprint.sha256 },
    host: { kind: report.host, vscode: report.activation?.vscode, homeIsolated: report.activation?.homeIsolated, extensionPathMatchesCopy: report.activation?.extensionPathMatchesCopy },
    localStubDispatchObserved: report.localStubDispatchObserved === true,
    localStubSubtaskPromptEvents: report.localStubSubtaskPromptEvents || [],
    syntheticTask: { taskId: report.task?.id, dispatchedSubtasks: (report.classicSubtasksFinal || []).map(item => ({ id: item.id, status: item.status })) },
    startupEvents: events,
    attempts: [...byAttempt.values()],
    terminalAttempts,
    syntheticMemberCorrelations,
    startupAttemptsWithoutTerminal,
    rawStartupLogSnapshots: report.taskLifecycle?.rawStartupLogSnapshots || null,
    logCollection: {
      source: "isolated HOME .sinitek_cli/logs/*.log",
      snapshots: ["after-dispatch", "settled"],
      rawSnapshotSelection: "all classic-attempt-startup lines per file, before productLoopLines filtering",
      rawSnapshotTruncation: "none; each record includes source file, line number, byte offsets and full path-sanitized line",
      taskEventFilter: "line contains task.id or classic-attempt-startup",
      productLineFilter: "bracket-prefixed lines matching loop and startup diagnostics",
      perFileTailLimitCharacters: 1500000,
      crossFileLineLimit: "none",
      sanitizedLineLimitCharacters: 2000,
      timeCursor: "none; snapshots record exact after-dispatch and settled capture times and per-file byte sizes",
    },
    successfulCorrelation: successful ? {
      taskKey: successful[0].taskKey,
      subtaskKey: successful[0].subtaskKey,
      attemptId: successfulAttemptId,
      tabId: successful[0].tabId,
      terminalStatus: successfulTerminal?.status,
    } : null,
    unconfirmedExitEvents: events.filter(event => event.stage === "exited-before-confirmation"),
    terminalDiagnosticExpectation: "正常完成从已确认 runner 登记阶段退出时没有退出异常日志属于预期；exited-before-confirmation 只适用于未确认即退出的路径。",
    runnerEvidence: pendingStart.map(event => event.stage),
    lifecycle: { exit: report.exit, cleanup: report.cleanup },
    evidenceBoundary: "本地 DSH 替身记录只证明合成 session/prompt 到达替身；interactive-runner-registered 证明宿主登记；opencode-process-handle 证明观察到进程句柄。均不证明外部 CLI 原生 ACK。",
  };
  fs.mkdirSync(options.evidenceDir, { recursive: true });
  fs.writeFileSync(path.join(options.evidenceDir, "classic-loop-startup-observability.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  assert.ok(events.some(event => event.stage === "attempt-reserved"), "宿主未写 attempt-reserved 诊断事件");
  assert.ok(events.some(event => event.stage === "interactive-runner-registered" || event.stage === "opencode-process-handle"), "宿主未写 runner/进程句柄证据");
  assert.ok(byAttempt.size > 0, "没有带 attemptId 的可关联启动事件");
  assert.ok(successful, "没有同 attempt 的可观察完成结果");
  assert.equal(report.cleanup?.result, "drained");
  assert.equal(report.cleanup?.signaled, false);
  console.log(JSON.stringify(evidence, null, 2));
}

main().catch(error => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exitCode = 1;
});
