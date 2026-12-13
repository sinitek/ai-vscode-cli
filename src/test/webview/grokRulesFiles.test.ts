import * as assert from "node:assert/strict";
import { test } from "node:test";

import { getCliDisplayName } from "../../cli/installer";
import { buildWebviewStaticHtml } from "../../webview/viewContentHtml";
import { getWebviewStrings } from "../../webview/viewContentStrings";
import { VIEW_CONTENT_SCRIPT_CORE_BOOTSTRAP } from "../../webview/viewContentScript/coreBootstrap";
import { VIEW_CONTENT_SCRIPT_SETTINGS_AND_OVERLAYS } from "../../webview/viewContentScript/settingsAndOverlays";
import { VIEW_CONTENT_SCRIPT_WINDOW_MESSAGE_DISPATCH } from "../../webview/viewContentScript/windowMessageDispatch";

type RuleOption = { value: string; textContent: string };

class FakeRulesSelect {
  value = "codex";
  children: RuleOption[] = [];

  set innerHTML(_value: string) {
    this.children = [];
  }

  appendChild(child: RuleOption): RuleOption {
    this.children.push(child);
    return child;
  }
}

function extractFunctionSource(source: string, functionName: string): string {
  const signature = `function ${functionName}`;
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `Missing ${functionName}`);
  const bodyStart = source.indexOf("{", start);
  assert.notEqual(bodyStart, -1, `Missing ${functionName} body`);
  let depth = 0;
  for (let index = bodyStart; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, index + 1);
      }
    }
  }
  throw new Error(`Unterminated ${functionName}`);
}

function extractWindowMessageHandlerSource(): string {
  const start = VIEW_CONTENT_SCRIPT_WINDOW_MESSAGE_DISPATCH.indexOf("window.addEventListener(\"message\"");
  assert.notEqual(start, -1, "Missing window message listener");
  const callbackStart = VIEW_CONTENT_SCRIPT_WINDOW_MESSAGE_DISPATCH.indexOf("(event) => {", start);
  const bodyStart = VIEW_CONTENT_SCRIPT_WINDOW_MESSAGE_DISPATCH.indexOf("{", callbackStart);
  let depth = 0;
  for (let index = bodyStart; index < VIEW_CONTENT_SCRIPT_WINDOW_MESSAGE_DISPATCH.length; index += 1) {
    const char = VIEW_CONTENT_SCRIPT_WINDOW_MESSAGE_DISPATCH[index];
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return `function handleWindowMessage(event) ${VIEW_CONTENT_SCRIPT_WINDOW_MESSAGE_DISPATCH.slice(bodyStart, index + 1)}`;
      }
    }
  }
  throw new Error("Unterminated window message callback");
}

function buildHtml(): string {
  return buildWebviewStaticHtml({
    cspSource: "vscode-resource://test-authority",
    nonce: "grok-rules-nonce",
    i18n: getWebviewStrings(),
    cliOptions: "",
    markedScript: "",
    webviewStyles: "",
  });
}

