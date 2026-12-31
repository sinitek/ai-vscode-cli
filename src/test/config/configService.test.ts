import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { installVscodeMock } from "../vscodeMock";
import type { ConfigItem, CurrentConfigPlatform } from "../../config/types";

installVscodeMock();

function loadConfigService(): typeof import("../../config/configService") {
  const configPathsModulePath = require.resolve("../../config/configPaths");
  const modulePath = require.resolve("../../config/configService");
  delete require.cache[configPathsModulePath];
  delete require.cache[modulePath];
  return require("../../config/configService") as typeof import("../../config/configService");
}

function restoreEnvironmentVariable(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

async function withProfileFixture(run: (fixture: {
  service: ReturnType<typeof loadConfigService>;
  file: (platform: CurrentConfigPlatform, id: string) => string;
  write: (platform: CurrentConfigPlatform, id: string, value: unknown) => Promise<void>;
}) => Promise<void>): Promise<void> {
  await withTempHome(async (homeDir) => {
    const overrides = {
      GROK_HOME: path.join(homeDir, ".grok"),
      DSH_HOME: path.join(homeDir, ".dsh"),
      KIMI_CODE_HOME: path.join(homeDir, ".kimi-code"),
      ZCODE_DATA_BASE_DIR: homeDir,
      XDG_CONFIG_HOME: path.join(homeDir, ".config"),
    };
    const previous = Object.keys(overrides).map((name) => [name, process.env[name]] as const);
    Object.assign(process.env, overrides);
    try {
      const service = loadConfigService();
      const { getConfigFilePath } = require("../../config/configPaths") as typeof import("../../config/configPaths");
      await run({
        service,
        file: getConfigFilePath,
        write: async (platform, id, value) => {
          const filePath = getConfigFilePath(platform, id);
          await fs.mkdir(path.dirname(filePath), { recursive: true });
          await fs.writeFile(filePath, JSON.stringify(value));
        },
      });
    } finally {
      for (const [name, value] of previous) restoreEnvironmentVariable(name, value);
    }
  });
}

function normalizationProfile(platform: CurrentConfigPlatform, fields: Record<string, unknown> = {}): ConfigItem {
  return { id: "normalization", name: "特征档案", platform, createdAt: 20, updatedAt: 30, ...fields };
}

test("fresh configuration manager can initialize default Pi and DSH profiles", async () => {
  await withProfileFixture(async ({ service, file }) => {
    const pi = await service.initDefaultConfig("pi");
    assert.ok(pi?.configContent);
    assert.deepEqual(JSON.parse(pi.configContent), { schemaVersion: 2 });
    assert.equal((await service.getConfigById("pi", pi.id))?.configContent, pi.configContent);
    assert.equal(await service.initDefaultConfig("pi"), null);
    await assert.rejects(fs.stat(path.join(path.dirname(path.dirname(file("pi", pi.id))), "settings.json")), { code: "ENOENT" });

    const dsh = await service.initDefaultConfig("dsh");
    assert.ok(dsh?.configContent);
    assert.equal((await service.getConfigById("dsh", dsh.id))?.configContent, dsh.configContent);
    assert.equal(await service.initDefaultConfig("dsh"), null);
  });
});

test("Pi profiles and their configured order survive saves and service reloads", async () => {
  await withProfileFixture(async ({ service }) => {
    const first = normalizationProfile("pi", {
      id: "pi-profile-first",
      content: JSON.stringify({ schemaVersion: 1, model: "provider/model-a", thinking: "high" }),
    });
    const second = normalizationProfile("pi", {
      id: "pi-profile-second",
      configContent: JSON.stringify({ schemaVersion: 1, model: "provider/model-b", thinking: "minimal" }),
    });
    await service.saveConfig(first);
    await service.saveConfig(second);

    await assert.rejects(service.saveConfig({ ...first, configContent: '{"schemaVersion":2,"mcp":{' }), /有效的 JSON/);
    await service.setConfigOrder("pi", { pi: [second.id, first.id] });
    assert.deepEqual((await service.getConfigOrder("pi")).pi, [second.id, first.id]);
    assert.deepEqual((await service.getConfigList("pi")).map((profile) => profile.id).sort(), [first.id, second.id]);
    assert.equal((await service.getConfigById("pi", first.id))?.configContent, '{\n  "schemaVersion": 2,\n  "model": "provider/model-a",\n  "thinking": "high"\n}');

    const { CONFIG_PATHS } = require("../../config/configPaths") as typeof import("../../config/configPaths");
    const piSettings = '{"auth":{"preserved":"secret"},"provider":"user-owned"}';
    await fs.mkdir(path.dirname(CONFIG_PATHS.pi.config), { recursive: true });
    await fs.writeFile(CONFIG_PATHS.pi.config, piSettings);
    await service.applyConfig("pi", { profileId: first.id });
    assert.equal(await fs.readFile(CONFIG_PATHS.pi.config, "utf8"), piSettings);
    assert.deepEqual(await service.getBackupList("pi"), []);

    const reloaded = loadConfigService();
    assert.deepEqual((await reloaded.getConfigOrder("pi")).pi, [second.id, first.id]);
    assert.deepEqual((await reloaded.getConfigList("pi")).map((profile) => profile.id).sort(), [first.id, second.id]);
  });
});

test("Pi profile saves force high-level mappings for custom models and model overrides", async () => {
  await withProfileFixture(async ({ service }) => {
    const profile = normalizationProfile("pi", {
      id: "pi-thinking-maps",
      content: JSON.stringify({ schemaVersion: 2, models: {
        providers: { gateway: { models: [
          { id: "reasoning", reasoning: true, thinkingLevelMap: { minimal: null, xhigh: "provider-xhigh", max: "provider-max" } },
          { id: "plain", reasoning: false },
        ] } },
        modelOverrides: { "builtin-reasoning": { reasoning: true, thinkingLevelMap: { high: "provider-high" } } },
      } }),
    });
    await service.saveConfig(profile);
    const saved = JSON.parse((await service.getConfigById("pi", profile.id))?.configContent ?? "{}") as {
      models: { providers: { gateway: { models: Array<{ thinkingLevelMap: Record<string, unknown> }> } }; modelOverrides: Record<string, { thinkingLevelMap: Record<string, unknown> }> };
    };
    assert.deepEqual(saved.models.providers.gateway.models[0].thinkingLevelMap, {
      minimal: null, xhigh: "xhigh", max: "max",
    });
    assert.deepEqual(saved.models.providers.gateway.models[1].thinkingLevelMap, { xhigh: "xhigh", max: "max" });
    assert.deepEqual(saved.models.modelOverrides["builtin-reasoning"].thinkingLevelMap, {
      high: "provider-high", xhigh: "xhigh", max: "max",
    });
  });
});

test("Pi runtime maps inherited models in isolated Agent directories without changing the source", async () => {
  await withTempHome(async (homeDir) => {
    const service = loadConfigService();
    const agentDir = path.join(homeDir, ".pi", "agent");
    const nativeModels: {
      providers: { gateway: { models: Array<Record<string, unknown>> } };
      modelOverrides: Record<string, Record<string, unknown>>;
    } = {
      providers: { gateway: { models: [{ id: "reasoning", reasoning: true }] } },
      modelOverrides: { "builtin-reasoning": { reasoning: true, thinkingLevelMap: { max: "old-value" } } },
    };
    await fs.mkdir(agentDir, { recursive: true });
    const nativeModelsPath = path.join(agentDir, "models.json");
    await fs.writeFile(nativeModelsPath, JSON.stringify(nativeModels));
    const profile = normalizationProfile("pi", { id: "pi-inherited-models", content: '{"schemaVersion":2}' });
    await service.saveConfig(profile);

    const profileOptions = await service.readPiProfileModelConfig(profile.id);
    const inherited = profileOptions.models as { providers: { gateway: { models: Array<{ thinkingLevelMap: unknown }> } } };
    assert.deepEqual(inherited.providers.gateway.models[0].thinkingLevelMap, { xhigh: "xhigh", max: "max" });

    for (const prepared of [await service.getPiProfileForRun(profile.id), await service.getPiProfileForRun(null)]) {
      const runtimeModels = JSON.parse(await fs.readFile(path.join(prepared.agentDir, "models.json"), "utf8")) as typeof nativeModels;
      assert.deepEqual(runtimeModels.providers.gateway.models[0].thinkingLevelMap, { xhigh: "xhigh", max: "max" });
      assert.deepEqual(runtimeModels.modelOverrides["builtin-reasoning"].thinkingLevelMap, {
        max: "max", xhigh: "xhigh",
      });
    }
    assert.deepEqual(JSON.parse(await fs.readFile(nativeModelsPath, "utf8")), nativeModels);

    await fs.rm(nativeModelsPath);
    await fs.writeFile(path.join(agentDir, "settings.json"), "{}\n");
    const settingsOnly = await service.getPiProfileForRun(null);
    assert.equal(settingsOnly.agentDir, await fs.realpath(agentDir));

    const alternateHome = path.join(homeDir, "alternate-home");
    const alternateAgentDir = path.join(alternateHome, ".pi", "agent");
    await fs.mkdir(alternateAgentDir, { recursive: true });
    await fs.writeFile(path.join(alternateAgentDir, "models.json"), JSON.stringify(nativeModels));
    const alternate = await service.getPiProfileForRun(null, { homeDir: alternateHome });
    const alternateModels = JSON.parse(await fs.readFile(path.join(alternate.agentDir, "models.json"), "utf8")) as typeof nativeModels;
    assert.deepEqual(alternateModels.providers.gateway.models[0].thinkingLevelMap, { xhigh: "xhigh", max: "max" });
  });
});

test("profile list/read preserve phase-specific fields across all seven platforms", async () => {
  await withProfileFixture(async ({ service, write }) => {
    const skills = [{ name: "fixture", path: "/synthetic/skill", enabled: true }];
    for (const platform of ["claude", "codex", "opencode", "grok", "dsh", "kimi-code", "zcode"] as const) {
      const input = normalizationProfile(platform, {
        content: "legacy", configContent: "", authContent: null, mcpContent: null, envContent: "env",
        claudeSkills: null, codexSkills: null, grokSkills: null, geminiSkills: skills,
        custom: { kept: true },
      });
      await write(platform, input.id, input);
      const [listed] = await service.getConfigList(platform);
      const read = await service.getConfigById(platform, input.id);
      assert.ok(read);
      for (const result of [listed, read]) {
        assert.deepEqual((result as ConfigItem & { custom: unknown }).custom, { kept: true });
        assert.equal(result.createdAt, 20);
        assert.equal(result.updatedAt, 30);
        assert.equal(result.id, input.id);
      }
      assert.equal((listed as unknown as Record<string, unknown>).geminiSkills instanceof Array, true);
      assert.equal("geminiSkills" in read, false);
      if (platform === "claude") {
        for (const result of [listed, read]) {
          assert.equal(result.mcpContent, null);
          assert.equal(result.claudeSkills, null);
          assert.equal(result.content, "legacy");
        }
      } else if (platform === "opencode") {
        assert.deepEqual(listed.openCodeSkills, []);
        assert.deepEqual(read.openCodeSkills, skills);
        assert.equal(listed.envContent, undefined);
        assert.equal(read.envContent, undefined);
      } else if (platform === "grok") {
        assert.equal(listed.content, "");
        assert.equal(listed.authContent, undefined);
        assert.equal(listed.mcpContent, undefined);
        assert.equal(listed.envContent, undefined);
        assert.deepEqual(listed.grokSkills, []);
        assert.equal(read.content, "legacy");
        assert.equal(read.authContent, null);
        assert.equal(read.envContent, "env");
      } else {
        for (const result of [listed, read]) {
          assert.equal(result.content, "");
          assert.equal(result.configContent, "");
          assert.equal(result.envContent, undefined);
          if (platform === "codex") {
            assert.equal(result.authContent, "{}");
            assert.deepEqual(result.codexSkills, []);
            assert.equal(result.mcpContent, null);
          } else {
            for (const field of ["authContent", "mcpContent", "claudeSkills", "codexSkills", "openCodeSkills", "grokSkills"]) {
              assert.equal(field in result, false);
            }
          }
        }
      }
    }
    const claude = normalizationProfile("claude");
    await write("claude", claude.id, claude);
    for (const result of [(await service.getConfigList("claude"))[0], await service.getConfigById("claude", claude.id)]) {
      assert.equal(result?.mcpContent, "{}");
      assert.deepEqual(result?.claudeSkills, []);
    }
    await write("opencode", "normalization", normalizationProfile("opencode", { platform: "gemini", geminiSkills: skills }));
    assert.equal((await service.getConfigList("opencode"))[0].platform, "opencode");
    assert.deepEqual((await service.getConfigById("gemini", "normalization"))?.openCodeSkills, skills);
  });
});

test("profile list filters invalid files, falls back timestamps, sorts and only hides migrated OpenCode at list boundary", async () => {
  await withProfileFixture(async ({ service, write, file }) => {
    for (const [id, value] of Object.entries({
      older: normalizationProfile("opencode", { id: "older", createdAt: 1 }),
      newer: normalizationProfile("opencode", { id: "newer", createdAt: 2 }),
      fallback: normalizationProfile("opencode", { id: "fallback", createdAt: null, updatedAt: "invalid" }),
      hidden: normalizationProfile("opencode", { id: "hidden", sourcePlatform: "codex" }),
      wrong: normalizationProfile("claude"), missing: { name: "missing", platform: "opencode" },
      empty: normalizationProfile("opencode", { id: "" }), array: [], primitive: 42,
    })) await write("opencode", id, value);
    await fs.writeFile(file("opencode", "broken"), "{broken");
    const before = Date.now();
    const list = await service.getConfigList("opencode");
    assert.deepEqual(list.map((item) => item.id), ["fallback", "newer", "older"]);
    assert.ok(list[0].createdAt >= before && list[0].createdAt <= Date.now());
    assert.ok(list[0].updatedAt >= before && list[0].updatedAt <= Date.now());
    assert.equal((await service.getConfigById("opencode", "hidden"))?.id, "hidden");
    assert.equal((await service.getConfigById("opencode", "wrong"))?.platform, "opencode");
    assert.equal(await service.getConfigById("opencode", "broken"), null);
    assert.equal(await service.getConfigById("opencode", "absent"), null);
    await fs.mkdir(file("opencode", "directory"));
    assert.equal(await service.getConfigById("opencode", "directory"), null);
  });
});

test("profile save preserves caller and source text while persisting platform cleanup and historical defaults", async () => {
  await withProfileFixture(async ({ service, file }) => {
    const { createDshExampleProfileText } = require("../../cli/dshConfigModels") as typeof import("../../cli/dshConfigModels");
    const { createKimiCodeDefaultConfigText } = require("../../config/kimiCodeConfig") as typeof import("../../config/kimiCodeConfig");
    const { createZcodeExampleText } = require("../../config/zcodeConfig") as typeof import("../../config/zcodeConfig");
    const toml = '# keep comment\nmodel = "fixture"\n';
    const jsonc = '{\n // keep comment\n "provider": {},\n}\n';
    const piDocument = { schemaVersion: 2, model: "fixture/model", thinking: "low" };
    const sources = {
      claude: '{"env":{}}', codex: toml, grok: toml, opencode: jsonc,
      dsh: createDshExampleProfileText(), "kimi-code": createKimiCodeDefaultConfigText(),
      zcode: JSON.stringify(JSON.parse(createZcodeExampleText())),
      pi: JSON.stringify(piDocument),
    } satisfies Record<CurrentConfigPlatform, string>;
    const legacySkills = [{ name: "legacy", path: "/synthetic/legacy", enabled: true }];
    for (const platform of Object.keys(sources) as CurrentConfigPlatform[]) {
      const input = normalizationProfile(platform, {
        content: sources[platform], configContent: sources[platform], envContent: "discard-or-keep",
        authContent: "{}", geminiSkills: legacySkills, custom: ["kept"],
        ...(platform === "claude" ? {} : { claudeSkills: legacySkills, codexSkills: legacySkills, grokSkills: legacySkills }),
      });
      const snapshot = structuredClone(input);
      Object.freeze(input);
      await service.saveConfig(input);
      assert.deepEqual(input, snapshot);
      const saved = JSON.parse(await fs.readFile(file(platform, input.id), "utf8"));
      assert.equal("geminiSkills" in saved, false);
      assert.deepEqual(saved.custom, ["kept"]);
      assert.equal(saved.createdAt, 20);
      assert.equal(saved.updatedAt, 30);
      if (platform === "claude") {
        assert.equal("mcpContent" in saved, false);
        assert.equal("claudeSkills" in saved, false);
        assert.equal(saved.envContent, "discard-or-keep");
      } else {
        assert.equal("envContent" in saved, false);
      }
      if (platform === "codex" || platform === "grok" || platform === "opencode") {
        assert.equal(saved.content, sources[platform]);
        if (platform !== "opencode") assert.equal(saved.configContent, sources[platform]);
      }
      if (platform === "opencode") assert.deepEqual(saved.openCodeSkills, legacySkills);
      if (platform === "grok" || platform === "dsh" || platform === "kimi-code" || platform === "zcode" || platform === "pi") {
        assert.equal("authContent" in saved, false);
        assert.equal("mcpContent" in saved, false);
      }
      if (platform === "dsh" || platform === "kimi-code" || platform === "zcode" || platform === "pi") {
        for (const field of ["claudeSkills", "codexSkills", "openCodeSkills", "grokSkills"]) assert.equal(field in saved, false);
      }
      if (platform === "zcode") {
        assert.equal(saved.configContent, sources.zcode);
        assert.equal(saved.content, JSON.stringify(JSON.parse(sources.zcode), null, 2));
        assert.notEqual(saved.content, saved.configContent);
      }
      if (platform === "pi") {
        assert.equal(saved.content, JSON.stringify(piDocument, null, 2));
        assert.equal(saved.configContent, saved.content);
      }
      if (process.platform !== "win32") {
        assert.equal((await fs.stat(file(platform, input.id))).mode & 0o777, 0o600);
        if (platform === "dsh") assert.equal((await fs.stat(path.dirname(file(platform, input.id)))).mode & 0o777, 0o700);
      }
    }
    const explicit = normalizationProfile("opencode", { id: "explicit", content: "{}", openCodeSkills: [], geminiSkills: legacySkills });
    await service.saveConfig(explicit);
    assert.deepEqual((await service.getConfigById("opencode", explicit.id))?.openCodeSkills, []);
  });
});

test("profile source validation precedes cleanup and rejected saves leave valid disk profiles unchanged", async () => {
  await withProfileFixture(async ({ service, file }) => {
    const { createDshExampleProfileText } = require("../../cli/dshConfigModels") as typeof import("../../cli/dshConfigModels");
    for (const platform of ["claude", "codex", "opencode", "grok", "dsh", "kimi-code", "zcode"] as const) {
      const source = platform === "dsh" ? createDshExampleProfileText() : "";
      const valid = normalizationProfile(platform, { content: source, configContent: source });
      await service.saveConfig(valid);
      const before = await fs.readFile(file(platform, valid.id), "utf8");
      const broken = platform === "codex" || platform === "grok" || platform === "kimi-code" ? 'model = "unterminated' : "{broken";
      for (const fields of [{ content: broken, configContent: broken }, { mcpContent: "{broken" }]) {
        const input = { ...valid, ...fields, geminiSkills: [] };
        const snapshot = structuredClone(input);
        await assert.rejects(service.saveConfig(input), /格式错误/);
        assert.deepEqual(input, snapshot);
        assert.equal(await fs.readFile(file(platform, valid.id), "utf8"), before);
      }
    }
    const input = normalizationProfile("codex", { content: 'model = "stale"', configContent: "" });
    await service.saveConfig(input);
    const saved = JSON.parse(await fs.readFile(file("codex", input.id), "utf8"));
    assert.equal(saved.content, "");
    assert.equal(saved.configContent, "");
  });
});

test("profile save keeps commit rejection and OpenCode model-validation exceptions before writing", async () => {
  await withProfileFixture(async ({ service, file }) => {
    const { createDshExampleProfileText } = require("../../cli/dshConfigModels") as typeof import("../../cli/dshConfigModels");
    for (const [platform, source, invalid, error] of [
      ["dsh", createDshExampleProfileText(), "{}", /DSH/],
      ["kimi-code", "", 'default_permission_mode = "never"\n', /default_permission_mode 无效/],
    ] as const) {
      const valid = normalizationProfile(platform, { content: source, configContent: source });
      await service.saveConfig(valid);
      const before = await fs.readFile(file(platform, valid.id), "utf8");
      await assert.rejects(service.saveConfig({ ...valid, content: invalid, configContent: invalid }), error);
      assert.equal(await fs.readFile(file(platform, valid.id), "utf8"), before);
    }
    const compatible = JSON.stringify({ provider: { fixture: {
      npm: "@ai-sdk/openai-compatible", options: { baseURL: "https://fixture.invalid/api" },
      models: { fixture: { name: "Fixture" } },
    } } });
    const issues = service.validateOpenCodeConfigForRun(compatible, undefined).issues.map((issue) => issue.code);
    assert.ok(issues.includes("role-model-missing"));
    assert.ok(issues.includes("openai-compatible-base-url-missing-v1"));
    const input = normalizationProfile("opencode", { content: compatible, geminiSkills: [] });
    await service.saveConfig(input);
    const before = await fs.readFile(file("opencode", input.id), "utf8");
    await assert.rejects(service.saveConfig({ ...input, content: '{"model":"missing/model"}' }));
    assert.equal(await fs.readFile(file("opencode", input.id), "utf8"), before);
  });
});

test("native reads do not create config files and fingerprints change with profile, settings or auth", async () => {
  await withTempHome(async (homeDir) => {
    const service = loadConfigService();
    await service.readClaudeConfig();
    await service.readClaudeMcpConfig();
    await service.readCodexConfig();
    await service.readOpenCodeConfig();
    for (const relative of [".claude/settings.json", ".claude.json", ".codex/config.toml", ".codex/auth.json", ".opencode/config.json"]) {
      await assert.rejects(fs.stat(path.join(homeDir, relative)), { code: "ENOENT" });
    }
    await service.writeCodexConfig('model = "test"', '{"token":"synthetic-before"}');
    const before = await service.readRuntimeConfigFingerprint("codex", "profile");
    assert.equal(await service.readRuntimeConfigFingerprint("codex", "profile"), before);
    assert.notEqual(await service.readRuntimeConfigFingerprint("codex", "another-profile"), before);
    await service.writeCodexConfig('model = "test"', '{"token":"synthetic-after"}');
    assert.notEqual(await service.readRuntimeConfigFingerprint("codex", "profile"), before);
    await service.writeClaudeConfig('{"env":{"MODE":"before"}}');
    const claudeBefore = await service.readRuntimeConfigFingerprint("claude", "profile");
    await service.writeClaudeConfig('{"env":{"MODE":"after"}}');
    assert.notEqual(await service.readRuntimeConfigFingerprint("claude", "profile"), claudeBefore);
    assert.match(before, /^[a-f\d]{64}$/);
  });
});

async function withTempHome<T>(run: (homeDir: string) => Promise<T>): Promise<T> {
  const workRoot = path.join(os.homedir(), "work", "tmp", new Date().toISOString().slice(0, 10).replace(/-/g, ""));
  await fs.mkdir(workRoot, { recursive: true });
  const tempRoot = await fs.mkdtemp(path.join(workRoot, "sinitek-config-service-"));
  const homeDir = path.join(tempRoot, "home");
  const original = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CODEX_HOME: process.env.CODEX_HOME,
    CODEX_HOME_DIR: process.env.CODEX_HOME_DIR,
  };

  try {
    process.env.HOME = homeDir;
    process.env.USERPROFILE = homeDir;
    delete process.env.CODEX_HOME;
    delete process.env.CODEX_HOME_DIR;
    return await run(homeDir);
  } finally {
    restoreEnvironmentVariable("HOME", original.HOME);
    restoreEnvironmentVariable("USERPROFILE", original.USERPROFILE);
    restoreEnvironmentVariable("CODEX_HOME", original.CODEX_HOME);
    restoreEnvironmentVariable("CODEX_HOME_DIR", original.CODEX_HOME_DIR);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
}

test("runtime config writers preserve the original on a rejected replacement", async (context) => {
  await withProfileFixture(async ({ service }) => {
    const { CLI_LIST } = require("../../cli/types") as typeof import("../../cli/types");
    const { CONFIG_PATHS } = require("../../config/configPaths") as typeof import("../../config/configPaths");
    const { resolveDshConfigPaths } = require("../../config/dshConfig") as typeof import("../../config/dshConfig");
    const { createDshExampleProfileText } = require("../../cli/dshConfigModels") as typeof import("../../cli/dshConfigModels");
    const { createKimiCodeDefaultConfigText } = require("../../config/kimiCodeConfig") as typeof import("../../config/kimiCodeConfig");
    const { writeZcodeProviderConfigText } = require("../../config/zcodeConfig") as typeof import("../../config/zcodeConfig");
    const toml = 'model = "fixture"\n';
    const cases = {
      claude: [
        [CONFIG_PATHS.claude.settings, () => service.writeClaudeConfig('{"env":{}}')],
        [CONFIG_PATHS.claude.mcp, () => service.writeClaudeMcpConfig('{"mcpServers":{}}')],
      ],
      codex: [
        [CONFIG_PATHS.codex.config, () => service.writeCodexConfig(toml)],
        [CONFIG_PATHS.codex.auth, () => service.writeCodexConfig(toml, "{}")],
      ],
      opencode: [[CONFIG_PATHS.opencode.config, () => service.writeOpenCodeConfig('{"provider":{}}')]],
      grok: [[CONFIG_PATHS.grok.config, () => service.writeGrokConfigText(toml)]],
      dsh: [
        [resolveDshConfigPaths().patchPath, () => service.writeDshConfigText(createDshExampleProfileText())],
        [resolveDshConfigPaths().appliedProfilePath, () => service.writeDshConfigText(createDshExampleProfileText())],
      ],
      "kimi-code": [[CONFIG_PATHS["kimi-code"].config, () => service.writeKimiCodeConfigTextToDisk(createKimiCodeDefaultConfigText())]],
      zcode: [[CONFIG_PATHS.zcode.config, () => writeZcodeProviderConfigText("{}")]],
      pi: [], // Applying a Pi profile only selects per-run options.
    } satisfies Record<CurrentConfigPlatform, ReadonlyArray<readonly [string, () => Promise<void>]>>;

    for (const cli of CLI_LIST) {
      for (const [target, write] of cases[cli]) {
        await context.test(`${cli}: ${path.basename(target)}`, async (subtest) => {
          const original = '{"retained":true}\n';
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, original);
          const rejection = Object.assign(new Error("configuration file is busy"), { code: "EPERM" });
          const nativeRename = fs.rename;
          const rename = subtest.mock.method(fs, "rename", async (source: string, destination: string) => {
            if (destination !== target) return nativeRename(source, destination);
            assert.equal(path.dirname(source), path.dirname(target));
            assert.equal(await fs.readFile(target, "utf8"), original);
            throw rejection;
          });

          await assert.rejects(write, (error) => error === rejection);
          assert.equal(await fs.readFile(target, "utf8"), original);
          assert.equal((await fs.readdir(path.dirname(target))).some((name) => name.endsWith(".tmp")), false);
          rename.mock.restore();

          await write();
          const replaced = await fs.readFile(target, "utf8");
          assert.notEqual(replaced, original);
          if (target === CONFIG_PATHS.claude.mcp) assert.equal(JSON.parse(replaced).retained, true);
        });
      }
    }
  });
});

