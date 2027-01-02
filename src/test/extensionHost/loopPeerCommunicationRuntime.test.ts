import assert = require("node:assert/strict");
import test = require("node:test");
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { Duplex, PassThrough } from "node:stream";
import {
  createLoopPeerCommunicationRuntime, createLoopPeerInboxWake, resolveLoopPeerExecution, resolveLoopPeerRuntimeCli,
} from "../../extensionHost/loopPeerCommunicationRuntime";
import {
  LOOP_PEER_MCP_NAME, LOOP_PEER_MCP_TOOL,
  type LoopPeerMcpLaunch, type LoopPeerRequest, type LoopPeerResponse,
} from "../../loopPeerCommunication";
import { createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { PromptRunInput } from "../../promptRunTypes";
import { connectPiLoopPeerHost, receivePiLoopPeerFrames } from "../../interactive/piLoopPeerPipe";

const taskId = "parent";
const workspaceKey = "workspace";
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

test("运行时只开放已验证的 native receiver adapter", () => {
  for (const cli of ["codex", "pi", "claude", "dsh", "grok", "kimi-code", "opencode", "zcode"] as const) {
    assert.equal(resolveLoopPeerRuntimeCli(cli), cli);
  }
});

test("Claude 原生工具仅在当前 lease 可用，提醒订阅随执行撤销", async t => {
  const directory = mkdtempSync(path.join(tmpdir(), "peer-tool-runtime-"));
  const task = classicTask();
  const runtime = createLoopPeerCommunicationRuntime({
    readTask: id => id === task.id ? task : null,
    workspaceKey: () => workspaceKey,
    refreshGroupChat: () => undefined,
    directory,
  });
  const controller = new AbortController();
  const launch = await runtime.prepare(input("target"), { cli: "claude", isCurrent: () => true, signal: controller.signal });
  assert.ok(launch?.tool);
  t.after(async () => { await runtime.dispose(); rmSync(directory, { recursive: true, force: true }); });

  const premature = launch.tool.execute({ op: "list" });
  assert.ok(!premature.ok && premature.code === "inactive-execution");
  let reminders = 0;
  const stopListening = launch.tool.subscribeInboxWake(() => { reminders++; });
  launch.tool.setAvailable(true);
  launch.markReady();
  assert.ok(launch.tool.execute({ op: "list" }).ok);
  stopListening();
  controller.abort();
  launch.tool.markInboxWakeDelivered();
  const revoked = launch.tool.execute({ op: "list" });
  assert.ok(!revoked.ok && revoked.code === "inactive-execution");
  assert.equal(reminders, 0);
});

function input(member: string, attemptId = `${member}-attempt`): PromptRunInput {
  return {
    taskRole: "subtask", loopTaskId: taskId, loopSubtaskId: member, loopAttemptId: attemptId,
    displayPrompt: "原执行标题", modelPrompt: "原执行指令", contextTags: [],
  };
}

function classicTask(): LoopTaskRecord {
  return {
    id: taskId, workspaceKey, cli: "codex", taskStoreFile: "unused", rootPrompt: "", status: "running",
    communicationDir: "unused", mainCommunicationFile: "unused", createdAt: 1, updatedAt: 1, currentRound: 1,
    completionRoundSummaries: [], completionRequirementCoverage: [],
    rounds: [], subTasks: ["sender", "target"].map(id => ({
      id, title: id, status: "running", classicAttemptId: `${id}-attempt`, classicAttemptPhase: "running",
    })),
  };
}

function client(launch: LoopPeerMcpLaunch) {
  const config = launch.configure()[`mcp_servers.${LOOP_PEER_MCP_NAME}`] as {
    url: string; http_headers: Record<string, string>;
  };
  return async (method: string, params?: unknown, authenticated = true) => {
    return fetch(config.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(authenticated ? config.http_headers : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  };
}

async function invoke(call: ReturnType<typeof client>, args: LoopPeerRequest): Promise<LoopPeerResponse> {
  const response = await call("tools/call", { name: LOOP_PEER_MCP_TOOL, arguments: args });
  assert.equal(response.status, 200);
  const body = await response.json() as { result: { content: { text: string }[] } };
  return JSON.parse(body.result.content[0].text) as LoopPeerResponse;
}

async function advertise(launch: LoopPeerMcpLaunch, call: ReturnType<typeof client>) {
  assert.equal(launch.isDiscovered(), false);
  assert.equal((await call("tools/list", {}, false)).status, 403);
  assert.equal(launch.isDiscovered(), false);
  const discovery = await call("tools/list");
  assert.equal(discovery.status, 200);
  const catalog = await discovery.json() as { result: { tools: { name: string; annotations: unknown }[] } };
  const tool = catalog.result.tools.find(item => item.name === LOOP_PEER_MCP_TOOL);
  assert.deepEqual(tool?.annotations, {
    readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false,
  });
  assert.equal(launch.isDiscovered(), true);
  launch.setAvailable(true);
}

test("宿主仅给同一工作区父任务下的当前执行代次绑定通信", () => {
  const task = classicTask();
  const child = input("target");
  assert.deepEqual(resolveLoopPeerExecution(task, workspaceKey, child), {
    taskId, workspaceKey, subtaskId: "target", attemptId: "target-attempt",
  });
  assert.equal(resolveLoopPeerExecution(task, "other-workspace", child), null);
  assert.equal(resolveLoopPeerExecution(task, workspaceKey, { ...child, taskRole: "main" }), null);
  assert.equal(resolveLoopPeerExecution(task, workspaceKey, { ...child, loopPlusReviewBinding: true }), null);
  assert.equal(resolveLoopPeerExecution(task, workspaceKey, { ...child, loopAttemptId: undefined }), null);
  assert.equal(resolveLoopPeerExecution(task, workspaceKey, input("target", "old-attempt")), null);
  assert.equal(resolveLoopPeerExecution({ ...task, status: "stopped", runtimeInterrupted: true }, workspaceKey, child), null);
  task.subTasks[1].classicAttemptPhase = "finishing";
  assert.equal(resolveLoopPeerExecution(task, workspaceKey, child), null);
});

test("Loop+ 须匹配开放执行和已认领的保留项", () => {
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 1 });
  const attemptId = "target-attempt";
  scheduler.dispatch([{ subtaskId: "target", attemptId, writeFiles: [] }]);
  const task = { ...classicTask(), schedulingMode: "event_driven" as const, loopPlus: scheduler.snapshot() };
  const child = input("target");
  task.subTasks[1].launchReservation = { attemptId, state: "waiting" };
  assert.equal(resolveLoopPeerExecution(task, workspaceKey, child), null);
  task.subTasks[1].launchReservation.state = "claimed";
  assert.ok(resolveLoopPeerExecution(task, workspaceKey, child));
  assert.equal(resolveLoopPeerExecution({ ...task, loopPlus: { ...scheduler.snapshot(), parentStopped: true } }, workspaceKey, child), null);
  assert.equal(resolveLoopPeerExecution(task, workspaceKey, input("target", "new-attempt")), null);
});

test("查收提醒等待运行通道、合并排队消息并拒绝迟到投递", async () => {
  let current = true;
  const wake = createLoopPeerInboxWake(() => current, "查收");
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  wake.notify("one");
  wake.notify("two");
  wake.setAppender(async (text, canSend) => {
    calls.push(text);
    await gate;
    assert.equal(canSend(), false);
  });
  await tick();
  wake.notify("one");
  wake.notify("three");
  current = false;
  release();
  await tick();
  wake.dispose();
  assert.deepEqual(calls, ["查收"]);
});

for (const mode of ["classic", "event_driven"] as const) {
  test(`${mode} 的 Codex 和 Pi 当前执行共用收件、去重、静默进度和撤销`, async t => {
    const directory = mkdtempSync(path.join(tmpdir(), "peer-pi-runtime-"));
    const task = classicTask();
    if (mode === "event_driven") {
      const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
      scheduler.dispatch(task.subTasks.map(member => ({
        subtaskId: member.id, attemptId: `${member.id}-attempt`, writeFiles: [],
      })));
      task.schedulingMode = mode;
      task.loopPlus = scheduler.snapshot();
    }
    const refreshes: unknown[] = [];
    const runtime = createLoopPeerCommunicationRuntime({
      readTask: id => id === task.id ? task : null, workspaceKey: () => workspaceKey,
      refreshGroupChat: scope => refreshes.push(scope), directory,
    });
    const controller = new AbortController();
    const codex = await runtime.prepare(input("sender"), { cli: "codex", nativeWake: true, isCurrent: () => true });
    const pi = await runtime.prepare(input("target"), {
      cli: "pi", nativeWake: true, isCurrent: () => true, signal: controller.signal,
    });
    assert.ok(codex && pi?.pi);
    const previousPiConnection = pi.pi.connect();
    const inbound = new PassThrough();
    const outbound = new PassThrough();
    const host = connectPiLoopPeerHost(Duplex.from({ readable: inbound, writable: outbound }), pi.pi);
    let id = 0;
    let receive: (value: unknown) => void;
    receivePiLoopPeerFrames(outbound, 1024 * 1024, ({ result }) => receive(result), () => undefined);
    function request<T>(method: string, fields: Record<string, unknown> = {}, sessionId = "pi-native"): Promise<T> {
      return new Promise(resolve => {
        receive = value => resolve(value as T);
        inbound.write(JSON.stringify({ id: ++id, method, sessionId, ...fields }) + "\n");
      });
    }
    const piCall = (args: LoopPeerRequest) => request<LoopPeerResponse>("exchange", { request: args });
    t.after(async () => {
      host.close();
      inbound.destroy();
      outbound.destroy();
      await runtime.dispose();
      rmSync(directory, { recursive: true, force: true });
    });
    const codexCall = client(codex.mcp);
    codex.markReady();
    await advertise(codex.mcp, codexCall);
    const codexWakes: string[] = [];
    const piWakes: string[] = [];
    codex.input.onLoopPeerAppender?.(async text => { codexWakes.push(text); });
    pi.input.onLoopPeerAppender?.(async text => { piWakes.push(text); });
    assert.equal(host.begin("pi-native", () => true), false);
    const empty = { ok: true, result: { op: "list", peers: [] } };
    assert.deepEqual(await invoke(codexCall, { op: "list" }), empty);
    assert.equal(await request("discover", { active: false }), false);
    assert.equal(host.begin("pi-native", () => true), false);
    assert.deepEqual(await invoke(codexCall, { op: "list" }), empty);
    assert.equal(await request("discover", { active: true }), true);
    assert.equal(host.begin("other-native-session", () => true), false);
    assert.equal(host.begin("pi-native", () => true), true);
    assert.equal(await request("availability", { active: true }), false, "需要准确 Tab 执行登记");
    pi.markReady();
    assert.equal(await request("availability", { active: true }, "other-native-session"), false);
    assert.deepEqual(await invoke(codexCall, { op: "list" }), empty);
    assert.equal(await request("availability", { active: true }), true);
    assert.equal(previousPiConnection.setAvailable(false), false);
    const stalePiCall = previousPiConnection.execute({ op: "list" });
    assert.ok(!stalePiCall.ok && stalePiCall.code === "inactive-execution");

    assert.deepEqual(await piCall({ op: "list" }), {
      ok: true, result: { op: "list", peers: [{ subtaskId: "sender", title: "sender" }] },
    });
    const progress = await piCall({ op: "progress", requestId: "progress", text: "已确认字段" });
    assert.ok(progress.ok && progress.result.op === "progress");
    assert.deepEqual(refreshes, [{ workspaceKey, taskId }]);
    assert.deepEqual([codexWakes.length, piWakes.length], [0, 0]);

    const question = { op: "question", to: "target", requestId: "question", text: "何时可用？" } as const;
    const asked = await invoke(codexCall, question);
    assert.ok(asked.ok && asked.result.op === "question");
    const duplicate = await invoke(codexCall, question);
    assert.ok(duplicate.ok && duplicate.result.op === "question" && duplicate.result.duplicate);
    const piInbox = await piCall({ op: "inbox" });
    assert.ok(piInbox.ok && piInbox.result.op === "inbox");
    assert.deepEqual(piInbox.result.messages.map(message => message.id), [asked.result.messageId]);
    const reply = await piCall({ op: "reply", questionId: asked.result.messageId, requestId: "reply", text: "已可用" });
    assert.ok(reply.ok && reply.result.op === "reply");
    const ack = await piCall({ op: "ack", throughMessageId: asked.result.messageId });
    assert.ok(ack.ok && ack.result.op === "ack");
    const notice = await piCall({ op: "notify", to: ["sender"], requestId: "notice", text: "字段已更新" });
    assert.ok(notice.ok && notice.result.op === "notify");
    const codexInbox = await invoke(codexCall, { op: "inbox" });
    assert.ok(codexInbox.ok && codexInbox.result.op === "inbox");
    assert.deepEqual(codexInbox.result.messages.map(message => message.kind), ["reply", "notify"]);
    assert.deepEqual([codexWakes.length, piWakes.length], [2, 1]);

    assert.equal(await request("availability", { active: false }), false);
    assert.deepEqual(await invoke(codexCall, { op: "list" }), empty);
    assert.equal(await request("availability", { active: true }), true);
    controller.abort();
    const late = await piCall({ op: "progress", requestId: "late", text: "不应提交" });
    assert.ok(!late.ok && late.code === "inactive-execution");
    assert.deepEqual(await invoke(codexCall, { op: "list" }), empty);
    assert.equal(runtime.readPeerCommunication({ workspaceKey, taskId }).progress[0]?.text, "已确认字段");
  });
}

test("宿主 MCP 按代次交换提问、回复和变更，业务进度只刷新群聊", async t => {
  const directory = mkdtempSync(path.join(tmpdir(), "peer-runtime-"));
  const task = classicTask();
  let currentWorkspace = workspaceKey;
  const refreshes: unknown[] = [];
  const runtime = createLoopPeerCommunicationRuntime({
    readTask: id => id === task.id ? task : null,
    workspaceKey: () => currentWorkspace,
    refreshGroupChat: scope => refreshes.push(scope),
    directory,
  });
  t.after(async () => { await runtime.dispose(); rmSync(directory, { recursive: true, force: true }); });

  const dsh = await runtime.prepare(input("sender"), { cli: "dsh", isCurrent: () => true });
  assert.ok(dsh);
  dsh.dispose();
  const sender = await runtime.prepare(input("sender"), { cli: "codex", nativeWake: false, isCurrent: () => true });
  const controller = new AbortController();
  const target = await runtime.prepare(input("target"), {
    cli: "codex", nativeWake: true, isCurrent: () => true, signal: controller.signal,
  });
  assert.ok(sender && target);
  assert.equal(target.input.displayPrompt, "原执行标题");
  assert.equal(target.input.modelPrompt, "原执行指令");
  const senderCall = client(sender.mcp);
  const targetCall = client(target.mcp);
  await advertise(sender.mcp, senderCall);
  await advertise(target.mcp, targetCall);
  assert.equal(sender.input.onLoopPeerAppender, undefined);
  const wakes: string[] = [];
  target.input.onLoopPeerAppender?.(async (text, canSend) => { assert.equal(canSend(), true); wakes.push(text); });
  sender.markReady();
  const question = { op: "question", to: "target", requestId: "question-1", text: "接口何时可用？" } as const;
  const unavailable = await invoke(senderCall, question);
  assert.ok(!unavailable.ok && unavailable.code === "peer-unavailable");
  target.markReady();

  const progress = await invoke(senderCall, { op: "progress", requestId: "progress-1", text: "已确认接口" });
  assert.ok(progress.ok && progress.result.op === "progress");
  assert.deepEqual(refreshes, [{ workspaceKey, taskId }]);
  assert.deepEqual(wakes, []);
  assert.equal(runtime.readPeerCommunication({ workspaceKey, taskId }).progress[0]?.text, "已确认接口");

  const accepted = await invoke(senderCall, question);
  assert.ok(accepted.ok && accepted.result.op === "question");
  const questionId = accepted.result.messageId;
  const duplicate = await invoke(senderCall, question);
  assert.ok(duplicate.ok && duplicate.result.op === "question" && duplicate.result.duplicate);
  assert.equal(wakes.length, 1);
  const targetInbox = await invoke(targetCall, { op: "inbox" });
  assert.ok(targetInbox.ok && targetInbox.result.op === "inbox");
  assert.equal(targetInbox.result.messages[0]?.id, questionId);
  assert.equal(targetInbox.result.messages[0]?.text, question.text);
  const reply = await invoke(targetCall, { op: "reply", requestId: "reply-1", questionId, text: "接口已可用" });
  assert.ok(reply.ok && reply.result.op === "reply");
  const senderInbox = await invoke(senderCall, { op: "inbox" });
  assert.ok(senderInbox.ok && senderInbox.result.op === "inbox");
  assert.equal(senderInbox.result.messages[0]?.text, "接口已可用");
  const notice = await invoke(senderCall, { op: "notify", to: ["target"], requestId: "notice-1", text: "字段已更新" });
  assert.ok(notice.ok && notice.result.op === "notify");
  assert.equal(wakes.length, 2);
  const panelState = runtime.readPeerCommunication({ workspaceKey, taskId });
  assert.deepEqual(panelState.messages.map(message => message.kind), ["question", "reply", "notify"]);
  assert.deepEqual(panelState.messages[2]?.toSubtaskIds, ["target"]);

  controller.abort();
  assert.equal((await targetCall("tools/call", { name: LOOP_PEER_MCP_TOOL, arguments: { op: "inbox" } })).status, 403);
  const replacement = await runtime.prepare(input("target"), { cli: "codex", isCurrent: () => true });
  assert.ok(replacement);
  const replacementCall = client(replacement.mcp);
  await advertise(replacement.mcp, replacementCall);
  replacement.markReady();
  const resumed = await invoke(replacementCall, { op: "inbox" });
  assert.ok(resumed.ok && resumed.result.op === "inbox");
  assert.deepEqual(resumed.result.messages, []);
  currentWorkspace = "other-workspace";
  assert.equal((await replacementCall("tools/call", { name: LOOP_PEER_MCP_TOOL, arguments: { op: "inbox" } })).status, 403);
});
