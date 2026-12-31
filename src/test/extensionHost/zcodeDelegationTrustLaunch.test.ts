import assert = require("node:assert/strict");
import test = require("node:test");
import * as fs from "node:fs/promises";
import { writeFileSync } from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { createZcodeExampleDocument, createZcodeExampleText, ZCODE_EXAMPLE_REASONING_LEVEL } from "../../config/zcodeConfig";
import { FakeZcode } from "../interactive/zcodeProcessFixture";
import { installVscodeMock } from "../vscodeMock";
import type { InteractiveTurnAttemptPort } from "../../extensionHost/interactiveTurnStrategy";
import type { ZcodeDelegationLaunchInput } from "../../extensionHost/zcodeDelegationTrustLaunch";
import type { ZcodeRunnerOptions } from "../../interactive/zcodeRunner";

installVscodeMock();

const { prepareZcodeInteractiveLaunch } = require("../../extensionHost/zcodeInteractiveLaunch") as typeof import("../../extensionHost/zcodeInteractiveLaunch");
const { createZcodeInteractiveTurnStrategy } = require("../../extensionHost/interactiveTurnZcode") as typeof import("../../extensionHost/interactiveTurnZcode");
const runnerModule = require("../../interactive/zcodeRunner") as typeof import("../../interactive/zcodeRunner");
const { ZcodeInteractiveRunner } = runnerModule;

async function fixture(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "zcode-candidate-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, "workspace");
  await fs.mkdir(workspace);
  const cwd = await fs.realpath(workspace);
  const storesPath = path.join(root, "stores");
  await fs.mkdir(storesPath);
  const stores = await fs.realpath(storesPath);
  const abort = new AbortController();
  const state = { revision: "a1", profile: createZcodeExampleText(), checks: 0 };
  const packageRoot = path.join(root, "cli");
  const bin = path.join(packageRoot, "bin", "zcode.js");
  await fs.mkdir(path.dirname(bin), { recursive: true });
  const versionScript = "#!/bin/sh\nprintf '%s\\n' 'zcode-app-cli 4.2.0-54' 'zcode-runtime 0.18.4'\n";
  await fs.writeFile(bin, versionScript, { mode: 0o700 });
  await fs.writeFile(path.join(packageRoot, "package.json"), JSON.stringify({
    name: "zcode-app-cli", version: "4.2.0-54", bin: { zcode: "bin/zcode.js" },
  }));
  const command = await fs.realpath(bin);
  const request: ZcodeDelegationLaunchInput = {
    cwd, command, executableSearchPath: path.dirname(process.execPath),
    boundary: { kind: "read-only" }, workspaceKey: "test-workspace", configId: "test-profile",
    profileRevision: state.revision, scratchRoot: stores, signal: abort.signal, isCurrent: () => !abort.signal.aborted,
    readSelection: async () => ({ configId: "test-profile", revision: state.revision, ready: true }),
    readProfile: async id => ({ id, configContent: state.profile }),
    recheckGrant: async () => { state.checks += 1; },
  };
  const prepare = async () => {
    const launch = await prepareZcodeInteractiveLaunch({
      interactiveMode: "coding", selectedModel: null, thinkingMode: "high", delegation: request,
      parentEnv: { PATH: "somewhere", ZCODE_CLI_SETTINGS_FILE: path.join(cwd, "foreign-config") },
    });
    assert.ok(launch.delegation);
    return { ...launch, delegation: launch.delegation };
  };
  return { request, prepare, root, stores, abort, state, bin, versionScript };
}