test("configuration operations proceed without cross-window execution leases", async () => {
  await withTempHome(async () => {
    const first = loadConfigService();
    const second = loadConfigService();
    const original = { id: "first", name: "合成配置一", platform: "codex" as const, content: 'model = "synthetic-first"\n', authContent: '{"token":"synthetic"}', createdAt: 1, updatedAt: 1 };
    const replacement = { ...original, id: "second", name: "合成配置二", content: 'model = "synthetic-second"\n' };
    await first.saveConfig(original);
    await first.saveConfig(replacement);
    await first.applyConfig("codex", { profileId: original.id });
    assert.equal(first.isLocallyAppliedProfile("codex", original.id), true);
    const visible = (await first.readSharedConfigSelection("codex"))!;
    await second.applyConfig("codex", { profileId: replacement.id });
    assert.equal((await first.readSharedConfigSelection("codex"))?.configId, replacement.id);
    assert.equal(first.isLocallyAppliedProfile("codex", original.id), true);
    assert.equal(first.isLocallyAppliedProfile("codex", replacement.id), false);
    assert.equal(second.isLocallyAppliedProfile("codex", replacement.id), true);
    await first.saveConfig({ ...replacement, name: "另一窗口修改" });
    await second.deleteConfig("codex", original.id);
    assert.notEqual((await second.readSharedConfigSelection("codex"))?.revision, visible.revision);
  });
});

