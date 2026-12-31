import { strict as assert } from "node:assert";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { resolveCliCommand } from "../../cli/commandResolution";
import type { CliName } from "../../cli/types";
import type { InteractiveLaunchDeps } from "../../extensionHost/interactiveLaunchStrategy";
import {
  createVibeDelegationPermissionCheck,
  intersectVibeWriteBoundaries,
  resolveVibeChildBoundary,
  type VibeDelegationPermissionDeps,
  type VibePermissionTarget,
  type VibeWriteBoundary,
} from "../../extensionHost/vibeDelegationPermissions";
import {
  createVibeDelegationChildExecutor,
  type VibeChildPromptInput,
  type VibeChildSendBinding,
  type VibeDelegationChildExecutorDeps,
} from "../../extensionHost/vibeDelegationChild";
import type { VibeGrant, VibeRunRequest } from "../../vibeDelegationProtocol";
import { VibeDelegationRuntime, type VibeTurn } from "../../vibeDelegationRuntime";
import { installVscodeMock } from "../vscodeMock";

const root = resolve("workspace");
const source = resolve(root, "src");
const tests = resolve(root, "test");
const writes = (...writableRoots: string[]): VibeWriteBoundary => ({ kind: "workspace-write", writableRoots });
const target: VibePermissionTarget = { cli: "pi", configId: "active-profile", workspaceKey: "w", permission: "write" };
const turn: VibeTurn = {
  tabId: "parent", turnId: "round", parentCli: "claude",
  workspaceKey: "w", originalPrompt: "实现功能", signal: new AbortController().signal,
};

type PermissionTestTab = {
  id: string;
  cli: CliName;
  sessionId: string | null;
  sessionIdByCli: Partial<Record<CliName, string>>;
};

function deferred<T = void>() {
  let resolvePromise!: (value: T) => void;
  const promise = new Promise<T>(resolve => { resolvePromise = resolve; });
  return { promise, resolve: resolvePromise };
}

test("the write permission ceiling intersects the parent and workspace roots", () => {
  const deps: VibeDelegationPermissionDeps = {
    getWorkspaceKey: () => "w",
    getWorkspaceBoundary: () => writes(source, tests),
    getParentBoundary: () => writes(resolve(source, "module"), resolve(root, "tmp")),
    getTargetBoundary: ({ cli, ceiling, configId }) => {
      assert.equal(cli, "pi");
      assert.equal(configId, "active-profile");
      assert.deepEqual(ceiling, writes(resolve(source, "module")));
      return ceiling.kind === "workspace-write" ? ceiling : undefined;
    },
  };
  assert.deepEqual(resolveVibeChildBoundary(deps, { ...target, taskWriteRoots: [resolve(source, "module")] }, turn), {
    boundary: writes(resolve(source, "module")),
  });
  assert.deepEqual(intersectVibeWriteBoundaries(writes(source), writes(resolve(root, "src-copy"))), { kind: "read-only" });
  assert.equal(intersectVibeWriteBoundaries(writes("relative"), writes(source)), undefined);
});

test("the user grant cannot elevate the parent or convert an unenforced target into a restricted route", () => {
  const deps: VibeDelegationPermissionDeps = {
    getWorkspaceKey: () => "w",
    getWorkspaceBoundary: () => writes(root),
    getParentBoundary: () => writes(source),
    getTargetBoundary: () => ({ kind: "workspace-write", writableRoots: [root] }),
  };
  const denial = (request: VibePermissionTarget, parent?: VibeTurn) => {
    const result = resolveVibeChildBoundary(deps, request, parent);
    return "error" in result ? result.error.code : undefined;
  };
  assert.equal(denial(target), "NOT_AUTHORIZED");
  assert.equal(denial(target, turn), "NOT_AUTHORIZED");
  assert.equal(denial({ ...target, permission: "read" }, turn), "PERMISSION_UNAVAILABLE");
  deps.getTargetBoundary = () => ({ kind: "read-only" });
  assert.equal(denial({ ...target, permission: "read" }, turn), undefined);
  deps.getParentBoundary = () => undefined;
  assert.equal(denial({ ...target, permission: "read" }, turn), "NOT_AUTHORIZED");
  deps.getParentBoundary = () => writes(source);
  const revoked = new AbortController();
  revoked.abort();
  assert.equal(denial({ ...target, permission: "read" }, { ...turn, signal: revoked.signal }), "NOT_AUTHORIZED");
  deps.getWorkspaceBoundary = () => ({ kind: "unrestricted" });
  assert.equal(denial(target, turn), "PERMISSION_UNAVAILABLE");
});

