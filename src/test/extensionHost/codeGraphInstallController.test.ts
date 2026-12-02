import test = require("node:test");
import assert = require("node:assert/strict");
import { createCodeGraphInstallController } from "../../extensionHost/codeGraphInstallController";
import type { CodeGraphStatus } from "../../cli/codegraphStatus";

const ready: CodeGraphStatus = { cliInstalled: true, mcpConfigured: true, workspaceIndexed: true, ready: true };
const pending: CodeGraphStatus = { cliInstalled: false, mcpConfigured: false, workspaceIndexed: false, ready: false };

function fixture(options: { workspace?: string; statuses?: CodeGraphStatus[]; selection?: string; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {}) {
  const statusQueue = [...(options.statuses ?? [pending, pending])];
  const calls: { inspected: Array<string | null>; terminals: Array<{ name?: string; cwd?: string | { fsPath: string }; shellPath?: string }>; terminalEvents: string[]; messages: string[]; warnings: string[]; posts: number; logs: Record<string, unknown>[]; timers: Array<() => void>; cleared: unknown[]; times: number[] } = {
    inspected: [], terminals: [], terminalEvents: [], messages: [], warnings: [], posts: 0, logs: [], timers: [], cleared: [], times: [],
  };
  let currentTime = 100;
  const controller = createCodeGraphInstallController({
    resolveWorkspaceCwd: () => options.workspace,
    inspectStatus: (root) => { calls.inspected.push(root); return statusQueue.shift() ?? pending; },
    showWarningMessage: async (message, _options, action) => { calls.warnings.push(message); return options.selection ?? action; },
    showInformationMessage: (message) => { calls.messages.push(message); },
    createTerminal: (terminalOptions) => { calls.terminals.push(terminalOptions); return { show: () => calls.terminalEvents.push("show"), sendText: (text: string) => calls.terminalEvents.push(`send:${text}`) } as never; },
    postPanelState: async () => { calls.posts++; },
    translate: (key, values) => `${key}${values?.command ? `:${values.command}` : ""}`,
    logInstall: (payload) => calls.logs.push(payload),
    homeDir: () => "/home/test",
    platform: options.platform,
    env: options.env,
    now: () => { calls.times.push(currentTime); return currentTime; },
    setInterval: (callback: () => void, delay: number) => { assert.equal(delay, 2000); calls.timers.push(callback); return calls.timers.length as never; },
    clearInterval: (timer: ReturnType<typeof setInterval>) => { calls.cleared.push(timer); },
  });
  return { calls, controller, advance: (ms: number) => { currentTime += ms; } };
}

test("CodeGraph install controllers keep state and timers instance-local", async () => {
  const first = fixture({ workspace: "/work/one" });
  const second = fixture({ workspace: "/work/two" });
  await first.controller.install();
  assert.equal(first.controller.isInstalling(), true);
  assert.equal(second.controller.isInstalling(), false);
  assert.deepEqual(first.calls.terminalEvents, ["show", "send:npm install -g @colbymchenry/codegraph@latest && codegraph install --target codex --location global && codegraph init"]);
  assert.equal(first.calls.inspected.length, 2);
  assert.deepEqual(first.calls.times, [100, 100]);
});

test("ready, missing workspace and dismissed confirmation don't open terminals", async () => {
  const alreadyReady = fixture({ workspace: "/work", statuses: [ready] });
  await alreadyReady.controller.install();
  assert.equal(alreadyReady.calls.posts, 1);
  assert.equal(alreadyReady.calls.warnings.length, 0);

  const noWorkspace = fixture({ statuses: [{ ...pending, cliInstalled: true, mcpConfigured: true }] });
  await noWorkspace.controller.install();
  assert.deepEqual(noWorkspace.calls.messages, ["installNeedsWorkspace"]);

});

test("explicit cancellation and Windows terminal shell preserve confirmation behavior", async () => {
  const canceled = fixture({ workspace: "/work", selection: "Cancel" });
  await canceled.controller.install();
  assert.equal(canceled.calls.terminals.length, 0);
  assert.equal(canceled.calls.inspected.length, 1);

  const windows = fixture({ workspace: "/work", platform: "win32", env: { ComSpec: "C:\\Windows\\cmd.exe" } });
  await windows.controller.install();
  assert.equal(windows.calls.terminals[0]?.shellPath, "C:\\Windows\\cmd.exe");

  const windowsDefault = fixture({ workspace: "/work", platform: "win32", env: {} });
  windowsDefault.controller.createTerminal("test", "/work");
  assert.equal(windowsDefault.calls.terminals[0]?.shellPath, "cmd.exe");
});

test("immediate completion and no-workspace completion stop polling", async () => {
  const immediate = fixture({ workspace: "/work", statuses: [pending, ready] });
  await immediate.controller.install();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(immediate.controller.isInstalling(), false);
  assert.equal(immediate.calls.cleared.length, 1);
  assert.ok(immediate.calls.messages.includes("installReady"));
  assert.equal(immediate.calls.inspected.length, 2);

  const globalComplete = fixture({ statuses: [pending, { ...pending, cliInstalled: true, mcpConfigured: true }] });
  await globalComplete.controller.install();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(globalComplete.controller.isInstalling(), false);
  assert.ok(!globalComplete.calls.messages.includes("installReady"));
});

test("installation without a workspace uses the home directory terminal fallback", async () => {
  const noWorkspace = fixture({ statuses: [pending, pending] });
  await noWorkspace.controller.install();
  assert.equal(noWorkspace.calls.terminals[0]?.cwd, "/home/test");
  assert.ok(!noWorkspace.calls.logs[0]?.initializeWorkspace);
  assert.equal(noWorkspace.calls.inspected[0], null);
});

test("polling checks progress every two seconds and stops at fifteen minutes", async () => {
  const polling = fixture({ workspace: "/work", statuses: [pending, pending, ready] });
  await polling.controller.install();
  polling.advance(2000);
  polling.calls.timers[0]?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(polling.controller.isInstalling(), false);
  assert.equal(polling.calls.inspected.length, 3);
  assert.equal(polling.calls.cleared.length, 1);

  const timeout = fixture({ workspace: "/work" });
  await timeout.controller.install();
  timeout.advance(15 * 60 * 1000);
  timeout.calls.timers[0]?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(timeout.controller.isInstalling(), false);
  assert.equal(timeout.calls.cleared.length, 1);
  assert.ok(timeout.calls.warnings.includes("installTimeout"));
  assert.equal(timeout.calls.times.length, 3);
});