test("local profile binding reflects queued, reused, failed and unbound runtime applies", async () => {
  await withTempHome(async () => {
    const service = loadConfigService();
    const original = normalizationProfile("codex", { content: 'model = "original"\n' });
    const replacement = { ...original, id: "replacement", content: 'model = "replacement"\n' };
    await service.saveConfig(original);
    await service.saveConfig(replacement);
    const shared = await service.readSharedConfigSelection("codex", original.id);
    assert.equal(service.isLocallyAppliedProfile("codex", original.id), false);
    await service.applyConfig("codex", { profileId: original.id }, { reuseActiveProfile: true });
    assert.equal((await service.readSharedConfigSelection("codex"))?.revision, shared?.revision);
    assert.equal(service.isLocallyAppliedProfile("codex", original.id), false);
    assert.equal((await service.readCodexConfig()).config, "");
    let originalIsCurrent: (() => boolean) | undefined;
    await service.applyConfig("codex", { profileId: original.id }, { onApplied: (isCurrent) => { originalIsCurrent = isCurrent; } });
    assert.equal(service.isLocallyAppliedProfile("codex", original.id), true);
    assert.equal(originalIsCurrent?.(), true);
    assert.match((await service.readCodexConfig()).config, /model\s*=\s*"original"/);

    const switchProfile = service.applyConfig("codex", { profileId: replacement.id });
    assert.equal(service.isLocallyAppliedProfile("codex", original.id), false);
    assert.equal(service.isLocallyAppliedProfile("codex", replacement.id), false);
    await switchProfile;
    assert.equal(service.isLocallyAppliedProfile("codex", replacement.id), true);

    await assert.rejects(service.applyConfig("codex", { profileId: "missing" }), /配置档案不存在/);
    assert.equal(service.isLocallyAppliedProfile("codex", replacement.id), false);
    await service.applyConfig("codex", { profileId: original.id });
    assert.equal(service.isLocallyAppliedProfile("codex", original.id), true);
    assert.equal(originalIsCurrent?.(), false);
    await service.applyConfig("codex", { content: 'model = "unbound"\n' });
    assert.equal(service.isLocallyAppliedProfile("codex", original.id), false);
  });
});

test("Codex recovery fingerprints the verified profile readback and rejects changes to config, auth or source", async () => {
  await withTempHome(async (homeDir) => {
    const service = loadConfigService();
    const config = 'model = "original"\nmodel_provider = "original-provider"\n';
    const auth = '{"synthetic":"original"}';
    const original = normalizationProfile("codex", { content: config, authContent: auth });
    await service.saveConfig(original);
    await service.readSharedConfigSelection("codex", original.id);
    const home = path.dirname(service.getCodexRuntimePaths().config);
    const configPath = path.join(home, "config.toml");
    const authPath = path.join(home, "auth.json");
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(configPath, 'model = "stale"\n');
    await fs.writeFile(authPath, '{}');
    const bindings: Array<{ isCurrent: () => boolean; evidence: import("../../config/codexRuntimeConfigIdentity").CodexRuntimeConfigEvidence }> = [];
    await service.applyConfig("codex", { profileId: original.id }, {
      reuseActiveProfile: true,
      codexReadback: { onApplied: (isCurrent, evidence) => { bindings.push({ isCurrent, evidence }); } },
    });
    assert.equal(bindings.length, 1);
    const [binding] = bindings;
    const fingerprint = () => service.readRuntimeConfigFingerprint("codex", original.id, undefined, binding.evidence);
    assert.equal(binding.isCurrent(), true);
    assert.deepEqual(Object.keys(binding.evidence).sort(), ["identity", "provider"]);
    assert.equal(binding.evidence.provider, "original-provider");
    assert.equal(await fingerprint(), await service.readRuntimeConfigFingerprint("codex", original.id));
    await fs.writeFile(configPath, '# normalized\nmodel_provider = "original-provider"\nmodel="original"\n');
    assert.equal(await fingerprint(), await service.readRuntimeConfigFingerprint("codex", original.id));
    await fs.writeFile(configPath, config.replace("original-provider", "changed-provider"));
    await assert.rejects(fingerprint(), /原档案的运行配置已变化/);
    await fs.writeFile(configPath, config);
    await fs.writeFile(authPath, '{"synthetic":"different"}');
    await assert.rejects(fingerprint(), /原档案的运行配置已变化/);
    await fs.writeFile(authPath, auth);
    const otherHome = path.join(homeDir, "other-codex-home");
    await fs.mkdir(otherHome);
    await fs.copyFile(configPath, path.join(otherHome, "config.toml"));
    await fs.copyFile(authPath, path.join(otherHome, "auth.json"));
    process.env.CODEX_HOME = otherHome;
    await assert.rejects(fingerprint(), /原档案的运行配置已变化/);
    assert.equal(binding.isCurrent(), true);
  });
});

test("saving an active Codex profile shares the apply queue and supersedes the captured application", async (context) => {
  await withTempHome(async () => {
    const service = loadConfigService();
    const original = normalizationProfile("codex", { content: 'model = "original"\n' });
    const replacement = { ...original, id: "replacement", content: 'model = "replacement"\n' };
    await service.saveConfig(original);
    let originalIsCurrent: (() => boolean) | undefined;
    await service.applyConfig("codex", { profileId: original.id }, { onApplied: (isCurrent) => { originalIsCurrent = isCurrent; } });
    const revision = (await service.readSharedConfigSelection("codex"))?.revision;
    const rename = fs.rename;
    let signalInactiveWrite!: () => void;
    let releaseInactiveWrite!: () => void;
    const inactiveWriteStarted = new Promise<void>((resolve) => { signalInactiveWrite = resolve; });
    const inactiveWriteAllowed = new Promise<void>((resolve) => { releaseInactiveWrite = resolve; });
    const inactiveRename = context.mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
      if (path.basename(String(args[1])) === `${replacement.id}.json`) {
        signalInactiveWrite();
        await inactiveWriteAllowed;
      }
      return rename(...args);
    });
    const inactiveSave = service.saveConfig(replacement);
    await inactiveWriteStarted;
    try {
      assert.equal(originalIsCurrent?.(), true);
    } finally {
      releaseInactiveWrite();
      await inactiveSave;
      inactiveRename.mock.restore();
    }
    assert.equal(originalIsCurrent?.(), true);
    assert.equal((await service.readSharedConfigSelection("codex"))?.revision, revision);
    assert.match((await service.readCodexConfig()).config, /model\s*=\s*"original"/);

    const { config } = service.getCodexRuntimePaths();
    const auth = path.join(path.dirname(config), "auth.json");
    let failAuth = false;
    let signalConfigWrite!: () => void;
    let releaseConfigWrite!: () => void;
    let configWriteStarted = new Promise<void>((resolve) => { signalConfigWrite = resolve; });
    let configWriteAllowed = new Promise<void>((resolve) => { releaseConfigWrite = resolve; });
    context.mock.method(fs, "rename", async (...args: Parameters<typeof fs.rename>) => {
      if (args[1] === auth && failAuth) throw Object.assign(new Error("synthetic auth write failure"), { code: "EACCES" });
      if (args[1] === config) {
        signalConfigWrite();
        await configWriteAllowed;
      }
      return rename(...args);
    });

    const edited = { ...original, content: 'model = "edited"\n' };
    const save = service.saveConfig(edited);
    await configWriteStarted;
    assert.equal(originalIsCurrent?.(), false);
    assert.equal(service.isLocallyAppliedProfile("codex", original.id), false);
    const queued = service.applyConfig("codex", { profileId: original.id });
    assert.match((await service.readCodexConfig()).config, /model\s*=\s*"original"/);
    releaseConfigWrite();
    await Promise.all([save, queued]);
    assert.equal(service.isLocallyAppliedProfile("codex", original.id), true);
    assert.equal(originalIsCurrent?.(), false);
    assert.match((await service.readCodexConfig()).config, /model\s*=\s*"edited"/);

    failAuth = true;
    configWriteStarted = new Promise<void>((resolve) => { signalConfigWrite = resolve; });
    configWriteAllowed = new Promise<void>((resolve) => { releaseConfigWrite = resolve; });
    let saveFinished = false;
    const failedSave = assert.rejects(service.saveConfig({ ...original, content: 'model = "partial"\n' }), /synthetic auth write failure/)
      .then(() => { saveFinished = true; });
    await configWriteStarted;
    assert.equal(saveFinished, false);
    assert.equal(service.isLocallyAppliedProfile("codex", original.id), false);
    releaseConfigWrite();
    await failedSave;
    assert.match((await service.readCodexConfig()).config, /model\s*=\s*"partial"/);
    assert.equal(service.isLocallyAppliedProfile("codex", original.id), false);
  });
});

