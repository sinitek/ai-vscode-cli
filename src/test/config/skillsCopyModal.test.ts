import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import * as vm from "node:vm";

type ElementNode = { type: string; props: Record<string, any> };

const uiSource = fs.readFileSync(path.join(process.cwd(), "media/config/assets/config-app-ui.js"), "utf8");
const skill = { name: "example-skill", path: "/skills/example-skill" };
const skillTargets = [
  { id: "claude", label: "Claude" }, { id: "opencode", label: "OpenCode" },
  { id: "grok", label: "Grok" }, { id: "codex", label: "Codex" },
  { id: "dsh", label: "DSH" }, { id: "kimi-code", label: "KimiCode" },
  { id: "zcode", label: "ZCode" },
];

function descendants(node: ElementNode): ElementNode[] {
  const children = [node.props.children].flat().filter((child) => child && typeof child === "object");
  return [node, ...children.flatMap(descendants)];
}

function createHarness(onCopy: (item: typeof skill, platform: string) => Promise<void>, platform = "claude") {
  const state: any[] = [];
  let cursor = 0;
  let closeCount = 0;
  const messages: string[] = [];
  const element = (type: string, props: Record<string, any>) => ({ type, props });
  const sandbox = {
    Error,
    window: { sinitekGlobalSkillTargets: skillTargets },
    be: { jsx: element, jsxs: element },
    xr: "modal",
    xn: "button",
    Kt: { success: (message: string) => messages.push(message) },
    c: {
      useState(initial: unknown) {
        const index = cursor++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value: any) => {
          state[index] = typeof value === "function" ? value(state[index]) : value;
        }];
      },
      useRef(initial: unknown) {
        const index = cursor++;
        if (!(index in state)) state[index] = { current: initial };
        return state[index];
      },
    },
  };
  const source = uiSource.slice(uiSource.indexOf("const CLI_GLOBAL_SKILL_TARGETS ="), uiSource.indexOf("const SkillsManagerModal ="));
  const components = vm.runInNewContext(
    `${source}\n({ SkillsCopyModal, renderSkillRows, CLI_GLOBAL_SKILL_TARGETS })`,
    sandbox,
  );
  const render = (): ElementNode => {
    cursor = 0;
    return components.SkillsCopyModal({ skill, platform, onCopy, onClose: () => closeCount++ });
  };
  const options = () => descendants(render()).filter((node) => node.type === "label");
  const option = (label: string) => {
    const target = options().find((node) => node.props.children[1].props.children === label);
    assert.ok(target, `missing CLI option ${label}`);
    return target.props.children[0] as ElementNode;
  };
  return {
    render,
    options,
    option,
    components,
    messages,
    select: (label: string, checked = true) => option(label).props.onChange({ target: { checked } }),
    get closeCount() { return closeCount; },
  };
}

test("skill row actions stay on one line and copying opens a dialog instead of a select", () => {
  const harness = createHarness(async () => undefined);
  const copied: unknown[] = [];
  const deleted: unknown[] = [];
  const row = harness.components.renderSkillRows([skill], "", (item: unknown) => copied.push(item), (item: unknown) => deleted.push(item));
  const nodes = descendants(row);
  assert.equal(nodes.filter((node) => node.type === "select").length, 0);
  const actions = nodes.find((node) => node.props.className === "skills-manager-row-actions");
  assert.ok(actions);
  const [copyButton, deleteButton] = actions.props.children;
  assert.equal(copyButton.props.children, "复制到");
  copyButton.props.onClick();
  deleteButton.props.onClick();
  assert.deepEqual(copied, [skill]);
  assert.deepEqual(deleted, [skill]);
  const pendingRow = harness.components.renderSkillRows([skill], skill.name, () => undefined, () => undefined);
  assert.ok(descendants(pendingRow).filter((node) => node.type === "button").every((node) => node.props.disabled));

  const assetsDirectory = path.join(process.cwd(), "media/config/assets");
  const cssFile = fs.readdirSync(assetsDirectory).find((file) => /^index-.*\.css$/.test(file));
  assert.ok(cssFile);
  const css = fs.readFileSync(path.join(assetsDirectory, cssFile), "utf8");
  assert.match(css, /\.skills-manager-table-actions \{[^}]*width: 160px;/);
  assert.match(css, /\.skills-manager-row-actions \{[^}]*flex-wrap: nowrap;/);
  assert.match(css, /\.skills-manager-row-actions \.ant-btn \{[^}]*flex-shrink: 0;[^}]*white-space: nowrap;/);
});

