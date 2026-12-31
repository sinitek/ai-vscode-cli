import * as assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { test, type TestContext } from "node:test";
import { createLoopPeerCommunication, LOOP_PEER_CHANNEL_ENV, type LoopPeerResponse } from "../../loopPeerCommunication";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "loop-peer-helper-"));
  const service = createLoopPeerCommunication({ directory });
  t.after(async () => {
    await service.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const shared = { workspaceKey: "ws", taskId: "task", attemptId: "attempt", isCurrent: () => true };
  return {
    service,
    sender: await service.registerExecution({ ...shared, subtaskId: "sender" }),
    receiver: await service.registerExecution({ ...shared, subtaskId: "receiver" }),
  };
}

function run(input: string, channel?: string, args: string[] = []) {
  return new Promise<{ exit: number | null; response: LoopPeerResponse; stderr: string }>((resolve, reject) => {
    const helper = spawn(process.execPath, [require.resolve("../../loopPeerCommunicationHelper"), ...args], {
      env: { ...process.env, [LOOP_PEER_CHANNEL_ENV]: channel },
      timeout: 15_000,
    });
    let stdout = "";
    let stderr = "";
    helper.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
    helper.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
    helper.on("error", reject);
    helper.stdin.on("error", reject);
    helper.on("close", exit => {
      try {
        resolve({ exit, response: JSON.parse(stdout), stderr });
      } catch (error) {
        reject(error);
      }
    });
    helper.stdin.end(input);
  });
}

test("the packaged executable discovers peers, sends concurrently and reads/acknowledges paginated messages", async t => {
  const { service, sender, receiver } = await fixture(t);
  const list = await run('{"op":"list"}', undefined, ["--channel", sender.channel]);
  assert.deepEqual(list, {
    exit: 0, response: { ok: true, result: { op: "list", peers: [{ subtaskId: "receiver", title: "receiver" }] } }, stderr: "",
  });
  const progress = await run(JSON.stringify({ op: "progress", requestId: "status", text: "已完成接口对照" }), sender.channel);
  assert.ok(progress.exit === 0 && progress.response.ok && progress.response.result.op === "progress");
  assert.deepEqual(service.readProgress(sender.address), [{
    subtaskId: "sender", attemptId: "attempt", text: "已完成接口对照", updatedAt: progress.response.result.updatedAt,
  }]);
  const send = (index: number) => run(JSON.stringify({
    op: "question", to: "receiver", text: `消息 ${index}`, requestId: `message-${index}`,
  }), sender.channel);
  const commits = await Promise.all([send(0), send(0), ...Array.from({ length: 20 }, (_, index) => send(index + 1))]);
  assert.ok(commits.every(item => item.exit === 0 && item.stderr === ""));
  const receipts = commits.map(({ response }) => {
    assert.ok(response.ok && response.result.op === "question");
    return response.result;
  });
  assert.equal(receipts[0].messageId, receipts[1].messageId);
  assert.equal(receipts.filter(item => item.duplicate).length, 1);

  const peek = async () => {
    const result = await run('{"op":"inbox"}', receiver.channel);
    assert.ok(result.exit === 0 && result.response.ok && result.response.result.op === "inbox");
    return result.response.result;
  };
  const first = await peek();
  assert.equal(first.messages.length, 20);
  assert.equal(first.more, true);
  const ack = async (id: string) => assert.equal((await run(JSON.stringify({ op: "ack", throughMessageId: id }), receiver.channel)).exit, 0);
  await ack(first.messages[19].id);
  const last = await peek();
  assert.equal(last.messages.length, 1);
  assert.equal(last.more, false);
  assert.equal(new Set([...first.messages, ...last.messages].map(item => item.id)).size, 21);
  await ack(last.messages[0].id);
  assert.deepEqual(await peek(), { op: "inbox", messages: [], more: false });
});

test("the packaged executable rejects forged identities, control requests, invalid credentials and revoked access", async t => {
  const { service, sender } = await fixture(t);
  const check = async (input: string, channel: string | undefined, expectedCode: string, exit: number) => {
    const result = await run(input, channel);
    assert.equal(result.exit, exit);
    assert.equal(result.stderr, "");
    assert.ok(!result.response.ok);
    assert.equal(result.response.code, expectedCode);
  };
  await check('{"op":"inbox"}', undefined, "channel-unavailable", 2);
  await check('{"op":"list"}', sender.channel.replace(/[^.]$/, sender.channel.endsWith("a") ? "b" : "a"), "inactive-execution", 1);
  await check('{"op":"inbox","subtaskId":"receiver"}', sender.channel, "invalid-request", 1);
  await check('{"op":"dispatch","to":"receiver"}', sender.channel, "invalid-request", 1);
  await check('{', sender.channel, "invalid-request", 2);
  await check(JSON.stringify({ op: "progress", requestId: "long", text: "中".repeat(200) }), sender.channel, "invalid-request", 1);
  await check(JSON.stringify({ op: "progress", requestId: "huge", text: "a".repeat(35_000) }), sender.channel, "invalid-request", 2);
  sender.dispose();
  await check('{"op":"inbox"}', sender.channel, "inactive-execution", 1);
  await service.dispose();
  await check('{"op":"list"}', sender.channel, "channel-unavailable", 1);
});

test("server rechecks the authenticated execution after a delayed request body", async t => {
  const { sender, receiver } = await fixture(t);
  let captured = false;
  // Wait until the broker has accepted the headers, then revoke before sending the JSON.
  const request = JSON.stringify({ op: "question", to: "receiver", requestId: "late", text: "迟到的问题" });
  const [port, token] = sender.channel.split(".");
  const response = await new Promise<LoopPeerResponse>((resolve, reject) => {
    const client = http.request({
      host: "127.0.0.1", port, method: "POST", path: "/v1/peer",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Expect: "100-continue" },
    }, message => {
      let body = "";
      message.setEncoding("utf8").on("data", chunk => { body += chunk; });
      message.on("end", () => {
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    });
    client.on("error", reject);
    client.on("continue", () => {
      captured = true;
      sender.dispose();
      client.end(request);
    });
    client.flushHeaders();
  });
  assert.ok(captured && !response.ok && response.code === "inactive-execution");
  assert.deepEqual(receiver.execute({ op: "inbox" }), { ok: true, result: { op: "inbox", messages: [], more: false } });
});
