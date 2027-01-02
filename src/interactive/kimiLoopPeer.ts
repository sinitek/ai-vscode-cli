import {
  LOOP_PEER_HOST,
  LOOP_PEER_MCP_NAME,
  LOOP_PEER_MCP_TOOL,
  type LoopPeerMcpLaunch,
} from "../loopPeerCommunication";
import { appendLoopPeerCapabilityPrompt } from "../loopPromptBuilders";

export const KIMI_LOOP_PEER_STEERING_METHOD = "_session/steering";

export type KimiAcpMcpServer = {
  type: "http";
  name: string;
  url: string;
  headers: { name: string; value: string }[];
};

export function buildKimiLoopPeerMcpServers(
  peer: LoopPeerMcpLaunch | undefined,
): KimiAcpMcpServer[] {
  if (!peer) return [];
  const configured = peer.configure()[`mcp_servers.${LOOP_PEER_MCP_NAME}`];
  if (!isRecord(configured) || typeof configured.url !== "string") return [];

  let endpoint: URL;
  try {
    endpoint = new URL(configured.url);
  } catch {
    return [];
  }
  if (endpoint.protocol !== "http:" || endpoint.hostname !== LOOP_PEER_HOST || !endpoint.port) return [];

  const rawHeaders = configured.http_headers;
  if (!isRecord(rawHeaders)) return [];
  const headers = Object.entries(rawHeaders).flatMap(([name, value]) =>
    typeof value === "string" && value.length > 0 ? [{ name, value }] : [],
  );
  if (!headers.some(({ name }) => name.toLowerCase() === "authorization")) return [];

  return [{ type: "http", name: LOOP_PEER_MCP_NAME, url: configured.url, headers }];
}

export function appendKimiLoopPeerCapabilityPrompt(prompt: string): string {
  return appendLoopPeerCapabilityPrompt(prompt, `mcp__${LOOP_PEER_MCP_NAME}__${LOOP_PEER_MCP_TOOL}`);
}

export function readKimiSessionSteeringAccepted(result: unknown): boolean {
  return isRecord(result) && isRecord(result.outcome) && result.outcome.outcome === "injected";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
