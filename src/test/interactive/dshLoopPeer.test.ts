import assert = require("node:assert/strict");
import test = require("node:test");
import {
  confirmDshLoopPeerAvailability,
  buildDshLoopPeerMcpServer,
} from "../../interactive/dshLoopPeer";
import type { LoopPeerMcpLaunch } from "../../loopPeerCommunication";

function createLaunch(config: Record<string, unknown>, discovered = true) {
  const calls: boolean[] = [];
  const launch: LoopPeerMcpLaunch = {
    configure: () => config,
    isDiscovered: () => discovered,
    setAvailable: available => calls.push(available),
  };
  return { launch, calls };
}

test("DSH ACP adapter translates the current loop peer HTTP launch into ACP headers", () => {
  const { launch } = createLaunch({
    "mcp_servers.sinitek_loop_peer": {
      url: "http://127.0.0.1:43121/v1/peer/mcp",
      http_headers: { Authorization: "Bearer fixture-token" },
      enabled_tools: ["exchange"],
    },
  });

  assert.deepEqual(buildDshLoopPeerMcpServer(launch), {
    type: "http",
    name: "sinitek_loop_peer",
    url: "http://127.0.0.1:43121/v1/peer/mcp",
    headers: [{ name: "Authorization", value: "Bearer fixture-token" }],
  });
});

test("DSH loop peer adapter fails closed for malformed or non-loopback endpoints", () => {
  const remote = createLaunch({
    "mcp_servers.sinitek_loop_peer": {
      url: "https://peer.example/v1/peer/mcp",
      http_headers: { Authorization: "Bearer fixture-token" },
    },
  });
  const missingAuth = createLaunch({
    "mcp_servers.sinitek_loop_peer": {
      url: "http://127.0.0.1:43121/v1/peer/mcp",
      http_headers: {},
    },
  });

  assert.equal(buildDshLoopPeerMcpServer(remote.launch), null);
  assert.equal(buildDshLoopPeerMcpServer(missingAuth.launch), null);
});

test("DSH availability is reported only after the MCP client confirmed tools/list", () => {
  const unavailable = createLaunch({}, false);
  const available = createLaunch({}, true);

  assert.equal(confirmDshLoopPeerAvailability(unavailable.launch), false);
  assert.deepEqual(unavailable.calls, [false]);
  assert.equal(confirmDshLoopPeerAvailability(available.launch), true);
  assert.deepEqual(available.calls, [true]);
});
