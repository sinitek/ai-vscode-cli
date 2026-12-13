import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test = require("node:test");
import { setTimeout as delay } from "node:timers/promises";
import * as vm from "node:vm";

import { installVscodeMock } from "../vscodeMock";
import { parseGrokConfigModels, type GrokConfigModels } from "../../cli/grokConfigModels";
import type {
  ConfigCloseMessage,
  ConfigRequestMessage,
} from "../../webview/configProtocol";

installVscodeMock();

const repoRoot = process.cwd();

test("importable configuration examples leave optional reasoning levels to the native CLI", () => {
  const source = readProjectFile("media/config/assets/config-app-ui.js");
  const examples = extractBetween(source, "const ps =", "const Nk =");
  const claude = extractBetween(examples, "claude: {", "codex: {");
  const codex = extractBetween(examples, "codex: {", "opencode: {");
  const grok = extractBetween(examples, "grok: {", "dsh: {");
  assert.doesNotMatch(claude, /"effortLevel"\s*:/);
  assert.doesNotMatch(codex, /^\s*model_reasoning_effort\s*=/m);
  assert.doesNotMatch(grok, /^\s*default_reasoning_effort\s*=/m);
  assert.match(codex, /^model_reasoning_summary\s*=/m);
  assert.match(grok, /^reasoning_summary\s*=/m);
});

type AnyRecord = Record<string, any>;
type MessageHandler = (message: unknown) => void;

