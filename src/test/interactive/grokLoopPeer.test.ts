import assert = require("node:assert/strict");
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test = require("node:test");
import { createLoopPeerCommunication, type LoopPeerMcpLaunch } from "../../loopPeerCommunication";
import { buildGrokLoopPeerMcpServer, updateGrokLoopPeerAvailability } from "../../interactive/grokLoopPeer";

function peerLaunch(configured: unknown, isDiscovered: () => boolean = () => false) {
  const updates: boolean[] = [];
  const peer: LoopPeerMcpLaunch = {
    configure: () => configured as Record<string, unknown>,
    isDiscovered,
    setAvailable: value => updates.push(value),
  };
  return { peer, updates };
}

async function mcpRequest(server: { url: string; headers: { name: string; value: string }[] }, id: number, method: string, params?: unknown) {
  const response = await fetch(server.url, {
    method: "POST",
    headers: { "content-type": "application/json", ...Object.fromEntries(server.headers.map(header => [header.name, header.value])) },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }),
  });
  assert.equal(response.status, 200);
  return await response.json() as { result?: { tools?: { name: string }[]; content?: { text: string }[] } };
}

test("Grok loop peer adapter validates and maps the leased loopback HTTP MCP server", () => {
  const authorization = `Bearer ${"x".repeat(43)}`;
  const config = { "mcp_servers.sinitek_loop_peer": {
    url: "http://127.0.0.1:43123/v1/peer/mcp", http_headers: { Authorization: authorization },
  } };
  const configured = peerLaunch(config);
  assert.deepEqual(buildGrokLoopPeerMcpServer(configured.peer), {
    name: "sinitek_loop_peer", type: "http", url: "http://127.0.0.1:43123/v1/peer/mcp",
    headers: [{ name: "Authorization", value: authorization }],
  });
  assert.equal(buildGrokLoopPeerMcpServer(peerLaunch({}).peer), null);
  assert.equal(buildGrokLoopPeerMcpServer(peerLaunch({ "mcp_servers.sinitek_loop_peer": {
    url: "https://example.test/v1/peer/mcp", http_headers: { Authorization: authorization },
  } }).peer), null);
  assert.equal(buildGrokLoopPeerMcpServer(peerLaunch({ "mcp_servers.sinitek_loop_peer": {
    url: "http://127.0.0.1:43123/v1/peer/mcp", http_headers: { Authorization: "Bearer invalid" },
  } }).peer), null);
});

test("Grok session MCP discovery gates same-parent member exchange and inbox acknowledgement", async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "grok-loop-peer-"));
  context.after(async () => { await fs.rm(root, { recursive: true, force: true }); });
  const communication = createLoopPeerCommunication({ directory: path.join(root, "communications") });
  context.after(async () => { await communication.dispose(); });
  const scope = { workspaceKey: "workspace", taskId: "task" };
  const memberA = await communication.registerExecution({ ...scope, subtaskId: "member-a", attemptId: "attempt-a", isCurrent: () => true, isReady: () => true });
  const memberB = await communication.registerExecution({ ...scope, subtaskId: "member-b", attemptId: "attempt-b", isCurrent: () => true, isReady: () => true });
  context.after(() => { memberA.dispose(); memberB.dispose(); });
  const makeLaunch = (binding: typeof memberA): LoopPeerMcpLaunch => ({
    ...binding.mcp,
    setAvailable: () => undefined,
  });
  const grokA = buildGrokLoopPeerMcpServer(makeLaunch(memberA));
  const grokB = buildGrokLoopPeerMcpServer(makeLaunch(memberB));
  assert.ok(grokA && grokB);

  await mcpRequest(grokA, 1, "initialize", { protocolVersion: "2025-03-26" });
  const tools = await mcpRequest(grokA, 2, "tools/list");
  assert.deepEqual(tools.result?.tools?.map(tool => tool.name), ["exchange"]);
  assert.equal(updateGrokLoopPeerAvailability(makeLaunch(memberA), true), true);
  const listed = await mcpRequest(grokA, 3, "tools/call", {
    name: "exchange", arguments: { op: "list" },
  });
  const listResponse = JSON.parse(listed.result?.content?.[0]?.text ?? "null") as { result?: { peers?: { subtaskId: string }[] } };
  assert.deepEqual(listResponse.result?.peers?.map(peer => peer.subtaskId), ["member-b"]);

  await mcpRequest(grokB, 1, "initialize", { protocolVersion: "2025-03-26" });
  await mcpRequest(grokB, 2, "tools/list");
  assert.equal(updateGrokLoopPeerAvailability(makeLaunch(memberB), true), true);
  const sent = await mcpRequest(grokA, 4, "tools/call", {
    name: "exchange", arguments: { op: "question", to: "member-b", requestId: "ask-grok-1", text: "请报告当前验证状态。" },
  });
  assert.equal(JSON.parse(sent.result?.content?.[0]?.text ?? "null").ok, true);
  const inbox = await mcpRequest(grokB, 3, "tools/call", { name: "exchange", arguments: { op: "inbox" } });
  const inboxResult = JSON.parse(inbox.result?.content?.[0]?.text ?? "null") as { result?: { messages?: { id: string; text: string }[] } };
  assert.equal(inboxResult.result?.messages?.[0]?.text, "请报告当前验证状态。");
  const lastMessageId = inboxResult.result?.messages?.[0]?.id;
  assert.ok(lastMessageId);
  const ack = await mcpRequest(grokB, 4, "tools/call", {
    name: "exchange", arguments: { op: "ack", throughMessageId: lastMessageId },
  });
  assert.equal(JSON.parse(ack.result?.content?.[0]?.text ?? "null").ok, true);
  const emptyInbox = await mcpRequest(grokB, 5, "tools/call", { name: "exchange", arguments: { op: "inbox" } });
  assert.deepEqual(JSON.parse(emptyInbox.result?.content?.[0]?.text ?? "null").result?.messages, []);
});
