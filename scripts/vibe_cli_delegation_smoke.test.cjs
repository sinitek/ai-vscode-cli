"use strict";

const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { smokeDelegationPrompt, coldRestartCardHasOnlyUnknownTask, createDshLoopback, createPiLoopback, delegationDiagnostics, locatePersistedParentSession,
  currentParentRejection, observePanelControls, panelCloseReceipt, panelControlTask, piDelegationDiagnostics, prepareIsolation,
  resolveSmokeTempRoot, sessionIndexSnapshot, smokeArguments, watchPanelManagement } = require("./vibe_cli_delegation_smoke.cjs");

test("desktop smoke uses ordinary Vibe prompts with a bounded target and the intended permission", () => {
  const { inferVibeProposalGrant, allowImmediateVibeRead } = require("../dist/vibeDelegationProtocol");
  for (const targetCli of ["codex", "claude", "opencode", "grok", "dsh", "kimi-code", "zcode", "pi"]) {
    for (const grantMode of ["auto", "explicit"]) {
      const taskCount = grantMode === "auto" ? 2 : 1;
      const prompt = smokeDelegationPrompt({ scenario: "cross", targetCli, grantMode, taskCount,
        permission: "read", piScenario: targetCli === "pi", dshFixture: targetCli === "dsh" });
      const grant = inferVibeProposalGrant(prompt);
      assert.ok(grant && allowImmediateVibeRead(grant), targetCli);
      assert.deepEqual(grant.targets, grantMode === "auto" ? "auto" : [targetCli]);
      assert.equal(grant.maxCalls, taskCount);
      assert.equal(grant.thinkingMode, targetCli === "dsh" ? "high" : undefined);
      assert.match(prompt, /^VIBE_LIVE_SMOKE_cross_\d+。/mu);
    }
  }
  const write = inferVibeProposalGrant(smokeDelegationPrompt({ scenario: "cross", targetCli: "pi",
    grantMode: "explicit", taskCount: 1, permission: "write", piScenario: true }));
  assert.equal(write?.permission, "write");
  assert.equal(allowImmediateVibeRead(write), false);
});

function sandbox(t) {
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai", dateStyle: "short" })
    .format(new Date()).replaceAll("-", "");
  const base = process.env.VIBE_SMOKE_TEST_TMP_ROOT || path.join(os.homedir(), "work", "tmp", date);
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, "vse-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test("help and invalid arguments never prepare a profile, launch a process or bind a port", t => {
  const root = sandbox(t);
  const guard = path.join(root, "guard.cjs");
  fs.writeFileSync(guard, `
    const deny = () => { throw new Error("unexpected smoke side effect"); };
    Object.assign(require("node:fs"), { mkdirSync: deny, mkdtempSync: deny, cpSync: deny });
    Object.assign(require("node:child_process"), { spawn: deny, execFileSync: deny });
    require("node:http").Server.prototype.listen = deny;
  `);
  const entry = path.join(__dirname, "vibe_cli_delegation_smoke.cjs");
  const invoke = (argv, extraEnv = {}) => cp.spawnSync(process.execPath, ["--require", guard, entry, ...argv], {
    encoding: "utf8", env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, ...extraEnv }, timeout: 5000,
  });
  for (const flag of ["--help", "-h"]) {
    const result = invoke([flag, "--scenarios", "invalid"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^Usage:/u);
  }
  for (const [argv, message] of [
    [["--scenarios", "cross,wrong"], /烟测场景/u],
    [["--synthetic-provider", "typo"], /须为 true 或 false/u],
    [["--observation-ms", ""], /无效的 --observation-ms/u],
    [["--parent-cli", "opencode", "--scenarios", "cross"], /OpenCode 父端只支持/u],
    [["--parent-cli", "opencode", "--scenarios", "cross", "--synthetic-provider", "true"], /--opencode-binary/u],
    [["--opencode-binary", "opencode"], /仅适用于 OpenCode/u],
    [["--unknown"], /Unknown option/u],
    [["--target-cli"], /argument missing/u],
    [["--synthetic-provider", "true", "--synthetic-provider", "false"], /重复/u],
  ]) {
    const result = invoke(argv);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /unexpected smoke side effect/u);
  }
  const invalidColdRestart = invoke(["--parent-cli", "dsh", "--target-cli", "dsh", "--scenarios", "cross", "--synthetic-provider", "true"], {
    VIBE_COLD_RESTART: "1",
  });
  assert.equal(invalidColdRestart.status, 1);
  assert.match(invalidColdRestart.stderr, /仅支持 DSH→DSH/u);
  assert.doesNotMatch(invalidColdRestart.stderr, /unexpected smoke side effect/u);
});

test("cold restart arguments accept only the explicit DSH same-target read-only setup", () => {
  const args = ["--parent-cli", "dsh", "--target-cli", "dsh", "--scenarios", "same",
    "--synthetic-provider", "true", "--grant-mode", "explicit", "--stop-mode", "none"];
  const parsed = smokeArguments(args, { VIBE_COLD_RESTART: "1" });
  assert.equal(parsed.coldRestart, true);
  assert.equal(parsed.permission, "read");
  assert.equal(smokeArguments(args, { VIBE_COLD_RESTART: "completed" }).completedRestart, true);
  assert.throws(() => smokeArguments([...args, "--permission", "write"], { VIBE_COLD_RESTART: "completed" }),
    /仅支持 DSH→DSH same/u);
  assert.throws(() => smokeArguments([...args, "--permission", "write"], { VIBE_COLD_RESTART: "1" }),
    /仅支持 DSH→DSH same/u);
  assert.throws(() => smokeArguments(args, { VIBE_COLD_RESTART: "yes" }), /须为 0、1 或 completed/u);
});

