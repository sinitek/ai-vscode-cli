import assert = require("node:assert/strict");
import test = require("node:test");
import type { CliName, ThinkingMode } from "../../cli/types";
import { normalizeThinkingModeForCli } from "../../cli/thinkingMode";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const vscode = require("vscode") as typeof import("vscode");
const { getThinkingMode } = require("../../cli/config") as typeof import("../../cli/config");

test("VS Code thinking settings keep unified and legacy fallback precedence", (context) => {
  const settings: Record<string, string | undefined> = {
    thinkingMode: "medium",
    thinkingModeZcode: "xhigh",
    "thinkingMode.zcode": "max",
  };
  const reads: string[] = [];
  context.mock.method(vscode.workspace, "getConfiguration", () => ({
    get(key: string, fallback?: string) {
      reads.push(key);
      return settings[key] ?? fallback;
    },
  }));
  assert.equal(getThinkingMode("zcode"), "medium");
  assert.deepEqual(reads, ["thinkingMode"]);

  delete settings.thinkingMode;
  assert.equal(getThinkingMode("zcode"), "xhigh");

  settings.thinkingMode = "";
  delete settings.thinkingModeZcode;
  assert.equal(getThinkingMode("zcode"), "max");

  delete settings["thinkingMode.zcode"];
  assert.equal(getThinkingMode("zcode"), "medium");
});

test("CLI thinking preferences retain existing source-specific compatibility", (context) => {
  let configuredMode: ThinkingMode;
  context.mock.method(vscode.workspace, "getConfiguration", () => ({
    get: () => configuredMode,
  }));

  const cases: ReadonlyArray<readonly [CliName, ThinkingMode, ThinkingMode, ThinkingMode]> = [
    ["codex", "off", "low", "low"],
    ["claude", "max", "max", "max"],
    ["dsh", "off", "off", "high"],
    ["dsh", "medium", "medium", "medium"],
    ["opencode", "off", "low", "off"],
    ["opencode", "max", "high", "max"],
    ["pi", "xhigh", "high", "xhigh"],
    ["pi", "max", "high", "max"],
    ["grok", "xhigh", "xhigh", "xhigh"],
    ["kimi-code", "off", "off", "off"],
    ["kimi-code", "xhigh", "xhigh", "xhigh"],
    ["zcode", "xhigh", "xhigh", "xhigh"],
  ];
  for (const [cli, requested, vscodeMode, preferenceMode] of cases) {
    configuredMode = requested;
    assert.equal(getThinkingMode(cli), vscodeMode, cli + " via VS Code");
    assert.equal(normalizeThinkingModeForCli(cli, requested), preferenceMode, cli + " via preference");
  }
});
