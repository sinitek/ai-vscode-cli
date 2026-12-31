import assert = require("node:assert/strict");
import test = require("node:test");
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { createLoopPeerCommunicationRuntime } from "../../extensionHost/loopPeerCommunicationRuntime";
import {
  LOOP_PEER_MCP_NAME, LOOP_PEER_MCP_TOOL,
  type LoopPeerMcpLaunch, type LoopPeerRequest, type LoopPeerResponse,
} from "../../loopPeerCommunication";
import { createLoopPlusScheduler } from "../../loopPlusScheduler";
import type { LoopTaskRecord } from "../../loopTaskStore";

function connectPeer(launch: LoopPeerMcpLaunch) {
  const config = launch.configure()[`mcp_servers.${LOOP_PEER_MCP_NAME}`] as {
    url: string; http_headers: Record<string, string>;
  };
  const call = (method: string, params?: object) => fetch(config.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...config.http_headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return {
    call,
    credential: config.http_headers.Authorization.slice("Bearer ".length),
    async advertise() {
      const response = await call("tools/list");
      assert.equal(response.status, 200);
      const body = await response.json() as { result: { tools: { name: string }[] } };
      assert.deepEqual(body.result.tools.map(tool => tool.name), [LOOP_PEER_MCP_TOOL]);
      assert.equal(launch.isDiscovered(), true);
      launch.setAvailable(true);
    },
    async exchange(request: LoopPeerRequest): Promise<LoopPeerResponse> {
      const response = await call("tools/call", { name: LOOP_PEER_MCP_TOOL, arguments: request });
      assert.equal(response.status, 200);
      const body = await response.json() as { result: { content: { text: string }[] } };
      return JSON.parse(body.result.content[0].text) as LoopPeerResponse;
    },
  };
}

for (const schedulingMode of ["classic", "event_driven"] as const) {
  test(`${schedulingMode} 通过 Codex MCP 和 Pi 执行端口收发并撤销旧执行`, { timeout: 20000 }, async t => {
    const scope = { workspaceKey: "test-workspace", taskId: "test-parent" };
    const members = ["left", "right"].map(id => ({ id, title: id, status: "running" as const,
      classicAttemptId: `${id}-1`, classicAttemptPhase: "running" as const,
      launchReservation: { attemptId: `${id}-1`, state: "claimed" as const } }));
    const scheduler = createLoopPlusScheduler({ maxConcurrency: 2 });
    scheduler.dispatch(members.map(member => ({ subtaskId: member.id, attemptId: member.classicAttemptId, writeFiles: [] })));
    const task: LoopTaskRecord = {
      id: scope.taskId, workspaceKey: scope.workspaceKey, cli: "codex", schedulingMode,
      taskStoreFile: "unused", rootPrompt: "", status: "running", communicationDir: "unused", mainCommunicationFile: "unused",
      createdAt: 1, updatedAt: 1, currentRound: 1, completionRoundSummaries: [], completionRequirementCoverage: [],
      subTasks: members, rounds: [], ...(schedulingMode === "event_driven" ? { loopPlus: scheduler.snapshot() } : {}),
    };
    const directory = mkdtempSync(path.join(tmpdir(), "loop-peer-mcp-"));
    const updates: Array<typeof scope> = [];
    const runtime = createLoopPeerCommunicationRuntime({
      directory, readTask: id => id === task.id ? task : null, workspaceKey: () => task.workspaceKey,
      refreshGroupChat: changed => updates.push(changed),
    });
    t.after(async () => { await runtime.dispose(); rmSync(directory, { recursive: true, force: true }); });
    const prepare = (member: typeof members[number], cli: "codex" | "pi" = "codex") => runtime.prepare({
      displayPrompt: "子任务", modelPrompt: "本轮执行", contextTags: [],
      taskRole: "subtask", loopTaskId: task.id, loopSubtaskId: member.id, loopAttemptId: member.classicAttemptId,
    }, { codexMcp: cli === "codex", piExtension: cli === "pi", nativeWake: true, isCurrent: () => true });
    const left = await prepare(members[0]);
    const right = await prepare(members[1], "pi");
    assert.ok(left?.mcp && right?.pi);
    assert.equal(left.input.displayPrompt, "子任务");
    assert.equal(left.input.modelPrompt, "本轮执行");
    const l = connectPeer(left.mcp);
    const r = right.pi.connect();
    await l.advertise();
    assert.equal(r.setAvailable(true), false);
    const early = await l.exchange({ op: "list" });
    assert.ok(!early.ok && early.code === "inactive-execution");
    left.markReady();
    right.markReady();
    assert.deepEqual(await l.exchange({ op: "list" }), { ok: true, result: { op: "list", peers: [] } });
    const disabled = await l.exchange({ op: "question", requestId: "disabled", to: "right", text: "工具未启用" });
    assert.ok(!disabled.ok && disabled.code === "peer-unavailable");
    assert.equal(r.setAvailable(true), true);
    let wakes = 0;
    right.input.onLoopPeerAppender?.(async (_text, canSend) => { assert.equal(canSend(), true); wakes++; });
    const progress = await l.exchange({ op: "progress", requestId: "progress", text: "接口已核对" });
    assert.ok(progress.ok);
    assert.equal(wakes, 0);
    assert.deepEqual(updates, [scope]);
    const question = await l.exchange({ op: "question", requestId: "ask", to: "right", text: "接口已就绪？" });
    assert.ok(question.ok && question.result.op === "question");
    const questionId = question.result.messageId;
    assert.equal(wakes, 1);
    const received = r.execute({ op: "inbox" });
    assert.ok(received.ok && received.result.op === "inbox" && received.result.messages[0]?.id === questionId);
    assert.ok((r.execute({ op: "reply", requestId: "answer", questionId, text: "已就绪" })).ok);
    assert.ok((r.execute({ op: "ack", throughMessageId: questionId })).ok);
    const state = runtime.readPeerCommunication(scope);
    assert.equal(state.progress[0]?.text, "接口已核对");
    assert.deepEqual(state.messages.map(message => message.kind), ["question", "reply"]);
    assert.equal(state.messages[1].questionId, questionId);
    assert.equal(JSON.stringify(state).includes(l.credential), false);

    const replaced = members[0];
    replaced.classicAttemptId = "left-2";
    replaced.launchReservation = { attemptId: replaced.classicAttemptId, state: "claimed" };
    if (schedulingMode === "event_driven") {
      const control = scheduler.applyControls([{
        subtaskId: replaced.id,
        action: "reprompt",
        replacement: { subtaskId: replaced.id, attemptId: replaced.classicAttemptId, writeFiles: [] },
      }]);
      assert.equal(control.ok, true);
      task.loopPlus = scheduler.snapshot();
    }
    assert.equal((await l.call("tools/list")).status, 403);
    const replacement = await prepare(replaced);
    assert.ok(replacement?.mcp);
    replacement.markReady();
    const latest = connectPeer(replacement.mcp);
    await latest.advertise();
    assert.deepEqual(await latest.exchange({ op: "inbox" }), { ok: true, result: { op: "inbox", messages: [], more: false } });
    const late = r.execute({ op: "reply", requestId: "late", questionId, text: "迟到答复" });
    assert.ok(!late.ok && late.code === "question-unavailable");
    replacement.dispose();
    assert.equal((await latest.call("tools/list")).status, 403);
    if (schedulingMode === "event_driven") {
      const finished = scheduler.finish({
        subtaskId: members[1].id, attemptId: members[1].classicAttemptId, outcome: "completed", detail: "已交付",
      });
      assert.equal(finished.applied, true);
      task.loopPlus = scheduler.snapshot();
    } else {
      task.subTasks[1].classicAttemptPhase = "finishing";
    }
    assert.equal(r.setAvailable(true), false);
    await runtime.dispose();
    await assert.rejects(l.call("tools/list"));
  });
}
