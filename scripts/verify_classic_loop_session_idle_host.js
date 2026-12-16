"use strict";

// Runs only the missing-main busy/unknown cases in a private source copy. The
// production idle predicate is built unchanged except for a test-only probe
// that supplies synthetic dependencies and records whether the gate ran.
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const sourceRoot = path.resolve(__dirname, "..");
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" })
  .format(new Date()).replaceAll("-", "");
const tempBase = path.join(os.homedir(), "work", "tmp", day);
fs.mkdirSync(tempBase, { recursive: true });
const root = fs.mkdtempSync(path.join(tempBase, "r103-idle-host-"));
const product = path.join(root, "p");
const isolatedHome = path.join(root, "build-home");
const shortTmp = fs.mkdtempSync(path.join(os.tmpdir(), "r103-"));
const reportPath = path.join(root, "report.json");
const runResults = [];
let runAttempted = false;

function copySource() {
  fs.cpSync(sourceRoot, product, {
    recursive: true,
    filter(source) {
      const relative = path.relative(sourceRoot, source);
      return ![".git", "node_modules", "dist", ".tmp", ".codegraph"]
        .some((name) => relative === name || relative.startsWith(`${name}${path.sep}`));
    },
  });
  fs.symlinkSync(path.join(sourceRoot, "node_modules"), path.join(product, "node_modules"), "dir");
  fs.mkdirSync(isolatedHome, { recursive: true });
}

function replaceOnce(file, before, after) {
  const fullPath = path.join(product, file);
  const text = fs.readFileSync(fullPath, "utf8");
  assert.equal(text.split(before).length - 1, 1, `Expected one patch point in ${file}`);
  fs.writeFileSync(fullPath, text.replace(before, after));
}

