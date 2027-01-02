import { realpath, stat, writeFile } from "node:fs/promises";
import { runDshDelegationFileMcpServer } from "./dshDelegationFiles";
import { readZcodeRecord } from "./zcodeAppServerProtocol";
import { LOOP_PEER_MCP_NAME, LOOP_PEER_MCP_TOOL, type LoopPeerMcpLaunch } from "../loopPeerCommunication";

const SERVER_NAME = "vibe_readonly_files";
const SERVICE_ARGUMENT = "--sinitek-zcode-vibe-mcp";
const TOOL_NAMES = ["read_file", "grep"].map(tool => `mcp__${SERVER_NAME}__${tool}`);

export function createZcodeDelegationMcpOptions(cwd: string, receipt: string) {
  return {
    mcpServers: [{
      name: SERVER_NAME,
      command: process.execPath,
      args: [__filename, SERVICE_ARGUMENT, receipt, cwd],
      env: process.versions.electron ? [{ name: "ELECTRON_RUN_AS_NODE", value: "1" }] : [],
      cwd,
      isolation: "session",
      protocolVersion: "legacy",
      alwaysLoad: true,
    }],
    toolAllowlist: [...TOOL_NAMES],
    offPeakToolEnabled: false,
    dynamicWorkflowEnabled: false,
  };
}

export function createZcodeLoopPeerSessionOptions(peer: LoopPeerMcpLaunch): { mcpServers: Record<string, unknown>[] } {
  const server = readZcodeRecord(peer.configure()[`mcp_servers.${LOOP_PEER_MCP_NAME}`]);
  const headers = readZcodeRecord(server?.http_headers);
  const url = server?.url;
  const authorization = headers?.Authorization;
  if (typeof url !== "string" || !url.startsWith("http://127.0.0.1:")
    || typeof authorization !== "string" || !authorization.startsWith("Bearer ")
    || !Array.isArray(server?.enabled_tools) || !server.enabled_tools.includes(LOOP_PEER_MCP_TOOL)) {
    throw new Error("ZCode Loop peer MCP launch configuration is invalid.");
  }
  return {
    mcpServers: [{
      name: LOOP_PEER_MCP_NAME,
      type: "http",
      url,
      headers: [{ name: "Authorization", value: authorization }],
      isolation: "session",
      protocolVersion: "legacy",
      alwaysLoad: true,
    }],
  };
}

export function hasZcodeLoopPeerToolPreview(result: unknown, sessionId: string, modelRef: string): boolean {
  const composition = readZcodeRecord(readZcodeRecord(result)?.composition);
  const model = readZcodeRecord(composition?.model);
  if (composition?.phase !== "draft-preview" || composition.sessionId !== sessionId
    || !model || `${model.providerId}/${model.modelId}` !== modelRef || !Array.isArray(composition.categories)) return false;
  return composition.categories.some((value: unknown) => {
    const category = readZcodeRecord(value);
    return category?.id === "mcp_tool_schemas" && Array.isArray(category.items)
      && category.items.some((item: unknown) => readZcodeRecord(item)?.name === `mcp__${LOOP_PEER_MCP_NAME}__${LOOP_PEER_MCP_TOOL}`);
  });
}

export function verifyZcodeDelegationMcpProcess(result: unknown, receipt: unknown, cwd: string): void {
  const processes = readZcodeRecord(result)?.processes;
  const service = Array.isArray(processes) && processes.length === 1 ? readZcodeRecord(processes[0]) : null;
  const proof = readZcodeRecord(receipt);
  if (!service || service.serverName !== SERVER_NAME || service.mcpSource !== "custom"
    || service.pluginName !== undefined || typeof service.pid !== "number" || !Number.isSafeInteger(service.pid)
    || service.pid <= 0 || !proof || proof.pid !== service.pid || proof.workspace !== cwd) {
    throw new Error("ZCode controlled MCP process was not confirmed.");
  }
}

export function hasZcodeDelegationToolPreview(result: unknown, sessionId: string, modelRef: string): boolean {
  const composition = readZcodeRecord(readZcodeRecord(result)?.composition);
  const model = readZcodeRecord(composition?.model);
  if (composition?.phase !== "draft-preview" || composition.sessionId !== sessionId
    || !model || `${model.providerId}/${model.modelId}` !== modelRef
    || !Array.isArray(composition.categories)) return false;
  const tools: unknown[] = [];
  let foundMcpCategory = false;
  for (const value of composition.categories) {
    const category = readZcodeRecord(value);
    if (!category || typeof category.id !== "string") return false;
    if (!category.id.endsWith("_tool_schemas")) continue;
    if (category.id !== "mcp_tool_schemas") {
      if (category.tokens !== 0 || category.chars !== 0
        || (category.items !== undefined && (!Array.isArray(category.items) || category.items.length > 0))) return false;
      continue;
    }
    if (foundMcpCategory || !Array.isArray(category.items)) return false;
    foundMcpCategory = true;
    tools.push(...category.items.map((item: unknown) => readZcodeRecord(item)?.name));
  }
  return tools.length === TOOL_NAMES.length && TOOL_NAMES.every(tool => tools.includes(tool));
}

async function startService(receipt: string, workspace: string): Promise<void> {
  if (await realpath(workspace) !== workspace || await realpath(process.cwd()) !== workspace) {
    throw new Error("ZCode controlled MCP workspace mismatch.");
  }
  const identity = await stat(workspace);
  const current = await stat(workspace);
  if (current.dev !== identity.dev || current.ino !== identity.ino) {
    throw new Error("ZCode controlled MCP workspace changed.");
  }
  await writeFile(receipt, JSON.stringify({ workspace, pid: process.pid }), { flag: "wx", mode: 0o600 });
  await runDshDelegationFileMcpServer(workspace);
}

if (require.main === module && process.argv[2] === SERVICE_ARGUMENT) {
  void startService(process.argv[3], process.argv[4]).catch(() => {
    process.stderr.write("ZCode controlled MCP failed to start.\n");
    process.exitCode = 1;
  });
}