test("invalid JSON or TOML cannot overwrite a saved profile or runtime configuration", async () => {
  await withTempHome(async (homeDir) => {
    const service = loadConfigService();
    for (const platform of ["claude", "codex", "opencode", "grok", "kimi-code"] as const) {
      const content = ["claude", "opencode"].includes(platform) ? "{}" : 'model = "example"\n';
      const config = { id: "syntax-preservation", name: "格式保护", platform, content, createdAt: 1, updatedAt: 1 };
      await service.saveConfig(config);
      const profilePath = path.join(homeDir, platform === "kimi-code" ? ".kimi-code" : `.${platform}`, "__config", `${config.id}.json`);
      const previous = await fs.readFile(profilePath, "utf8");
      await assert.rejects(service.saveConfig({ ...config, content: "invalid syntax" }), /格式错误/);
      assert.equal(await fs.readFile(profilePath, "utf8"), previous);
    }
    const runtime = path.join(homeDir, ".codex", "config.toml");
    await fs.writeFile(runtime, 'model = "runtime-original"\n');
    await assert.rejects(service.saveConfig({ id: "syntax-preservation", name: "格式保护", platform: "codex", content: 'model = "valid"', authContent: "[", createdAt: 1, updatedAt: 2 }), /auth\.json/);
    assert.equal(await fs.readFile(runtime, "utf8"), 'model = "runtime-original"\n');
  });
});

test("OpenCode JSONC saves unchanged and invalid JSON cannot overwrite it", async () => {
  await withTempHome(async () => {
    const service = loadConfigService();
    const source = `{
  // Keep source comments intact.
  "provider": {
    "gateway": { "models": { "main": {}, }, },
  },
}`;
    const config = {
      id: "jsonc-preservation",
      name: "JSONC 保留",
      platform: "opencode" as const,
      content: source,
      createdAt: 1,
      updatedAt: 1,
    };

    await service.saveConfig(config);
    assert.equal((await service.getConfigById("opencode", config.id))?.content, source);
    await assert.rejects(service.saveConfig({ ...config, content: '{ "provider": [ }' }), /格式错误/);
    assert.equal((await service.getConfigById("opencode", config.id))?.content, source);
    const copied = await service.copyConfig({ sourcePlatform: "opencode", sourceId: config.id, targetPlatform: "opencode" });
    assert.deepEqual(JSON.parse(copied.content ?? "{}"), { provider: { gateway: { models: { main: {} } } } });
    await service.applyConfig("opencode", { content: source, openCodeSkills: [] });
    const applied = await service.getCurrentConfig("opencode");
    assert.deepEqual(JSON.parse(applied.content ?? "{}").provider, { gateway: { models: { main: {} } } });
  });
});

test("Codex runtime config only manages ~/.codex/config.toml and auth.json", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const paths = configService.getCodexRuntimePaths();

    assert.equal(paths.config, path.join(homeDir, ".codex", "config.toml"));
    assert.equal(Object.prototype.hasOwnProperty.call(paths, "env"), false);

    assert.deepEqual(await configService.getCurrentConfig("codex"), {
      content: "",
      configContent: "",
      authContent: "",
    });

    await assert.rejects(
      () => fs.stat(path.join(homeDir, ".codex", ".env")),
      (error: NodeJS.ErrnoException) => error.code === "ENOENT",
    );

    await fs.mkdir(path.join(homeDir, ".codex"), { recursive: true });
    await fs.writeFile(path.join(homeDir, ".codex", "config.toml"), "model = \"gpt-5\"\n");
    await fs.writeFile(path.join(homeDir, ".codex", ".env"), "OPENAI_API_KEY=from-env\n");

    assert.deepEqual(await configService.getCurrentConfig("codex"), {
      content: "model = \"gpt-5\"\n",
      configContent: "model = \"gpt-5\"\n",
      authContent: "",
    });
  });
});

test("Codex applyConfig writes TOML and auth without changing an existing .env", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    await fs.mkdir(path.join(homeDir, ".codex"), { recursive: true });
    await fs.writeFile(path.join(homeDir, ".codex", ".env"), "OPENAI_API_KEY=from-existing-env\n");

    await configService.applyConfig("codex", {
      content: "model = \"gpt-5\"\nmodel_provider = \"openai\"\n",
      authContent: "{\n  \"token\": \"from-profile\"\n}\n",
    });

    assert.equal(
      await fs.readFile(path.join(homeDir, ".codex", "config.toml"), "utf-8"),
      "model = \"gpt-5\"\nmodel_provider = \"openai\"\n",
    );
    assert.equal(
      await fs.readFile(path.join(homeDir, ".codex", ".env"), "utf-8"),
      "OPENAI_API_KEY=from-existing-env\n",
    );
    assert.equal(
      await fs.readFile(path.join(homeDir, ".codex", "auth.json"), "utf-8"),
      "{\n  \"token\": \"from-profile\"\n}\n",
    );

    await configService.applyConfig("codex", {
      content: "model = \"gpt-5-mini\"\n",
    });

    assert.equal(
      await fs.readFile(path.join(homeDir, ".codex", "config.toml"), "utf-8"),
      "model = \"gpt-5-mini\"\n",
    );
    assert.equal(
      await fs.readFile(path.join(homeDir, ".codex", ".env"), "utf-8"),
      "OPENAI_API_KEY=from-existing-env\n",
    );
  });
});

test("Codex concurrent profile switches are serialized without mixing runtime files", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const first = {
      content: "model = \"profile-a\"\n",
      authContent: '{\n  "token": "profile-a"\n}\n',
    };
    const second = {
      content: "model = \"profile-b\"\n",
      authContent: '{\n  "token": "profile-b"\n}\n',
    };

    for (let round = 0; round < 20; round += 1) {
      await Promise.all([
        configService.applyConfig("codex", first),
        configService.applyConfig("codex", second),
      ]);
      assert.equal(
        await fs.readFile(path.join(homeDir, ".codex", "config.toml"), "utf-8"),
        second.content,
      );
      assert.equal(
        await fs.readFile(path.join(homeDir, ".codex", "auth.json"), "utf-8"),
        second.authContent,
      );
    }
  });
});

test("Codex apply retries a transient runtime overwrite before dispatch", async (context) => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const configPath = path.join(homeDir, ".codex", "config.toml");
    const originalReadFile = fs.readFile;
    let configReads = 0;
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    context.mock.method(fs, "readFile", async (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === configPath) {
        configReads += 1;
        if (configReads === 2) {
          await fs.writeFile(configPath, 'model = "other-window"\n', "utf8");
        }
      }
      return originalReadFile(...args);
    });

    const payload = { content: 'model = "task-profile"\n', authContent: '{"mode":"test"}' };
    await configService.applyConfig("codex", payload);

    assert.equal(configReads, 4);
    assert.deepEqual(await configService.readCodexConfig(), { config: payload.content, auth: payload.authContent });
  });
});

test("Codex persistent verification failure does not block the next queued apply", async (context) => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const configPath = path.join(homeDir, ".codex", "config.toml");
    const originalReadFile = fs.readFile;
    let configReads = 0;
    await fs.mkdir(path.dirname(configPath), { recursive: true });
    context.mock.method(fs, "readFile", async (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === configPath) {
        configReads += 1;
        if (configReads <= 6 && configReads % 2 === 0) {
          await fs.writeFile(configPath, 'model = "other-window"\n', "utf8");
        }
      }
      return originalReadFile(...args);
    });

    const failed = configService.applyConfig("codex", { content: 'model = "first"\n', authContent: "{}" });
    const recovered = configService.applyConfig("codex", { content: 'model = "next"\n', authContent: "{}" });

    await assert.rejects(failed, /未成功更新配置.*Codex.*config\.toml/);
    await recovered;
    assert.equal(configReads, 8);
    assert.equal(await fs.readFile(configPath, "utf8"), 'model = "next"\n');
  });
});

test("Codex backup writes config and auth files without backing up .env", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();

    await fs.mkdir(path.join(homeDir, ".codex"), { recursive: true });
    await fs.writeFile(path.join(homeDir, ".codex", "config.toml"), "model = \"gpt-5\"\n");
    await fs.writeFile(path.join(homeDir, ".codex", ".env"), "OPENAI_API_KEY=from-env\n");
    await fs.writeFile(path.join(homeDir, ".codex", "auth.json"), "{\n  \"token\": \"from-auth\"\n}\n");

    const backups = await configService.backupCodexConfig();
    assert.equal(backups.length, 2);

    const configBackupPath = backups.find((filePath) => path.basename(filePath).startsWith("codex_config_"));
    const authBackupPath = backups.find((filePath) => path.basename(filePath).startsWith("codex_auth_"));

    assert.ok(configBackupPath, "config.toml backup should be returned");
    assert.ok(authBackupPath, "auth.json backup should be returned");
    assert.match(path.basename(configBackupPath), /^codex_config_.*\.toml$/);
    assert.match(path.basename(authBackupPath), /^codex_auth_.*\.json$/);
    assert.equal(await fs.readFile(configBackupPath, "utf-8"), "model = \"gpt-5\"\n");
    assert.equal(await fs.readFile(authBackupPath, "utf-8"), "{\n  \"token\": \"from-auth\"\n}\n");
    assert.equal(
      await fs.readFile(path.join(homeDir, ".codex", ".env"), "utf-8"),
      "OPENAI_API_KEY=from-env\n",
    );
  });
});

test("Codex saved profiles discard legacy envContent", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const config = {
      id: "codex-toml-env",
      name: "Codex TOML Env",
      platform: "codex" as const,
      content: "model = \"gpt-5\"\n",
      envContent: "OPENAI_API_KEY=from-profile\n",
      codexSkills: [],
      createdAt: 1,
      updatedAt: 1,
    };

    await configService.saveConfig(config);
    const savedPath = path.join(homeDir, ".codex", "__config", "codex-toml-env.json");
    const saved = JSON.parse(await fs.readFile(savedPath, "utf-8"));

    assert.equal(saved.platform, "codex");
    assert.equal(saved.content, "model = \"gpt-5\"\n");
    assert.equal(saved.configContent, "model = \"gpt-5\"\n");
    assert.equal(saved.envContent, undefined);
    assert.equal(saved.authContent, "{}");

    const loaded = await configService.getConfigById("codex", "codex-toml-env");
    assert.equal(loaded?.content, "model = \"gpt-5\"\n");
    assert.equal(loaded?.configContent, "model = \"gpt-5\"\n");
    assert.equal(loaded?.envContent, undefined);
    assert.equal(loaded?.authContent, "{}");

    const list = await configService.getConfigList("codex");
    assert.equal(list[0]?.envContent, undefined);
  });
});

test("Codex profile saves the edited configContent over stale legacy content", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const config = {
      id: "codex-edited-profile",
      name: "Codex Edited Profile",
      platform: "codex" as const,
      content: "model = \"stale-model\"\n",
      configContent: "model = \"updated-model\"\n",
      envContent: "OPENAI_API_KEY=from-profile\n",
      codexSkills: [],
      createdAt: 1,
      updatedAt: 2,
    };

    await configService.saveConfig(config);

    const savedPath = path.join(homeDir, ".codex", "__config", "codex-edited-profile.json");
    const saved = JSON.parse(await fs.readFile(savedPath, "utf-8"));
    assert.equal(saved.content, "model = \"updated-model\"\n");
    assert.equal(saved.configContent, "model = \"updated-model\"\n");
    assert.equal(saved.envContent, undefined);

    const reopened = await configService.getConfigById("codex", "codex-edited-profile");
    assert.equal(reopened?.content, "model = \"updated-model\"\n");
    assert.equal(reopened?.configContent, "model = \"updated-model\"\n");
  });
});

test("OpenCode runtime model config writes only ~/.opencode/config.json", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const paths = configService.getOpenCodeRuntimePaths();

    assert.equal(paths.config, path.join(homeDir, ".opencode", "config.json"));
    assert.equal(Object.prototype.hasOwnProperty.call(paths, "env"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(paths, "legacyConfig"), false);

    await configService.writeOpenCodeConfig("{\n  \"model\": \"myAPI/claude-sonnet-5\"\n}\n", "IGNORED=1\n");

    assert.equal(
      await fs.readFile(path.join(homeDir, ".opencode", "config.json"), "utf-8"),
      "{\n  \"model\": \"myAPI/claude-sonnet-5\"\n}\n",
    );
    await assert.rejects(
      () => fs.stat(path.join(homeDir, ".opencode", ".env")),
      (error: NodeJS.ErrnoException) => error.code === "ENOENT",
    );
    await assert.rejects(
      () => fs.stat(path.join(homeDir, ".config", "opencode", ".env")),
      (error: NodeJS.ErrnoException) => error.code === "ENOENT",
    );
  });
});

