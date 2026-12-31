import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const {
  createInteractiveLaunchStrategies,
  isInteractiveLaunchCli,
  resolveClaudeInteractiveEntrypoint,
  resolvePromptExecutionMode,
  supportsInteractiveLaunch,
} = require("../../extensionHost/interactiveLaunchStrategy") as typeof import("../../extensionHost/interactiveLaunchStrategy");

const input = {
  requestedModel: "requested-model",
  selectedModel: "selected-model",
  thinkingMode: "off" as const,
  interactiveMode: "coding" as const,
  imagePaths: ["/tmp/prompt.png"],
  sessionId: null,
  tabId: "tab-1",
};

test("launch registry is exhaustive for interactive CLIs and excludes OpenCode", async () => {
  const resolved: string[] = [];
  const strategies = createInteractiveLaunchStrategies({
    getEffectiveCliArgs: (cli) => [`configured-${cli}`],
    getPiProfileForRun: async () => ({ agentDir: "/profile/agent", sessionDir: "/profile/sessions", model: "provider/model", thinking: "high" }),
    resolveGrokModelForRun: async (model) => { resolved.push(`grok:${model}`); return "grok-wire"; },
    resolveDshModelWireForRun: async (model) => { resolved.push(`dsh:${model}`); return "dsh-wire"; },
    prepareDshInteractiveLaunch: async () => ({ agentArgs: ["--dsh"], env: { DSH: "1" }, isolatedHome: "/tmp/dsh" }),
    resolveKimiModelWireForRun: async (model) => { resolved.push(`kimi:${model}`); return "kimi-wire"; },
    prepareKimiInteractiveLaunch: async () => ({ agentArgs: ["--kimi"], env: { KIMI: "1" }, modeId: "coding", modelAlias: "kimi-wire", thinkingValue: null }),
    resolveZcodeModelWireForRun: async (model) => { resolved.push(`zcode:${model}`); return "zcode-wire"; },
    prepareZcodeInteractiveLaunch: async () => ({ agentArgs: ["--zcode"], env: { ZCODE: "1" }, modeId: "yolo", modelRef: "zcode-wire", thinkingValue: null }),
  });
  assert.deepEqual(Object.keys(strategies).sort(), ["claude", "codex", "dsh", "grok", "kimi-code", "pi", "zcode"]);
  assert.equal(isInteractiveLaunchCli("opencode", strategies), false);
  assert.deepEqual(await strategies.codex.prepare(input), {
    cli: "codex", command: "codex", commandForRunner: "codex", args: ["--model", "selected-model", "--skip-git-repo-check", "--image", "/tmp/prompt.png"],
  });
  const claude = await strategies.claude.prepare(input);
  assert.equal(claude.cli, "claude");
  assert.equal(typeof claude.command, "string");
  assert.deepEqual(claude.args, ["configured-claude"]);
  assert.equal(claude.commandForRunner, claude.claudeEntrypoint);
  assert.equal(claude.startupLog?.entrypoint, claude.claudeEntrypoint);
  assert.equal(claude.startupLog?.execPath, process.execPath);
  const grokModel = await strategies.grok.resolveModel?.(input.requestedModel);
  const grok = await strategies.grok.prepare({ ...input, selectedModel: grokModel ?? input.selectedModel });
  assert.equal(grok.cli, "grok");
  assert.deepEqual(grok.grokAgentArgs, []);
  assert.equal(grok.args.includes("grok-wire"), true);
  const dsh = await strategies.dsh.prepare(input);
  assert.deepEqual(dsh.args, ["--dsh"]);
  assert.equal(dsh.dshModelWire, "dsh-wire");
  const kimi = await strategies["kimi-code"].prepare(input);
  assert.deepEqual(kimi.args, ["--kimi"]);
  assert.equal(kimi.kimiModelWire, "kimi-wire");
  const zcode = await strategies.zcode.prepare(input);
  assert.deepEqual(zcode.args, ["--zcode"]);
  assert.equal(zcode.zcodeModelWire, "zcode-wire");
  const pi = await strategies.pi.prepare({ ...input, activeConfigId: "profile-1" });
  assert.equal(pi.cli, "pi");
  assert.deepEqual(pi.args, ["--session-dir", "/profile/sessions", "--model", "selected-model", "--thinking", "high"]);
  assert.deepEqual(pi.piEnvOverrides, { PI_CODING_AGENT_DIR: "/profile/agent" });
  assert.deepEqual(resolved, ["grok:requested-model", "dsh:requested-model", "kimi:requested-model", "zcode:requested-model"]);
});

