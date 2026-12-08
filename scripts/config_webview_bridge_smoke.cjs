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

const fixture = [
  { id: "claude-fixture", name: "Claude 桥接配置", platform: "claude", content: "{}", mcpContent: "{}", createdAt: 1, updatedAt: 1 },
  { id: "codex-fixture", name: "Codex 桥接配置", platform: "codex", configContent: 'model = "fixture"\n', authContent: "{}", createdAt: 1, updatedAt: 1 },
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
      activePage = page;
      const label = `${mode}-${width}`;
      page.on("pageerror", (error) => errors.push(`${label}: ${error.message}`));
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
            default: error = `未准备的宿主动作：${message.action}`;
          }
          const response = { type: "config:response", requestId: message.requestId, success: !error, data, error };
          if (window.holdCurrent && message.action === "getCurrent") window.heldResponses.push(response);
          else queueMicrotask(() => send(response));
        } });
      }, fixture);
      await page.goto(`${origin}/fixture`);
      await page.waitForFunction(() => window.hostMessages.some((message) => message.type === "config:ready"));
      await page.locator(".config-app-content").getByText("编辑配置: Codex 桥接配置", { exact: true }).waitFor();
      await page.waitForLoadState("networkidle");
      assert.equal(await page.locator(".config-app-sidebar-open").count(), 0, "navigation closes mobile directory");
      assert.ok((await page.evaluate(() => window.hostMessages)).some((message) => message.type === "config:request" && message.action === "getList"));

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
      results.push({ mode, width, requests: requests.messages.filter((message) => message.type === "config:request").length,
        checks: ["real resources and ready", "host navigation selects exact profile", "mobile directory closes", "concurrent reversed responses", "save payload", "failed response", "navigation event", "window/native close contract"] });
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