function createRulesHelpers(cliNames = ["codex", "claude", "opencode", "grok"]) {
  const source = [
    "enabledRuleCliNames",
    "sharedProjectRuleCliNames",
    "formatSharedProjectRuleLabel",
    "formatRuleTargetLabel",
    "collectRuleTargets",
    "setRulesLoadCliOptions",
    "setRuleOptionVisible",
    "syncRulesSaveOptions",
    "updateRulesPath",
    "updateRulesScope",
  ].map((name) => extractFunctionSource(VIEW_CONTENT_SCRIPT_SETTINGS_AND_OVERLAYS, name)).join("\n");
  const state = {
    ruleScope: "global",
    rulePaths: {
      global: {
        codex: "/state/global/codex/AGENTS.md",
        claude: "/state/global/claude/CLAUDE.md",
        opencode: "/state/global/opencode/AGENTS.md",
        grok: "/state/global/grok/AGENTS.md",
        dsh: "/state/global/dsh/AGENTS.md",
      },
      project: {
        codex: "/state/project/AGENTS.md",
        claude: "/state/project/CLAUDE.md",
        opencode: "/state/project/AGENTS.md",
        grok: "/state/project/AGENTS.md",
        dsh: "/state/project/AGENTS.md",
      },
    },
  };
  const rulesLoadCli = new FakeRulesSelect();
  const elements = {
    rulesLoadCli,
    rulesPath: { textContent: "" },
    rulesSaveLabel: { textContent: "保存覆盖到：" },
    rulesSaveCodex: { checked: false },
    rulesSaveCodexOption: { style: { display: "" } },
    rulesSaveCodexLabel: { textContent: "codex" },
    rulesSaveClaude: { checked: false },
    rulesSaveClaudeOption: { style: { display: "" } },
    rulesSaveClaudeLabel: { textContent: "Claude" },
    rulesSaveOpenCode: { checked: false },
    rulesSaveOpenCodeOption: { style: { display: "" } },
    rulesSaveGrok: { checked: false },
    rulesSaveGrokOption: { style: { display: "" } },
    rulesSaveDsh: { checked: false },
    rulesSaveDshOption: { style: { display: "" } },
    rulesSaveKimiCode: { checked: false },
    rulesSaveKimiCodeOption: { style: { display: "" } },
    rulesSaveZcode: { checked: false },
    rulesSaveZcodeOption: { style: { display: "" } },
    rulesSavePi: { checked: false },
    rulesSavePiOption: { style: { display: "" } },
    scopeGlobal: { className: "", setAttribute() { return undefined; } },
    scopeProject: { className: "", setAttribute() { return undefined; } },
  };
  const document = {
    createElement(tagName: string): RuleOption {
      assert.equal(tagName, "option");
      return { value: "", textContent: "" };
    },
  };
  const strings = getWebviewStrings();
  const helpers = new Function(
    "state",
    "elements",
    "document",
    "t",
    "CLI_NAMES",
    "formatCliDisplayName",
    `${source}; return { collectRuleTargets, setRulesLoadCliOptions, syncRulesSaveOptions, updateRulesPath, updateRulesScope };`,
  )(state, elements, document, (key: string) => strings[key as keyof typeof strings] || key, cliNames, getCliDisplayName) as {
    collectRuleTargets: () => string[];
    setRulesLoadCliOptions: (isGlobal: boolean) => void;
    syncRulesSaveOptions: (isGlobal: boolean) => void;
    updateRulesPath: (cli: string) => void;
    updateRulesScope: (scope: string) => void;
  };
  return { state, elements, helpers };
}

test("global rules loader includes an independent grok file option", () => {
  const html = buildHtml();
  const selectMatch = html.match(/<select id="rulesLoadCli"[\s\S]*?<\/select>/);
  assert.ok(selectMatch, "rulesLoadCli select should exist");
  const selectHtml = selectMatch[0];
  assert.match(selectHtml, /aria-label="加载规则文件"/);
  assert.match(selectHtml, /<option value="grok">Grok<\/option>/);
  assert.match(html, /<label id="rulesSaveGrokOption"><input type="checkbox" id="rulesSaveGrok" \/> Grok<\/label>/);
  assert.match(html, /<label id="rulesSavePiOption"><input type="checkbox" id="rulesSavePi" \/> Pi<\/label>/);
  assert.match(VIEW_CONTENT_SCRIPT_CORE_BOOTSTRAP, /rulesSavePi: document\.getElementById\("rulesSavePi"\)/);
  assert.match(VIEW_CONTENT_SCRIPT_CORE_BOOTSTRAP, /rulesSavePiOption: document\.getElementById\("rulesSavePiOption"\)/);
  assert.match(html, /<span id="rulesSaveCodexLabel">Codex<\/span>/);
  assert.match(html, /<span id="rulesSaveClaudeLabel">Claude<\/span>/);
  assert.match(html, /class="rules-checkboxes" role="group" aria-labelledby="rulesSaveLabel"/);
  assert.match(VIEW_CONTENT_SCRIPT_CORE_BOOTSTRAP, /rulesSaveLabel: document\.getElementById\("rulesSaveLabel"\)/);
  assert.match(VIEW_CONTENT_SCRIPT_CORE_BOOTSTRAP, /rulesSaveClaudeLabel: document\.getElementById\("rulesSaveClaudeLabel"\)/);
  assert.equal(html.split('id="rulesSaveGrok"').length - 1, 1);
  const rulesOverlay = html.match(/<div id="rulesOverlay"[\s\S]*?(?=<div id="toolSettingsOverlay")/);
  assert.ok(rulesOverlay, "complete rules overlay should precede tool settings");
  // Rules controls must not hard-code user paths; other settings can display native Windows paths.
  assert.doesNotMatch(rulesOverlay[0], /~\/\.grok|[A-Za-z]:\\/);
  assert.match(rulesOverlay[0], /<div id="rulesPath" class="rules-path"><\/div>/);
  assert.doesNotMatch(VIEW_CONTENT_SCRIPT_SETTINGS_AND_OVERLAYS, /~\/\.grok|[A-Za-z]:\\/);
  assert.match(VIEW_CONTENT_SCRIPT_CORE_BOOTSTRAP, /rulesSaveGrokOption: document\.getElementById\("rulesSaveGrokOption"\)/);
  assert.match(VIEW_CONTENT_SCRIPT_CORE_BOOTSTRAP, /rulesSaveGrok: document\.getElementById\("rulesSaveGrok"\)/);

  const { elements, helpers } = createRulesHelpers();
  helpers.updateRulesScope("global");
  assert.deepEqual(
    elements.rulesLoadCli.children.map((option) => [option.value, option.textContent]),
    [
      ["codex", "Codex"],
      ["claude", "Claude"],
      ["opencode", "OpenCode"],
      ["grok", "Grok"],
    ],
  );
  assert.equal(elements.rulesSaveCodexLabel.textContent, "Codex");
  assert.equal(elements.rulesSaveGrokOption.style.display, "");
  elements.rulesLoadCli.value = "grok";
  helpers.updateRulesPath("grok");
  assert.equal(elements.rulesPath.textContent, "路径：/state/global/grok/AGENTS.md");
});

