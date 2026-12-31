import assert = require("node:assert/strict");
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test = require("node:test");
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const {
  PI_VIBE_READONLY_EVIDENCE_ENV,
  PI_VIBE_READONLY_TOOL_NAMES,
  PI_VIBE_READONLY_WORKSPACE_ENV,
  default: registerPiVibeDelegationReadOnlyTools,
  readPiVibeDelegationReadOnlyEvidence,
} = require("../../interactive/piVibeDelegationReadOnlyExtension") as typeof import("../../interactive/piVibeDelegationReadOnlyExtension");

type Tool = Parameters<Parameters<typeof registerPiVibeDelegationReadOnlyTools>[0]["registerTool"]>[0];

function extensionApi() {
  const tools = new Map<string, Tool>();
  let sessionStart: Parameters<Parameters<typeof registerPiVibeDelegationReadOnlyTools>[0]["on"]>[1] | undefined;
  const api: Parameters<typeof registerPiVibeDelegationReadOnlyTools>[0] = {
    registerTool(tool) { tools.set(tool.name, tool); },
    getActiveTools() { return [...tools.keys()]; },
    on(_event, listener) { sessionStart = listener; },
  };
  return { api, tools, get sessionStart() { return sessionStart; } };
}

test("Pi Vibe extension exposes only bounded workspace reads and reports its fresh session binding", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sinitek-pi-vibe-extension-"));
  const workspace = path.join(root, "workspace");
  const outside = path.join(root, "outside");
  const evidencePath = path.join(root, "evidence", "boundary.json");
  const previousWorkspace = process.env[PI_VIBE_READONLY_WORKSPACE_ENV];
  const previousEvidence = process.env[PI_VIBE_READONLY_EVIDENCE_ENV];
  await fs.mkdir(workspace);
  await fs.mkdir(outside);
  await fs.mkdir(path.dirname(evidencePath));
  await fs.writeFile(path.join(workspace, "inside.txt"), "workspace marker\nsecond line\n");
  await fs.writeFile(path.join(outside, "outside.txt"), "outside marker\n");
  await fs.symlink(path.join(outside, "outside.txt"), path.join(workspace, "linked.txt"));
  process.env[PI_VIBE_READONLY_WORKSPACE_ENV] = workspace;
  process.env[PI_VIBE_READONLY_EVIDENCE_ENV] = evidencePath;
  const registered = extensionApi();
  try {
    registerPiVibeDelegationReadOnlyTools(registered.api);
    assert.deepEqual([...registered.tools.keys()].sort(), [...PI_VIBE_READONLY_TOOL_NAMES].sort());
    const readFile = registered.tools.get("vibe_read_file");
    const search = registered.tools.get("vibe_search");
    assert.ok(readFile);
    assert.ok(search);
    assert.match(JSON.stringify(await readFile.execute("inside", { path: "inside.txt" })), /workspace marker/u);
    assert.match(JSON.stringify(await search.execute("search", { query: "workspace marker" })), /inside\.txt:1:workspace marker/u);
    assert.match(JSON.stringify(await readFile.execute("outside", { path: path.join(outside, "outside.txt") })), /outside-workspace/u);
    assert.match(JSON.stringify(await readFile.execute("symlink", { path: "linked.txt" })), /outside-workspace/u);
    assert.match(JSON.stringify(await search.execute("outside-search", { query: "outside marker", path: "../outside" })), /outside-workspace/u);

    assert.ok(registered.sessionStart);
    await registered.sessionStart({}, { sessionManager: {
      getSessionId: () => "pi-delegated-session",
      getSessionFile: () => path.join(root, "sessions", "pi-session.jsonl"),
    } });
    const evidence = await readPiVibeDelegationReadOnlyEvidence(evidencePath, {
      sessionId: "pi-delegated-session",
      sessionFile: path.join(root, "sessions", "pi-session.jsonl"),
      workspaceRoot: workspace,
    });
    assert.deepEqual(evidence?.activeToolNames, [...PI_VIBE_READONLY_TOOL_NAMES].sort());
    assert.equal(evidence?.workspaceRoot, await fs.realpath(workspace));
    assert.equal((await fs.stat(evidencePath)).mode & 0o777, 0o600);

    await fs.writeFile(evidencePath, JSON.stringify({ version: 1, sessionId: "different-session" }));
    assert.equal(await readPiVibeDelegationReadOnlyEvidence(evidencePath, {
      sessionId: "pi-delegated-session",
      sessionFile: path.join(root, "sessions", "pi-session.jsonl"),
      workspaceRoot: workspace,
    }), undefined);
  } finally {
    if (previousWorkspace === undefined) delete process.env[PI_VIBE_READONLY_WORKSPACE_ENV];
    else process.env[PI_VIBE_READONLY_WORKSPACE_ENV] = previousWorkspace;
    if (previousEvidence === undefined) delete process.env[PI_VIBE_READONLY_EVIDENCE_ENV];
    else process.env[PI_VIBE_READONLY_EVIDENCE_ENV] = previousEvidence;
    await fs.rm(root, { recursive: true, force: true });
  }
});
