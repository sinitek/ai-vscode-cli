"use strict";

const assert = require("node:assert/strict");
const cp = require("node:child_process");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { setTimeout: delay } = require("node:timers/promises");
const { createSmokeLifecycle, SmokeFailure, waitForSmokeCondition, waitForPromptSend } = require("./vibe_cli_delegation_smoke_lifecycle.cjs");

test("ordinary send waits for the original tab, exact prompt and enabled button", async () => {
  const ready = { parentTabSelected: true, prompt: "让 Grok 只读检查。", sendDisabled: false };
  const states = [{ ...ready, parentTabSelected: false }, { ...ready, prompt: "旧输入" },
    { ...ready, sendDisabled: true }, ready];
  assert.equal(await waitForPromptSend(() => states.shift(), ready.prompt,
    { stage: "send-control", label: "普通发送", intervalMs: 2, timeoutMs: 200 }), ready);
});

test("ordinary send refuses missing and disabled controls", async () => {
  for (const sendDisabled of [true, undefined]) {
    await assert.rejects(waitForPromptSend(() => ({ parentTabSelected: true, prompt: "任务", sendDisabled }), "任务",
      { stage: "send-control", label: "普通发送", timeoutMs: 35, intervalMs: 2 }),
      { stage: "send-control", reason: "control-timeout" });
  }
});

test("readiness timeout bounds a stuck probe and aborts it", async () => {
  let attempt;
  await assert.rejects(waitForSmokeCondition(signal => {
    attempt = signal;
    return new Promise(() => {});
  }, {
    stage: "extension-host-readiness", label: "宿主就绪", timeoutMs: 15, timeoutReason: "host-readiness-timeout",
  }), { stage: "extension-host-readiness", reason: "host-readiness-timeout" });
  assert.equal(attempt.aborted, true);
});