function nativeProcess(cwd: string) {
  const child = new FakeZcode();
  const close = new Promise<void>(resolve => child.once("close", resolve));
  child.stdin.once("end", () => child.exit(0));
  const messages: unknown[] = [];
  const snapshot = {
    protocol: { name: "ZCode Protocol", version: 1 },
    session: { sessionId: "sess_child", sessionKind: "interactive", status: "idle", workspace: { workspacePath: cwd, workspaceKey: cwd } },
    projection: { sessionId: "unknown", turnCount: 0, status: "idle", pendingPermissions: [], activeToolCalls: [], backgroundJobs: [] },
    runtime: { pendingRequestIds: [] },
    messages,
    settings: {
      mode: { current: "guarded" }, model: { current: { providerId: "local-glm", modelId: "glm-5.3-flash" }, available: [] },
      thoughtLevel: { current: ZCODE_EXAMPLE_REASONING_LEVEL, enabled: true, available: [{ value: ZCODE_EXAMPLE_REASONING_LEVEL }] },
    },
  };
  const tools = ["mcp__vibe_readonly_files__read_file", "mcp__vibe_readonly_files__grep"];
  const subscription = { sessionId: "sess_child" };
  const composition = {
    sessionId: "sess_child", phase: "draft-preview", model: { ...snapshot.settings.model.current },
    categories: [{ id: "mcp_tool_schemas", tokens: 1, chars: 1, items: tools.map(name => ({ name })) }],
  };
  const processes = [{ serverName: "vibe_readonly_files", mcpSource: "custom", pid: 123 }];
  const receipt = { workspace: cwd, pid: 123 };
  const events = [
    { kind: "session_startup", sessionId: "sess_child", configuredCount: 1, connectedCount: 0, processCount: 0 },
    { kind: "process_start", mcpSource: "custom", mcpIsolation: "session" },
  ];
  child.responseForRequest = ({ method }) => {
    switch (method) {
      case "session/create": return { snapshot };
      case "session/subscribe": return subscription;
      case "session/read": return { snapshot };
      case "v4/conversation/contextComposition":
        for (const params of events) child.stdout.write(`${JSON.stringify({ method: "process/mcpTelemetry", params })}\n`);
        return { composition };
      case "process/childProcesses": {
        const create = child.requests.find(item => item.method === "session/create");
        const servers = create?.params.mcpServers as Array<{ args: string[] }>;
        writeFileSync(servers[0].args[2], JSON.stringify(receipt), { flag: "wx" });
        return { processes };
      }
      default: return undefined;
    }
  };
  return { child, snapshot, close, subscription, composition, processes, receipt, events };
}

async function makeRunner(t: test.TestContext) {
  const f = await fixture(t);
  const launch = await f.prepare();
  const native = nativeProcess(f.request.cwd);
  let environment: NodeJS.ProcessEnv | undefined;
  const runner = new ZcodeInteractiveRunner({
    ...launch, cwd: f.request.cwd, command: f.request.command, model: launch.modelRef, thinkingMode: launch.thinkingValue,
    spawnImpl: (command, args, options) => {
      assert.equal(command, f.request.command);
      assert.deepEqual(args, ["app-server", "--stdio"]);
      environment = options.env;
      return native.child;
    },
  });
  t.after(() => runner.dispose());
  return {
    ...f, ...native, runner, launch,
    environment: () => { assert.ok(environment); return environment; },
  };
}

