import * as assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { configureLoopTaskLockHost, recordLoopTaskLockOwner, recoverExitedLoopTaskLock } from "../../loopTaskIdentityLockRecovery";
import { createLoopPlusHostOwnership } from "../../loopPlusHostOwnership";

const execute = promisify(execFile);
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
  for (const bytes of [live, "", "legacy", "{}", JSON.stringify({ ...marker, pid: -1 }), JSON.stringify({ ...marker, host: "foreign", pid: 2147483647 })]) {
    fs.writeFileSync(lock, bytes);
    assert.equal(recoverExitedLoopTaskLock(lock), false);
    assert.equal(fs.readFileSync(lock, "utf8"), bytes);
  }
});
