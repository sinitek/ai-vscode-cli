import * as fs from "fs/promises";
import * as path from "path";
import * as readline from "readline";

const DSH_DELEGATION_MCP_PROTOCOL_VERSION = "2025-11-25";
const DSH_DELEGATION_MCP_SERVER_NAME = "sinitek-vibe-readonly-files";
const DSH_DELEGATION_MAX_FILE_BYTES = 128 * 1024;
const DSH_DELEGATION_MAX_GREP_RESULTS = 100;
const DSH_DELEGATION_MAX_GREP_BYTES = 32 * 1024;
const DSH_DELEGATION_MCP_ARGUMENT = "--sinitek-vibe-readonly-mcp";

type DshDelegationFileToolCall = {
  name?: unknown;
  arguments?: unknown;
};

type DshDelegationJsonRpcRequest = {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
};

type DshDelegationMcpServerSpec = {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
};

type DshDelegationWorkspaceIdentity = {
  dev: bigint;
  ino: bigint;
  birthtimeNs: bigint;
};

type DshDelegationWorkspace = {
  root: string;
  identity: DshDelegationWorkspaceIdentity;
};

export function buildDshDelegationMcpServer(workspaceRoot: string): DshDelegationMcpServerSpec {
  return {
    name: "vibe_readonly_files",
    command: process.execPath,
    args: [__filename, DSH_DELEGATION_MCP_ARGUMENT, path.resolve(workspaceRoot)],
    env: [],
  };
}

export function buildDshDelegationProfilePatch(): string {
  const disabledPlugins = [
    "tool-bash",
    "tool-pwsh",
    "tool-fs",
    "tool-fs-search",
    "tool-jobs",
    "tool-web",
    "tool-workflow",
    "tool-subagent",
    "tool-subagent-fork",
    "tool-subagent-control",
    "tool-agent-team",
    "tool-goal",
    "tool-todo",
    "tool-skill",
    "tool-executor-ptc",
    "agent-instructions",
    "skill-filesystem",
    "commands",
    "command-goal",
    "command-compact",
  ];
  return disabledPlugins.map(id => `- id: ${id}\n  disabled: true`).join("\n");
}

function isWithinRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function assertDshDelegationWorkspaceIdentity(workspace: DshDelegationWorkspace): Promise<void> {
  let current: Awaited<ReturnType<typeof fs.stat>>;
  try {
    current = await fs.stat(workspace.root, { bigint: true });
  } catch {
    throw new Error("workspace-identity-unavailable");
  }
  if (!current.isDirectory()
    || current.dev !== workspace.identity.dev
    || current.ino !== workspace.identity.ino
    || current.birthtimeNs !== workspace.identity.birthtimeNs) {
    throw new Error("workspace-identity-changed");
  }
}

async function captureDshDelegationWorkspace(workspaceRoot: string): Promise<DshDelegationWorkspace> {
  const root = await fs.realpath(workspaceRoot);
  const rootStat = await fs.stat(root, { bigint: true });
  if (!rootStat.isDirectory()) {
    throw new Error("workspace-root-required");
  }
  return {
    root,
    identity: { dev: rootStat.dev, ino: rootStat.ino, birthtimeNs: rootStat.birthtimeNs },
  };
}

async function resolveDshDelegationPath(workspace: DshDelegationWorkspace, requested: unknown): Promise<string> {
  await assertDshDelegationWorkspaceIdentity(workspace);
  if (typeof requested !== "string" || requested.trim() === "") {
    throw new Error("path-required");
  }
  const target = await fs.realpath(path.resolve(workspace.root, requested));
  await assertDshDelegationWorkspaceIdentity(workspace);
  if (!isWithinRoot(workspace.root, target)) {
    throw new Error("outside-workspace");
  }
  return target;
}

async function readDshDelegationFileWithinWorkspace(workspace: DshDelegationWorkspace, requested: unknown): Promise<string> {
  const target = await resolveDshDelegationPath(workspace, requested);
  const stat = await fs.stat(target);
  if (!stat.isFile()) {
    throw new Error("file-required");
  }
  if (stat.size > DSH_DELEGATION_MAX_FILE_BYTES) {
    throw new Error("file-too-large");
  }
  await assertDshDelegationWorkspaceIdentity(workspace);
  const content = await fs.readFile(target, "utf8");
  await assertDshDelegationWorkspaceIdentity(workspace);
  return content;
}

export async function readVibeDelegationFile(root: string, requested: unknown): Promise<string> {
  return readDshDelegationFileWithinWorkspace(await captureDshDelegationWorkspace(root), requested);
}

async function collectDshDelegationFiles(workspace: DshDelegationWorkspace, directory: string, files: string[]): Promise<void> {
  await assertDshDelegationWorkspaceIdentity(workspace);
  if (files.length >= DSH_DELEGATION_MAX_GREP_RESULTS) {
    return;
  }
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (files.length >= DSH_DELEGATION_MAX_GREP_RESULTS || entry.isSymbolicLink()) {
      continue;
    }
    const candidate = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectDshDelegationFiles(workspace, candidate, files);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const resolved = await fs.realpath(candidate);
    await assertDshDelegationWorkspaceIdentity(workspace);
    if (isWithinRoot(workspace.root, resolved)) {
      files.push(resolved);
    }
  }
}