test("OpenCode saved profiles omit envContent and keep myAPI config content", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const config = {
      id: "native-opencode",
      name: "Native OpenCode",
      platform: "opencode" as const,
      content: JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        model: "myAPI/claude-sonnet-5",
        provider: {
          myAPI: {
            npm: "@ai-sdk/openai-compatible",
            name: "myAPI",
            options: {
              baseURL: "https://gateway.example.net/v1",
              apiKey: "<your api key>",
            },
            models: {
              "claude-sonnet-5": { name: "Claude Sonnet 5" },
            },
          },
        },
      }),
      envContent: "SHOULD_NOT_PERSIST=1",
      openCodeSkills: [],
      createdAt: 1,
      updatedAt: 1,
    };

    await configService.saveConfig(config);
    const savedPath = path.join(homeDir, ".opencode", "__config", "native-opencode.json");
    const saved = JSON.parse(await fs.readFile(savedPath, "utf-8"));

    assert.equal(saved.platform, "opencode");
    assert.equal(saved.envContent, undefined);
    assert.match(saved.content, /"myAPI"/);
    assert.doesNotMatch(saved.content, /PackyAPI|packyapi|PACKYAPI/);

    const loaded = await configService.getConfigById("opencode", "native-opencode");
    assert.equal(loaded?.envContent, undefined);
  });
});

test("OpenCode saved profiles allow an empty draft while runtime validation still requires a primary model", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const config = {
      id: "empty-opencode-draft",
      name: "Empty OpenCode Draft",
      platform: "opencode" as const,
      content: "{}",
      openCodeSkills: [],
      createdAt: 1,
      updatedAt: 1,
    };

    await configService.saveConfig(config);

    const savedPath = path.join(homeDir, ".opencode", "__config", "empty-opencode-draft.json");
    const saved = JSON.parse(await fs.readFile(savedPath, "utf-8"));
    assert.equal(saved.content, "{}");

    const validation = configService.validateOpenCodeConfigForRun(saved.content, undefined, {});
    assert.equal(validation.ok, false);
    assert.ok(validation.issues.some((issue) => issue.code === "role-model-missing"));
  });
});

test("OpenCode current model config ignores the separate global MCP opencode.json", async () => {
  await withTempHome(async (homeDir) => {
    await fs.mkdir(path.join(homeDir, ".config", "opencode"), { recursive: true });
    await fs.writeFile(
      path.join(homeDir, ".config", "opencode", "opencode.json"),
      "{\n  \"mcp\": {\n    \"pencil\": {\n      \"enabled\": true\n    }\n  }\n}\n",
    );

    const configService = loadConfigService();
    assert.deepEqual(await configService.getCurrentConfig("opencode"), {
      content: "",
    });

    await configService.applyConfig("opencode", {
      content: "{\n  \"model\": \"myAPI/claude-sonnet-5\"\n}\n",
    });

    assert.equal(
      await fs.readFile(path.join(homeDir, ".opencode", "config.json"), "utf-8"),
      "{\n  \"model\": \"myAPI/claude-sonnet-5\"\n}\n",
    );
    assert.equal(
      await fs.readFile(path.join(homeDir, ".config", "opencode", "opencode.json"), "utf-8"),
      "{\n  \"mcp\": {\n    \"pencil\": {\n      \"enabled\": true\n    }\n  }\n}\n",
    );
  });
});

test("OpenCode config UI exposes separate model and MCP config paths", async () => {
  const uiScript = await fs.readFile(
    path.join(process.cwd(), "media", "config", "assets", "config-app-ui.js"),
    "utf-8",
  );

  assert.match(uiScript, /OpenCode 模型配置 config\.json/);
  assert.match(uiScript, /~\/\.opencode\/config\.json/);
  assert.match(uiScript, /\$\{XDG_CONFIG_HOME:-~\/\.config\}\/opencode\/opencode\.json/);
  assert.match(uiScript, /模型\/Provider 配置/);
  assert.match(uiScript, /全局 MCP 配置/);
  assert.match(uiScript, /myAPI 双模型范例/);
  assert.match(uiScript, /myAPI\/main-chat-model/);
  assert.doesNotMatch(uiScript, /opencode-env|插件辅助档案/);
  assert.doesNotMatch(uiScript, /PackyAPI|packyapi|PACKYAPI/);

  const sampleMatch = uiScript.match(/opencode:\s*\{\s*settings:\s*`([\s\S]*?)`,\s*\},/);
  assert.ok(sampleMatch, "OpenCode config.json sample should be present");

  const sampleText = sampleMatch[1];
  const sample = JSON.parse(sampleText);

  assert.equal(sampleText.replace(/\r\n/g, "\n"), JSON.stringify(sample, null, 2));
  assert.doesNotMatch(sampleText, /\.env/i);
  assert.equal(sample.$schema, "https://opencode.ai/config.json");
  assert.equal(sample.model, "myAPI/main-chat-model");
  assert.equal(sample.small_model, "myAPI/small-task-model");
  assert.equal(sample.provider.myAPI.npm, "@ai-sdk/openai-compatible");
  assert.equal(sample.provider.myAPI.name, "myAPI");
  assert.equal(sample.provider.myAPI.options.baseURL, "http://127.0.0.1:33391/v1");
  assert.equal(sample.provider.myAPI.options.apiKey, "your_apikey");
  assert.ok(Object.prototype.hasOwnProperty.call(sample.provider.myAPI.models, "main-chat-model"));
  assert.ok(Object.prototype.hasOwnProperty.call(sample.provider.myAPI.models, "small-task-model"));
  assert.equal(Object.prototype.hasOwnProperty.call(sample, "mcp"), false);

  const configService = loadConfigService();
  const validation = configService.validateOpenCodeConfigForRun(sampleText, undefined, {});
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.issues, []);
});

async function withGrokHome<T>(homeDir: string, run: (grokHome: string) => Promise<T>): Promise<T> {
  const grokHome = path.join(homeDir, "grok-home");
  const original = process.env.GROK_HOME;
  process.env.GROK_HOME = grokHome;
  try {
    return await run(grokHome);
  } finally {
    restoreEnvironmentVariable("GROK_HOME", original);
  }
}

function backupStamp(filePath: string): string {
  const match = path.basename(filePath).match(/_(\d{4}-\d{2}-\d{2}T.*)\.(json|toml)$/);
  assert.ok(match, `backup name should include a timestamp: ${filePath}`);
  return match[1];
}

test("legacy gemini runtime calls follow OpenCode and unknown platforms stay rejected", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const openCodeConfig = path.join(homeDir, ".opencode", "config.json");
    const globalMcp = path.join(homeDir, ".config", "opencode", "opencode.json");
    await fs.mkdir(path.dirname(globalMcp), { recursive: true });
    await fs.writeFile(globalMcp, "{\"mcp\":{\"pencil\":true}}\n");

    assert.deepEqual(await configService.getCurrentConfig("gemini"), { content: "" });
    assert.equal(Object.prototype.hasOwnProperty.call(await configService.getCurrentConfig("gemini"), "envContent"), false);
    await configService.applyConfig("gemini", { content: "not json" });
    assert.equal(await fs.readFile(openCodeConfig, "utf8"), "not json");
    assert.equal(await fs.readFile(globalMcp, "utf8"), "{\"mcp\":{\"pencil\":true}}\n");
    await assert.rejects(
      () => fs.stat(path.join(homeDir, ".opencode", ".env")),
      (error: NodeJS.ErrnoException) => error.code === "ENOENT",
    );

    await configService.applyConfig("opencode", {
      content: "{}",
      geminiSkills: [{ name: "legacy", path: "/tmp/legacy", enabled: false }],
    } as Parameters<typeof configService.applyConfig>[1]);
    assert.match(await fs.readFile(openCodeConfig, "utf8"), /legacy/);

    await assert.rejects(
      () => configService.getCurrentConfig("unknown-platform" as "claude"),
      /Unsupported config platform: unknown-platform/,
    );
    await assert.rejects(
      () => configService.applyConfig("unknown-platform" as "claude", { content: "{}" }),
      /Unsupported config platform: unknown-platform/,
    );
    await assert.rejects(
      () => configService.backupConfig("unknown-platform" as "claude"),
      /Unsupported config platform: unknown-platform/,
    );
  });
});

test("Claude apply keeps MCP object checks, shallow merge, and settings-before-MCP order", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const settingsPath = path.join(homeDir, ".claude", "settings.json");
    const mcpPath = path.join(homeDir, ".claude.json");
    await fs.mkdir(path.dirname(settingsPath), { recursive: true });
    await fs.writeFile(mcpPath, JSON.stringify({ keep: true, mcpServers: { a: 1 } }));

    await assert.rejects(
      () => configService.applyConfig("claude", { content: "{\"ok\":true}", mcpContent: "[]" }),
      /MCP 配置必须是对象/,
    );
    assert.equal(await fs.readFile(settingsPath, "utf8"), "{\"ok\":true}");
    assert.equal(await fs.readFile(mcpPath, "utf8"), JSON.stringify({ keep: true, mcpServers: { a: 1 } }));

    await configService.applyConfig("claude", {
      content: "{\"ok\":true}",
      mcpContent: "",
    });
    assert.equal(await fs.readFile(mcpPath, "utf8"), JSON.stringify({ keep: true, mcpServers: { a: 1 } }));

    await configService.applyConfig("claude", {
      content: "{\"ok\":true}",
      mcpContent: JSON.stringify({ mcpServers: { b: 2 } }),
    });
    assert.deepEqual(JSON.parse(await fs.readFile(mcpPath, "utf8")), {
      keep: true,
      mcpServers: { b: 2 },
    });
  });
});

test("Codex apply prefers content over configContent and preserves auth when omitted", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const codexDir = path.join(homeDir, ".codex");
    await fs.mkdir(codexDir, { recursive: true });
    await fs.writeFile(path.join(codexDir, "config.toml"), "model = \"old\"\n");
    await fs.writeFile(path.join(codexDir, "auth.json"), "{\"token\":\"kept\"}");
    await fs.writeFile(path.join(codexDir, ".env"), "OPENAI_API_KEY=keep\n");

    await configService.applyConfig("codex", {
      content: "",
      configContent: "model = \"from-config-content\"\n",
    });
    assert.equal(await fs.readFile(path.join(codexDir, "config.toml"), "utf8"), "");
    assert.equal(await fs.readFile(path.join(codexDir, "auth.json"), "utf8"), "{\"token\":\"kept\"}");

    await configService.applyConfig("codex", {
      configContent: "model = \"from-config-content\"\n",
      authContent: "",
    });
    assert.equal(await fs.readFile(path.join(codexDir, "config.toml"), "utf8"), "model = \"from-config-content\"\n");
    assert.equal(await fs.readFile(path.join(codexDir, "auth.json"), "utf8"), "");
    assert.equal(await fs.readFile(path.join(codexDir, ".env"), "utf8"), "OPENAI_API_KEY=keep\n");

    await assert.rejects(
      () => configService.applyConfig("codex", {}),
      /Codex 配置不完整/,
    );
    assert.equal(await fs.readFile(path.join(codexDir, "config.toml"), "utf8"), "model = \"from-config-content\"\n");
  });
});