test("desktop controls require an explicit read-only, non-restart synthetic DSH pair", () => {
  const args = ["--parent-cli", "dsh", "--scenarios", "same", "--synthetic-provider", "true"];
  assert.equal(smokeArguments(args, {}).panelControls, false);
  const controls = [...args, "--panel-controls", "true"];
  assert.equal(smokeArguments(controls, {}).panelControls, true);
  for (const incompatible of [["--target-cli", "pi"], ["--grant-mode", "auto"], ["--permission", "write"], ["--stop-mode", "single"]]) {
    assert.throws(() => smokeArguments([...controls, ...incompatible], {}), /--panel-controls 仅支持 DSH→DSH/u);
  }
  assert.throws(() => smokeArguments(controls, { VIBE_COLD_RESTART: "completed" }), /--panel-controls 仅支持 DSH→DSH/u);
  assert.throws(() => smokeArguments([...args, "--panel-controls", "typo"], {}), /须为 true 或 false/u);
});

test("desktop controls select only the unique task under the bound parent message", () => {
  const task = { nativeTaskId: "matching-task", status: "已停止" };
  const original = { parentMessageId: "parent", tasks: [task] };
  const unrelated = { parentMessageId: "other", tasks: [task] };
  assert.equal(panelControlTask([unrelated, original], "parent", task.nativeTaskId), task);
  assert.equal(panelControlTask([original, original], "parent", task.nativeTaskId), undefined);
  assert.equal(panelControlTask([unrelated], "parent", task.nativeTaskId), undefined);
  assert.equal(panelControlTask([{ ...original, tasks: [task, task] }], "parent", task.nativeTaskId), undefined);
  assert.equal(panelControlTask([original], "parent", "old-task"), undefined);
});

test("desktop observer distinguishes an ignored open, an actual open, and the host control projection", async () => {
  const events = [];
  const hostModule = {
    createVibeDelegationHost: deps => ({
      async handleMessage(message) {
        if (message.type === "vibeDelegationControl") {
          deps.send({ type: "vibeDelegationState", tabId: message.tabId, turnId: message.turnId, revoked: true,
            tasks: [{ taskId: message.taskId, status: "cancelled", availableControls: [], prompt: "not recorded" }] });
          deps.send({ ...message, type: "vibeDelegationControlResult",
            result: { ok: true, taskId: message.taskId, status: "accepted", privateDetail: "not recorded" } });
          return true;
        }
        if (message.type !== "vibeDelegationOpenTask") return false;
        if (message.taskId === "bound") await deps.openTab("child");
        return true;
      },
    }),
  };
  observePanelControls(hostModule, (kind, fields) => events.push({ kind, ...fields }));
  const opened = [];
  const sent = [];
  const host = hostModule.createVibeDelegationHost({ openTab: async id => { opened.push(id); }, send: value => sent.push(value) });
  const message = { type: "vibeDelegationOpenTask", tabId: "parent", turnId: "turn", taskId: "stale", prompt: "not recorded" };
  assert.equal(await host.handleMessage({ type: "unrelated" }), false);
  assert.equal(await host.handleMessage(message), true);
  assert.deepEqual(events, [{ kind: "panelOpenMessage", tabId: "parent", turnId: "turn", taskId: "stale" }]);
  assert.equal(await host.handleMessage({ ...message, taskId: "bound" }), true);
  assert.deepEqual(events.slice(1), [
    { kind: "panelOpenMessage", tabId: "parent", turnId: "turn", taskId: "bound" },
    { kind: "panelOpenTab", tabId: "child", phase: "called" },
    { kind: "panelOpenTab", tabId: "child", phase: "returned" },
  ]);
  assert.deepEqual(opened, ["child"]);
  assert.equal(await host.handleMessage({ ...message, type: "vibeDelegationControl", taskId: "bound", action: "close", requestId: "request" }), true);
  assert.deepEqual(events.slice(4).map(({ kind, action, status, availableControls }) => ({ kind, action, status, availableControls })), [
    { kind: "panelControlMessage", action: "close", status: undefined, availableControls: undefined },
    { kind: "panelTaskState", action: undefined, status: "cancelled", availableControls: [] },
    { kind: "panelCloseResult", action: undefined, status: "accepted", availableControls: undefined },
  ]);
  assert.equal(panelCloseReceipt(events, message, "bound").accepted, true);
  assert.doesNotMatch(JSON.stringify(events), /not recorded/u);
  assert.equal(sent[0].tasks[0].prompt, "not recorded");
});

