import assert = require("node:assert/strict");
import test = require("node:test");
import type { LoopPeerMcpLaunch } from "../../loopPeerCommunication";

const { createZcodeLoopPeerSessionOptions, hasZcodeLoopPeerToolPreview } = require("../../interactive/zcodeDelegationMcp") as typeof import("../../interactive/zcodeDelegationMcp");

function peerLaunch(configure: () => Record<string, unknown> = () => ({
  "mcp_servers.sinitek_loop_peer": {
    url: "http://127.0.0.1:43123/v1/peer/mcp",
    http_headers: { Authorization: "Bearer opaque-token" },
    enabled_tools: ["exchange"],
  },
})): LoopPeerMcpLaunch {
  return { configure, isDiscovered: () => true, setAvailable: () => {} };
}

test("ZCode translates the scoped Loop peer binding into one session-scoped HTTP MCP server", () => {
  assert.deepEqual(createZcodeLoopPeerSessionOptions(peerLaunch()), {
    mcpServers: [{
      name: "sinitek_loop_peer",
      type: "http",
      url: "http://127.0.0.1:43123/v1/peer/mcp",
      headers: [{ name: "Authorization", value: "Bearer opaque-token" }],
      isolation: "session",
      protocolVersion: "legacy",
      alwaysLoad: true,
    }],
  });
});

test("ZCode rejects a peer server outside the local host or without the exact tool", () => {
  assert.throws(() => createZcodeLoopPeerSessionOptions(peerLaunch(() => ({
    "mcp_servers.sinitek_loop_peer": {
      url: "https://example.invalid/peer",
      http_headers: { Authorization: "Bearer opaque-token" },
      enabled_tools: ["exchange"],
    },
  }))), /configuration is invalid/);
  assert.throws(() => createZcodeLoopPeerSessionOptions(peerLaunch(() => ({
    "mcp_servers.sinitek_loop_peer": {
      url: "http://127.0.0.1:43123/v1/peer/mcp",
      http_headers: { Authorization: "Bearer opaque-token" },
      enabled_tools: ["other"],
    },
  }))), /configuration is invalid/);
});

test("ZCode accepts only the current session, model, and discovered peer tool preview", () => {
  const preview = {
    composition: {
      phase: "draft-preview", sessionId: "sess_current",
      model: { providerId: "local", modelId: "echo" },
      categories: [{ id: "mcp_tool_schemas", items: [{ name: "mcp__sinitek_loop_peer__exchange" }] }],
    },
  };
  assert.equal(hasZcodeLoopPeerToolPreview(preview, "sess_current", "local/echo"), true);
  assert.equal(hasZcodeLoopPeerToolPreview(preview, "sess_other", "local/echo"), false);
  assert.equal(hasZcodeLoopPeerToolPreview(preview, "sess_current", "local/other"), false);
  assert.equal(hasZcodeLoopPeerToolPreview({ ...preview, composition: { ...preview.composition, phase: "active" } }, "sess_current", "local/echo"), false);
});
