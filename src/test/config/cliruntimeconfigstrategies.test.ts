import test = require("node:test");
import assert = require("node:assert/strict");
import { t } from "../../i18n";
import {
  createCliRuntimeConfigStrategies,
  type CliRuntimeConfigIoPorts,
} from "../../config/cliRuntimeConfigStrategies";
import type { ApplyPayload, CurrentConfigPlatform } from "../../config/types";
import { createKimiCodeDefaultConfigText } from "../../config/kimiCodeConfig";
import { createZcodeExampleText } from "../../config/zcodeConfig";

test("runtime config writers check before writing, skip equal content and reject unreadable or unapplied files", async (context) => {
  for (const cli of ["claude", "codex", "opencode", "grok", "dsh", "kimi-code", "zcode"] as const) {
    await context.test(cli, async () => {
      const ports = createPorts();
      let content = "";
      let auth = "{}";
      let writes = 0;
      let readFails = false;
      let ignoreWrite = false;
      const read = async () => {
        if (readFails) { throw new Error("读取失败"); }
        return content;
      };
      const write = async (next: string) => {
        writes += 1;
        if (!ignoreWrite) { content = next; }
      };
      ports.claude.readClaudeConfig = read;
      ports.claude.writeClaudeConfig = write;
      ports.codex.readCodexConfig = async () => ({ config: await read(), auth });
      ports.codex.writeCodexConfig = async (next, nextAuth) => { await write(next); if (!ignoreWrite) { auth = nextAuth ?? auth; } };
      ports.opencode.readOpenCodeConfig = async () => ({ config: await read(), env: "" });
      ports.opencode.writeOpenCodeConfig = write;
      ports.grok.readGrokConfigText = read;
      ports.grok.writeGrokConfigText = write;
      ports.dsh.readDshConfigText = read;
      ports.dsh.writeDshConfigText = write;
      ports["kimi-code"].readKimiCodeConfigText = read;
      ports["kimi-code"].writeKimiCodeConfigText = write;
      ports["kimi-code"].createDefaultConfigText = createKimiCodeDefaultConfigText;
      ports.zcode.readZcodeConfigText = read;
      ports.zcode.writeZcodeConfigText = write;
      ports.zcode.backupZcodeConfig = async () => null;
      ports.zcode.createDefaultConfigText = createZcodeExampleText;
      const strategy = strategiesFrom(ports)[cli];
      const expected = cli === "grok" ? VALID_GROK_TOML
        : cli === "codex" ? 'model = "test"'
        : cli === "claude" || cli === "opencode" ? '{"enabled":true}'
        : strategy.fallbackInitialFields().content;
      const payload = { content: expected, authContent: "{}" };
      await strategy.apply(payload);
      assert.equal(writes, 1);
      await strategy.apply(payload);
      assert.equal(writes, 1);
      if (cli === "codex") {
        auth = '{"outdated":true}';
        await strategy.apply(payload);
        assert.equal(auth, "{}");
        assert.equal(writes, 2);
      }
      const beforeFailure = writes;
      readFails = true;
      await assert.rejects(strategy.apply(payload), /读取失败/);
      assert.equal(writes, beforeFailure);
      readFails = false;
      content = "";
      ignoreWrite = true;
      await assert.rejects(strategy.apply(payload), /未成功更新配置/);
    });
  }
});

const VALID_GROK_TOML = [
  "# keep comment",
  "[models]",
  "default = \"grok\"",
  "",
  "[model.grok]",
  "model = \"grok-4\"",
  "kept_note = \"leave-me\"",
  "",
  "[custom]",
  "kept = true",
  "",
].join("\n");

function unused(name: string): () => Promise<never> {
  return async () => {
    throw new Error(`unexpected ${name}`);
  };
}