function readProjectFile(relativePath: string): string {
  // Normalize checkout line endings for structural source extraction only.
  return fs.readFileSync(path.join(repoRoot, ...relativePath.split("/")), "utf8").replace(/\r\n/g, "\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function toPlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function extractBetween(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(start, -1, `missing section start: ${startMarker}`);
  assert.notEqual(end, -1, `missing section end: ${endMarker}`);
  return source.slice(start, end);
}

function findAsset(extension: string): string {
  const assetsDir = path.join(repoRoot, "media", "config", "assets");
  const match = fs
    .readdirSync(assetsDir)
    .find((file) => file.startsWith("index-") && file.endsWith(extension));
  assert.ok(match, `missing config asset ${extension}`);
  return match;
}

function createConfigWebview() {
  const uris: string[] = [];
  return {
    uris,
    webview: {
      cspSource: "vscode-resource://sinitek-test",
      asWebviewUri(uri: { fsPath: string }) {
        const normalized = uri.fsPath.split(path.sep).join("/");
        const value = `webview-test://${normalized}`;
        uris.push(value);
        return { toString: () => value };
      },
    },
  };
}

function renderConfigHtml(hostMode?: "native-modal" | "window"): { html: string; uris: string[] } {
  const { getConfigViewHtml } = require("../../webview/configView") as typeof import("../../webview/configView");
  const harness = createConfigWebview();
  const html = getConfigViewHtml(
    harness.webview as any,
    { fsPath: repoRoot } as any,
    hostMode,
  );
  return { html, uris: harness.uris };
}

/** Executes the actual inline HTML script; external app scripts stay inert in this VM. */
function loadHtmlBridge(html = renderConfigHtml().html) {
  const messages: AnyRecord[] = [];
  const listeners: Array<(event: { data: unknown }) => void> = [];
  const events: AnyRecord[] = [];
  const window: AnyRecord = {
    addEventListener: (type: string, listener: (event: { data: unknown }) => void) => {
      if (type === "message") listeners.push(listener);
    },
    dispatchEvent: (event: AnyRecord) => { events.push(event); },
  };
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
  assert.ok(script, "generated HTML must contain its inline runtime");
  vm.runInNewContext(script[1], {
    window,
    acquireVsCodeApi: () => ({ postMessage: (message: AnyRecord) => messages.push(message) }),
    history: { replaceState: () => undefined },
    document: { body: { appendChild: () => undefined }, querySelectorAll: () => [], createElement: () => ({}) },
    MutationObserver: class { observe() {} },
    CustomEvent: class { constructor(public type: string, public detail: AnyRecord) { Object.assign(this, detail); } },
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
  });
  return {
    api: window.electronAPI.config as ReturnType<typeof import("../../webview/configWebviewBridge").createConfigWebviewBridge>["config"],
    controls: window.sinitekConfigBridge as ReturnType<typeof import("../../webview/configWebviewBridge").createConfigWebviewBridge>["bridge"],
    messages, events,
    skillTargets: toPlain(window.sinitekGlobalSkillTargets) as Array<{ id: string; label: string }>,
    receive: (data: unknown) => listeners.forEach((listener) => listener({ data })),
  };
}

function extractConfigActions(): string[] {
  const { CONFIG_ACTIONS } = require("../../webview/configProtocol") as typeof import("../../webview/configProtocol");
  return [...CONFIG_ACTIONS];
}

function loadStoreUtilities(): { utils: AnyRecord; storage: Map<string, string> } {
  const source = readProjectFile("media/config/assets/config-app-store.js");
  const utilitySource = extractBetween(source, "const CONFIG_STORAGE_KEYS =", "// Config store").replace(/,\s*$/, ";");
  const storage = new Map<string, string>();
  const sandbox: AnyRecord = {
    console: { error: () => undefined },
    localStorage: {
      getItem: (key: string) => (storage.has(key) ? storage.get(key) ?? null : null),
      setItem: (key: string, value: string) => storage.set(key, String(value)),
      removeItem: (key: string) => storage.delete(key),
    },
  };
  vm.runInNewContext(
    `${utilitySource}
globalThis.__store = {
  CONFIG_STORAGE_KEYS,
  storeJson,
  readJson,
  createCopyName,
  resolveSameCliCopyName,
  createEmptyOrder,
  loadStoredOrder,
  mergeOrderWithConfigs,
  appendOrderForConfigs,
};`,
    sandbox,
  );
  return { utils: sandbox.__store, storage };
}

function loadApiUtilities(windowValue: AnyRecord, fetchImpl: (url: string, init?: AnyRecord) => Promise<AnyRecord>) {
  const source = readProjectFile("media/config/assets/config-app-api.js");
  const sandbox: AnyRecord = {
    console: { error: () => undefined },
    fetch: fetchImpl,
    window: windowValue,
  };
  vm.runInNewContext(
    `${source}
globalThis.__api = {
  detectConfigApiMode,
  configApiMode,
  configApi,
  httpConfigApi,
  requestConfigApi,
  fetchConfigList,
  fetchCliSkillsList,
};`,
    sandbox,
  );
  return sandbox.__api as AnyRecord;
}

function loadVisualEditorUtils(startMarker: string, endMarker: string, globalName: string): AnyRecord {
  const source = readProjectFile("media/config/assets/config-app-ui.js");
  const visualSource = extractBetween(source, startMarker, endMarker);
  const sandbox: AnyRecord = {};
  vm.runInNewContext(
    `${visualSource}
globalThis.__utils = ${globalName};`,
    sandbox,
  );
  return sandbox.__utils as AnyRecord;
}

function loadConfigVscodeTheme(themeVariables: Record<string, string>): AnyRecord {
  const source = readProjectFile("media/config/assets/config-app-ui.js");
  const themeSource = extractBetween(source, "const readConfigVscodeColor =", "// App root");
  const sandbox: AnyRecord = {
    document: { documentElement: {} },
    window: {
      getComputedStyle: () => ({
        getPropertyValue: (name: string) => themeVariables[name] || "",
      }),
    },
    ZB: {
      algorithm: "existing-algorithm",
      token: { padding: 16, colorPrimary: "legacy-primary" },
      components: {
        Button: { fontWeight: 500, defaultBg: "legacy-button-background" },
        List: { itemPaddingLG: "12px 16px" },
      },
    },
  };
  vm.runInNewContext(
    `${themeSource}
globalThis.__theme = createConfigVscodeTheme();`,
    sandbox,
  );
  return sandbox.__theme as AnyRecord;
}

type PanelHarness = {
  createCalls: unknown[][];
  commandCalls: unknown[][];
  externalUrls: string[];
  messageHandler?: MessageHandler;
  disposeHandler?: () => void;
  windowCommandError?: Error;
  nativeCommandError?: Error;
  nativeOpenHook?: () => Promise<void>;
  skipNativeResolve?: boolean;
  supportedCommands: string[];
  modalMode?: string;
  registrationCalls: unknown[][];
  registeredProvider?: AnyRecord;
  registrationDisposeCount: number;
  disposeCount: number;
  panel: {
    title: string;
    viewColumn?: number;
    webview: {
      options?: unknown;
      html: string;
      cspSource: string;
      postedMessages: unknown[];
      asWebviewUri: (uri: { fsPath: string }) => { toString: () => string };
      onDidReceiveMessage: (handler: MessageHandler) => { dispose: () => void };
      postMessage: (message: unknown) => Promise<boolean>;
    };
    reveal: (column: unknown, preserveFocus?: boolean) => void;
    onDidDispose: (handler: () => void) => { dispose: () => void };
    dispose: () => void;
  };
  revealCount: number;
};

function installConfigPanelHarness(): PanelHarness {
  const vscode = require("vscode") as AnyRecord;
  const harness: PanelHarness = {
    createCalls: [],
    commandCalls: [],
    externalUrls: [],
    supportedCommands: ["workbench.action.closeModalEditor"],
    registrationCalls: [],
    registrationDisposeCount: 0,
    disposeCount: 0,
    revealCount: 0,
    panel: {
      title: "",
      webview: {
        html: "",
        cspSource: "vscode-resource://sinitek-panel-test",
        postedMessages: [],
        asWebviewUri(uri: { fsPath: string }) {
          const normalized = uri.fsPath.split(path.sep).join("/");
          return { toString: () => `webview-panel-test://${normalized}` };
        },
        onDidReceiveMessage(handler: MessageHandler) {
          harness.messageHandler = handler;
          return { dispose: () => undefined };
        },
        async postMessage(message: unknown) {
          harness.panel.webview.postedMessages.push(message);
          return true;
        },
      },
      reveal(column: unknown, preserveFocus?: boolean) {
        harness.revealCount += 1;
        harness.commandCalls.push(["reveal", column, preserveFocus]);
      },
      onDidDispose(handler: () => void) {
        harness.disposeHandler = handler;
        return { dispose: () => undefined };
      },
      dispose() {
        harness.disposeCount += 1;
        harness.disposeHandler?.();
      },
    },
  };

  vscode.window.createWebviewPanel = (...args: unknown[]) => {
    harness.createCalls.push(args);
    return harness.panel;
  };
  vscode.window.registerCustomEditorProvider = (...args: unknown[]) => {
    harness.registrationCalls.push(args);
    harness.registeredProvider = args[1] as AnyRecord;
    return { dispose: () => { harness.registrationDisposeCount += 1; } };
  };
  vscode.commands.getCommands = async () => harness.supportedCommands;
  vscode.commands.executeCommand = async (...args: unknown[]) => {
    harness.commandCalls.push(args);
    if (args[0] === "workbench.action.moveEditorToNewWindow" && harness.windowCommandError) {
      throw harness.windowCommandError;
    }
    if (args[0] === "_workbench.openWith") {
      await harness.nativeOpenHook?.();
      if (harness.nativeCommandError) {
        throw harness.nativeCommandError;
      }
      if (!harness.skipNativeResolve && !harness.messageHandler) {
        const document = harness.registeredProvider?.openCustomDocument(args[1]);
        harness.registeredProvider?.resolveCustomEditor(document, harness.panel);
      }
    }
    return undefined;
  };
  vscode.workspace.getConfiguration = () => ({
    get: (key: string, fallback?: unknown) => key === "useModal" ? harness.modalMode : fallback,
    inspect: () => ({}),
  });
  vscode.env.openExternal = async (uri: { toString?: () => string }) => {
    harness.externalUrls.push(uri.toString ? uri.toString() : String(uri));
    return true;
  };
  vscode.workspace.workspaceFolders = [
    { uri: { fsPath: "/workspace/project-a" } },
    { uri: { fsPath: "   " } },
  ];

  return harness;
}

async function dispatchPanelMessage(harness: PanelHarness, message: unknown): Promise<AnyRecord> {
  assert.ok(harness.messageHandler, "webview message handler should be registered");
  harness.messageHandler(message);
  await delay(0);
  await delay(0);
  const messages = harness.panel.webview.postedMessages;
  return messages[messages.length - 1] as AnyRecord;
}

function requireFresh<T>(modulePath: string): T {
  const resolved = require.resolve(modulePath);
  delete require.cache[resolved];
  return require(modulePath) as T;
}

test("config view HTML wires assets, CSP, bridge globals, and startup sequencing", () => {
  const cssAsset = findAsset(".css");
  const jsAsset = findAsset(".js");
  const { html, uris } = renderConfigHtml();
  const nonceMatch = html.match(/script-src 'nonce-([A-Za-z0-9]{32})'/);
  assert.ok(nonceMatch, "CSP should include a 32 character script nonce");
  const nonce = nonceMatch[1];

  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<html lang="zh-CN">/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /img-src vscode-resource:\/\/sinitek-test https: data:/);
  assert.match(html, /worker-src vscode-resource:\/\/sinitek-test blob:/);
  assert.match(html, new RegExp(`<link rel="stylesheet" href="webview-test://.*/${escapeRegExp(cssAsset)}" />`));
  assert.match(html, /<style nonce="[A-Za-z0-9]{32}">[\s\S]*--clay-canvas: var\(--vscode-editor-background\)/);
  assert.match(html, /--clay-shadow: none/);
  assert.match(html, /--font-family: var\(--vscode-font-family/);
  assert.match(html, /\.config-app-workspace\s*\{[\s\S]*height:\s*calc\(100vh - 72px\) !important/);
  assert.match(html, /\.config-editor-shell > \.ant-card > \.ant-card-body[\s\S]*overflow:\s*auto !important/);
  assert.match(html, /\.skills-manager-modal \.ant-modal\s*\{[\s\S]*width:\s*min\(1180px,\s*calc\(100vw - 24px\)\) !important/);
  assert.match(html, /\.skills-manager-content > div:last-child[\s\S]*max-height:\s*none !important/);
  assert.match(html, new RegExp(`loadScript\\("webview-test://.*/${escapeRegExp(jsAsset)}"\\)`));
    assert.match(html, /config-app-ui\.js\?v=/);
    assert.match(html, /config-source-editor\.css/);
    assert.match(html, /monaco-editor\/0\.52\.2\/min\/vs";/);
    assert.match(html, /monacoVs \+ "\/loader\.js"/);
    assert.match(html, /monaco-editor\/0\.52\.2\/min\/vs\/editor\/editor\.main\.css/);
    assert.match(html, /preferScriptTags: true/);
    assert.doesNotMatch(html, /codemirror/);
  assert.match(html, /const configBase = "webview-test:\/\/.*\/media\/config";/);
  assert.match(html, /const downloadsDir = ".*Downloads";/);
  assert.match(html, /history\.replaceState\(null, "", configBase \+ "\/index\.html"\)/);
  const browser = loadHtmlBridge(html);
  assert.equal(typeof browser.controls.ready, "function");
  assert.equal(typeof browser.api.getList, "function");
  assert.match(html, /syncActiveConfigIds\(\)\.finally\(\(\) => \{/);

  const nonceAttributes = Array.from(html.matchAll(/nonce="([^"]+)"/g), (match) => match[1]);
  assert.ok(nonceAttributes.length >= 1, "inline script should carry the CSP nonce");
  assert.ok(nonceAttributes.every((value) => value === nonce));
  for (const expected of [
    cssAsset,
    jsAsset,
    "config-app-api.js",
    "config-app-store.js",
    "config-app-ui.js",
    "config-source-editor.css",
    "monaco-editor/0.52.2/min/vs",
    "monaco-editor/0.52.2/min/vs/editor/editor.main.css",
    "media/config",
  ]) {
    assert.ok(uris.some((uri) => uri.includes(expected)), `webview URI should include ${expected}`);
  }
});

test("config page copies the one-click install command for every CLI", () => {
  const { CLI_LIST } = require("../../cli/types") as typeof import("../../cli/types");
  const { getCliInstallCommand } = require("../../cli/installer") as typeof import("../../cli/installer");
  const { html } = renderConfigHtml();
  const match = html.match(/window\.sinitekCliInstallCommands = (\{.*?\});/);
  assert.ok(match, "config view should inject one-click install commands");
  const commands = JSON.parse(match[1]) as Record<string, string>;
  for (const cli of CLI_LIST) {
    assert.equal(commands[cli], getCliInstallCommand(cli));
    assert.ok(commands[cli].trim(), cli + " install command should be copyable");
  }
  const ui = readProjectFile("media/config/assets/config-app-ui.js");
  assert.match(ui, /function cliInstallCommand\(platform\)/);
  assert.match(ui, /window\.sinitekCliInstallCommands/);
  assert.match(ui, /T = cliInstallCommand\(k\)/);
  assert.match(ui, /onClick: \(\) => R\(T, "安装命令"\)/);
  assert.doesNotMatch(ui, /DEFAULT_INSTALL_COMMANDS/);
  assert.doesNotMatch(ui, /terminal\.sendText|一键安装/);
  assert.doesNotMatch(ui, /CodeMirror/);
  assert.match(ui, /monaco\.editor\.create/);
  assert.match(ui, /setMonarchTokensProvider\(CONFIG_JSON_LANGUAGE/);
  assert.match(ui, /setMonarchTokensProvider\(CONFIG_TOML_LANGUAGE/);
  const editorCss = readProjectFile("media/config/assets/config-source-editor.css");
  assert.match(editorCss, /\.monaco-editor textarea\.inputarea:not\(\.ime-input\)/);
  assert.match(editorCss, /\.monaco-editor textarea\.inputarea\.ime-input/);
});

test("config view reports missing hashed and app assets without touching user data", () => {
  const { getConfigViewHtml } = require("../../webview/configView") as typeof import("../../webview/configView");
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-config-view-"));
  const assetsDir = path.join(tempRoot, "media", "config", "assets");
  fs.mkdirSync(assetsDir, { recursive: true });
  const harness = createConfigWebview();

  fs.writeFileSync(path.join(assetsDir, "index-test.js"), "console.log('test');", "utf8");
  assert.throws(
    () => getConfigViewHtml(harness.webview as any, { fsPath: tempRoot } as any),
    /Missing config manager asset: \.css/,
  );

  fs.writeFileSync(path.join(assetsDir, "index-test.css"), "body{}", "utf8");
  fs.writeFileSync(path.join(assetsDir, "config-app-api.js"), "", "utf8");
  fs.writeFileSync(path.join(assetsDir, "config-app-store.js"), "", "utf8");
  assert.throws(
    () => getConfigViewHtml(harness.webview as any, { fsPath: tempRoot } as any),
    /Missing config manager asset: config-app-ui\.js/,
  );

  fs.writeFileSync(path.join(assetsDir, "config-app-ui.js"), "", "utf8");
  fs.writeFileSync(path.join(assetsDir, "config-source-editor.css"), "", "utf8");
  assert.throws(
    () => getConfigViewHtml(harness.webview as any, { fsPath: tempRoot } as any),
    /Missing Monaco asset: loader\.js/,
  );
  const monacoDir = path.join(tempRoot, "media", "config", "monaco-editor", "0.52.2", "min", "vs");
  fs.mkdirSync(path.join(monacoDir, "editor"), { recursive: true });
  fs.writeFileSync(path.join(monacoDir, "loader.js"), "", "utf8");
  assert.throws(
    () => getConfigViewHtml(harness.webview as any, { fsPath: tempRoot } as any),
    /Missing Monaco asset: editor\/editor\.main\.js/,
  );
  fs.writeFileSync(path.join(monacoDir, "editor", "editor.main.js"), "", "utf8");
  assert.throws(
    () => getConfigViewHtml(harness.webview as any, { fsPath: tempRoot } as any),
    /Missing Monaco asset: editor\/editor\.main\.css/,
  );

  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test("main webview content and provider cover success, cache, message, and fallback paths", () => {
  const fsModule = require("fs") as typeof fs;
  const logger = require("../../logger") as AnyRecord;
  const originalReadFileSync = fsModule.readFileSync;
  const originalLogError = logger.logError;
  const viewContentPath = "../../webview/viewContent";
  const viewProviderPath = "../../webview/viewProvider";

  try {
    let viewContent = requireFresh<typeof import("../../webview/viewContent")>(viewContentPath);
    const firstHtml = viewContent.getWebviewHtml({ cspSource: "vscode-resource://main-panel" });
    assert.match(firstHtml, /携宁 CLI 助手/);
    assert.match(firstHtml, /const CLI_NAMES = \[/);
    const cachedHtml = viewContent.getWebviewHtml({ cspSource: "vscode-resource://main-panel" });
    assert.match(cachedHtml, /携宁 CLI 助手/);

    logger.logError = async () => undefined;
    fsModule.readFileSync = ((target: fs.PathOrFileDescriptor, ...args: any[]) => {
      if (String(target).includes("marked.min.js") || String(target).includes("json-formatter.umd.js")) {
        throw new Error("vendor script missing by test");
      }
      return (originalReadFileSync as any)(target, ...args);
    }) as typeof fs.readFileSync;
    viewContent = requireFresh<typeof import("../../webview/viewContent")>(viewContentPath);
    const noMarkedHtml = viewContent.getWebviewHtml({ cspSource: "vscode-resource://main-panel" });
    assert.match(noMarkedHtml, /携宁 CLI 助手/);

    fsModule.readFileSync = originalReadFileSync;
    logger.logError = originalLogError;
    viewContent = requireFresh<typeof import("../../webview/viewContent")>(viewContentPath);
    const { CliBridgeViewProvider } = requireFresh<typeof import("../../webview/viewProvider")>(viewProviderPath);
    const messages: unknown[] = [];
    const posted: unknown[] = [];
    const view: AnyRecord = {
      onDidDispose: () => ({ dispose: () => undefined }),
      webview: {
        cspSource: "vscode-resource://provider",
        options: undefined,
        html: "",
        onDidReceiveMessage(handler: MessageHandler) {
          view.messageHandler = handler;
          return { dispose: () => undefined };
        },
        postMessage(message: unknown) {
          posted.push(message);
          return Promise.resolve(true);
        },
      },
      show(preserveFocus: boolean) {
        view.showArgument = preserveFocus;
      },
    };
    const provider = new CliBridgeViewProvider({ fsPath: repoRoot } as any, {
      onMessage: (message) => messages.push(message),
    });
    provider.postState({ currentCli: "codex" } as any);
    provider.postMessage({ type: "before-resolve" });
    provider.reload();
    provider.reveal();
    provider.resolveWebviewView(view as any);
    assert.equal(view.webview.options.enableScripts, true);
    assert.equal(view.webview.options.localResourceRoots[0].fsPath, repoRoot);
    assert.match(view.webview.html, /携宁 CLI 助手/);
    view.messageHandler({ type: "sendPrompt", prompt: "hello" });
    assert.deepEqual(messages, [{ type: "sendPrompt", prompt: "hello" }]);
    provider.postState({ currentCli: "codex" } as any);
    provider.postMessage({ type: "custom" });
    provider.reveal();
    assert.deepEqual(posted, [
      { type: "state", payload: { currentCli: "codex" } },
      { type: "custom" },
    ]);
    assert.equal(view.showArgument, true);

    viewContent.getWebviewHtml = () => {
      throw new Error("<broken & \"quoted\" 'panel'>");
    };
    provider.reload();
    assert.match(view.webview.html, /&lt;broken &amp; &quot;quoted&quot; &#39;panel&#39;&gt;/);
    const errorFallbackView: AnyRecord = {
      onDidDispose: () => ({ dispose: () => undefined }),
      webview: { ...view.webview, html: "" },
      show: () => undefined,
    };
    const errorFallbackProvider = new CliBridgeViewProvider({ fsPath: repoRoot } as any, {
      onMessage: () => undefined,
    });
    errorFallbackProvider.resolveWebviewView(errorFallbackView as any);
    assert.match(errorFallbackView.webview.html, /&lt;broken &amp; &quot;quoted&quot; &#39;panel&#39;&gt;/);

    viewContent.getWebviewHtml = () => {
      throw "string render failure";
    };
    provider.reload();
    assert.match(view.webview.html, /string render failure/);
    const fallbackView: AnyRecord = {
      onDidDispose: () => ({ dispose: () => undefined }),
      webview: { ...view.webview, html: "" },
      show: () => undefined,
    };
    const fallbackProvider = new CliBridgeViewProvider({ fsPath: repoRoot } as any, {
      onMessage: () => undefined,
    });
    fallbackProvider.resolveWebviewView(fallbackView as any);
    assert.match(fallbackView.webview.html, /string render failure/);
  } finally {
    fsModule.readFileSync = originalReadFileSync;
    logger.logError = originalLogError;
    delete require.cache[require.resolve(viewContentPath)];
    delete require.cache[require.resolve(viewProviderPath)];
  }
});

test("config HTML installs the actual bridge, correlates responses and forwards navigation", async () => {
  const { html } = renderConfigHtml();
  const browser = loadHtmlBridge(html);
  const actions = extractConfigActions();
  assert.deepEqual(new Set(Object.keys(browser.api).map((method) => method === "installLocalSkillZip" ? "pickAndInstallLocalSkillZip" : method)), new Set(actions));
  browser.controls.ready();
  browser.controls.openPath("/workspace/配置.json");
  browser.controls.openExternal("https://example.test");
  browser.controls.close();
  assert.deepEqual(toPlain(browser.messages.slice(-4)), [
    { type: "config:ready" }, { type: "config:openPath", path: "/workspace/配置.json" },
    { type: "config:openExternal", url: "https://example.test" }, { type: "config:close" },
  ]);
  const pending = browser.api.getById("opencode", "profile");
  const request = browser.messages[browser.messages.length - 1];
  assert.deepEqual({ ...toPlain(request), requestId: "id" }, { type: "config:request", requestId: "id", action: "getById", platform: "opencode", id: "profile" });
  browser.receive({ type: "config:response", requestId: request.requestId, success: true, data: { id: "profile", geminiSkills: [] } });
  assert.deepEqual(toPlain(await pending), { id: "profile", platform: "opencode", geminiSkills: [], openCodeSkills: [] });
  const rejected = browser.api.backup("codex");
  browser.receive({ type: "config:response", requestId: browser.messages[browser.messages.length - 1].requestId, success: false, error: "备份失败" });
  await assert.rejects(rejected, { message: "备份失败" });
  browser.receive({ type: "config:navigate", target: { cli: "codex", configId: "profile" } });
  assert.deepEqual(toPlain(browser.events), [{ type: "sinitek-config-navigation", detail: { cli: "codex", configId: "profile" } }]);

  const { CLI_LIST } = require("../../cli/types") as typeof import("../../cli/types");
  assert.ok(html.includes(`const platforms = ${JSON.stringify(CLI_LIST)};`));
  assert.match(html, /event: "syncActive:empty"/);
  assert.match(html, /event: "syncActive:error"/);
  assert.match(html, /localStorage\.removeItem\(ACTIVE_CONFIG_KEY_PREFIX \+ platform\)/);
});

test("config host keeps model import actions in the bridge contract", () => {
  const actions = extractConfigActions();
  assert.deepEqual(actions.slice(-3), ["getModelImportProviders", "discoverImportModels", "applyModelImport"]);
});

test("ZCode active sync uses the host identity even when a saved profile differs from runtime", async () => {
  const { html } = renderConfigHtml();
  const source = extractBetween(html, "      function matchActiveConfig(", "      function loadScript(");
  const storage = new Map<string, string>();
  const profiles = ["active", "inactive"].map((id) => ({ id, content: '{"saved":"new"}' }));
  let activeConfigId: string | null = "active";
  const requestedPlatforms: string[] = [];
  const sandbox: AnyRecord = {
    ACTIVE_CONFIG_KEY_PREFIX: "ai_cli_active_config_id_",
    postConfigDebug: () => undefined,
    getStoredActiveId: (platform: string) => JSON.parse(storage.get(`ai_cli_active_config_id_${platform}`) ?? "null"),
    localStorage: {
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    requestConfig: async ({ action, ...payload }: AnyRecord) => {
      if (action === "getList") {
        requestedPlatforms.push(payload.platform);
        return payload.platform === "zcode" ? profiles : [];
      }
      return { content: '{"runtime":"old"}', activeConfigId };
    },
  };
  vm.runInNewContext(`${source}\nglobalThis.sync = syncActiveConfigIds;`, sandbox);
  assert.equal(await sandbox.sync(), true);
  const { CLI_LIST } = require("../../cli/types") as typeof import("../../cli/types");
  assert.deepEqual(requestedPlatforms.slice().sort(), [...CLI_LIST].sort());
  assert.equal(storage.get("ai_cli_active_config_id_zcode"), '"active"');
  assert.equal(await sandbox.sync(), false);
  activeConfigId = null;
  assert.equal(await sandbox.sync(), true);
  assert.equal(storage.has("ai_cli_active_config_id_zcode"), false);
  activeConfigId = "deleted-profile";
  assert.equal(await sandbox.sync(), false);
  assert.equal(storage.has("ai_cli_active_config_id_zcode"), false);
});

test("ZCode current-config bridge includes the host active identity without changing runtime content", async () => {
  const configService = require("../../config/configService") as AnyRecord;
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const original = configService.getCurrentConfig;
  const current = { content: '{"runtime":"old"}', configContent: '{"runtime":"old"}' };
  configService.getCurrentConfig = async () => current;
  try {
    const harness = installConfigPanelHarness();
    const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any, {
      getActiveConfigId: async (platform) => {
        assert.equal(platform, "zcode");
        return "saved-profile";
      },
    });
    manager.show();
    await (manager as AnyRecord).handleRequest({ type: "config:request", requestId: "zcode-current", action: "getCurrent", platform: "zcode" });
    const response = harness.panel.webview.postedMessages.at(-1) as AnyRecord;
    assert.equal(response.success, true);
    assert.deepEqual(response.data, { ...current, activeConfigId: "saved-profile" });
    assert.equal("activeConfigId" in current, false);
  } finally {
    configService.getCurrentConfig = original;
  }
});

test("ZCode active recognition follows provider-preserving application instead of TOML lines", async () => {
  const { createZcodeExampleText, mergeZcodeProviderConfigText } = require("../../config/zcodeConfig") as typeof import("../../config/zcodeConfig");
  const { matchesActiveConfig, loadConfigStateWithDeps } = require("../../webviewCommandCoordinator") as typeof import("../../webviewCommandCoordinator");
  const profile = { id: "active", name: "ZCode", platform: "zcode" as const, content: createZcodeExampleText(), createdAt: 1, updatedAt: 1 };
  const other = JSON.parse(profile.content);
  other.config.providerConfigRules.providerRules[0].providerId = "other";
  const merged = mergeZcodeProviderConfigText(JSON.stringify(other), profile.content);
  assert.equal(merged.ok, true);
  if (!merged.ok) return;
  const document = JSON.parse(merged.content);
  const current = { content: JSON.stringify({ config: document.config, schemaVersion: document.schemaVersion }) };
  assert.equal(matchesActiveConfig("zcode", profile, current), true);
  const edited = JSON.parse(profile.content);
  edited.config.defaultModelSelection.modelId = "different-model";
  const changed = { ...profile, content: JSON.stringify(edited) };
  assert.equal(matchesActiveConfig("zcode", changed, current), false);
  assert.equal(matchesActiveConfig("zcode", { ...profile, content: "not-json" }, current), false);
  assert.equal(matchesActiveConfig("zcode", profile, { content: "not-json" }), false);
  const state = await loadConfigStateWithDeps("zcode", {
    workspaceSettings: { activeConfigIdByCli: { zcode: profile.id } },
    getConfigList: async () => [changed],
    getConfigOrder: async () => ({ zcode: [profile.id] }),
    getCurrentConfig: async () => current,
    setWorkspaceActiveConfigId: () => assert.fail("divergent active identity must be preserved"),
    setLastConfigStateLoadError: () => undefined,
    logInfo: () => undefined,
    logError: () => undefined,
    errorToMessage: String,
  } as any);
  assert.equal(state.activeConfigId, profile.id);
});

test("all CLI groups synchronize active identities from the host without guessing from saved text", async () => {
  const { CLI_LIST } = require("../../cli/types") as typeof import("../../cli/types");
  const { html } = renderConfigHtml();
  const source = extractBetween(html, "      function matchActiveConfig(", "      function loadScript(");
  const storage = new Map<string, string>();
  let hasActiveConfig = true;
  const sandbox: AnyRecord = {
    ACTIVE_CONFIG_KEY_PREFIX: "active_",
    postConfigDebug: () => undefined,
    getStoredActiveId: (platform: string) => JSON.parse(storage.get(`active_${platform}`) ?? "null"),
    localStorage: {
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    requestConfig: async ({ action, platform }: AnyRecord) => action === "getList"
      ? [{ id: `${platform}-inactive`, content: "old" }, { id: `${platform}-active`, content: "new" }]
      : { content: "old", activeConfigId: hasActiveConfig ? `${platform}-active` : null },
  };
  vm.runInNewContext(`${source}\nglobalThis.sync = syncActiveConfigIds;`, sandbox);
  assert.equal(await sandbox.sync(), true);
  for (const cli of CLI_LIST) assert.equal(storage.get(`active_${cli}`), JSON.stringify(`${cli}-active`));
  hasActiveConfig = false;
  assert.equal(await sandbox.sync(), true);
  assert.equal(storage.size, 0);
});

test("all CLI current-config responses carry the same authoritative host identity", async (context) => {
  const { CLI_LIST } = require("../../cli/types") as typeof import("../../cli/types");
  const configService = require("../../config/configService") as typeof import("../../config/configService");
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  context.mock.method(configService, "getCurrentConfig", async () => ({ content: "synthetic-runtime" }));
  const harness = installConfigPanelHarness();
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any, {
    getActiveConfigId: async (cli) => `${cli}-active`,
  });
  manager.show();
  for (const cli of [...CLI_LIST, "gemini"] as const) {
    await (manager as AnyRecord).handleRequest({ type: "config:request", requestId: cli, action: "getCurrent", platform: cli });
    const response = harness.panel.webview.postedMessages.at(-1) as AnyRecord;
    assert.equal(response.success, true);
    assert.deepEqual(response.data, { content: "synthetic-runtime", activeConfigId: `${cli === "gemini" ? "opencode" : cli}-active` });
  }
});

test("all CLI saves refresh state without a second frontend activation based on stale active profile state", async (context) => {
  const { CLI_LIST } = require("../../cli/types") as typeof import("../../cli/types");
  const configService = require("../../config/configService") as typeof import("../../config/configService");
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  context.mock.method(configService, "saveConfig", async (config: import("../../config/types").ConfigItem) => config);
  const applied: AnyRecord[] = [];
  context.mock.method(configService, "applyConfig", async (platform: string, payload: AnyRecord) => {
    applied.push({ platform, payload });
    return undefined;
  });
  let refreshes = 0;
  const harness = installConfigPanelHarness();
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any, {
    onConfigChanged: async () => { refreshes += 1; },
  });
  manager.show();
  let requestNumber = 0;
  const request = async (fields: AnyRecord) => {
    const requestId = `all-cli-save-${++requestNumber}`;
    await (manager as AnyRecord).handleRequest({ type: "config:request", requestId, ...fields });
    const response = (harness.panel.webview.postedMessages as AnyRecord[]).find((message) => message.requestId === requestId);
    assert.equal(response?.success, true);
  };
  const source = readProjectFile("media/config/assets/config-app-ui.js");
  assert.doesNotMatch(source.slice(source.indexOf("saveClaudeSettingsCard =")), /applyConfigItem\(/);
  for (const cli of CLI_LIST) {
    const before = refreshes;
    const profile = { id: `${cli}-active`, platform: cli, name: cli, content: "synthetic", createdAt: 1, updatedAt: 1 };
    await request({ action: "save", config: profile });
    assert.equal(refreshes, before + 1, cli);
    await request({ action: "save", config: { ...profile, id: `${cli}-inactive` } });
    assert.equal(refreshes, before + 2, cli);
    assert.equal(applied.length, 0, cli);
  }
  assert.equal(applied.length, 0);
});

test("all CLI config snapshots load concurrently, reuse the current seed and isolate errors", async () => {
  const { CLI_LIST } = require("../../cli/types") as typeof import("../../cli/types");
  const coordinator = require("../../webviewCommandCoordinator") as AnyRecord;
  assert.equal(typeof coordinator.loadConfigStateByCli, "function");
  const started: string[] = [];
  const errors: string[] = [];
  let release: () => void = () => undefined;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  const seeded = { configs: [], activeConfigId: "codex-seed" };
  const loading = coordinator.loadConfigStateByCli(async (cli: string) => {
    started.push(cli);
    await barrier;
    if (cli === "grok") throw new Error("synthetic invalid config");
    return { configs: [], activeConfigId: `${cli}-active` };
  }, { cli: "codex", state: seeded }, (cli: string) => errors.push(cli));
  await Promise.resolve();
  assert.deepEqual(started.slice().sort(), CLI_LIST.filter((cli) => cli !== "codex").sort());
  release();
  const states = await loading;
  assert.deepEqual(Object.keys(states).sort(), [...CLI_LIST].sort());
  assert.equal(states.codex, seeded);
  assert.deepEqual(states.grok, { configs: [], activeConfigId: null });
  assert.equal(states.zcode.activeConfigId, "zcode-active");
  assert.deepEqual(errors, ["grok"]);
});

test("Grok, KimiCode and DSH identity matching uses their native content formats", () => {
  const { matchesActiveConfig } = require("../../webviewCommandCoordinator") as typeof import("../../webviewCommandCoordinator");
  for (const platform of ["grok", "kimi-code"] as const) {
    const config = { id: "profile", name: "synthetic", platform, content: 'model = "first"', createdAt: 1, updatedAt: 1 };
    assert.equal(matchesActiveConfig(platform, config, { content: 'model="first"\nother = true' }), true);
    assert.equal(matchesActiveConfig(platform, config, { content: 'model = "second"' }), false);
    const tableConfig = { ...config, content: '[first]\nmodel = "one"\n[second]\nmodel = "two"' };
    assert.equal(matchesActiveConfig(platform, tableConfig, { content: '[second]\nmodel="two"\n[first]\nmodel="one"' }), true);
    assert.equal(matchesActiveConfig(platform, tableConfig, { content: '[first]\nmodel="two"\n[second]\nmodel="one"' }), false);
    assert.equal(matchesActiveConfig(platform, tableConfig, { content: '[[[' }), false);
  }
  const config = { id: "profile", name: "synthetic", platform: "dsh" as const, content: '{"models":["first"],"acpModel":"first"}', createdAt: 1, updatedAt: 1 };
  assert.equal(matchesActiveConfig("dsh", config, { content: '{ "acpModel": "first", "models": ["first"] }' }), true);
  assert.equal(matchesActiveConfig("dsh", config, { content: '{"acpModel":"second","models":["second"]}' }), false);
});

test("config manager panel creates a safe webview and handles non-config host messages", async () => {
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const harness = installConfigPanelHarness();
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any);

  manager.show();
  await delay(0);
  assert.equal(harness.createCalls.length, 1);
  assert.equal(harness.createCalls[0][0], "sinitek-cli-tools.configManager");
  assert.equal((harness.createCalls[0][3] as AnyRecord).enableScripts, true);
  assert.equal((harness.createCalls[0][3] as AnyRecord).retainContextWhenHidden, true);
  assert.ok(harness.panel.webview.html.includes("window.electronAPI"));
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleZenMode").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.moveEditorToNewWindow").length,
    1,
  );

  const firstHtml = harness.panel.webview.html;
  manager.show();
  await delay(0);
  assert.equal(harness.createCalls.length, 1);
  assert.equal(harness.revealCount, 1);
  assert.equal(harness.commandCalls.find((call) => call[0] === "reveal")?.[2], false);
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleZenMode").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.moveEditorToNewWindow").length,
    1,
  );

  manager.syncActiveConfig();
  assert.deepEqual(
    harness.panel.webview.postedMessages[harness.panel.webview.postedMessages.length - 1],
    { type: "config:syncActive" },
  );

  manager.reload();
  assert.ok(harness.panel.title.length > 0);
  assert.notEqual(harness.panel.webview.html, firstHtml);

  assert.ok(harness.messageHandler, "message handler should be registered");
  harness.messageHandler({ type: "config:openPath", path: "/tmp/sinitek-config.json" });
  harness.messageHandler({ type: "config:openPath", path: "" });
  harness.messageHandler({ type: "config:openExternal", url: "https://example.test/signup" });
  harness.messageHandler({ type: "config:openExternal", url: "" });
  harness.messageHandler({ type: "config:debug", payload: { event: "unit-test" } });
  harness.messageHandler({ type: "config:debug" });
  await delay(0);
  assert.deepEqual(harness.commandCalls.some((call) => call[0] === "revealFileInOS"), true);
  assert.deepEqual(harness.externalUrls, ["https://example.test/signup"]);

  harness.disposeHandler?.();
  await delay(0);
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleZenMode").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleMaximizeEditorGroup").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleSidebarVisibility").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleAuxiliaryBar").length,
    0,
  );
  manager.syncActiveConfig();
  assert.equal(harness.panel.webview.postedMessages.filter((message) => (message as AnyRecord).type === "config:syncActive").length, 1);
});

test("config manager panel closes when the webview requests it", async () => {
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const harness = installConfigPanelHarness();
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any);

  manager.show();
  assert.ok(harness.messageHandler, "message handler should be registered");

  harness.messageHandler({ type: "config:close" } satisfies ConfigCloseMessage);
  await delay(0);

  assert.equal(harness.disposeCount, 1);
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleZenMode").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleMaximizeEditorGroup").length,
    0,
  );
  manager.syncActiveConfig();
  assert.equal(harness.panel.webview.postedMessages.length, 0);
});

test("config manager opens a wide non-maximized native modal using the internal command", async () => {
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const harness = installConfigPanelHarness();
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any);
  const registration = manager.registerCustomEditorProvider();
  assert.equal(manager.registerCustomEditorProvider(), registration);
  assert.equal(harness.registrationCalls.length, 1);
  assert.equal(harness.registrationCalls[0][0], "sinitek-cli-tools.configManager");
  assert.deepEqual(harness.registrationCalls[0][2], {
    webviewOptions: { enableFindWidget: true, retainContextWhenHidden: true },
    supportsMultipleEditorsPerDocument: false,
  });

  manager.show({ cli: "codex", configId: "profile-a" });
  await delay(0);
  const nativeCall = harness.commandCalls.find((call) => call[0] === "_workbench.openWith");
  assert.ok(nativeCall);
  assert.equal(nativeCall[2], "sinitek-cli-tools.configManager");
  assert.deepEqual(nativeCall[3], [-4, {
    preserveFocus: false,
    pinned: true,
    modal: { maximized: false, size: { width: 1600, height: 900 } },
  }]);
  assert.equal(harness.createCalls.length, 0);
  assert.equal((harness.panel.webview.options as AnyRecord).enableScripts, true);
  assert.ok(harness.panel.webview.html.includes("window.electronAPI"));
  assert.match(harness.panel.webview.html, /<body data-config-host="native-modal">/);
  manager.reload();
  assert.match(harness.panel.webview.html, /<body data-config-host="native-modal">/);
  harness.messageHandler?.({ type: "config:ready" });
  assert.ok(harness.panel.webview.postedMessages.some((message) => (
    (message as AnyRecord).type === "config:navigate"
    && (message as AnyRecord).target.configId === "profile-a"
  )));

  manager.show({ cli: "claude", configId: "profile-b" });
  await delay(0);
  assert.equal(harness.commandCalls.filter((call) => call[0] === "_workbench.openWith").length, 2);
  assert.equal(harness.revealCount, 0);
  assert.equal(harness.createCalls.length, 0);
  harness.messageHandler?.({ type: "config:close" });
  assert.equal(harness.disposeCount, 1);
  assert.ok(harness.commandCalls.every((call) => call[0] === "_workbench.openWith"));
  registration?.dispose();
  assert.equal(harness.registrationDisposeCount, 1);
});

test("config manager coalesces native modal opens and navigates to the latest request", async () => {
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const harness = installConfigPanelHarness();
  let releaseOpen: (() => void) | undefined;
  harness.nativeOpenHook = () => new Promise<void>((resolve) => { releaseOpen = resolve; });
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any);
  manager.registerCustomEditorProvider();
  const restoredOpeners: string[] = [];
  manager.show({ cli: "codex", configId: "profile-a" }, () => restoredOpeners.push("first"));
  manager.show({ cli: "claude", configId: "profile-b" }, () => restoredOpeners.push("latest"));
  await delay(0);
  assert.equal(harness.commandCalls.length, 1);
  releaseOpen?.();
  await delay(0);
  harness.messageHandler?.({ type: "config:ready" });
  const navigations = harness.panel.webview.postedMessages.filter((message) => (message as AnyRecord).type === "config:navigate");
  assert.deepEqual(navigations, [{ type: "config:navigate", target: { cli: "claude", configId: "profile-b" } }]);
  assert.deepEqual(restoredOpeners, []);
  harness.disposeHandler?.();
  harness.disposeHandler?.();
  assert.deepEqual(restoredOpeners, ["latest"]);
});

