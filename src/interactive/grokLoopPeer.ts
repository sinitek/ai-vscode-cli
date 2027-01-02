import {
  LOOP_PEER_HOST,
  LOOP_PEER_MCP_NAME,
  type LoopPeerMcpLaunch,
} from "../loopPeerCommunication";

const GROK_LOOP_PEER_MCP_ROUTE = "/v1/peer/mcp";

export type GrokAcpMcpServer = {
  name: string;
  type: "http";
  url: string;
  headers: { name: string; value: string }[];
};

/** Convert the trusted loopback configuration into ACP's per-session HTTP server shape. */
export function buildGrokLoopPeerMcpServer(peer: LoopPeerMcpLaunch): GrokAcpMcpServer | null {
  let configured: unknown;
  try {
    configured = peer.configure()[`mcp_servers.${LOOP_PEER_MCP_NAME}`];
  } catch {
    return null;
  }
  if (!configured || typeof configured !== "object" || Array.isArray(configured)) return null;
  const server = configured as { url?: unknown; http_headers?: unknown };
  if (typeof server.url !== "string" || !server.http_headers || typeof server.http_headers !== "object"
    || Array.isArray(server.http_headers)) return null;
  const headers = server.http_headers as Record<string, unknown>;
  const authorization = headers.Authorization;
  if (typeof authorization !== "string" || !/^Bearer [\w-]{43}$/u.test(authorization)) return null;
  let endpoint: URL;
  try {
    endpoint = new URL(server.url);
  } catch {
    return null;
  }
  if (endpoint.protocol !== "http:" || endpoint.hostname !== LOOP_PEER_HOST || !/^\d+$/u.test(endpoint.port)
    || endpoint.pathname !== GROK_LOOP_PEER_MCP_ROUTE || endpoint.search || endpoint.hash || endpoint.username || endpoint.password) {
    return null;
  }
  return {
    name: LOOP_PEER_MCP_NAME,
    type: "http",
    url: endpoint.toString(),
    headers: [{ name: "Authorization", value: authorization }],
  };
}

export function updateGrokLoopPeerAvailability(peer: LoopPeerMcpLaunch | undefined, available: boolean): boolean {
  const confirmed = Boolean(peer && available && peer.isDiscovered());
  peer?.setAvailable(confirmed);
  return confirmed;
}
