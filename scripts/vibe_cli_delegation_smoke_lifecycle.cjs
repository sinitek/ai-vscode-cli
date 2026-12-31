"use strict";

const cp = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

class SmokeFailure extends Error {
  constructor(stage, reason, message) {
    super(message);
    this.stage = stage;
    this.reason = reason;
  }
}

async function waitForSmokeCondition(check, {
  stage, timeoutReason, label, timeoutMs, assertHostAlive = () => {}, intervalMs = 150,
}) {
  const controller = new AbortController();
  let detail = "";
  const poll = async () => {
    while (!controller.signal.aborted) {
      assertHostAlive(stage);
      try {
        const result = await check(controller.signal);
        assertHostAlive(stage);
        if (result) return result;
      } catch (error) {
        if (error instanceof SmokeFailure) throw error;
        detail = error.message || String(error);
      }
      await delay(intervalMs, undefined, { signal: controller.signal });
    }
  };
  let timer;
  const expired = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      try {
        assertHostAlive(stage);
        throw new SmokeFailure(stage, typeof timeoutReason === "function" ? timeoutReason() : timeoutReason,
          `Timed out: ${label}${detail ? ` (${detail})` : ""}`);
      } catch (error) { reject(error); }
    }, timeoutMs);
  });
  try {
    return await Promise.race([poll(), expired]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function waitForPromptSend(readState, prompt, options) {
  return waitForSmokeCondition(async () => {
    const state = await readState();
    return state.parentTabSelected && state.prompt === prompt && state.sendDisabled === false ? state : null;
  }, { ...options, timeoutReason: "control-timeout" });
}

function sampleProcesses() {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    return { ok: false, reason: "process-sampler-unsupported" };
  }
  const result = cp.spawnSync("ps", ["-axww", "-o", "pid=,ppid=,pgid=,stat=,lstart=,command="], {
    encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, timeout: 2000, maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0 || !result.stdout?.trim()) return { ok: false, reason: "process-sample-failed" };
  const rows = new Map();
  for (const line of result.stdout.trimEnd().split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d\d:\d\d:\d\d\s+\d{4})(?:\s+(.*))?$/u);
    if (!match) return { ok: false, reason: "process-sample-invalid" };
    const [, pid, ppid, pgid, stat, started, command = ""] = match;
    if (rows.has(Number(pid))) return { ok: false, reason: "process-sample-invalid" };
    if (!stat.startsWith("Z")) rows.set(Number(pid), { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), stat, started, command });
  }
  return rows.has(process.pid) ? { ok: true, rows } : { ok: false, reason: "process-sample-invalid" };
}

// ps arguments are used in memory only. An isolated path corroborates the
// spawned PID, or makes an otherwise unattributed process a reason to retain.
function mentionsRun(command, root) {
  let offset = command.indexOf(root);
  while (offset >= 0) {
    const before = command[offset - 1];
    const after = command[offset + root.length];
    if ((!before || /[=\s"']/u.test(before)) && (!after || /[/\\\s"']/u.test(after))) return true;
    offset = command.indexOf(root, offset + root.length);
  }
  return false;
}

function portClosed(port) {
  return new Promise(resolve => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const finish = closed => { socket.destroy(); resolve(closed); };
    socket.once("connect", () => finish(false));
    socket.once("error", error => finish(error.code === "ECONNREFUSED"));
    socket.setTimeout(300, () => finish(false));
  });
}

function closeServer(server, timeoutMs) {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    const finish = closed => { clearTimeout(timer); resolve(closed); };
    try {
      server.close(error => finish(!error || (error.code === "ERR_SERVER_NOT_RUNNING" && !server.listening)));
      server.closeAllConnections?.();
    } catch {
      finish(false);
    }
  });
}

function directoryIdentity(directory) {
  const entry = fs.lstatSync(directory, { bigint: true });
  if (!entry.isDirectory()) throw new Error("烟测目录身份无法确认");
  return { dev: entry.dev, ino: entry.ino, birthtimeNs: entry.birthtimeNs };
}

function sameDirectory(directory, previous) {
  const current = directoryIdentity(directory);
  return current.dev === previous.dev && current.ino === previous.ino && current.birthtimeNs === previous.birthtimeNs;
}

