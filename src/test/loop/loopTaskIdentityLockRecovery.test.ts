import * as assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { once } from "node:events";
import { promisify } from "node:util";
import { configureLoopTaskLockHost, recordLoopTaskLockOwner, recoverExitedLoopTaskLock } from "../../loopTaskIdentityLockRecovery";
import { createLoopPlusHostOwnership } from "../../loopPlusHostOwnership";

const execute = promisify(execFile);
const emptyLockRecoverySupported = process.platform === "darwin" || process.platform === "win32"
  || (process.platform === "linux" && spawnSync("lsof", ["-v"], { encoding: "utf8", timeout: 1000 }).status === 0);
const catalogModule = JSON.stringify(require.resolve("../../loopTaskIdentityCatalog"));
const lockModule = JSON.stringify(require.resolve("../../loopTaskIdentityLockRecovery"));

test("Loop+ 巡检仅接管已退出的宿主，同一任务跨会话只能由一个窗口领取", context => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "loop-plus-host-owner-"));
  context.after(() => { configureLoopTaskLockHost(undefined); fs.rmSync(fixture, { recursive: true, force: true }); });
  configureLoopTaskLockHost("fixture-machine");
  const ownerModule = JSON.stringify(require.resolve("../../loopPlusHostOwnership"));
  const crash = spawnSync(process.execPath, ["-e", `require(${lockModule}).configureLoopTaskLockHost("fixture-machine");
    const owner = require(${ownerModule}).createLoopPlusHostOwnership(process.argv[1]); process.exit(owner.acquire("parent") ? 9 : 1);`, fixture]);
  assert.equal(crash.status, 9);
  const first = createLoopPlusHostOwnership(fixture);
  const second = createLoopPlusHostOwnership(fixture);
  assert.equal(first.acquire("parent"), true);
  assert.equal(first.hasForeignClaim("parent"), false);
  assert.equal(second.hasForeignClaim("parent"), true);
  assert.equal(second.acquire("parent"), false);
  second.release("parent");
  assert.equal(second.acquire("parent"), false);
  first.dispose();
  assert.equal(second.hasForeignClaim("parent"), false);
  assert.equal(second.acquire("parent"), true);
  second.dispose();
  assert.deepEqual(fs.readdirSync(fixture), []);
});

test("不同任务可以并行领取，同任务与两种已部署的锁格式互斥", context => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "loop-plus-mixed-owner-"));
  context.after(() => { configureLoopTaskLockHost(undefined); fs.rmSync(fixture, { recursive: true, force: true }); });
  configureLoopTaskLockHost("fixture-machine");
  const legacyPath = (id: string) => path.join(fixture, createHash("sha256").update(id).digest("hex") + ".owner");
  const v2Path = (id: string) => path.join(fixture, `v2-${Buffer.from(id).toString("base64url")}.owner`);
  const owner = createLoopPlusHostOwnership(fixture);

  for (const heldFile of [legacyPath("existing"), v2Path("existing")]) {
    const descriptor = fs.openSync(heldFile, "wx", 0o600);
    try { recordLoopTaskLockOwner(descriptor); } finally { fs.closeSync(descriptor); }
    const existingMarker = fs.readFileSync(heldFile, "utf8");
    assert.equal(owner.hasForeignClaim("existing"), true);
    assert.equal(owner.describe("existing").holderPid, process.pid);
    assert.equal(owner.acquire("existing"), false);
    assert.deepEqual(fs.readdirSync(fixture), [path.basename(heldFile)]);

    assert.equal(owner.hasForeignClaim("new-task"), false);
    assert.equal(owner.acquire("new-task"), true);
    for (const name of [legacyPath("new-task"), v2Path("new-task")]) {
      assert.throws(() => fs.openSync(name, "wx"), { code: "EEXIST" });
    }
    owner.release("new-task");
    assert.equal(fs.readFileSync(heldFile, "utf8"), existingMarker);
    fs.unlinkSync(heldFile);
  }
  assert.equal(owner.acquire("existing"), true);
  owner.dispose();
  assert.deepEqual(fs.readdirSync(fixture), []);
});

test("执行权标记使用 Windows 文件系统支持的排他创建", context => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "loop-plus-owner-no-hardlinks-"));
  context.after(() => { configureLoopTaskLockHost(undefined); fs.rmSync(fixture, { recursive: true, force: true }); });
  configureLoopTaskLockHost("fixture-machine");
  const link = context.mock.method(fs, "linkSync", () => { throw Object.assign(new Error("hard links are disabled"), { code: "EPERM" }); });
  const owner = createLoopPlusHostOwnership(fixture);
  try {
    assert.equal(owner.acquire("windows-volume"), true);
    assert.equal(owner.hasForeignClaim("windows-volume"), false);
    assert.equal(owner.acquire("windows-volume"), true);
    owner.release("windows-volume");
    assert.equal(owner.hasForeignClaim("windows-volume"), false);
  } finally {
    owner.dispose();
    link.mock.restore();
  }
});