test("config manager falls back to a VS Code window for unavailable, disabled, failed or unresolved modals", async () => {
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  for (const failureMode of ["unavailable", "disabled", "failed", "unresolved"] as const) {
    const harness = installConfigPanelHarness();
    if (failureMode === "unavailable") harness.supportedCommands = [];
    if (failureMode === "disabled") harness.modalMode = "off";
    if (failureMode === "failed") harness.nativeCommandError = new Error("unsupported modal group");
    if (failureMode === "unresolved") harness.skipNativeResolve = true;
    const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any);
    manager.registerCustomEditorProvider();
    let restored = 0;
    manager.show({ cli: "codex", configId: "profile-a" }, () => { restored++; });
    await delay(0);
    assert.equal(harness.createCalls.length, 1, failureMode);
    assert.match(harness.panel.webview.html, /<body data-config-host="window">/);
    manager.reload();
    assert.match(harness.panel.webview.html, /<body data-config-host="window">/);
    assert.equal(harness.commandCalls.filter((call) => call[0] === "workbench.action.moveEditorToNewWindow").length, 1, failureMode);
    harness.messageHandler?.({ type: "config:ready" });
    assert.ok(harness.panel.webview.postedMessages.some((message) => (message as AnyRecord).type === "config:navigate"));
    harness.panel.viewColumn = 2;
    manager.show(undefined, () => { restored++; });
    assert.deepEqual(harness.commandCalls[harness.commandCalls.length - 1], ["reveal", 2, false]);
    harness.disposeHandler?.();
    assert.equal(restored, 0, failureMode);
  }
});

