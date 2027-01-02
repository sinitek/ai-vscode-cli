import test = require("node:test");
import assert = require("node:assert/strict");
import { mkdtempSync, rmSync } from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

import { createClaudeLoopPeerSession, type ClaudeLoopPeerLaunch } from "../../interactive/claudeLoopPeer";
import { createLoopPeerCommunication, type LoopPeerResponse } from "../../loopPeerCommunication";
import { ClaudeInteractiveRunner, type ClaudeStreamHandlers } from "../../interactive/claudeRunner";
import * as dynamicImportModule from "../../interactive/dynamicImport";

const { z } = require("zod/v4");
const mutableDynamicImportModule = dynamicImportModule as { dynamicImport: (specifier: string) => Promise<any> };

function createHarness() {
  let current = true;
  let wake: (() => void) | undefined;
  let unsubscribed = false;
  let wakeDeliveries = 0;
  const availability: boolean[] = [];
  const requests: unknown[] = [];
  const launch: ClaudeLoopPeerLaunch = {
    execute: request => {
      requests.push(request);
      return { ok: true, result: { op: "list", peers: [{ subtaskId: "peer-1", title: "成员一" }] } } as LoopPeerResponse;
    },
    isCurrent: () => current,
    setAvailable: available => availability.push(available),
    markInboxWakeDelivered: () => { wakeDeliveries += 1; },
    subscribeInboxWake: listener => {
      wake = listener;
      return () => { unsubscribed = true; };
    },
  };
  const tools: Array<{ name: string; inputSchema: Record<string, unknown>; handler: (request: unknown) => Promise<unknown> }> = [];
  const sdk = {
    tool: (name: string, _description: string, inputSchema: Record<string, unknown>, handler: (request: unknown) => Promise<unknown>) => {
      const tool = { name, inputSchema, handler };
      tools.push(tool);
      return tool;
    },
    createSdkMcpServer: (options: { name: string; tools: unknown[] }) => options,
  };
  const session = createClaudeLoopPeerSession(sdk as Parameters<typeof createClaudeLoopPeerSession>[0], z, launch);
  return {
    availability,
    launch,
    requests,
    session,
    tools,
    wakeDeliveries: () => wakeDeliveries,
    wake: () => wake?.(),
    setCurrent: (value: boolean) => { current = value; },
    isUnsubscribed: () => unsubscribed,
  };
}

test("creates the single SDK peer tool and forwards requests through the current lease", async () => {
  const harness = createHarness();
  assert.deepEqual(Object.keys(harness.session.mcpServers), ["sinitek_loop_peer"]);
  assert.equal(harness.tools.length, 1);
  assert.equal(harness.tools[0].name, "exchange");
  const request = { op: "list" };
  const result = await harness.tools[0].handler(request);
  assert.deepEqual(harness.requests, [request]);
  assert.deepEqual(result, { content: [{ type: "text", text: JSON.stringify({
    ok: true, result: { op: "list", peers: [{ subtaskId: "peer-1", title: "成员一" }] },
  }) }] });
});

test("checks SDK session tool discovery before marking the peer binding available", async () => {
  const harness = createHarness();
  const ready = harness.session.waitUntilReady();
  harness.session.observeSystemMessage({
    type: "system", subtype: "init", tools: ["mcp__sinitek_loop_peer__exchange"],
    mcp_servers: [{ name: "sinitek_loop_peer", status: "connected" }],
  });
  assert.equal(await ready, true);
  harness.session.observeSystemMessage({
    type: "system", subtype: "init", tools: ["mcp__sinitek_loop_peer__exchange"],
    mcp_servers: [{ name: "sinitek_loop_peer", status: "failed" }],
  });
  harness.session.observeSystemMessage({
    type: "system", subtype: "init", tools: [],
    mcp_servers: [{ name: "sinitek_loop_peer", status: "connected" }],
  });
  assert.deepEqual(harness.availability, [true, false, false]);
});

test("delivers an inbox wake through a current-turn hook and never acknowledges it", async () => {
  const harness = createHarness();
  harness.wake();
  const hook = harness.session.hooks.PostToolUse[0].hooks[0];
  const result = await hook();
  assert.equal(result.hookSpecificOutput?.hookEventName, "PostToolUse");
  assert.match(result.hookSpecificOutput?.additionalContext ?? "", /收到新的成员通信/u);
  assert.equal(harness.wakeDeliveries(), 1);
  assert.deepEqual(harness.requests, []);
  assert.deepEqual(await hook(), { continue: true });
});