function fixture(t, options = {}) {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const base = process.env.VIBE_SMOKE_TEST_TMP_ROOT || path.join(os.homedir(), "work", "tmp", date);
  fs.mkdirSync(base, { recursive: true });
  const parent = fs.mkdtempSync(path.join(base, "vsl-"));
  const root = fs.mkdtempSync(path.join(parent, "r-"));
  const tmp = fs.mkdtempSync(path.join(parent, "t-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const pid = 93101;
  const leader = { pid, ppid: process.pid, pgid: pid, stat: "S", started: "leader", command: `Code --user-data-dir=${root}/user-data` };
  const foreign = { pid: 93102, ppid: 1, pgid: 93102, stat: "S", started: "foreign", command: "Code other-run" };
  const child = new EventEmitter();
  child.pid = pid;
  child.unref = () => {};
  const signals = [];
  let rows = [foreign];
  let sampleFailure = false;
  const lifecycle = createSmokeLifecycle(root, {
    sample: () => sampleFailure ? { ok: false } : { ok: true, rows: new Map(rows.map(row => [row.pid, row])) },
    spawn: () => { rows = [foreign, leader]; return child; },
    signal: (pid, name) => { signals.push({ pid, name }); },
    intervalMs: 3, graceMs: 30, signalGraceMs: 40,
    ...options,
  });
  lifecycle.trackTempDir(tmp);
  return {
    lifecycle, root, tmp, pid, leader, child, signals, foreign,
    start(hostOptions) { return lifecycle.spawnHost("Code", [], {}, hostOptions); },
    setRows(...next) { rows = [foreign, ...next]; },
    failSampling() { sampleFailure = true; },
    exit(code, signal) { rows = [foreign]; child.emit("exit", code, signal); },
  };
}

test("an early host exit keeps its failure even when ownership and directory cleanup pass", async t => {
  const run = fixture(t);
  run.start();
  run.exit(1, null);
  await assert.rejects(waitForSmokeCondition(() => false, {
    stage: "extension-host-readiness", label: "宿主就绪", timeoutMs: 200, timeoutReason: "host-readiness-timeout",
    assertHostAlive: run.lifecycle.assertHostAlive,
  }), { stage: "extension-host-readiness", reason: "host-exited" });
  const cleanup = await run.lifecycle.finish();
  run.lifecycle.removeDirectories();
  assert.deepEqual(cleanup.exit, { code: 1, signal: null });
  assert.equal(cleanup.passed, true);
  assert.deepEqual(run.signals, []);
  assert.equal(fs.existsSync(run.root), false);
  assert.equal(fs.existsSync(run.tmp), false);
});

test("startup failure still closes tracked loopback servers and removes both directories", async t => {
  const child = new EventEmitter();
  child.unref = () => {};
  const run = fixture(t, { spawn: () => child });
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { if (server.listening) server.close(); });
  run.lifecycle.trackServer(server);
  run.start();
  child.emit("error", Object.assign(new Error("synthetic ENOENT"), { code: "ENOENT" }));
  assert.throws(() => run.lifecycle.assertHostAlive("extension-host-readiness"), {
    stage: "extension-host-readiness", reason: "host-spawn-failed",
  });
  const cleanup = await run.lifecycle.finish();
  run.lifecycle.removeDirectories();
  assert.equal(cleanup.exit.spawnError, "ENOENT");
  assert.equal(cleanup.listenersClosed, true);
  assert.equal(server.listening, false);
  assert.equal(cleanup.rootRemoved && cleanup.tempRemoved, true);
});

test("graceful exit gets a chance before sending signals", async t => {
  const run = fixture(t);
  run.start();
  const finished = run.lifecycle.finish();
  assert.equal(fs.existsSync(path.join(run.root, "finish.signal")), true);
  run.exit(0, null);
  const cleanup = await finished;
  assert.equal(cleanup.passed, true);
  assert.deepEqual(cleanup.signals, []);
});

test("final shutdown signals the active generation's finish file", async t => {
  const run = fixture(t);
  const finishSignalPath = path.join(run.root, "finish-second.signal");
  run.start({ finishSignalPath });
  const finished = run.lifecycle.finish();
  assert.equal(fs.existsSync(finishSignalPath), true);
  run.exit(0, null);
  const cleanup = await finished;
  assert.equal(cleanup.passed, true);
  assert.deepEqual(run.signals, []);
});

test("an observed descendant remains a residual after leaving the group, without command path evidence", async t => {
  const run = fixture(t);
  run.start();
  const helper = { pid: 93103, ppid: run.pid, pgid: run.pid, stat: "S", started: "helper", command: "helper" };
  run.setRows(run.leader, helper);
  // The cleanup starts with a synchronous sample while the parent link exists.
  const finished = run.lifecycle.finish();
  run.exit(0, null);
  run.setRows({ ...helper, pgid: helper.pid, ppid: 1 });
  const cleanup = await finished;
  run.lifecycle.removeDirectories();
  assert.equal(cleanup.passed, false);
  assert.ok(cleanup.reasons.includes("processes-remain"));
  assert.deepEqual(cleanup.remainingOwnedProcesses.map(row => row.pid), [helper.pid]);
  assert.deepEqual(run.signals, []);
  assert.equal(fs.existsSync(run.root) && fs.existsSync(run.tmp), true);
});

test("a reparented descendant that drains during graceful shutdown requires no signal", async t => {
  const run = fixture(t, { graceMs: 200 });
  run.start();
  const helper = { pid: 93103, ppid: run.pid, pgid: run.pid, stat: "S", started: "helper", command: "helper" };
  run.setRows(run.leader, helper);
  const finished = run.lifecycle.finish();
  run.exit(0, null);
  run.setRows({ ...helper, ppid: 1 });
  await delay(12);
  run.setRows();
  const cleanup = await finished;
  run.lifecycle.removeDirectories();
  assert.equal(cleanup.passed, true);
  assert.deepEqual(run.signals, []);
  assert.equal(cleanup.rootRemoved && cleanup.tempRemoved, true);
});

test("a real short-lived unattributed helper can drain during the bounded grace period", {
  skip: process.platform !== "darwin" && process.platform !== "linux",
}, async t => {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const base = process.env.VIBE_SMOKE_TEST_TMP_ROOT || path.join(os.homedir(), "work", "tmp", date);
  fs.mkdirSync(base, { recursive: true });
  const parent = fs.mkdtempSync(path.join(base, "vsl-real-"));
  const root = fs.mkdtempSync(path.join(parent, "r-"));
  const helperMarker = path.join(root, "short-lived-helper");
  let launchPid;
  let observedUnattributedHelper = false;

  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const sample = () => {
    const result = cp.spawnSync("ps", ["-axww", "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="], {
      encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, timeout: 2000, maxBuffer: 8 * 1024 * 1024,
    });
    if (result.status !== 0 || !result.stdout?.trim()) return { ok: false, reason: "process-sample-failed" };
    const rows = new Map();
    for (const line of result.stdout.trimEnd().split("\n")) {
      const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})(?:\s+(.*))?$/u);
      if (!match) return { ok: false, reason: "process-sample-invalid" };
      const [, pid, ppid, pgid, stat, started, command = ""] = match;
      if (stat.startsWith("Z")) continue;
      const row = { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), stat, started, command };
      if (rows.has(row.pid)) return { ok: false, reason: "process-sample-invalid" };
      rows.set(row.pid, row);
      if (launchPid && command.includes(helperMarker) && row.ppid !== launchPid) observedUnattributedHelper = true;
    }
    return rows.has(process.pid) ? { ok: true, rows } : { ok: false, reason: "process-sample-invalid" };
  };
  const lifecycle = createSmokeLifecycle(root, { sample, intervalMs: 8, graceMs: 1400, signalGraceMs: 100 });
  const helperScript = "setTimeout(() => process.exit(0), 300)";
  const hostScript = [
    "const fs = require('node:fs')",
    "const cp = require('node:child_process')",
    `const root = ${JSON.stringify(root)}`,
    "const timer = setInterval(() => {",
    "  if (!fs.existsSync(root + '/finish.signal')) return",
    "  clearInterval(timer)",
    `  const child = cp.spawn(process.execPath, ['-e', ${JSON.stringify(helperScript)}, ${JSON.stringify(helperMarker)}], { detached: true, stdio: 'ignore' })`,
    "  child.unref()",
    "  process.exit(0)",
    "}, 2)",
  ].join(";\n");
  const host = lifecycle.spawnHost(process.execPath, ["-e", hostScript], { cwd: root, stdio: "ignore" });
  launchPid = host.pid;
  const cleanup = await lifecycle.finish();
  assert.equal(observedUnattributedHelper, true, "the sampler observed the helper after its launch parent exited");
  assert.equal(cleanup.exit.code, 0);
  assert.equal(cleanup.passed, true);
  assert.deepEqual(cleanup.signals, []);
  assert.deepEqual(cleanup.remainingOwnedProcesses, []);
  lifecycle.removeDirectories();
  assert.equal(cleanup.rootRemoved && cleanup.tempRemoved, true);
  assert.equal(fs.existsSync(root), false);
});