function createPorts(): CliRuntimeConfigIoPorts {
  return {
    claude: {
      readClaudeConfig: unused("readClaudeConfig"),
      readClaudeMcpConfig: unused("readClaudeMcpConfig"),
      writeClaudeConfig: unused("writeClaudeConfig"),
      writeClaudeMcpConfig: unused("writeClaudeMcpConfig"),
      backupClaudeConfig: unused("backupClaudeConfig"),
    },
    codex: {
      readCodexConfig: unused("readCodexConfig"),
      writeCodexConfig: unused("writeCodexConfig"),
      backupCodexConfig: unused("backupCodexConfig"),
    },
    opencode: {
      readOpenCodeConfig: unused("readOpenCodeConfig"),
      writeOpenCodeConfig: unused("writeOpenCodeConfig"),
      backupOpenCodeConfig: unused("backupOpenCodeConfig"),
    },
    grok: {
      readGrokConfigText: unused("readGrokConfigText"),
      writeGrokConfigText: unused("writeGrokConfigText"),
      backupGrokConfig: unused("backupGrokConfig"),
    },
    dsh: {
      readDshConfigText: unused("readDshConfigText"),
      writeDshConfigText: unused("writeDshConfigText"),
      backupDshConfig: unused("backupDshConfig"),
    },
    "kimi-code": {
      readKimiCodeConfigText: unused("readKimiCodeConfigText"),
      writeKimiCodeConfigText: unused("writeKimiCodeConfigText"),
      backupKimiCodeConfig: unused("backupKimiCodeConfig"),
      createDefaultConfigText: () => "",
    },
    zcode: {
      readZcodeConfigText: unused("readZcodeConfigText"),
      writeZcodeConfigText: unused("writeZcodeConfigText"),
      backupZcodeConfig: unused("backupZcodeConfig"),
      createDefaultConfigText: () => "",
    },
    pi: {},
  };
}

function strategiesFrom(ports: CliRuntimeConfigIoPorts) {
  return createCliRuntimeConfigStrategies(ports);
}

test("strategy registration covers every config platform without calling IO", () => {
  const ports = createPorts();
  const strategies = strategiesFrom(ports);
  assert.deepEqual(Object.keys(strategies).sort(), [
    "claude",
    "codex",
    "dsh",
    "grok",
    "kimi-code",
    "opencode",
    "pi",
    "zcode",
  ]);
});

test("runtime config strategies expose supported and unsupported capabilities", () => {
  const strategies = strategiesFrom(createPorts());
  const unsupportedPairs: Array<[CurrentConfigPlatform, Parameters<typeof strategies.claude.getCapability>[0]]> = [
    ["codex", "separate-mcp-settings"],
    ["opencode", "separate-mcp-settings"],
    ["grok", "separate-mcp-settings"],
    ["dsh", "separate-mcp-settings"],
    ["dsh", "profile-skills"],
    ["kimi-code", "separate-mcp-settings"],
    ["kimi-code", "profile-skills"],
    ["zcode", "separate-mcp-settings"],
    ["zcode", "profile-skills"],
    ["pi", "external-config-read"],
    ["pi", "external-config-write"],
    ["pi", "external-config-backup"],
    ["pi", "separate-mcp-settings"],
    ["pi", "profile-skills"],
  ];

  for (const [cli, feature] of unsupportedPairs) {
    const capability = strategies[cli].getCapability(feature);
    assert.equal(capability.supported, false, `${cli} should mark ${feature} unsupported`);
    if (!capability.supported) {
      assert.ok(capability.reason.trim(), `${cli} should explain why ${feature} is unsupported`);
    }
  }

  for (const cli of ["claude", "codex", "opencode", "grok", "dsh", "kimi-code", "zcode", "pi"] as const) {
    assert.deepEqual(strategies[cli].getCapability("profile-selection"), { supported: true });
  }
  assert.deepEqual(strategies.claude.getCapability("separate-mcp-settings"), { supported: true });
  assert.deepEqual(strategies.codex.getCapability("external-config-write"), { supported: true });
  assert.deepEqual(strategies.pi.getCapability("profile-selection"), { supported: true });
});