test("native configuration hides duplicate chrome, fills the host, and keeps narrow directory access", () => {
  const { html } = renderConfigHtml("native-modal");
  assert.match(html, /<body data-config-host="native-modal">/);
  assert.match(html, /body\[data-config-host="native-modal"\] \.config-app-header,[\s\S]*?\.config-app-title,[\s\S]*?\.config-app-close-button \{\s*display: none !important;/);
  assert.match(html, /body\[data-config-host="native-modal"\] \.config-app-workspace \{\s*height: 100vh !important;/);
  assert.match(html, /@media \(max-width: 920px\) \{\s*body\[data-config-host="native-modal"\] \.config-app-header \{\s*display: flex !important;/);
  assert.match(renderConfigHtml().html, /<body data-config-host="window">/);
});

test("config manager tolerates an unavailable custom editor registration API", () => {
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const harness = installConfigPanelHarness();
  const vscode = require("vscode") as AnyRecord;
  vscode.window.registerCustomEditorProvider = undefined;
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any);
  assert.equal(manager.registerCustomEditorProvider(), undefined);
  manager.show();
  assert.equal(harness.createCalls.length, 1);
});

test("config manager panel stays usable in the editor when opening a window fails", async () => {
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const harness = installConfigPanelHarness();
  harness.windowCommandError = new Error("editor window is unavailable");
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any);

  manager.show();
  await delay(0);
  manager.show();
  await delay(0);

  assert.equal(harness.createCalls.length, 1);
  assert.equal(harness.revealCount, 1);
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleZenMode").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.moveEditorToNewWindow").length,
    1,
  );

  harness.disposeHandler?.();
  await delay(0);
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleSidebarVisibility").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleAuxiliaryBar").length,
    0,
  );
});

test("config manager panel falls back to an editor window without changing the workbench layout", async () => {
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const harness = installConfigPanelHarness();
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any);

  manager.show();
  await delay(0);
  await delay(0);

  const openedCommands = harness.commandCalls.map((call) => call[0]);
  assert.deepEqual(
    openedCommands.filter((command) => command !== "reveal"),
    [
      "workbench.action.moveEditorToNewWindow",
    ],
  );

  manager.show();
  await delay(0);
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleZenMode").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.moveEditorToNewWindow").length,
    1,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleCenteredLayout").length,
    0,
  );

  harness.disposeHandler?.();
  await delay(0);
  await delay(0);
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleZenMode").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleMaximizeEditorGroup").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleSidebarVisibility").length,
    0,
  );
  assert.equal(
    harness.commandCalls.filter((call) => call[0] === "workbench.action.toggleAuxiliaryBar").length,
    0,
  );
  manager.syncActiveConfig();
});

test("config manager panel routes request actions, change notifications, and errors through response messages", async () => {
  const configService = require("../../config/configService") as AnyRecord;
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const name of ["getConfigList", "setConfigOrder", "saveConfig", "applyConfig"]) {
    originals.set(name, configService[name]);
  }

  const serviceCalls: unknown[][] = [];
  try {
    configService.getConfigList = async (platform: string) => {
      serviceCalls.push(["getConfigList", platform]);
      return [
        {
          id: `${platform}-one`,
          name: `${platform} One`,
          platform,
          createdAt: 1,
          updatedAt: 2,
        },
      ];
    };
    configService.setConfigOrder = async (platform: string, order: AnyRecord) => {
      serviceCalls.push(["setConfigOrder", platform, order]);
    };
    configService.saveConfig = async (config: AnyRecord) => {
      serviceCalls.push(["saveConfig", config.platform, config.id]);
    };
    configService.applyConfig = async (platform: string, payload: AnyRecord) => {
      serviceCalls.push(["applyConfig", platform, payload]);
      if (platform === "codex") {
        throw new Error("apply denied by test");
      }
      return { applied: platform };
    };

    const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
    const harness = installConfigPanelHarness();
    let changeNotifications = 0;
    const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any, {
      onConfigChanged: () => {
        changeNotifications += 1;
      },
    });
    manager.show();

    const listResponse = await dispatchPanelMessage(harness, {
      type: "config:request",
      requestId: "list-opencode",
      action: "getList",
      platform: "opencode",
    } satisfies ConfigRequestMessage);
    assert.equal(listResponse.success, true);
    assert.deepEqual(listResponse.data[0].platform, "opencode");

    const orderResponse = await dispatchPanelMessage(harness, {
      type: "config:request",
      requestId: "order-codex",
      action: "setOrder",
      platform: "codex",
      order: { codex: ["codex-one"] },
    } satisfies ConfigRequestMessage);
    assert.deepEqual(orderResponse, {
      type: "config:response",
      requestId: "order-codex",
      success: true,
      data: true,
    });
    assert.equal(changeNotifications, 1);

    const saveResponse = await dispatchPanelMessage(harness, {
      type: "config:request",
      requestId: "save-claude",
      action: "save",
      config: {
        id: "claude-one",
        name: "Claude One",
        platform: "claude",
        content: "{}",
        mcpContent: "{}",
        claudeSkills: [],
        createdAt: 1,
        updatedAt: 2,
      },
    } satisfies ConfigRequestMessage);
    assert.equal(saveResponse.success, true);
    assert.equal(saveResponse.data.platform, "claude");
    assert.equal(changeNotifications, 2);

    const applyResponse = await dispatchPanelMessage(harness, {
      type: "config:request",
      requestId: "apply-codex",
      action: "apply",
      platform: "codex",
      payload: { configContent: "model = \"gpt-5.1-codex\"" },
    } satisfies ConfigRequestMessage);
    assert.equal(applyResponse.success, false);
    assert.match(String(applyResponse.error), /apply denied by test/);
    assert.equal(changeNotifications, 2);

    const applySuccessResponse = await dispatchPanelMessage(harness, {
      type: "config:request",
      requestId: "apply-opencode",
      action: "apply",
      platform: "opencode",
      payload: { configContent: "{\"model\":\"gpt-5.1-codex\"}" },
    } satisfies ConfigRequestMessage);
    assert.deepEqual(applySuccessResponse, {
      type: "config:response",
      requestId: "apply-opencode",
      success: true,
      data: { applied: "opencode" },
    });
    assert.equal(changeNotifications, 3);

    const unknownResponse = await dispatchPanelMessage(harness, {
      type: "config:request",
      requestId: "unknown",
      action: "notAConfigAction",
    });
    assert.equal(unknownResponse.success, false);
    assert.equal(unknownResponse.requestId, "unknown");
    assert.deepEqual(serviceCalls.map((call) => call[0]), [
      "getConfigList",
      "setConfigOrder",
      "saveConfig",
      "applyConfig",
      "applyConfig",
    ]);
  } finally {
    for (const [name, original] of originals) {
      configService[name] = original;
    }
  }
});

test("Grok save applies disk config and awaits model refresh before acknowledging success", async () => {
  const configService = require("../../config/configService") as typeof import("../../config/configService");
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const temporaryHome = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-grok-save-refresh-"));
  const previousHome = process.env.GROK_HOME;
  const initial = '[model.original]\nmodel = "original-model"\n';
  const updated = '[models]\ndefault = "sol"\n[model.sol]\nmodel = "gpt-6.1-sol"\nname = "Not the dropdown label"\n';
  const snapshots: GrokConfigModels[] = [];
  let refreshBarrier: Promise<void> = Promise.resolve();
  let refreshStarted: () => void = () => undefined;
  let releaseRefresh: () => void = () => undefined;
  process.env.GROK_HOME = temporaryHome;
  try {
    fs.writeFileSync(path.join(temporaryHome, "config.toml"), initial);
    const harness = installConfigPanelHarness();
    const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any, {
      onConfigChanged: async () => {
        refreshStarted();
        await refreshBarrier;
        snapshots.push(parseGrokConfigModels(await configService.readGrokConfigText()));
      },
    });
    manager.show();
    const request = (message: ConfigRequestMessage) => (manager as AnyRecord).handleRequest(message) as Promise<void>;
    const responses = harness.panel.webview.postedMessages as AnyRecord[];
    await request({
      type: "config:request", requestId: "save-grok", action: "save",
      config: { id: "profile", name: "Grok", platform: "grok", content: updated, configContent: updated, createdAt: 1, updatedAt: 2 },
    });
    assert.equal(responses.at(-1)?.success, true);
    assert.deepEqual(snapshots.map((snapshot) => snapshot.models), [["original"]]);
    assert.equal((await configService.getConfigById("grok", "profile"))?.configContent, updated);

    refreshBarrier = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    const refreshEntered = new Promise<void>((resolve) => { refreshStarted = resolve; });
    const applying = request({
      type: "config:request", requestId: "apply-grok", action: "apply", platform: "grok", payload: { content: updated },
    });
    await refreshEntered;
    assert.equal(await configService.readGrokConfigText(), updated);
    assert.equal(responses.some((message) => message.requestId === "apply-grok"), false);
    assert.equal(snapshots.length, 1);
    releaseRefresh();
    await applying;
    assert.equal(responses.at(-1)?.success, true);
    assert.deepEqual(snapshots[1].models, ["sol"]);
    assert.deepEqual(snapshots[1].labels, { sol: "gpt-6.1-sol" });
    assert.equal(snapshots[1].defaultModel, "sol");

    await request({
      type: "config:request", requestId: "apply-invalid-grok", action: "apply", platform: "grok", payload: { content: "[[[" },
    });
    assert.equal(responses.at(-1)?.success, false);
    assert.equal(snapshots.length, 2);
    assert.equal(await configService.readGrokConfigText(), updated);
    assert.match(readProjectFile("src/extension.ts"), /onConfigChanged: async \(\) => \{\s+await postPanelState\(\)/);
  } finally {
    releaseRefresh();
    if (previousHome === undefined) delete process.env.GROK_HOME;
    else process.env.GROK_HOME = previousHome;
    fs.rmSync(temporaryHome, { recursive: true, force: true });
  }
});

