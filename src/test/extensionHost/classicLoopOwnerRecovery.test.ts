import test = require("node:test");
import assert = require("node:assert/strict");
import childProcess = require("node:child_process");
import fs = require("node:fs");
import os = require("node:os");
import path = require("node:path");
import timers = require("node:timers/promises");
import { once } from "node:events";
import { configureLoopTaskLockHost } from "../../loopTaskIdentityLockRecovery";
import { createLoopPlusHostOwnership } from "../../loopPlusHostOwnership";
import type { LoopTaskRecord } from "../../loopTaskStore";
import { detachedMacExtensionHost, recoverLoopOwner } from "../../extensionHost/loopOwnerRecovery";

const task = { id: "classic", sessionId: "session", createdAt: Date.now() } as LoopTaskRecord;
const label = "sinitek-ai-vscode-cli-codex/session";

test("旧宿主退出后自动回收双标记，仍存活或被替换的标记不得抢占", async context => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "classic-owner-"));
  configureLoopTaskLockHost("fixture");
  const owners = createLoopPlusHostOwnership(root);
  const script = `
    require(${JSON.stringify(require.resolve("../../loopTaskIdentityLockRecovery"))}).configureLoopTaskLockHost("fixture");
    const owner = require(${JSON.stringify(require.resolve("../../loopPlusHostOwnership"))}).createLoopPlusHostOwnership(process.argv[1]);
    if (!owner.acquire("classic")) process.exit(1);
    process.stdout.write("ready");
    process.stdin.resume();
    process.stdin.once("data", () => process.exit(0));
  `;
  const child = childProcess.spawn(process.execPath, ["-e", script, root]);
  const exited = once(child, "exit");
  context.after(async () => {
    if (child.exitCode === null) child.stdin.end("end");
    await exited;
    configureLoopTaskLockHost(undefined);
    fs.rmSync(root, { recursive: true, force: true });
  });
  await once(child.stdout, "data");
  const original = owners.localClaim(task.id)!;
  assert.equal(original.pid, child.pid);
  assert.equal(owners.acquire(task.id), false);
  const legacy = path.join(root, fs.readdirSync(root).find(name => !name.startsWith("v2-"))!);
  const bytes = fs.readFileSync(legacy, "utf8");
  fs.writeFileSync(legacy, JSON.stringify({ ...JSON.parse(bytes), token: "a".repeat(32) }));
  assert.equal(original.isCurrent(), false);
  assert.equal(owners.localClaim(task.id), null);
  fs.writeFileSync(legacy, bytes);
  const pending = recoverLoopOwner(task, owners, () => true, label, async () => assert.fail("不应提示退出"));
  child.stdin.end("end");
  await exited;
  await pending;
  assert.equal(owners.owns(task.id), false);
  assert.deepEqual(fs.readdirSync(root), []);
  assert.equal(owners.acquire(task.id), true);
  owners.release(task.id);
});

test("无法确认执行权时保留原锁，过期请求不做探测", async () => {
  let attempts = 0;
  const owners = {
    hasForeignClaim: () => true, localClaim: () => null,
    acquire: () => { attempts++; return false; }, release: () => assert.fail("不得释放其他宿主"),
  };
  const run = (valid: boolean) => recoverLoopOwner(task, owners, () => valid, label, async () => assert.fail());
  await assert.rejects(run(false), /状态或执行权已变化/);
  assert.equal(attempts, 0);
  await assert.rejects(run(true), /无法核实/);
  assert.equal(attempts, 1);
});

test("旧宿主在读取执行权标记时已完成释放，无需再次点击", async () => {
  let occupied = true;
  await recoverLoopOwner(task, {
    hasForeignClaim: () => occupied,
    localClaim: () => { occupied = false; return null; },
    acquire: () => false,
    release: () => assert.fail(),
  }, () => true, label, async () => assert.fail());
});