test("Pi is an independent global rule target and is excluded from project saves", () => {
  const { elements, helpers } = createRulesHelpers(["codex", "pi"]);
  elements.rulesSavePi.checked = true;
  assert.deepEqual(helpers.collectRuleTargets(), ["pi"]);
  helpers.updateRulesScope("project");
  assert.equal(elements.rulesSavePiOption.style.display, "none");
  assert.equal(elements.rulesSavePi.checked, false);
  assert.deepEqual(helpers.collectRuleTargets(), []);
});
test("project scope keeps one shared AGENTS target and does not submit grok separately", () => {
  const { elements, helpers } = createRulesHelpers();
  elements.rulesSaveCodex.checked = true;
  elements.rulesSaveOpenCode.checked = true;
  elements.rulesSaveGrok.checked = true;

  helpers.updateRulesScope("project");

  assert.deepEqual(
    elements.rulesLoadCli.children.map((option) => [option.value, option.textContent]),
    [
      ["codex", "AGENTS.md"],
      ["claude", "CLAUDE.md"],
    ],
  );
  assert.equal(elements.rulesLoadCli.children.some((option) => option.value === "grok"), false);
  assert.equal(elements.rulesLoadCli.children.some((option) => option.value === "opencode"), false);
  assert.equal(elements.rulesSaveLabel.textContent, "文件名：");
  assert.equal(elements.rulesSaveCodexLabel.textContent, "AGENTS.md");
  assert.equal(elements.rulesSaveClaudeLabel.textContent, "CLAUDE.md");
  assert.equal(elements.rulesSaveOpenCodeOption.style.display, "none");
  assert.equal(elements.rulesSaveOpenCode.checked, false);
  assert.equal(elements.rulesSaveGrokOption.style.display, "none");
  assert.equal(elements.rulesSaveGrok.checked, false);
  assert.deepEqual(helpers.collectRuleTargets(), ["codex"]);
  assert.equal(elements.rulesPath.textContent, "路径：/state/project/AGENTS.md");
});

test("switching rule scopes restores global labels and preserves selected file targets", () => {
  const { elements, helpers } = createRulesHelpers();
  elements.rulesSaveCodex.checked = true;
  elements.rulesSaveClaude.checked = true;

  helpers.updateRulesScope("project");
  assert.equal(elements.rulesSaveLabel.textContent, "文件名：");
  assert.equal(elements.rulesSaveCodexLabel.textContent, "AGENTS.md");
  assert.equal(elements.rulesSaveClaudeLabel.textContent, "CLAUDE.md");
  assert.deepEqual(helpers.collectRuleTargets(), ["codex", "claude"]);
  assert.deepEqual(
    elements.rulesLoadCli.children.map((option) => [option.value, option.textContent]),
    [["codex", "AGENTS.md"], ["claude", "CLAUDE.md"]],
  );
  elements.rulesLoadCli.value = "claude";
  helpers.updateRulesPath("claude");
  assert.equal(elements.rulesPath.textContent, "路径：/state/project/CLAUDE.md");

  helpers.updateRulesScope("global");
  assert.equal(elements.rulesSaveLabel.textContent, "保存覆盖到：");
  assert.equal(elements.rulesSaveCodexLabel.textContent, "Codex");
  assert.equal(elements.rulesSaveClaudeLabel.textContent, "Claude");
  assert.deepEqual(helpers.collectRuleTargets(), ["codex", "claude"]);
  assert.equal(elements.rulesLoadCli.value, "claude");
  assert.deepEqual(
    elements.rulesLoadCli.children.map((option) => [option.value, option.textContent]),
    [["codex", "Codex"], ["claude", "Claude"], ["opencode", "OpenCode"], ["grok", "Grok"]],
  );
});

