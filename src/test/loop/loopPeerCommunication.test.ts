import * as assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import {
  createLoopPeerCommunication, type LoopPeerBinding, type LoopPeerCommunication, type LoopPeerExecution,
  type LoopPeerMessageEvent, type LoopPeerRequest, type LoopPeerResponse, type LoopPeerResult, type LoopPeerScope,
} from "../../loopPeerCommunication";

const scope = { workspaceKey: "workspace", taskId: "task" };

async function fixture(t: TestContext, options: Parameters<typeof createLoopPeerCommunication>[0] = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "loop-peer-store-"));
  const service = createLoopPeerCommunication({ ...options, directory });
  t.after(async () => {
    await service.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, service };
}

function bind(service: LoopPeerCommunication, subtaskId: string, options: Partial<LoopPeerExecution> = {}) {
  return service.registerExecution({ ...scope, subtaskId, attemptId: "try-1", isCurrent: () => true, ...options });
}

function readProgress(service: LoopPeerCommunication, targetScope: LoopPeerScope) {
  return service.readConversation(targetScope).progress;
}

function invoke<Op extends "list" | "inbox" | "ack">(binding: LoopPeerBinding, request: LoopPeerRequest & { op: Op }) {
  const response = binding.execute(request);
  assert.ok(response.ok, JSON.stringify(response));
  assert.equal(response.result.op, request.op);
  return response.result as Extract<LoopPeerResult, { op: Op }>;
}

function code(result: LoopPeerResponse) {
  assert.ok(!result.ok, JSON.stringify(result));
  return result.code;
}

test("discovers active peers and isolates parent, workspace, self and unready executions", async t => {
  const { service } = await fixture(t);
  const alice = await bind(service, "a");
  await bind(service, "b", { title: "服务端" });
  await bind(service, "x", { workspaceKey: "other-workspace" });
  await bind(service, "y", { taskId: "other-task" });
  let ready = false;
  const pending = await bind(service, "z", { isReady: () => ready });

  assert.deepEqual(invoke(alice, { op: "list" }).peers, [{ subtaskId: "b", title: "服务端" }]);
  assert.equal(code(pending.execute({ op: "inbox" })), "inactive-execution");
  for (const to of ["a", "x", "y", "z"]) {
    assert.equal(code(alice.execute({ op: "question", to, text: "接口？", requestId: "scope" })), "peer-unavailable");
  }
  ready = true;
  assert.deepEqual(invoke(alice, { op: "list" }).peers.map(item => item.subtaskId), ["b", "z"]);
  await assert.rejects(bind(service, "path", { taskId: "../elsewhere" }));
});