test("the same lifecycle can retire one owned host and start a fresh host generation safely", async t => {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const base = process.env.VIBE_SMOKE_TEST_TMP_ROOT || path.join(os.homedir(), "work", "tmp", date);
  fs.mkdirSync(base, { recursive: true });
  const parent = fs.mkdtempSync(path.join(base, "vsl-restart-"));
  const root = fs.mkdtempSync(path.join(parent, "r-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const foreign = { pid: 93120, ppid: 1, pgid: 93120, stat: "S", started: "foreign", command: "other" };
  const children = [];
  let rows = [foreign];
  let nextPid = 93121;
  const lifecycle = createSmokeLifecycle(root, {
    sample: () => ({ ok: true, rows: new Map(rows.map(row => [row.pid, row])) }),
    spawn: () => {
      const child = new EventEmitter();
      child.pid = nextPid++;
      child.unref = () => {};
      children.push(child);
      rows = [foreign, { pid: child.pid, ppid: process.pid, pgid: child.pid, stat: "S", started: `host-${child.pid}`, command: `Code --user-data-dir=${root}/user-data` }];
      return child;
    },
    intervalMs: 2, graceMs: 40, signalGraceMs: 30,
  });
  lifecycle.spawnHost("Code", [], {}, { finishSignalPath: path.join(root, "finish-first.signal") });
  const first = lifecycle.stopHostForRestart(200);
  const firstSignal = path.join(root, "finish-first.signal");
  await untilFile(firstSignal);
  rows = [foreign];
  children[0].emit("exit", 0, null);
  assert.equal((await first).exit.code, 0);

  lifecycle.spawnHost("Code", [], {}, { finishSignalPath: path.join(root, "finish-second.signal") });
  assert.equal(children.length, 2);
  const second = lifecycle.stopHostForRestart(200);
  const secondSignal = path.join(root, "finish-second.signal");
  await untilFile(secondSignal);
  rows = [foreign];
  children[1].emit("exit", 0, null);
  assert.equal((await second).exit.code, 0);

  const cleanup = await lifecycle.finish();
  lifecycle.removeDirectories();
  assert.equal(cleanup.passed, true);
  assert.equal(lifecycle.hostHistory().length, 2);
  assert.deepEqual(cleanup.signals, []);
  assert.equal(fs.existsSync(root), false);
});

function untilFile(file) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (fs.existsSync(file)) { clearInterval(timer); resolve(); }
      else if (Date.now() - started > 500) { clearInterval(timer); reject(new Error("exit request not observed")); }
    }, 2);
  });
}