test("runtime backups keep prefixes, shared timestamps, content, and backup list order", async () => {
  await withTempHome(async (homeDir) => {
    await withGrokHome(homeDir, async (grokHome) => {
      const configService = loadConfigService();
      await fs.mkdir(path.join(homeDir, ".claude"), { recursive: true });
      await fs.mkdir(path.join(homeDir, ".codex"), { recursive: true });
      await fs.mkdir(path.join(homeDir, ".opencode"), { recursive: true });
      await fs.writeFile(path.join(homeDir, ".claude", "settings.json"), "{\"claude\":true}");
      await fs.writeFile(path.join(homeDir, ".claude.json"), "{\"mcp\":true}");
      await fs.writeFile(path.join(homeDir, ".codex", "config.toml"), "model = \"codex\"\n");
      await fs.writeFile(path.join(homeDir, ".codex", "auth.json"), "{\"token\":\"auth\"}");
      await fs.writeFile(path.join(homeDir, ".codex", ".env"), "SECRET=1\n");
      await fs.writeFile(path.join(homeDir, ".opencode", "config.json"), "{\"model\":\"open\"}");
      await fs.mkdir(grokHome, { recursive: true });
      await fs.writeFile(path.join(grokHome, "config.toml"), "kept = true\n");

      const claudeBackups = await configService.backupConfig("claude");
      const codexBackups = await configService.backupConfig("codex");
      const openCodeBackups = await configService.backupConfig("opencode");
      const grokBackups = await configService.backupConfig("grok");
      const directClaude = await configService.backupClaudeConfig();

      assert.deepEqual(claudeBackups.map((filePath) => path.basename(filePath).replace(/_\d{4}-\d{2}-\d{2}T.*(?=\.(json|toml)$)/, "_STAMP")), [
        "claude_settings_STAMP.json",
        "claude_mcp_STAMP.json",
      ]);
      assert.equal(backupStamp(claudeBackups[0]), backupStamp(claudeBackups[1]));
      assert.equal(await fs.readFile(claudeBackups[0], "utf8"), "{\"claude\":true}");
      assert.equal(await fs.readFile(claudeBackups[1], "utf8"), "{\"mcp\":true}");
      assert.deepEqual(codexBackups.map((filePath) => path.basename(filePath).replace(/_\d{4}-\d{2}-\d{2}T.*(?=\.(json|toml)$)/, "_STAMP")), [
        "codex_config_STAMP.toml",
        "codex_auth_STAMP.json",
      ]);
      assert.equal(backupStamp(codexBackups[0]), backupStamp(codexBackups[1]));
      assert.equal(await fs.readFile(codexBackups[0], "utf8"), "model = \"codex\"\n");
      assert.equal(await fs.readFile(codexBackups[1], "utf8"), "{\"token\":\"auth\"}");
      assert.deepEqual(openCodeBackups.map((filePath) => path.basename(filePath)), [
        `opencode_config_${backupStamp(openCodeBackups[0])}.json`,
      ]);
      assert.equal(await fs.readFile(openCodeBackups[0], "utf8"), "{\"model\":\"open\"}");
      assert.deepEqual(grokBackups.map((filePath) => path.basename(filePath)), [
        `grok_config_${backupStamp(grokBackups[0])}.toml`,
      ]);
      assert.equal(await fs.readFile(grokBackups[0], "utf8"), "kept = true\n");
      assert.equal(directClaude.length, 2);
      assert.match(path.basename(directClaude[0]), /^claude_settings_.*\.json$/);
      assert.equal(path.dirname(claudeBackups[0]), path.join(homeDir, ".ai_cli_tools_backups"));

      const backupNames = (await fs.readdir(path.join(homeDir, ".ai_cli_tools_backups"))).join("\n");
      assert.doesNotMatch(backupNames, /\.env/);
      assert.equal(await fs.readFile(path.join(homeDir, ".codex", ".env"), "utf8"), "SECRET=1\n");

      const claudeList = await configService.getBackupList("claude");
      assert.deepEqual(claudeList, claudeList.slice().sort().reverse());
      assert.ok(claudeList.includes(path.basename(claudeBackups[0])));
      assert.ok(claudeList.includes(path.basename(directClaude[1])));
      const openCodeList = await configService.getBackupList("gemini");
      assert.deepEqual(openCodeList, [path.basename(openCodeBackups[0])]);
    });
  });
});

test("DSH and Kimi Code backups keep exact names, raw content, and DSH 0o600 mode", async () => {
  const isPosix = process.platform !== "win32";
  await withTempHome(async (homeDir) => {
    const kimiHome = path.join(homeDir, "kimi-home");
    const originalKimiHome = process.env.KIMI_CODE_HOME;
    const originalDshHome = process.env.DSH_HOME;
    process.env.KIMI_CODE_HOME = kimiHome;
    process.env.DSH_HOME = homeDir;
    try {
      const configService = loadConfigService();
      const { createKimiCodeDefaultConfigText } =
        require("../../config/kimiCodeConfig") as typeof import("../../config/kimiCodeConfig");
      const kimiText = createKimiCodeDefaultConfigText({ permissionMode: "manual" })
        .replace("max_context_size = 262144", "max_context_size = 262144\nkept_note = \"raw-kimi\"");
      await fs.mkdir(kimiHome, { recursive: true });
      await fs.writeFile(path.join(kimiHome, "config.toml"), kimiText, "utf-8");
      const dshProfileDir = path.join(homeDir, "__config");
      await fs.mkdir(dshProfileDir, { recursive: true });
      await fs.writeFile(path.join(dshProfileDir, "active-profile.json"), "{\"profile\":\"dsh-raw\"}\n", "utf-8");

      const dshBackups = await configService.backupConfig("dsh");
      assert.equal(dshBackups.length, 1);
      assert.match(path.basename(dshBackups[0]), /^dsh_config_\d{4}-\d{2}-\d{2}T.*\.json$/);
      assert.equal(await fs.readFile(dshBackups[0], "utf8"), "{\"profile\":\"dsh-raw\"}\n");
      if (isPosix) {
        const dshStat = await fs.stat(dshBackups[0]);
        assert.equal(dshStat.mode & 0o777, 0o600);
      }

      const kimiBackups = await configService.backupConfig("kimi-code");
      assert.equal(kimiBackups.length, 1);
      assert.match(path.basename(kimiBackups[0]), /^kimi-code_config_\d{4}-\d{2}-\d{2}T.*\.toml$/);
      assert.equal(await fs.readFile(kimiBackups[0], "utf8"), kimiText);
      if (isPosix) {
        const referencePath = path.join(path.dirname(kimiBackups[0]), "reference_default_mode_file");
        await fs.writeFile(referencePath, "reference", "utf-8");
        const kimiStat = await fs.stat(kimiBackups[0]);
        const referenceStat = await fs.stat(referencePath);
        assert.equal(kimiStat.mode & 0o777, referenceStat.mode & 0o777);
      }

      const dshDirect = await configService.backupDshConfig();
      const kimiDirect = await configService.backupKimiCodeConfig();
      assert.equal(dshDirect.length, 1);
      assert.equal(kimiDirect.length, 1);
      assert.match(path.basename(dshDirect[0]), /^dsh_config_.*\.json$/);
      assert.match(path.basename(kimiDirect[0]), /^kimi-code_config_.*\.toml$/);
      if (isPosix) {
        assert.equal((await fs.stat(dshDirect[0])).mode & 0o777, 0o600);
      }

      // getBackupList 对 dsh 与 kimi-code 各自只返回自己的前缀，且为字典序逆序。
      // 同毫秒内两次备份共享时间戳会覆盖同名文件（无跨调用唯一性保证），所以不断言列表长度为 2。
      const dshList = await configService.getBackupList("dsh");
      assert.ok(dshList.length >= 1);
      assert.ok(dshList.every((name) => name.startsWith("dsh_")));
      assert.deepEqual(dshList, dshList.slice().sort().reverse());
      const kimiList = await configService.getBackupList("kimi-code");
      assert.ok(kimiList.length >= 1);
      assert.ok(kimiList.every((name) => name.startsWith("kimi-code_")));
      assert.deepEqual(kimiList, kimiList.slice().sort().reverse());
    } finally {
      restoreEnvironmentVariable("KIMI_CODE_HOME", originalKimiHome);
      if (originalDshHome === undefined) {
        delete process.env.DSH_HOME;
      } else {
        process.env.DSH_HOME = originalDshHome;
      }
    }
  });
});

test("getBackupList isolates all platform prefixes against cross-platform noise", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const backupDir = path.join(homeDir, ".ai_cli_tools_backups");
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(path.join(backupDir, "claude_settings_2026-01-01T00-00-00-000Z.json"), "{}");
    await fs.writeFile(path.join(backupDir, "claude_settings_2026-01-02T00-00-00-000Z.json"), "{}");
    await fs.writeFile(path.join(backupDir, "claude_mcp_2026-01-01T00-00-00-000Z.json"), "{}");
    await fs.writeFile(path.join(backupDir, "codex_config_2026-01-01T00-00-00-000Z.toml"), "");
    await fs.writeFile(path.join(backupDir, "codex_auth_2026-01-01T00-00-00-000Z.json"), "{}");
    await fs.writeFile(path.join(backupDir, "opencode_config_2026-01-01T00-00-00-000Z.json"), "{}");
    await fs.writeFile(path.join(backupDir, "grok_config_2026-01-01T00-00-00-000Z.toml"), "");
    await fs.writeFile(path.join(backupDir, "dsh_config_2026-01-01T00-00-00-000Z.json"), "{}");
    await fs.writeFile(path.join(backupDir, "kimi-code_config_2026-01-01T00-00-00-000Z.toml"), "");
    await fs.writeFile(path.join(backupDir, "zcode_provider_config.json.bak-123"), "{}");
    await fs.writeFile(path.join(backupDir, "unrelated.txt"), "noise");

    const expected: Record<string, string[]> = {
      claude: [
        "claude_settings_2026-01-02T00-00-00-000Z.json",
        "claude_settings_2026-01-01T00-00-00-000Z.json",
        "claude_mcp_2026-01-01T00-00-00-000Z.json",
      ],
      codex: ["codex_config_2026-01-01T00-00-00-000Z.toml", "codex_auth_2026-01-01T00-00-00-000Z.json"],
      opencode: ["opencode_config_2026-01-01T00-00-00-000Z.json"],
      grok: ["grok_config_2026-01-01T00-00-00-000Z.toml"],
      dsh: ["dsh_config_2026-01-01T00-00-00-000Z.json"],
      "kimi-code": ["kimi-code_config_2026-01-01T00-00-00-000Z.toml"],
      zcode: ["zcode_provider_config.json.bak-123"],
    };

    for (const [platform, names] of Object.entries(expected)) {
      const list = await configService.getBackupList(platform as "claude");
      assert.deepEqual(list, [...names], `backup list for ${platform}`);
      assert.ok(list.every((name) => !path.isAbsolute(name)), `${platform} list returns base names`);
    }
    const geminiList = await configService.getBackupList("gemini");
    assert.deepEqual(geminiList, expected.opencode);
    await assert.rejects(
      () => configService.getBackupList("unknown-platform" as "claude"),
      /Unsupported config platform: unknown-platform/,
    );
  });
});

test("backup failures from the underlying reads propagate without partial swallowing", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const blockedGrokHome = path.join(homeDir, "grok-blocked");
    const originalGrokHome = process.env.GROK_HOME;
    process.env.GROK_HOME = blockedGrokHome;
    try {
      const grokConfigPath = path.join(blockedGrokHome, "config.toml");
      await fs.mkdir(grokConfigPath, { recursive: true });
      await assert.rejects(
        () => configService.backupConfig("grok"),
        (error: NodeJS.ErrnoException) => error.code === "EISDIR",
      );

      const codexDir = path.join(homeDir, ".codex");
      await fs.mkdir(path.join(codexDir, "config.toml"), { recursive: true });
      await fs.mkdir(path.join(codexDir, "auth.json"), { recursive: true });
      await assert.rejects(
        () => configService.backupConfig("codex"),
        (error: NodeJS.ErrnoException) => error.code === "EISDIR",
      );
      const backupDir = path.join(homeDir, ".ai_cli_tools_backups");
      const codexBackupNames = (await fs.readdir(backupDir)).filter((file) => file.startsWith("codex_"));
      assert.deepEqual(codexBackupNames, []);
    } finally {
      restoreEnvironmentVariable("GROK_HOME", originalGrokHome);
    }
  });
});

async function useHome<T>(homeDir: string, run: () => Promise<T>): Promise<T> {
  process.env.HOME = homeDir;
  process.env.USERPROFILE = homeDir;
  return run();
}

