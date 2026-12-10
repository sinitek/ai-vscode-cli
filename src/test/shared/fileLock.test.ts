import test = require("node:test");
import assert = require("node:assert/strict");
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { performance } from "node:perf_hooks";

import { withFileLockSync } from "../../shared/fileLock";

const holderSource = `
const { withFileLockSync } = require(process.argv[1]);
withFileLockSync(process.argv[2], "replacement", () => {
  process.stdout.write("locked\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
`;

function startLockHolder(lockPath: string): Promise<{ child: ReturnType<typeof spawn>; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, ["-e", holderSource, path.join(__dirname, "../../shared/fileLock.js"), lockPath], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      if (output.includes("locked\n")) {
        resolve({
          child,
          stop: () => new Promise<void>((done, fail) => {
            child.once("close", () => done());
            if (!child.kill("SIGKILL")) fail(new Error("Unable to terminate lock-holder process"));
          }),
        });
      }
    });
    child.once("error", reject);
    child.once("close", (code) => reject(new Error(`Lock-holder exited before acquiring its lock: ${code}`)));
  });
}

const REPLACEMENT_MESSAGE = "Refusing to release a replaced lock";

function createLockPath(context: test.TestContext): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-file-lock-"));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return path.join(directory, "settings.json.lock");
}

test("the lock is held during the action and released on return or throw", (context) => {
  const lockPath = path.join(path.dirname(createLockPath(context)), "nested", "settings.json.lock");
  const value = withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => {
    const lock = fs.lstatSync(lockPath);
    assert.equal(lock.isFile(), true);
    if (process.platform !== "win32") assert.equal(lock.mode & 0o077, 0);
    assert.throws(() => fs.openSync(lockPath, "wx", 0o600), { code: "EEXIST" });
    return "completed";
  });
  assert.equal(value, "completed");
  assert.equal(fs.existsSync(lockPath), false);

  const failure = new Error("action failed");
  assert.throws(() => withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => {
    throw failure;
  }), (error) => error === failure);
  assert.equal(fs.existsSync(lockPath), false);
});

test("closing before unlinking avoids simulated Windows delete-pending contention", (context) => {
  const lockPath = createLockPath(context);
  const close = context.mock.method(fs, "closeSync", fs.closeSync);
  const unlinkSync = fs.unlinkSync;
  const unlink = context.mock.method(fs, "unlinkSync", (filePath: fs.PathLike) => {
    assert.equal(filePath, lockPath);
    assert.throws(() => {
      if (close.mock.callCount() === 0) {
        throw Object.assign(new Error("Lock would be delete-pending"), { code: "EACCES" });
      }
      fs.closeSync(fs.openSync(lockPath, "wx", 0o600));
    }, { code: "EEXIST" });
    unlinkSync(filePath);
  }, { times: 1 });

  withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => {
    assert.equal(close.mock.callCount(), 0);
    assert.equal(unlink.mock.callCount(), 0);
    assert.equal(fs.existsSync(lockPath), true);
  });
  assert.equal(close.mock.callCount(), 1);
  assert.equal(unlink.mock.callCount(), 1);
  assert.equal(withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => "acquired"), "acquired");
});

test("a replacement introduced on descriptor close is checked before unlinking", (context) => {
  const lockPath = createLockPath(context);
  const closeSync = fs.closeSync;
  context.mock.method(fs, "closeSync", (descriptor: number) => {
    closeSync(descriptor);
    fs.renameSync(lockPath, `${lockPath}.original`);
    fs.writeFileSync(lockPath, "replacement", { flag: "wx" });
  }, { times: 1 });

  assert.throws(() => withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => {}), { message: REPLACEMENT_MESSAGE });
  assert.equal(fs.readFileSync(lockPath, "utf8"), "replacement");
});

test("an acquisition permission error fails without retrying or running the action", (context) => {
  const lockPath = createLockPath(context);
  const denied = Object.assign(new Error("Permission denied"), { code: "EACCES" });
  const open = context.mock.method(fs, "openSync", () => { throw denied; });
  const wait = context.mock.method(Atomics, "wait", () => assert.fail("EACCES must not wait"));

  assert.throws(() => withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => {
    assert.fail("action must not run without the lock");
  }), (error) => error === denied);
  assert.equal(open.mock.callCount(), 1);
  assert.equal(wait.mock.callCount(), 0);
});