test("ZCode save applies only the active profile and waits for runtime model refresh", { timeout: 5000 }, async () => {
  const configService = require("../../config/configService") as typeof import("../../config/configService");
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const { createZcodeExampleText, readZcodeConfigModels, resolveZcodeProviderConfigPath } = require("../../config/zcodeConfig") as typeof import("../../config/zcodeConfig");
  const temporaryHome = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-zcode-save-refresh-"));
  const previousBase = process.env.ZCODE_DATA_BASE_DIR;
  const previousFile = process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE;
  process.env.ZCODE_DATA_BASE_DIR = temporaryHome;
  delete process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE;
  const initial = createZcodeExampleText();
  const updated = initial.replace(/glm-5\.3-flash/g, "synthetic-updated-model");
  const snapshots: string[][] = [];
  const errors: string[] = [];
  const successes: string[] = [];
  let refreshStarted: () => void = () => undefined;
  let releaseRefresh: () => void = () => undefined;
  let refreshBarrier = Promise.resolve();
  try {
    const runtimePath = resolveZcodeProviderConfigPath();
    fs.mkdirSync(path.dirname(runtimePath), { recursive: true });
    fs.writeFileSync(runtimePath, initial);
    const harness = installConfigPanelHarness();
    const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any, {
      onConfigChanged: async () => {
        const models = readZcodeConfigModels((await configService.getCurrentConfig("zcode")).content ?? "").models;
        if (models.some((model) => model.includes("synthetic-updated-model"))) {
          refreshStarted();
          await refreshBarrier;
        }
        snapshots.push(models);
      },
    });
    manager.show();
    const profile = { id: "active", name: "ZCode", platform: "zcode" as const, content: initial, createdAt: 1, updatedAt: 2 };
    const responses = harness.panel.webview.postedMessages as AnyRecord[];
    let requestNumber = 0;
    const request = async (payload: AnyRecord) => {
      const requestId = `zcode-save-${++requestNumber}`;
      await (manager as AnyRecord).handleRequest({ ...payload, type: "config:request", requestId });
      const response = responses.find((message) => message.requestId === requestId);
      if (!response?.success) throw new Error(response?.error ?? "missing response");
      return response.data;
    };
    await request({ action: "save", config: profile });
    await configService.applyConfig("zcode", { profileId: profile.id });
    const source = readProjectFile("media/config/assets/config-app-ui.js");
    const saveSection = source.slice(source.indexOf('"data-testid": "zcode-save-config"'));
    const saveSource = extractBetween(saveSection, "onClick: async () => {", '                          children: "保存",').replace(/,\s*$/, ";");
    const sandbox: AnyRecord = {
      O: profile,
      o: () => "active",
      zcodeEditorMode: "json",
      zcodeTextDraft: updated,
      validateConfigJsonForSave: (text: string) => { JSON.parse(text); return true; },
      showConfigSaveError: (message: unknown) => errors.push(String(message)),
      ZcodeConfigVisualEditorUtils: { parseContent: () => ({ ok: true, state: {} }) },
      setZcodeTextDraft: () => undefined,
      setZcodeVisualState: () => undefined,
      setZcodeVisualError: () => undefined,
      Kt: { success: (message: string) => successes.push(message), error: (message: string) => errors.push(message) },
      r: (id: string, fields: AnyRecord) => request({ action: "save", config: { ...sandbox.O, id, ...fields } }),
      applyConfigItem: (platform: string, payload: AnyRecord) => request({ action: "apply", platform, payload }),
    };
    vm.runInNewContext(`const ${saveSource.replace("onClick:", "save =")}\nglobalThis.saveProfile = save;`, sandbox);
    refreshBarrier = new Promise<void>((resolve) => { releaseRefresh = resolve; });
    const refreshEntered = new Promise<void>((resolve) => { refreshStarted = resolve; });
    const saving = sandbox.saveProfile();
    await refreshEntered;
    assert.match(fs.readFileSync(runtimePath, "utf8"), /synthetic-updated-model/);
    assert.equal(responses.some((message) => message.requestId === "zcode-save-2"), false);
    assert.equal(successes.includes("已更新当前激活的配置"), false);
    releaseRefresh();
    await saving;
    assert.equal((await configService.getConfigById("zcode", "active"))?.content, updated);
    assert.deepEqual(snapshots.map((models) => models[0]), ["local-glm/glm-5.3-flash", "local-glm/synthetic-updated-model"]);
    assert.equal(successes.at(-1), "保存成功");

    sandbox.O = { ...profile, id: "inactive" };
    sandbox.zcodeTextDraft = initial;
    await sandbox.saveProfile();
    assert.equal(requestNumber, 3);
    assert.equal((await configService.getConfigById("zcode", "inactive"))?.content, initial);
    assert.match(fs.readFileSync(runtimePath, "utf8"), /synthetic-updated-model/);

    await configService.applyConfig("zcode", { profileId: "inactive" });
    sandbox.O = profile;
    await sandbox.saveProfile();
    assert.equal((await configService.readSharedConfigSelection("zcode"))?.configId, "inactive");
    assert.equal(fs.readFileSync(runtimePath, "utf8"), initial);

    await configService.applyConfig("zcode", { profileId: profile.id });
    sandbox.O = profile;
    fs.writeFileSync(runtimePath, "not-json");
    successes.length = 0;
    await sandbox.saveProfile();
    assert.ok(errors.length >= 1);
    assert.match(errors.join("\n"), /未成功更新配置|Existing provider settings were left unchanged/);
    assert.equal((await configService.readSharedConfigSelection("zcode"))?.ready, true);
    assert.equal(successes.includes("已更新当前激活的配置"), false);
    assert.equal(fs.readFileSync(runtimePath, "utf8"), "not-json");
  } finally {
    releaseRefresh();
    if (previousBase === undefined) delete process.env.ZCODE_DATA_BASE_DIR;
    else process.env.ZCODE_DATA_BASE_DIR = previousBase;
    if (previousFile === undefined) delete process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE;
    else process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = previousFile;
    fs.rmSync(temporaryHome, { recursive: true, force: true });
  }
});

test("config manager panel routes remaining request actions and export branches", async () => {
  const configService = require("../../config/configService") as AnyRecord;
  const originals = new Map<string, unknown>();
  const serviceNames = [
    "getConfigOrder",
    "getConfigById",
    "copyConfig",
    "deleteConfig",
    "getCurrentConfig",
    "backupConfig",
    "getBackupList",
    "initDefaultConfig",
    "getCliSkillsList",
    "openCliSkillsDirectory",
    "deleteCliSkill",
    "copyCliSkill",
    "installLocalSkillZipFromPath",
  ];
  for (const name of serviceNames) {
    originals.set(name, Object.getOwnPropertyDescriptor(configService, name));
    Object.defineProperty(configService, name, {
      value: configService[name],
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
  const originalMkdir = fs.promises.mkdir;
  const originalWriteFile = fs.promises.writeFile;
  const vscode = require("vscode") as AnyRecord;
  const originalShowOpenDialog = vscode.window.showOpenDialog;
  const originalShowQuickPick = vscode.window.showQuickPick;
  const calls: unknown[][] = [];
  const written: unknown[][] = [];
  let mkdirFailuresRemaining = 1;

  try {
    configService.getConfigOrder = async (platform: string) => {
      calls.push(["getConfigOrder", platform]);
      return { [platform]: [`${platform}-one`] };
    };
    configService.getConfigById = async (platform: string, id: string) => {
      calls.push(["getConfigById", platform, id]);
      return { id, name: "By Id", platform, createdAt: 1, updatedAt: 2 };
    };
    configService.copyConfig = async (payload: AnyRecord) => {
      calls.push(["copyConfig", payload.targetPlatform]);
      return { id: "copy-one", platform: payload.targetPlatform };
    };
    configService.deleteConfig = async (platform: string, id: string) => {
      calls.push(["deleteConfig", platform, id]);
    };
    configService.getCurrentConfig = async (platform: string) => {
      calls.push(["getCurrentConfig", platform]);
      return { id: `${platform}-current`, platform };
    };
    configService.backupConfig = async (platform: string) => {
      calls.push(["backupConfig", platform]);
      return { fileName: `${platform}.bak` };
    };
    configService.getBackupList = async (platform: string) => {
      calls.push(["getBackupList", platform]);
      return [`${platform}.bak`];
    };
    configService.initDefaultConfig = async (platform: string) => {
      calls.push(["initDefaultConfig", platform]);
      return { id: `${platform}-default`, platform };
    };
    configService.getCliSkillsList = async (platform: string) => {
      calls.push(["getCliSkillsList", platform]);
      return { directory: `/skills/${platform}`, displayDirectory: `~/${platform}/skills`, skills: [] };
    };
    configService.openCliSkillsDirectory = async (platform: string) => {
      calls.push(["openCliSkillsDirectory", platform]);
      return `/skills/${platform}`;
    };
    configService.deleteCliSkill = async (platform: string, name: string) => {
      calls.push(["deleteCliSkill", platform, name]);
      return { directory: `/skills/${platform}`, displayDirectory: `~/${platform}/skills`, skills: [] };
    };
    configService.copyCliSkill = async (platform: string, name: string, targetPlatform: string) => {
      calls.push(["copyCliSkill", platform, name, targetPlatform]);
      return { directory: `/skills/${platform}`, displayDirectory: `~/${platform}/skills`, skills: [{ name }] };
    };
    configService.installLocalSkillZipFromPath = async (input: AnyRecord, filePath: string) => {
      calls.push(["installLocalSkillZipFromPath", input, filePath]);
      return { targets: [{ platform: "dsh", name: "uploaded-skill", status: "installed" }] };
    };
    fs.promises.mkdir = (async (target: fs.PathLike) => {
      calls.push(["mkdir", String(target)]);
      if (mkdirFailuresRemaining > 0) {
        mkdirFailuresRemaining -= 1;
        throw new Error("mkdir denied by test");
      }
      return undefined as any;
    }) as typeof fs.promises.mkdir;
    fs.promises.writeFile = (async (...args: any[]) => {
      written.push(args);
      return undefined;
    }) as typeof fs.promises.writeFile;

    const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
    const harness = installConfigPanelHarness();
    vscode.window.showOpenDialog = async () => [{ fsPath: "/tmp/uploaded-skill.zip" }];
    vscode.window.showQuickPick = async (items: AnyRecord[]) => [items.find((item) => item.platform === "dsh")];
    let changeNotifications = 0;
    const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any, {
      onConfigChanged: () => {
        changeNotifications += 1;
      },
    });
    manager.reload();
    manager.syncActiveConfig();
    manager.show();

    const requests: AnyRecord[] = [
      { requestId: "get-order", action: "getOrder", platform: "codex" },
      { requestId: "get-by-id", action: "getById", platform: "claude", id: "claude-one" },
      { requestId: "copy", action: "copy", payload: { sourcePlatform: "claude", sourceId: "a", targetPlatform: "codex", name: "Copy" } },
      { requestId: "delete", action: "delete", platform: "codex", id: "codex-one" },
      { requestId: "current", action: "getCurrent", platform: "opencode" },
      { requestId: "backup", action: "backup", platform: "claude" },
      { requestId: "backups", action: "getBackups", platform: "claude" },
      { requestId: "init", action: "initDefault", platform: "codex" },
      { requestId: "skills-list", action: "getCliSkillsList", platform: "codex" },
      { requestId: "skills-open", action: "openCliSkillsDirectory", platform: "claude" },
      { requestId: "skills-delete", action: "deleteCliSkill", platform: "opencode", name: "skill-a" },
      { requestId: "skills-copy", action: "copyCliSkill", platform: "grok", name: "skill-b", targetPlatform: "codex" },
      { requestId: "skills-local-zip", action: "pickAndInstallLocalSkillZip" },
      { requestId: "export-invalid", action: "exportConfigs", payload: { fileName: "ignored.json" } },
      { requestId: "export-default", action: "exportConfigs", payload: { content: "{\"ok\":true}" } },
      { requestId: "export-sanitized", action: "exportConfigs", payload: { fileName: "bad:name", content: "{}" } },
      { requestId: "export-ready", action: "exportConfigs", payload: { fileName: "ready.json", content: "{}" } },
    ];

    for (const request of requests) {
      const response = await dispatchPanelMessage(harness, {
        type: "config:request",
        ...request,
      });
      assert.equal(response.type, "config:response");
      assert.equal(response.requestId, request.requestId);
      if (request.requestId === "export-invalid") {
        assert.equal(response.success, false);
      } else {
        assert.equal(response.success, true, `${request.action} should succeed`);
      }
    }

    assert.equal(changeNotifications, 3);
    assert.equal(written.length, 3);
    assert.ok(written.some(([target]) => String(target).endsWith("bad_name.json")));
    assert.ok(written.some(([target]) => String(target).endsWith("ready.json")));
    assert.deepEqual(calls.find((call) => call[0] === "getCliSkillsList"), ["getCliSkillsList", "codex"]);
    assert.deepEqual(calls.find((call) => call[0] === "installLocalSkillZipFromPath"), [
      "installLocalSkillZipFromPath",
      { platforms: ["dsh"] },
      "/tmp/uploaded-skill.zip",
    ]);
  } finally {
    for (const [name, descriptor] of originals) {
      if (descriptor) {
        Object.defineProperty(configService, name, descriptor);
      } else {
        delete configService[name];
      }
    }
    fs.promises.mkdir = originalMkdir;
    fs.promises.writeFile = originalWriteFile;
    vscode.window.showOpenDialog = originalShowOpenDialog;
    vscode.window.showQuickPick = originalShowQuickPick;
  }
});

async function withRequestPatches(
  patches: [AnyRecord, string, unknown][],
  run: () => Promise<void>,
): Promise<void> {
  const originals = patches.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key));
  try {
    patches.forEach(([target, key, value]) => {
      Object.defineProperty(target, key, { value, writable: true, configurable: true });
    });
    await run();
  } finally {
    patches.forEach(([target, key], index) => {
      const original = originals[index];
      if (original) Object.defineProperty(target, key, original);
      else delete target[key];
    });
  }
}

function createRequestPanel(handlers: AnyRecord = {}) {
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any, handlers);
  const messages: AnyRecord[] = [];
  const state = manager as AnyRecord;
  state.panel = { webview: { postMessage: async (message: AnyRecord) => { messages.push(message); return true; } } };
  return {
    manager, state, messages,
    dispatch: (payload: AnyRecord) => state.handleRequest({ type: "config:request", requestId: "request-id", ...payload }) as Promise<void>,
  };
}

for (const [action, service] of [
  ["setOrder", "setConfigOrder"], ["save", "saveConfig"], ["copy", "copyConfig"],
  ["delete", "deleteConfig"], ["apply", "applyConfig"], ["initDefault", "initDefaultConfig"],
]) {
  test(`panel ${action} awaits notification and retains data on notification failure`, async () => {
    const services = require("../../config/configService") as AnyRecord;
    const errors = require("../../errorDisplay") as AnyRecord;
    const { t } = require("../../i18n") as typeof import("../../i18n");
    const notices: unknown[][] = [];
    const config = { id: "memory-profile", platform: "codex" };
    const returned = action === "initDefault" ? null : { value: "service-result" };
    const expected = action === "save" ? config : action === "setOrder" || action === "delete" ? true : returned;
    const events: string[] = [];
    let releaseNotification!: () => void;
    let notificationStarted!: () => void;
    const notificationGate = new Promise<void>((resolve) => { releaseNotification = resolve; });
    const started = new Promise<void>((resolve) => { notificationStarted = resolve; });
    const host = {
      onConfigChanged: async () => {
        events.push("notify:start");
        notificationStarted();
        await notificationGate;
        events.push("notify:end");
      },
    };
    await withRequestPatches([
      [services, service, async () => { events.push("service"); return returned; }],
      [errors, "showErrorWithActions", async (...args: unknown[]) => { notices.push(args); }],
    ], async () => {
      const panel = createRequestPanel(host);
      const registry = panel.state.requestHandlers;
      const payload = { action, platform: "codex", config, order: {}, id: config.id, payload: { profileId: config.id } };
      const pending = panel.dispatch(payload);
      await started;
      assert.equal(panel.messages.length, 0);
      assert.deepEqual(events, ["service", "notify:start"]);
      releaseNotification();
      await pending;
      assert.deepEqual(events, ["service", "notify:start", "notify:end"]);
      assert.deepEqual(panel.messages[0], { type: "config:response", requestId: "request-id", success: true, data: expected });
      assert.strictEqual(panel.messages[0].data, expected);

      const failure = new Error("notification failed");
      host.onConfigChanged = async () => { throw failure; };
      await panel.dispatch({ ...payload, requestId: "notification-error" });
      assert.deepEqual(panel.messages[1], {
        type: "config:response", requestId: "notification-error", success: false,
        data: expected, error: errors.buildErrorDetail(failure),
      });
      services[service] = async () => { throw failure; };
      host.onConfigChanged = async () => assert.fail("service failure must not notify");
      await panel.dispatch({ ...payload, requestId: "service-error" });
      assert.deepEqual(panel.messages[2], {
        type: "config:response", requestId: "service-error", success: false, error: errors.buildErrorDetail(failure),
      });
      assert.strictEqual(panel.state.requestHandlers, registry);
      assert.equal(notices.length, action === "apply" ? 2 : 0);
      for (const notice of notices) {
        assert.deepEqual(notice, [t("config.applyFailedTitle"), failure, { detailTitle: t("config.applyFailedTitle") }]);
      }
    });
  });
}

