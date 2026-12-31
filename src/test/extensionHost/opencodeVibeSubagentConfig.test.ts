import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { buildDshDelegationMcpServer } from "../../interactive/dshDelegationFiles";
import { createOpenCodeVibeSubagentConfig } from "../../extensionHost/opencodeVibeSubagentConfig";

const root = path.resolve(os.tmpdir(), "authorized-vibe-workspace");
const configContent = JSON.stringify({
  model: "profile/main",
  small_model: "profile/subtask",
  permission: { edit: "ask", task: "deny" },
  plugin: ["profile-plugin"],
  instructions: ["profile-instructions.md"],
  mcp: { profile_extra: { type: "local", command: ["profile-extra"], enabled: true } },
  provider: {
    profile: {
      env: ["PROFILE_PROVIDER_TOKEN"],
      baseURL: "https://synthetic.invalid/v1",
      models: {
        main: { options: { reasoningEffort: "medium" } },
        subtask: { options: { reasoningEffort: "low" } },
        unrelated: {},
      },
    },
    unrelated: { models: { other: {} } },
  },
});

function createConfig(tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-config-test-"))) {
  fs.mkdirSync(tempRoot, { recursive: true });
  return createOpenCodeVibeSubagentConfig({
    configContent,
    mainModel: "profile/main",
    subtaskModel: "profile/subtask",
    mainVariant: "high",
    subtaskVariant: "low",
    workspaceRoot: root,
    authorizedWorkspaceRoot: root,
    profileEnvOverrides: {
      PROFILE_PROVIDER_TOKEN: "synthetic-token",
      PROFILE_EXTRA_MARKER: "must-not-leak",
      OPENCODE_CONFIG_CONTENT: "{\"permission\":{\"task\":\"allow\"}}",
      OPENCODE_CONFIG_DIR: "/caller/opencode-config",
      HOME: "/caller/home",
      XDG_CONFIG_HOME: "/caller/config",
    },
    tempRoot,
  });
}

test("builds a private static config for only the target models and workspace read-search service", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-config-test-"));
  const result = createConfig(tempRoot);
  assert.equal(result.ok, true);
  assert.ok(result.config);
  const generated = result.config!;
  const config = JSON.parse(fs.readFileSync(generated.configPath, "utf8")) as Record<string, any>;
  assert.equal(config.model, "profile/main");
  assert.equal(config.small_model, "profile/subtask");
  assert.deepEqual(Object.keys(config.provider), ["profile"]);
  assert.deepEqual(Object.keys(config.provider.profile.models), ["main", "subtask"]);
  assert.equal(config.provider.profile.models.main.options.reasoningEffort, "high");
  assert.equal(config.provider.profile.models.subtask.options.reasoningEffort, "low");
  assert.equal(config.permission, undefined);
  assert.deepEqual(config.plugin, []);
  assert.deepEqual(config.instructions, []);
  assert.deepEqual(Object.keys(config.mcp), ["vibe_readonly_files"]);
  assert.equal(config.mcp.vibe_readonly_files.type, "local");
  assert.equal(config.mcp.vibe_readonly_files.enabled, true);
  const service = buildDshDelegationMcpServer(root);
  assert.deepEqual(config.mcp[service.name].command, [service.command, ...service.args]);
  assert.deepEqual(generated.envOverrides, {
    PROFILE_PROVIDER_TOKEN: "synthetic-token",
    HOME: path.join(path.dirname(generated.configPath), "home"),
    USERPROFILE: path.join(path.dirname(generated.configPath), "home"),
    APPDATA: path.join(path.dirname(generated.configPath), "xdg-config"),
    LOCALAPPDATA: path.join(path.dirname(generated.configPath), "xdg-data"),
    XDG_CONFIG_HOME: path.join(path.dirname(generated.configPath), "xdg-config"),
    XDG_DATA_HOME: path.join(path.dirname(generated.configPath), "xdg-data"),
    XDG_STATE_HOME: path.join(path.dirname(generated.configPath), "xdg-state"),
    XDG_CACHE_HOME: path.join(path.dirname(generated.configPath), "xdg-cache"),
    TMPDIR: path.join(path.dirname(generated.configPath), "tmp"),
    TMP: path.join(path.dirname(generated.configPath), "tmp"),
    TEMP: path.join(path.dirname(generated.configPath), "tmp"),
    OPENCODE_CONFIG: generated.configPath,
    OPENCODE_CONFIG_DIR: path.join(path.dirname(generated.configPath), "xdg-config"),
    OPENCODE_CONFIG_CONTENT: "",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  });
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(generated.configPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(generated.configPath)).mode & 0o777, 0o700);
  }
  assert.equal(generated.cleanup().status, "confirmed");
  fs.rmdirSync(tempRoot);
});

test("rejects workspace authorization changes and unavailable selected models", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-config-test-"));
  const wrongBinding = createOpenCodeVibeSubagentConfig({
    configContent,
    mainModel: "profile/main",
    subtaskModel: null,
    mainVariant: null,
    subtaskVariant: null,
    workspaceRoot: root,
    authorizedWorkspaceRoot: "/other/workspace",
    profileEnvOverrides: {},
    tempRoot,
  });
  assert.equal(wrongBinding.ok, false);
  assert.equal(fs.readdirSync(tempRoot).length, 0);

  const missingModel = createOpenCodeVibeSubagentConfig({
    configContent,
    mainModel: "profile/missing",
    subtaskModel: null,
    mainVariant: null,
    subtaskVariant: null,
    workspaceRoot: root,
    authorizedWorkspaceRoot: root,
    profileEnvOverrides: {},
    tempRoot,
  });
  assert.equal(missingModel.ok, false);
  assert.equal(fs.readdirSync(tempRoot).length, 0);
  fs.rmdirSync(tempRoot);
});

test("cleanup removes files written by the isolated runtime from its owned root", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-config-test-"));
  const result = createConfig(tempRoot);
  assert.ok(result.config);
  const generated = result.config!;
  const rootPath = path.dirname(generated.configPath);
  fs.writeFileSync(path.join(rootPath, "runtime-data"), "owned runtime may have written state");
  assert.deepEqual(generated.cleanup(), { status: "confirmed", evidence: "owned-vibe-config-root-absent" });
  assert.equal(fs.existsSync(rootPath), false);
  fs.rmdirSync(tempRoot);
});