for (const scenario of ["慢退出", "确认后核验时退出", "超时", "等待时停止", "等待时换主"] as const) {
  test(`macOS 请求退出后同一次续跑处理${scenario}`, { skip: process.platform !== "darwin" }, async context => {
    const original = process.execPath;
    context.after(() => { process.execPath = original; });
    process.execPath = "/test/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)";
    const pid = 123456;
    let now = 0;
    let confirmed = 0;
    let sentAt: number | undefined;
    let exited = false;
    let claims = 0;
    const elapsed = () => sentAt === undefined ? 0 : now - sentAt;
    context.mock.method(performance, "now", () => now);
    context.mock.method(timers, "setTimeout", async (ms: number) => {
      now += ms;
      assert.ok(now <= 40_000, "等待需要有上限");
      if (scenario === "慢退出" && elapsed() >= 25_000) exited = true;
    });
    context.mock.method(childProcess, "execFileSync", (command: string) => {
      if (scenario === "确认后核验时退出" && confirmed) {
        exited = true;
        throw new Error("进程已退出");
      }
      return command === "/bin/ps" ? `${process.getuid!()} 1 Sun Jan  1 01:02:03 2023 ${label}`
        : `p${pid}\nftxt\nn${process.execPath}\n`;
    });
    const kill = context.mock.method(process, "kill", (id: number, signal: string) => {
      assert.equal(id, pid);
      assert.equal(signal, "SIGTERM");
      sentAt = now;
      return true;
    });
    const pending = recoverLoopOwner(task, {
      hasForeignClaim: () => true,
      localClaim: () => ({ pid, isCurrent: () => scenario !== "等待时换主" || elapsed() < 6000 }),
      acquire: () => exited,
      release: () => { claims++; },
    }, () => scenario !== "等待时停止" || elapsed() < 6000, label, async () => { confirmed++; return true; });
    if (scenario === "超时") {
      await assert.rejects(pending, { reason: "owner_exit_timeout" });
      assert.equal(elapsed(), 30_000);
    } else if (scenario === "等待时停止" || scenario === "等待时换主") {
      await assert.rejects(pending, { reason: scenario === "等待时停止" ? "owner_task_changed" : "owner_changed" });
    } else {
      await pending;
    }
    assert.equal(confirmed, 1);
    assert.equal(kill.mock.callCount(), scenario === "确认后核验时退出" ? 0 : 1);
    assert.equal(claims, exited ? 1 : 0);
  });
}

test("macOS 仅允许用户确认后请求同会话的孤立扩展宿主退出，退出之前不得接管",
  { skip: process.platform !== "darwin" }, async context => {
    const original = process.execPath;
    context.after(() => { process.execPath = original; });
    process.execPath = "/test/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)";
    const pid = 123456;
    let parent = 1;
    let current = true;
    let released = false;
    let executable = process.execPath;
    const signals: string[] = [];
    context.mock.method(process, "kill", (id: number, signal: string) => {
      assert.equal(id, pid);
      signals.push(signal);
      released = true;
    });
    context.mock.method(childProcess, "execFileSync", (command: string, args: string[]) => command === "/bin/ps"
      ? `${process.getuid!()}  ${parent}  Sun Jan  1 01:02:03 2023   ${args.at(-1)?.endsWith("args=") ? label : label.slice(0, 16)}   `
      : `p${pid}\nftxt\nn${executable}\n`);
    assert.equal(detachedMacExtensionHost(pid, label, 1), null);
    assert.equal(detachedMacExtensionHost(pid, "other", task.createdAt), null);
    executable = "/different/plugin";
    assert.equal(detachedMacExtensionHost(pid, label, task.createdAt), null);
    executable = process.execPath;
    parent = 42;
    assert.equal(detachedMacExtensionHost(pid, label, task.createdAt), null);
    parent = 1;
    const owners = {
      hasForeignClaim: () => !released, localClaim: () => ({ pid, isCurrent: () => current }),
      acquire: () => false, release: () => assert.fail("不得释放其他宿主"),
    };
    const run = (confirm: () => boolean) => recoverLoopOwner(task, owners, () => true, label, async () => confirm());
    await assert.rejects(run(() => false), /取消/);
    await assert.rejects(run(() => { current = false; return true; }), /已变化/);
    current = true;
    await assert.rejects(run(() => { parent = 42; return true; }), /已变化/);
    assert.deepEqual(signals, []);
    parent = 1;
    await run(() => true);
    assert.deepEqual(signals, ["SIGTERM"]);
  });