test("持锁进程崩溃，多个宿主只回收一次，已提交任务能继续读取", async (context) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "group-chat-lock-"));
  context.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const env = { ...process.env, HOME: fixture, USERPROFILE: fixture };
  const directory = path.join(fixture, ".sinitek_cli", "loop-task-identities");
  const lock = path.join(directory, "transaction.lock");
  const crash = spawnSync(process.execPath, ["-e", `
    const catalog = require(${catalogModule});
    catalog.initializeLoopTaskLockRecovery('fixture-machine');
    catalog.commitLoopTaskIdentities(new Map(), () => process.kill(process.pid, 'SIGKILL'));
  `], { env, timeout: 10000 });
  assert.ifError(crash.error);
  const original = fs.readFileSync(lock, "utf8");
  assert.equal(JSON.parse(original).pid, crash.pid);
  const recover = `const recovery=require(${lockModule}); recovery.configureLoopTaskLockHost('fixture-machine');
    process.stdout.write(String(recovery.recoverExitedLoopTaskLock(process.argv[1])));`;
  const results = await Promise.all(Array.from({ length: 4 }, () => execute(process.execPath, ["-e", recover, lock], { env, timeout: 10000 })));
  assert.equal(results.filter((result) => result.stdout === "true").length, 1);
  assert.equal(fs.existsSync(lock), false);
  const file = path.join(fixture, "task");
  fs.writeFileSync(file, "original");
  const read = `const catalog=require(${catalogModule}); catalog.initializeLoopTaskLockRecovery('fixture-machine');
    process.stdout.write(String(catalog.readKnownOrdinaryLoopTaskIdentity('task', process.argv[1], file=>require('fs').readFileSync(file,'utf8'))));`;
  fs.writeFileSync(lock, original);
  assert.equal((await execute(process.execPath, ["-e", read, file], { env })).stdout, "original");
  fs.writeFileSync(path.join(directory, "catalog.json"), JSON.stringify({ version: 1, ready: false, roots: [], owned: {}, files: {} }));
  fs.writeFileSync(lock, original);
  assert.equal((await execute(process.execPath, ["-e", read, file], { env })).stdout, "null");
});

test("在用锁、旧锁、异机标记和无法证明归属的锁保留原文件", (context) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "group-chat-lock-owner-"));
  context.after(() => { configureLoopTaskLockHost(undefined); fs.rmSync(fixture, { recursive: true, force: true }); });
  const lock = path.join(fixture, "transaction.lock");
  configureLoopTaskLockHost("fixture-machine");
  const fd = fs.openSync(lock, "wx");
  try { recordLoopTaskLockOwner(fd); } finally { fs.closeSync(fd); }
  const live = fs.readFileSync(lock, "utf8");
  const marker = JSON.parse(live);
  for (const bytes of [live, "legacy", "{}", JSON.stringify({ ...marker, pid: -1 }), JSON.stringify({ ...marker, host: "foreign", pid: 2147483647 })]) {
    fs.writeFileSync(lock, bytes);
    assert.equal(recoverExitedLoopTaskLock(lock), false);
    assert.equal(fs.readFileSync(lock, "utf8"), bytes);
  }
  fs.writeFileSync(lock, "");
  const legacyOwner = fs.openSync(lock, "r");
  try {
    assert.equal(recoverExitedLoopTaskLock(lock), false, "an open legacy empty lock is still in use");
    assert.equal(fs.readFileSync(lock, "utf8"), "");
  } finally { fs.closeSync(legacyOwner); }
});

test("macOS 句柄查询失败时保留旧版空事务锁", { skip: process.platform !== "darwin" }, (context) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "loop-identity-empty-lock-probe-error-"));
  context.after(() => { configureLoopTaskLockHost(undefined); fs.rmSync(fixture, { recursive: true, force: true }); });
  configureLoopTaskLockHost("fixture-machine");
  const lock = path.join(fixture, "transaction.lock");
  fs.writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
  const childProcess = require("node:child_process") as typeof import("node:child_process");
  const commands: string[] = [];
  const response = (stdout: string, status: number, error?: Error) => ({
    pid: process.pid, output: [], stdout, stderr: "", status, signal: null, ...(error ? { error } : {}),
  }) as never;
  context.mock.method(childProcess, "spawnSync", ((command: string) => {
    commands.push(command);
    if (command === "/bin/df") return response("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s1 100 1 99 1% /System/Volumes/Data\n", 0);
    if (command === "/sbin/mount") return response("/dev/disk3s1 on /System/Volumes/Data (apfs, local, journaled)\n", 0);
    if (command === "/usr/sbin/lsof") return response("", 1, Object.assign(new Error("handle probe unavailable"), { code: "ENOENT" }));
    return response("", 1, new Error(`unexpected process probe: ${command}`));
  }) as never);

  assert.equal(recoverExitedLoopTaskLock(lock), false);
  assert.deepEqual(commands, ["/bin/df", "/sbin/mount", "/usr/sbin/lsof"]);
  assert.equal(fs.readFileSync(lock, "utf8"), "");
  assert.deepEqual(fs.readdirSync(fixture), ["transaction.lock"]);
});