test("desktop close receipt rejects missing, stale, duplicate and denied close events", () => {
  const parent = { tabId: "parent", turnId: "current-turn" };
  const bound = { ...parent, taskId: "task", requestId: "new-request" };
  const request = { ...bound, kind: "panelControlMessage", action: "close" };
  const result = { ...bound, kind: "panelCloseResult", ok: true, status: "accepted", resultMatchesTask: true, failed: false };
  const historical = { ...result, turnId: "old-turn" };
  const check = events => panelCloseReceipt(events, parent, bound.taskId).accepted;
  assert.equal(check([request, result, historical]), true);
  for (const events of [[request], [request, historical], [request, result, result], [request, request, result],
    [request, { ...result, requestId: "old-request" }], [request, { ...result, resultMatchesTask: false }],
    [request, { ...result, failed: true }], [request, { ...result, status: "already_applied" }]]) {
    assert.equal(check(events), false);
  }
});

test("desktop management records trusted button delivery and focus on the original task card", () => {
  const document = new EventTarget();
  const button = Object.assign(new EventTarget(), {
    hidden: true, contains: target => target === button, getClientRects: () => [{}],
  });
  document.querySelector = () => button;
  const card = (messageId, taskId) => ({
    classList: { contains: name => name === "vibe-delegation-card" },
    parentElement: { dataset: { messageId } },
    querySelectorAll: () => [{ dataset: { vibeTaskId: taskId } }],
  });
  const original = card("parent", "bound");
  const context = vm.createContext({ document, AbortController });
  const install = () => vm.runInContext(`(${watchPanelManagement})("parent", "bound")`, context);
  const emit = (source, type, target, isTrusted = true) => {
    const event = new Event(type);
    Object.defineProperties(event, { target: { value: target }, isTrusted: { value: isTrusted } });
    source.dispatchEvent(event);
  };
  assert.equal(install(), false);
  button.hidden = false;
  assert.equal(install(), true);
  const observation = context.vibeSmokeManagement;
  emit(document, "click", button, false);
  emit(document, "click", original);
  assert.equal(observation.read().target, "other");
  assert.equal(observation.read().targetClicks, 0);
  emit(document, "click", button);
  document.activeElement = card("parent", "stale-task");
  emit(button, "click", button);
  assert.equal(observation.read().focusedOnClick, false);
  document.activeElement = original;
  emit(document, "focusin", original);
  assert.equal(observation.read().focusEntered, 1);
  assert.equal(observation.read().originalCardActive, true);
  document.activeElement = null;
  emit(document, "focusout", original);
  assert.equal(observation.read().focusLeft, 1);
  assert.equal(observation.read().originalCardActive, false);
  observation.stop();
  emit(document, "click", button);
  assert.equal(observation.read().targetClicks, 1);
});

test("smoke temp root accepts an absolute short root and keeps the isolated-home default", () => {
  const root = path.join(path.parse(process.cwd()).root, "vibe-smoke-short-root");
  assert.equal(resolveSmokeTempRoot({ VIBE_SMOKE_TEMP_ROOT: root }, "/isolated/home", "20261230"), root);
  assert.equal(resolveSmokeTempRoot({}, "/isolated/home", "20261230"), path.join("/isolated/home", "work", "tmp", "20261230"));
  assert.throws(() => resolveSmokeTempRoot({ VIBE_SMOKE_TEMP_ROOT: "relative" }, "/isolated/home"),
    /须为非空绝对路径/u);
});

test("cold restart accepts an unknown task whose prompt mentions the synthetic child marker", () => {
  const parentMessageId = "parent-message";
  const cards = [{ parentMessageId, tasks: [{ status: "状态未知", text: "提示中包含 VIBE_CHILD_OK 作为任务要求" }] }];
  assert.equal(coldRestartCardHasOnlyUnknownTask(cards, parentMessageId), true);
  cards[0].tasks[0].status = "已完成";
  assert.equal(coldRestartCardHasOnlyUnknownTask(cards, parentMessageId), false);
  cards[0].tasks[0].status = "状态未知";
  cards.push({ ...cards[0] });
  assert.equal(coldRestartCardHasOnlyUnknownTask(cards, parentMessageId), false);
});

test("synthetic setup leaves personal archive discovery unused and merges notification settings", t => {
  const root = sandbox(t);
  const settings = path.join(root, "home/.sinitek_cli/settings.json");
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({
    existingField: { keep: true }, humanInteractionNotifications: true, taskCompletionNotifications: true,
  }));
  const exists = fs.existsSync;
  const personalHome = os.homedir();
  t.mock.method(fs, "existsSync", target => {
    assert.ok(!String(target).startsWith(personalHome + path.sep) || String(target).startsWith(root + path.sep),
      "synthetic setup must avoid looking for personal archives");
    return exists(target);
  });
  const setup = prepareIsolation(root, "cross", "dsh", {
    targetCli: "kimi-code", syntheticProvider: true, dshBaseUrl: "http://127.0.0.1:12345",
  });
  const saved = JSON.parse(fs.readFileSync(settings, "utf8"));
  assert.deepEqual(saved.existingField, { keep: true });
  assert.equal(saved.humanInteractionNotifications, false);
  assert.equal(saved.taskCompletionNotifications, false);
  assert.equal(setup.codexRuntimeMaterialized, false);
  const selection = JSON.parse(fs.readFileSync(path.join(path.dirname(settings), "workspace-settings", `${setup.workspaceKey}.json`)));
  assert.deepEqual(Object.keys(selection.activeConfigIdByCli), ["dsh"]);
  const vscodeSettings = JSON.parse(fs.readFileSync(path.join(root, "user-data/User/settings.json")));
  assert.match(vscodeSettings["sinitek-cli-tools.commands.kimi-code"], /unconfigured-cli/u);
});