test("write boundaries require a per-call absolute root and intersect it with the parent and workspace", () => {
  const deps: VibeDelegationPermissionDeps = {
    getWorkspaceKey: () => "w",
    getWorkspaceBoundary: () => writes(root),
    getParentBoundary: () => writes(source),
    getTargetBoundary: ({ ceiling }) => ceiling.kind === "unrestricted" ? undefined : ceiling,
  };
  const resolveBoundary = (taskWriteRoots?: readonly string[]) => resolveVibeChildBoundary(
    deps, { ...target, taskWriteRoots }, turn,
  );

  assert.equal("error" in resolveBoundary(), true);
  assert.equal("error" in resolveBoundary(["src/module"]), true);
  assert.deepEqual(resolveBoundary([resolve(source, "module")]), {
    boundary: writes(resolve(source, "module")),
  });
  const outside = resolveBoundary([resolve(root, "other")]);
  assert.equal("error" in outside && outside.error.code, "NOT_AUTHORIZED");
});

test("approved per-call roots remain isolated through concurrent Claude child execution and send recheck", async t => {
  const tempRoot = fs.mkdtempSync(join(tmpdir(), "vibe-per-call-executor-"));
  t.after(() => fs.rmSync(tempRoot, { force: true, recursive: true }));
  const workspace = join(tempRoot, "workspace");
  const firstRootPath = join(workspace, "first");
  const secondRootPath = join(workspace, "second");
  fs.mkdirSync(firstRootPath, { recursive: true });
  fs.mkdirSync(secondRootPath, { recursive: true });
  const workspaceRoot = fs.realpathSync.native(workspace);
  const firstRoot = fs.realpathSync.native(firstRootPath);
  const secondRoot = fs.realpathSync.native(secondRootPath);
  const boundaryCalls: { taskWriteRoots?: readonly string[]; ceiling: VibeWriteBoundary }[] = [];
  const tabs = new Map<string, PermissionTestTab>();
  const enteredFirst = deferred<void>();
  const enteredSecond = deferred<void>();
  const finishFirst = deferred<void>();
  const finishSecond = deferred<void>();
  const observed = new Map<string, { boundary: VibeWriteBoundary; sendVerified: boolean }>();
  const completionOrder: string[] = [];
  let nextTab = 0;

  const permissionDeps: VibeDelegationPermissionDeps = {
    getWorkspaceKey: () => "w",
    getWorkspaceBoundary: () => writes(workspaceRoot),
    getParentBoundary: parent => parent.tabId === "parent" ? writes(workspaceRoot) : undefined,
    getTargetBoundary: ({ permission, taskWriteRoots, ceiling }) => {
      boundaryCalls.push({ taskWriteRoots, ceiling });
      if (permission !== "write" || ceiling.kind !== "workspace-write") return undefined;
      return ceiling;
    },
  };
  const childDeps: VibeDelegationChildExecutorDeps<PermissionTestTab> = {
    ...permissionDeps,
    createTabId: () => `vibe-child-${++nextTab}`,
    openTab: ({ tabId, cli }) => {
      const tab = { id: tabId, cli, sessionId: null, sessionIdByCli: {} };
      tabs.set(tabId, tab);
      return tab;
    },
    getTab: tabId => tabs.get(tabId),
    async runPrompt(input: VibeChildPromptInput, options) {
      const prompt = input.modelPrompt;
      const first = prompt.includes("first-call");
      const selectedRoot = first ? firstRoot : secondRoot;
      const rootGate = first ? enteredFirst : enteredSecond;
      const finishGate = first ? finishFirst : finishSecond;
      const tab = tabs.get(options.targetTabId);
      assert.ok(tab);
      const currentBoundary: VibeWriteBoundary = {
        kind: "workspace-write",
        writableRoots: [selectedRoot],
      };
      const actual: VibeChildSendBinding = {
        cli: "claude",
        workspaceKey: "w",
        configId: "active-profile",
        freshSession: true,
        sessionVerified: true,
        nativeSessionId: `native-${tab.id}`,
        model: "claude-model",
        thinkingMode: "off",
        boundary: currentBoundary,
      };
      tab.sessionId = actual.nativeSessionId!;
      await input.vibeChild.verifyBeforeSend(actual);
      observed.set(prompt, { boundary: currentBoundary, sendVerified: true });
      input.vibeChild.onStarted();
      rootGate.resolve();
      await finishGate.promise;
      completionOrder.push(prompt);
      input.onVibeFinal?.({ status: "end", sessionId: actual.nativeSessionId!, content: `${first ? "first" : "second"} complete` });
    },
    stopTab: () => {},
    releaseTab: () => {},
  };
  const executor = createVibeDelegationChildExecutor(childDeps);
  const requests: VibeRunRequest[] = [
    { cli: "claude", revision: "profile-r1", prompt: "first-call", model: "claude-model", thinkingMode: "off" },
    { cli: "claude", revision: "profile-r1", prompt: "second-call", model: "claude-model", thinkingMode: "off" },
  ];
  const grant: VibeGrant = { targets: "auto", permission: "write", maxCalls: 2, scope: "两个独立目录" };
  const runtime = new VibeDelegationRuntime({
    listClis: async () => [],
    getOptions: async () => undefined,
    validate: async () => ({ ok: true, value: {
      workspaceKey: "w", configId: "active-profile", model: "claude-model", thinkingMode: "off",
      requiresSessionVerification: true,
    } }),
    checkPermission: createVibeDelegationPermissionCheck(permissionDeps),
    isCurrent: () => true,
    prepareChild: executor.prepareChild,
    stopChild: executor.stopChild,
    publish: () => {},
  });
  const parentTurn = runtime.open({
    tabId: "parent", workspaceKey: "w", parentCli: "claude", originalPrompt: "写两个互不重叠目录",
  }, undefined, grant);
  const calls = requests.map((input, index) => ({
    callId: index === 0 ? "first-call-id" : "second-call-id",
    tool: "vibe_run" as const,
    input,
  }));

  assert.deepEqual(await runtime.process(parentTurn, calls), []);
  const proposal = runtime.state("parent", parentTurn.turnId)?.proposal;
  assert.ok(proposal);
  const receipts = await runtime.approve(parentTurn, proposal.id, {
    "first-call-id": [firstRoot],
    "second-call-id": [secondRoot],
  });
  assert.equal(receipts?.length, 2);
  let overlapTimer: ReturnType<typeof setTimeout> | undefined;
  const overlapped = await Promise.race([
    Promise.all([enteredFirst.promise, enteredSecond.promise]).then(() => true),
    new Promise<boolean>(resolveOverlap => {
      overlapTimer = setTimeout(() => resolveOverlap(false), 500);
    }),
  ]);
  if (overlapTimer) clearTimeout(overlapTimer);
  if (!overlapped) {
    finishFirst.resolve();
    finishSecond.resolve();
    await runtime.remainingResults(parentTurn);
  }
  assert.equal(overlapped, true, "disjoint approved roots should enter the native send path concurrently");

  assert.equal(observed.size, 2, "both native send paths are active before either is released");
  assert.deepEqual(observed.get("first-call")?.boundary, writes(firstRoot));
  assert.deepEqual(observed.get("second-call")?.boundary, writes(secondRoot));
  assert.ok([...observed.values()].every(value => value.sendVerified));
  assert.ok(boundaryCalls.some(call => JSON.stringify(call.taskWriteRoots) === JSON.stringify([firstRoot])
    && JSON.stringify(call.ceiling) === JSON.stringify(writes(firstRoot))));
  assert.ok(boundaryCalls.some(call => JSON.stringify(call.taskWriteRoots) === JSON.stringify([secondRoot])
    && JSON.stringify(call.ceiling) === JSON.stringify(writes(secondRoot))));
  assert.ok(boundaryCalls.every(call => call.taskWriteRoots?.length === 1
    && call.ceiling.kind === "workspace-write" && call.ceiling.writableRoots.length === 1
    && call.taskWriteRoots[0] === call.ceiling.writableRoots[0]));

  finishSecond.resolve();
  finishFirst.resolve();
  const results = await runtime.remainingResults(parentTurn);
  assert.deepEqual(completionOrder, ["second-call", "first-call"]);
  assert.deepEqual(results.map(result => result.summary), ["first complete", "second complete"]);
  assert.deepEqual(results.map(result => result.status), ["completed", "completed"]);
});