async function searchDshDelegationFilesWithinWorkspace(workspace: DshDelegationWorkspace, args: Record<string, unknown>): Promise<string> {
  if (typeof args.query !== "string" || args.query === "") {
    throw new Error("query-required");
  }
  const searchRoot = args.path === undefined ? workspace.root : await resolveDshDelegationPath(workspace, args.path);
  await assertDshDelegationWorkspaceIdentity(workspace);
  const searchStat = await fs.stat(searchRoot);
  const files = searchStat.isFile() ? [searchRoot] : [];
  if (searchStat.isDirectory()) {
    await collectDshDelegationFiles(workspace, searchRoot, files);
  }
  await assertDshDelegationWorkspaceIdentity(workspace);
  const results: string[] = [];
  let resultBytes = 0;
  for (const file of files) {
    await assertDshDelegationWorkspaceIdentity(workspace);
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > DSH_DELEGATION_MAX_FILE_BYTES) {
      continue;
    }
    const content = await fs.readFile(file, "utf8");
    await assertDshDelegationWorkspaceIdentity(workspace);
    const lines = content.split(/\r?\n/u);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index] ?? "";
      if (!line.includes(args.query)) {
        continue;
      }
      const result = `${path.relative(workspace.root, file)}:${index + 1}:${line}`;
      resultBytes += Buffer.byteLength(result, "utf8");
      if (results.length >= DSH_DELEGATION_MAX_GREP_RESULTS || resultBytes > DSH_DELEGATION_MAX_GREP_BYTES) {
        await assertDshDelegationWorkspaceIdentity(workspace);
        return results.join("\n");
      }
      results.push(result);
    }
  }
  await assertDshDelegationWorkspaceIdentity(workspace);
  return results.join("\n") || "No matches.";
}

export async function searchVibeDelegationFiles(root: string, args: Record<string, unknown>): Promise<string> {
  return searchDshDelegationFilesWithinWorkspace(await captureDshDelegationWorkspace(root), args);
}

function dshDelegationToolResult(text: string, isError = false): Record<string, unknown> {
  return { isError, content: [{ type: "text", text }] };
}

async function handleDshDelegationTool(workspace: DshDelegationWorkspace, call: DshDelegationFileToolCall): Promise<Record<string, unknown>> {
  const name = typeof call.name === "string" ? call.name : "";
  const args = call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)
    ? call.arguments as Record<string, unknown>
    : {};
  try {
    if (name === "read_file") {
      return dshDelegationToolResult(await readDshDelegationFileWithinWorkspace(workspace, args.path));
    }
    if (name === "grep") {
      return dshDelegationToolResult(await searchDshDelegationFilesWithinWorkspace(workspace, args));
    }
    return dshDelegationToolResult("tool-not-available", true);
  } catch (error) {
    return dshDelegationToolResult(`Error: ${error instanceof Error ? error.message : "operation-failed"}`, true);
  }
}

function dshDelegationMcpResult(result: Record<string, unknown>): Record<string, unknown> {
  return {
    ...result,
    _meta: { "io.modelcontextprotocol/serverInfo": { name: DSH_DELEGATION_MCP_SERVER_NAME, version: "1" } },
  };
}

export async function runDshDelegationFileMcpServer(workspaceRoot: string): Promise<void> {
  const workspace = await captureDshDelegationWorkspace(workspaceRoot);
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on("line", line => {
    let message: DshDelegationJsonRpcRequest;
    try {
      message = JSON.parse(line) as DshDelegationJsonRpcRequest;
    } catch {
      return;
    }
    if (message.id === undefined) {
      return;
    }
    void (async () => {
      let result: Record<string, unknown>;
      if (message.method === "server/discover") {
        result = {
          supportedVersions: [DSH_DELEGATION_MCP_PROTOCOL_VERSION],
          capabilities: { tools: { listChanged: false } },
        };
      } else if (message.method === "initialize") {
        result = {
          protocolVersion: "2024-11-05",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: DSH_DELEGATION_MCP_SERVER_NAME, version: "1" },
        };
      } else if (message.method === "tools/list") {
        result = {
          tools: [
            {
              name: "read_file",
              description: "Read one file inside the delegated workspace boundary.",
              inputSchema: {
                type: "object",
                properties: { path: { type: "string", description: "Workspace-relative or in-workspace absolute file path." } },
                required: ["path"],
              },
            },
            {
              name: "grep",
              description: "Search text inside files in the delegated workspace boundary.",
              inputSchema: {
                type: "object",
                properties: {
                  query: { type: "string", description: "Literal text to search for." },
                  path: { type: "string", description: "Optional workspace-relative search file or directory." },
                },
                required: ["query"],
              },
            },
          ],
        };
      } else if (message.method === "tools/call") {
        result = await handleDshDelegationTool(workspace, (message.params ?? {}) as DshDelegationFileToolCall);
      } else if (message.method === "ping") {
        result = {};
      } else {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } })}\n`);
        return;
      }
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: dshDelegationMcpResult(result) })}\n`);
    })().catch(() => {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "MCP operation failed" } })}\n`);
    });
  });
}

if (process.argv[2] === DSH_DELEGATION_MCP_ARGUMENT) {
  void runDshDelegationFileMcpServer(process.argv[3] ?? "").catch(error => {
    process.stderr.write(`DSH delegated file service failed: ${error instanceof Error ? error.message : "startup-failed"}\n`);
    process.exitCode = 1;
  });
}