function installProbe() {
  replaceOnce("src/extension.ts",
    "  return isLoopMainSessionIdle(cli, sessionId, otherTaskId, {\n",
    `  const probePath = path.join(os.homedir(), ".sinitek_cli", "session-idle-probe.json");\n` +
    `  let idleProbe: { mode?: string; entered?: number; result?: boolean; cli?: string; sessionId?: string; taskId?: string } | null = null;\n` +
    `  try { idleProbe = JSON.parse(fs.readFileSync(probePath, "utf8")); } catch { idleProbe = null; }\n` +
    `  const recordIdleProbe = (result: boolean) => { if (!idleProbe) return; idleProbe.entered = (idleProbe.entered ?? 0) + 1; idleProbe.result = result; idleProbe.cli = cli; idleProbe.sessionId = sessionId; idleProbe.taskId = otherTaskId; fs.writeFileSync(probePath, JSON.stringify(idleProbe)); };\n` +
    `  const idleResult = isLoopMainSessionIdle(cli, sessionId, otherTaskId, {\n`);
  replaceOnce("src/extension.ts",
    "    readSessionMeta: () => {\n",
    `    readSessionMeta: () => {\n` +
    `      if (idleProbe?.mode === "unknown") throw new Error("synthetic unreadable idle-proof source");\n`);
  replaceOnce("src/extension.ts",
    "      yield* loopMainSessionActivity.activeSessions();\n",
    `      yield* loopMainSessionActivity.activeSessions();\n` +
    `      if (idleProbe?.mode === "busy") yield { cli, sessionId };\n`);
  replaceOnce("src/extension.ts",
    "    getSessionRecordTaskIds: id => {\n",
    `    getSessionRecordTaskIds: id => {\n` +
    `      if (idleProbe?.mode === "unknown") throw new Error("synthetic unreadable idle-proof source");\n`);
  const file = path.join(product, "src/extension.ts");
  let text = fs.readFileSync(file, "utf8");
  const end = "      || loopPlusRuntimeAdapter?.host().hasController(taskId) === true || loopMainQuestionQueue.hasCompactionForTask(taskId),\n  });\n}";
  assert.equal(text.split(end).length - 1, 1, "Expected idle predicate end marker");
  text = text.replace(end, "      || loopPlusRuntimeAdapter?.host().hasController(taskId) === true || loopMainQuestionQueue.hasCompactionForTask(taskId),\n  });\n  recordIdleProbe(idleResult);\n  return idleResult;\n}");
  fs.writeFileSync(file, text);

  replaceOnce("scripts/fixtures/loop_plus_group_continue_ui.cjs",
    "async function drive({ root, port, home, candidate, extensionId, report, restoreEditor, relaunch, dropMainTab, shadowMissingMain, crashApplication, crashExtensionHostOnly, explicitReconnectAfterHostCrash, automaticWake, recoveryMode = \"task-id\", evidenceDir, classicLoop = false }) {",
    "async function drive({ root, port, home, candidate, extensionId, report, restoreEditor, relaunch, dropMainTab, shadowMissingMain, crashApplication, crashExtensionHostOnly, explicitReconnectAfterHostCrash, automaticWake, recoveryMode = \"task-id\", evidenceDir, classicLoop = false, sessionIdleMode }) {");
  replaceOnce("scripts/fixtures/loop_plus_group_continue_ui.cjs",
    "    const first = await groupEvaluate(`(() => {\n      const button = document.querySelector('[data-action=\"continueTask\"]');",
    `    if (sessionIdleMode) {\n` +
    `      fs.writeFileSync(path.join(home, ".sinitek_cli", "session-idle-probe.json"), JSON.stringify({ mode: sessionIdleMode, entered: 0 }));\n` +
    `    }\n` +
    `    const first = await groupEvaluate(\`(() => {\n      const button = document.querySelector('[data-action="continueTask"]');`);
  replaceOnce("scripts/fixtures/loop_plus_group_continue_ui.cjs",
    "    report.firstRequest = first;\n    try {\n      await waitUntil(async () => {",
    `    report.firstRequest = first;\n` +
    `    if (sessionIdleMode) {\n` +
    `      const probeFile = path.join(home, ".sinitek_cli", "session-idle-probe.json");\n` +
    `      await waitUntil(() => { const probe = readJson(probeFile); return probe?.entered ? probe : null; }, "missing-main idle proof entry", 10000).then(value => { report.idleProof = value; });\n` +
    `      await pause(800);\n` +
    `      const tabs = readJson(restartSettingsFile).conversationTabs.tabs;\n` +
    `      const matchingTabs = tabs.filter(tab => tab.cli === task.cli && tab.sessionId === report.restart.sessionId);\n` +
    `      const original = listTasks(home).find(item => item.id === task.id);\n` +
    `      const later = listTasks(home).find(item => item.id === laterMainId);\n` +
    `      report.idleCase = { mode: sessionIdleMode, reached: report.idleProof.entered > 0, predicateResult: report.idleProof.result, rebuiltTargetTabs: matchingTabs.length, continueCalls: readFixtureLedger(root).continueCalls, originalTask: { status: original?.status, runtimeInterrupted: original?.runtimeInterrupted, userStopSource: original?.userStopSource }, laterTask: { status: later?.status, runtimeInterrupted: later?.runtimeInterrupted }, ui: await groupEvaluate(\`({ taskId: document.body?.dataset.taskId || "", continueDisabled: document.querySelector('[data-action="continueTask"]')?.disabled ?? null, dialogOpen: Boolean(document.querySelector("#continueDialogBackdrop.visible")) })\`)};\n` +
    `      assert.equal(report.idleProof.result, false, "busy/unknown state must fail the host idle proof");\n` +
    `      assert.equal(report.idleCase.rebuiltTargetTabs, 0, "a missing main target must not be recreated when idle proof fails");\n` +
    `      assert.equal(report.idleCase.continueCalls, 0, "a failed idle proof must not dispatch a CLI continuation");\n` +
    `      assert.equal(original?.status, "stopped");\n` +
    `      assert.equal(original?.runtimeInterrupted, true);\n` +
    `      assert.equal(later?.status, "stopped");\n` +
    `      report.idleCase.passed = true;\n` +
    `      await groupEvaluate('document.body.dataset.restartSmoke = "restored"');\n` +
    `      return;\n` +
    `    }\n` +
    "    try {\n      await waitUntil(async () => {");
  replaceOnce("scripts/fixtures/loop_plus_group_continue_ui.cjs",
    "const exitGate = assessGroupContinuePass({\n",
    "const exitGate = options.sessionIdleMode ? { passed: report.idleCase?.passed === true, problems: report.idleCase?.passed ? [] : [\"idle case was not observed\"] } : assessGroupContinuePass({\n");
  replaceOnce("scripts/fixtures/loop_plus_group_continue_ui.cjs",
    "    await drive({ root, port, home, candidate, extensionId, report, restoreEditor, relaunch: options.restartApplication || options.crashExtensionHostOnly ? relaunch : undefined, dropMainTab: options.dropMainTab, shadowMissingMain: options.shadowMissingMain, crashApplication: options.crashApplication, crashExtensionHostOnly: options.crashExtensionHostOnly, explicitReconnectAfterHostCrash: options.explicitReconnectAfterHostCrash, automaticWake: options.automaticWake, recoveryMode, evidenceDir: options.evidenceDir, classicLoop: options.classicLoop });",
    "    await drive({ root, port, home, candidate, extensionId, report, restoreEditor, relaunch: options.restartApplication || options.crashExtensionHostOnly ? relaunch : undefined, dropMainTab: options.dropMainTab, shadowMissingMain: options.shadowMissingMain, crashApplication: options.crashApplication, crashExtensionHostOnly: options.crashExtensionHostOnly, explicitReconnectAfterHostCrash: options.explicitReconnectAfterHostCrash, automaticWake: options.automaticWake, recoveryMode, evidenceDir: options.evidenceDir, classicLoop: options.classicLoop, sessionIdleMode: options.sessionIdleMode });");
  // Use a short OS temp path for Chromium/VS Code Unix sockets.
  replaceOnce("scripts/fixtures/loop_plus_group_continue_ui.cjs",
    "  const tmp = path.join(root, \"t\");",
    "  const tmp = options.shortTmp || path.join(root, \"t\");\n  fs.mkdirSync(tmp, { recursive: true });");
}

