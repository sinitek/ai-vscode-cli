import test = require("node:test");
import assert = require("node:assert/strict");
import { mkdtemp, mkdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClaudeVibePermissionPolicy, verifyClaudeVibeDelegationSend } from "../../extensionHost/vibeDelegationClaude";
import type { VibeChildSendBinding } from "../../extensionHost/vibeDelegationChild";
import type { ClaudeInteractiveRunner as ClaudeInteractiveRunnerType } from "../../interactive/claudeRunner";

const dynamicImportModule = require("../../interactive/dynamicImport") as typeof import("../../interactive/dynamicImport");
const { ClaudeInteractiveRunner } = require("../../interactive/claudeRunner") as typeof import("../../interactive/claudeRunner");

function turn(overrides: Partial<Parameters<typeof verifyClaudeVibeDelegationSend>[0]> = {}) {
  let verified = 0;
  let binding: VibeChildSendBinding | undefined;
  const value = {
    profile: { cli: "claude" as const, workspaceKey: "workspace", configId: "profile", profileRevision: "r1" },
    isCurrent: () => true,
    readSelection: async () => ({ ready: true, configId: "profile", revision: "r1" }),
    getBoundary: () => ({ kind: "read-only" as const }),
    child: {
      model: "sonnet",
      thinkingMode: "medium",
      verifyBeforeSend: async (actual: VibeChildSendBinding) => { verified += 1; binding = actual; },
    },
    ...overrides,
  };
  return { value, get verified() { return verified; }, get binding() { return binding; } };
}

function runner(model = "sonnet", thinkingMode = "medium") {
  return {
    getConfiguredModel: () => model,
    getConfiguredThinkingMode: () => thinkingMode,
    getVibeChildPermissionPolicy: () => ({ kind: "read-only" as const }),
    getVibeChildSessionIdentityError: () => null,
} as unknown as ClaudeInteractiveRunnerType;
}

test("Claude Vibe policy copies workspace roots and keeps read-only native", () => {
  assert.deepEqual(createClaudeVibePermissionPolicy({ kind: "read-only" }), { kind: "read-only" });
  assert.deepEqual(createClaudeVibePermissionPolicy({ kind: "workspace-write", writableRoots: ["/workspace/src"] }), {
    kind: "workspace-write", writableRoots: ["/workspace/src"],
  });
});

test("Claude Vibe send verification binds fresh session, profile, model and thinking", async () => {
  const fixture = turn();
  await verifyClaudeVibeDelegationSend(fixture.value, runner(), { sessionId: "fresh", freshSession: true });
  assert.equal(fixture.verified, 1);
  assert.equal(fixture.binding?.nativeSessionId, "fresh");
});

test("Claude Vibe send verification rejects stale profile before child callback", async () => {
  const fixture = turn({ readSelection: async () => ({ ready: true, configId: "other", revision: "r1" }) });
  await assert.rejects(
    verifyClaudeVibeDelegationSend(fixture.value, runner(), { sessionId: "fresh", freshSession: true }),
    (error: unknown) => (error as { code?: string }).code === "STALE_OPTIONS",
  );
  assert.equal(fixture.verified, 0);
});

test("Claude Vibe send verification rejects a model mismatch", async () => {
  const fixture = turn();
  await assert.rejects(
    verifyClaudeVibeDelegationSend(fixture.value, runner("opus"), { sessionId: "fresh", freshSession: true }),
    (error: unknown) => (error as { code?: string }).code === "INVALID_OPTION",
  );
  assert.equal(fixture.verified, 0);
});

test("Claude Vibe send verification rejects missing native permission evidence", async () => {
  const fixture = turn({ getBoundary: () => undefined });
  await assert.rejects(
    verifyClaudeVibeDelegationSend(fixture.value, runner(), { sessionId: "fresh", freshSession: true }),
    (error: unknown) => (error as { code?: string }).code === "PERMISSION_UNAVAILABLE",
  );
});

test("Claude Vibe send verification rejects a non-fresh session", async () => {
  const fixture = turn();
  await assert.rejects(
    verifyClaudeVibeDelegationSend(fixture.value, runner(), { sessionId: "resumed", freshSession: false } as never),
    (error: unknown) => (error as { code?: string }).code === "STALE_OPTIONS",
  );
  assert.equal(fixture.verified, 0);
});

test("Claude Vibe send verification rejects a runner boundary that differs from the current boundary", async () => {
  const fixture = turn({ getBoundary: () => ({ kind: "workspace-write" as const, writableRoots: ["/workspace/src"] }) });
  const mismatchedRunner = {
    ...runner(),
    getVibeChildPermissionPolicy: () => ({ kind: "workspace-write" as const, writableRoots: ["/workspace/other"] }),
  } as unknown as ClaudeInteractiveRunnerType;
  await assert.rejects(
    verifyClaudeVibeDelegationSend(fixture.value, mismatchedRunner, { sessionId: "fresh", freshSession: true }),
    (error: unknown) => (error as { code?: string }).code === "PERMISSION_UNAVAILABLE",
  );
  assert.equal(fixture.verified, 0);
});