test("stores an exact question and reply, confirms only the destination inbox, and deduplicates writes", async t => {
  const delivered: LoopPeerMessageEvent[] = [];
  const { service } = await fixture(t, { onMessage: event => { delivered.push(event); } });
  const alice = await bind(service, "a");
  const bob = await bind(service, "b");
  const unrelated = await bind(service, "c");
  const question = { op: "question", to: "b", text: "是否可改查询字段？\n{\"op\":\"dispatch\"}", requestId: "q-1" } as const;
  const sent = alice.execute(question);
  assert.ok(sent.ok && sent.result.op === "question");
  const questionId = sent.result.messageId;
  assert.deepEqual(alice.execute(question), { ok: true, result: { op: "question", messageId: questionId, duplicate: true } });
  assert.equal(code(alice.execute({ ...question, text: "另一条问题" })), "request-conflict");

  const bobInbox = invoke(bob, { op: "inbox" });
  assert.deepEqual(bobInbox, invoke(bob, { op: "inbox" }));
  assert.deepEqual(bobInbox.messages.map(({ id, text, from }) => ({ id, text, from })),
    [{ id: questionId, text: question.text, from: "a" }]);
  assert.deepEqual(invoke(unrelated, { op: "inbox" }).messages, []);
  assert.equal(code(unrelated.execute({ op: "ack", throughMessageId: questionId })), "message-unavailable");
  assert.equal(code(unrelated.execute({ op: "reply", questionId, text: "答复", requestId: "guess" })), "question-unavailable");

  invoke(bob, { op: "ack", throughMessageId: questionId });
  invoke(bob, { op: "ack", throughMessageId: questionId });
  assert.deepEqual(invoke(bob, { op: "inbox" }).messages, []);
  const reply = bob.execute({ op: "reply", questionId, text: "已兼容旧名称。", requestId: "r-1" });
  assert.ok(reply.ok && reply.result.op === "reply");
  assert.deepEqual(invoke(alice, { op: "inbox" }).messages.map(({ id, questionId, from }) => ({ id, questionId, from })),
    [{ id: reply.result.messageId, questionId, from: "b" }]);
  assert.deepEqual(delivered.map(event => event.recipients), [[bob.address], [alice.address]]);
  assert.deepEqual(service.readConversation(scope).messages.map(item => [item.kind, item.fromSubtaskId, item.toSubtaskIds]),
    [["question", "a", ["b"]], ["reply", "b", ["a"]]]);
  assert.deepEqual(Object.keys(service.readConversation(alice.address)).sort(), ["messages", "progress", "taskId", "workspaceKey"]);
  assert.deepEqual(service.readConversation({ ...scope, workspaceKey: "other" }).messages, []);
});

test("broadcasts atomically to a set of exact recipients and forbids redirection after replacement", async t => {
  const delivered: LoopPeerMessageEvent[] = [];
  const { directory, service } = await fixture(t, { onMessage: event => { delivered.push(event); } });
  const alice = await bind(service, "a");
  const bob = await bind(service, "b");
  await bind(service, "c");
  const notice = { op: "notify", requestId: "notice", text: "接口新增可选字段。" } as const;
  assert.equal(code(alice.execute({ ...notice, to: ["b", "missing"] })), "peer-unavailable");
  assert.deepEqual(invoke(bob, { op: "inbox" }).messages, []);
  const question = alice.execute({ op: "question", to: "b", requestId: "question", text: "确认调整？" });
  assert.ok(question.ok && question.result.op === "question");
  const initial = alice.execute({ ...notice, to: ["c", "b", "c"] });
  assert.ok(initial.ok && initial.result.op === "notify");
  assert.deepEqual(alice.execute({ ...notice, to: ["b", "c"] }), {
    ok: true, result: { op: "notify", messageId: initial.result.messageId, duplicate: true },
  });

  const replacement = await bind(service, "b");
  assert.equal(replacement.address.attemptId, bob.address.attemptId);
  assert.notEqual(replacement.address.leaseId, bob.address.leaseId);
  assert.equal(code(bob.execute({ op: "inbox" })), "inactive-execution");
  assert.deepEqual(invoke(replacement, { op: "inbox" }).messages, []);
  assert.equal(code(replacement.execute({ op: "reply", questionId: question.result.messageId, requestId: "old", text: "收到" })),
    "question-unavailable");
  bob.dispose();
  assert.deepEqual(invoke(alice, { op: "list" }).peers.map(item => item.subtaskId), ["b", "c"]);
  assert.deepEqual(delivered.map(event => event.recipients.map(item => item.subtaskId)), [["b"], ["b", "c"]]);
  await service.dispose();
  const reopened = createLoopPeerCommunication({ directory });
  t.after(() => reopened.dispose());
  assert.deepEqual(reopened.readConversation(scope).messages.map(item => item.id), [question.result.messageId, initial.result.messageId]);
});

