import test = require("node:test");
import assert = require("node:assert/strict");
import {
  assertOpenCodeVibeEndpoint,
  evaluateOpenCodePermission,
  verifyOpenCodeVibeSend,
} from "../../extensionHost/vibeDelegationOpenCode";

const readOnly = { kind: "read-only" as const };
const workspaceWrite = { kind: "workspace-write" as const, writableRoots: ["/workspace/project/src"] };

test("OpenCode managed permission allows reads inside the workspace", () => {
  assert.deepEqual(evaluateOpenCodePermission({
    cwd: "/workspace/project",
    permission: "read",
    patterns: ["/workspace/project/src/index.ts"],
    boundary: readOnly,
  }), { ok: true });
});

test("OpenCode read-only delegation rejects writes and paths outside the workspace", () => {
  assert.equal(evaluateOpenCodePermission({
    cwd: "/workspace/project",
    permission: "edit",
    patterns: ["/workspace/project/src/index.ts"],
    boundary: readOnly,
  }).ok, false);
  assert.equal(evaluateOpenCodePermission({
    cwd: "/workspace/project",
    permission: "read",
    patterns: ["/tmp/secret.txt"],
    boundary: readOnly,
  }).ok, false);
});

test("OpenCode workspace-write delegation only allows edit/write in writable roots", () => {
  assert.deepEqual(evaluateOpenCodePermission({
    cwd: "/workspace/project",
    permission: "edit",
    patterns: ["/workspace/project/src/index.ts"],
    boundary: workspaceWrite,
  }), { ok: true });
  assert.equal(evaluateOpenCodePermission({
    cwd: "/workspace/project",
    permission: "edit",
    patterns: ["/workspace/project/README.md"],
    boundary: workspaceWrite,
  }).ok, false);
  assert.equal(evaluateOpenCodePermission({
    cwd: "/workspace/project",
    permission: "bash",
    patterns: ["/workspace/project/src"],
    boundary: workspaceWrite,
  }).ok, false);
});

test("OpenCode delegated execution refuses endpoints without a verified complete native boundary", () => {
  assert.throws(() => assertOpenCodeVibeEndpoint("managed-server"), {
    code: "PERMISSION_UNAVAILABLE",
    message: /符号链接/u,
  });
  assert.throws(() => assertOpenCodeVibeEndpoint("configured-attach"), { code: "PERMISSION_UNAVAILABLE" });
  assert.throws(() => assertOpenCodeVibeEndpoint("unavailable"), { code: "PERMISSION_UNAVAILABLE" });
});

test("OpenCode send verification preserves effective model, variant, session and boundary", () => {
  const expected = {
    workspaceKey: "workspace",
    configId: "profile",
    model: "provider/model",
    thinkingMode: "high",
    boundary: readOnly,
  };
  const actual = {
    cli: "opencode" as const,
    workspaceKey: "workspace",
    configId: "profile",
    freshSession: true as const,
    sessionVerified: true,
    model: "provider/model",
    thinkingMode: "high",
    boundary: readOnly,
  };
  assert.doesNotThrow(() => verifyOpenCodeVibeSend(expected, actual));
  assert.throws(() => verifyOpenCodeVibeSend(expected, { ...actual, model: "provider/other" }), { code: "INVALID_OPTION" });
  assert.throws(() => verifyOpenCodeVibeSend(expected, { ...actual, sessionVerified: false }), { code: "STALE_OPTIONS" });
});

