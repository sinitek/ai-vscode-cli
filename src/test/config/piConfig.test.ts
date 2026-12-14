import { strict as assert } from "node:assert";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { preparePiAgentConfig, preparePiSession, resolvePiGlobalRulesPath } from "../../config/piAgentConfig";
import {
  parsePiConfigContent, parsePiNativeDocument, resolvePiProfileConfig,
  ensurePiThinkingLevelMaps, resolvePiSessionBinding, resolvePiSessionRoot, serializePiConfigContent,
} from "../../config/piConfig";

const temporaryRoot = path.join(os.homedir(), "work", "tmp", "20261213");

async function createTemporaryHome(prefix: string): Promise<string> {
  await fs.mkdir(temporaryRoot, { recursive: true });
  return fs.mkdtemp(path.join(temporaryRoot, prefix));
}

test("Pi migrates legacy profiles without persisting the old session directory", () => {
  const parsed = parsePiConfigContent('{"schemaVersion":1,"agentDir":" ~/alt ","sessionDir":"/old","model":"provider/id","thinking":"off"}');
  assert.deepEqual(parsed, { schemaVersion: 2, agentDir: "~/alt", model: "provider/id", thinking: "off" });
  assert.deepEqual(parsePiConfigContent(serializePiConfigContent(parsed)), parsed);
});

test("Pi thinking maps force xhigh and max while preserving other model and override mappings", () => {
  const source = {
    providers: { gateway: { models: [
      { id: "reasoning", reasoning: true, thinkingLevelMap: { minimal: null, xhigh: "provider-high", max: "provider-max" } },
      { id: "plain", reasoning: false },
    ] } },
    modelOverrides: { "builtin-reasoning": { reasoning: true, thinkingLevelMap: { high: "provider-high" } } },
    customField: { retained: true },
  };
  const mapped = ensurePiThinkingLevelMaps(source);
  const providers = mapped.providers as Record<string, { models: Array<{ thinkingLevelMap: Record<string, unknown> }> }>;
  assert.deepEqual(providers.gateway.models[0].thinkingLevelMap, {
    minimal: null, xhigh: "xhigh", max: "max",
  });
  assert.deepEqual(providers.gateway.models[1].thinkingLevelMap, { xhigh: "xhigh", max: "max" });
  assert.deepEqual((mapped.modelOverrides as Record<string, { thinkingLevelMap: Record<string, unknown> }>)
    ["builtin-reasoning"].thinkingLevelMap, { high: "provider-high", xhigh: "xhigh", max: "max" });
  assert.deepEqual(mapped.customField, { retained: true });
  assert.deepEqual(source.providers.gateway.models[0].thinkingLevelMap, {
    minimal: null, xhigh: "provider-high", max: "provider-max",
  });
});

test("Pi round-trips native models, settings and MCP while preserving unmapped fields", () => {
  const fixture = {
    schemaVersion: 2,
    models: { providers: {
      openai: { models: [{ id: "gpt-5.1", reasoning: true, input: ["text", "image"] }], compat: { supportsStore: false } },
      anthropic: { models: [{ id: "claude-sonnet-4-5", thinkingLevelMap: { high: "high" } }] },
    } },
    settings: { defaultProvider: "openai", defaultModel: "gpt-5.1", compaction: { enabled: false }, skillPaths: ["skills"] },
    mcp: { autoEnableCodemode: false, mcpServers: {
      documentation: { url: "https://example.test/mcp", headers: { Authorization: "Bearer ${DOCS_TOKEN}" }, enabled: false },
      local: { command: "node", args: ["server.mjs"], cwd: "." },
    } },
  };
  const parsed = parsePiConfigContent(JSON.stringify(fixture));
  assert.deepEqual(parsed, fixture);
  assert.deepEqual(parsePiConfigContent(serializePiConfigContent(parsed)), fixture);
  assert.deepEqual(parsePiNativeDocument("settings", '{"sessionDir":"/old","theme":"dark"}'), { theme: "dark" });
});

