import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { CodexInteractiveRunner } = require("../../interactive/codexRunner") as typeof import("../../interactive/codexRunner");

const MOCK_APP_SERVER = `#!/usr/bin/env node
const readline = require("readline");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");

rl.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.method === "thread/start" || message.method === "thread/resume") {
    send({ jsonrpc: "2.0", id: message.id, result: { thread: { id: "parent-thread" } } });
    return;
  }
  if (message.method !== "turn/start") {
    return;
  }
  send({
    jsonrpc: "2.0",
    id: message.id,
    result: { turn: { id: "parent-turn", status: "inProgress", items: [] } },
  });
  setImmediate(() => {
    const replacement = JSON.stringify(message.params).includes("replace-final");
    send({
      jsonrpc: "2.0",
      method: "thread/started",
      params: { thread: { id: "child-thread" } },
    });
    send({
      jsonrpc: "2.0",
      method: "item/started",
      params: {
        threadId: "parent-thread",
        turnId: "parent-turn",
        startedAtMs: 1,
        item: {
          id: "collab-1",
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          status: "inProgress",
          senderThreadId: "parent-thread",
          receiverThreadIds: ["child-thread"],
          agentsStates: { "child-thread": { status: "running" } },
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "item/agentMessage/delta",
      params: {
        threadId: "child-thread",
        turnId: "child-turn",
        itemId: "child-message",
        delta: "child text",
      },
    });
    send({
      jsonrpc: "2.0",
      method: "item/completed",
      params: {
        threadId: "child-thread",
        turnId: "child-turn",
        item: { id: "child-message", type: "agentMessage", text: "child text" },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "turn/completed",
      params: {
        threadId: "child-thread",
        turn: { id: "child-turn", status: "completed", items: [] },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "item/agentMessage/delta",
      params: {
        threadId: "parent-thread",
        turnId: "parent-turn",
        itemId: "parent-message",
        delta: replacement ? "parent " : "parent final",
      },
    });
    send({
      jsonrpc: "2.0",
      method: "item/completed",
      params: {
        threadId: "parent-thread",
        turnId: "parent-turn",
        item: {
          id: "parent-message",
          type: "agentMessage",
          text: "parent final",
          phase: "final_answer",
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "turn/completed",
      params: {
        threadId: "parent-thread",
        turn: { id: "parent-turn", status: "completed", items: [] },
      },
    });
  });
});
`;

const MOCK_COMPACTION_APP_SERVER = `#!/usr/bin/env node
const readline = require("readline");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const keepAlive = setInterval(() => {}, 1000);
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");

rl.on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") {
    if (message.params?.capabilities?.requestAttestation !== false) {
      send({ jsonrpc: "2.0", id: message.id, error: { message: "missing requestAttestation capability" } });
      return;
    }
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    return;
  }
  if (message.method === "thread/resume") {
    send({ jsonrpc: "2.0", id: message.id, result: { thread: { id: message.params.threadId } } });
    return;
  }
  if (message.method === "thread/compact/start") {
    send({ jsonrpc: "2.0", id: message.id, result: {} });
    setImmediate(() => {
      send({
        jsonrpc: "2.0",
        method: "thread/compacted",
        params: { threadId: message.params.threadId },
      });
    });
  }
});

process.on("exit", () => clearInterval(keepAlive));
`;

test("Codex runner streams child bubbles without completing or replacing the parent thread", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-subagent-runner-"));
  const commandPath = path.join(tempDir, "mock-codex");
  fs.writeFileSync(commandPath, MOCK_APP_SERVER, "utf8");
  fs.chmodSync(commandPath, 0o755);

  const parentChunks: string[] = [];
  const parentFinalAnswerFlags: boolean[] = [];
  const threadIds: string[] = [];
  const subagentUpdates: Array<{ status: string; delta?: string }> = [];
  const completedTurns: Array<{ threadId: string; turnId: string; status: string }> = [];
  const runner = new CodexInteractiveRunner({
    command: commandPath,
    args: [],
    thinkingMode: "medium",
    interactiveMode: "coding",
    threadId: null,
  });

  try {
    await runner.runStreamed("test", {
      onAssistantDelta: (chunk, meta) => {
        parentChunks.push(chunk);
        parentFinalAnswerFlags.push(meta?.codexFinalAnswer === true);
      },
      onSubagentUpdate: (update) => subagentUpdates.push(update),
      onTrace: () => {},
      onTaskListUpdate: () => {},
      onThreadId: (threadId) => threadIds.push(threadId),
      onTurnCompleted: (completion) => completedTurns.push(completion),
    });

    assert.equal(parentChunks.join(""), "parent final");
    assert.equal(parentFinalAnswerFlags.includes(true), true);
    assert.deepEqual(threadIds, ["parent-thread"]);
    assert.equal(runner.getThreadId(), "parent-thread");
    assert.deepEqual(completedTurns, [{ threadId: "parent-thread", turnId: "parent-turn", status: "completed" }]);
    assert.equal(
      subagentUpdates.filter((update) => update.delta).map((update) => update.delta).join(""),
      "child text",
    );
    assert.equal(subagentUpdates.some((update) => update.status === "completed"), true);
  } finally {
    runner.dispose();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Codex compact uses app-server compact protocol and accepts intentional SIGTERM shutdown", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-compact-runner-"));
  const commandPath = path.join(tempDir, "mock-codex");
  fs.writeFileSync(commandPath, MOCK_COMPACTION_APP_SERVER, "utf8");
  fs.chmodSync(commandPath, 0o755);

  const runner = new CodexInteractiveRunner({
    command: commandPath,
    args: [],
    thinkingMode: "medium",
    interactiveMode: "coding",
    threadId: "thread-before-compact",
  });

  try {
    const result = await runner.compactThread();

    assert.deepEqual(result, {
      compacted: true,
      threadId: "thread-before-compact",
    });
    assert.equal(runner.getThreadId(), "thread-before-compact");
  } finally {
    runner.dispose();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Codex runForText replaces a partial item delta with its complete final snapshot", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-run-for-text-"));
  const commandPath = path.join(tempDir, "mock-codex");
  fs.writeFileSync(commandPath, MOCK_APP_SERVER, "utf8");
  fs.chmodSync(commandPath, 0o755);
  const runner = new CodexInteractiveRunner({
    command: commandPath,
    args: [],
    thinkingMode: "medium",
    interactiveMode: "coding",
    threadId: null,
  });

  try {
    const result = await runner.runForText("replace-final");
    assert.equal(result.text, "parent final");
  } finally {
    runner.dispose();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