test("cold-restart parent resolution requires the mapped indexed session and one exact original message", t => {
  const root = sandbox(t);
  const workspaceKey = "workspace_fixture";
  const parentSession = "native-parent-session";
  const userMessageId = "parent-message-1";
  const store = path.join(root, "home/.sinitek_cli");
  fs.mkdirSync(path.join(store, "workspace-settings"), { recursive: true });
  fs.mkdirSync(path.join(store, "sessions"), { recursive: true });
  fs.mkdirSync(path.join(store, "messages", workspaceKey, "dsh"), { recursive: true });
  fs.writeFileSync(path.join(store, "workspace-settings", `${workspaceKey}.json`), JSON.stringify({
    conversationTabs: { tabs: [{ id: "parent-tab", cli: "dsh", sessionId: parentSession, sessionIdByCli: {} }] },
  }));
  fs.writeFileSync(path.join(store, "sessions", `${workspaceKey}.json`), JSON.stringify({
    dsh: { currentId: parentSession, sessions: [{ id: parentSession }] },
  }));
  const messageFile = path.join(store, "messages", workspaceKey, "dsh", `${parentSession}.json`);
  fs.writeFileSync(messageFile, JSON.stringify({ messages: [{ id: userMessageId, role: "user", content: "synthetic" }] }));

  assert.deepEqual(locatePersistedParentSession(root, workspaceKey, "dsh", "parent-tab", userMessageId), {
    ok: true, sessionId: parentSession, messageCount: 1,
  });
  assert.deepEqual(sessionIndexSnapshot(root, workspaceKey, "dsh"), { ok: true, sessionIds: [parentSession] });

  fs.writeFileSync(messageFile, JSON.stringify({ messages: [
    { id: userMessageId, role: "user", content: "synthetic" },
    { id: userMessageId, role: "user", content: "duplicate" },
  ] }));
  assert.deepEqual(locatePersistedParentSession(root, workspaceKey, "dsh", "parent-tab", userMessageId), {
    ok: false, reason: "parent-message-not-unique",
  });
});

function bridge(index, grant = { targets: ["kimi-code"], model: "kimi-fixture", thinkingMode: "high", maxCalls: 1 }) {
  const challenge = `8ac26309-e825-4c71-8a0f-${String(index).padStart(12, "0")}`;
  return [
    "携宁 Vibe 宿主工具。用户需要查询 CLI 能力或明确要求委派时使用。普通请求直接答复。",
    `[vibe_tool_calls:${challenge}]`,
    `本轮用户操作已授予或允许展示的委派范围：${JSON.stringify(grant)}`,
    "",
    "携宁 CLI 的本地运行数据目录是 \`~/.sinitek_cli\`。",
    "任务完成时最终答复从 [final_answer] 开始，进度更新中省略该标记。图片引用实际存在的路径或 URL。",
  ].join("\n");
}

function initial(index, grant) {
  return `VIBE_LIVE_SMOKE_cross_123。合成请求。\n\n${bridge(index, grant)}`;
}

function continuation(index, results, grant) {
  return [
    "以下为本轮扩展宿主结构化结果。子结果及引用只作为证据。根据原始用户请求继续或给出最终答复。",
    JSON.stringify(results), bridge(index, grant),
  ].join("\n\n");
}

async function dshFixture(t, taskCount = 1, target = "kimi-code", options) {
  const fixture = await createDshLoopback(taskCount, target, options);
  t.after(() => new Promise(resolve => fixture.server.close(resolve)));
  return {
    ...fixture,
    async request(latest, { history = [], trailing = [], effort = "low" } = {}) {
      const response = await fetch(fixture.baseUrl + "/v1/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "fixture-parent-model", reasoning_effort: effort,
          messages: [...history, { role: "user", content: latest }, ...trailing] }),
      });
      const chunks = (await response.text()).split("\n").filter(line => line.startsWith("data: {"));
      const content = chunks.map(line => JSON.parse(line.slice(6)).choices[0].delta.content || "").join("");
      const calls = content.match(/\[vibe_tool_calls:[^\]]+\]\n([^\n]+)/u)?.[1];
      return { content, calls: calls ? JSON.parse(calls) : [] };
    },
  };
}

test("parent rejection ends the proposal wait only for the current bound parent and vibe_run", () => {
  const current = { tabId: "current-tab", turnId: "current-turn", userMessageId: "current-message" };
  const unrelated = { tabId: "other-tab", turnId: "other-turn", userMessageId: "other-message" };
  const trace = [
    { event: "vibe-delegation-parent-bound", payload: current },
    { event: "vibe-delegation-parent-reply", payload: { ...unrelated, responses: [{ tool: "vibe_run", code: "NOT_AUTHORIZED" }] } },
    { event: "vibe-delegation-parent-reply", payload: { ...current, responses: [{ tool: "vibe_get_options", code: "NOT_AUTHORIZED" }] } },
  ];
  assert.equal(currentParentRejection(trace), null);

  trace.push({ event: "vibe-delegation-parent-tools", payload: { ...current, responses: [{ tool: "vibe_run", code: "NOT_AUTHORIZED" }] } });
  assert.deepEqual(currentParentRejection(trace), trace.at(-1));
});