test("Claude read, apply, backup, and default fields keep settings and MCP rules", async () => {
  const calls: string[] = [];
  let settings = "{\"theme\":\"dark\"}";
  let mcp = "{\"keep\":true}";
  const ports = createPorts();
  ports.claude.readClaudeConfig = async () => {
    calls.push("read-settings");
    return settings;
  };
  ports.claude.readClaudeMcpConfig = async () => {
    calls.push("read-mcp");
    return mcp;
  };
  ports.claude.writeClaudeConfig = async (content) => {
    calls.push("write-settings");
    settings = content;
  };
  ports.claude.writeClaudeMcpConfig = async (content) => {
    calls.push("write-mcp");
    mcp = content;
  };
  ports.claude.backupClaudeConfig = async () => {
    calls.push("backup");
    return ["/tmp/claude-settings.json", "/tmp/claude-mcp.json"];
  };
  const strategy = strategiesFrom(ports).claude;

  assert.deepEqual(await strategy.readCurrent(), {
    content: "{\"theme\":\"dark\"}",
    mcpContent: "{\"keep\":true}",
  });
  assert.deepEqual(await strategy.readInitialFields(), {
    content: "{\"theme\":\"dark\"}",
    mcpContent: "{\"keep\":true}",
    claudeSkills: [],
  });
  assert.deepEqual(strategy.fallbackInitialFields(), {
    content: "{}",
    mcpContent: "{}",
    claudeSkills: [],
  });
  assert.deepEqual(await strategy.backup(), ["/tmp/claude-settings.json", "/tmp/claude-mcp.json"]);

  await strategy.apply({ content: "{\"raw\":true}", claudeSkills: undefined, mcpContent: "" });
  assert.equal(settings, "{\"raw\":true}");
  assert.equal(calls.includes("write-mcp"), false);

  await strategy.apply({
    content: "{\"raw\":true}",
    claudeSkills: [{ name: "demo", path: "/tmp/demo", enabled: false }],
    mcpContent: "{\"mcpServers\":{\"b\":2}}",
  });
  assert.match(settings, /Skill\(demo\)/);
  assert.equal(mcp, "{\"mcpServers\":{\"b\":2}}");
  assert.deepEqual(calls.filter((call) => call.startsWith("write")), [
    "write-settings",
    "write-settings",
    "write-mcp",
  ]);
});

test("Claude apply writes settings before a failing MCP write and skips falsy MCP", async () => {
  let settings = "";
  let mcpWrites = 0;
  const ports = createPorts();
  ports.claude.readClaudeConfig = async () => settings;
  ports.claude.writeClaudeConfig = async (content) => {
    settings = content;
  };
  ports.claude.readClaudeMcpConfig = async () => "{}";
  ports.claude.writeClaudeMcpConfig = async () => {
    mcpWrites += 1;
    throw new Error("mcp failed");
  };
  const strategy = strategiesFrom(ports).claude;

  await strategy.apply({ content: undefined });
  assert.equal(settings, "{}");
  assert.equal(mcpWrites, 0);

  await assert.rejects(
    () => strategy.apply({ content: "{", claudeSkills: [] }),
    /JSON|object|Claude/i,
  );
  assert.equal(settings, "{}");

  await assert.rejects(
    () => strategy.apply({ content: "{\"ok\":true}", mcpContent: "[]" }),
    /mcp failed/,
  );
  assert.equal(settings, "{\"ok\":true}");
  assert.equal(mcpWrites, 1);
});

test("Claude initial field reads reject without using the fallback object", async () => {
  const ports = createPorts();
  ports.claude.readClaudeConfig = async () => {
    throw new Error("settings unreadable");
  };
  ports.claude.readClaudeMcpConfig = async () => "{}";
  const strategy = strategiesFrom(ports).claude;
  await assert.rejects(() => strategy.readInitialFields(), /settings unreadable/);
  await assert.rejects(() => strategy.readCurrent(), /settings unreadable/);
});