test("copy dialog excludes its source CLI and empty selection cannot submit", async () => {
  for (const [platform, label] of [["claude", "Claude"], ["opencode", "OpenCode"], ["grok", "Grok"], ["codex", "Codex"], ["dsh", "DSH"], ["kimi-code", "KimiCode"], ["zcode", "ZCode"]]) {
    let calls = 0;
    const harness = createHarness(async () => { calls++; }, platform);
    assert.equal(harness.options().length, harness.components.CLI_GLOBAL_SKILL_TARGETS.length - 1);
    assert.ok(harness.options().every((node) => node.props.children[1].props.children !== label));
    assert.equal(harness.render().props.okButtonProps.disabled, true);
    await harness.render().props.onOk();
    harness.render().props.onCancel();
    assert.equal(calls, 0);
    assert.equal(harness.closeCount, 1);
  }
});

test("multiple selected CLI targets receive copies while unchecked targets do not", async () => {
  const calls: string[] = [];
  const harness = createHarness(async (item, platform) => {
    assert.equal(item, skill);
    calls.push(platform);
  });
  harness.select("OpenCode");
  harness.select("Grok");
  harness.select("Codex");
  harness.select("Grok", false);
  assert.equal(harness.render().props.okButtonProps.disabled, false);
  await harness.render().props.onOk();
  assert.deepEqual(calls, ["opencode", "codex"]);
  assert.equal(harness.closeCount, 1);
  assert.deepEqual(harness.messages, ["已复制 example-skill 到 OpenCode、Codex"]);
});

test("partial failures retain failed selections and retry never recopies successful targets", async () => {
  const calls: string[] = [];
  let failGrok = true;
  const harness = createHarness(async (_item, platform) => {
    calls.push(platform);
    if (platform === "grok" && failGrok) throw new Error("目标目录不可写");
  });
  harness.select("OpenCode");
  harness.select("Grok");
  harness.select("Codex");
  await harness.render().props.onOk();
  assert.equal(harness.closeCount, 0);
  assert.equal(harness.option("OpenCode").props.disabled, true);
  assert.equal(harness.option("Codex").props.disabled, true);
  assert.equal(harness.option("Grok").props.disabled, false);
  assert.equal(harness.option("Grok").props.checked, true);
  const error = descendants(harness.render()).find((node) => node.props.role === "alert");
  assert.equal(error?.props.children, "Grok：目标目录不可写");
  assert.deepEqual(harness.messages, ["已复制 example-skill 到 OpenCode、Codex"]);
  failGrok = false;
  await harness.render().props.onOk();
  assert.deepEqual(calls, ["opencode", "grok", "codex", "grok"]);
  assert.equal(harness.closeCount, 1);
});

test("failed copies stay visible without reporting success", async () => {
  const harness = createHarness(async () => { throw new Error("目标目录不可写"); });
  harness.select("Codex");
  await harness.render().props.onOk();
  assert.equal(harness.closeCount, 0);
  assert.equal(harness.option("Codex").props.checked, true);
  assert.deepEqual(harness.messages, []);
  assert.equal(harness.render().props.confirmLoading, false);
  assert.equal(harness.render().props.okText, "重试复制");
});

test("copy in progress blocks cancellation and duplicate submissions", async () => {
  let finishCopy!: () => void;
  let calls = 0;
  const harness = createHarness(async () => {
    calls++;
    await new Promise<void>((resolve) => { finishCopy = resolve; });
  });
  harness.select("Codex");
  const modal = harness.render();
  const pending = modal.props.onOk();
  await modal.props.onOk();
  modal.props.onCancel();
  const busyModal = harness.render();
  assert.equal(calls, 1);
  assert.equal(harness.closeCount, 0);
  assert.equal(busyModal.props.confirmLoading, true);
  assert.equal(busyModal.props.okButtonProps.disabled, true);
  assert.equal(busyModal.props.closable.disabled, true);
  assert.equal(busyModal.props.maskClosable, false);
  assert.equal(busyModal.props.keyboard, false);
  assert.ok(harness.options().every((node) => node.props.children[0].props.disabled));
  finishCopy();
  await pending;
  assert.equal(harness.closeCount, 1);
});