test("raw run path detects an unattributed residual without exposing the command or signaling it", async t => {
  const run = fixture(t);
  run.start();
  run.exit(0, null);
  const helper = { pid: 93103, ppid: 1, pgid: 93103, stat: "S", started: "helper", command: `helper --data=${run.root}/isolated` };
  run.setRows(helper, { ...helper, pid: 93104, command: `helper --data=${run.root}-other/isolated` });
  const cleanup = await run.lifecycle.finish();
  assert.deepEqual(cleanup.remainingOwnedProcesses, [{ pid: helper.pid, ppid: 1, pgid: helper.pgid, stat: "S", verified: false }]);
  assert.equal(JSON.stringify(cleanup).includes(run.root), false);
  assert.equal(cleanup.passed, false);
  assert.deepEqual(run.signals, []);
});

test("replacing the run directory before shutdown prevents a graceful request and deletion", async t => {
  const run = fixture(t);
  run.start();
  fs.renameSync(run.root, run.root + "-original");
  fs.mkdirSync(run.root);
  const finished = run.lifecycle.finish();
  run.exit(0, null);
  const cleanup = await finished;
  run.lifecycle.removeDirectories();
  assert.ok(cleanup.reasons.includes("graceful-exit-request-failed"));
  assert.equal(cleanup.passed, false);
  assert.equal(fs.existsSync(path.join(run.root, "finish.signal")), false);
  assert.equal(fs.existsSync(run.root), true);
  assert.deepEqual(run.signals, []);
});

test("an invalid sample retains evidence even after the host exits", async t => {
  const run = fixture(t);
  run.start();
  run.failSampling();
  const finished = run.lifecycle.finish();
  run.exit(0, null);
  const cleanup = await finished;
  run.lifecycle.removeDirectories();
  assert.ok(cleanup.reasons.includes("process-sample-failed"));
  assert.equal(cleanup.passed, false);
  assert.equal(fs.existsSync(run.root), true);
  assert.deepEqual(run.signals, []);
});