test("panel rejects malformed action keys and keeps concurrent responses independent", async () => {
  const services = require("../../config/configService") as AnyRecord;
  const { t } = require("../../i18n") as typeof import("../../i18n");
  let finishRead!: () => void;
  const gate = new Promise<void>((resolve) => { finishRead = resolve; });
  await withRequestPatches([
    [services, "getConfigList", async () => { await gate; return ["delayed"]; }],
    [services, "getConfigOrder", async () => ({ codex: ["immediate"] })],
  ], async () => {
    const panel = createRequestPanel();
    const pending = panel.dispatch({ action: "getList", platform: "codex", requestId: "slow" });
    await panel.dispatch({ action: "getOrder", platform: "codex", requestId: "fast" });
    assert.deepEqual(panel.messages.map((message) => message.requestId), ["fast"]);
    finishRead();
    await pending;
    assert.deepEqual(panel.messages.map((message) => message.requestId), ["fast", "slow"]);
    assert.notStrictEqual(panel.messages[0], panel.messages[1]);
    assert.deepEqual(panel.messages[0].data, { codex: ["immediate"] });
    assert.deepEqual(panel.messages[1].data, ["delayed"]);
    for (const action of ["unknown", "toString", "constructor", "__proto__", undefined, 7, {
      [Symbol.toPrimitive]() { assert.fail("must not coerce action"); },
    }]) {
      await panel.dispatch({ action, requestId: "unknown" });
      assert.deepEqual(panel.messages.at(-1), {
        type: "config:response", requestId: "unknown", success: false, error: t("config.unknownRequest"),
      });
    }
    panel.state.panel = undefined;
    const count = panel.messages.length;
    await panel.dispatch({ action: "getOrder", platform: "codex" });
    assert.equal(panel.messages.length, count);
    const pendingWithoutPanel = panel.dispatch({ action: "getList", platform: "codex" });
    panel.state.panel = { webview: { postMessage: async (message: AnyRecord) => { panel.messages.push(message); return true; } } };
    await pendingWithoutPanel;
    assert.equal(panel.messages.length, count + 1);
  });
});

for (const action of ["getModelImportProviders", "discoverImportModels", "applyModelImport"]) {
  test(`panel ${action} uses the existing late-bound import entry without notifying`, async () => {
    const imports = require("../../config/modelimport") as AnyRecord;
    const payload = { platform: "codex", draft: {}, providerId: "memory", selectedModelIds: ["model"] };
    const expected = { imported: action };
    let calls = 0;
    const invoke = (received: unknown) => { calls += 1; assert.strictEqual(received, payload); return expected; };
    await withRequestPatches([
      [imports, action, action === "getModelImportProviders" ? invoke : async (received: unknown) => invoke(received)],
    ], async () => {
      const panel = createRequestPanel({ onConfigChanged: () => assert.fail("import command must not notify") });
      await panel.dispatch({ action, payload });
      assert.strictEqual(panel.messages[0].data, expected);
      assert.equal(calls, 1);
      const failure = new Error("import failed");
      imports[action] = () => { throw failure; };
      await panel.dispatch({ action, payload });
      assert.equal(panel.messages[1].success, false);
      assert.match(panel.messages[1].error, /import failed/);
      assert.equal(Object.prototype.hasOwnProperty.call(panel.messages[1], "data"), false);
    });
  });
}

test("panel CLI enabled command reads settings and normalization on every request", async () => {
  const settings = require("../../toolSettings") as AnyRecord;
  let enabled: unknown = { codex: false };
  let reads = 0;
  await withRequestPatches([
    [settings, "readToolSettings", () => { reads += 1; return { cliEnabledByName: enabled }; }],
  ], async () => {
    const panel = createRequestPanel();
    assert.equal(reads, 0);
    await panel.dispatch({ action: "getCliEnabled" });
    assert.deepEqual(panel.messages[0].data, { cliEnabledByName: { codex: false } });
    enabled = { claude: true, codex: true };
    await panel.dispatch({ action: "getCliEnabled" });
    assert.deepEqual(panel.messages[1].data, { cliEnabledByName: { claude: true, codex: true } });
    enabled = undefined;
    await panel.dispatch({ action: "getCliEnabled" });
    assert.deepEqual(panel.messages[2].data, { cliEnabledByName: {} });
    assert.equal(reads, 3);
  });
});

test("panel ZIP picker preserves options and order, and both cancellation stages skip installation", async () => {
  const vscode = require("vscode") as AnyRecord;
  const services = require("../../config/configService") as AnyRecord;
  const events: string[] = [];
  let selectedFiles: unknown = undefined;
  let selectedPlatforms: unknown = undefined;
  await withRequestPatches([
    [vscode.window, "showOpenDialog", async (options: unknown) => {
      events.push("file");
      assert.deepEqual(options, {
        title: "选择 Skills ZIP 包", canSelectFiles: true, canSelectFolders: false,
        canSelectMany: false, filters: { "ZIP 压缩包": ["zip"] },
      });
      return selectedFiles;
    }],
    [vscode.window, "showQuickPick", async (items: unknown, options: unknown) => {
      events.push("platforms");
      assert.deepEqual(items, [
        { label: "Claude", platform: "claude" }, { label: "Codex", platform: "codex" },
        { label: "OpenCode", platform: "opencode" }, { label: "Grok", platform: "grok" },
        { label: "DSH", platform: "dsh" }, { label: "Kimi Code", platform: "kimi-code" },
        { label: "ZCode", platform: "zcode" }, { label: "Pi", platform: "pi" },
      ]);
      assert.deepEqual(options, { canPickMany: true, title: "选择安装目标 CLI", placeHolder: "可多选 Skills 安装位置" });
      return selectedPlatforms;
    }],
    [services, "installLocalSkillZipFromPath", async (payload: unknown, file: unknown) => {
      events.push("install");
      assert.deepEqual(payload, { platforms: ["zcode", "claude"] });
      assert.equal(file, "/tmp/in-memory.zip");
      return "installed";
    }],
  ], async () => {
    const panel = createRequestPanel();
    await panel.dispatch({ action: "pickAndInstallLocalSkillZip" });
    assert.equal(panel.messages.at(-1)?.data, null);
    assert.deepEqual(events, ["file"]);
    selectedFiles = [];
    await panel.dispatch({ action: "pickAndInstallLocalSkillZip" });
    assert.equal(panel.messages.at(-1)?.data, null);
    selectedFiles = [{ fsPath: "/tmp/in-memory.zip" }];
    for (const selection of [undefined, []]) {
      selectedPlatforms = selection;
      await panel.dispatch({ action: "pickAndInstallLocalSkillZip" });
      assert.equal(panel.messages.at(-1)?.data, null);
    }
    assert.equal(events.includes("install"), false);
    selectedPlatforms = [{ platform: "zcode" }, { platform: "claude" }];
    await panel.dispatch({ action: "pickAndInstallLocalSkillZip" });
    assert.equal(panel.messages.at(-1)?.data, "installed");
    assert.deepEqual(events.slice(-3), ["file", "platforms", "install"]);
  });
});

test("panel export preserves filenames, empty content, UTF-8, fallback and write failure boundaries", async () => {
  const logger = require("../../logger") as AnyRecord;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sinitek-command-export-"));
  const events: unknown[][] = [];
  let mkdirFails = false;
  let writeFails = false;
  const failure = new Error("export IO failed");
  try {
    await withRequestPatches([
      [os, "homedir", () => home],
      [fs.promises, "mkdir", async (...args: unknown[]) => { events.push(["mkdir", ...args]); if (mkdirFails) throw failure; }],
      [fs.promises, "writeFile", async (...args: unknown[]) => { events.push(["write", ...args]); if (writeFails) throw failure; }],
      [logger, "logEssential", async (...args: unknown[]) => { events.push(["log", ...args]); }],
    ], async () => {
      const panel = createRequestPanel();
      const exports = [
        { fileName: "../bad:name.JSON", content: "中文" },
        { fileName: "ready.json", content: "" },
        { content: "{}" },
      ];
      for (const payload of exports) await panel.dispatch({ action: "exportConfigs", payload });
      const downloads = path.join(home, "Downloads");
      assert.deepEqual(panel.messages[0].data, { path: path.join(downloads, "bad_name.JSON.json"), fileName: "bad_name.JSON.json", downloadsDir: downloads });
      assert.equal(panel.messages[1].data.fileName, "ready.json");
      assert.match(panel.messages[2].data.fileName, /^sinitek-cli-configs-\d{4}-\d{2}-\d{2}T[\d-]+Z\.json$/);
      assert.deepEqual(events.slice(0, 3), [
        ["mkdir", downloads, { recursive: true }],
        ["write", path.join(downloads, "bad_name.JSON.json"), "中文", "utf8"],
        ["mkdir", downloads, { recursive: true }],
      ]);
      assert.ok(events.some((entry) => entry[0] === "write" && entry[2] === ""));
      mkdirFails = true;
      await panel.dispatch({ action: "exportConfigs", payload: { fileName: "fallback", content: "fallback" } });
      assert.deepEqual(panel.messages.at(-1)?.data, { path: path.join(home, "fallback.json"), fileName: "fallback.json", downloadsDir: home });
      mkdirFails = false;
      writeFails = true;
      const beforeFailure = events.length;
      await panel.dispatch({ action: "exportConfigs", payload: { fileName: "write-fail", content: "fail" } });
      assert.equal(panel.messages.at(-1)?.success, false);
      assert.equal(Object.prototype.hasOwnProperty.call(panel.messages.at(-1), "data"), false);
      assert.deepEqual(events.slice(beforeFailure).map((entry) => entry[0]), ["mkdir", "write"]);
      const beforeInvalid = events.length;
      for (const payload of [undefined, null, {}, { content: 123 }]) {
        await panel.dispatch({ action: "exportConfigs", payload });
        assert.equal(panel.messages.at(-1)?.success, false);
      }
      assert.equal(events.length, beforeInvalid);
      assert.equal(events.some((entry) => entry[0] === "log" && entry[1] === "config-export"), false);
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("config protocol declarations stay aligned with the production registry and bridge actions", () => {
  const actions = extractConfigActions();
  const panelSource = readProjectFile("src/webview/configPanel.ts");
  const apiSource = readProjectFile("media/config/assets/config-app-api.js");
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any);
  const handlers = (manager as AnyRecord).requestHandlers;
  const registeredActions = Reflect.ownKeys(handlers);

  assert.equal(registeredActions.length, actions.length);
  assert.deepEqual(new Set(registeredActions), new Set(actions));
  assert.ok(Object.values(handlers).every((handler) => typeof handler === "function"));

  assert.deepEqual(actions, [
    "getList",
    "getOrder",
    "setOrder",
    "getById",
    "save",
    "copy",
    "delete",
    "getCurrent",
    "readPiAgentConfig",
    "apply",
    "backup",
    "getBackups",
    "initDefault",
    "getCliSkillsList",
    "openCliSkillsDirectory",
    "deleteCliSkill",
    "copyCliSkill",
    "searchLobehubSkills",
    "installLobehubSkill",
    "pickAndInstallLocalSkillZip",
    "exportConfigs",
    "getCliEnabled",
    "getModelImportProviders",
    "discoverImportModels",
    "applyModelImport",
  ]);

  const browser = loadHtmlBridge();
  assert.deepEqual(new Set(Object.keys(browser.api).map((method) => method === "installLocalSkillZip" ? "pickAndInstallLocalSkillZip" : method)), new Set(actions));

  assert.match(apiSource, /detectConfigApiMode = \(\) =>[\s\S]*window\.electronAPI\?\.config \? "ipc" : "http"/);
  assert.match(apiSource, /getCliSkillsList: \(platform\) =>\s*requestConfigApi\(`\/skills\/\$\{encodeURIComponent\(platform\)\}`\)/);
  assert.match(apiSource, /configApiMode === "ipc" \? getIpcConfigApi\(\) : httpConfigApi/);
  browser.controls.close();
  assert.deepEqual(toPlain(browser.messages[browser.messages.length - 1]), { type: "config:close" });
  assert.match(panelSource, /message\.type === "config:close"[\s\S]*?this\.panel\?\.dispose\(\)/);
});

test("config API asset supports IPC, HTTP success, and HTTP error contracts", async () => {
  const ipcApi = loadApiUtilities(
    {
      electronAPI: {
        config: {
          getList: async (platform: string) => [`ipc:${platform}`],
          getCliSkillsList: async (platform: string) => [{ platform, name: "opencode-skill" }],
        },
      },
    },
    async () => {
      throw new Error("HTTP should not be used in IPC mode");
    },
  );
  assert.equal(ipcApi.detectConfigApiMode(), "ipc");
  assert.equal(ipcApi.configApiMode, "ipc");
  assert.deepEqual(toPlain(await ipcApi.fetchConfigList("codex")), ["ipc:codex"]);
  assert.deepEqual(toPlain(await ipcApi.fetchCliSkillsList("opencode")), [{ platform: "opencode", name: "opencode-skill" }]);

  const fetchCalls: { url: string; init?: AnyRecord }[] = [];
  const httpApi = loadApiUtilities({}, async (url: string, init?: AnyRecord) => {
    fetchCalls.push({ url, init });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ success: true, data: ["http-codex"] }),
    };
  });
  assert.equal(httpApi.detectConfigApiMode(), "http");
  assert.equal(httpApi.configApiMode, "http");
  assert.deepEqual(toPlain(await httpApi.httpConfigApi.getList("codex")), ["http-codex"]);
  assert.equal(fetchCalls[0].url, "http://127.0.0.1:9001/api/config/list/codex");
  assert.equal(fetchCalls[0].init?.headers["Content-Type"], "application/json");

  const appErrorApi = loadApiUtilities({}, async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ success: false, message: "application failure" }),
  }));
  await assert.rejects(appErrorApi.httpConfigApi.getList("claude"), /application failure/);

  const httpErrorApi = loadApiUtilities({}, async () => ({
    ok: false,
    status: 503,
    text: async () => "",
  }));
  await assert.rejects(httpErrorApi.httpConfigApi.getList("claude"), /请求失败\(503\)/);
});