test("Codex apply keeps content priority, auth retention, and skills boundaries", async () => {
  const calls: string[] = [];
  let storedConfig = "model = \"current\"\n";
  let storedAuth = "{\"token\":\"kept\"}";
  const ports = createPorts();
  ports.codex.readCodexConfig = async () => {
    calls.push("read");
    return { config: storedConfig, auth: storedAuth };
  };
  ports.codex.writeCodexConfig = async (config, auth) => {
    calls.push("write");
    storedConfig = config;
    storedAuth = auth ?? "";
  };
  ports.codex.backupCodexConfig = async () => ["/tmp/codex.toml", "/tmp/codex-auth.json"];
  const strategy = strategiesFrom(ports).codex;

  assert.deepEqual(await strategy.readCurrent(), {
    content: "model = \"current\"\n",
    configContent: "model = \"current\"\n",
    authContent: "{\"token\":\"kept\"}",
  });
  assert.deepEqual(await strategy.readInitialFields(), {
    content: "model = \"current\"\n",
    configContent: "model = \"current\"\n",
    authContent: "{\"token\":\"kept\"}",
    codexSkills: [],
  });
  assert.deepEqual(strategy.fallbackInitialFields(), {
    content: "",
    configContent: "",
    authContent: "{}",
    codexSkills: [],
  });
  assert.deepEqual(await strategy.backup(), ["/tmp/codex.toml", "/tmp/codex-auth.json"]);

  await strategy.apply({
    content: "model = \"from-content\"\n",
    configContent: "model = \"from-config-content\"\n",
    authContent: undefined,
  });
  assert.equal(storedConfig, "model = \"from-content\"\n");
  assert.equal(storedAuth, "{\"token\":\"kept\"}");

  await strategy.apply({
    configContent: "model = \"only-config-content\"",
    authContent: "",
  });
  assert.equal(storedConfig, "model = \"only-config-content\"");
  assert.equal(storedAuth, "");
  assert.equal(calls.filter((call) => call === "read").length, 6);

  await strategy.apply({
    content: "",
    configContent: "model = \"ignored\"\n",
    authContent: "{}",
  });
  assert.equal(storedConfig, "");
  assert.equal(storedAuth, "{}");

  await strategy.apply({
    content: "model = \"exact\"",
    authContent: "{}",
  });
  assert.equal(storedConfig, "model = \"exact\"");

  await strategy.apply({
    content: "model = \"exact\"",
    authContent: "{}",
    codexSkills: [],
  });
  assert.equal(storedConfig, "model = \"exact\"");

  await strategy.apply({
    content: "model = \"exact\"",
    authContent: "{}",
    codexSkills: [{ name: "demo", path: "/tmp/codex-skill", enabled: false }],
  });
  assert.match(storedConfig, /path = "\/tmp\/codex-skill"/);
  assert.match(storedConfig, /enabled = false/);

  await assert.rejects(
    () => strategy.apply({ authContent: "{\"token\":\"unused\"}" }),
    new Error(t("config.codexIncomplete")),
  );
  assert.equal(storedAuth, "{}");
});

