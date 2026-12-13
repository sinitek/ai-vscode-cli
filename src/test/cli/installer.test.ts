import assert = require("node:assert/strict");
import test = require("node:test");
import { CLI_LIST } from "../../cli/types";
import { getCliDisplayName, getCliInstallCommand, getCliInstallCommands } from "../../cli/installer";

test("every CLI group has an install command on Windows, macOS and Linux", () => {
  for (const cli of CLI_LIST) {
    assert.ok(getCliDisplayName(cli).trim());
    for (const platform of ["win32", "darwin", "linux"] as const) {
      assert.ok(getCliInstallCommand(cli, platform).trim(), cli + " needs an install command on " + platform);
    }
  }
});

test("ZCode uses the confirmed npm package on every supported platform", () => {
  for (const platform of ["win32", "darwin", "linux"] as const) {
    assert.equal(getCliInstallCommand("zcode", platform), "npm install -g zcode-app-cli@latest");
  }
});

test("Pi installs the current official npm package", () => {
  assert.equal(getCliDisplayName("pi"), "Pi");
  for (const platform of ["win32", "darwin", "linux"] as const) {
    const command = "npm install -g --ignore-scripts @earendil-works/pi-coding-agent@latest";
    assert.equal(getCliInstallCommand("pi", platform), command);
    assert.equal(getCliInstallCommands(platform).pi, command);
  }
});

test("CLI groups use the requested display names", () => {
  assert.deepEqual(CLI_LIST.map(getCliDisplayName), [
    "Codex",
    "Claude",
    "OpenCode",
    "Grok",
    "DSH",
    "KimiCode",
    "ZCode",
    "Pi",
  ]);
});

test("install command map reuses the one-click command for every CLI", () => {
  for (const platform of ["win32", "darwin", "linux"] as const) {
    const commands = getCliInstallCommands(platform);
    assert.deepEqual(Object.keys(commands), [...CLI_LIST]);
    for (const cli of CLI_LIST) {
      assert.equal(commands[cli], getCliInstallCommand(cli, platform));
    }
  }
});

test("Grok uses the official installer for the current platform", () => {
  assert.equal(getCliInstallCommand("grok", "win32"), "irm https://x.ai/cli/install.ps1 | iex");
  assert.equal(getCliInstallCommand("grok", "darwin"), "curl -fsSL https://x.ai/cli/install.sh | bash");
  assert.equal(getCliInstallCommand("grok", "linux"), "curl -fsSL https://x.ai/cli/install.sh | bash");
});