test("fails closed for stale leases and releases the wake subscription", async () => {
  const harness = createHarness();
  harness.setCurrent(false);
  const result = await harness.tools[0].handler({ op: "list" }) as { content: Array<{ text: string }> };
  assert.match(result.content[0].text, /inactive-execution/u);
  assert.deepEqual(harness.requests, []);
  harness.session.dispose();
  assert.equal(harness.isUnsubscribed(), true);
  assert.deepEqual(harness.availability, [false]);
});

test("routes Claude SDK tool calls through a same-parent lease and confirms only processed inbox messages", async t => {
  const directory = mkdtempSync(path.join(tmpdir(), "claude-peer-"));
  let childCurrent = true;
  let wake: (() => void) | undefined;
  let wakeDelivered = 0;
  let available = false;
  let claudeBinding: Awaited<ReturnType<ReturnType<typeof createLoopPeerCommunication>["registerExecution"]>> | undefined;
  const service = createLoopPeerCommunication({
    directory,
    onMessage: event => {
      for (const recipient of event.recipients) {
        if (recipient.subtaskId === "claude-child") wake?.();
      }
    },
  });
  t.after(async () => {
    await service.dispose();
    rmSync(directory, { recursive: true, force: true });
  });
  const main = await service.registerExecution({
    workspaceKey: "workspace-1", taskId: "parent-1", subtaskId: "main", attemptId: "main-attempt",
    title: "主任务", isCurrent: () => true, isReady: () => true,
  });
  claudeBinding = await service.registerExecution({
    workspaceKey: "workspace-1", taskId: "parent-1", subtaskId: "claude-child", attemptId: "claude-attempt",
    title: "Claude 成员", isCurrent: () => childCurrent, isReady: () => available,
  });
  const launch: ClaudeLoopPeerLaunch = {
    execute: request => claudeBinding?.execute(request) ?? { ok: false, code: "inactive-execution", message: "inactive" },
    isCurrent: () => childCurrent,
    setAvailable: value => { available = value && childCurrent; },
    subscribeInboxWake: listener => { wake = listener; return () => { wake = undefined; }; },
    markInboxWakeDelivered: () => { wakeDelivered += 1; },
  };
  const session = createClaudeLoopPeerSession({
    tool: (name, description, schema, handler) => ({ name, description, schema, handler }),
    createSdkMcpServer: options => options,
  } as Parameters<typeof createClaudeLoopPeerSession>[0], z, launch);
  session.observeSystemMessage({
    type: "system", subtype: "init", tools: ["mcp__sinitek_loop_peer__exchange"],
    mcp_servers: [{ name: "sinitek_loop_peer", status: "connected" }],
  });
  assert.equal(await session.waitUntilReady(), true);
  const handler = (session.mcpServers.sinitek_loop_peer as { tools: Array<{ handler: (request: unknown) => Promise<{ content: Array<{ text: string }> }> }> }).tools[0].handler;
  const call = async (request: unknown) => JSON.parse((await handler(request)).content[0].text) as LoopPeerResponse;
  assert.deepEqual(await call({ op: "list" }), {
    ok: true, result: { op: "list", peers: [{ subtaskId: "main", title: "主任务" }] },
  });
  const question = main.execute({ op: "question", to: "claude-child", requestId: "question-1", text: "请确认共享接口。" });
  assert.equal(question.ok, true);
  const inbox = await call({ op: "inbox" });
  assert.equal(inbox.ok, true);
  if (!inbox.ok || inbox.result.op !== "inbox") throw new Error("Claude inbox result was unavailable");
  assert.equal(inbox.result.messages.length, 1);
  const wakeHook = session.hooks.PostToolUse[0].hooks[0];
  assert.match((await wakeHook()).hookSpecificOutput?.additionalContext ?? "", /收到新的成员通信/u);
  assert.equal(wakeDelivered, 1);
  assert.deepEqual(await call({ op: "ack", throughMessageId: inbox.result.messages[0].id }), {
    ok: true, result: { op: "ack", throughMessageId: inbox.result.messages[0].id },
  });
  assert.deepEqual(await call({ op: "inbox" }), { ok: true, result: { op: "inbox", messages: [], more: false } });
  childCurrent = false;
  assert.deepEqual(await call({ op: "list" }), {
    ok: false, code: "inactive-execution", message: "当前子任务执行已失效或尚未就绪。",
  });
  session.dispose();
  main.dispose();
  claudeBinding.dispose();
});