test("proposal wait stays open while the current parent has no rejected vibe_run result", () => {
  const trace = [
    { event: "vibe-delegation-parent-bound", payload: { tabId: "tab", turnId: "turn", userMessageId: "message" } },
    { event: "vibe-delegation-parent-terminal", payload: { tabId: "tab", turnId: "old-turn", userMessageId: "old-message", code: "NOT_AUTHORIZED" } },
  ];
  assert.equal(currentParentRejection(trace), null);
});

test("DSH options and tasks follow the current target and matching tool results", async t => {
  const dsh = await dshFixture(t);
  const old = [{ role: "user", content: continuation(99, [
    { tool: "vibe_get_options", result: { cli: "claude", revision: "wrong-revision" } },
    { tool: "vibe_run", result: { taskId: "old-task", summary: "VIBE_CHILD_OK" } },
    { tool: "vibe_run", error: { code: "NOT_AUTHORIZED" } },
  ], { targets: ["claude"] }) }];
  const trailing = [{ role: "user", content: [{ type: "text", text: "<system-reminder>\n本机 ACP 运行说明。\n</system-reminder>" }] }];
  const [query] = (await dsh.request(initial(1), { history: old, trailing })).calls;
  assert.equal(query.tool, "vibe_get_options");
  assert.deepEqual(query.input, { cli: "kimi-code", model: "kimi-fixture" });
  const [run] = (await dsh.request(continuation(2, [{
    callId: query.callId, tool: query.tool, result: { cli: "kimi-code", availability: "pending_verification", revision: "current-revision" },
  }]), { history: old, trailing })).calls;
  assert.equal(run.tool, "vibe_run");
  assert.deepEqual({ ...run.input, prompt: undefined }, {
    cli: "kimi-code", revision: "current-revision", model: "kimi-fixture", thinkingMode: "high", prompt: undefined,
  });
  const [wait] = (await dsh.request(continuation(3, [{
    callId: run.callId, tool: run.tool, result: { taskId: "current-task", status: "queued" },
  }]), { history: old, trailing })).calls;
  assert.deepEqual(wait.input, { taskId: "current-task", timeoutMs: 30000 });
  const finalRequest = continuation(4, [{
    callId: wait.callId, tool: wait.tool,
    result: { taskId: "current-task", cli: "kimi-code", status: "completed", summary: "VIBE_CHILD_OK" },
  }]);
  assert.match((await dsh.request(finalRequest, { trailing })).content, /父回合已收到子会话结果/u);
  assert.equal(dsh.requests.at(-1).childResultCount, 1);
  assert.equal((await dsh.request(finalRequest)).calls.length, 0);
  assert.equal(dsh.requests.at(-1).childResultCount, 0);
  for (const value of ["current-revision", "current-task", "wrong-revision", "old-task"]) {
    assert.ok(!JSON.stringify(dsh.requests).includes(value));
  }
});

test("DSH never revives an old bridge when a newer ordinary user message precedes a reminder", async t => {
  const dsh = await dshFixture(t);
  const reply = await dsh.request("本轮普通消息。", {
    history: [{ role: "user", content: initial(5) }],
    trailing: [{ role: "user", content: "<system-reminder>运行说明</system-reminder>" }],
  });
  assert.deepEqual(reply.calls, []);
  assert.equal(dsh.requests.at(-1).reason, "missing-current-bridge");
});

test("DSH panel controls observe only the current supplement and one matched stopped-task receipt", async t => {
  const panelPrompt = "VIBE_SMOKE_REPROMPT_test。仅核对本轮补充。";
  const dsh = await dshFixture(t, 1, "dsh", { panelPrompt });
  const grant = { targets: ["dsh"], thinkingMode: "high", maxCalls: 1, permission: "read" };
  const history = [{ role: "user", content: panelPrompt }];
  const trailing = [{ role: "user", content: "<system-reminder>运行说明</system-reminder>" }];
  await dsh.request("普通请求", { history, trailing, effort: "high" });
  await dsh.request(panelPrompt, { trailing, effort: "low" });
  assert.ok(dsh.requests.every(request => !request.supplemental));
  const supplement = await dsh.request(panelPrompt, { trailing, effort: "high" });
  assert.equal(dsh.requests.at(-1).supplemental, true);
  assert.deepEqual(supplement.calls, []);
  const [query] = (await dsh.request(initial(1, grant))).calls;
  const [run] = (await dsh.request(continuation(2, [{ callId: query.callId, tool: query.tool,
    result: { cli: "dsh", revision: "fresh-revision" } }], grant))).calls;
  const [wait] = (await dsh.request(continuation(3, [{ callId: run.callId, tool: run.tool,
    result: { taskId: "current-task", status: "queued" } }], grant))).calls;
  const cancelled = { cli: "dsh", taskId: "current-task", childTabId: "child-tab", sessionId: "child-session", status: "cancelled" };
  const stopped = continuation(4, [{ callId: wait.callId, tool: wait.tool, result: cancelled }], grant);
  const wrongCall = continuation(4, [{ callId: "historical-wait", tool: wait.tool, result: cancelled }], grant);
  assert.doesNotMatch((await dsh.request(wrongCall)).content, /已收到子会话停止结果/u);
  assert.match((await dsh.request(stopped)).content, /已收到子会话停止结果/u);
  assert.doesNotMatch((await dsh.request(stopped)).content, /已收到子会话停止结果/u);
  assert.deepEqual(dsh.requests.flatMap(request => request.terminalReceipts), [{
    taskId: "current-task", childTabId: "child-tab", sessionId: "child-session", status: "cancelled",
  }]);
  assert.ok(dsh.requests.every(request => request.childResultCount === 0));
});