test("copy and delete results stay with the source, including a switch away and back", async () => {
  const handlerSource = uiSource.slice(uiSource.indexOf("const isCurrentSkillsTarget ="), uiSource.indexOf("const renderSkillsManagerButton ="));
  let failCopy = true;
  let finishCopy!: (value: object) => void;
  let finishDelete!: (value: object) => void;
  let confirmDelete!: () => Promise<void>;
  let deleteCalls = 0;
  const received: object[] = [];
  const pending: string[] = [];
  const sourceKey = "dsh:source";
  const target = { current: { key: sourceKey } };
  const sandbox = {
    skillsPlatform: "dsh",
    skillsProfileId: undefined,
    skillsTargetKey: sourceKey,
    skillsLoadTargetRef: target,
    setPendingSkillName: (name: string) => pending.push(name),
    copyCliSkill: async (platform: string) => {
      assert.equal(platform, "dsh");
      if (failCopy) throw new Error("host error");
      return new Promise<object>((resolve) => { finishCopy = resolve; });
    },
    deleteCliSkill: async (platform: string) => {
      assert.equal(platform, "dsh");
      deleteCalls++;
      return new Promise<object>((resolve) => { finishDelete = resolve; });
    },
    showConfigConfirmation: ({ onOk }: { onOk: () => Promise<void> }) => { confirmDelete = onOk; },
    Kt: { success: () => undefined },
    applyCliSkillsResult: (result: object) => received.push(result),
  };
  const { copyCliSkillTo, confirmDeleteCliSkill } = vm.runInNewContext(
    `${handlerSource}\n({ copyCliSkillTo, confirmDeleteCliSkill })`, sandbox,
  );
  await assert.rejects(copyCliSkillTo(skill, "codex"), /host error/);
  assert.deepEqual(pending, [skill.name, ""]);
  failCopy = false;
  const currentCopy = copyCliSkillTo(skill, "codex");
  const currentSnapshot = { skills: [skill] };
  finishCopy(currentSnapshot);
  await currentCopy;
  assert.deepEqual(received, [currentSnapshot]);

  const lateCopy = copyCliSkillTo(skill, "codex");
  confirmDeleteCliSkill(skill);
  const lateDelete = confirmDelete();
  target.current = { key: "zcode:other" };
  target.current = { key: sourceKey };
  finishCopy({ skills: [] });
  finishDelete({ skills: [] });
  await Promise.all([lateCopy, lateDelete]);
  assert.deepEqual(received, [currentSnapshot]);
  assert.equal(pending.at(-1), skill.name, "stale operations must not clear another card's busy state");

  confirmDeleteCliSkill(skill);
  target.current = { key: "zcode:other" };
  await confirmDelete();
  assert.equal(deleteCalls, 1, "stale confirmation must not issue deletion");
});

function targetLabels(nodes: ElementNode[]): string[] {
  return nodes.map((node) => node.props.children[1].props.children);
}

function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function skillUiSlice(): string {
  return uiSource.slice(uiSource.indexOf("const CLI_GLOBAL_SKILL_TARGETS ="), uiSource.indexOf("const SkillsManagerModal ="));
}

