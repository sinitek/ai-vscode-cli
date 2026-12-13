import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

const uiPath = path.join(process.cwd(), "media", "config", "assets", "config-app-ui.js");

function loadUiSource(): string {
  return fs.readFileSync(uiPath, "utf8");
}

function extractSection(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `missing section start: ${startMarker}`);
  assert.notEqual(end, -1, `missing section end: ${endMarker}`);
  return source.slice(start, end);
}

test("renders a leftmost radio group for activation without changing config actions", () => {
  const source = loadUiSource();
  const listPanel = extractSection(source, "const ConfigListPanel =", "const CLI_GLOBAL_SKILL_TARGETS =");
  const activationRadio = listPanel.match(
    /be\.jsx\("input", \{\s+type: "radio",[\s\S]*?onChange: \(\) => \{\},\s+\}\)/,
  );

  if (!activationRadio) {
    assert.fail("activation radio block should exist");
  }
  const activationRadioSource = activationRadio[0];
  assert.match(listPanel, /className: "config-list-main"/);
  assert.match(activationRadioSource, /config-activate-radio-active/);
  assert.match(activationRadioSource, /name: `config-active-\$\{k\}`/);
  assert.match(activationRadioSource, /checked: Y/);
  assert.match(activationRadioSource, /disabled: F\.isDraft \|\| \(F\.platform !== "pi" && Boolean\(p\)\)/);
  assert.match(activationRadioSource, /"aria-disabled": F\.platform === "pi" && Boolean\(p\) \? true : undefined/);
  assert.match(activationRadioSource, /if \(!Y && !p\) B\(ae, F\)/);
  assert.match(listPanel, /role: "radiogroup"/);
  assert.doesNotMatch(listPanel, /config-activate-button/);
  assert.doesNotMatch(listPanel, /children: Y \? "更新配置" : "激活"/);
  assert.match(listPanel, /className: "config-list-actions",\s+size: 4/);

  assert.match(listPanel, /onClick: \(\) => I\(k\),\s+children: "添加"/);
  assert.match(listPanel, /onClick: \(\) => R\(T, "安装命令"\),\s+children: "安装"/);
  assert.match(listPanel, /disabled: !U,\s+title: U \? "复制启动命令" : "暂无可用的启动命令",\s+onClick: U \? \(\) => R\(U, "启动命令"\) : undefined,\s+children: "执行"/);
  assert.match(listPanel, /icon: be\.jsx\(zH, \{\}\),\s+onClick: \(ae\) => V\(ae, F\),\s+title: "复制配置"/);
  assert.match(listPanel, /title: "复制配置"[\s\S]*?htmlFor: "copy-config-name-input"[\s\S]*?children: "配置名称"/);
  assert.match(listPanel, /id: "copy-config-name-input"[\s\S]*?placeholder: "请输入复制后的配置名称"[\s\S]*?defaultValue: suggestedName/);
  assert.match(listPanel, /const name = resolveSameCliCopyName\(raw, liveNames\);\s+const Q = await f\(L\.id, name\);/);
  assert.doesNotMatch(listPanel, /从 \$\{L\.name\} 复制到/);
  assert.doesNotMatch(listPanel, /copyTargetPlatform/);
  assert.match(listPanel, /icon: be\.jsx\(FH, \{\}\),\s+onClick: \(ae\) => W\(ae, F\),\s+title: "重命名"/);
  assert.match(listPanel, /icon: be\.jsx\(AH, \{\}\),\s+onClick: \(ae\) => A\(ae, F\),\s+title: "删除配置"/);
});

test("七类 CLI 的范例与导入按钮沿用保存样式，并显示查看和导入图标", () => {
  const source = loadUiSource();
  const editorPanel = extractSection(source, "const ConfigEditorPanel =", "// Config manager layout");
  const viewButtons = [...editorPanel.matchAll(/be\.jsx\(xn, \{((?:[^{}]|\{[^{}]*\})*?)children: "查看范例",?\s*\}\)/g)];
  const importButtons = [...editorPanel.matchAll(/be\.jsx\(xn, \{((?:[^{}]|\{[^{}]*\})*?)children: "一键导入",?\s*\}\)/g)];
  const saveButtons = [...editorPanel.matchAll(/be\.jsx\(xn, \{((?:[^{}]|\{[^{}]*\})*?)children: "保存",?\s*\}\)/g)];

  assert.equal(viewButtons.length, 8);
  assert.equal(importButtons.length, 1);
  assert.ok(saveButtons.length > 0);
  for (const button of [...viewButtons, ...importButtons, ...saveButtons]) {
    assert.match(button[1], /className: "config-standard-action-button"/);
    assert.match(button[1], /type: "primary"/);
    assert.match(button[1], /size: "small"/);
  }
  for (const button of viewButtons) {
    assert.match(button[1], /icon: be\.jsx\(KD, \{ "aria-hidden": !0 \}\)/);
  }
  assert.deepEqual(viewButtons.map((button) => button[1].match(/N\("([^"]+)"\)/)?.[1]).sort(), [
    "claude-settings", "codex-auth", "codex-config", "dsh-config", "grok-config", "kimi-code-config", "opencode-settings", "zcode-config",
  ]);
  assert.match(importButtons[0][1], /icon: be\.jsx\(KH, \{ "aria-hidden": !0 \}\)/);
  assert.match(importButtons[0][1], /onClick: D/);

  const hostSource = fs.readFileSync(path.join(process.cwd(), "src/webview/configView.ts"), "utf8");
  const primaryStyle = hostSource.match(/\.config-app-theme \.ant-btn-primary,\s*\.config-standard-action-button\.ant-btn-primary \{([^}]+)\}/);
  assert.ok(primaryStyle, "抽屉中的标准主按钮必须与保存按钮共享主题规则");
  assert.match(primaryStyle[1], /background: var\(--vscode-button-background\) !important/);
  assert.match(primaryStyle[1], /border-color: var\(--vscode-button-border, transparent\) !important/);
  assert.match(primaryStyle[1], /color: var\(--vscode-button-foreground\) !important/);
  assert.match(hostSource, /\.config-standard-action-button\.ant-btn-primary:hover,\s*\.config-standard-action-button\.ant-btn-primary:focus-visible,\s*\.config-standard-action-button\.ant-btn-primary:active \{/);
});