test("Pi native settings accept only the official default thinking levels", () => {
  for (const level of ["off", "minimal", "low", "medium", "high", "xhigh", "max"]) {
    assert.equal(parsePiNativeDocument("settings", JSON.stringify({ defaultThinkingLevel: level, theme: "dark" })).defaultThinkingLevel, level);
  }
  assert.throws(() => parsePiNativeDocument("settings", '{"defaultThinkingLevel":"unsupported","theme":"dark"}'), /defaultThinkingLevel/);
});

test("Pi rejects malformed sources, ambiguous MCP services, duplicate models and profile cwd", () => {
  for (const source of ["[]", "{}", "invalid", '{"schemaVersion":3}', '{"schemaVersion":2,"cwd":"/work"}',
    '{"schemaVersion":2,"sessionDir":"/old"}', '{"schemaVersion":2,"thinking":"ultra"}']) {
    assert.throws(() => parsePiConfigContent(source));
  }
  assert.throws(() => parsePiNativeDocument("mcp", '{"mcpServers":{"bad":{"command":"npx","url":"https://example.test/"}}}'));
  assert.throws(() => parsePiNativeDocument("mcp", '{"mcpServers":{"bad":{"url":"https://example.test/","type":"sse"}}}'));
  assert.throws(() => parsePiNativeDocument("mcp", '{"mcpServers":{"one-two":{"command":"node"},"one_two":{"command":"node"}}}'));
  assert.throws(() => parsePiNativeDocument("models", '{"providers":{"openai":{"models":[{"id":"gpt-5.1"},{"id":"gpt-5.1"}]}}}'));
});

test("Pi fixed session root and Agent path expansion work for Linux, macOS and Windows", () => {
  for (const [platform, homeDir, api] of [
    ["linux", "/home/pi", path.posix], ["darwin", "/Users/pi", path.posix], ["win32", "C:\\Users\\Pi", path.win32],
  ] as const) {
    const options = { platform, homeDir };
    assert.equal(resolvePiSessionRoot(options), api.join(homeDir, ".pi", "session"));
    const profile = resolvePiProfileConfig('{"schemaVersion":1,"agentDir":"~/alternate","sessionDir":"ignored"}', options);
    assert.equal(profile.agentDir, api.join(homeDir, "alternate"));
    assert.equal(profile.sessionDir, api.join(homeDir, ".pi", "session"));
    const scope = { profileId: "a", workspace: api.join(homeDir, "workspace"), cwd: api.join(homeDir, "workspace"), conversationId: "chat" };
    const binding = resolvePiSessionBinding(scope, options);
    const mapped = api.join(binding.sessionDir, "native.jsonl");
    assert.deepEqual(resolvePiSessionBinding({ ...scope, mappedSessionPath: mapped }, options),
      { sessionDir: binding.sessionDir, sessionPath: mapped });
    assert.equal(resolvePiSessionBinding({ ...scope, profileId: "b", mappedSessionPath: mapped }, options).sessionPath, null);
    assert.equal(resolvePiSessionBinding({ ...scope, workspace: api.join(homeDir, "other"), mappedSessionPath: mapped }, options).sessionPath, null);
  }
});