test("the lock retries contention after a bounded polling interval", (context) => {
  const lockPath = createLockPath(context);
  fs.writeFileSync(lockPath, "previous owner", { flag: "wx" });
  const wait = context.mock.method(Atomics, "wait", (_pause: Int32Array, index: number, expected: number, timeout?: number) => {
    assert.deepEqual([index, expected, timeout], [0, 0, 25]);
    assert.equal(fs.readFileSync(lockPath, "utf8"), "previous owner");
    fs.unlinkSync(lockPath);
    return "timed-out";
  });

  assert.ok(withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => fs.statSync(lockPath).size) > 0);
  assert.equal(wait.mock.callCount(), 1);
  assert.equal(fs.existsSync(lockPath), false);
});

test("contention times out with EEXIST without reclaiming a stale lock", (context) => {
  const lockPath = createLockPath(context);
  fs.writeFileSync(lockPath, "stale owner", { flag: "wx" });
  fs.utimesSync(lockPath, 0, 0);
  const original = fs.lstatSync(lockPath, { bigint: true });

  const started = performance.now();
  assert.throws(() => withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => {
    assert.fail("action must not run while another lock exists");
  }), { code: "EEXIST" });
  assert.ok(performance.now() - started >= 1500);
  const current = fs.lstatSync(lockPath, { bigint: true });
  assert.equal(current.ino, original.ino);
  assert.equal(current.mtimeMs, original.mtimeMs);
  assert.equal(fs.readFileSync(lockPath, "utf8"), "stale owner");
});

test("a killed independent lock holder is recovered using its process identity", async (context) => {
  const lockPath = createLockPath(context);
  const holder = await startLockHolder(lockPath);
  const original = fs.readFileSync(lockPath, "utf8");
  await holder.stop();

  assert.equal(withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => "recovered"), "recovered");
  assert.equal(fs.existsSync(lockPath), false);
  assert.notEqual(original, "");
});

test("a reused PID with a different process start identity does not keep the old lock", (context) => {
  const lockPath = createLockPath(context);
  const owner = withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => JSON.parse(fs.readFileSync(lockPath, "utf8")));
  const oldStart = process.platform === "darwin" ? "darwin:Thu Jan  1 00:00:00 1970"
    : owner.processStart.replace(/:\d+$/u, ":1");
  fs.writeFileSync(lockPath, JSON.stringify({ ...owner, processStart: oldStart }), { flag: "wx", mode: 0o600 });

  assert.equal(withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => "recovered"), "recovered");
  assert.equal(fs.existsSync(lockPath), false);
});

const recoveryWorker = `
const fs = require("node:fs");
const [modulePath, lockPath, signal, expectedClaim, phase] = process.argv.slice(1);
const { withFileLockSync } = require(modulePath);
const pause = new Int32Array(new SharedArrayBuffer(4));
const notify = name => fs.writeFileSync(signal + name, "");
function gate(name) {
  notify(name);
  const deadline = Date.now() + 4000;
  while (!fs.existsSync(signal + name + ".go")) {
    if (Date.now() >= deadline) throw new Error("gate timeout " + name);
    Atomics.wait(pause, 0, 0, 5);
  }
}
const openSync = fs.openSync;
let observed = false;
fs.openSync = (file, flags, ...args) => {
  if (file !== expectedClaim || flags !== "wx" || observed) return openSync(file, flags, ...args);
  observed = true;
  gate("claim");
  try { return openSync(file, flags, ...args); }
  catch (error) {
    if (error.code === "EEXIST") notify("blocked");
    throw error;
  }
};
const unlinkSync = fs.unlinkSync;
fs.unlinkSync = file => {
  if (file !== lockPath) return unlinkSync(file);
  if (phase === "before") gate("delete");
  unlinkSync(file);
  if (phase === "after") gate("deleted");
};
try {
  withFileLockSync(lockPath, "replacement", () => notify("entered"));
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  notify("contended");
}
`;

async function waitForSignal(file: string): Promise<void> {
  const deadline = performance.now() + 4000;
  while (!fs.existsSync(file)) {
    if (performance.now() >= deadline) assert.fail(`Worker did not signal ${file}`);
    await delay(5);
  }
}