test("macOS 远程卷上的旧版空事务锁保持不动", { skip: process.platform !== "darwin" }, (context) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "loop-identity-empty-lock-remote-"));
  context.after(() => { configureLoopTaskLockHost(undefined); fs.rmSync(fixture, { recursive: true, force: true }); });
  configureLoopTaskLockHost("fixture-machine");
  const lock = path.join(fixture, "transaction.lock");
  fs.writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
  const childProcess = require("node:child_process") as typeof import("node:child_process");
  const commands: string[] = [];
  context.mock.method(childProcess, "spawnSync", ((command: string) => {
    commands.push(command);
    return ({ pid: process.pid, output: [], stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\nserver:/shared 100 1 99 1% /Volumes/shared\n", stderr: "", status: 0, signal: null }) as never;
  }) as never);

  assert.equal(recoverExitedLoopTaskLock(lock), false);
  assert.deepEqual(commands, ["/bin/df"]);
  assert.equal(fs.readFileSync(lock, "utf8"), "");
  assert.deepEqual(fs.readdirSync(fixture), ["transaction.lock"]);
});

test("仅在本机文件系统句柄检查通过后回收旧版空事务锁", { skip: !emptyLockRecoverySupported }, async (context) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "loop-identity-empty-lock-"));
  context.after(() => { configureLoopTaskLockHost(undefined); fs.rmSync(fixture, { recursive: true, force: true }); });
  configureLoopTaskLockHost("fixture-machine");
  const lock = path.join(fixture, "transaction.lock");
  fs.writeFileSync(lock, "", { flag: "wx", mode: 0o600 });

  const holder = spawn(process.execPath, ["-e", `
    const fs=require('node:fs');
    const fd=fs.openSync(process.argv[1], 'r');
    process.stdout.write('ready\\n');
    setInterval(()=>{}, 1000);
  `, lock], { stdio: ["ignore", "pipe", "pipe"] });
  let readyText = "";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("empty-lock holder did not start")), 5000);
    holder.stdout!.on("data", (chunk: Buffer) => {
      readyText += chunk.toString();
      if (readyText.includes("ready")) { clearTimeout(timer); resolve(); }
    });
    holder.once("error", (error) => { clearTimeout(timer); reject(error); });
    holder.once("exit", (code) => {
      if (!readyText.includes("ready")) { clearTimeout(timer); reject(new Error(`empty-lock holder exited before ready: ${code}`)); }
    });
  });
  context.after(async () => {
    if (holder.exitCode === null && holder.signalCode === null) {
      const exited = once(holder, "exit");
      holder.kill("SIGTERM");
      await exited;
    }
  });

  assert.equal(recoverExitedLoopTaskLock(lock), false, "a legacy process with the empty lock open must retain it");
  assert.equal(fs.readFileSync(lock, "utf8"), "");
  const exited = once(holder, "exit");
  holder.kill("SIGTERM");
  await exited;

  assert.equal(recoverExitedLoopTaskLock(lock), true, "the same lock is recoverable after the holder exits");
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(fs.readdirSync(fixture), []);
});

test("并发宿主竞争同一旧版空锁时仅一个宿主完成回收", { skip: !emptyLockRecoverySupported }, async (context) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "loop-identity-empty-lock-race-"));
  context.after(() => { configureLoopTaskLockHost(undefined); fs.rmSync(fixture, { recursive: true, force: true }); });
  const lock = path.join(fixture, "transaction.lock");
  fs.writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
  const env = { ...process.env };
  const script = `const recovery=require(${lockModule}); recovery.configureLoopTaskLockHost("fixture-machine");
    process.stdout.write(String(recovery.recoverExitedLoopTaskLock(process.argv[1])));`;
  const results = await Promise.all(Array.from({ length: 4 }, () => execute(process.execPath, ["-e", script, lock], { env, timeout: 10000 })));
  assert.equal(results.filter((result) => result.stdout === "true").length, 1);
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(fs.readdirSync(fixture), []);
});

test("执行权区分同号新进程与在用进程，旧格式和不完整启动身份仍保守处理", context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "loop-owner-pid-"));
  context.after(() => { configureLoopTaskLockHost(undefined); fs.rmSync(root, { recursive: true, force: true }); });
  configureLoopTaskLockHost("owner-fixture");
  const file = path.join(root, "fixture.owner");
  const descriptor = fs.openSync(file, "wx");
  try { recordLoopTaskLockOwner(descriptor, true); } finally { fs.closeSync(descriptor); }
  const owner = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(recoverExitedLoopTaskLock(file), false);
  for (const processStart of [undefined, null, "invalid"]) {
    fs.writeFileSync(file, JSON.stringify({ ...owner, processStart }));
    assert.equal(recoverExitedLoopTaskLock(file), false);
  }
  if (!owner.processStart) return context.skip("系统未提供可验证的进程启动身份");
  const prior = process.platform === "darwin" ? "darwin:Sun Jan  1 01:02:03 2023"
    : owner.processStart.replace(/:\d+$/u, ":1");
  fs.writeFileSync(file, JSON.stringify({ ...owner, processStart: prior }));
  assert.equal(recoverExitedLoopTaskLock(file), true);
  assert.equal(fs.existsSync(file), false);
});