test("ZCode candidate captures a separate empty, guarded session and refuses to send through it", async t => {
  const f = await makeRunner(t);
  assert.equal((await f.runner.start()).resumed, false);
  assert.equal(f.runner.isReusable(), false);
  await assert.rejects(f.runner.start(), { code: "PERMISSION_UNAVAILABLE" });
  const create = f.child.requests[0];
  assert.equal(create.method, "session/create");
  assert.equal(create.params.mode, "guarded");
  assert.deepEqual(create.params.toolAllowlist, ["mcp__vibe_readonly_files__read_file", "mcp__vibe_readonly_files__grep"]);
  const servers = create.params.mcpServers as Array<{ cwd: string; args: string[]; isolation: string }>;
  assert.equal(servers.length, 1);
  assert.equal(servers[0].cwd, f.request.cwd);
  assert.equal(servers[0].args.at(-1), f.request.cwd);
  assert.equal(servers[0].isolation, "session");

  const env = f.environment();
  assert.ok(env.HOME && env.ZCODE_CLI_SETTINGS_FILE && env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE);
  assert.equal(path.dirname(path.dirname(env.HOME)), f.stores);
  assert.equal(await fs.stat(env.ZCODE_SESSION_DB_PATH!).catch(() => undefined), undefined);
  const settings = JSON.parse(await fs.readFile(env.ZCODE_CLI_SETTINGS_FILE, "utf8"));
  assert.equal(settings.plugins.enabled, false);
  assert.deepEqual(await fs.readdir(settings.storage.dir), []);
  const doc = createZcodeExampleDocument();
  await fs.writeFile(env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE, JSON.stringify({ config: doc.config, schemaVersion: 1 }));
  assert.equal((await f.runner.verifyDelegationBeforeSend()).thinking, "high");
  assert.equal(f.state.checks, 3);
  await assert.rejects(f.runner.prompt("must never appear in stdio"), { code: "PERMISSION_UNAVAILABLE" });
  await f.close;
  assert.deepEqual(f.child.requests.map(item => item.method), [
    "session/create", "session/subscribe", "session/read", "v4/conversation/contextComposition",
    "process/childProcesses", "session/close",
  ]);
  assert.deepEqual(await fs.readdir(f.stores), []);
});

test("ZCode candidate drops cwd-relative PATH entries and rejects a missing absolute search path", async t => {
  const f = await fixture(t);
  f.request.executableSearchPath = ["", ".", "workspace-bin"].join(path.delimiter);
  await assert.rejects(f.prepare(), { code: "PERMISSION_UNAVAILABLE" });
  const absoluteDirectories = [path.dirname(process.execPath), path.join(f.root, "another bin")];
  f.request.executableSearchPath = ["", absoluteDirectories[0], ".", "workspace-bin", absoluteDirectories[1], ""]
    .join(path.delimiter);
  const launch = await f.prepare();
  const lease = launch.delegation.claim();
  t.after(() => lease.dispose());
  const { env } = await lease.ready;
  assert.equal(env.PATH, absoluteDirectories.join(path.delimiter));
  await lease.dispose();
  assert.deepEqual(await fs.readdir(f.stores), []);
});

test("ZCode candidate rejects write authorization and stale profile before spawning", async t => {
  const f = await fixture(t);
  f.request.boundary = { kind: "workspace-write" };
  await assert.rejects(f.prepare(), { code: "PERMISSION_UNAVAILABLE" });
  f.request.boundary = { kind: "read-only" };
  await assert.rejects(prepareZcodeInteractiveLaunch({
    interactiveMode: "coding", selectedModel: null, thinkingMode: "high",
    delegation: { ...f.request, scratchRoot: f.request.cwd },
  }), { code: "PERMISSION_UNAVAILABLE" });
  const launch = await f.prepare();
  f.state.revision = "changed";
  const runner = new ZcodeInteractiveRunner({
    ...launch, cwd: f.request.cwd, command: f.request.command, model: launch.modelRef, thinkingMode: launch.thinkingValue,
    spawnImpl: () => assert.fail("stale launch spawned"),
  });
  await assert.rejects(runner.start(), { code: "STALE_OPTIONS" });
  assert.deepEqual(await fs.readdir(f.stores), []);
});