test("Claude Vibe runner starts a fresh restricted SDK session before prompt delivery", async () => {
  const temp = await mkdtemp(join(tmpdir(), "sinitek-claude-write-"));
  const workspace = await realpath(temp);
  const writableRoot = join(workspace, "src");
  const sibling = join(workspace, "other");
  await Promise.all([mkdir(writableRoot), mkdir(sibling)]);
  const originalDynamicImport = dynamicImportModule.dynamicImport;
  let capturedOptions: Record<string, any> | undefined;
  dynamicImportModule.dynamicImport = (async () => ({
    query: ({ options }: { options: Record<string, any> }) => {
      capturedOptions = options;
      return (async function* stream() {
        yield { type: "system", session_id: options.extraArgs["session-id"] };
        await new Promise<void>(resolve => options.abortController.signal.addEventListener("abort", () => resolve(), { once: true }));
      })();
    },
  })) as typeof dynamicImportModule.dynamicImport;
  const writableRoots = [writableRoot];
  const options = {
    command: "claude",
    args: [],
    cwd: workspace,
    thinkingMode: "medium" as const,
    interactiveMode: "coding" as const,
    sessionId: null,
    env: { PATH: process.env.PATH ?? "" },
    vibeChild: { kind: "workspace-write" as const, writableRoots, workspaceRoot: workspace },
  };
  const runner = new ClaudeInteractiveRunner(options);
  try {
    writableRoots[0] = sibling;
    const prepared = await runner.prepareVibeChildSession();
    assert.ok(prepared.sessionId);
    assert.equal(prepared.model, "sonnet");
    assert.equal(prepared.thinkingMode, "medium");
    assert.ok(capturedOptions);
    assert.equal(capturedOptions.permissionMode, "default");
    assert.equal(capturedOptions.allowDangerouslySkipPermissions, undefined);
    assert.equal(capturedOptions.extraArgs["session-id"], prepared.sessionId);
    assert.match(prepared.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    assert.deepEqual(capturedOptions.sandbox, { enabled: true, autoAllowBashIfSandboxed: false, allowUnsandboxedCommands: false });
    assert.deepEqual(capturedOptions.allowedTools, ["TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "TaskStop"]);
    assert.deepEqual(capturedOptions.disallowedTools, ["WebSearch", "WebFetch"]);
    const filePath = join(writableRoot, "file.ts");
    assert.deepEqual(runner.getVibeChildPermissionPolicy()?.writableRoots, [writableRoot]);
    assert.deepEqual(await capturedOptions.canUseTool("Read", { file_path: filePath }), { behavior: "allow" });
    assert.equal((await capturedOptions.canUseTool("Read", { file_path: join(workspace, "..", "outside.ts") })).behavior, "deny");
    assert.deepEqual(await capturedOptions.canUseTool("Write", { file_path: filePath }), { behavior: "allow" });
    assert.equal((await capturedOptions.canUseTool("Write", { file_path: join(sibling, "file.ts") })).behavior, "deny");
    assert.equal((await capturedOptions.canUseTool("Bash", {})).behavior, "deny");

    const link = join(writableRoot, "sibling-link");
    await symlink(sibling, link, "junction");
    assert.equal((await capturedOptions.canUseTool("Write", { file_path: join(link, "missing.ts") })).behavior, "deny");
    const unresolvedLink = join(writableRoot, "missing-link");
    await symlink(join(sibling, "missing"), unresolvedLink, "junction");
    assert.equal((await capturedOptions.canUseTool("Write", { file_path: join(unresolvedLink, "missing.ts") })).behavior, "deny");

    await rename(writableRoot, join(workspace, "old-src"));
    await symlink(sibling, writableRoot, "junction");
    assert.equal((await capturedOptions.canUseTool("Write", { file_path: filePath })).behavior, "deny");
    const changedRootRunner = new ClaudeInteractiveRunner({
      ...options, vibeChild: { ...options.vibeChild, writableRoots: [writableRoot] },
    });
    try {
      await assert.rejects(changedRootRunner.prepareVibeChildSession(), { code: "PERMISSION_UNAVAILABLE" });
    } finally {
      changedRootRunner.dispose();
    }
  } finally {
    runner.dispose();
    dynamicImportModule.dynamicImport = originalDynamicImport;
    await rm(temp, { recursive: true, force: true });
  }
});

test("Claude Vibe rejects read and search tools that resolve through an outside symlink", async () => {
  const root = await mkdtemp(join(tmpdir(), "sinitek-claude-vibe-"));
  const workspace = join(root, "workspace");
  const outside = join(root, "outside");
  const outsideFile = join(outside, "secret.txt");
  const linkFile = join(workspace, "link-file.txt");
  const linkDirectory = join(workspace, "link-directory");
  const originalDynamicImport = dynamicImportModule.dynamicImport;
  let capturedOptions: Record<string, any> | undefined;
  await mkdir(workspace, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(outsideFile, "outside secret");
  await symlink(outsideFile, linkFile);
  await symlink(outside, linkDirectory, "dir");
  dynamicImportModule.dynamicImport = (async () => ({
    query: ({ options }: { options: Record<string, any> }) => {
      capturedOptions = options;
      return (async function* stream() {
        yield { type: "system", session_id: options.extraArgs["session-id"] };
        await new Promise<void>(resolve => options.abortController.signal.addEventListener("abort", () => resolve(), { once: true }));
      })();
    },
  })) as typeof dynamicImportModule.dynamicImport;
  const runner = new ClaudeInteractiveRunner({
    command: "claude",
    args: [],
    cwd: workspace,
    thinkingMode: "off",
    interactiveMode: "coding",
    sessionId: null,
    env: { PATH: process.env.PATH ?? "" },
    vibeChild: { kind: "read-only", workspaceRoot: workspace },
  });
  try {
    await runner.prepareVibeChildSession();
    assert.ok(capturedOptions);
    assert.equal((await capturedOptions.canUseTool("Read", { file_path: linkFile })).behavior, "deny");
    assert.equal((await capturedOptions.canUseTool("Glob", { path: linkDirectory })).behavior, "deny");
    assert.equal((await capturedOptions.canUseTool("Grep", { path: linkDirectory })).behavior, "deny");
  } finally {
    runner.dispose();
    dynamicImportModule.dynamicImport = originalDynamicImport;
    await rm(root, { recursive: true, force: true });
  }
});

test("Claude Vibe rejects an SDK event bound to a different fresh session", async () => {
  const originalDynamicImport = dynamicImportModule.dynamicImport;
  dynamicImportModule.dynamicImport = (async () => ({
    query: ({ options }: { options: Record<string, any> }) => {
      return (async function* stream() {
        yield { type: "system", session_id: "00000000-0000-4000-8000-000000000000" };
        await new Promise<void>(resolve => options.abortController.signal.addEventListener("abort", () => resolve(), { once: true }));
      })();
    },
  })) as typeof dynamicImportModule.dynamicImport;
  const runner = new ClaudeInteractiveRunner({
    command: "claude",
    args: [],
    cwd: "/workspace",
    thinkingMode: "medium",
    interactiveMode: "coding",
    sessionId: null,
    env: { PATH: process.env.PATH ?? "" },
    vibeChild: { kind: "read-only", workspaceRoot: "/workspace" },
  });
  try {
    await runner.prepareVibeChildSession();
    await new Promise<void>(resolve => setImmediate(resolve));
    const identityError = runner.getVibeChildSessionIdentityError() as Error & { code?: string };
    assert.equal(identityError?.code, "CLAUDE_SESSION_ID_MISMATCH");
    await assert.rejects(
      runner.runForText("should not be sent"),
      (error: unknown) => (error as { code?: string }).code === "CLAUDE_SESSION_ID_MISMATCH",
    );
  } finally {
    runner.dispose();
    dynamicImportModule.dynamicImport = originalDynamicImport;
  }
});

test("Claude Vibe keeps the verified identity while allowing later SDK session rollover", async () => {
  const originalDynamicImport = dynamicImportModule.dynamicImport;
  dynamicImportModule.dynamicImport = (async () => ({
    query: ({ options }: { options: Record<string, any> }) => {
      const freshSessionId = options.extraArgs["session-id"];
      return (async function* stream() {
        yield { type: "system", session_id: freshSessionId };
        yield { type: "system", session_id: "11111111-1111-4111-8111-111111111111" };
        await new Promise<void>(resolve => options.abortController.signal.addEventListener("abort", () => resolve(), { once: true }));
      })();
    },
  })) as typeof dynamicImportModule.dynamicImport;
  const runner = new ClaudeInteractiveRunner({
    command: "claude",
    args: [],
    cwd: "/workspace",
    thinkingMode: "medium",
    interactiveMode: "coding",
    sessionId: null,
    env: { PATH: process.env.PATH ?? "" },
    vibeChild: { kind: "read-only", workspaceRoot: "/workspace" },
  });
  try {
    const prepared = await runner.prepareVibeChildSession();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.match(prepared.sessionId, /^[0-9a-f-]{36}$/i);
    assert.equal(runner.getSessionId(), "11111111-1111-4111-8111-111111111111");
    assert.equal(runner.getVibeChildSessionIdentityError(), null);
  } finally {
    runner.dispose();
    dynamicImportModule.dynamicImport = originalDynamicImport;
  }
});
