// Real generated configuration HTML/resources in Chromium; VS Code and profile I/O are simulated.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const root = path.resolve(__dirname, "..");
const build = path.resolve(root, process.env.CONFIG_BRIDGE_BUILD_DIR || "dist");
const output = process.env.CONFIG_BRIDGE_EVIDENCE_DIR || path.join(os.homedir(), "work/tmp", new Date().toISOString().slice(0, 10).replaceAll("-", ""), "config-webview-bridge-smoke");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
require(path.join(build, "test/vscodeMock.js")).installVscodeMock();
const { getConfigViewHtml } = require(path.join(build, "webview/configView.js"));
const { fallbackDshProfileText } = require(path.join(build, "config/dshConfig.js"));
const { createZcodeExampleText } = require(path.join(build, "config/zcodeConfig.js"));

const fixture = [
  { id: "claude-fixture", name: "Claude 桥接配置", platform: "claude", content: "{}", mcpContent: "{}", createdAt: 1, updatedAt: 1 },
  { id: "codex-fixture", name: "Codex 桥接配置", platform: "codex", configContent: 'model = "fixture"\n', authContent: "{}", createdAt: 1, updatedAt: 1 },
  { id: "dsh-fixture", name: "DSH 桥接配置", platform: "dsh", content: fallbackDshProfileText(), createdAt: 1, updatedAt: 1 },
  { id: "zcode-fixture", name: "ZCode 桥接配置", platform: "zcode", content: createZcodeExampleText(), createdAt: 1, updatedAt: 1 },
];
const mime = { ".js": "text/javascript", ".css": "text/css", ".ttf": "font/ttf", ".woff": "font/woff", ".woff2": "font/woff2", ".svg": "image/svg+xml" };
// VS Code normally supplies these variables; the standalone browser fixture supplies a light theme.
const theme = { "editor-background": "#ffffff", "editor-foreground": "#202020", foreground: "#202020",
  descriptionForeground: "#555555", "sideBar-background": "#f3f3f3", "editorWidget-background": "#f3f3f3",
  "widget-border": "#aaaaaa", focusBorder: "#005fb8", "button-background": "#005fb8", "button-foreground": "#ffffff",
  "button-secondaryBackground": "#dedede", "button-secondaryForeground": "#202020", "input-background": "#ffffff",
  "input-foreground": "#202020", "input-border": "#aaaaaa", "textLink-foreground": "#005fb8",
  "font-family": "Arial, sans-serif", "font-size": "13px", "charts-green": "#246b2a" };
const themeStyle = Object.entries(theme).map(([key, value]) => `--vscode-${key}:${value}`).join(";");

async function openSkillsCard(page, platform, title) {
  await page.evaluate((cli) => window.dispatchEvent(new MessageEvent("message", {
    data: { type: "config:navigate", target: { cli, configId: cli + "-fixture" } },
  })), platform);
  const actions = page.locator(`.config-editor-${platform} .config-editor-fixed-action-row`);
  const button = actions.getByRole("button", { name: "Skills", exact: true });
  await button.waitFor();
  const order = (await actions.getByRole("button").allTextContents()).map((item) => item.trim());
  assert.deepEqual(order, ["Skills", "保存"]);
  await button.click();
  const dialog = page.getByRole("dialog", { name: `${title} Skills`, exact: true });
  await dialog.waitFor();
  await page.waitForLoadState("networkidle");
  return dialog;
}