test("halves core inline spacing across the config list and editor cards", () => {
  const source = loadUiSource();
  const listPanel = extractSection(source, "const ConfigListPanel =", "const CLI_GLOBAL_SKILL_TARGETS =");
  const editorPanel = extractSection(source, "const ConfigEditorPanel =", "// Config manager layout");
  const managerLayout = extractSection(source, "const ConfigManagerLayout =", "const readConfigVscodeColor =");

  assert.match(listPanel, /headStyle: \{ paddingLeft: "4px", paddingRight: "4px" \}/);
  assert.match(listPanel, /bodyStyle: \{ paddingLeft: "4px", paddingRight: "4px" \}/);
  assert.match(listPanel, /style: \{ marginBottom: "8px" \}/);
  assert.match(listPanel, /style: \{ height: "100%", padding: "4px", overflow: "auto" \}/);
  assert.match(listPanel, /className: "config-list-toolbar",[\s\S]*?gap: "4px",\s+marginBottom: "4px"/);

  assert.match(editorPanel, /renderOpenCodeField =[\s\S]*?className: "config-visual-field",[\s\S]*?gap: 5,[\s\S]*?padding: "8px"/);
  assert.match(editorPanel, /className: "config-editor-shell config-editor-claude",[\s\S]*?padding: "8px"[\s\S]*?gap: "8px"[\s\S]*?marginBottom: "6px"[\s\S]*?gap: 6/);
  assert.match(editorPanel, /className: "config-editor-shell config-editor-opencode",[\s\S]*?padding: "8px"[\s\S]*?bodyStyle: \{[\s\S]*?padding: "8px",\s+gap: "8px"/);
  assert.match(editorPanel, /className: "config-editor-shell config-editor-codex",[\s\S]*?padding: "8px"[\s\S]*?bodyStyle: \{[\s\S]*?padding: "8px",\s+gap: "8px"/);
  assert.match(managerLayout, /className: "config-app-header",[\s\S]*?padding: "0 12px"/);
  assert.match(managerLayout, /closeConfigPanel = \(\) => window\.sinitekConfigBridge\?\.close\?\.\(\)/);
  assert.match(managerLayout, /className: "config-app-close-button"[\s\S]*?"aria-label": "关闭配置弹窗"[\s\S]*?onClick: closeConfigPanel/);
});

test("opens the configuration list initially when the config page starts narrow", () => {
  const source = loadUiSource();
  const managerLayout = extractSection(source, "const CONFIG_MOBILE_NAVIGATION_MEDIA_QUERY", "const readConfigVscodeColor =");

  assert.match(
    managerLayout,
    /const CONFIG_MOBILE_NAVIGATION_MEDIA_QUERY = "\(max-width: 920px\)";/,
  );
  assert.match(
    managerLayout,
    /window\.matchMedia\(CONFIG_MOBILE_NAVIGATION_MEDIA_QUERY\)\.matches/,
  );
  assert.match(
    managerLayout,
    /c\.useState\(\s*shouldOpenConfigMobileNavigationInitially,\s*\)/,
  );
  assert.match(managerLayout, /event\.key === "Escape" && closeMobileNavigation\(\)/);
  assert.match(managerLayout, /onClick: closeMobileNavigation/);
});

test("config skills actions open, copy, and delete through the selected profile", () => {
  const source = loadUiSource();
  const editorPanel = extractSection(source, "const ConfigEditorPanel =", "// Config manager layout");

  assert.match(editorPanel, /const openSkillsDirectory = async \(\) =>/);
  assert.match(editorPanel, /const directory = await openCliSkillsDirectory\(skillsPlatform, skillsProfileId\)/);
  assert.match(editorPanel, /window\.sinitekConfigBridge\?\.openPath\?\.\(directory\)/);
  assert.match(editorPanel, /const result = await copyCliSkill\(skillsPlatform, skill\.name, targetPlatform, skillsProfileId\)/);
  assert.match(editorPanel, /const result = await deleteCliSkill\(skillsPlatform, skill\.name, skillsProfileId\)/);
  assert.match(editorPanel, /只删除该 CLI 全局目录中的这个技能文件夹/);
  assert.doesNotMatch(editorPanel, /refreshMcpInstalledIds/);
  assert.doesNotMatch(editorPanel, /fetchMcpInstalledServerIds/);
  assert.doesNotMatch(editorPanel, /setMcpHealthItems/);
  assert.doesNotMatch(editorPanel, /children: "MCP\(全局\)"/);
  assert.doesNotMatch(source, /await A\(\{ content: W, claudeSkills: C \}\)/);
});