test("project file labels stay stable when Codex is disabled", () => {
  const { elements, helpers } = createRulesHelpers(["opencode", "claude"]);
  elements.rulesSaveCodex.checked = true;
  elements.rulesSaveClaude.checked = true;

  helpers.updateRulesScope("project");
  assert.deepEqual(
    elements.rulesLoadCli.children.map((option) => [option.value, option.textContent]),
    [["opencode", "AGENTS.md"], ["claude", "CLAUDE.md"]],
  );
  assert.equal(elements.rulesLoadCli.value, "opencode");
  assert.equal(elements.rulesSaveCodexLabel.textContent, "AGENTS.md");
  assert.equal(elements.rulesSaveClaudeLabel.textContent, "CLAUDE.md");
  assert.equal(elements.rulesSaveCodexOption.style.display, "");
  assert.equal(elements.rulesSaveClaudeOption.style.display, "");
  assert.deepEqual(helpers.collectRuleTargets(), ["opencode", "claude"]);
});

test("project file targets stay hidden and unchecked when no CLI is enabled", () => {
  const { elements, helpers } = createRulesHelpers([]);
  elements.rulesSaveCodex.checked = true;
  elements.rulesSaveClaude.checked = true;

  helpers.updateRulesScope("project");
  assert.deepEqual(elements.rulesLoadCli.children, []);
  assert.equal(elements.rulesLoadCli.value, "");
  assert.equal(elements.rulesSaveCodexOption.style.display, "none");
  assert.equal(elements.rulesSaveClaudeOption.style.display, "none");
  assert.equal(elements.rulesSaveCodex.checked, false);
  assert.equal(elements.rulesSaveClaude.checked, false);
  assert.deepEqual(helpers.collectRuleTargets(), []);
});

test("checking global grok adds grok to save targets and hint labels stay separate", () => {
  const { elements, helpers } = createRulesHelpers();
  helpers.updateRulesScope("global");
  elements.rulesSaveGrok.checked = true;
  assert.deepEqual(helpers.collectRuleTargets(), ["grok"]);
  assert.equal(elements.rulesSaveCodexLabel.textContent, "Codex");
  assert.equal(elements.rulesSaveGrokOption.style.display, "");

  const handlerSource = extractWindowMessageHandlerSource();
  const labelSource = [
    "enabledRuleCliNames",
    "sharedProjectRuleCliNames",
    "formatSharedProjectRuleLabel",
    "formatRuleTargetLabel",
  ].map((name) => extractFunctionSource(VIEW_CONTENT_SCRIPT_SETTINGS_AND_OVERLAYS, name)).join("\n");
  const translations: Array<{ key: string; params?: { cli?: string; targets?: string } }> = [];
  const errors: unknown[] = [];
  const handler = new Function(
    "setRulesHint",
    "elements",
    "t",
    "reportWebviewFailure",
    "CLI_NAMES",
    "formatCliDisplayName",
    `${labelSource}\n${handlerSource}; return handleWindowMessage;`,
  )(
    () => undefined,
    { rulesInput: { value: "" } },
    (key: string, params?: { cli?: string; targets?: string }) => {
      translations.push({ key, params });
      return key;
    },
    (...args: unknown[]) => {
      errors.push(args);
    },
    ["codex", "claude", "opencode", "grok"],
    getCliDisplayName,
  ) as (event: { data: Record<string, unknown> }) => void;

  handler({ data: { type: "rulesContent", content: "# grok", scope: "global", cli: "grok" } });
  handler({ data: { type: "rulesContent", content: "# shared", scope: "project", cli: "codex" } });
  handler({ data: { type: "rulesSaved", scope: "global", targets: ["grok"] } });
  handler({ data: { type: "rulesSaved", scope: "project", targets: ["codex"] } });

  assert.deepEqual(errors, []);
  assert.equal(translations.find((entry) => entry.key === "rulesHintLoaded" && entry.params?.cli === "Grok")?.params?.cli, "Grok");
  assert.equal(
    translations.filter((entry) => entry.key === "rulesHintLoaded").map((entry) => entry.params?.cli).join("|"),
    "Grok|Codex/OpenCode/Grok",
  );
  assert.equal(
    translations.filter((entry) => entry.key === "rulesHintSaved").map((entry) => entry.params?.targets).join("|"),
    "Grok|Codex/OpenCode/Grok",
  );
});

