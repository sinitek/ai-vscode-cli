import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { readVibeDelegationFile, searchVibeDelegationFiles } from "./dshDelegationFiles";

export const PI_VIBE_READONLY_TOOL_NAMES = ["vibe_read_file", "vibe_search"] as const;
export const PI_VIBE_READONLY_WORKSPACE_ENV = "SINITEK_VIBE_PI_READONLY_WORKSPACE";
export const PI_VIBE_READONLY_EVIDENCE_ENV = "SINITEK_VIBE_PI_READONLY_EVIDENCE";

export type PiVibeDelegationReadOnlyEvidence = {
  version: 1;
  sessionId: string;
  sessionFile: string;
  workspaceRoot: string;
  extensionPath: string;
  extensionSha256: string;
  helperPath: string;
  helperSha256: string;
  activeToolNames: string[];
};

type PiToolResult = { content: Array<{ type: "text"; text: string }>; details: Record<string, unknown>; isError?: boolean };
type PiReadOnlyTool = {
  name: string;
  label: string;
  description: string;
  parameters: Record<string, unknown>;
  execute(_toolCallId: string, params: Record<string, unknown>): Promise<PiToolResult>;
};
type PiReadOnlyExtensionApi = {
  registerTool(tool: PiReadOnlyTool): void;
  getActiveTools(): string[];
  on(event: "session_start", listener: (_event: unknown, context: {
    sessionManager: { getSessionId(): string; getSessionFile(): string | null };
  }) => void | Promise<void>): void;
};

function toolResult(text: string, isError = false): PiToolResult {
  return { content: [{ type: "text", text }], details: {}, ...(isError ? { isError: true } : {}) };
}

async function sha256(filePath: string): Promise<string> {
  return crypto.createHash("sha256").update(await fs.readFile(filePath)).digest("hex");
}

export default function registerPiVibeDelegationReadOnlyTools(pi: PiReadOnlyExtensionApi): void {
  pi.registerTool({
    name: "vibe_read_file",
    label: "读取授权工作区文件",
    description: "只读取本次授权工作区中的一个文件，不支持写入、修改或执行命令。",
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "工作区相对路径或工作区内绝对路径。" } },
      required: ["path"],
      additionalProperties: false,
    },
    async execute(_toolCallId, params) {
      const workspaceRoot = process.env[PI_VIBE_READONLY_WORKSPACE_ENV];
      if (!workspaceRoot) return toolResult("授权工作区不可用。", true);
      try {
        return toolResult(await readVibeDelegationFile(await fs.realpath(workspaceRoot), params.path));
      } catch (error) {
        return toolResult(`读取被拒绝：${error instanceof Error ? error.message : "operation-failed"}`, true);
      }
    },
  });

  pi.registerTool({
    name: "vibe_search",
    label: "搜索授权工作区",
    description: "只搜索本次授权工作区中的文件内容，不支持写入、修改或执行命令。",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "要搜索的文本。" },
        path: { type: "string", description: "可选的工作区相对文件或目录。" },
      },
      required: ["query"],
      additionalProperties: false,
    },
    async execute(_toolCallId, params) {
      const workspaceRoot = process.env[PI_VIBE_READONLY_WORKSPACE_ENV];
      if (!workspaceRoot) return toolResult("授权工作区不可用。", true);
      try {
        return toolResult(await searchVibeDelegationFiles(await fs.realpath(workspaceRoot), params));
      } catch (error) {
        return toolResult(`搜索被拒绝：${error instanceof Error ? error.message : "operation-failed"}`, true);
      }
    },
  });

  pi.on("session_start", async (_event, context) => {
    const evidencePath = process.env[PI_VIBE_READONLY_EVIDENCE_ENV];
    const requestedRoot = process.env[PI_VIBE_READONLY_WORKSPACE_ENV];
    if (!evidencePath || !requestedRoot) return;
    const activeToolNames = pi.getActiveTools().slice().sort();
    const expectedToolNames = [...PI_VIBE_READONLY_TOOL_NAMES].sort();
    if (JSON.stringify(activeToolNames) !== JSON.stringify(expectedToolNames)) return;
    const sessionId = context.sessionManager.getSessionId();
    const sessionFile = context.sessionManager.getSessionFile();
    if (!sessionId || !sessionFile) return;

    const extensionPath = await fs.realpath(__filename);
    const helperPath = await fs.realpath(require.resolve("./dshDelegationFiles"));
    const evidence: PiVibeDelegationReadOnlyEvidence = {
      version: 1,
      sessionId,
      sessionFile,
      workspaceRoot: await fs.realpath(requestedRoot),
      extensionPath,
      extensionSha256: await sha256(extensionPath),
      helperPath,
      helperSha256: await sha256(helperPath),
      activeToolNames,
    };
    await fs.writeFile(evidencePath, JSON.stringify(evidence), { encoding: "utf8", mode: 0o600 });
  });
}

export async function readPiVibeDelegationReadOnlyEvidence(
  evidencePath: string,
  expected: { sessionId: string; sessionFile: string; workspaceRoot: string },
): Promise<PiVibeDelegationReadOnlyEvidence | undefined> {
  try {
    const evidence = JSON.parse(await fs.readFile(evidencePath, "utf8")) as PiVibeDelegationReadOnlyEvidence;
    const extensionPath = await fs.realpath(path.join(__dirname, "piVibeDelegationReadOnlyExtension.js"));
    const helperPath = await fs.realpath(require.resolve("./dshDelegationFiles"));
    const workspaceRoot = await fs.realpath(expected.workspaceRoot);
    const activeToolNames = [...PI_VIBE_READONLY_TOOL_NAMES].sort();
    if (evidence.version !== 1 || evidence.sessionId !== expected.sessionId || evidence.sessionFile !== expected.sessionFile
      || evidence.workspaceRoot !== workspaceRoot || evidence.extensionPath !== extensionPath || evidence.helperPath !== helperPath
      || evidence.extensionSha256 !== await sha256(extensionPath) || evidence.helperSha256 !== await sha256(helperPath)
      || JSON.stringify(evidence.activeToolNames) !== JSON.stringify(activeToolNames)) return undefined;
    return evidence;
  } catch {
    return undefined;
  }
}