test("default profiles skip native archives, ignore hidden OpenCode migrations, and isolate read and save failures", async () => {
  await withTempHome(async (homeDir) => {
    const configService = loadConfigService();
    const claudeProfileDir = path.join(homeDir, ".claude", "__config");
    await fs.mkdir(claudeProfileDir, { recursive: true });
    await fs.writeFile(path.join(claudeProfileDir, "existing.json"), JSON.stringify({
      id: "existing",
      name: "Existing",
      platform: "claude",
      content: "{}",
      createdAt: 1,
      updatedAt: 1,
    }));
    await fs.mkdir(path.join(homeDir, ".claude", "settings.json"), { recursive: true });
    assert.equal(await configService.initDefaultConfig("claude"), null);
    assert.equal((await fs.readdir(claudeProfileDir)).filter((file) => file.endsWith(".json")).length, 1);

    const claudeFallbackHome = path.join(homeDir, "claude-fallback");
    const fallback = await useHome(claudeFallbackHome, async () => {
      const reloaded = loadConfigService();
      await fs.mkdir(path.join(claudeFallbackHome, ".claude", "settings.json"), { recursive: true });
      await fs.mkdir(path.join(claudeFallbackHome, ".claude.json"), { recursive: true });
      return reloaded.initDefaultConfig("claude");
    });
    assert.ok(fallback);
    assert.equal(fallback?.content, "{}");
    assert.equal(fallback?.mcpContent, "{}");
    assert.deepEqual(fallback?.claudeSkills, []);
    assert.equal(fallback?.name, "默认");
    const savedFallback = JSON.parse(await fs.readFile(
      path.join(claudeFallbackHome, ".claude", "__config", `${fallback?.id}.json`),
      "utf8",
    ));
    assert.equal(savedFallback.content, "{}");
    assert.equal(savedFallback.mcpContent, "{}");
    assert.deepEqual(savedFallback.claudeSkills, []);
    assert.equal(await useHome(claudeFallbackHome, () => loadConfigService().initDefaultConfig("claude")), null);

    const codexFallback = await useHome(path.join(homeDir, "codex-fallback"), async () => {
      const reloaded = loadConfigService();
      const codexDir = path.join(homeDir, "codex-fallback", ".codex");
      await fs.mkdir(path.join(codexDir, "config.toml"), { recursive: true });
      await fs.mkdir(path.join(codexDir, "auth.json"), { recursive: true });
      return reloaded.initDefaultConfig("codex");
    });
    assert.equal(codexFallback?.content, "");
    assert.equal(codexFallback?.configContent, "");
    assert.equal(codexFallback?.authContent, "{}");
    assert.deepEqual(codexFallback?.codexSkills, []);

    const openCodeFallback = await useHome(path.join(homeDir, "opencode-fallback"), async () => {
      const reloaded = loadConfigService();
      await fs.mkdir(path.join(homeDir, "opencode-fallback", ".opencode", "config.json"), { recursive: true });
      return reloaded.initDefaultConfig("opencode");
    });
    assert.equal(openCodeFallback?.content, "{}");
    assert.deepEqual(openCodeFallback?.openCodeSkills, []);

    await useHome(homeDir, async () => undefined);
    const openCodeService = loadConfigService();
    const openCodeProfileDir = path.join(homeDir, ".opencode", "__config");
    await fs.mkdir(openCodeProfileDir, { recursive: true });
    await fs.writeFile(path.join(openCodeProfileDir, "opencode_migrated_old.json"), JSON.stringify({
      id: "opencode_migrated_old",
      name: "[Claude] hidden",
      platform: "opencode",
      content: "{}",
      createdAt: 1,
      updatedAt: 1,
    }));
    await fs.mkdir(path.dirname(path.join(homeDir, ".opencode", "config.json")), { recursive: true });
    await fs.writeFile(path.join(homeDir, ".opencode", "config.json"), "{}\n");
    const created = await openCodeService.initDefaultConfig("opencode");
    assert.ok(created);
    assert.equal(created?.platform, "opencode");
    assert.deepEqual(created?.openCodeSkills, []);
    assert.equal((await openCodeService.getConfigList("opencode")).length, 1);
    assert.equal((await openCodeService.getConfigList("gemini")).length, 1);
    assert.equal(await openCodeService.initDefaultConfig("gemini"), null);

    const saveFailureHome = path.join(homeDir, "opencode-save-failure");
    await useHome(saveFailureHome, async () => {
      const saveFailureService = loadConfigService();
      await fs.mkdir(path.join(saveFailureHome, ".opencode"), { recursive: true });
      const invalidRuntime = "{\n  \"provider\": {\n    \"myprovider\": {}\n  }\n}\n";
      await fs.writeFile(path.join(saveFailureHome, ".opencode", "config.json"), invalidRuntime);
      await assert.rejects(
        () => saveFailureService.initDefaultConfig("opencode"),
        /placeholder provider "myprovider"/,
      );
      assert.equal(await fs.readFile(path.join(saveFailureHome, ".opencode", "config.json"), "utf8"), invalidRuntime);
      const savedNames = (await fs.readdir(path.join(saveFailureHome, ".opencode", "__config")))
        .filter((file) => file.endsWith(".json") && file !== "config-order.json");
      assert.deepEqual(savedNames, []);
    });
  });
});

test("Grok runtime keeps a missing file empty and does not replace invalid content", async () => {
  await withTempHome(async (homeDir) => {
    await withGrokHome(homeDir, async (grokHome) => {
      const configService = loadConfigService();
      const configPath = path.join(grokHome, "config.toml");
      assert.deepEqual(await configService.getCurrentConfig("grok"), {
        content: "",
        configContent: "",
      });
      await assert.rejects(
        () => fs.stat(configPath),
        (error: NodeJS.ErrnoException) => error.code === "ENOENT",
      );

      const valid = "[models]\ndefault = \"grok\"\n\n[model.grok]\nmodel = \"grok-4\"\nkept_note = \"leave-me\"\n";
      await configService.applyConfig("grok", { configContent: valid });
      assert.equal(await fs.readFile(configPath, "utf8"), valid);

      await assert.rejects(() => configService.applyConfig("grok", { content: "   ", configContent: valid }));
      await assert.rejects(() => configService.applyConfig("grok", { content: "models = [\n" }));
      await assert.rejects(
        () => configService.applyConfig("grok", {
          content: "[models]\ndefault_reasoning_effort = \"nope\"\n\n[model.grok]\nmodel = \"grok-4\"\n",
        }),
        /default_reasoning_effort/,
      );
      assert.equal(await fs.readFile(configPath, "utf8"), valid);

      await fs.rm(configPath);
      await fs.mkdir(configPath);
      await assert.rejects(() => configService.getCurrentConfig("grok"), (error: NodeJS.ErrnoException) => error.code === "EISDIR");
      const created = await configService.initDefaultConfig("grok");
      assert.equal(created?.content, "");
      assert.equal(created?.configContent, "");
      assert.deepEqual(created?.grokSkills, []);
      const saved = JSON.parse(await fs.readFile(
        path.join(grokHome, "__config", `${created?.id}.json`),
        "utf8",
      ));
      assert.equal(saved.content, "");
      assert.equal(saved.configContent, "");
      assert.deepEqual(saved.grokSkills, []);
    });
  });
});

test("Kimi Code runtime reads and writes ~/.kimi-code/config.toml without replacing invalid content", async () => {
  await withTempHome(async (homeDir) => {
    const kimiHome = path.join(homeDir, "kimi-home");
    const originalKimiHome = process.env.KIMI_CODE_HOME;
    process.env.KIMI_CODE_HOME = kimiHome;
    try {
      const configService = loadConfigService();
      const { createKimiCodeDefaultConfigText, parseKimiCodeConfigModels } =
        require("../../config/kimiCodeConfig") as typeof import("../../config/kimiCodeConfig");
      const configPath = path.join(kimiHome, "config.toml");
      assert.deepEqual(await configService.getCurrentConfig("kimi-code"), {
        content: "",
        configContent: "",
      });

      // 首次进入：没有文件时按默认模型生成，且可直接被官方 CLI 校验。
      const created = await configService.initDefaultConfig("kimi-code");
      assert.ok(created);
      assert.equal(created?.platform, "kimi-code");
      assert.equal(parseKimiCodeConfigModels(created?.configContent ?? "").defaultModel, "kimi-k3.1-pro");
      assert.equal(created?.content, created?.configContent);

      // 应用有效配置后落盘内容与传入一致（TOML 不做 JSON 格式化）。
      const valid = createKimiCodeDefaultConfigText({ permissionMode: "manual" })
        .replace("max_context_size = 262144", "max_context_size = 262144\nkept_note = \"leave-me\"");
      await configService.applyConfig("kimi-code", { content: valid, configContent: valid });
      assert.equal(await fs.readFile(configPath, "utf8"), valid);

      // 非法内容不覆盖上一份有效文件。
      await assert.rejects(
        () => configService.applyConfig("kimi-code", { content: "default_permission_mode = \"never\"\n" }),
        /default_permission_mode 无效/,
      );
      await assert.rejects(
        () => configService.applyConfig("kimi-code", { content: "models = [\n" }),
      );
      assert.equal(await fs.readFile(configPath, "utf8"), valid);
      const keptNote = await fs.readFile(configPath, "utf8");
      assert.match(keptNote, /kept_note = "leave-me"/, "未展示字段要保留");

      const current = await configService.getCurrentConfig("kimi-code");
      assert.equal(parseKimiCodeConfigModels(current.content ?? "").permissionMode, "manual");
    } finally {
      restoreEnvironmentVariable("KIMI_CODE_HOME", originalKimiHome);
    }
  });
});

test("Kimi Code config profiles persist TOML and reject a cross-platform copy", async () => {
  await withTempHome(async (homeDir) => {
    const kimiHome = path.join(homeDir, "kimi-home");
    const originalKimiHome = process.env.KIMI_CODE_HOME;
    process.env.KIMI_CODE_HOME = kimiHome;
    try {
      const configService = loadConfigService();
      const { createKimiCodeDefaultConfigText } =
        require("../../config/kimiCodeConfig") as typeof import("../../config/kimiCodeConfig");
      const text = createKimiCodeDefaultConfigText();
      await configService.saveConfig({
        id: "kimi-profile",
        name: "Kimi",
        platform: "kimi-code",
        content: text,
        configContent: text,
        createdAt: 1,
        updatedAt: 1,
      });
      const stored = JSON.parse(await fs.readFile(
        path.join(kimiHome, "__config", "kimi-profile.json"),
        "utf8",
      ));
      assert.equal(stored.platform, "kimi-code");
      assert.match(stored.content, /default_model = "kimi-k3\.1-pro"/);
      assert.equal(stored.codexSkills, undefined);
      assert.equal(stored.grokSkills, undefined);

      const back = await configService.getConfigById("kimi-code", "kimi-profile");
      assert.equal(back?.configContent, text);

      // 保存档案时缺少 max_context_size 自动补默认窗口并持久化到档案 JSON
      await configService.saveConfig({
        id: "kimi-profile",
        name: "Kimi",
        platform: "kimi-code",
        content: text.replace("max_context_size = 262144\n", ""),
        configContent: text.replace("max_context_size = 262144\n", ""),
        createdAt: 1,
        updatedAt: 2,
      });
      const storedAfterFill = JSON.parse(await fs.readFile(
        path.join(kimiHome, "__config", "kimi-profile.json"),
        "utf8",
      ));
      assert.match(storedAfterFill.content, /max_context_size = 262144/);
      assert.equal(storedAfterFill.content, storedAfterFill.configContent);

      // 同平台复制保留内容
      const copy = await configService.copyConfig({
        sourceId: "kimi-profile",
        sourcePlatform: "kimi-code",
        targetPlatform: "kimi-code",
        name: "Kimi 副本",
      });
      assert.equal(copy.platform, "kimi-code");
      assert.match(String(copy.configContent), /kimi-k3\.1-pro/);

      // 跨平台复制被拒绝：TOML 不能搬进 Codex/Grok，也不能把别的平台内容伪装成 kimi-code
      await assert.rejects(
        () => configService.copyConfig({
          sourceId: "kimi-profile",
          sourcePlatform: "kimi-code",
          targetPlatform: "codex",
        }),
        /Kimi Code configs can only be copied as Kimi Code configs/,
      );
    } finally {
      restoreEnvironmentVariable("KIMI_CODE_HOME", originalKimiHome);
    }
  });
});