test("global DSH rules stay separate and project DSH shares one AGENTS file", () => {
  const html = buildHtml();
  assert.match(html, /<option value="dsh">DSH<\/option>/);
  assert.match(html, /<label id="rulesSaveDshOption"><input type="checkbox" id="rulesSaveDsh" \/> DSH<\/label>/);
  assert.match(VIEW_CONTENT_SCRIPT_CORE_BOOTSTRAP, /rulesSaveDshOption: document\.getElementById\("rulesSaveDshOption"\)/);
  const { elements, helpers } = createRulesHelpers(["codex", "claude", "opencode", "grok", "dsh"]);
  helpers.updateRulesScope("global");
  elements.rulesSaveDsh.checked = true;
  assert.deepEqual(helpers.collectRuleTargets(), ["dsh"]);
  assert.equal(elements.rulesSaveDshOption.style.display, "");
  helpers.updateRulesPath("dsh");
  assert.equal(elements.rulesPath.textContent, "路径：/state/global/dsh/AGENTS.md");

  elements.rulesSaveCodex.checked = true;
  elements.rulesSaveDsh.checked = true;
  helpers.updateRulesScope("project");
  assert.deepEqual(
    elements.rulesLoadCli.children.map((option) => [option.value, option.textContent]),
    [
      ["codex", "AGENTS.md"],
      ["claude", "CLAUDE.md"],
    ],
  );
  assert.equal(elements.rulesLoadCli.children.some((option) => option.value === "dsh"), false);
  assert.equal(elements.rulesSaveDsh.checked, false);
  assert.equal(elements.rulesSaveDshOption.style.display, "none");
  assert.deepEqual(helpers.collectRuleTargets(), ["codex"]);
  assert.equal(elements.rulesPath.textContent, "路径：/state/project/AGENTS.md");
});

test("project scope keeps ZCode inside the shared AGENTS target", () => {
  const html = buildHtml();
  assert.match(html, /<label id="rulesSaveZcodeOption"><input type="checkbox" id="rulesSaveZcode" \/> ZCode<\/label>/);
  assert.match(VIEW_CONTENT_SCRIPT_CORE_BOOTSTRAP, /rulesSaveZcodeOption: document\.getElementById\("rulesSaveZcodeOption"\)/);
  assert.match(VIEW_CONTENT_SCRIPT_CORE_BOOTSTRAP, /rulesSaveZcode: document\.getElementById\("rulesSaveZcode"\)/);
  const { elements, helpers } = createRulesHelpers(["codex", "claude", "opencode", "grok", "dsh", "kimi-code", "zcode"]);
  elements.rulesSaveCodex.checked = true;
  elements.rulesSaveZcode.checked = true;
  helpers.updateRulesScope("project");
  assert.deepEqual(
    elements.rulesLoadCli.children.map((option) => [option.value, option.textContent]),
    [
      ["codex", "AGENTS.md"],
      ["claude", "CLAUDE.md"],
    ],
  );
  assert.equal(elements.rulesLoadCli.children.some((option) => option.value === "grok"), false);
  assert.equal(elements.rulesLoadCli.children.some((option) => option.value === "zcode"), false);
  assert.equal(elements.rulesSaveCodexLabel.textContent, "AGENTS.md");
  assert.equal(elements.rulesSaveGrokOption.style.display, "none");
  assert.equal(elements.rulesSaveZcodeOption.style.display, "none");
  assert.equal(elements.rulesSaveZcode.checked, false);
  assert.deepEqual(helpers.collectRuleTargets(), ["codex"]);
});