async function checkToolbars(page) {
  const content = page.locator(".config-app-content");
  const skills = content.getByRole("group", { name: "Skills 工具" });
  assert.deepEqual((await skills.getByRole("button").allTextContents()).map((text) => text.trim()), ["Skills 市场", "导入 Skill"]);
  const toolbarBox = await skills.boundingBox();
  const editorBox = await content.locator(".config-editor-shell").boundingBox();
  assert.ok(toolbarBox && editorBox && toolbarBox.y + toolbarBox.height <= editorBox.y, "Skills 工具栏应位于编辑区上方");
  for (const button of await skills.getByRole("button").all()) {
    const box = await button.boundingBox();
    assert.ok(box && box.x >= toolbarBox.x && box.x + box.width <= toolbarBox.x + toolbarBox.width, "Skills 按钮应位于工具栏内");
  }

  const marketButton = skills.getByRole("button", { name: "Skills 市场", exact: true });
  await marketButton.focus();
  await page.keyboard.press("Enter");
  const market = page.getByRole("dialog", { name: "Skills 市场", exact: true });
  await market.getByText("没有匹配的 Skills").waitFor();
  await market.locator(".ant-modal-close").click();
  await market.waitFor({ state: "hidden" });

  const directoryToggle = page.getByRole("button", { name: "打开配置目录", exact: true });
  const narrow = await directoryToggle.isVisible();
  if (narrow) await directoryToggle.click();
  const sidebar = page.locator("#config-directory-panel");
  const config = sidebar.getByRole("group", { name: "配置导入导出" });
  await config.waitFor();
  const toolbarButtons = config.getByRole("button");
  assert.deepEqual((await toolbarButtons.allTextContents()).map((text) => text.replace(/\s/g, "")), ["导出", "导入", ""]);
  assert.equal(await config.getByRole("button", { name: "配置 CLI 可见性", exact: true }).count(), 1);
  assert.equal(await sidebar.getByRole("button", { name: /Skill/ }).count(), 0);
  if (narrow) {
    await sidebar.getByRole("button", { name: "关闭配置目录", exact: true }).click();
    await sidebar.waitFor({ state: "hidden" });
  }
}