test("delegated ZCode uses the resolved absolute entrypoint while ordinary runs keep the configured command", async (context) => {
  const cliConfig = require("../../cli/config") as typeof import("../../cli/config");
  const commandResolution = require("../../cli/commandResolution") as typeof import("../../cli/commandResolution");
  const configuredCommand = "zcode";
  const resolvedEntrypoint = process.execPath;
  context.mock.method(cliConfig, "getZcodeCommand", () => configuredCommand);
  context.mock.method(commandResolution, "resolveCliCommand", (command: string) => command === configuredCommand
    ? { command: resolvedEntrypoint, resolvedFrom: "fixture" }
    : null);
  const strategies = createInteractiveLaunchStrategies({
    getEffectiveCliArgs: () => [],
    resolveZcodeModelWireForRun: async () => "model-wire",
    prepareZcodeInteractiveLaunch: async () => ({
      agentArgs: [], env: {}, modeId: "guarded", modelRef: "model-wire", thinkingValue: null,
    }),
    resolveZcodeDelegationLaunch: async () => ({
      boundary: { kind: "read-only" }, workspaceKey: "workspace", cwd: process.cwd(),
      configId: "profile", profileRevision: "revision", scratchRoot: process.cwd(), command: resolvedEntrypoint,
      executableSearchPath: process.env.PATH ?? "", signal: new AbortController().signal,
      isCurrent: () => true, readSelection: async () => ({ ready: true, configId: "profile", revision: "revision" }),
      readProfile: async () => null, recheckGrant: async () => undefined,
    }),
  });

  const ordinary = await strategies.zcode.prepare(input);
  assert.equal(ordinary.command, configuredCommand);
  assert.equal(ordinary.commandForRunner, configuredCommand);

  const delegated = await strategies.zcode.prepare({
    ...input,
    sessionId: null,
    vibeChild: {
      workspaceKey: "workspace", cwd: process.cwd(), configId: "profile", profileRevision: "revision",
      permission: "read", boundary: { kind: "read-only" },
    },
  });
  assert.equal(delegated.command, configuredCommand);
  assert.equal(delegated.commandForRunner, resolvedEntrypoint);
});

test("Grok Vibe launch requires a native sandbox resolver and passes its selected profile", async () => {
  const seen: unknown[] = [];
  const strategies = createInteractiveLaunchStrategies({
    getEffectiveCliArgs: () => [],
    resolveGrokModelForRun: async () => "grok-effective-model",
    resolveGrokDelegationLaunch: async (request) => {
      seen.push(request);
      return { model: "grok-effective-model", sandboxProfile: "read-only" };
    },
  });

  const vibeChild = {
    workspaceKey: "test-workspace",
    cwd: process.cwd(),
    configId: "grok-profile",
    boundary: { kind: "read-only" as const },
    permission: "read" as const,
    recheckGrant: async () => "still-authorized",
    profileRevision: undefined,
  };
  assert.equal(strategies.grok.supportsVibeChild, true);
  const child = await strategies.grok.prepare({ ...input, vibeChild });

  assert.deepEqual(seen, [{
    workspaceKey: "test-workspace",
    cwd: process.cwd(),
    configId: "grok-profile",
    boundary: { kind: "read-only" },
    model: "selected-model",
    thinkingMode: "off",
  }]);
  assert.equal(child.sandboxProfile, "read-only");
  assert.equal(child.args.includes("grok-effective-model"), true);

  const unavailable = createInteractiveLaunchStrategies({ getEffectiveCliArgs: () => [] });
  assert.equal(unavailable.grok.supportsVibeChild, false);
  await assert.rejects(
    async () => unavailable.grok.prepare({ ...input, vibeChild }),
    (error: unknown) => (error as { code?: string }).code === "PERMISSION_UNAVAILABLE",
  );
});