function createLocalImportHarness(install: () => Promise<unknown>) {
  const errors: string[][] = [];
  const importing: boolean[] = [];
  const messages: string[] = [];
  const warnings: string[] = [];
  const events: Array<{ type: string; detail?: unknown }> = [];
  const importingRef = { current: false };
  const source = uiSource.slice(uiSource.indexOf("const installLocalSkillsFromZip ="), uiSource.indexOf("// Config list panel"));
  const runImport = vm.runInNewContext(`${skillUiSlice()}\n${source}\ninstallLocalSkillsFromZip`, {
    Error,
    installLocalSkillZip: install,
    Kt: {
      success: (message: string) => messages.push(message),
      warning: (message: string) => warnings.push(message),
    },
    window: {
      sinitekGlobalSkillTargets: skillTargets,
      dispatchEvent: (event: { type: string; detail?: unknown }) => events.push(event),
    },
    CustomEvent: class CustomEvent {
      type: string;
      detail?: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
  });
  return {
    errors,
    importing,
    messages,
    warnings,
    events,
    importingRef,
    run: () => runImport({
      importingRef,
      setErrors: (value: string[]) => errors.push(plain(value)),
      setImporting: (value: boolean) => importing.push(value),
    }) as Promise<void>,
  };
}

test("config and Skills actions are separated into their own toolbars", () => {
  const listPanel = uiSource.slice(uiSource.indexOf("const ConfigListPanel ="), uiSource.indexOf("const CLI_GLOBAL_SKILL_TARGETS ="));
  const toolbar = uiSource.slice(uiSource.indexOf("const ConfigContentToolbar ="), uiSource.indexOf("// Config manager layout"));
  assert.match(listPanel, /"aria-label": "配置导入导出"[\s\S]*?onClick: openExportModal[\s\S]*?onClick: openImportModal/);
  assert.doesNotMatch(listPanel, /Skills 市场|导入 Skill|installLocalSkillsFromZip/);
  assert.match(uiSource, /className: "config-app-content",[\s\S]*?children: \[be\.jsx\(ConfigContentToolbar, \{\}\), be\.jsx\(ConfigEditorPanel, \{\}\)\]/);
  assert.match(toolbar, /children: "Skills 市场" \}\),\s+be\.jsx\(xn, \{/);
  assert.match(toolbar, /onClick: \(\) => void installLocalSkillsFromZip\(\{/);
  assert.match(toolbar, /disabled: skillsImporting/);
  assert.match(toolbar, /children: skillsImporting \? "导入中\.\.\." : "导入 Skill"/);
  assert.match(toolbar, /skillsImportErrors\.length > 0[\s\S]*role: "alert"/);
  const market = uiSource.slice(uiSource.indexOf("const SkillsMarketModal ="), uiSource.indexOf("const ConfigEditorPanel ="));
  assert.doesNotMatch(market, /installLocalSkillZip|上传 ZIP|本地 ZIP|uploadErrors/);
});

test("local skills import reports success and refreshes only installed CLI targets", async () => {
  const harness = createLocalImportHarness(async () => ({ targets: [
    { platform: "codex", name: "local-skill", status: "installed" },
    { platform: "dsh", name: "local-skill", status: "installed" },
  ] }));
  await harness.run();
  assert.deepEqual(harness.messages, ["已安装 local-skill"]);
  assert.deepEqual(harness.importing, [true, false]);
  assert.deepEqual(harness.errors, [[]]);
  assert.deepEqual(plain(harness.events), [{
    type: "sinitek-cli-skills-installed",
    detail: { platforms: ["codex", "dsh"] },
  }]);
});

test("cancelled or empty local skills imports reset the button without success messages", async () => {
  for (const result of [null, {}, { targets: [] }]) {
    const harness = createLocalImportHarness(async () => result);
    await harness.run();
    assert.deepEqual(harness.importing, [true, false]);
    assert.equal(harness.importingRef.current, false);
    assert.deepEqual(harness.messages, []);
    assert.deepEqual(harness.warnings, []);
    assert.deepEqual(harness.events, []);
    assert.deepEqual(harness.errors, [[]]);
  }
});

test("local skills import keeps partial failures visible with shared CLI labels", async () => {
  const harness = createLocalImportHarness(async () => ({ targets: [
    { platform: "codex", name: "local-skill", status: "installed" },
    { platform: "dsh", name: "local-skill", status: "failed", message: "目录不可写" },
  ] }));
  await harness.run();
  assert.deepEqual(harness.errors, [[], ["DSH / local-skill：目录不可写"]]);
  assert.deepEqual(harness.messages, ["已安装 local-skill"]);
  assert.deepEqual(harness.warnings, []);
  assert.deepEqual(plain(harness.events[0]?.detail), { platforms: ["codex"] });
});

test("local skills import exposes failures and exceptions without reporting success", async () => {
  const failed = createLocalImportHarness(async () => ({ targets: [
    { platform: "dsh", name: "local-skill", status: "failed", message: "目录不可写" },
  ] }));
  await failed.run();
  assert.deepEqual(failed.warnings, ["没有安装新技能"]);
  assert.deepEqual(failed.messages, []);
  assert.deepEqual(failed.events, []);
  const rejected = createLocalImportHarness(async () => { throw new Error("选择 ZIP 失败"); });
  await rejected.run();
  assert.deepEqual(rejected.errors, [[], ["选择 ZIP 失败"]]);
  assert.deepEqual(rejected.importing, [true, false]);
  assert.deepEqual(rejected.messages, []);
});

test("local skills import prevents duplicate native file pickers while importing", async () => {
  let finishImport!: () => void;
  let calls = 0;
  const harness = createLocalImportHarness(async () => {
    calls++;
    await new Promise<void>((resolve) => { finishImport = resolve; });
    return null;
  });
  const pending = harness.run();
  await harness.run();
  assert.equal(calls, 1);
  assert.equal(harness.importingRef.current, true);
  assert.deepEqual(harness.importing, [true]);
  finishImport();
  await pending;
  assert.equal(harness.importingRef.current, false);
  assert.deepEqual(harness.importing, [true, false]);
});

test("shared copy targets include DSH, Kimi Code, and ZCode", async () => {
  const targets = vm.runInNewContext(`${skillUiSlice()}\nCLI_GLOBAL_SKILL_TARGETS`, { window: { sinitekGlobalSkillTargets: skillTargets } });
  assert.deepEqual(plain(targets), [
    { id: "claude", label: "Claude" },
    { id: "opencode", label: "OpenCode" },
    { id: "grok", label: "Grok" },
    { id: "codex", label: "Codex" },
    { id: "dsh", label: "DSH" },
    { id: "kimi-code", label: "KimiCode" },
    { id: "zcode", label: "ZCode" },
  ]);

  const calls: string[] = [];
  const harness = createHarness(async (item, platform) => {
    assert.equal(item, skill);
    calls.push(platform);
  }, "claude");
  assert.deepEqual(targetLabels(harness.options()), ["OpenCode", "Grok", "Codex", "DSH", "KimiCode", "ZCode"]);
  assert.equal(harness.option("DSH").props.type, "checkbox");
  assert.equal(harness.option("DSH").props.disabled, false);
  assert.equal(harness.option("Codex").props.disabled, false);
  harness.select("Codex");
  harness.select("DSH");
  harness.select("ZCode");
  await harness.render().props.onOk();
  assert.deepEqual(calls, ["codex", "dsh", "zcode"]);
  assert.deepEqual(harness.messages, ["已复制 example-skill 到 Codex、DSH、ZCode"]);
  assert.equal(JSON.stringify(calls).includes("sk-"), false);
  assert.equal(JSON.stringify(harness.messages).includes("SINITEK_DSH_API_KEY"), false);

  const fromDsh = createHarness(async () => undefined, "dsh");
  assert.deepEqual(targetLabels(fromDsh.options()), ["Claude", "OpenCode", "Grok", "Codex", "KimiCode", "ZCode"]);
  assert.equal(fromDsh.options().some((node) => targetLabels([node])[0] === "DSH"), false);
  const fromZcode = createHarness(async () => undefined, "zcode");
  assert.deepEqual(targetLabels(fromZcode.options()), ["Claude", "OpenCode", "Grok", "Codex", "DSH", "KimiCode"]);
});

function createMarketHarness(installResult: unknown) {
  const state: any[] = [];
  let cursor = 0;
  const effects: Array<() => void> = [];
  const installs: Array<Record<string, unknown>> = [];
  const messages: string[] = [];
  const warnings: string[] = [];
  const events: Array<{ type: string; detail?: unknown }> = [];
  const element = (type: string, props: Record<string, any>) => ({ type, props });
  const sandbox = {
    Error,
    be: { jsx: element, jsxs: element },
    xr: "modal",
    xn: "button",
    Kt: {
      success: (message: string) => messages.push(message),
      warning: (message: string) => warnings.push(message),
    },
    searchLobehubSkills: async () => ({
      currentPage: 1,
      totalPages: 1,
      totalCount: 1,
      items: [{
        identifier: "market-skill",
        name: "market-skill",
        description: "描述",
        author: "author",
        version: "1.0.0",
        installCount: 2,
      }],
    }),
    installLobehubSkill: async (payload: Record<string, unknown>) => {
      installs.push(payload);
      return installResult;
    },
    window: {
      sinitekGlobalSkillTargets: skillTargets,
      dispatchEvent(event: { type: string; detail?: unknown }) {
        events.push(event);
      },
    },
    CustomEvent: class CustomEvent {
      type: string;
      detail?: unknown;
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    c: {
      useState(initial: unknown) {
        const index = cursor++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value: any) => {
          state[index] = typeof value === "function" ? value(state[index]) : value;
        }];
      },
      useRef(initial: unknown) {
        const index = cursor++;
        if (!(index in state)) state[index] = { current: initial };
        return state[index];
      },
      useEffect(effect: () => void) {
        if (effects.length === 0) effects.push(effect);
      },
    },
  };
  const components = vm.runInNewContext(`${skillUiSlice()}\n({ SkillsMarketModal, CLI_GLOBAL_SKILL_TARGETS })`, sandbox);
  const render = (): ElementNode => {
    cursor = 0;
    return components.SkillsMarketModal({ onClose: () => undefined });
  };
  const targetNodes = () => descendants(render()).filter((node) => node.type === "label" && node.props.className === "skills-copy-target");
  const button = (label: string) => {
    const match = descendants(render()).find((node) => node.type === "button" && node.props.children === label);
    assert.ok(match, `missing market button ${label}`);
    return match;
  };
  return {
    components,
    installs,
    messages,
    warnings,
    events,
    render,
    targetNodes,
    button,
    boot: async () => {
      render();
      effects[0]();
      await new Promise((resolve) => setImmediate(resolve));
      return render();
    },
  };
}

test("skills market install uses the shared list and can install to DSH", async () => {
  const harness = createMarketHarness({
    targets: [
      { platform: "dsh", name: "market-skill", status: "installed" },
      { platform: "zcode", name: "market-skill", status: "installed" },
    ],
  });
  assert.deepEqual(plain(harness.components.CLI_GLOBAL_SKILL_TARGETS.map((item: { id: string }) => item.id)), [
    "claude",
    "opencode",
    "grok",
    "codex",
    "dsh",
    "kimi-code",
    "zcode",
  ]);
  await harness.boot();
  harness.button("下载").props.onClick();
  assert.deepEqual(targetLabels(harness.targetNodes()), ["Claude", "OpenCode", "Grok", "Codex", "DSH", "KimiCode", "ZCode"]);
  assert.equal(harness.button("安装").props.disabled, true);
  const dsh = harness.targetNodes().find((node) => targetLabels([node])[0] === "DSH");
  assert.ok(dsh);
  assert.equal(dsh.props.children[0].props.type, "checkbox");
  dsh.props.children[0].props.onChange({ target: { checked: true } });
  const zcode = harness.targetNodes().find((node) => targetLabels([node])[0] === "ZCode");
  assert.ok(zcode);
  assert.equal(zcode.props.children[0].props.disabled, false);
  zcode.props.children[0].props.onChange({ target: { checked: true } });
  const codex = harness.targetNodes().find((node) => targetLabels([node])[0] === "Codex");
  assert.ok(codex);
  assert.equal(codex.props.children[0].props.disabled, false);
  assert.equal(harness.button("安装").props.disabled, false);
  harness.button("安装").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.installs.length, 1);
  assert.deepEqual(plain(harness.installs[0]), { identifier: "market-skill", platforms: ["dsh", "zcode"] });
  assert.deepEqual(Object.keys(harness.installs[0]).sort(), ["identifier", "platforms"]);
  assert.deepEqual(harness.messages, ["已安装 market-skill"]);
  assert.equal(harness.events[0]?.type, "sinitek-cli-skills-installed");
  assert.deepEqual(plain(harness.events[0]?.detail), { platforms: ["dsh", "zcode"] });
  assert.equal(JSON.stringify(harness.installs).includes("apiKey"), false);
  assert.equal(JSON.stringify(harness.events).includes("sk-"), false);
});

test("skills market install failure keeps the DSH label from the shared target list", async () => {
  const harness = createMarketHarness({
    targets: [{ platform: "dsh", name: "market-skill", status: "failed", message: "目录不可写" }],
  });
  await harness.boot();
  harness.button("下载").props.onClick();
  const dsh = harness.targetNodes().find((node) => targetLabels([node])[0] === "DSH");
  assert.ok(dsh);
  dsh.props.children[0].props.onChange({ target: { checked: true } });
  harness.button("安装").props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  const error = descendants(harness.render()).find((node) => node.props.role === "alert" && String(node.props.children).includes("DSH"));
  assert.equal(error?.props.children, "DSH / market-skill：目录不可写");
  assert.deepEqual(harness.warnings, ["没有安装新技能"]);
  assert.deepEqual(harness.messages, []);
  assert.deepEqual(plain(harness.installs[0]?.platforms), ["dsh"]);
});