test("recovery contenders extend the same orphan claim and preserve the next live lock", { timeout: 15000 }, async (context) => {
  const lockPath = createLockPath(context);
  const holder = await startLockHolder(lockPath);
  const original = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  await holder.stop();

  function startRecovery(name: string, expectedClaim: string, phase: "before" | "after") {
    const signal = path.join(path.dirname(lockPath), `${name}-`);
    const modulePath = path.join(__dirname, "../../shared/fileLock.js");
    const child = spawn(process.execPath, ["-e", recoveryWorker, modulePath, lockPath, signal, expectedClaim, phase]);
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, exitSignal) => resolve({ code, signal: exitSignal }));
    });
    context.after(async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await closed;
    });
    return {
      wait: (event: string) => waitForSignal(signal + event),
      resume: (event: string) => fs.writeFileSync(signal + event + ".go", ""),
      signalled: (event: string) => fs.existsSync(signal + event),
      kill: async () => {
        assert.equal(child.kill("SIGKILL"), true);
        assert.equal((await closed).signal, "SIGKILL");
      },
      finish: async () => assert.equal((await closed).code, 0, stderr),
    };
  }

  const rootClaim = `${lockPath}.${original.token}.recover`;
  const orphan = startRecovery("orphan", rootClaim, "before");
  await orphan.wait("claim");
  orphan.resume("claim");
  await orphan.wait("delete");
  const orphanBytes = fs.readFileSync(rootClaim, "utf8");
  await orphan.kill();

  const childClaim = `${rootClaim}.${JSON.parse(orphanBytes).token}`;
  const first = startRecovery("first", childClaim, "before");
  const second = startRecovery("second", childClaim, "after");
  await Promise.all([first.wait("claim"), second.wait("claim")]);
  first.resume("claim");
  await first.wait("delete");
  const firstBytes = fs.readFileSync(childClaim, "utf8");
  second.resume("claim");
  await second.wait("blocked");
  assert.equal(second.signalled("deleted"), false);
  assert.equal(fs.readFileSync(rootClaim, "utf8"), orphanBytes);
  assert.equal(fs.readFileSync(childClaim, "utf8"), firstBytes);
  await first.kill();

  await second.wait("deleted");
  const replacement = await startLockHolder(lockPath);
  try {
    const replacementBytes = fs.readFileSync(lockPath, "utf8");
    second.resume("deleted");
    await second.finish();
    assert.equal(second.signalled("contended"), true);
    assert.equal(second.signalled("entered"), false);
    assert.equal(fs.readFileSync(lockPath, "utf8"), replacementBytes);
  } finally {
    await replacement.stop();
  }
  assert.equal(withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => "recovered"), "recovered");
});