test("OpenCode runtime strategy returns only content and preserves skills priority", async () => {
  const writes: Array<{ config: string; env: string | undefined }> = [];
  let storedConfig = "{\"model\":\"myAPI/claude-sonnet-5\"}";
  const ports = createPorts();
  ports.opencode.readOpenCodeConfig = async () => ({
    config: storedConfig,
    env: "",
  });
  ports.opencode.writeOpenCodeConfig = async (config, env) => {
    writes.push({ config, env });
    storedConfig = config;
  };
  ports.opencode.backupOpenCodeConfig = async () => ["/tmp/opencode.json"];
  const strategy = strategiesFrom(ports).opencode;

  const current = await strategy.readCurrent();
  assert.deepEqual(current, { content: "{\"model\":\"myAPI/claude-sonnet-5\"}" });
  assert.equal(Object.prototype.hasOwnProperty.call(current, "envContent"), false);
  assert.deepEqual(await strategy.readInitialFields(), {
    content: "{\"model\":\"myAPI/claude-sonnet-5\"}",
    openCodeSkills: [],
  });
  assert.deepEqual(strategy.fallbackInitialFields(), {
    content: "{}",
    openCodeSkills: [],
  });
  assert.deepEqual(await strategy.backup(), ["/tmp/opencode.json"]);

  await strategy.apply({ content: "not json" });
  await strategy.apply({
    content: "{\"model\":\"raw\"}",
    openCodeSkills: [{ name: "native", path: "/tmp/native", enabled: false }],
    geminiSkills: [{ name: "legacy", path: "/tmp/legacy", enabled: false }],
  } as ApplyPayload);
  await strategy.apply({
    content: "{\"model\":\"raw\"}",
    geminiSkills: [{ name: "legacy", path: "/tmp/legacy", enabled: false }],
  } as ApplyPayload);
  await strategy.apply({
    content: undefined,
    openCodeSkills: [],
  });
  await strategy.apply({
    content: `{
      // JSONC must remain applicable when Skills are merged.
      "model": "raw",
      "provider": { "gateway": { "models": { "main": {}, }, }, },
    }`,
    openCodeSkills: [{ name: "native", path: "/tmp/native", enabled: false }],
  });

  assert.equal(writes[0]?.config, "not json");
  assert.equal(writes[0]?.env, undefined);
  assert.match(writes[1]?.config ?? "", /native/);
  assert.doesNotMatch(writes[1]?.config ?? "", /legacy/);
  assert.match(writes[2]?.config ?? "", /legacy/);
  assert.match(writes[3]?.config ?? "", /"enabled": true/);
  assert.match(writes[4]?.config ?? "", /"disabled": \[\s*"native"/);
});

test("OpenCode skill merge failure does not write", async () => {
  let writes = 0;
  const ports = createPorts();
  ports.opencode.writeOpenCodeConfig = async () => {
    writes += 1;
  };
  const strategy = strategiesFrom(ports).opencode;
  await assert.rejects(
    () => strategy.apply({ content: "{", openCodeSkills: [] }),
    /JSON|object|OpenCode/i,
  );
  assert.equal(writes, 0);
});

test("runtime strategies reject a successful no-op writer after read-back verification", async () => {
  const ports = createPorts();
  ports.opencode.readOpenCodeConfig = async () => ({
    config: "model = \"old\"\n",
    env: "",
  });
  ports.opencode.writeOpenCodeConfig = async () => undefined;
  const strategy = strategiesFrom(ports).opencode;

  await assert.rejects(
    () => strategy.apply({ content: "model = \"new\"\n" }),
    /未成功更新配置/,
  );
});

test("Codex verification accepts equivalent TOML and reordered auth JSON", async () => {
  const ports = createPorts();
  ports.codex.writeCodexConfig = async () => undefined;
  ports.codex.readCodexConfig = async () => ({
    config: "# normalized by CLI\r\nmodel='new'\r\n[features]\r\nskills=true\r\n",
    auth: '{"tokens":{"second":"two","first":"one"},"mode":"test"}',
  });

  await strategiesFrom(ports).codex.apply({
    content: 'model = "new"\n\n[features]\nskills = true\n',
    authContent: '{"mode":"test","tokens":{"first":"one","second":"two"}}',
  });
});

test("Claude MCP verification ignores nested key order but preserves shallow patch rules", async () => {
  const ports = createPorts();
  ports.claude.writeClaudeConfig = async () => undefined;
  ports.claude.writeClaudeMcpConfig = async () => undefined;
  ports.claude.readClaudeConfig = async () => "{}";
  ports.claude.readClaudeMcpConfig = async () => JSON.stringify({
    unrelated: true,
    mcpServers: { local: { args: ["first", "second"], command: "node" } },
  });

  await strategiesFrom(ports).claude.apply({
    content: "{}",
    mcpContent: '{"mcpServers":{"local":{"command":"node","args":["first","second"]}}}',
  });
});

test("OpenCode verification accepts equivalent JSONC but reports the file for real differences", async () => {
  const ports = createPorts();
  ports.opencode.writeOpenCodeConfig = async () => undefined;
  ports.opencode.readOpenCodeConfig = async () => ({
    config: '{ // formatted by CLI\n "settings": {"second": 2, "first": 1,}, "model": "test/new",\n}',
    env: "",
  });
  const strategy = strategiesFrom(ports).opencode;

  await strategy.apply({ content: '{"model":"test/new","settings":{"first":1,"second":2}}' });
  await assert.rejects(
    () => strategy.apply({ content: '{"model":"test/other","settings":{"first":1,"second":2}}' }),
    /未成功更新配置.*OpenCode.*config\.json/,
  );
});

test("Claude MCP verification rejects reordered arrays without exposing configuration values", async () => {
  const ports = createPorts();
  ports.claude.writeClaudeConfig = async () => undefined;
  ports.claude.writeClaudeMcpConfig = async () => undefined;
  ports.claude.readClaudeConfig = async () => "{}";
  ports.claude.readClaudeMcpConfig = async () => '{"mcpServers":{"local":{"args":["second","first"]}},"private":"synthetic-secret"}';

  await assert.rejects(
    () => strategiesFrom(ports).claude.apply({
      content: "{}",
      mcpContent: '{"mcpServers":{"local":{"args":["first","second"]}},"private":"synthetic-secret"}',
    }),
    (error: Error) => {
      assert.match(error.message, /未成功更新配置.*Claude.*\.claude\.json/);
      assert.equal(error.message.includes("synthetic-secret"), false);
      return true;
    },
  );
});

test("Grok strategy rejects blank or invalid content without writing", async () => {
  const calls: string[] = [];
  let stored = VALID_GROK_TOML;
  let written = "";
  const ports = createPorts();
  ports.grok.readGrokConfigText = async () => {
    calls.push("read");
    return stored;
  };
  ports.grok.writeGrokConfigText = async (content) => {
    calls.push("write");
    written = content;
    stored = content;
  };
  ports.grok.backupGrokConfig = async () => ["/tmp/grok.toml"];
  const strategy = strategiesFrom(ports).grok;

  assert.deepEqual(await strategy.readCurrent(), {
    content: VALID_GROK_TOML,
    configContent: VALID_GROK_TOML,
  });
  assert.equal(Object.prototype.hasOwnProperty.call(await strategy.readCurrent(), "authContent"), false);
  assert.deepEqual(await strategy.readInitialFields(), {
    content: VALID_GROK_TOML,
    configContent: VALID_GROK_TOML,
    grokSkills: [],
  });
  assert.deepEqual(strategy.fallbackInitialFields(), {
    content: "",
    configContent: "",
    grokSkills: [],
  });
  assert.deepEqual(await strategy.backup(), ["/tmp/grok.toml"]);

  stored = "";
  assert.deepEqual(await strategy.readCurrent(), { content: "", configContent: "" });
  stored = VALID_GROK_TOML;

  await assert.rejects(
    () => strategy.apply({ content: "   ", configContent: VALID_GROK_TOML }),
    new Error(t("grok.invalidConfig")),
  );
  await assert.rejects(
    () => strategy.apply({ content: undefined, configContent: undefined }),
    new Error(t("grok.invalidConfig")),
  );
  await assert.rejects(
    () => strategy.apply({ content: "models = [\n", grokSkills: [] }),
    /TOML|非法|无效/,
  );
  await assert.rejects(
    () => strategy.apply({
      content: "[models]\ndefault_reasoning_effort = \"nope\"\n\n[model.grok]\nmodel = \"grok-4\"\n",
    }),
    /default_reasoning_effort/,
  );
  assert.equal(calls.includes("write"), false);
  assert.equal(stored, VALID_GROK_TOML);

  await strategy.apply({ content: undefined, configContent: VALID_GROK_TOML });
  assert.equal(written, "");
  assert.equal(stored, VALID_GROK_TOML);
  assert.equal(calls.includes("write"), false);

  await strategy.apply({
    content: VALID_GROK_TOML,
    grokSkills: [{ name: "demo", path: "/tmp/grok-skill", enabled: false }],
  });
  assert.match(written, /disabled/);
  assert.match(written, /demo/);
  assert.equal(stored, written);
});

test("Grok read errors propagate and do not write", async () => {
  let writes = 0;
  const ports = createPorts();
  ports.grok.readGrokConfigText = async () => {
    throw new Error("grok read failed");
  };
  ports.grok.writeGrokConfigText = async () => {
    writes += 1;
  };
  const strategy = strategiesFrom(ports).grok;
  await assert.rejects(() => strategy.readCurrent(), /grok read failed/);
  await assert.rejects(() => strategy.readInitialFields(), /grok read failed/);
  await assert.rejects(() => strategy.apply({ content: VALID_GROK_TOML }), /grok read failed/);
  assert.equal(writes, 0);
});

test("platform backups preserve port return order and Pi returns no backups", async () => {
  const expected: Record<CurrentConfigPlatform, string[]> = {
    claude: ["/claude/settings", "/claude/mcp"],
    codex: ["/codex/config", "/codex/auth"],
    opencode: ["/opencode/config"],
    grok: ["/grok/config"],
    dsh: ["/dsh/config"],
    "kimi-code": ["/kimi-code/config"],
    zcode: ["/zcode/provider"],
    pi: [],
  };
  const ports = createPorts();
  ports.claude.backupClaudeConfig = async () => expected.claude;
  ports.codex.backupCodexConfig = async () => expected.codex;
  ports.opencode.backupOpenCodeConfig = async () => expected.opencode;
  ports.grok.backupGrokConfig = async () => expected.grok;
  ports.dsh.backupDshConfig = async () => expected.dsh;
  ports["kimi-code"].backupKimiCodeConfig = async () => expected["kimi-code"];
  ports.zcode.backupZcodeConfig = async () => expected.zcode[0] ?? null;
  const strategies = strategiesFrom(ports);
  for (const platform of Object.keys(expected) as CurrentConfigPlatform[]) {
    assert.deepEqual(await strategies[platform].backup(), expected[platform]);
  }
});