for (const drift of ["workspace", "retained message", "model", "thought", "provider file", "trust store", "grant"] as const) {
  test(`ZCode candidate fails closed on ${drift} before the first send`, async t => {
    const f = await makeRunner(t);
    const revoke = drift === "grant";
    if (revoke) {
      // The callback is captured at prepare time so create a new bound launch below.
      let checks = 0;
      f.request.recheckGrant = async () => {
        if (++checks > 1) throw Object.assign(new Error("revoked"), { code: "NOT_AUTHORIZED" });
      };
    }
    const launch = revoke ? await f.prepare() : f.launch;
    const runner = revoke ? new ZcodeInteractiveRunner({
      ...launch, cwd: f.request.cwd, command: f.request.command, model: launch.modelRef, thinkingMode: launch.thinkingValue,
      spawnImpl: () => f.child,
    }) : f.runner;
    t.after(() => runner.dispose());
    await runner.start();
    if (drift === "workspace") f.snapshot.session.workspace.workspacePath += "-other";
    if (drift === "retained message") f.snapshot.messages.push({});
    if (drift === "model") f.snapshot.settings.model.current.modelId = "other";
    if (drift === "thought") f.snapshot.settings.thoughtLevel.current = "low";
    if (drift === "provider file") await fs.writeFile(f.environment().ZCODE_PERSONAL_PROVIDER_CONFIG_FILE!, "{}");
    if (drift === "trust store") {
      const file = f.environment().ZCODE_CLI_SETTINGS_FILE!;
      const settings = JSON.parse(await fs.readFile(file, "utf8"));
      await fs.writeFile(path.join(settings.storage.dir, "unexpected-trust"), "");
    }
    await assert.rejects(runner.verifyDelegationBeforeSend(), { code: revoke ? "NOT_AUTHORIZED" : "PERMISSION_UNAVAILABLE" });
    await f.close;
    assert.equal(f.child.requests.filter(item => item.method === "session/close").length, 1);
    assert.ok(!f.child.requests.some(item => item.method === "session/send"));
    assert.deepEqual(await fs.readdir(f.stores), []);
  });
}

test("ZCode candidate cancellation closes the native session and removes its stores", async t => {
  const f = await makeRunner(t);
  await f.runner.start();
  f.abort.abort();
  await f.runner.dispose();
  await f.close;
  assert.equal(f.child.requests.at(-1)?.method, "session/close");
  assert.deepEqual(await fs.readdir(f.stores), []);
});

test("ZCode candidate stops while waiting for the grant and never starts a process", async t => {
  const f = await fixture(t);
  let onGrantCheck!: () => void;
  const checking = new Promise<void>(resolve => { onGrantCheck = resolve; });
  f.request.recheckGrant = () => {
    onGrantCheck();
    return new Promise<void>(() => {});
  };
  const launch = await f.prepare();
  const runner = new ZcodeInteractiveRunner({
    ...launch, cwd: f.request.cwd, command: f.request.command, model: launch.modelRef, thinkingMode: launch.thinkingValue,
    spawnImpl: () => assert.fail("stopped launch spawned"),
  });
  const starting = assert.rejects(runner.start(), { code: "STALE_OPTIONS" });
  await checking;
  runner.cancelTurn();
  await starting;
  await runner.dispose();
  assert.deepEqual(await fs.readdir(f.stores), []);
});

test("ZCode interactive strategy reaches its pre-send refusal without promoting the candidate session", async t => {
  const f = await fixture(t);
  const launch = await f.prepare();
  const { child, close } = nativeProcess(f.request.cwd);
  runnerModule.ZcodeInteractiveRunner = class extends ZcodeInteractiveRunner {
    constructor(options: ZcodeRunnerOptions) {
      super({ ...options, spawnImpl: () => child });
    }
  };
  t.after(() => { runnerModule.ZcodeInteractiveRunner = ZcodeInteractiveRunner; });
  const port = {
    cwd: f.request.cwd, commandForRunner: f.request.command, isCurrentRunActive: () => true,
    zcodeLaunch: launch, resolveInteractiveMappedId: () => null,
    setStopCurrentTurn: () => {}, syncInteractiveRunEntry: () => {},
    updateSessionForNewRun: () => assert.fail("provisional session was promoted"),
    vibeNativeTurn: {
      profile: { ...f.request, cli: "zcode" }, isCurrent: () => true, readSelection: f.request.readSelection,
      child: { model: launch.delegation.model, thinkingMode: launch.thinkingValue, verifyBeforeSend: () => assert.fail("native boundary was claimed") },
    },
  } as unknown as InteractiveTurnAttemptPort;
  await assert.rejects(createZcodeInteractiveTurnStrategy().runAttempt(port), { code: "PERMISSION_UNAVAILABLE" });
  await close;
  assert.equal(f.state.checks, 3);
  assert.deepEqual(child.requests.map(item => item.method), [
    "session/create", "session/subscribe", "session/read", "v4/conversation/contextComposition",
    "process/childProcesses", "session/close",
  ]);
  assert.deepEqual(await fs.readdir(f.stores), []);
});