test("DSH Vibe launch resolves the delegated profile model and prepares a profile-bound isolated home", async () => {
  const resolved: Array<{ model: string | null; configId?: string | null }> = [];
  const prepared: Array<{ sessionKey: string; expectedProfileId?: string }> = [];
  const strategies = createInteractiveLaunchStrategies({
    getEffectiveCliArgs: () => [],
    resolveDshModelWireForRun: async (model, configId) => {
      resolved.push({ model, configId });
      return "provider/model-wire";
    },
    prepareDshInteractiveLaunch: async (options) => {
      prepared.push(options);
      return { agentArgs: ["--patch", "/isolated/profile.yaml"], env: { DSH_HOME: "/isolated/home" }, isolatedHome: "/isolated/home" };
    },
  });
  const child = await strategies.dsh.prepare({
    ...input,
    requestedModel: "delegated-model",
    sessionId: null,
    tabId: "child-tab",
    vibeChild: {
      workspaceKey: "test-workspace", cwd: process.cwd(), configId: "dsh-profile-a",
      boundary: { kind: "read-only" },
    },
  });

  assert.equal(child.dshModelWire, "provider/model-wire");
  assert.deepEqual(child.args, ["--patch", "/isolated/profile.yaml"]);
  assert.deepEqual(resolved, [{ model: "delegated-model", configId: "dsh-profile-a" }]);
  assert.deepEqual(prepared, [{ sessionKey: "child-tab", expectedProfileId: "dsh-profile-a" }]);
});

test("Pi launch scopes native session arguments to host workspace and Loop task identity", async () => {
  const strategies = createInteractiveLaunchStrategies({
    getEffectiveCliArgs: () => [],
    getPiProfileForRun: async () => ({ agentDir: "/pi-agent", sessionDir: "/unused-profile-path" }),
  });
  const chat = { cwd: "/project", workspace: "/project", profileId: "profile-a", conversationId: "chat-a" };
  const first = await strategies.pi.prepare({ ...input, selectedModel: null, piSessionScope: chat });
  assert.ok(first.piSession?.sessionDir.includes(".pi"));
  assert.deepEqual(first.args, ["--session-dir", first.piSession!.sessionDir]);
  const loop = { ...chat, cwd: "/loop-run-a", task: ["loop", "subtask", "a", "attempt"] };
  const second = await strategies.pi.prepare({ ...input, explicitThinking: true, piSessionScope: loop });
  const resumed = await strategies.pi.prepare({ ...input, piSessionScope: { ...loop, cwd: "/loop-run-b" } });
  assert.notEqual(first.piSession?.sessionDir, second.piSession?.sessionDir);
  assert.equal(second.piSession?.sessionDir, resumed.piSession?.sessionDir);
  assert.deepEqual(second.args.slice(-2), ["--thinking", "off"]);
  const ultra = await strategies.pi.prepare({ ...input, explicitThinking: true, thinkingMode: "ultra", piSessionScope: loop });
  assert.deepEqual(ultra.args.slice(-2), ["--thinking", "max"]);
});

test("Claude bundled entrypoint is selected only for Windows cmd and bat commands", () => {
  let bundledLookups = 0;
  const lookup = () => { bundledLookups += 1; return "/sdk/cli.js"; };
  assert.equal(resolveClaudeInteractiveEntrypoint("C:\\tools\\claude.CMD", "win32", lookup), "/sdk/cli.js");
  assert.equal(resolveClaudeInteractiveEntrypoint("claude.bat", "win32", lookup), "/sdk/cli.js");
  assert.equal(resolveClaudeInteractiveEntrypoint("claude.exe", "win32", lookup), "claude.exe");
  assert.equal(resolveClaudeInteractiveEntrypoint("claude.cmd", "darwin", lookup), "claude.cmd");
  assert.equal(resolveClaudeInteractiveEntrypoint(undefined, "win32", lookup), undefined);
  assert.equal(bundledLookups, 2);
});

test("production prompt route helper preserves first-main and OpenCode mode reachability", () => {
  for (const cli of ["codex", "claude", "grok", "dsh", "kimi-code", "zcode"] as const) {
    assert.equal(supportsInteractiveLaunch(cli), true);
    assert.equal(resolvePromptExecutionMode(cli, true), "interactive");
    assert.equal(resolvePromptExecutionMode(cli, false, true), "interactive");
  }
  assert.equal(supportsInteractiveLaunch("opencode"), false);
  assert.equal(resolvePromptExecutionMode("opencode", false), "one-shot");
  assert.equal(resolvePromptExecutionMode("opencode", true), "parallel");
  assert.throws(() => resolvePromptExecutionMode("opencode", false, true), /First main run requires interactive execution/);
});