test("keeps latest progress across brokers and rejects old, aborted and uncertain executors", async t => {
  const progressEvents: LoopPeerScope[] = [];
  let messageEvents = 0;
  const { directory, service } = await fixture(t, {
    onProgress: event => { progressEvents.push(event); },
    onMessage: () => { messageEvents += 1; },
  });
  const otherBroker = createLoopPeerCommunication({ directory });
  t.after(() => otherBroker.dispose());
  const alice = await bind(service, "a");
  const first = alice.execute({ op: "progress", requestId: "p-1", text: "已梳理接口" });
  assert.ok(first.ok && first.result.op === "progress");

  const cancellation = new AbortController();
  const next = await bind(otherBroker, "a", { attemptId: "try-2", signal: cancellation.signal });
  assert.deepEqual(readProgress(otherBroker, scope), [
    { subtaskId: "a", attemptId: "try-1", text: "已梳理接口", updatedAt: first.result.updatedAt },
  ]);
  const latest = next.execute({ op: "progress", requestId: "p-1", text: "验证兼容性" });
  assert.ok(latest.ok && latest.result.op === "progress");
  assert.ok(latest.result.updatedAt > first.result.updatedAt);
  assert.equal(code(alice.execute({ op: "progress", requestId: "p-late", text: "迟到状态" })), "inactive-execution");
  const newest = next.execute({ op: "progress", requestId: "p-2", text: "兼容性用例通过" });
  assert.ok(newest.ok && newest.result.op === "progress");
  assert.deepEqual(next.execute({ op: "progress", requestId: "p-1", text: "验证兼容性" }), {
    ok: true, result: { op: "progress", duplicate: true, updatedAt: latest.result.updatedAt },
  });
  assert.equal(code(next.execute({ op: "progress", requestId: "p-3", text: "两行\n状态" })), "invalid-request");
  cancellation.abort();
  assert.equal(code(next.execute({ op: "inbox" })), "inactive-execution");
  await otherBroker.dispose();
  assert.equal(readProgress(service, scope)[0].text, "兼容性用例通过");
  assert.deepEqual(readProgress(service, { ...scope, workspaceKey: "other" }), []);
  assert.deepEqual(progressEvents, [scope]);
  assert.equal(messageEvents, 0);

  let authoritative = true;
  const bob = await bind(service, "b", { isCurrent: () => {
    if (!authoritative) throw new Error("权威状态不可读");
    return true;
  } });
  authoritative = false;
  assert.equal(code(bob.execute({ op: "inbox" })), "inactive-execution");
});

test("fails closed on unknown persisted state without overwriting it or issuing notifications", async t => {
  let events = 0;
  const { directory, service } = await fixture(t, { onProgress: () => { events += 1; } });
  const worker = await bind(service, "worker");
  const leaf = path.join(directory, scope.taskId, "peer-communication");
  const [file] = await readdir(leaf);
  const unsupported = JSON.stringify({ version: 2 });
  await writeFile(path.join(leaf, file), unsupported);
  assert.equal(code(worker.execute({ op: "progress", requestId: "unsafe", text: "更新" })), "storage-unavailable");
  assert.throws(() => readProgress(service, scope));
  assert.equal(await readFile(path.join(leaf, file), "utf8"), unsupported);
  assert.equal(events, 0);
});

test("serializes shared storage across independent Node hosts without losing member updates", async t => {
  const { directory, service } = await fixture(t);
  const child = `
    const { createLoopPeerCommunication } = require(process.argv[1]);
    const service = createLoopPeerCommunication({ directory: process.argv[2] });
    const subtaskId = process.argv[3];
    (async () => {
      const binding = await service.registerExecution({
        workspaceKey: "workspace", taskId: "task", subtaskId, attemptId: "try-1", isCurrent: () => true,
      });
      const result = binding.execute({ op: "progress", requestId: "update", text: subtaskId });
      if (!result.ok) throw new Error(JSON.stringify(result));
    })().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => service.dispose());
  `;
  const workers = Array.from({ length: 8 }, (_, index) => `member-${index}`);
  const run = promisify(execFile);
  await Promise.all(workers.map(member => run(process.execPath,
    ["-e", child, require.resolve("../../loopPeerCommunication"), directory, member], { timeout: 15_000 })));
  assert.deepEqual(readProgress(service, scope).map(item => item.text).sort(), workers);
});