async function checkSkillsCards(page, screenshotLabel) {
  await page.evaluate(() => { window.holdDshSkills = true; });
  const firstDsh = await openSkillsCard(page, "dsh", "DSH");
  await firstDsh.getByText("Skills 加载中...", { exact: true }).first().waitFor();
  const zcode = await openSkillsCard(page, "zcode", "ZCode");
  await zcode.getByText("zcode-skill", { exact: true }).waitFor();
  await zcode.getByText("~/.zcode/skills", { exact: true }).waitFor();
  await page.evaluate(() => {
    const held = window.heldSkillResponses.splice(0);
    if (held.length !== 1) throw new Error(`预期只挂起一次 DSH 请求，实际 ${held.length}`);
    window.holdDshSkills = false;
    for (const data of held) window.dispatchEvent(new MessageEvent("message", { data }));
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.equal(await zcode.getByText("dsh-skill", { exact: true }).count(), 0);
  await page.screenshot({ path: path.join(output, `${screenshotLabel}-zcode-skills.png`), animations: "disabled" });

  const dsh = await openSkillsCard(page, "dsh", "DSH");
  await dsh.getByText("dsh-skill", { exact: true }).waitFor();
  await dsh.getByText("~/.dsh/skills", { exact: true }).waitFor();
  await dsh.getByRole("button", { name: "打开目录", exact: true }).click();
  await page.waitForFunction(() => window.hostMessages.some((message) =>
    message.type === "config:openPath" && message.path === "/fixture/dsh/skills"));
  await page.screenshot({ path: path.join(output, `${screenshotLabel}-dsh-skills.png`) });

  await dsh.getByRole("button", { name: "复制 dsh-skill 到", exact: true }).click();
  const copy = page.getByRole("dialog", { name: "复制 Skill 到其他 CLI", exact: true });
  await copy.waitFor();
  assert.deepEqual((await copy.locator("label").allTextContents()).map((item) => item.trim()), [
    "Claude", "OpenCode", "Grok", "Codex", "KimiCode", "ZCode", "Pi",
  ]);
  await copy.getByRole("checkbox", { name: "ZCode", exact: true }).check();
  await copy.getByRole("button", { name: /^复\s*制$/ }).click();
  await copy.waitFor({ state: "hidden" });

  await dsh.getByRole("button", { name: /^删\s*除$/ }).click();
  const confirmation = page.getByRole("dialog").filter({ hasText: "删除 dsh-skill" });
  await confirmation.getByRole("button", { name: /^删\s*除$/ }).click();
  await dsh.getByText("该目录还没有 Skills", { exact: true }).waitFor();
  await dsh.locator(".ant-modal-close").click();
  await dsh.waitFor({ state: "hidden" });

  const reloads = await page.evaluate(() => window.hostMessages.filter((message) =>
    message.action === "getCliSkillsList" && message.platform === "dsh").length);
  const toolbar = page.getByRole("group", { name: "Skills 工具" });
  await toolbar.getByRole("button", { name: "导入 Skill", exact: true }).click();
  await toolbar.getByRole("button", { name: "导入中...", exact: true }).waitFor();
  assert.equal(await toolbar.getByRole("button", { name: "导入中...", exact: true }).isDisabled(), true);
  await page.evaluate(() => {
    window.dispatchEvent(new MessageEvent("message", { data: window.heldZipResponse }));
  });
  await toolbar.getByRole("button", { name: "导入 Skill", exact: true }).waitFor();
  await page.waitForFunction((count) => window.hostMessages.filter((message) =>
    message.action === "getCliSkillsList" && message.platform === "dsh").length > count, reloads);
  await page.locator(".config-editor-dsh").getByRole("button", { name: "Skills", exact: true }).click();
  await dsh.getByText("zip-skill", { exact: true }).waitFor();

  const copiedTo = await openSkillsCard(page, "zcode", "ZCode");
  await copiedTo.getByText("dsh-skill", { exact: true }).waitFor();
  assert.equal(await copiedTo.getByText("zip-skill", { exact: true }).count(), 0);
  await copiedTo.locator(".ant-modal-close").click();
  await copiedTo.waitFor({ state: "hidden" });

  const mutations = await page.evaluate(() => window.hostMessages.filter((message) =>
    ["copyCliSkill", "deleteCliSkill", "pickAndInstallLocalSkillZip"].includes(message.action))
    .map(({ requestId, type, ...request }) => request));
  assert.deepEqual(mutations, [
    { action: "copyCliSkill", platform: "dsh", name: "dsh-skill", targetPlatform: "zcode" },
    { action: "deleteCliSkill", platform: "dsh", name: "dsh-skill" },
    { action: "pickAndInstallLocalSkillZip" },
  ]);
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  let fixtureHtml;
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, "http://fixture.test").pathname);
    if (pathname === "/fixture") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(fixtureHtml);
      return;
    }
    if (pathname === "/favicon.ico") { response.writeHead(204); response.end(); return; }
    // A network worker has its own CSP. Monaco's default blob worker inherits the
    // synthetic page's nonce-only script policy, which cannot authorize importScripts.
    // Use Monaco's supported worker URL port; execute the real bundled worker code.
    if (pathname === "/fixture-worker.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end('self.MonacoEnvironment = { baseUrl: "/media/config/monaco-editor/0.52.2/min/" }; importScripts("/media/config/monaco-editor/0.52.2/min/vs/base/worker/workerMain.js");');
      return;
    }
    const asset = path.resolve(root, `.${pathname}`);
    if (!asset.startsWith(path.join(root, "media") + path.sep) || !fs.existsSync(asset) || !fs.statSync(asset).isFile()) {
      response.writeHead(404); response.end("fixture resource missing"); return;
    }
    response.writeHead(200, { "content-type": mime[path.extname(asset)] || "application/octet-stream" });
    response.end(fs.readFileSync(asset));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try { browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH }); }
  catch (error) { await new Promise((resolve) => server.close(resolve)); throw error; }
  const results = [];
  const errors = [];
  let activePage;
  try {
    for (const [mode, width] of [["window", 1280], ["native-modal", 320]]) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, reducedMotion: "reduce" });
      page.setDefaultTimeout(12_000);
      activePage = page;
      const label = `${mode}-${width}`;
      page.on("pageerror", (error) => errors.push(`${label}: ${error.stack || error.message}`));
      page.on("console", (message) => { if (message.type() === "error") errors.push(`${label}: ${message.text()}`); });
      page.on("requestfailed", (request) => errors.push(`${label}: ${request.url()} ${request.failure()?.errorText}`));
      page.on("response", (response) => { if (response.status() >= 400) errors.push(`${label}: HTTP ${response.status()} ${response.url()}`); });
      const html = getConfigViewHtml({
        cspSource: origin,
        asWebviewUri: (uri) => ({ toString: () => `${origin}/${path.relative(root, uri.fsPath).split(path.sep).join("/")}` }),
      }, { fsPath: root }, mode);
      fixtureHtml = html.replace('<html lang="zh-CN">', `<html lang="zh-CN" style="${themeStyle}">`);
      await page.addInitScript((profiles) => {
        window.MonacoEnvironment = { getWorkerUrl: () => "/fixture-worker.js" };
        window.hostMessages = [];
        window.heldResponses = [];
        window.holdCurrent = false;
        window.holdDshSkills = false;
        window.heldSkillResponses = [];
        const skills = Object.fromEntries(["dsh", "zcode"].map((cli) => [
          cli, [{ name: `${cli}-skill`, path: `/fixture/${cli}/skills/${cli}-skill` }],
        ]));
        const skillSnapshot = (cli) => ({
          directory: `/fixture/${cli}/skills`,
          displayDirectory: `~/.${cli}/skills`,
          skills: skills[cli] ?? [],
        });
        window.acquireVsCodeApi = () => ({ postMessage(message) {
          window.hostMessages.push(message);
          const send = (data) => window.dispatchEvent(new MessageEvent("message", { data }));
          if (message.type === "config:ready") {
            queueMicrotask(() => send({ type: "config:navigate", target: { cli: "codex", configId: "codex-fixture" } }));
            return;
          }
          if (message.type !== "config:request") return;
          let data;
          let error;
          switch (message.action) {
            case "getList": data = profiles.filter((profile) => profile.platform === message.platform); break;
            case "getOrder": data = { [message.platform]: profiles.filter((profile) => profile.platform === message.platform).map((profile) => profile.id) }; break;
            case "getCurrent": data = { activeConfigId: `${message.platform}-fixture`, content: "{}" }; break;
            case "initDefault": data = null; break;
            case "getCliEnabled": data = {}; break;
            case "getById": data = profiles.find((profile) => profile.id === message.id); break;
            case "save": data = message.config; break;
            case "backup": error = "模拟备份失败"; break;
            case "getCliSkillsList": data = skillSnapshot(message.platform); break;
            case "openCliSkillsDirectory": data = skillSnapshot(message.platform).directory; break;
            case "copyCliSkill": {
              const skill = skills[message.platform].find((item) => item.name === message.name);
              if (skill) skills[message.targetPlatform].push(skill);
              data = skillSnapshot(message.platform);
              break;
            }
            case "deleteCliSkill": {
              skills[message.platform] = skills[message.platform].filter((item) => item.name !== message.name);
              data = skillSnapshot(message.platform);
              break;
            }
            case "searchLobehubSkills": data = { items: [], currentPage: 1, totalPages: 0 }; break;
            case "pickAndInstallLocalSkillZip": {
              skills.dsh.push({ name: "zip-skill" });
              data = { targets: [{ platform: "dsh", name: "zip-skill", status: "installed" }] };
              break;
            }
            default: error = `未准备的宿主动作：${message.action}`;
          }
          const response = { type: "config:response", requestId: message.requestId, success: !error, data, error };
          if (message.action === "pickAndInstallLocalSkillZip") window.heldZipResponse = response;
          else if (window.holdCurrent && message.action === "getCurrent") window.heldResponses.push(response);
          else if (window.holdDshSkills && message.action === "getCliSkillsList" && message.platform === "dsh") {
            window.heldSkillResponses.push(response);
          } else queueMicrotask(() => send(response));
        } });
      }, fixture);
      await page.goto(`${origin}/fixture`);
      await page.waitForFunction(() => window.hostMessages.some((message) => message.type === "config:ready"));
      await page.locator(".config-app-content").getByText("编辑配置: Codex 桥接配置", { exact: true }).waitFor();
      await page.waitForLoadState("networkidle");
      assert.equal(await page.locator(".config-app-sidebar-open").count(), 0, "navigation closes mobile directory");
      assert.ok((await page.evaluate(() => window.hostMessages)).some((message) => message.type === "config:request" && message.action === "getList"));

      await checkToolbars(page);
      await checkSkillsCards(page, label);

      const requests = await page.evaluate(async (profile) => {
        const api = window.electronAPI.config;
        window.holdCurrent = true;
        const first = api.getCurrent("claude");
        const second = api.getCurrent("codex");
        const held = window.heldResponses.splice(0);
        for (const data of [...held].reverse()) window.dispatchEvent(new MessageEvent("message", { data }));
        const current = await Promise.all([first, second]);
        window.holdCurrent = false;
        const saved = await api.save(profile);
        let failure;
        try { await api.backup("codex"); } catch (error) { failure = error.message; }
        const navigation = new Promise((resolve) => window.addEventListener("sinitek-config-navigation", (event) => resolve(event.detail), { once: true }));
        window.dispatchEvent(new MessageEvent("message", { data: { type: "config:navigate", target: { cli: "claude", configId: "claude-fixture" } } }));
        return { current, saved, failure, target: await navigation, messages: window.hostMessages };
      }, fixture[1]);
      assert.deepEqual(requests.current, [{ activeConfigId: "claude-fixture", content: "{}" }, { activeConfigId: "codex-fixture", content: "{}" }]);
      assert.deepEqual(requests.saved, fixture[1]);
      assert.equal(requests.failure, "模拟备份失败");
      assert.deepEqual(requests.target, { cli: "claude", configId: "claude-fixture" });
      const save = requests.messages.find((message) => message.type === "config:request" && message.action === "save");
      assert.deepEqual(save.config, fixture[1]);
      await page.locator(".config-app-content").getByText("编辑配置: Claude 桥接配置", { exact: true }).waitFor();
      await page.waitForLoadState("networkidle");
      if (mode === "window") await page.getByRole("button", { name: "关闭配置弹窗", exact: true }).click();
      else {
        assert.equal(await page.getByRole("button", { name: "关闭配置弹窗", exact: true }).isVisible(), false);
        await page.evaluate(() => window.sinitekConfigBridge.close());
      }
      assert.equal(await page.evaluate(() => window.hostMessages.at(-1).type), "config:close");
      await page.screenshot({ path: path.join(output, `${label}.png`), fullPage: true });
      results.push({ mode, width, requests: await page.evaluate(() => window.hostMessages.filter((message) => message.type === "config:request").length),
        checks: ["real resources and ready", "host navigation selects exact profile", "mobile directory closes", "separate config and Skills toolbars", "concurrent reversed responses", "save payload", "failed response", "navigation event", "DSH/ZCode Skills buttons and lists", "late response after card switch", "open directory, copy, delete and ZIP refresh", "window/native close contract"] });
      await page.close();
      activePage = undefined;
    }
    assert.deepEqual(errors, []);
  } catch (error) {
    errors.push(error.stack || String(error));
    if (activePage) await activePage.screenshot({ path: path.join(output, "failure.png"), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
    fs.writeFileSync(path.join(output, "result.json"), JSON.stringify({ results, errors }, null, 2));
  }
  console.log(JSON.stringify({ results, errors, output }, null, 2));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