function run(command, args, options = {}) {
  const result = cp.spawnSync(command, args, {
    cwd: product,
    encoding: "utf8",
    env: { ...process.env, HOME: isolatedHome, USERPROFILE: isolatedHome, TMPDIR: shortTmp, TMP: shortTmp, TEMP: shortTmp, ...options.env },
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} ${args.join(" ")} failed with ${result.status}`);
}

async function main() {
  copySource();
  installProbe();
  run("npm", ["run", "build"]);
  const fixture = require(path.join(product, "scripts/fixtures/loop_plus_group_continue_ui.cjs"));
  for (const mode of ["busy", "unknown"]) {
    runAttempted = true;
    const result = await fixture.runGroupContinueHost({
      product,
      temporaryRoot: path.join(root, "host-runs"),
      evidenceDir: path.join(root, "evidence"),
      timeoutMs: 240000,
      classicLoop: true,
      restartApplication: true,
      crashApplication: true,
      recoveryMode: "auto-restore",
      scenarioName: `classic-missing-shadowed-main-${mode}`,
      dropMainTab: true,
      shadowMissingMain: true,
      sessionIdleMode: mode,
      shortTmp,
    });
    runResults.push({ mode, ok: result.ok, activation: result.activation, idleProof: result.idleProof, idleCase: result.idleCase,
      restart: result.restart && { sessionId: result.restart.sessionId, originalMainTabId: result.restart.mainTabId },
      mainTabBeforeContinue: result.mainTabBeforeContinue, nativeMainMessageEvidence: result.nativeMainMessageEvidence,
      exit: result.exit, cleanup: result.cleanup, rootRemoved: result.rootRemoved, error: result.error, pluginError: result.pluginError,
      vscodeLogExcerpt: result.vscodeLogExcerpt, hostNotes: result.hostNotes, tasks: result.tasks, fixture: result.fixture });
    fs.writeFileSync(reportPath, `${JSON.stringify({ candidate: product, node: process.version, results: runResults }, null, 2)}\n`);
    assert.equal(result.ok, true, `${mode} real Extension Development Host scenario failed`);
    assert.equal(result.idleCase?.passed, true, `${mode} did not produce the expected idle refusal`);
  }
  process.stdout.write(`${JSON.stringify({ reportPath, results: runResults }, null, 2)}\n`);
}

main().catch((error) => {
  fs.writeFileSync(reportPath, `${JSON.stringify({ candidate: product, error: error.stack || String(error), results: runResults }, null, 2)}\n`);
  process.stderr.write(`${error.stack || error}\n${JSON.stringify(runResults, null, 2)}\nReport: ${reportPath}\n`);
  process.exitCode = 1;
}).finally(() => {
  // Preserve the isolated tree when a launched host may not have drained.
  const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, "utf8")) : {};
  const unsafe = runAttempted && (!report.results?.length || report.results.some((item) => item.ok !== true || item.cleanup?.result !== "drained" || item.cleanup?.signaled !== false || item.rootRemoved === false));
  if (!unsafe) {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(shortTmp, { recursive: true, force: true });
  }
});
