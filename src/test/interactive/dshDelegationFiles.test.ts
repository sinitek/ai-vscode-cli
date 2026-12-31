import assert = require("node:assert/strict");
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import test = require("node:test");
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const { buildDshDelegationMcpServer } = require("../../interactive/dshDelegationFiles") as typeof import("../../interactive/dshDelegationFiles");

function startMcpServer(workspaceRoot: string): {
  child: ChildProcessWithoutNullStreams;
  request(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
} {
  const spec = buildDshDelegationMcpServer(workspaceRoot);
  const modulePath = spec.args[0];
  const argument = spec.args[1];
  const root = spec.args[2];
  assert.ok(modulePath);
  assert.ok(argument);
  assert.ok(root);
  const child = spawn(spec.command, [modulePath, argument, root], { stdio: ["pipe", "pipe", "pipe"] });
  const pending = new Map<number, (message: Record<string, unknown>) => void>();
  const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  let nextId = 1;
  lines.on("line", line => {
    const message = JSON.parse(line) as Record<string, unknown>;
    const id = Number(message.id);
    const resolve = pending.get(id);
    if (resolve) {
      pending.delete(id);
      resolve(message);
    }
  });
  return {
    child,
    request(method, params = {}) {
      const id = nextId++;
      return new Promise(resolve => {
        pending.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
  };
}

test("DSH delegation MCP reads and searches only the workspace and exposes no write tool", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sinitek-dsh-files-"));
  const workspace = path.join(directory, "workspace");
  const outside = path.join(directory, "outside");
  await fs.mkdir(workspace);
  await fs.mkdir(outside);
  await fs.writeFile(path.join(workspace, "allowed.txt"), "inside marker\nsecond line\n");
  await fs.writeFile(path.join(outside, "secret.txt"), "outside marker\n");
  await fs.symlink(path.join(outside, "secret.txt"), path.join(workspace, "link-out.txt"));
  const server = startMcpServer(workspace);
  try {
    const initialized = await server.request("initialize", { protocolVersion: "2025-11-25" });
    assert.equal("error" in initialized, false);
    const listed = await server.request("tools/list");
    const tools = (listed.result as { tools?: Array<{ name?: string }> }).tools ?? [];
    assert.deepEqual(tools.map(tool => tool.name), ["read_file", "grep"]);
    assert.equal(tools.some(tool => /write|edit|patch/i.test(tool.name ?? "")), false);

    const read = await server.request("tools/call", { name: "read_file", arguments: { path: "allowed.txt" } });
    assert.match(JSON.stringify(read), /inside marker/u);
    const grep = await server.request("tools/call", { name: "grep", arguments: { query: "inside marker" } });
    assert.match(JSON.stringify(grep), /allowed\.txt:1:inside marker/u);

    const outsideRead = await server.request("tools/call", {
      name: "read_file",
      arguments: { path: path.join(outside, "secret.txt") },
    });
    assert.match(JSON.stringify(outsideRead), /outside-workspace/u);
    const symlinkRead = await server.request("tools/call", {
      name: "read_file",
      arguments: { path: "link-out.txt" },
    });
    assert.match(JSON.stringify(symlinkRead), /outside-workspace/u);
    const outsideSearch = await server.request("tools/call", {
      name: "grep",
      arguments: { query: "outside marker", path: "../outside/secret.txt" },
    });
    assert.match(JSON.stringify(outsideSearch), /outside-workspace/u);
  } finally {
    server.child.kill();
    await new Promise<void>(resolve => server.child.once("exit", () => resolve()));
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("DSH delegation MCP rejects a replacement directory at the original workspace path after handshake", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sinitek-dsh-files-replaced-"));
  const workspace = path.join(directory, "workspace");
  const movedWorkspace = path.join(directory, "workspace-original");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace, "original.txt"), "original marker\n");
  const server = startMcpServer(workspace);
  try {
    const initialized = await server.request("initialize", { protocolVersion: "2025-11-25" });
    assert.equal("error" in initialized, false);
    const beforeReplacement = await server.request("tools/call", {
      name: "read_file",
      arguments: { path: "original.txt" },
    });
    assert.match(JSON.stringify(beforeReplacement), /original marker/u);

    await fs.rename(workspace, movedWorkspace);
    await fs.mkdir(workspace);
    await fs.writeFile(path.join(workspace, "replacement.txt"), "replacement marker\n");

    const replacedRead = await server.request("tools/call", {
      name: "read_file",
      arguments: { path: "replacement.txt" },
    });
    assert.match(JSON.stringify(replacedRead), /workspace-identity-changed/u);
    const replacedSearch = await server.request("tools/call", {
      name: "grep",
      arguments: { query: "replacement marker" },
    });
    assert.match(JSON.stringify(replacedSearch), /workspace-identity-changed/u);
  } finally {
    server.child.kill();
    await new Promise<void>(resolve => server.child.once("exit", () => resolve()));
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("DSH delegation MCP stops reads and searches when the authorized root disappears after handshake", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "sinitek-dsh-files-missing-"));
  const workspace = path.join(directory, "workspace");
  const movedWorkspace = path.join(directory, "workspace-original");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace, "original.txt"), "original marker\n");
  const server = startMcpServer(workspace);
  try {
    const initialized = await server.request("initialize", { protocolVersion: "2025-11-25" });
    assert.equal("error" in initialized, false);
    await fs.rename(workspace, movedWorkspace);

    const missingRead = await server.request("tools/call", {
      name: "read_file",
      arguments: { path: "original.txt" },
    });
    assert.match(JSON.stringify(missingRead), /workspace-identity-unavailable/u);
    const missingSearch = await server.request("tools/call", {
      name: "grep",
      arguments: { query: "original marker" },
    });
    assert.match(JSON.stringify(missingSearch), /workspace-identity-unavailable/u);
  } finally {
    server.child.kill();
    await new Promise<void>(resolve => server.child.once("exit", () => resolve()));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