test("only the verified launch PID can be signaled, and a replacement blocks escalation", async t => {
  let run;
  const signals = [];
  run = fixture(t, {
    signal(pid, name) {
      signals.push({ pid, name });
      if (name === "SIGTERM") run.setRows({ ...run.leader, started: "replacement" });
    },
  });
  run.start();
  const cleanup = await run.lifecycle.finish();
  run.lifecycle.removeDirectories();
  assert.deepEqual(signals, [{ pid: run.pid, name: "SIGTERM" }]);
  assert.ok(cleanup.reasons.includes("process-identity-changed"));
  assert.equal(cleanup.passed, false);
  assert.equal(fs.existsSync(run.root), true);
});

test("an unchanged launch identity permits escalation and still records the actual exit", async t => {
  let run;
  run = fixture(t, {
    signal(pid, name) {
      assert.equal(pid, run.pid);
      if (name === "SIGKILL") run.exit(null, name);
    },
  });
  run.start();
  const cleanup = await run.lifecycle.finish();
  assert.deepEqual(cleanup.signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(cleanup.exit, { code: null, signal: "SIGKILL" });
  assert.equal(cleanup.passed, true);
});

test("unsupported process sampling prevents launch and retains evidence", async t => {
  const run = fixture(t, {
    sample: () => ({ ok: false, reason: "process-sampler-unsupported" }),
    spawn: () => assert.fail("launch must not proceed without a baseline"),
  });
  assert.throws(run.start, error => error instanceof SmokeFailure && error.reason === "process-sampler-unsupported");
  const cleanup = await run.lifecycle.finish();
  run.lifecycle.removeDirectories();
  assert.equal(cleanup.passed, false);
  assert.equal(fs.existsSync(run.root), true);
});

test("an open listener or replaced directory independently prevents a cleanup pass", async t => {
  const first = fixture(t, { probePort: async () => false });
  first.lifecycle.trackPort(1234);
  const listenerCleanup = await first.lifecycle.finish();
  first.lifecycle.removeDirectories();
  assert.equal(listenerCleanup.passed, false);
  assert.equal(listenerCleanup.listenersClosed, false);
  assert.equal(fs.existsSync(first.root), true);

  const second = fixture(t);
  const directoryCleanup = await second.lifecycle.finish();
  fs.renameSync(second.tmp, second.tmp + "-owned");
  fs.mkdirSync(second.tmp);
  second.lifecycle.removeDirectories();
  assert.equal(directoryCleanup.passed, false);
  assert.ok(directoryCleanup.reasons.includes("directory-removal-unverified"));
  assert.equal(fs.existsSync(second.root) && fs.existsSync(second.tmp), true);
});

test("evidence survives a process discovery after the first drain check", async t => {
  const run = fixture(t);
  run.start();
  run.exit(0, null);
  const cleanup = await run.lifecycle.finish();
  assert.equal(cleanup.passed, true);
  run.setRows({ pid: 93103, ppid: 1, pgid: 93103, stat: "S", started: "helper", command: `helper ${run.root}/isolated` });
  run.lifecycle.removeDirectories();
  assert.equal(cleanup.passed, false);
  assert.equal(cleanup.remainingOwnedProcesses.length, 1);
  assert.equal(fs.existsSync(run.root), true);
});

test("a temporary directory that cannot be registered retains the run evidence", async t => {
  const run = fixture(t);
  assert.throws(() => run.lifecycle.trackTempDir(path.join(run.tmp, "missing")),
    { stage: "extension-host-launch", reason: "temporary-directory-identity-unverified" });
  const cleanup = await run.lifecycle.finish();
  run.lifecycle.removeDirectories();
  assert.equal(cleanup.passed, false);
  assert.equal(fs.existsSync(run.root) && fs.existsSync(run.tmp), true);
});
