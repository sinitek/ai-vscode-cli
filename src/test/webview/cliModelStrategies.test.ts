import test = require("node:test");
import assert = require("node:assert/strict");
import * as vm from "node:vm";
import { CLI_LIST } from "../../cli/types";
import {
  buildWebviewCliModelStrategyRuntimeSource,
  createWebviewCliModelStrategies,
  getWebviewCliModelStrategy,
  type WebviewCliModelStrategy,
} from "../../webview/viewContentScript/cliModelStrategies";

const extended = ["low", "medium", "high", "xhigh", "max", "ultra"];
const native = ["low", "medium", "high", "xhigh", "max"];

test("registry covers every CLI and preserves model capabilities and option descriptions", () => {
  const strategies = createWebviewCliModelStrategies();
  assert.deepEqual(Object.keys(strategies), [...CLI_LIST]);
  const expected = {
    codex: [false, true, true, true, true, "modelOptionDefault"],
    claude: [false, false, false, false, false, "modelOptionDefault"],
    opencode: [false, false, false, false, false, "modelOptionDefault"],
    grok: [true, true, true, false, true, "grokNoConfiguredModel"],
    dsh: [true, false, true, false, true, "dshNoConfiguredModel"],
    "kimi-code": [true, true, true, true, true, "kimiCodeNoConfiguredModel"],
    zcode: [true, false, true, false, true, "zcodeNoConfiguredModel"],
    pi: [true, false, true, false, true, "modelOptionDefault"],
  } as const;
  for (const cli of CLI_LIST) {
    const description = strategies[cli].describeModelOptions();
    assert.deepEqual([
      description.usesConfigDeclaredModels,
      description.supportsManagedModelSelection,
      description.supportsModelSelection,
      description.canOpenModelManagerDialog,
      description.supportsLoopRoleModelSelection,
      description.noConfiguredModelLabelKey,
    ], expected[cli]);
  }
  assert.equal(strategies.codex.describeModelOptions({ configuredDefaultModel: "gpt-configured" }).usesConfigDeclaredModels, true);
  assert.equal(strategies.pi.describeModelOptions().noConfiguredModelText, "当前 Pi 配置无可用模型");
  assert.equal(getWebviewCliModelStrategy("unknown").describeModelOptions().supportsModelSelection, false);
});

test("normalization preserves generic, role payload, and subtask differences", () => {
  const strategies = createWebviewCliModelStrategies();
  assert.equal(strategies.codex.normalizeThinkingValue(" off ", "generic"), "low");
  assert.equal(strategies.grok.normalizeThinkingValue("off", "subtask"), "off");
  assert.equal(strategies.claude.normalizeThinkingValue("off", "generic"), "low");
  assert.equal(strategies.claude.normalizeThinkingValue("off", "role-payload"), "off");
  assert.equal(strategies.claude.normalizeThinkingValue("off", "subtask"), "off");
  assert.equal(strategies.pi.normalizeThinkingValue("off", "generic"), "low");
  assert.equal(strategies.pi.normalizeThinkingValue("off", "role-payload"), "");
  assert.equal(strategies.pi.normalizeThinkingValue("off", "subtask"), "");
  assert.equal(strategies["kimi-code"].normalizeThinkingValue("ultra", "generic"), "max");
  assert.equal(strategies["kimi-code"].normalizeThinkingValue("ultra", "role-payload"), "max");
  assert.equal(strategies["kimi-code"].normalizeThinkingValue("ultra", "subtask"), "");
  assert.equal(strategies["kimi-code"].normalizeThinkingValue("off", "generic"), "");
  assert.equal(strategies["kimi-code"].normalizeThinkingValue("off", "subtask"), "");
  assert.equal(strategies.dsh.normalizeThinkingValue("ultra", "role-payload"), "ultra");
  assert.equal(strategies.dsh.normalizeThinkingValue("ultra", "subtask"), "");
  assert.equal(strategies.dsh.normalizeThinkingValue("off", "generic"), "low");
  assert.equal(strategies.dsh.normalizeThinkingValue("off", "subtask"), "");
  assert.equal(strategies.codex.normalizeThinkingValue("invalid", "generic"), "");
});