test("config store asset keeps platform order, duplicate names, empty states, and error fallbacks isolated", () => {
  const { utils, storage } = loadStoreUtilities();

  assert.deepEqual(toPlain(utils.createEmptyOrder()), { claude: [], codex: [], opencode: [], grok: [], dsh: [], "kimi-code": [], zcode: [] });
  assert.equal(utils.createCopyName("Gateway", []), "Gateway_副本");
  assert.equal(
    utils.createCopyName("Gateway", ["Gateway_副本", "Gateway_副本2"]),
    "Gateway_副本3",
  );
  assert.equal(utils.resolveSameCliCopyName("  工作副本  ", ["Gateway"]), "工作副本");
  assert.throws(() => utils.resolveSameCliCopyName("   ", ["Gateway"]), /配置名称不能为空/);
  assert.throws(() => utils.resolveSameCliCopyName("Gateway", ["Gateway"]), /配置名称已存在/);

  const configs = [
    { id: "codex-b", platform: "codex" },
    { id: "codex-a", platform: "codex" },
    { id: "codex-c", platform: "codex" },
  ];
  assert.deepEqual(toPlain(utils.mergeOrderWithConfigs(configs, ["missing", "codex-a", "codex-b"])), {
    configs: [
      { id: "codex-a", platform: "codex" },
      { id: "codex-b", platform: "codex" },
      { id: "codex-c", platform: "codex" },
    ],
    order: ["codex-a", "codex-b", "codex-c"],
  });
  assert.deepEqual(
    toPlain(utils.appendOrderForConfigs(
      [
        { id: "claude-one", platform: "claude" },
        { id: "opencode-one", platform: "opencode" },
      ],
      { claude: [], codex: ["codex-one"], opencode: [] },
    )),
    { claude: ["claude-one"], codex: ["codex-one"], opencode: ["opencode-one"], grok: [], dsh: [], "kimi-code": [], zcode: [] },
  );

  utils.storeJson("valid", { ok: true });
  assert.equal(storage.get("valid"), "{\"ok\":true}");
  storage.set("broken", "{not-json");
  assert.deepEqual(toPlain(utils.readJson("broken", { fallback: true })), { fallback: true });
  assert.deepEqual(toPlain(utils.loadStoredOrder()), { claude: [], codex: [], opencode: [], grok: [], dsh: [], "kimi-code": [], zcode: [] });

  const storeSource = readProjectFile("media/config/assets/config-app-store.js");
  assert.match(storeSource, /selectedConfigPlatform: null/);
  assert.match(storeSource, /isLoading: !1/);
  assert.match(storeSource, /console\.error\("加载配置失败:", n\), e\(\{ isLoading: !1 \}\), n/);
  assert.match(storeSource, /getConfigsByPlatform: \(n\) => t\(\)\.configs\.filter/);
});

test("config navigation waits for readiness, keeps the latest target, and is consumed once", async () => {
  const { ConfigManagerPanel } = require("../../webview/configPanel") as typeof import("../../webview/configPanel");
  const harness = installConfigPanelHarness();
  const manager = new ConfigManagerPanel({ fsPath: repoRoot } as any);
  const navigationMessages = () => harness.panel.webview.postedMessages.filter(
    (message) => (message as AnyRecord).type === "config:navigate",
  );
  manager.show({ cli: "codex", configId: "first" });
  manager.show({ cli: "claude", configId: "latest" });
  assert.equal(navigationMessages().length, 0);
  await dispatchPanelMessage(harness, { type: "config:ready" });
  assert.deepEqual(navigationMessages(), [
    { type: "config:navigate", target: { cli: "claude", configId: "latest" } },
  ]);
  await dispatchPanelMessage(harness, { type: "config:ready" });
  manager.show();
  assert.equal(navigationMessages().length, 1);
  manager.show({ cli: "grok", configId: "reused" });
  assert.equal(navigationMessages().length, 2);
  assert.equal(harness.createCalls.length, 1);
  manager.reload();
  manager.show({ cli: "zcode", configId: "after-reload" });
  assert.equal(navigationMessages().length, 2);
  await dispatchPanelMessage(harness, { type: "config:ready" });
  assert.deepEqual(navigationMessages().at(-1), {
    type: "config:navigate", target: { cli: "zcode", configId: "after-reload" },
  });
  harness.disposeHandler?.();
  manager.show({ cli: "codex", configId: "cancelled" });
  manager.show();
  await dispatchPanelMessage(harness, { type: "config:ready" });
  assert.equal(navigationMessages().length, 3);
});

function createConfigNavigationHarness() {
  const source = readProjectFile("media/config/assets/config-app-ui.js");
  const effect = extractBetween(
    source,
    "c.useEffect(() => {\n      let disposed = false;",
    "\n    c.useEffect(() => {\n      if (!mobileNavigationOpen) return;",
  );
  const listeners = new Map<string, (event: AnyRecord) => void>();
  const selected: unknown[] = [];
  const initialization: string[] = [];
  let cleanup: (() => void) | undefined;
  let finishLoading: (() => void) | undefined;
  const firstLoad = new Promise<void>((resolve) => { finishLoading = resolve; });
  let loads = 0;
  const store = {
    configs: [
      { id: "shared", platform: "codex" },
      { id: "shared", platform: "claude" },
    ],
    setSelectedConfig: (id: string, platform: string) => selected.push({ id, platform }),
  };
  const fakeWindow: AnyRecord = {
    sinitekCliEnabledByName: { claude: true },
    sinitekConfigBridge: { ready: () => initialization.push("ready") },
    addEventListener: (name: string, listener: (event: AnyRecord) => void) => listeners.set(name, listener),
    removeEventListener: (name: string) => listeners.delete(name),
  };
  vm.runInNewContext(effect, {
    c: { useEffect: (callback: () => () => void) => { cleanup = callback(); } },
    e: async () => {
      initialization.push("load");
      if (loads++ === 0) await firstLoad;
    },
    t: async () => { initialization.push("init"); },
    window: fakeWindow,
    useConfigStore: { getState: () => store },
    isConfigPlatformEnabled: (platform: string, enabled: AnyRecord) => enabled[platform] !== false,
    closeMobileNavigation: () => initialization.push("close-directory"),
  });
  return {
    selected, initialization, fakeWindow, listeners,
    finishLoading: () => finishLoading?.(),
    cleanup: () => cleanup?.(),
    navigate: (target: unknown) => listeners.get("sinitek-config-navigation")?.({ detail: target }),
  };
}

test("config UI opens the exact platform/profile without activation and closes the mobile directory", async () => {
  const harness = createConfigNavigationHarness();
  assert.deepEqual(harness.initialization, ["load"]);
  harness.finishLoading();
  await delay(0);
  assert.deepEqual(harness.initialization, ["load", "init", "load", "ready"]);
  harness.navigate({ cli: "claude", configId: "shared" });
  assert.deepEqual(harness.selected, [{ id: "shared", platform: "claude" }]);
  assert.equal(harness.initialization.at(-1), "close-directory");
  harness.navigate({ cli: "codex", configId: "shared" });
  assert.deepEqual(harness.selected.at(-1), { id: "shared", platform: "codex" });
  harness.navigate({ cli: "claude", configId: "deleted" });
  harness.navigate({ cli: "grok", configId: "shared" });
  harness.navigate(null);
  harness.fakeWindow.sinitekCliEnabledByName.claude = false;
  harness.navigate({ cli: "claude", configId: "shared" });
  assert.equal(harness.selected.length, 2);
  await delay(0);
  assert.equal(harness.selected.length, 2);
  harness.cleanup();
  assert.equal(harness.listeners.size, 0);
});

test("disposed configuration UI does not acknowledge readiness after asynchronous loading", async () => {
  const harness = createConfigNavigationHarness();
  harness.cleanup();
  harness.finishLoading();
  await delay(0);
  assert.deepEqual(harness.initialization, ["load", "init", "load"]);
  assert.equal(harness.listeners.size, 0);
});

test("configuration UI asset places the shared CLI visibility control beside import and export", () => {
  const source = readProjectFile("media/config/assets/config-app-ui.js");
  const view = readProjectFile("src/webview/configView.ts");
  const panel = readProjectFile("src/webview/configPanel.ts");
  assert.match(source, /onClick: openImportModal, children: "导入" \}\),\s*be\.jsx\(CliVisibilityControl/);
  assert.match(source, /配置 CLI 可见性/);
  assert.match(source, /sinitekUpdateCliEnabled && window\.sinitekUpdateCliEnabled\(cli, value\)/);
  assert.match(view, /type: "config:updateCliEnabled", cli, enabled/);
  assert.match(panel, /message\.type === "config:updateCliEnabled"[\s\S]*?this\.updateCliEnabled\(message\.cli, message\.enabled\)/);
});