test("ZCode candidate rejects an unsupported runtime before app-server spawn", async t => {
  const f = await makeRunner(t);
  await fs.writeFile(f.bin, f.versionScript.replace("0.18.4", "0.18.5"));
  await assert.rejects(f.runner.start(), { code: "PERMISSION_UNAVAILABLE", message: /CLI 和 runtime/ });
  assert.deepEqual(f.child.requests, []);
  assert.deepEqual(await fs.readdir(f.stores), []);
});

test("ZCode candidate rejects a launcher changed after the version check", async t => {
  const f = await makeRunner(t);
  await f.runner.start();
  await fs.appendFile(f.bin, "# changed after launch\n");
  await assert.rejects(f.runner.verifyDelegationBeforeSend(), {
    code: "PERMISSION_UNAVAILABLE", message: /版本核验后发生变化/,
  });
  assert.ok(!f.child.requests.some(item => item.method === "v4/conversation/contextComposition"));
  await f.close;
  assert.deepEqual(await fs.readdir(f.stores), []);
});

test("ZCode candidate requires Protocol 1 from the running app-server", async t => {
  const f = await makeRunner(t);
  f.snapshot.protocol.version = 2;
  await assert.rejects(f.runner.start(), { code: "protocol-version" });
  await f.close;
  assert.deepEqual(f.child.requests.map(item => item.method), ["session/create"]);
  assert.deepEqual(await fs.readdir(f.stores), []);
});

test("ZCode candidate requires the subscribed native session before requesting a preview", async t => {
  const f = await makeRunner(t);
  f.subscription.sessionId = "sess_different";
  await assert.rejects(f.runner.start(), { code: "PERMISSION_UNAVAILABLE", message: /subscription/ });
  await f.close;
  assert.deepEqual(f.child.requests.map(item => item.method), ["session/create", "session/subscribe", "session/close"]);
  assert.deepEqual(await fs.readdir(f.stores), []);
});

for (const fault of [
  "foreign preview", "extra tool", "other process", "wrong receipt workspace", "wrong receipt pid",
  "foreign startup event", "plugin process event", "absent process event",
] as const) {
  test(`ZCode candidate refuses ${fault} before sending`, async t => {
    const f = await makeRunner(t);
    await f.runner.start();
    if (fault === "foreign preview") f.composition.sessionId = "sess_old";
    if (fault === "extra tool") {
      f.composition.categories.push({ id: "deferred_tool_schemas", chars: 42, tokens: 10, items: [{ name: "shell" }] });
    }
    if (fault === "other process") f.processes.push({ serverName: "plugin:synthetic", mcpSource: "plugin", pid: 456 });
    if (fault === "wrong receipt workspace") f.receipt.workspace = f.root;
    if (fault === "wrong receipt pid") f.receipt.pid = 456;
    if (fault === "foreign startup event") f.events[0].sessionId = "sess_old";
    if (fault === "plugin process event") f.events.push({ kind: "process_start", mcpSource: "plugin", mcpIsolation: "session" });
    if (fault === "absent process event") f.events.pop();
    await assert.rejects(f.runner.verifyDelegationBeforeSend(), { code: "PERMISSION_UNAVAILABLE" });
    await f.close;
    assert.ok(!f.child.requests.some(item => item.method === "session/send"));
    assert.deepEqual(await fs.readdir(f.stores), []);
  });
}