test("Pi discovery and launch share the official read-only entrypoint and require the bound workspace and profile", async t => {
  installVscodeMock();
  const strategy = require("../../extensionHost/interactiveLaunchStrategy") as typeof import("../../extensionHost/interactiveLaunchStrategy");
  const root = fs.mkdtempSync(join(tmpdir(), "vibe-pi-permissions-"));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const cwd = join(root, "workspace");
  const pkg = join(root, "pi-package");
  fs.mkdirSync(cwd);
  fs.mkdirSync(join(pkg, "dist"), { recursive: true });
  const executable = join(pkg, "dist", "cli.js");
  const otherExecutable = join(pkg, "dist", "other.js");
  for (const file of [executable, otherExecutable]) fs.writeFileSync(file, "throw new Error('test must not launch Pi');", { mode: 0o700 });
  const setVersion = (version: string, name = "@earendil-works/pi-coding-agent") => fs.writeFileSync(join(pkg, "package.json"),
    JSON.stringify({ name, version, bin: { pi: "dist/cli.js" } }));
  setVersion("1.10.0");
  let command = executable;
  const cliConfig = require("../../cli/config") as typeof import("../../cli/config");
  const getCliCommand = (_cli: CliName) => command;
  t.mock.method(cliConfig, "getCliCommand", getCliCommand);

  const source = ts.createSourceFile("extension.ts", fs.readFileSync("src/extension.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const functions = ["resolveVibeWorkspaceRoot", "getVibeTargetBoundary", "readVibeDelegationTargetRestriction"].map(name => {
    const node = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
    assert.ok(node, name);
    return node.getText(source);
  });
  const property = (function find(node: ts.Node): ts.PropertyAssignment | undefined {
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === "resolvePiDelegationLaunch") return node;
    return ts.forEachChild(node, find);
  })(source);
  assert.ok(property);
  const script = ts.transpileModule([...functions,
    `({ getVibeTargetBoundary, readVibeDelegationTargetRestriction, ${property.getText(source)} });`].join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const vscodeMock = { workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: "file", fsPath: cwd } }] } };
  const wiring = runInNewContext(script, {
    fs, vscode: vscodeMock,
    isPathWithinWorkspace: (candidate: string, workspace: string) => {
      const suffix = require("node:path").relative(workspace, candidate);
      return suffix === "" || (suffix !== ".." && !suffix.startsWith(`..${require("node:path").sep}`));
    },
    activeWorkspaceKey: target.workspaceKey, buildWorkspaceKey: () => target.workspaceKey, resolveWorkspaceCwd: () => cwd,
    getCliCommand, resolveCliCommand, ...strategy,
  }) as {
    getVibeTargetBoundary: VibeDelegationPermissionDeps["getTargetBoundary"];
    readVibeDelegationTargetRestriction(input: import("../../extensionHost/modelSettings").VibeDelegationTargetIdentity):
      import("../../extensionHost/modelSettings").VibeDelegationTargetRestriction | undefined;
    resolvePiDelegationLaunch: NonNullable<InteractiveLaunchDeps["resolvePiDelegationLaunch"]>;
  };
  const deps: VibeDelegationPermissionDeps = {
    getWorkspaceKey: () => target.workspaceKey,
    getWorkspaceBoundary: () => writes(cwd),
    getParentBoundary: () => writes(cwd),
    getTargetBoundary: wiring.getVibeTargetBoundary,
  };
  const read = { ...target, permission: "read" as const };
  const identity = { cli: target.cli, workspaceKey: target.workspaceKey, configId: target.configId,
    configuredCommand: executable, resolvedCommand: executable, profileRevision: "selection-revision" };
  assert.equal(wiring.readVibeDelegationTargetRestriction(identity), undefined);
  assert.equal("boundary" in resolveVibeChildBoundary(deps, read, turn), true);
  const canonicalWorkspace = fs.realpathSync.native(cwd);
  const claudeWrite = {
    ...target,
    cli: "claude" as const,
    permission: "write" as const,
    taskWriteRoots: [join(canonicalWorkspace, "src")],
  };
  assert.deepEqual(JSON.parse(JSON.stringify(wiring.getVibeTargetBoundary({
    ...claudeWrite,
    ceiling: writes(join(canonicalWorkspace, "src")),
  }))), writes(join(canonicalWorkspace, "src")));
  assert.equal(wiring.getVibeTargetBoundary({ ...claudeWrite, ceiling: { kind: "read-only" } }), undefined);
  assert.equal(wiring.getVibeTargetBoundary({
    ...claudeWrite,
    ceiling: writes(canonicalWorkspace),
  }), undefined);
  assert.equal(wiring.getVibeTargetBoundary({
    ...claudeWrite,
    ceiling: writes(join(root, "outside")),
  }), undefined);
  vscodeMock.workspace.isTrusted = false;
  assert.equal(wiring.getVibeTargetBoundary({
    ...claudeWrite,
    ceiling: writes(join(canonicalWorkspace, "src")),
  }), undefined);
  vscodeMock.workspace.isTrusted = true;
  for (const [result, code] of [
    [resolveVibeChildBoundary(deps, target, turn), "NOT_AUTHORIZED"],
    [resolveVibeChildBoundary(deps, read), "NOT_AUTHORIZED"],
    [resolveVibeChildBoundary(deps, { ...read, workspaceKey: "other" }, turn), "STALE_OPTIONS"],
  ] as const) {
    assert.equal("error" in result && result.error.code, code);
  }
  const lookedUpProfiles: (string | null)[] = [];
  const launch = strategy.createInteractiveLaunchStrategies({
    getEffectiveCliArgs: () => [],
    resolvePiDelegationLaunch: wiring.resolvePiDelegationLaunch,
    getPiProfileForRun: async profileId => {
      lookedUpProfiles.push(profileId);
      return { agentDir: root, sessionDir: root };
    },
  }).pi;
  assert.equal(launch.supportsVibeChild, true);
  const realCwd = fs.realpathSync.native(cwd);
  const input = {
    requestedModel: "provider/model", selectedModel: "provider/model", thinkingMode: "ultra" as const,
    interactiveMode: "coding" as const, explicitThinking: true, sessionId: null, tabId: "pi-child",
    activeConfigId: identity.configId,
    piSessionScope: { profileId: identity.configId, cwd: realCwd, workspace: realCwd, conversationId: "separate-child" },
    vibeChild: { workspaceKey: identity.workspaceKey, cwd: realCwd, configId: identity.configId, boundary: { kind: "read-only" as const } },
  };
  const candidate = await launch.prepare(input);
  assert.equal(candidate.commandForRunner, fs.realpathSync.native(executable));
  assert.deepEqual(candidate.args.slice(-4), ["--model", "provider/model", "--thinking", "max"]);
  for (const [invalid, code] of [
    [{ ...input, activeConfigId: "other-profile" }, "STALE_OPTIONS"],
    [{ ...input, sessionId: "existing-native" }, "STALE_OPTIONS"],
    [{ ...input, piSessionScope: { ...input.piSessionScope, cwd: root } }, "PERMISSION_UNAVAILABLE"],
    [{ ...input, vibeChild: { ...input.vibeChild, boundary: { kind: "workspace-write" as const, writableRoots: [cwd] } } },
      "PERMISSION_UNAVAILABLE"],
  ] as const) {
    await assert.rejects(async () => launch.prepare(invalid), { code });
  }
  setVersion("0.73.1");
  assert.equal(wiring.readVibeDelegationTargetRestriction(identity)?.scope, "all-grants");
  assert.match(wiring.readVibeDelegationTargetRestriction(identity)?.reason ?? "", /1\.10\.0/);
  await assert.rejects(async () => launch.prepare(input), { code: "PERMISSION_UNAVAILABLE" });
  setVersion("0.73.1", "@mariozechner/pi-coding-agent");
  assert.equal(wiring.readVibeDelegationTargetRestriction(identity), undefined);
  assert.equal((await launch.prepare(input)).commandForRunner, fs.realpathSync.native(executable));
  setVersion("0.73.2", "@mariozechner/pi-coding-agent");
  await assert.rejects(async () => launch.prepare(input), { code: "PERMISSION_UNAVAILABLE" });
  setVersion("1.10.0");
  command = otherExecutable;
  assert.equal(wiring.readVibeDelegationTargetRestriction(identity), undefined, "command identity no longer matches the query");
  assert.equal(wiring.readVibeDelegationTargetRestriction({
    ...identity, configuredCommand: command, resolvedCommand: command,
  })?.scope, "all-grants");
  await assert.rejects(async () => launch.prepare(input), { code: "PERMISSION_UNAVAILABLE" });
  const ordinary = await launch.prepare({ ...input, vibeChild: undefined, piSessionScope: undefined, activeConfigId: null });
  assert.equal(ordinary.commandForRunner, otherExecutable, "ordinary Pi still uses the configured command");
  assert.deepEqual(lookedUpProfiles, [identity.configId, identity.configId, null]);
});