function createSmokeLifecycle(root, {
  sample = sampleProcesses, spawn = cp.spawn, signal = process.kill,
  probePort = portClosed, intervalMs = 150, graceMs = 4000, signalGraceMs = 2500,
} = {}) {
  root = path.resolve(root);
  const directories = new Map([[root, directoryIdentity(root)]]);
  const servers = new Set();
  const ports = new Set();
  const owned = new Map();
  const signals = [];
  const problems = new Set();
  let baseline;
  let child;
  let exit;
  let monitor;
  let browser;
  let log;
  let finishSignalPath;
  const retiredHosts = [];
  let residual = [];
  let cleanup;

  function readProcesses() {
    try {
      const snapshot = sample();
      if (snapshot.ok) return snapshot.rows;
      problems.add(snapshot.reason || "process-sample-failed");
    } catch {
      problems.add("process-sample-failed");
    }
    return null;
  }

  function observe() {
    if (!child?.pid) return;
    const rows = readProcesses();
    if (!rows) return;
    const live = new Map();
    for (const [pid, previous] of owned) {
      const current = rows.get(pid);
      if (!current) {
        previous.gone = true;
      } else if (previous.gone || previous.started !== current.started || (pid === child.pid && exit)) {
        problems.add("process-identity-changed");
      } else if (previous.ppid !== current.ppid || previous.pgid !== current.pgid) {
        previous.lineageChanged = true;
      } else if (!previous.lineageChanged) {
        live.set(pid, current);
      }
    }
    const leader = rows.get(child.pid);
    if (!exit && leader && !owned.has(child.pid)) {
      if (!baseline.has(leader.pid) && leader.ppid === process.pid && leader.pgid === leader.pid
          && mentionsRun(leader.command, root)) {
        live.set(leader.pid, leader);
      } else {
        problems.add("launch-identity-unverified");
      }
    }

    // Extend only from a currently verified parent. Group or path membership
    // alone detects residuals but never authorizes a signal.
    const childrenByParent = new Map();
    for (const row of rows.values()) {
      if (baseline.has(row.pid) || owned.has(row.pid) || row.pid === child.pid) continue;
      if (!childrenByParent.has(row.ppid)) childrenByParent.set(row.ppid, []);
      childrenByParent.get(row.ppid).push(row);
    }
    for (const [pid, row] of live) {
      if (!owned.has(pid)) {
        const { command, ...identity } = row;
        owned.set(pid, { ...identity, gone: false });
      }
      for (const descendant of childrenByParent.get(pid) || []) live.set(descendant.pid, descendant);
    }
    residual = [...rows.values()].filter(row => row.pid !== process.pid && (
      owned.has(row.pid) || row.pid === child.pid || row.pgid === child.pid
      || (!baseline.has(row.pid) && mentionsRun(row.command, root))
    )).map(({ pid, ppid, pgid, stat }) => ({ pid, ppid, pgid, stat, verified: live.has(pid) }));
  }

  function recordProcessProblems() {
    observe();
    if (child?.pid && !exit) problems.add("host-exit-unconfirmed");
    if (residual.length) problems.add("processes-remain");
  }

  async function waitForDrain(ms) {
    const deadline = Date.now() + ms;
    do {
      observe();
      if ((!child?.pid || exit) && !residual.length) return;
      if (Date.now() >= deadline) return;
      await delay(Math.min(intervalMs, deadline - Date.now()));
    } while (true);
  }

  function signalLeader(name) {
    observe();
    if (exit || problems.size || !residual.some(row => row.pid === child?.pid && row.verified)
        || residual.some(row => !row.verified)) return;
    try {
      signal(child.pid, name);
      signals.push(name);
    } catch (error) {
      if (error.code !== "ESRCH") problems.add("signal-failed");
    }
  }

  async function stopHostForRestart(timeoutMs = graceMs) {
    if (!child?.pid) throw new SmokeFailure("cold-restart-drain", "host-not-started", "冷重启前没有可退出的宿主。");
    const stopping = child;
    const startedAt = Date.now();
    try {
      if (!exit) {
        if (!sameDirectory(root, directories.get(root))) throw new Error("directory identity changed");
        fs.writeFileSync(finishSignalPath || path.join(root, "finish.signal"), "finish\n", { flag: "wx" });
      }
    } catch {
      problems.add("graceful-exit-request-failed");
    }
    try { browser?.close(); } catch { problems.add("devtools-close-failed"); }
    browser = undefined;
    const deadline = Date.now() + timeoutMs;
    while (!exit && Date.now() < deadline) await delay(Math.min(intervalMs, deadline - Date.now()));
    await waitForDrain(Math.max(0, deadline - Date.now()) + graceMs);
    if (!exit || residual.length || problems.size) {
      throw new SmokeFailure("cold-restart-drain", !exit ? "host-exit-unconfirmed" : "owned-processes-remain",
        "首宿主或其自有进程未能在有界期限内排空，保留现场并停止重启。");
    }
    if (log !== undefined) {
      try { fs.closeSync(log); } catch { problems.add("log-close-failed"); }
      log = undefined;
    }
    clearInterval(monitor);
    retiredHosts.push({ launchPid: stopping.pid, exit: { ...exit }, durationMs: Date.now() - startedAt });
    child = undefined;
    exit = undefined;
    baseline = undefined;
    finishSignalPath = undefined;
    return retiredHosts.at(-1);
  }

  async function finish() {
    try {
      if (child?.pid && !exit) {
        if (!sameDirectory(root, directories.get(root))) throw new Error("directory identity changed");
        fs.writeFileSync(finishSignalPath || path.join(root, "finish.signal"), "finish\n", { flag: "wx" });
      }
    } catch {
      problems.add("graceful-exit-request-failed");
    }
    try { browser?.close(); } catch { problems.add("devtools-close-failed"); }
    try {
      await waitForDrain(graceMs);
      for (const name of ["SIGTERM", "SIGKILL"]) {
        if (!child?.pid || exit || problems.size) break;
        signalLeader(name);
        await waitForDrain(signalGraceMs);
      }
    } finally {
      clearInterval(monitor);
      if (log !== undefined) {
        try { fs.closeSync(log); } catch { problems.add("log-close-failed"); }
      }
    }
    const serversClosed = (await Promise.all([...servers].map(server => closeServer(server, signalGraceMs)))).every(Boolean);
    let listenersClosed = false;
    try {
      listenersClosed = (await Promise.all([...ports].map(probePort))).every(closed => closed === true);
    } catch { /* a failed probe cannot confirm listener closure */ }
    recordProcessProblems();
    if (!serversClosed || !listenersClosed) problems.add("listeners-unconfirmed");
    cleanup = {
      passed: problems.size === 0, reasons: [...problems], launchPid: child?.pid ?? null,
      exit: exit ?? null, signals: [...signals], remainingOwnedProcesses: residual,
      listenersClosed: serversClosed && listenersClosed, rootRemoved: false, tempRemoved: false,
    };
    return cleanup;
  }

  return {
    trackPort(port) { ports.add(port); },
    trackServer(server) {
      servers.add(server);
      const address = server.address();
      if (address && typeof address !== "string") ports.add(address.port);
    },
    trackTempDir(directory) {
      try {
        directories.set(directory, directoryIdentity(directory));
      } catch {
        problems.add("temporary-directory-identity-unverified");
        throw new SmokeFailure("extension-host-launch", "temporary-directory-identity-unverified", "无法确认宿主临时目录的身份。");
      }
    },
    trackLog(fd) { log = fd; },
    trackBrowser(connection) { browser = connection; },
    spawnHost(executable, args, options, hostOptions = {}) {
      if (child?.pid && !exit) throw new SmokeFailure("extension-host-launch", "host-already-running", "上一宿主尚未退出。");
      const before = readProcesses();
      if (!before) throw new SmokeFailure("extension-host-launch", [...problems][0], "宿主启动前无法核验进程归属。");
      baseline = new Set(before.keys());
      try {
        child = spawn(executable, args, { ...options, detached: true });
      } catch {
        throw new SmokeFailure("extension-host-launch", "host-spawn-failed", "无法启动 Extension Development Host。");
      }
      child.once("error", error => { exit ??= { code: null, signal: null, spawnError: error.code || "unknown" }; });
      child.once("exit", (code, signal) => { exit ??= { code, signal }; });
      child.unref();
      finishSignalPath = hostOptions.finishSignalPath;
      observe();
      monitor = setInterval(observe, intervalMs);
      monitor.unref();
      return child;
    },
    assertHostAlive(stage) {
      if (!exit) return;
      if (exit.spawnError) throw new SmokeFailure(stage, "host-spawn-failed", `宿主启动失败（${exit.spawnError}）。`);
      throw new SmokeFailure(stage, "host-exited", `宿主提前退出（${exit.signal || exit.code}）。`);
    },
    stopHostForRestart,
    hostHistory() { return structuredClone(retiredHosts); },
    finish,
    removeDirectories() {
      if (!cleanup?.passed) return;
      recordProcessProblems();
      if (problems.size) {
        cleanup.passed = false;
        cleanup.reasons = [...problems];
        cleanup.remainingOwnedProcesses = residual;
        return;
      }
      try {
        // Check the whole set before removing any evidence.
        for (const [directory, previous] of directories) {
          if (!sameDirectory(directory, previous)) throw new Error("directory identity changed");
        }
        for (const directory of [...directories.keys()].reverse()) {
          fs.rmSync(directory, { recursive: true });
          if (directory === root) cleanup.rootRemoved = true;
        }
        cleanup.tempRemoved = true;
      } catch {
        cleanup.passed = false;
        cleanup.reasons.push("directory-removal-unverified");
      }
    },
  };
}

module.exports = { createSmokeLifecycle, SmokeFailure, waitForSmokeCondition, waitForPromptSend };