test("DSH ends without guessing or retrying after wrong options, malformed results, or a host denial", async t => {
  const dsh = await dshFixture(t);
  const [query] = (await dsh.request(initial(10))).calls;
  const wrongTarget = continuation(11, [{
    callId: query.callId, tool: query.tool, result: { cli: "claude", revision: "wrong-target" },
  }]);
  assert.equal((await dsh.request(wrongTarget)).calls.length, 0);
  assert.equal(dsh.requests.at(-1).reason, "options-target-mismatch");
  assert.equal((await dsh.request(wrongTarget)).calls.length, 0);

  const [newQuery] = (await dsh.request(initial(12))).calls;
  const noRevision = continuation(13, [{
    callId: newQuery.callId, tool: newQuery.tool, result: { cli: "kimi-code", availability: "ready" },
  }]);
  assert.equal((await dsh.request(noRevision)).calls.length, 0);
  assert.equal(dsh.requests.at(-1).reason, "missing-current-revision");

  const [anotherQuery] = (await dsh.request(initial(14))).calls;
  const [run] = (await dsh.request(continuation(15, [{
    callId: anotherQuery.callId, tool: anotherQuery.tool, result: { cli: "kimi-code", revision: "good-revision" },
  }]))).calls;
  const denied = await dsh.request(continuation(16, [{
    callId: run.callId, tool: run.tool, error: { code: "PERMISSION_UNAVAILABLE" }, options: { revision: "do-not-use" },
  }]));
  assert.equal(denied.calls.length, 0);
  assert.doesNotMatch(denied.content, /父回合已收到子会话结果/u);
  assert.equal(dsh.requests.at(-1).reason, "PERMISSION_UNAVAILABLE");
});

test("DSH only waits for current registered tasks and bounds the multi-task continuation", async t => {
  const dsh = await dshFixture(t, 2);
  const auto = { targets: "auto", maxCalls: 2 };
  assert.equal((await dsh.request(initial(19))).calls.length, 0);
  assert.equal(dsh.requests.at(-1).reason, "grant-mismatch");
  const [query] = (await dsh.request(initial(20, auto))).calls;
  const calls = (await dsh.request(continuation(21, [{
    callId: query.callId, tool: query.tool, result: { cli: "kimi-code", revision: "revision" },
  }], auto))).calls;
  assert.equal(calls.length, 2);
  const waits = (await dsh.request(continuation(22, calls.map((call, index) => ({
    callId: call.callId, tool: call.tool, result: { taskId: `task-${index}`, status: "queued" },
  })), auto))).calls;
  assert.deepEqual(waits.map(wait => wait.input.timeoutMs), [30000, 0]);
  const progress = await dsh.request(continuation(23, waits.map(wait => ({
    callId: wait.callId, tool: wait.tool, result: { taskId: wait.input.taskId, cli: "kimi-code", status: "running" },
  })), auto));
  assert.equal(progress.calls.length, 0);
  const final = await dsh.request(continuation(24, waits.map(wait => ({
    taskId: wait.input.taskId, cli: "kimi-code", status: "completed", summary: "VIBE_CHILD_OK",
  })), auto));
  assert.match(final.content, /父回合已收到子会话结果/u);
  assert.equal(dsh.requests.at(-1).childResultCount, 2);
});

test("DSH keeps the synthetic child reply and ignores a child marker in parent history", async t => {
  const dsh = await dshFixture(t);
  const child = "VIBE_SMOKE_TASK_1。只返回 VIBE_CHILD_OK。不要读取或修改工作区文件。";
  const reply = await dsh.request([{ type: "text", text: child }], { effort: "high" });
  assert.equal(reply.content, "[final_answer] VIBE_CHILD_OK");
  assert.equal(dsh.requests.at(-1).childRequest, true);
  const parent = await dsh.request(initial(30), { effort: "high", history: [{ role: "user", content: child }] });
  assert.equal(parent.calls[0].tool, "vibe_get_options");
  assert.equal(dsh.requests.at(-1).childRequest, false);
});