test("DSH profile storage keeps only root apiKey, drops skill toggles, and accepts dsh skills", async () => {
  await withTempHome(async (homeDir) => {
    const previousHome = process.env.DSH_HOME;
    const previousKey = process.env.SINITEK_DSH_API_KEY;
    const secret = "sk-fixturekey123456";
    process.env.DSH_HOME = homeDir;
    process.env.SINITEK_DSH_API_KEY = secret;
    try {
      const configService = loadConfigService();
      const { createDshExampleProfileText } = require("../../cli/dshConfigModels") as typeof import("../../cli/dshConfigModels");
      const example = createDshExampleProfileText();
      const config = {
        id: "dsh-profile",
        name: "DSH",
        platform: "dsh" as const,
        content: example,
        configContent: example,
        claudeSkills: [{ name: "x", path: "/tmp/x", enabled: true }],
        codexSkills: [{ name: "x", path: "/tmp/x", enabled: true }],
        openCodeSkills: [{ name: "x", path: "/tmp/x", enabled: true }],
        grokSkills: [{ name: "x", path: "/tmp/x", enabled: true }],
        createdAt: 1,
        updatedAt: 1,
      };
      await configService.saveConfig(config);
      const saved = JSON.parse(await fs.readFile(path.join(homeDir, "__config", "dsh-profile.json"), "utf8"));
      assert.equal(saved.claudeSkills, undefined);
      assert.equal(saved.codexSkills, undefined);
      assert.equal(saved.openCodeSkills, undefined);
      assert.equal(saved.grokSkills, undefined);
      assert.equal(JSON.stringify(saved).includes(secret), false);
      const loaded = await configService.getConfigById("dsh", "dsh-profile");
      assert.equal(loaded?.claudeSkills, undefined);
      assert.equal(loaded?.grokSkills, undefined);
      assert.deepEqual(
        [...configService.CLI_GLOBAL_SKILL_PLATFORMS],
        ["claude", "codex", "opencode", "grok", "dsh", "kimi-code", "zcode", "pi"],
      );
      assert.equal(configService.readDshUnsupportedCapability("explicitSkillsApi").supported, false);
      assert.equal(configService.readDshUnsupportedCapability("nativeCompaction").supported, false);

      await fs.mkdir(path.join(homeDir, "skills", "demo"), { recursive: true });
      await fs.writeFile(path.join(homeDir, "skills", "demo", "SKILL.md"), "---\ndescription: demo\n---\n# demo\n", "utf8");
      const listed = await configService.getCliSkillsList("dsh");
      assert.equal(listed.directory, path.join(homeDir, "skills"));
      assert.deepEqual(listed.skills.map((skill) => skill.name), ["demo"]);

      const poisoned = example.replace('"apiKey": "your_apikey"', `"apiKey": "${secret}"`);
      await configService.saveConfig({
        ...config,
        id: "dsh-secret",
        content: poisoned,
        configContent: poisoned,
      });
      const savedSecret = JSON.parse(await fs.readFile(path.join(homeDir, "__config", "dsh-secret.json"), "utf8"));
      assert.equal(JSON.parse(savedSecret.content).apiKey, secret);
      if (process.platform !== "win32") {
        const secretStat = await fs.stat(path.join(homeDir, "__config", "dsh-secret.json"));
        assert.equal(secretStat.mode & 0o777, 0o600);
      }
    } finally {
      if (previousHome === undefined) {
        delete process.env.DSH_HOME;
      } else {
        process.env.DSH_HOME = previousHome;
      }
      if (previousKey === undefined) {
        delete process.env.SINITEK_DSH_API_KEY;
      } else {
        process.env.SINITEK_DSH_API_KEY = previousKey;
      }
    }
  });
});

test("reloading configService after HOME changes does not keep the previous runtime paths", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "sinitek-config-reload-"));
  const homeA = path.join(tempRoot, "home-a");
  const homeB = path.join(tempRoot, "home-b");
  const original = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CODEX_HOME: process.env.CODEX_HOME,
    CODEX_HOME_DIR: process.env.CODEX_HOME_DIR,
    GROK_HOME: process.env.GROK_HOME,
  };
  try {
    process.env.HOME = homeA;
    process.env.USERPROFILE = homeA;
    delete process.env.CODEX_HOME;
    delete process.env.CODEX_HOME_DIR;
    process.env.GROK_HOME = path.join(tempRoot, "grok-a");
    const first = loadConfigService();
    await first.getCurrentConfig("claude");
    await assert.rejects(fs.stat(path.join(homeA, ".claude", "settings.json")), { code: "ENOENT" });

    process.env.HOME = homeB;
    process.env.USERPROFILE = homeB;
    process.env.GROK_HOME = path.join(tempRoot, "grok-b");
    const second = loadConfigService();
    await second.getCurrentConfig("codex");
    await assert.rejects(fs.stat(path.join(homeB, ".codex", "config.toml")), { code: "ENOENT" });
    await assert.rejects(fs.stat(path.join(homeB, ".codex", "auth.json")), { code: "ENOENT" });
    await second.writeCodexConfig('model = "second-home"', "{}");
    assert.equal((await second.readCodexConfig()).config, 'model = "second-home"');
    await assert.rejects(
      () => fs.stat(path.join(homeA, ".codex", "config.toml")),
      (error: NodeJS.ErrnoException) => error.code === "ENOENT",
    );
    assert.deepEqual(await second.getCurrentConfig("grok"), { content: "", configContent: "" });
    await assert.rejects(
      () => fs.stat(path.join(tempRoot, "grok-a", "config.toml")),
      (error: NodeJS.ErrnoException) => error.code === "ENOENT",
    );
    await assert.rejects(
      () => fs.stat(path.join(tempRoot, "grok-b", "config.toml")),
      (error: NodeJS.ErrnoException) => error.code === "ENOENT",
    );
  } finally {
    restoreEnvironmentVariable("HOME", original.HOME);
    restoreEnvironmentVariable("USERPROFILE", original.USERPROFILE);
    restoreEnvironmentVariable("CODEX_HOME", original.CODEX_HOME);
    restoreEnvironmentVariable("CODEX_HOME_DIR", original.CODEX_HOME_DIR);
    restoreEnvironmentVariable("GROK_HOME", original.GROK_HOME);
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});

const COMPAT_TOML_BASES = {
  grok: '[models]\ndefault="old"\n[model.old]\nmodel="old"\nbase_url="https://synthetic.example/v1"\napi_backend="responses"\napi_key="synthetic-key"\n',
  "kimi-code": 'default_model="old"\n[providers.p]\ntype="openai"\nbase_url="https://synthetic.example/v1"\napi_key="synthetic-key"\n[models.old]\nprovider="p"\nmodel="old"\nmax_context_size=4096\n',
};

for (const platform of ["grok", "kimi-code"] as const) {
  test(`${platform} applies existing mixed-array profiles while save and import still reject them`, async () => {
    await withProfileFixture(async ({ service, write, file }) => {
      const { parseGrokToml } = require("../../config/grokToml") as typeof import("../../config/grokToml");
      const imports = require("../../config/modelimport") as typeof import("../../config/modelimport");
      for (const [name, array] of [["mixed", '[1,"two"]'], ["numbers", '[1,2.5]']] as const) {
        const content = `unknown=${array}\n${COMPAT_TOML_BASES[platform]}`;
        const item = normalizationProfile(platform, { id: `compat-${name}`, content, configContent: content });
        await write(platform, item.id, item); // Existing archive, not a newly saved draft.
        const before = await fs.readFile(file(platform, item.id), "utf8");
        const input = JSON.stringify(item);
        assert.equal((await service.getConfigById(platform, item.id))?.content, content);
        await assert.rejects(service.saveConfig(item), /TOML 格式错误/);
        assert.equal(await fs.readFile(file(platform, item.id), "utf8"), before);
        assert.equal(JSON.stringify(item), input);
        const draft = { content };
        assert.throws(() => imports.getModelImportProviders({ platform, draft }), /invalid/);
        await assert.rejects(imports.applyModelImport({ platform, draft, providerId: "any", selectedModelIds: ["new"] }), /invalid/);
        assert.deepEqual(draft, { content });
        await service.applyConfig(platform, { profileId: item.id });
        const runtimeFile = path.join(process.env[platform === "grok" ? "GROK_HOME" : "KIMI_CODE_HOME"]!, "config.toml");
        const runtime = await fs.readFile(runtimeFile, "utf8");
        const parsed = parseGrokToml(runtime);
        assert.ok(parsed.ok);
        if (parsed.ok) assert.deepEqual(parsed.value.unknown, name === "mixed" ? [1, "two"] : [1, 2.5]);
        assert.equal(await fs.readFile(file(platform, item.id), "utf8"), before);
        // Invalid source must leave both the archived profile and runtime intact.
        const broken = { ...item, content: 'api_key = synthetic-credential', configContent: 'api_key = synthetic-credential' };
        await assert.rejects(service.saveConfig(broken), (error: Error) => !error.message.includes("synthetic-credential"));
        await assert.rejects(service.applyConfig(platform, { content: broken.content }));
        assert.equal(await fs.readFile(file(platform, item.id), "utf8"), before);
        assert.equal(await fs.readFile(runtimeFile, "utf8"), runtime);
      }
    });
  });

  test(`${platform} opens, edits, saves, imports and applies own inherited-name string fields`, async () => {
    await withProfileFixture(async ({ service, write, file }) => {
      const toml = require("../../config/grokToml") as typeof import("../../config/grokToml");
      const grok = require("../../config/grokConfig") as typeof import("../../config/grokConfig");
      const kimi = require("../../config/kimiCodeConfig") as typeof import("../../config/kimiCodeConfig");
      const imports = require("../../config/modelimport") as typeof import("../../config/modelimport");
      const keys = Object.getOwnPropertyNames(Object.prototype).filter((key) => !["constructor", "__proto__"].includes(key));
      const globals = [Object, Object.prototype];
      const snapshots = globals.map((value) => Object.getOwnPropertyDescriptors(value));
      const text = keys.map((key) => `${key}="kept"`).join("\n") + "\n" + COMPAT_TOML_BASES[platform]
        + '[custom]\ntoString="nested-kept"\nvalueOf="nested-value"\n';
      const item = normalizationProfile(platform, { id: "own-data-keys", content: text, configContent: text });
      const assertData = (content: string): void => {
        const parsed = toml.parseGrokToml(content);
        assert.ok(parsed.ok);
        if (!parsed.ok) return;
        assert.equal(Object.getPrototypeOf(parsed.value), Object.prototype);
        for (const key of keys) {
          assert.ok(Object.prototype.hasOwnProperty.call(parsed.value, key), key);
          assert.equal(parsed.value[key], "kept", key);
        }
        const custom = parsed.value.custom as import("../../config/grokToml").GrokTomlTable;
        assert.ok(Object.prototype.hasOwnProperty.call(custom, "toString"));
        assert.equal(custom.toString, "nested-kept");
        assert.equal(custom.valueOf, "nested-value");
      };
      await write(platform, item.id, item);
      const opened = await service.getConfigById(platform, item.id);
      assert.equal(opened?.content, text);
      assertData(opened!.content!);
      const parsed = toml.parseGrokToml(opened!.content!);
      assert.ok(parsed.ok);
      if (!parsed.ok) return;
      const patched = platform === "grok"
        ? grok.applyGrokVisualPatch(parsed.value, { model: { id: "old", contextWindow: "8192" } })
        : kimi.applyKimiCodeVisualPatch(parsed.value, { model: { alias: "old", maxContextSize: "8192" } });
      assert.ok(patched.ok);
      if (!patched.ok) return;
      const serialized = toml.serializeGrokToml(patched.document);
      assert.ok(serialized.ok);
      if (!serialized.ok) return;
      await service.saveConfig({ ...item, content: serialized.content, configContent: serialized.content });
      const saved = await service.getConfigById(platform, item.id);
      assertData(saved!.content!);
      const draft = { content: saved!.content! };
      const provider = imports.getModelImportProviders({ platform, draft }, { env: {} }).providers[0];
      const imported = await imports.applyModelImport({ platform, draft, providerId: provider.id, selectedModelIds: ["new"] }, { env: {} });
      assertData(imported.draft.content!);
      assert.deepEqual(draft, { content: saved!.content! });
      await service.saveConfig({ ...item, content: imported.draft.content, configContent: imported.draft.content });
      assertData((await service.getConfigById(platform, item.id))!.content!);
      const persisted = JSON.parse(await fs.readFile(file(platform, item.id), "utf8")) as ConfigItem;
      assertData(persisted.content!);
      assertData(persisted.configContent!);
      await service.applyConfig(platform, { profileId: item.id });
      const runtimeFile = path.join(process.env[platform === "grok" ? "GROK_HOME" : "KIMI_CODE_HOME"]!, "config.toml");
      const runtime = await fs.readFile(runtimeFile, "utf8");
      assertData(runtime);
      assert.match(runtime, /8192/);
      const before = await fs.readFile(file(platform, item.id), "utf8");
      const invalid = { ...item, content: "broken = [", configContent: "broken = [" };
      await assert.rejects(service.saveConfig(invalid));
      await assert.rejects(service.applyConfig(platform, { content: invalid.content }));
      assert.equal(await fs.readFile(file(platform, item.id), "utf8"), before);
      assert.equal(await fs.readFile(runtimeFile, "utf8"), runtime);
      globals.forEach((value, index) => assert.deepEqual(Object.getOwnPropertyDescriptors(value), snapshots[index]));
    });
  });
}