test("runner keeps profile permissions and waits for the exact SDK peer tool to connect", async t => {
  const originalDynamicImport = mutableDynamicImportModule.dynamicImport;
  let capturedOptions: Record<string, unknown> | undefined;
  let available = false;
  const launch: ClaudeLoopPeerLaunch = {
    execute: () => ({ ok: true, result: { op: "list", peers: [] } }),
    isCurrent: () => true,
    setAvailable: value => { available = value; },
    subscribeInboxWake: () => () => {},
    markInboxWakeDelivered: () => {},
  };
  const sdk = {
    tool: (name: string, description: string, inputSchema: Record<string, unknown>, handler: (request: unknown) => Promise<unknown>) => ({ name, description, inputSchema, handler }),
    createSdkMcpServer: (options: { name: string; tools: unknown[] }) => options,
    query: ({ options, prompt }: { options: Record<string, unknown>; prompt: AsyncIterable<unknown> }) => {
      capturedOptions = options;
      return (async function* stream() {
        yield {
          type: "system", subtype: "init", tools: ["mcp__sinitek_loop_peer__exchange"],
          mcp_servers: [{ name: "sinitek_loop_peer", status: "connected" }], session_id: "claude-peer-session",
        };
        for await (const _prompt of prompt) yield { type: "result", subtype: "success", is_error: false, session_id: "claude-peer-session" };
      })();
    },
  };
  mutableDynamicImportModule.dynamicImport = async (name: string) => name === "zod/v4" ? { z } : sdk;
  t.after(() => { mutableDynamicImportModule.dynamicImport = originalDynamicImport; });
  const runner = new ClaudeInteractiveRunner({
    command: "claude", args: [], thinkingMode: "medium", interactiveMode: "coding", sessionId: null, loopPeer: launch,
  });
  t.after(async () => { await runner.disposeAndWait(); });
  const handlers: ClaudeStreamHandlers = {
    onAssistantDelta: () => {}, onTrace: () => {}, onTaskListUpdate: () => {}, onSessionId: () => {},
  };
  await runner.runStreamed("member tool session", handlers);
  assert.equal(available, true);
  assert.equal(capturedOptions?.permissionMode, "bypassPermissions");
  assert.equal(capturedOptions?.allowDangerouslySkipPermissions, true);
  assert.deepEqual(capturedOptions?.settingSources, ["user", "project", "local"]);
  assert.ok((capturedOptions?.allowedTools as string[]).includes("mcp__sinitek_loop_peer__exchange"));
  assert.deepEqual(Object.keys(capturedOptions?.mcpServers as object), ["sinitek_loop_peer"]);
});

test("runner fails closed when the SDK session cannot discover the peer tool", async t => {
  const originalDynamicImport = mutableDynamicImportModule.dynamicImport;
  let availableCalls: boolean[] = [];
  const launch: ClaudeLoopPeerLaunch = {
    execute: () => ({ ok: true, result: { op: "list", peers: [] } }),
    isCurrent: () => true,
    setAvailable: value => { availableCalls.push(value); },
    subscribeInboxWake: () => () => {},
    markInboxWakeDelivered: () => {},
  };
  const sdk = {
    tool: (name: string, description: string, inputSchema: Record<string, unknown>, handler: (request: unknown) => Promise<unknown>) => ({ name, description, inputSchema, handler }),
    createSdkMcpServer: (options: { name: string; tools: unknown[] }) => options,
    query: ({ prompt }: { prompt: AsyncIterable<unknown> }) => (async function* stream() {
      yield {
        type: "system", subtype: "init", tools: [],
        mcp_servers: [{ name: "sinitek_loop_peer", status: "failed" }], session_id: "claude-peer-session",
      };
      for await (const _prompt of prompt) yield { type: "result", subtype: "success", is_error: false };
    })(),
  };
  mutableDynamicImportModule.dynamicImport = async (name: string) => name === "zod/v4" ? { z } : sdk;
  t.after(() => { mutableDynamicImportModule.dynamicImport = originalDynamicImport; });
  const runner = new ClaudeInteractiveRunner({
    command: "claude", args: [], thinkingMode: "medium", interactiveMode: "coding", sessionId: null, loopPeer: launch,
  });
  t.after(async () => { await runner.disposeAndWait(); });
  const handlers: ClaudeStreamHandlers = {
    onAssistantDelta: () => {}, onTrace: () => {}, onTaskListUpdate: () => {}, onSessionId: () => {},
  };
  await assert.rejects(runner.runStreamed("member tool session", handlers), /Claude 成员通信工具未在当前 SDK 会话中就绪/u);
  assert.deepEqual(availableCalls, [false]);
});
