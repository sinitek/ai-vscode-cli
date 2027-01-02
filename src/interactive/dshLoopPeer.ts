import {
  LOOP_PEER_MCP_NAME,
  type LoopPeerMcpLaunch,
} from "../loopPeerCommunication";

export type DshLoopPeerMcpServer = {
  type: "http";
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
};

export function buildDshLoopPeerMcpServer(
  launch: LoopPeerMcpLaunch,
): DshLoopPeerMcpServer | null {
  const config = launch.configure();
  const server = asRecord(config[`mcp_servers.${LOOP_PEER_MCP_NAME}`]);
  const headers = asRecord(server?.http_headers);
  const url = typeof server?.url === "string" ? server.url : null;
  const authorization = headers?.Authorization;
  if (!url || typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    return null;
  }
  try {
    const endpoint = new URL(url);
    if (endpoint.protocol !== "http:" || endpoint.hostname !== "127.0.0.1") {
      return null;
    }
  } catch {
    return null;
  }
  return {
    type: "http",
    name: LOOP_PEER_MCP_NAME,
    url,
    headers: [{ name: "Authorization", value: authorization }],
  };
}

export function confirmDshLoopPeerAvailability(launch: LoopPeerMcpLaunch): boolean {
  const discovered = launch.isDiscovered();
  launch.setAvailable(discovered);
  return discovered;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}