test("Pi task scope is stable across execution directory changes and rejects another task's session", async () => {
  const homeDir = await createTemporaryHome("pi-binding-");
  try {
    const scope = { profileId: "example", cwd: path.join(homeDir, "temporary1"), workspace: path.join(homeDir, "repo"),
      task: ["parent", "subtask", "member-1", "attempt-1"], conversationId: "tab-a" };
    const initial = await preparePiSession(scope, { homeDir });
    const session = path.join(initial.sessionDir, "native.jsonl");
    await fs.mkdir(initial.sessionDir, { recursive: true });
    await fs.writeFile(session, JSON.stringify({ type: "session", cwd: scope.cwd }) + "\n");
    assert.deepEqual(await preparePiSession(scope, { homeDir }), {
      sessionDir: initial.sessionDir, sessionPath: session, fork: false,
    });
    const restarted = await preparePiSession({ ...scope, cwd: path.join(homeDir, "temporary2") }, { homeDir });
    assert.deepEqual(restarted, { sessionDir: initial.sessionDir, sessionPath: session, fork: true });
    const distinct = await preparePiSession({ ...scope, task: ["parent", "subtask", "member-2", "attempt-1"], mappedSessionPath: session }, { homeDir });
    assert.notEqual(initial.sessionDir, distinct.sessionDir);
    assert.equal(distinct.sessionPath, null);
    assert.ok(initial.sessionDir.startsWith(resolvePiSessionRoot({ homeDir }) + path.sep));
  } finally {
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("Pi global context rules stay in the native Agent directory and fingerprint effective precedence", async () => {
  const homeDir = await createTemporaryHome("pi-global-rules-");
  try {
    const agentDir = path.join(homeDir, "agent");
    await fs.mkdir(agentDir);
    const profile = JSON.stringify({ schemaVersion: 2, agentDir });
    const first = await preparePiAgentConfig(profile, "profile-a", { homeDir });
    assert.equal(first.agentDir, agentDir);
    assert.equal(await resolvePiGlobalRulesPath(agentDir), path.join(agentDir, "AGENTS.md"));
    await fs.writeFile(path.join(agentDir, "AGENTS.md"), "第一版");
    const second = await preparePiAgentConfig(profile, "profile-a", { homeDir });
    assert.equal(second.agentDir, agentDir);
    assert.notEqual(second.globalRulesFingerprint, first.globalRulesFingerprint);
    assert.equal(await resolvePiGlobalRulesPath(agentDir), path.join(agentDir, "AGENTS.md"));
    await fs.writeFile(path.join(agentDir, "AGENTS.override.md"), "优先生效");
    const override = await preparePiAgentConfig(profile, "profile-a", { homeDir });
    assert.notEqual(override.globalRulesFingerprint, second.globalRulesFingerprint);
    assert.equal(await resolvePiGlobalRulesPath(agentDir), path.join(agentDir, "AGENTS.override.md"));
    await fs.rm(path.join(agentDir, "AGENTS.override.md"));
    await fs.rm(path.join(agentDir, "AGENTS.md"));
    await fs.writeFile(path.join(agentDir, "AGENTS.MD"), "大写规则");
    assert.equal(await resolvePiGlobalRulesPath(agentDir), path.join(agentDir, process.platform === "darwin" ? "AGENTS.md" : "AGENTS.MD"));
    const uppercase = await preparePiAgentConfig(profile, "profile-a", { homeDir });
    assert.notEqual(uppercase.globalRulesFingerprint, override.globalRulesFingerprint);
    await fs.writeFile(path.join(agentDir, "CLAUDE.md"), "较低优先级规则");
    assert.equal((await preparePiAgentConfig(profile, "profile-a", { homeDir })).globalRulesFingerprint,
      uppercase.globalRulesFingerprint, "editing a lower-priority file must not restart Pi");
  } finally {
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});

test("Pi materializes independent native config revisions and leaves source Agent files intact", async () => {
  const homeDir = await createTemporaryHome("pi-agent-config-");
  try {
    const agentDir = path.join(homeDir, "agent");
    await fs.mkdir(agentDir);
    await fs.writeFile(path.join(agentDir, "models.json"), '{"providers":{"openai":{}}}');
    await fs.writeFile(path.join(agentDir, "settings.json"), '{"theme":"dark"}');
    await fs.writeFile(path.join(agentDir, "AGENTS.md"), "第一版全局规则");
    await fs.writeFile(path.join(agentDir, "auth.json"), '{}');
    const first = JSON.stringify({ schemaVersion: 2, agentDir, models: { providers: {
      openai: { models: [{ id: "gpt-5.1" }] },
    } } });
    const second = JSON.stringify({ schemaVersion: 2, agentDir, models: { providers: {
      anthropic: { models: [{ id: "claude-sonnet-4-5" }] },
    } } });
    const [a, again, b] = await Promise.all([
      preparePiAgentConfig(first, "a", { homeDir }), preparePiAgentConfig(first, "a", { homeDir }),
      preparePiAgentConfig(second, "b", { homeDir }),
    ]);
    assert.equal(a.agentDir, again.agentDir);
    assert.notEqual(a.agentDir, b.agentDir);
    assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(path.join(a.agentDir, "models.json"), "utf8")).providers), ["openai"]);
    assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(path.join(b.agentDir, "models.json"), "utf8")).providers), ["anthropic"]);
    assert.equal(await fs.readFile(path.join(agentDir, "models.json"), "utf8"), '{"providers":{"openai":{}}}');
    assert.equal(await fs.readFile(path.join(a.agentDir, "settings.json"), "utf8"), '{"theme":"dark"}');
    assert.equal(await fs.readFile(path.join(a.agentDir, "AGENTS.md"), "utf8"), "第一版全局规则");
    assert.notEqual(await fs.realpath(path.join(a.agentDir, "AGENTS.md")), await fs.realpath(path.join(agentDir, "AGENTS.md")));
    assert.equal((await fs.stat(path.join(a.agentDir, "auth.json")).catch(() => fs.stat(path.join(agentDir, "auth.json")))).ino,
      (await fs.stat(path.join(agentDir, "auth.json"))).ino);

    const revisionParent = path.dirname(a.agentDir);
    const revisionDirectories = async () => (await fs.readdir(revisionParent, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith(".prepare-"))
      .map((entry) => entry.name).sort();
    const originalRevisions = await revisionDirectories();
    await fs.utimes(revisionParent, 1000000000, 1000000000);
    const readyMtime = (await fs.stat(revisionParent)).mtimeMs;
    assert.deepEqual(await preparePiAgentConfig(first, "a", { homeDir }), a);
    assert.equal((await fs.stat(revisionParent)).mtimeMs, readyMtime, "reuse must skip staging writes");

    for (const name of ["mcp.log", "mcp.log.1"]) {
      const logPath = path.join(agentDir, name);
      await fs.writeFile(logPath, "volatile log content");
      assert.equal((await preparePiAgentConfig(first, "a", { homeDir })).agentDir, a.agentDir);
      await fs.rm(logPath);
      assert.equal((await preparePiAgentConfig(first, "a", { homeDir })).agentDir, a.agentDir);
    }
    assert.deepEqual(await revisionDirectories(), originalRevisions, "excluded logs must not publish revisions");

    const skills = path.join(agentDir, "skills");
    await fs.mkdir(skills);
    const withSkills = await preparePiAgentConfig(first, "a", { homeDir });
    assert.notEqual(withSkills.agentDir, a.agentDir);
    assert.equal(await fs.realpath(path.join(withSkills.agentDir, "skills")), await fs.realpath(skills));
    assert.equal(await fs.readFile(path.join(a.agentDir, "settings.json"), "utf8"), '{"theme":"dark"}');

    await fs.rm(skills, { recursive: true });
    const withoutSkills = await preparePiAgentConfig(first, "a", { homeDir });
    assert.notEqual(withoutSkills.agentDir, withSkills.agentDir);
    await assert.rejects(fs.lstat(path.join(withoutSkills.agentDir, "skills")), { code: "ENOENT" });

    await fs.writeFile(path.join(agentDir, "settings.json"), '{"theme":"light"}');
    const updated = await preparePiAgentConfig(first, "a", { homeDir });
    assert.notEqual(updated.agentDir, withoutSkills.agentDir);
    assert.equal(await fs.readFile(path.join(updated.agentDir, "settings.json"), "utf8"), '{"theme":"light"}');

    await fs.writeFile(path.join(agentDir, "AGENTS.md"), "修改后的全局规则");
    const changedRules = await preparePiAgentConfig(first, "a", { homeDir });
    assert.notEqual(changedRules.agentDir, updated.agentDir);
    assert.equal(await fs.readFile(path.join(changedRules.agentDir, "AGENTS.md"), "utf8"), "修改后的全局规则");

    const changedOverride = JSON.stringify({ schemaVersion: 2, agentDir, models: { providers: {
      openai: { models: [{ id: "gpt-5.2" }] },
    } } });
    const updatedOverride = await preparePiAgentConfig(changedOverride, "a", { homeDir });
    assert.notEqual(updatedOverride.agentDir, updated.agentDir);
    assert.equal(JSON.parse(await fs.readFile(path.join(updatedOverride.agentDir, "models.json"), "utf8"))
      .providers.openai.models[0].id, "gpt-5.2");
  } finally {
    await fs.rm(homeDir, { recursive: true, force: true });
  }
});