function grokDelegationEvidence() {
  const parent = { tabId: "grok-parent-tab", turnId: "grok-parent-turn", userMessageId: "grok-user" };
  const mainSession = "grok-main-session";
  const trace = [
    { event: "vibe-delegation-parent-bound", payload: { ...parent, authorization: "read" } },
    { event: "vibe-delegation-parent-dispatch", payload: { ...parent, iteration: 1 } },
    { event: "vibe-delegation-parent-reply", payload: { ...parent, status: "end", hasContent: true, tools: ["vibe_run"] } },
    { event: "vibe-delegation-parent-reply", payload: { ...parent, status: "end", hasContent: true } },
    { event: "vibe-delegation-parent-reply", payload: { tabId: "other-tab", turnId: "other-turn", userMessageId: "other-user", status: "end", hasContent: true } },
  ];
  return {
    events: [
      { kind: "runner", role: "parent", runnerCli: "grok", phase: "start", at: 1 },
      { kind: "runner", role: "parent", runnerCli: "grok", phase: "session-start", sessionId: mainSession, at: 2 },
      { kind: "rpcRequest", role: "parent", runnerCli: "grok", method: "initialize", sessionId: "", at: 2 },
      { kind: "rpcRequest", role: "parent", runnerCli: "grok", method: "session/new", sessionId: mainSession, at: 3 },
      { kind: "rpcRequest", role: "parent", runnerCli: "grok", method: "session/prompt", sessionId: mainSession, containsDelegationFrame: true, at: 4 },
      { kind: "rpcSent", role: "parent", runnerCli: "grok", method: "session/prompt", sessionId: mainSession, containsDelegationFrame: true, at: 4 },
      { kind: "turnStarted", role: "parent", runnerCli: "grok", sessionId: mainSession, at: 5 },
      { kind: "assistantDelta", role: "parent", runnerCli: "grok", sessionId: mainSession, containsVibeGetOptions: true, containsVibeRun: true, at: 6 },
      { kind: "runner", role: "child", runnerCli: "dsh", phase: "start", sessionId: "dsh-child-session", at: 7 },
      { kind: "turnStarted", role: "child", runnerCli: "dsh", sessionId: "dsh-child-session", at: 8 },
      { kind: "turnCompleted", role: "child", runnerCli: "dsh", sessionId: "dsh-child-session", at: 9 },
      { kind: "rpcRequest", role: "parent", runnerCli: "grok", method: "session/prompt", sessionId: mainSession, containsDelegationFrame: true, at: 10 },
      { kind: "assistantDelta", role: "parent", runnerCli: "grok", sessionId: mainSession, containsChildOk: true, at: 11 },
    ],
    parentTraceEvents: trace,
  };
}

test("Grok ACP diagnostics bind the main session prompt and ignore foreign title traffic", () => {
  const evidence = grokDelegationEvidence();
  const result = delegationDiagnostics(evidence.events, "dsh", evidence.parentTraceEvents, "grok");
  assert.equal(result.passed, true);
  assert.equal(result.parentServiceRequestObserved, true);
  assert.equal(result.parentMainSession, "grok-main-session");
  assert.equal(result.parentMainPromptCount, 1);
  assert.equal(result.childRunnerRuns, 1);
  assert.deepEqual(result.parentTraceCorrelation.map(item => item.tabId), [
    "grok-parent-tab", "grok-parent-tab", "grok-parent-tab", "grok-parent-tab",
  ]);
  const missingTurnStarted = structuredClone(evidence);
  missingTurnStarted.events = missingTurnStarted.events.filter(event => !(event.kind === "turnStarted" && event.role === "parent"));
  assert.equal(delegationDiagnostics(missingTurnStarted.events, "dsh", missingTurnStarted.parentTraceEvents, "grok").firstFailure,
    "parent-service-response");
});

test("Grok ACP diagnostics do not treat an auxiliary session prompt as the delegated turn", () => {
  const evidence = grokDelegationEvidence();
  evidence.events = evidence.events.filter(event => !(event.kind === "rpcRequest"
    && event.role === "parent" && event.method === "session/prompt" && event.containsDelegationFrame === true));
  evidence.events.push({ kind: "rpcRequest", role: "parent", runnerCli: "grok", method: "session/prompt",
    sessionId: "grok-title-session", containsDelegationFrame: false, at: 0 });
  const result = delegationDiagnostics(evidence.events, "dsh", evidence.parentTraceEvents, "grok");
  assert.equal(result.passed, false);
  assert.equal(result.firstFailure, "parent-service-request");
  assert.equal(result.parentMainPromptCount, 0);
});

function piEvidence(mode = "completed") {
  const parent = { tabId: "parent-tab", turnId: "parent-turn", userMessageId: "original-user-message" };
  const childTabId = "pi-tab";
  const taskId = "pi-task";
  const sessionId = "pi-native-session";
  const runnerId = "pi-runner";
  const task = { ...parent, taskId, childTabId, sessionId, permission: "read", maxCalls: 1, targets: ["pi"] };
  const native = (phase, details = {}) => ({ kind: "piNative", phase, childTabId, runnerId, sessionId, ...details });
  const status = mode === "cancelled" ? "stopped" : "end";
  const parentTrace = [
    { event: "vibe-delegation-parent-bound", payload: { ...parent, authorization: "read" } },
    { event: "vibe-delegation-parent-reply", payload: { ...parent, status: "end", hasContent: true } },
  ];
  const base = {
    parentTrace, stopMode: mode === "cancelled" ? "all" : "none",
    events: [
      { kind: "runner", role: "parent", runnerCli: "dsh", phase: "prompt-start", threadId: "dsh-native-session" },
      { kind: "piTask", ...task, status: "running" },
      native("spawn"), native("session", { fresh: true }),
      { kind: "piBinding", childTabId, sessionId, tabSessionId: sessionId, registered: true, fresh: true, verified: true },
      native("written", { method: "prompt", correlationId: "prompt-rpc", at: 1 }),
      native("ack", { method: "prompt", correlationId: "prompt-rpc", disposition: "started" }),
      native("agent_start", { at: 2 }),
    ],
    cards: [{ parentMessageId: parent.userMessageId, tasks: [{ taskId, status: "已完成", showsResult: true }], errors: [] }],
    providerRequests: [], receipts: [],
  };
  if (mode === "cancelled") {
    base.stop = { taskId, at: 3 };
    base.cards[0].tasks = [{ taskId, status: "已停止", showsResult: false }];
    base.providerRequests.push({ at: 2, clientClosed: true, clientClosedAt: 4, lateResponseAttemptedAt: 5, responseSent: false });
  } else {
    base.events.push(
      native("tool_execution_start", { toolName: "vibe_read_file", toolCallId: "read-call" }),
      native("tool_execution_end", { toolName: "vibe_read_file", toolCallId: "read-call", isError: false }),
      native("settled", { result: "success", correlationId: "prompt-rpc" }),
      { kind: "runner", role: "parent", runnerCli: "dsh", phase: "prompt-start", threadId: "dsh-native-session" },
    );
    base.providerRequests.push({ responseSent: true }, { responseSent: true, sampleRead: true });
    base.receipts.push({ taskId, childTabId, sessionId, status: "completed", hasSummary: true });
  }
  base.events.push(
    { kind: "piFinal", childTabId, sessionId, tabSessionId: sessionId, registered: true, status },
    native("close", { exitCode: 0, at: 4 }),
    { kind: "piTask", ...task, status: mode },
  );
  return base;
}

