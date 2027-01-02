import assert = require("node:assert/strict");
import test = require("node:test");
import {
  LOOP_PEER_HOST,
  LOOP_PEER_MCP_NAME,
  LOOP_PEER_MCP_TOOL,
  type LoopPeerMcpLaunch,
} from "../../loopPeerCommunication";
import {
  appendKimiLoopPeerCapabilityPrompt,
  buildKimiLoopPeerMcpServers,
  KIMI_LOOP_PEER_STEERING_METHOD,
  readKimiSessionSteeringAccepted,
} from "../../interactive/kimiLoopPeer";

function launch(configured: unknown): LoopPeerMcpLaunch {
  return {
    configure: () => ({ [`mcp_servers.${LOOP_PEER_MCP_NAME}`]: configured }),
    isDiscovered: () => true,
    setAvailable: () => undefined,
  };
}

test("Kimi ACP receives only the current loop peer's authenticated HTTP MCP server", () => {
  const source = {
    url: `http://${LOOP_PEER_HOST}:43123/mcp`,
    http_headers: { Authorization: "Bearer synthetic-lease-token" },
    enabled_tools: [LOOP_PEER_MCP_TOOL],
  };
  assert.deepEqual(buildKimiLoopPeerMcpServers(launch(source)), [{
    type: "http",
    name: LOOP_PEER_MCP_NAME,
    url: source.url,
    headers: [{ name: "Authorization", value: "Bearer synthetic-lease-token" }],
  }]);
  assert.deepEqual(buildKimiLoopPeerMcpServers(undefined), []);
  assert.deepEqual(buildKimiLoopPeerMcpServers(launch({
    url: "https://example.invalid/mcp",
    http_headers: { Authorization: "Bearer synthetic-lease-token" },
  })), []);
  assert.deepEqual(buildKimiLoopPeerMcpServers(launch({
    url: `http://${LOOP_PEER_HOST}:43123/mcp`,
    http_headers: {},
  })), []);
});

test("Kimi peer instructions name the existing exchange tool and steering confirms active-turn injection only", () => {
  assert.match(appendKimiLoopPeerCapabilityPrompt("继续任务"), new RegExp(`mcp__${LOOP_PEER_MCP_NAME}__${LOOP_PEER_MCP_TOOL}`));
  assert.equal(KIMI_LOOP_PEER_STEERING_METHOD, "_session/steering");
  assert.equal(readKimiSessionSteeringAccepted({ outcome: { outcome: "injected" } }), true);
  assert.equal(readKimiSessionSteeringAccepted({ outcome: { outcome: "promptRequired" } }), false);
  assert.equal(readKimiSessionSteeringAccepted({ state: "queued" }), false);
});