test("thinking options preserve fixed, advertised, and model-specific sources", () => {
  const strategies = createWebviewCliModelStrategies();
  assert.deepEqual(strategies.codex.getThinkingOptions({ scope: "generic" }), extended);
  assert.deepEqual(strategies.claude.getThinkingOptions({ scope: "generic" }), ["off", ...extended]);
  assert.deepEqual(strategies.claude.getThinkingOptions({ scope: "loop-role" }), extended);
  assert.deepEqual(strategies.claude.getThinkingOptions({ scope: "subtask" }), ["off", ...extended]);
  assert.deepEqual(strategies.grok.getThinkingOptions({ scope: "loop-role" }), ["off", ...extended]);
  assert.deepEqual(strategies.pi.getThinkingOptions({ scope: "generic" }), extended);
  assert.deepEqual(strategies.pi.getThinkingOptions({ scope: "loop-role", modelOptions: ["low", "max"] }), ["low", "max"]);
  assert.deepEqual(strategies.zcode.getThinkingOptions({ scope: "generic" }), ["off", ...extended]);
  assert.deepEqual(strategies.zcode.getThinkingOptions({ scope: "generic", advertisedOptions: ["minimal", "high"] }), ["minimal", "high"]);
  assert.deepEqual(strategies.dsh.getThinkingOptions({
    scope: "loop-role", modelOptions: ["off", "low", "invalid", "max"],
  }), ["low", "max"]);
  assert.deepEqual(strategies.dsh.getThinkingOptions({
    scope: "generic", advertisedOptions: ["ultra", "medium", "high"],
  }), ["medium", "high"]);
  assert.deepEqual(strategies["kimi-code"].getThinkingOptions({
    scope: "loop-role", advertisedOptions: ["off", "low", "ultra"], optionsAdvertised: true,
  }), ["low"]);
  assert.deepEqual(strategies["kimi-code"].getThinkingOptions({
    scope: "generic", advertisedOptions: ["off", "on"], optionsAdvertised: true,
  }), []);
  assert.deepEqual(strategies["kimi-code"].getThinkingOptions({
    scope: "generic", advertisedOptions: ["off", "on"], optionsAdvertised: false,
  }), native);
  assert.deepEqual(strategies["kimi-code"].getThinkingOptions({ scope: "subtask" }), native);
});

test("default thinking values preserve selected, current, high, first, and medium fallbacks", () => {
  const strategies = createWebviewCliModelStrategies();
  assert.equal(strategies.codex.getDefaultThinkingValue({
    scope: "loop-role", selectedValue: "", currentValue: "off", options: extended,
  }), "low");
  assert.equal(strategies.codex.getDefaultThinkingValue({
    scope: "loop-role", selectedValue: "", currentValue: "invalid", options: extended,
  }), "medium");
  assert.equal(strategies.claude.getDefaultThinkingValue({
    scope: "loop-role", selectedValue: "max", currentValue: "low", options: extended,
  }), "max");
  assert.equal(strategies.pi.getDefaultThinkingValue({
    scope: "loop-role", selectedValue: "max", currentValue: "low", options: ["low", "max"],
  }), "max");
  assert.equal(strategies.dsh.getDefaultThinkingValue({
    scope: "loop-role", selectedValue: "invalid", currentValue: "low", options: ["medium", "low"],
  }), "low");
  assert.equal(strategies.dsh.getDefaultThinkingValue({
    scope: "loop-role", selectedValue: "invalid", currentValue: "invalid", options: ["medium", "low"],
  }), "medium");
  assert.equal(strategies.dsh.getDefaultThinkingValue({
    scope: "generic", currentValue: "invalid", options: ["low", "high", "max"],
  }), "high");
  assert.equal(strategies["kimi-code"].getDefaultThinkingValue({
    scope: "subtask", selectedValue: "invalid", currentValue: "medium", options: native,
  }), "medium");
  assert.equal(strategies.zcode.getDefaultThinkingValue({
    scope: "generic", currentValue: "invalid", options: ["minimal", "low"],
  }), "minimal");
});

test("runtime injection exposes the same pure strategy behavior", () => {
  const runtime = vm.runInNewContext(`${buildWebviewCliModelStrategyRuntimeSource()}; ({
    getStrategy: getWebviewCliModelStrategy,
  });`) as { getStrategy: (cli: string) => WebviewCliModelStrategy };
  const kimi = runtime.getStrategy("kimi-code");
  assert.equal(kimi.normalizeThinkingValue("ultra", "generic"), "max");
  assert.equal(kimi.normalizeThinkingValue("off", "subtask"), "");
  assert.deepEqual(Array.from(kimi.getThinkingOptions({
    scope: "generic", advertisedOptions: ["off", "low"], optionsAdvertised: true,
  })), ["low"]);
  assert.equal(runtime.getStrategy("codex").describeModelOptions({ configuredDefaultModel: "gpt" }).usesConfigDeclaredModels, true);
});