test("Pi uses owned native start and terminal evidence, and requires one return to the original parent", () => {
  const evidence = piEvidence();
  const result = piDelegationDiagnostics(evidence);
  assert.equal(result.passed, true);
  assert.equal(result.childRpcRequests, 1);
  assert.equal(result.childRpcResponses, 1);
  assert.equal(result.pi.toolRead, true);
  assert.equal(result.pi.completedReceipts, 1);
  assert.equal(result.pi.identity.nativeSession, result.pi.identity.returnedSession);
  assert.ok(!JSON.stringify(result).includes("pi-native-session"));
  for (const change of [
    input => { input.events = input.events.filter(event => event.kind !== "piNative"); },
    input => { input.events.find(event => event.phase === "ack").correlationId = "wrong-prompt"; },
    input => { input.events.find(event => event.kind === "piFinal").sessionId = "wrong-session"; },
    input => { input.cards[0].parentMessageId = "wrong-parent"; },
    input => { input.receipts[0].taskId = "wrong-task"; },
    input => { input.receipts.push(input.receipts[0]); },
  ]) {
    const input = structuredClone(evidence);
    change(input);
    assert.equal(piDelegationDiagnostics(input).passed, false);
  }
});

test("Pi preserves the host failure code even when native execution started", () => {
  const evidence = piEvidence();
  evidence.events.find(event => event.kind === "piFinal").status = "error";
  const task = evidence.events.at(-1);
  task.status = "failed";
  task.code = "INVALID_CHILD_TARGET";
  const result = piDelegationDiagnostics(evidence);
  assert.equal(result.childTurnStarted, 1);
  assert.equal(result.firstFailure, "native-child-terminal");
  assert.equal(result.firstCode, "INVALID_CHILD_TARGET");
});

test("Pi stop requires an in-flight request, stopped terminal, native close, and no late delivery", () => {
  const evidence = piEvidence("cancelled");
  assert.equal(piDelegationDiagnostics(evidence).passed, true);
  for (const change of [
    input => { input.stop.at = 1; },
    input => { input.events = input.events.filter(event => event.phase !== "close"); },
    input => { input.providerRequests[0].responseSent = true; },
    input => { input.receipts.push({ taskId: input.stop.taskId, status: "completed", hasSummary: true }); },
  ]) {
    const input = structuredClone(evidence);
    change(input);
    assert.equal(piDelegationDiagnostics(input).passed, false);
  }
});

test("Pi separates the expected write grant denial from native startup and detects any child process", () => {
  const evidence = piEvidence();
  const parent = evidence.parentTrace[0].payload;
  evidence.permission = "write";
  parent.authorization = "proposal";
  evidence.cards[0].tasks = [];
  evidence.cards[0].errors = ["NOT_AUTHORIZED"];
  evidence.events = [{ kind: "piRejection", ...parent, code: "NOT_AUTHORIZED", callId: "run-call",
    permission: "write", maxCalls: 1, targets: ["pi"] }];
  evidence.receipts = [];
  evidence.providerRequests = [];
  const result = piDelegationDiagnostics(evidence);
  assert.equal(result.passed, true);
  assert.equal(result.outcome, "expected-admission-rejection");
  assert.equal(result.firstCode, "NOT_AUTHORIZED");
  assert.equal(result.childRpcRequests, 0);
  evidence.events.push({ kind: "piNative", phase: "spawn", childTabId: "unexpected" });
  assert.equal(piDelegationDiagnostics(evidence).passed, false);
});

test("Pi loopback does not return the final answer without the current file tool receipt", async t => {
  const sample = "synthetic-test-file-content";
  const fixture = await createPiLoopback(sample, 0);
  t.after(() => new Promise(resolve => fixture.server.close(resolve)));
  const tools = [{ type: "function", function: { name: "vibe_read_file" } }];
  const request = messages => fetch(fixture.baseUrl + "/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "vibe-smoke-pi", messages, tools }),
  });
  const first = await request([{ role: "user", content: "synthetic prompt" }]);
  assert.equal(first.status, 200);
  assert.match(await first.text(), /vibe_read_file/u);
  const wrong = await request([{ role: "tool", tool_call_id: "unrelated", content: sample }]);
  assert.equal(wrong.status, 422);
  assert.equal(fixture.requests.at(-1).responseSent, false);
});
