import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as TOML from "@iarna/toml";

import { ensureCodexProjectTrusted, resolveCodexModelProvider } from "../../interactive/codexRuntimeConfig";

test("resolves the root model_provider from Codex TOML", async () => {
  const codexHomeDir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-provider-"));
  try {
    await fs.writeFile(path.join(codexHomeDir, "config.toml"), [
      "model = \"gpt-5.6\"",
      "model_provider = 'gateway'",
      "",
      "[model_providers.gateway]",
      "name = \"Gateway\"",
    ].join("\n"));

    assert.equal(await resolveCodexModelProvider(codexHomeDir), "gateway");
  } finally {
    await fs.rm(codexHomeDir, { recursive: true, force: true });
  }
});

test("new-session project trust writes without waiting for a cross-window mutex", async () => {
  const codexHomeDir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-trust-lock-"));
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codex-trust-project-"));
  const configPath = path.join(codexHomeDir, "config.toml");
  try {
    await fs.writeFile(configPath, "model = \"test\"\n");
    await fs.mkdir(path.join(codexHomeDir, ".sinitek-runtime-coordination", "config.toml"), { recursive: true });
    await fs.writeFile(path.join(codexHomeDir, ".sinitek-runtime-coordination", "config.toml", "mutex"), "held");
    const trust = ensureCodexProjectTrusted({ projectRoot, codexHomeDir });
    const persisted = await trust;
    assert.equal(persisted.status, "updated");
    const written = await fs.readFile(configPath, "utf8");
    assert.match(written, /trust_level = "trusted"/);
    assert.doesNotThrow(() => TOML.parse(written));
  } finally {
    await fs.rm(codexHomeDir, { recursive: true, force: true });
    await fs.rm(projectRoot, { recursive: true, force: true });
  }
});

test("keeps config.toml intact when a commented project header would become a duplicate table", async () => {
  const codexHomeDir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-trust-commented-header-"));
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), "codex-trust-project-"));
  const configPath = path.join(codexHomeDir, "config.toml");
  const original = `[projects.${JSON.stringify(projectRoot)}] # existing project note\ntrust_level = "untrusted"\n`;
  try {
    assert.doesNotThrow(() => TOML.parse(original));
    await fs.writeFile(configPath, original);

    await assert.rejects(
      ensureCodexProjectTrusted({ projectRoot, codexHomeDir }),
      /Codex 项目信任更新会使 config\.toml 无效/,
    );

    assert.equal(await fs.readFile(configPath, "utf8"), original);
  } finally {
    await fs.rm(codexHomeDir, { recursive: true, force: true });
    await fs.rm(projectRoot, { recursive: true, force: true });
  }
});

test("leaves model provider unset when Codex TOML has no root setting", async () => {
  const codexHomeDir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-provider-"));
  try {
    await fs.writeFile(path.join(codexHomeDir, "config.toml"), "model = \"gpt-5.6\"\n");

    assert.equal(await resolveCodexModelProvider(codexHomeDir), null);
  } finally {
    await fs.rm(codexHomeDir, { recursive: true, force: true });
  }
});