for (const platform of ["linux", "win32"] as const) {
  test(`${platform} identity adapter handles PID reuse and preserves locks when identity is unavailable`, (context) => {
    const lockPath = createLockPath(context);
    const script = `
      const assert = require("node:assert/strict");
      const fs = require("node:fs");
      const childProcess = require("node:child_process");
      const [modulePath, lockPath, platform] = process.argv.slice(1);
      const denied = Object.assign(new Error("query denied"), { code: "EPERM" });
      Object.defineProperty(process, "platform", { value: platform });
      const otherPid = process.pid === 123 ? 124 : 123;
      let ownQueries = 0;
      let otherQueries = 0;
      let mode = "reuse";
      const read = fs.readFileSync;
      fs.readFileSync = (file, ...args) => {
        if (file === "/proc/sys/kernel/random/boot_id") return "test-boot";
        const pid = typeof file === "string" && /^\\/proc\\/(\\d+)\\/stat$/.exec(file)?.[1];
        if (!pid) return read(file, ...args);
        const fields = Array(20).fill("0");
        if (Number(pid) === process.pid) ownQueries += 1;
        else {
          otherQueries += 1;
          if (mode === "failure") throw denied;
        }
        fields[19] = Number(pid) === process.pid ? "400" : "500";
        return pid + " (command with ) in name) " + fields.join(" ");
      };
      const readlink = fs.readlinkSync;
      fs.readlinkSync = (file, ...args) => /^\\/proc\\/\\d+\\/ns\\/pid$/.test(file) ? "pid:[17]" : readlink(file, ...args);
      childProcess.execFileSync = (file, args, options) => {
        assert.match(file, /powershell\\.exe$/i);
        assert.ok(options.timeout > 0 && options.timeout <= 500);
        assert.equal(options.killSignal, "SIGKILL");
        if (args.at(-1).includes("GetProcessById(" + process.pid + ")")) { ownQueries += 1; return "400"; }
        assert.ok(args.at(-1).includes("GetProcessById(" + otherPid + ")"));
        otherQueries += 1;
        if (mode === "failure") throw Object.assign(new Error("query timeout"), { code: "ETIMEDOUT" });
        return mode === "invalid" ? "unexpected" : "500";
      };
      process.kill = (pid, signal) => {
        assert.equal(pid, otherPid);
        assert.equal(signal, 0);
        if (mode === "denied") throw denied;
        if (mode === "foreign") assert.fail("foreign namespace PID must not be probed");
        return true;
      };
      const { withFileLockSync } = require(modulePath);
      const acquire = action => withFileLockSync(lockPath, "replacement", action);
      const marker = acquire(() => JSON.parse(read(lockPath, "utf8")));
      assert.equal(marker.processStart, platform === "linux" ? "linux:test-boot:pid:[17]:400" : "win32:400");
      acquire(() => {});
      assert.equal(ownQueries, 1);
      const old = { ...marker, pid: otherPid };
      fs.writeFileSync(lockPath, JSON.stringify(old));
      acquire(() => {});
      assert.equal(fs.existsSync(lockPath), false);
      assert.equal(otherQueries, 1);
      for (mode of ["failure", "denied", platform === "linux" ? "foreign" : "invalid"]) {
        const owner = mode === "foreign" ? { ...old, processStart: "linux:test-boot:pid:[19]:400" } : old;
        const bytes = JSON.stringify(owner);
        fs.writeFileSync(lockPath, bytes);
        const queriesBefore = otherQueries;
        assert.throws(() => acquire(() => assert.fail("unknown owner")), { code: "EEXIST" });
        const queries = otherQueries - queriesBefore;
        assert.ok(queries <= 6, "contenders should not probe on each poll");
        if (mode === "denied" || mode === "foreign") assert.equal(queries, 0);
        else assert.ok(queries >= 1);
        assert.equal(read(lockPath, "utf8"), bytes);
        fs.unlinkSync(lockPath);
      }
      assert.equal(ownQueries, 1);
    `;
    const result = spawnSync(process.execPath, ["-e", script, path.join(__dirname, "../../shared/fileLock.js"), lockPath, platform], {
      encoding: "utf8", timeout: 8000, killSignal: "SIGKILL",
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  });
}

for (const caller of ["promptRunState", "workspaceSettingsStore", "toolSettings"] as const) {
  test(`${caller} persists a real update after its lock holder is killed`, { timeout: 10000 }, async (context) => {
    const directory = path.dirname(createLockPath(context));
    const storeFile = caller === "toolSettings" ? path.join(directory, ".sinitek_cli", "settings.json")
      : path.join(directory, caller === "promptRunState" ? "tasks.json" : "workspace.json");
    fs.mkdirSync(path.dirname(storeFile), { recursive: true });
    const initial = caller === "toolSettings" ? { debug: true }
      : caller === "workspaceSettingsStore" ? { workspaceMemoryEnabled: true } : { runs: [] };
    fs.writeFileSync(storeFile, JSON.stringify(initial));
    const lockPath = `${storeFile}.lock`;
    const holder = await startLockHolder(lockPath);
    await holder.stop();
    assert.equal(fs.existsSync(lockPath), true);

    const script = `
      const assert = require("node:assert/strict");
      const fs = require("node:fs");
      const [modulePath, caller, directory, storeFile] = process.argv.slice(1);
      require("node:os").homedir = () => directory;
      const store = require(modulePath);
      if (caller === "toolSettings") {
        store.updateToolSettings({ historyRetentionDays: 90 });
        assert.deepEqual(store.readToolSettings(), { debug: true, historyRetentionDays: 90 });
      } else if (caller === "workspaceSettingsStore") {
        const options = {
          workspaceSettingsDir: directory, workspaceKey: "workspace", isCliName: () => false,
          isThinkingMode: () => false, isInteractiveMode: () => false,
          normalizeVisibleInteractiveMode: () => "coding", sanitizeConversationTabRecord: () => null,
        };
        assert.deepEqual(store.tryUpdateWorkspaceSettings(
          previous => ({ ...previous, workspaceMemoryEnabled: false }), options
        ), { ok: true });
        assert.deepEqual(store.loadWorkspaceSettings(options), { workspaceMemoryEnabled: false });
      } else {
        const now = Date.now();
        const deps = {
          taskStoreFile: storeFile, isCliName: value => value === "codex", isLoopTaskRole: () => false,
          isTimestampWithinHistoryRetention: () => true, logError: (...args) => assert.fail(JSON.stringify(args)),
        };
        assert.equal(store.appendTaskRunToStore({
          id: "recovered", cli: "codex", sessionId: null, prompt: "synthetic run",
          startedAt: now, endedAt: now, durationMs: 0, status: "end",
        }, deps), true);
        assert.deepEqual(store.readTaskStore(deps).runs.map(run => run.id), ["recovered"]);
      }
      assert.equal(fs.existsSync(storeFile + ".lock"), false);
    `;
    const result = spawnSync(process.execPath, ["-e", script, path.join(__dirname, `../../${caller}.js`), caller, directory, storeFile], {
      encoding: "utf8", timeout: 5000, killSignal: "SIGKILL",
    });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
  });
}

test("an unavailable local identity still permits exclusive acquisition but emits an unrecoverable marker", (context) => {
  const script = `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const [modulePath, lockPath] = process.argv.slice(1);
    Object.defineProperty(process, "platform", { value: "win32" });
    require("node:child_process").execFileSync = () => { throw new Error("query unavailable"); };
    const { withFileLockSync } = require(modulePath);
    withFileLockSync(lockPath, "replacement", () => {
      assert.equal(JSON.parse(fs.readFileSync(lockPath, "utf8")).processStart, null);
      assert.throws(() => fs.openSync(lockPath, "wx"), { code: "EEXIST" });
    });
    assert.equal(fs.existsSync(lockPath), false);
  `;
  const result = spawnSync(process.execPath, ["-e", script, path.join(__dirname, "../../shared/fileLock.js"), createLockPath(context)], {
    encoding: "utf8", timeout: 5000, killSignal: "SIGKILL",
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
});

test("a live independent lock holder cannot be reclaimed", async (context) => {
  const lockPath = createLockPath(context);
  const holder = await startLockHolder(lockPath);
  const original = fs.readFileSync(lockPath, "utf8");
  try {
    assert.throws(() => withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => {
      assert.fail("action must not run while another process holds the lock");
    }), { code: "EEXIST" });
    assert.equal(fs.readFileSync(lockPath, "utf8"), original);
  } finally {
    await holder.stop();
  }
});

test("empty and malformed legacy locks remain untouched", (context) => {
  const lockPath = createLockPath(context);
  for (const contents of ["", "{invalid owner metadata}"]) {
    fs.writeFileSync(lockPath, contents, { flag: "wx" });
    const original = fs.lstatSync(lockPath, { bigint: true });
    assert.throws(() => withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => {
      assert.fail("action must not run while lock ownership cannot be proven");
    }), { code: "EEXIST" });
    const current = fs.lstatSync(lockPath, { bigint: true });
    assert.equal(current.ino, original.ino);
    assert.equal(fs.readFileSync(lockPath, "utf8"), contents);
    fs.unlinkSync(lockPath);
  }
});

test("a replacement regular file with a different identity is left untouched", (context) => {
  const lockPath = createLockPath(context);
  assert.throws(() => withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => {
    fs.renameSync(lockPath, `${lockPath}.original`);
    fs.writeFileSync(lockPath, "replacement", { flag: "wx" });
  }), { message: REPLACEMENT_MESSAGE });
  assert.equal(fs.readFileSync(lockPath, "utf8"), "replacement");
});

test("a replacement symlink is not followed or deleted", { skip: process.platform === "win32" }, (context) => {
  const lockPath = createLockPath(context);
  const originalPath = `${lockPath}.original`;
  assert.throws(() => withFileLockSync(lockPath, REPLACEMENT_MESSAGE, () => {
    fs.renameSync(lockPath, originalPath);
    fs.symlinkSync(originalPath, lockPath);
  }), { message: REPLACEMENT_MESSAGE });
  assert.equal(fs.readlinkSync(lockPath), originalPath);
  assert.equal(fs.statSync(originalPath).isFile(), true);
});