test("configuration UI asset exposes platform switching, empty/error states, and compact selectors", () => {
  const uiSource = readProjectFile("media/config/assets/config-app-ui.js");
  const cssSource = readProjectFile(`media/config/assets/${findAsset(".css")}`);
  const listPanel = extractBetween(uiSource, "// Config list panel", "const CLI_GLOBAL_SKILL_TARGETS =");
  const contentToolbar = extractBetween(uiSource, "const ConfigContentToolbar =", "// Config manager layout");
  const editorPanel = extractBetween(uiSource, "const ConfigEditorPanel =", "const { Header: jk");
  const layout = extractBetween(uiSource, "const CONFIG_MOBILE_NAVIGATION_MEDIA_QUERY", "const readConfigVscodeColor =");

  assert.match(listPanel, /H\("claude", \$\)/);
  assert.match(listPanel, /isConfigPlatformEnabled\("claude", cliEnabledByName\) \? H\("claude", \$\)/);
  assert.match(listPanel, /children: "没有已启用的 CLI"/);
  assert.doesNotMatch(listPanel, /children: "Skills 市场"/);
  assert.match(contentToolbar, /children: "Skills 市场"/);
  assert.match(listPanel, /H\("codex", w\)/);
  assert.match(listPanel, /H\("opencode", O\)/);
  assert.match(listPanel, /H\("grok", grokConfigs\)/);
  assert.match(listPanel, /H\("dsh", dshConfigs\)/);
  assert.match(listPanel, /H\("pi", piConfigs\)/);
  assert.ok(listPanel.indexOf('H("claude"') < listPanel.indexOf('H("codex"'));
  assert.ok(listPanel.indexOf('H("codex"') < listPanel.indexOf('H("opencode"'));
  assert.ok(listPanel.indexOf('H("opencode"') < listPanel.indexOf('H("grok"'));
  assert.ok(listPanel.indexOf('H("grok"') < listPanel.indexOf('H("dsh"'));
  assert.match(listPanel, /locale: \{ emptyText: "暂无配置" \}/);
  assert.match(listPanel, /children: "暂无配置可导出"/);
  assert.match(listPanel, /onClick: \(\) => I\(k\)/);
  assert.match(listPanel, /if \(!Y && !p\) B\(ae, F\)/);

  assert.match(editorPanel, /className: "config-empty-state"/);
  assert.match(editorPanel, /children: "请从左侧选择一个配置"/);
  assert.match(editorPanel, /className: "config-editor-shell config-editor-claude"/);
  assert.match(editorPanel, /className: "config-editor-shell config-editor-opencode"/);
  assert.match(editorPanel, /className: "config-editor-shell config-editor-codex"/);
  assert.match(editorPanel, /className: "config-editor-shell config-editor-dsh"/);
  assert.match(editorPanel, /O\.platform === "pi"\s*\? be.jsx\(PiConfigEditor/);
  assert.match(uiSource, /"Agent 目录（PI_CODING_AGENT_DIR）", profile.agentDir/);
  assert.doesNotMatch(editorPanel, /"Session 目录"/);
  assert.match(editorPanel, /"data-testid": "dsh-model-id"/);
  assert.match(editorPanel, /DSH_UI_MODEL_ID/);
  assert.match(layout, /config-mobile-directory-button/);
  assert.match(editorPanel, /\[claudeEditorMode, setClaudeEditorMode\] = c\.useState\("json"\)/);
  assert.match(editorPanel, /\[openCodeEditorMode, setOpenCodeEditorMode\] = c\.useState\("json"\)/);
  assert.match(editorPanel, /\[codexEditorMode, setCodexEditorMode\] = c\.useState\("toml"\)/);
  assert.match(editorPanel, /O\.platform === "claude"[\s\S]*setClaudeEditorMode\("json"\)/);
  assert.match(editorPanel, /O\.platform === "opencode"[\s\S]*setOpenCodeEditorMode\("json"\)/);
  assert.match(editorPanel, /setCodexEditorMode\("toml"\)/);
  assert.match(editorPanel, /switchClaudeEditorMode\("visual"\)/);
  assert.match(editorPanel, /switchOpenCodeEditorMode\("json"\)/);
  assert.match(editorPanel, /switchCodexEditorMode\("toml"\)/);
  assert.match(editorPanel, /const renderFixedEditorModeTabs =/);
  assert.equal(
    (editorPanel.match(/className: "config-editor-fixed-actions"/g) || []).length,
    7,
    "each config editor should render a fixed action area",
  );
  assert.equal((editorPanel.match(/renderSkillsManagerButton\(\),/g) || []).length, 8);
  assert.equal((editorPanel.match(/be\.jsx\(SkillsManagerModal,/g) || []).length, 1);
  assert.match(editorPanel, /const renderConfigEditorCardTitle =/);
  assert.equal(
    (editorPanel.match(/title: renderConfigEditorCardTitle\(/g) || []).length,
    6,
    "each config editor should render mode tabs under the card title",
  );
  assert.equal(
    (editorPanel.match(/renderFixedEditorModeTabs\(\[/g) || []).length,
    0,
    "mode tabs should only be rendered through the shared card title helper",
  );
  assert.match(editorPanel, /className: "config-editor-fixed-title"/);
  assert.match(editorPanel, /children: \[[\s\S]*?be\.jsx\("div", \{ children: W \}\)[\s\S]*?renderFixedEditorModeTabs\(H\)/);
  assert.match(editorPanel, /be\.jsx\(nh, \{[\s\S]*?className: "config-editor-fixed-mode-switch"/);
  assert.match(editorPanel, /activeKey: W\.find\(\(H\) => H\.active\)\?\.value \|\| W\[0\]\?\.value/);
  assert.match(editorPanel, /items: W\.map\(\(H\) => \(\{ key: H\.value, label: H\.label, disabled: H\.disabled \}\)\)/);
  assert.match(editorPanel, /onChange: \(H\) => \{[\s\S]*?const k = W\.find\(\(L\) => L\.value === H\);[\s\S]*?k\?\.onClick\?\.\(\);/);
  assert.match(editorPanel, /tabBarStyle: \{ margin: 0 \}/);
  assert.match(editorPanel, /alignSelf: "flex-start"/);
  const modeTabs = extractBetween(editorPanel, "const renderFixedEditorModeTabs =", "const renderConfigEditorCardTitle =");
  assert.doesNotMatch(modeTabs, /"aria-pressed":/);

  assert.match(layout, /CONFIG_MOBILE_NAVIGATION_MEDIA_QUERY = "\(max-width: 920px\)"/);
  assert.match(layout, /className: "config-mobile-directory-button"/);
  assert.match(layout, /className: mobileNavigationOpen[\s\S]*"config-app-sidebar config-app-sidebar-open"/);

  for (const selector of [
    ".config-app-workspace",
    ".config-mobile-directory-button",
    ".config-mobile-sidebar-backdrop",
    ".config-editor-shell",
    ".config-list .config-activate-radio",
  ]) {
    assert.ok(cssSource.includes(selector), `compact stylesheet should keep ${selector}`);
  }
  assert.match(uiSource, /const readConfigVscodeColor = \(\.\.\.variableNames\) => \{/);
  assert.match(uiSource, /const createConfigVscodeTheme = \(\) => \{/);
  assert.match(uiSource, /window\.getComputedStyle\(document\.documentElement\)/);
  assert.match(uiSource, /new MutationObserver\(\(\) => \{/);
  assert.match(uiSource, /observer\.observe\(document\.documentElement, themeAttributeOptions\)/);
  assert.match(uiSource, /observer\.observe\(document\.body, themeAttributeOptions\)/);
  assert.match(uiSource, /setConfigVscodeTheme\(createConfigVscodeTheme\(\)\)/);
  assert.match(uiSource, /theme: configVscodeTheme/);
  assert.doesNotMatch(uiSource, /configClayPalette|#faf9f7|#dad4c8|DM Sans/);
  assert.doesNotMatch(cssSource, /#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test("configuration UI resolves Ant Design tokens from the current VS Code theme", () => {
  const theme = loadConfigVscodeTheme({
    "--vscode-editor-background": "editor-background",
    "--vscode-foreground": "editor-foreground",
    "--vscode-descriptionForeground": "description-foreground",
    "--vscode-disabledForeground": "disabled-foreground",
    "--vscode-editorWidget-background": "widget-background",
    "--vscode-input-background": "input-background",
    "--vscode-widget-border": "widget-border",
    "--vscode-focusBorder": "focus-border",
    "--vscode-button-background": "button-background",
    "--vscode-button-hoverBackground": "button-hover-background",
    "--vscode-button-foreground": "button-foreground",
    "--vscode-textLink-foreground": "link-foreground",
    "--vscode-textLink-activeForeground": "link-active-foreground",
    "--vscode-testing-iconPassed": "success-foreground",
    "--vscode-editorWarning-foreground": "warning-foreground",
    "--vscode-editorError-foreground": "error-foreground",
    "--vscode-list-hoverBackground": "list-hover-background",
    "--vscode-list-activeSelectionBackground": "list-selection-background",
    "--vscode-list-activeSelectionForeground": "list-selection-foreground",
  });

  assert.equal(theme.algorithm, "existing-algorithm");
  assert.equal(theme.token.padding, 16);
  assert.equal(theme.token.colorPrimary, "button-background");
  assert.equal(theme.token.colorPrimaryHover, "button-hover-background");
  assert.equal(theme.token.colorText, "editor-foreground");
  assert.equal(theme.token.colorBgBase, "editor-background");
  assert.equal(theme.token.colorBorder, "widget-border");
  assert.equal(theme.components.Button.defaultBg, "input-background");
  assert.equal(theme.components.Button.primaryColor, "button-foreground");
  assert.equal(theme.components.Button.fontWeight, 500);
  assert.equal(theme.components.Tree.nodeSelectedBg, "list-selection-background");
  assert.equal(theme.components.Tree.nodeSelectedColor, "list-selection-foreground");
  assert.equal(theme.components.List.itemPaddingLG, "12px 16px");
});

test("skills manager lists global skills with copy and delete actions", () => {
  const uiSource = readProjectFile("media/config/assets/config-app-ui.js");
  const cssSource = readProjectFile(`media/config/assets/${findAsset(".css")}`);
  const skillRows = extractBetween(uiSource, "const renderSkillRows =", "const SkillsManagerModal =");

  assert.match(skillRows, /be\.jsxs\("table", \{\s+className: "skills-manager-table"/);
  assert.doesNotMatch(skillRows, /type: "checkbox"/);
  assert.match(skillRows, /className: "skills-manager-skill-line"/);
  assert.match(skillRows, /className: "skills-manager-skill-description"/);
  assert.match(skillRows, /children: skill\.description/);
  assert.match(skillRows, /children: "复制到"/);
  assert.match(skillRows, /children: "删除"/);
  assert.doesNotMatch(skillRows, /className: "skills-manager-item"/);
  assert.match(uiSource, /renderSkillRows\(r, f, setCopySkill, p\)/);
  assert.match(uiSource, /children: "打开目录"/);
  assert.match(uiSource, /children: "该目录还没有 Skills"/);
  assert.match(uiSource, /Skills 加载中\.\.\./);
  assert.match(uiSource, /width: 760/);
  assert.match(uiSource, /rootClassName: "skills-manager-modal"/);
  assert.doesNotMatch(uiSource, /MCP\(全局\)/);
  assert.doesNotMatch(uiSource, /title: "MCP 市场"/);
  assert.doesNotMatch(uiSource, /claudeSkills: C/);

  assert.match(cssSource, /\.skills-manager-table \{[\s\S]*table-layout: fixed;/);
  assert.match(cssSource, /\.skills-manager-table-check \{[\s\S]*width: 36px;/);
  assert.match(cssSource, /\.skills-manager-skill-line \{[\s\S]*display: flex;/);
  assert.match(cssSource, /\.skills-manager-skill-description \{[\s\S]*white-space: nowrap;/);
});

test("Codex, Claude, and OpenCode visual editor utilities expose stable observable contracts", () => {
  const codex = loadVisualEditorUtils(
    "// CODEX_VISUAL_EDITOR_UTILS_START",
    "// CODEX_VISUAL_EDITOR_UTILS_END",
    "CodexConfigVisualEditorUtils",
  );
  const claude = loadVisualEditorUtils(
    "// CLAUDE_VISUAL_EDITOR_UTILS_START",
    "// CLAUDE_VISUAL_EDITOR_UTILS_END",
    "ClaudeConfigVisualEditorUtils",
  );
  const openCode = loadVisualEditorUtils(
    "// OPENCODE_VISUAL_EDITOR_UTILS_START",
    "// OPENCODE_VISUAL_EDITOR_UTILS_END",
    "OpenCodeConfigVisualEditorUtils",
  );

  for (const [label, utils] of [
    ["Codex", codex],
    ["Claude", claude],
  ] as const) {
    for (const method of ["createState", "updateState", "serializeState"]) {
      assert.equal(typeof utils[method], "function", `${label} should expose ${method}`);
    }
  }
  for (const method of ["createState", "addProvider", "updateProvider", "addModel", "updateModel", "setRole", "serializeState"]) {
    assert.equal(typeof openCode[method], "function", `OpenCode should expose ${method}`);
  }

  const codexState = codex.updateState(codex.createState("", ""), {
    model: "gpt-5.1-codex",
    approvalPolicy: "never",
    sandboxMode: "workspace-write",
    webSearch: "cached",
  });
  const codexSerialized = codex.serializeState(codexState);
  assert.equal(codexSerialized.ok, true);
  assert.match(codexSerialized.content, /model = "gpt-5\.1-codex"/);
  assert.match(codexSerialized.content, /approval_policy = "never"/);

  const claudeState = claude.updateState(claude.createState({ effortLevel: "high" }), {
    model: "sonnet",
    autoCompactEnabled: "true",
  });
  const claudeSerialized = JSON.parse(claude.serializeState(claudeState).content);
  assert.equal(claudeSerialized.model, "sonnet");
  assert.equal(claudeSerialized.effortLevel, "high");
  assert.equal(claudeSerialized.autoCompactEnabled, true);

  let openCodeState = openCode.createState({});
  openCodeState = openCode.addProvider(openCodeState);
  const providerId = openCodeState.selectedProviderId;
  openCodeState = openCode.addModel(openCodeState, providerId);
  const modelId = openCodeState.selectedModelId;
  openCodeState = openCode.updateProvider(openCodeState, providerId, {
    id: "builtin",
    name: "Built In",
    npm: "@ai-sdk/openai-compatible",
    apiKeyEnv: "BUILTIN_API_KEY",
  });
  openCodeState = openCode.updateModel(openCodeState, "builtin", modelId, {
    id: "main",
    name: "Main",
  });
  openCodeState = openCode.setRole(openCodeState, "builtin", "main", "primary", true);
  const openCodeSerialized = openCode.serializeState(openCodeState);
  assert.equal(openCodeSerialized.ok, true);
  assert.equal(openCodeSerialized.config.model, "builtin/main");
  assert.equal(Object.keys(openCodeSerialized.config.provider).length, 1);
});

test("skills copy and market install expose all eight CLI targets", async () => {
  const uiSource = readProjectFile("media/config/assets/config-app-ui.js");
  assert.equal(uiSource.split("const CLI_GLOBAL_SKILL_TARGETS =").length, 2);
  const { skillTargets } = loadHtmlBridge();
  assert.deepEqual(skillTargets, [
    { id: "claude", label: "Claude" },
    { id: "opencode", label: "OpenCode" },
    { id: "grok", label: "Grok" },
    { id: "codex", label: "Codex" },
    { id: "dsh", label: "DSH" },
    { id: "kimi-code", label: "KimiCode" },
    { id: "zcode", label: "ZCode" },
    { id: "pi", label: "Pi" },
  ]);
  const { CLI_GLOBAL_SKILL_PLATFORMS } = require("../../config/cliGlobalSkills") as typeof import("../../config/cliGlobalSkills");
  assert.deepEqual(new Set(skillTargets.map(({ id }) => id)), new Set(CLI_GLOBAL_SKILL_PLATFORMS));
  const copyModal = extractBetween(uiSource, "const SkillsCopyModal =", "const SkillsMarketModal =");
  const marketModal = extractBetween(uiSource, "const SkillsMarketModal =", "const renderSkillRows =");
  assert.match(copyModal, /const targets = CLI_GLOBAL_SKILL_TARGETS\.filter\(\(item\) => item\.id !== platform\)/);
  assert.match(marketModal, /platforms: selectedTargets/);
  assert.match(marketModal, /\.\.\.CLI_GLOBAL_SKILL_TARGETS\.map\(\(target\) => be\.jsxs\("label"/);
  assert.match(marketModal, /CLI_GLOBAL_SKILL_TARGETS\.find\(\(target\) => target\.id === item\.platform\)/);
  assert.doesNotMatch(copyModal, /id: "claude"|apiKey|sk-[A-Za-z0-9]/);
  assert.doesNotMatch(marketModal, /id: "claude"|apiKey|sk-[A-Za-z0-9]/);

  const slice = uiSource.slice(uiSource.indexOf("const CLI_GLOBAL_SKILL_TARGETS ="), uiSource.indexOf("const SkillsManagerModal ="));
  const state: unknown[] = [];
  let cursor = 0;
  const effects: Array<() => void> = [];
  const copies: string[] = [];
  const installs: Array<Record<string, unknown>> = [];
  const element = (type: string, props: AnyRecord) => ({ type, props });
  const descendants = (node: AnyRecord): AnyRecord[] => {
    const children = [node.props.children].flat().filter((child) => child && typeof child === "object");
    return [node, ...children.flatMap(descendants)];
  };
  const sandbox = {
    Error,
    be: { jsx: element, jsxs: element },
    xr: "modal",
    xn: "button",
    Kt: { success: () => undefined, warning: () => undefined },
    searchLobehubSkills: async () => ({
      currentPage: 1,
      totalPages: 1,
      totalCount: 1,
      items: [{ identifier: "market-skill", name: "market-skill", description: "描述" }],
    }),
    installLobehubSkill: async (payload: Record<string, unknown>) => {
      installs.push(payload);
      return { targets: [{ platform: "dsh", name: "market-skill", status: "installed" }] };
    },
    window: { sinitekGlobalSkillTargets: skillTargets, dispatchEvent: () => undefined },
    CustomEvent: class CustomEvent {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    c: {
      useState(initial: unknown) {
        const index = cursor++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value: unknown) => {
          state[index] = typeof value === "function" ? (value as (current: unknown) => unknown)(state[index]) : value;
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
  const components = vm.runInNewContext(`${slice}\n({ SkillsCopyModal, SkillsMarketModal })`, sandbox) as {
    SkillsCopyModal: (props: AnyRecord) => AnyRecord;
    SkillsMarketModal: (props: AnyRecord) => AnyRecord;
  };
  cursor = 0;
  const copyModalNode = components.SkillsCopyModal({
    skill: { name: "example-skill", path: "/skills/example-skill" },
    platform: "claude",
    onClose: () => undefined,
    onCopy: async (_item: unknown, platform: string) => {
      copies.push(platform);
    },
  });
  const copyLabels = descendants(copyModalNode)
    .filter((node) => node.type === "label")
    .map((node) => node.props.children[1].props.children);
  assert.deepEqual(copyLabels, ["OpenCode", "Grok", "Codex", "DSH", "KimiCode", "ZCode", "Pi"]);
  const dshCopy = descendants(copyModalNode).find((node) => node.type === "label" && node.props.children[1].props.children === "DSH");
  assert.ok(dshCopy);
  dshCopy.props.children[0].props.onChange({ target: { checked: true } });
  cursor = 0;
  await components.SkillsCopyModal({
    skill: { name: "example-skill", path: "/skills/example-skill" },
    platform: "claude",
    onClose: () => undefined,
    onCopy: async (_item: unknown, platform: string) => {
      copies.push(platform);
    },
  }).props.onOk();
  assert.deepEqual(copies, ["dsh"]);

  state.length = 0;
  cursor = 0;
  const market = () => {
    cursor = 0;
    return components.SkillsMarketModal({ onClose: () => undefined });
  };
  market();
  effects[0]();
  await new Promise((resolve) => setImmediate(resolve));
  const listed = market();
  const download = descendants(listed).find((node) => node.type === "button" && node.props.children === "下载");
  assert.ok(download);
  download.props.onClick();
  const selected = market();
  const marketLabels = descendants(selected)
    .filter((node) => node.type === "label" && node.props.className === "skills-copy-target")
    .map((node) => node.props.children[1].props.children);
  assert.deepEqual(marketLabels, ["Claude", "OpenCode", "Grok", "Codex", "DSH", "KimiCode", "ZCode", "Pi"]);
  const dshInstall = descendants(selected).find((node) => node.type === "label" && node.props.children[1].props.children === "DSH");
  assert.ok(dshInstall);
  dshInstall.props.children[0].props.onChange({ target: { checked: true } });
  const install = descendants(market()).find((node) => node.type === "button" && node.props.children === "安装");
  assert.ok(install);
  assert.equal(install.props.disabled, false);
  install.props.onClick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(toPlain(installs), [{ identifier: "market-skill", platforms: ["dsh"] }]);
  assert.equal(JSON.stringify(installs).includes("apiKey"), false);
  assert.equal(JSON.stringify(copies).includes("sk-"), false);
});
