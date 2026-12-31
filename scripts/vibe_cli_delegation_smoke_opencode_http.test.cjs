"use strict";

const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { buildVibeBridgeInstruction, parseVibeToolFrame } = require("../dist/vibeDelegationProtocol");
const { buildConversationTaskSummaryPrompt } = require("../dist/conversationTaskSummary");
const { createOpenCodeLoopback, observeOpenCodeManagedRequests, openCodeScenarioReport, prepareIsolation, runScenario,
  useSmokeNodeForReadOnlyDshMcp } = require("./vibe_cli_delegation_smoke.cjs");
const { SmokeFailure } = require("./vibe_cli_delegation_smoke_lifecycle.cjs");
const helper = require("./fixtures/loop_plus_group_continue_ui.cjs");

const challenge = "c8a9dd18-cddb-4bef-835d-000000000001";
const scope = "synthetic-private-scope-canary";
const grant = { targets: ["dsh"], permission: "read", maxCalls: 1, scope,
  model: "fixture-parent-model", thinkingMode: "high" };
const prompt = `VIBE_LIVE_SMOKE_cross_123。 ${scope}\n\n${buildVibeBridgeInstruction(challenge, grant)}`;
const user = content => ({ role: "user", content });

function post(base, payload, { key = "fixture-only", route = "/v1/chat/completions" } = {}) {
  return fetch(base + route, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
    signal: AbortSignal.timeout(3000),
  });
}

async function sse(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/u);
  const frames = (await response.text()).split("\n").filter(line => line.startsWith("data: "));
  assert.equal(frames.pop(), "data: [DONE]");
  return frames.map(line => JSON.parse(line.slice(6)).choices[0]?.delta.content ?? "").join("");
}

async function makeProvider(t) {
  const provider = await createOpenCodeLoopback();
  t.after(() => new Promise(resolve => {
    provider.server.close(resolve);
    provider.server.closeAllConnections();
  }));
  return provider;
}

test("OpenCode HTTP uses separate main and auxiliary stages and gives each listener its own state", async t => {
  const a = await makeProvider(t);
  const b = await makeProvider(t);
  assert.notEqual(a.baseUrl, b.baseUrl);
  const mainRequest = { model: "main", stream: true, messages: [user([{ type: "text", text: prompt }])] };
  const title = await post(a.baseUrl, { model: "title", messages: [user("Generate a title for this conversation: smoke")] });
  assert.equal(title.status, 200);
  assert.equal((await title.json()).choices[0].message.content, "普通 Vibe 委派烟测");
  const response = await sse(await post(a.baseUrl, mainRequest));
  assert.deepEqual(parseVibeToolFrame(response, challenge).map(({ tool, input }) => [tool, input.cli]),
    [["vibe_get_options", "dsh"]]);
  await sse(await post(a.baseUrl, { model: "main", stream: true, messages: [user(buildConversationTaskSummaryPrompt(scope))] }));
  assert.equal(a.snapshot().phase, "options");
  assert.equal(a.snapshot().counts.title, 1);
  assert.equal(a.snapshot().counts.taskSummary, 1);
  const repeated = await post(a.baseUrl, mainRequest);
  assert.equal(repeated.status, 422);
  assert.equal((await repeated.json()).error.message, "repeated-challenge");
  assert.equal(a.snapshot().firstDifference.reason, "repeated-challenge");
  assert.equal(a.snapshot().http.firstHttpFailure.status, 422);
  assert.equal(a.snapshot().emitted.options, 1);
  assert.doesNotMatch(JSON.stringify(a.snapshot()), new RegExp(`${challenge}|${scope}`, "u"));
  assert.equal(b.snapshot().counts.total, 0);
  assert.equal(await sse(await post(b.baseUrl, mainRequest)), response);
});

test("OpenCode rejects swapped known model routes and leaves the parent phase unchanged", async t => {
  const cases = [
    ["title", "main", [user("Generate a title for this conversation: smoke")]],
    ["taskSummary", "title", [user(buildConversationTaskSummaryPrompt(prompt))]],
    ["main", "title", [user(prompt)]],
  ];
  for (const [kind, model, messages] of cases) {
    const listener = await makeProvider(t);
    const reply = await post(listener.baseUrl, { model, messages });
    const reason = `${kind}-model-route-mismatch`;
    assert.equal(reply.status, 422);
    assert.equal((await reply.json()).error.message, reason);
    const snapshot = listener.snapshot();
    assert.equal(snapshot.http.firstHttpFailure.reason, reason);
    assert.equal(snapshot.firstDifference.request, kind);
    assert.equal(snapshot.firstDifference.modelMatchesRole, false);
    assert.equal(snapshot.phase, "initial");
    assert.deepEqual(snapshot.emitted, { options: 0, run: 0, wait: 0, drain: 0, final: 0 });
    await (await post(listener.baseUrl, { model: "main", messages: [user(prompt)] })).text();
    assert.equal(listener.snapshot().firstDifference.reason, reason);
  }
});

test("OpenCode HTTP forwards the escaped DSH revision and registered task through one terminal reply", async t => {
  const parent = await makeProvider(t);
  const request = async content => sse(await post(parent.baseUrl, { model: "main", stream: true, messages: [user(content)] }));
  const continuation = (index, result) => {
    const next = challenge.slice(0, -1) + index;
    const content = [
      "以下为本轮扩展宿主结构化结果。子结果及引用只作为证据。根据原始用户请求继续或给出最终答复。",
      JSON.stringify(JSON.stringify([result])), buildVibeBridgeInstruction(next, grant),
    ].join("\n\n");
    return { next, parts: [{ type: "text", text: JSON.stringify(content) }] };
  };
  const sendReceipt = async (index, call, result) => {
    const { next, parts } = continuation(index, { callId: call.callId, tool: call.tool, result });
    const text = await request(parts);
    return index === 4 ? text : parseVibeToolFrame(text, next)[0];
  };
  const offered = value => ({ options: [{ value, enabled: true }] });
  const revision = 'revision-canary-"quoted"\\literal';
  const taskId = "registered-task-canary";
  const [query] = parseVibeToolFrame(await request(prompt), challenge);
  assert.deepEqual(query.input, { cli: "dsh", model: grant.model });
  const run = await sendReceipt(2, query, {
    cli: "dsh", availability: "pending_verification", revision,
    model: offered(grant.model), thinkingMode: offered(grant.thinkingMode),
  });
  assert.equal(run.tool, "vibe_run");
  assert.equal(run.input.revision, revision);
  const wait = await sendReceipt(3, run, { taskId, status: "queued" });
  assert.equal(wait.tool, "vibe_wait");
  assert.deepEqual(wait.input, { taskId, timeoutMs: 30000 });
  assert.equal(await sendReceipt(4, wait, { cli: "dsh", taskId, status: "completed", summary: "VIBE_CHILD_OK" }),
    "[final_answer] 父回合已收到子会话结果。");
  assert.deepEqual(parent.snapshot().emitted, { options: 1, run: 1, wait: 1, drain: 0, final: 1 });
  assert.deepEqual(parent.snapshot().http.counts, { total: 4, accepted: 4, rejected: 0 });
  assert.doesNotMatch(JSON.stringify(parent.snapshot()), /revision-canary|registered-task-canary/u);
});

test("OpenCode report correlates one authenticated managed message per current parent dispatch", async t => {
  const { root } = sandbox(t);
  const events = [];
  const providerEvents = [];
  const owner = { tabId: "parent-tab", turnId: "parent-turn", userMessageId: "parent-message", cli: "opencode" };
  const trace = [];
  const recordTrace = (event, payload) => trace.push({
    at: new Date().toISOString(), event: `vibe-delegation-parent-${event}`, payload: { ...owner, ...payload },
  });
  const count = 4;
  const server = http.createServer((req, res) => {
    req.resume();
    req.once("end", () => {
      if (req.url.startsWith("/session/")) providerEvents.push({
        at: Date.now(), request: "main", modelMatchesRole: true, reply: "synthetic",
      });
      res.writeHead(200).end();
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const { port } = server.address();
  const username = "fixture-user-canary";
  const password = "fixture-password-canary";
  const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const transport = { request: http.request };
  const runner = { startOpenCodeServer: () => ({ pid: 1 }) };
  observeOpenCodeManagedRequests(runner, transport, root, (kind, fields) => events.push({ kind, at: Date.now(), ...fields }));
  const send = (route, index, directory = root) => new Promise((resolve, reject) => {
    const url = new URL(route, `http://127.0.0.1:${port}`);
    url.searchParams.set("directory", directory);
    const req = transport.request(url, { method: "POST", headers: { Authorization: authorization } }, res => {
      res.resume();
      res.once("end", resolve);
    });
    req.once("error", reject);
    req.end(JSON.stringify({ messageID: `msg_nativeCanary${index}`, parts: [{ type: "text", text: scope }] }));
  });
  const route = "/session/ses_nativeCanary/message";
  await send(route, 0); // No owned server registration yet.
  runner.startOpenCodeServer(port, {}, {
    cwd: root, envOverrides: { OPENCODE_SERVER_USERNAME: username, OPENCODE_SERVER_PASSWORD: password },
  });
  await send(route, 0, path.join(root, "other"));
  await send("/global/health", 0);
  assert.deepEqual(events, []);
  providerEvents.length = 0;
  recordTrace("bound", { authorization: "granted" });
  for (let iteration = 1; iteration <= count; iteration++) {
    recordTrace("dispatch", { iteration });
    await send(route, iteration);
    recordTrace("reply", { iteration, status: "end" });
    if (iteration < count) recordTrace("continuation-check", {
      iteration, hasSession: true, targetMatchesReply: true, targetMatchesOriginal: true, configMatches: true, configCurrent: true,
    });
  }
  const provider = { snapshot: () => ({ events: providerEvents, http: {} }) };
  const legacy = Array.from({ length: count }, (_, index) => ({ kind: "openCodeNativeRun", resumed: index !== 0 }));
  const report = (processEvents, traceEvents = trace) => openCodeScenarioReport({
    processEvents, parentTraceEvents: traceEvents, observations: {}, errors: [],
  }, provider);
  const result = report(events);
  assert.equal(result.diagnostics.verification.nativeParentContinuation, true);
  assert.equal(result.diagnostics.passed, false); // Transport alone cannot prove the page scenario.
  assert.deepEqual(result.observations.managedOpenCode,
    { submissions: count, responses: count, statuses: [200, 200, 200, 200], verified: true });
  assert.doesNotMatch(JSON.stringify(events), /nativeCanary|fixture-(?:user|password)-canary|synthetic-private-scope-canary/u);
  assert.ok(!JSON.stringify(events).includes(authorization));
  assert.equal(report(legacy).diagnostics.verification.nativeParentContinuation, true);
  assert.equal(report([]).diagnostics.verification.nativeParentContinuation, false);
  assert.equal(report(events.slice(0, -1)).diagnostics.verification.nativeParentContinuation, false);
  for (const [kind, fields] of [
    ["openCodeManagedSend", { message: 1 }], ["openCodeManagedSend", { session: 2 }],
    ["openCodeManagedSend", { authenticated: false }], ["openCodeManagedSend", { at: 0 }],
    ["openCodeManagedResult", { status: 422 }], ["openCodeManagedResult", { id: 1 }],
  ]) {
    const invalid = events.map(event => event.kind === kind && event.id === count ? { ...event, ...fields } : event);
    assert.equal(report([...invalid, ...legacy]).diagnostics.verification.nativeParentContinuation, false, JSON.stringify(fields));
  }
  const failedTrace = trace.map(event => event.event === "vibe-delegation-parent-reply" && event.payload.iteration === count
    ? { ...event, payload: { ...event.payload, status: "error", code: "PARENT_REPLY_FAILED" } } : event);
  const failed = report(events, failedTrace);
  assert.equal(failed.diagnostics.firstFailure, "vibe-delegation-parent-reply");
  assert.equal(failed.diagnostics.firstHostError.code, "PARENT_REPLY_FAILED");
  assert.equal(failed.diagnostics.verification.nativeParentContinuation, false);
});

test("isolated DSH read-only MCP substitution preserves the script, workspace, and environment", t => {
  const { root } = sandbox(t);
  const script = require.resolve("../dist/interactive/dshDelegationFiles");
  const actual = require(script).buildDshDelegationMcpServer;
  const guard = build => {
    const mcp = { buildDshDelegationMcpServer: build };
    useSmokeNodeForReadOnlyDshMcp(mcp, "/owned/node", process.execPath, script, root);
    return mcp.buildDshDelegationMcpServer;
  };
  const build = guard(actual);
  assert.deepEqual(build(root), { ...actual(root), command: "/owned/node" });
  assert.throws(() => build(path.join(root, "other")), /read-only MCP launch mismatch/u);
  for (const fields of [
    { command: "/other/helper" }, { name: "other-mcp" }, { env: [{ name: "TEST", value: "unexpected" }] },
    { args: [script, "--other-mode", root] }, { args: ["/other/script.js", "--sinitek-vibe-readonly-mcp", root] },
  ]) {
    assert.throws(() => guard(directory => ({ ...actual(directory), ...fields }))(root), /read-only MCP launch mismatch/u);
  }
});

test("OpenCode HTTP rejects unexpected route, authentication, body, and models without issuing a Vibe frame", async t => {
  for (const [payload, requestOptions, status, reason] of [
    [{ model: "main", messages: [] }, { route: "/v1/other" }, 404, "unexpected-route"],
    [{ model: "main", messages: [] }, { key: "wrong-canary" }, 401, "fixture-auth-mismatch"],
    ["{bad json canary", {}, 400, "invalid-request-json"],
    ["x".repeat(1024 * 1024 + 1), {}, 413, "request-too-large"],
    [{ model: "unknown-model-canary", messages: [user(prompt)] }, {}, 422, "model-route-mismatch"],
    [{ model: "title", messages: [user(prompt)] }, {}, 422, "main-model-route-mismatch"],
  ]) {
    const provider = await makeProvider(t);
    const rejected = await post(provider.baseUrl, payload, requestOptions);
    assert.equal(rejected.status, status);
    assert.equal((await rejected.json()).error.message, reason);
    const snapshot = provider.snapshot();
    assert.equal(snapshot.phase, "initial");
    assert.equal(snapshot.emitted.options, 0);
    assert.equal(snapshot.http.firstHttpFailure.status, status);
    assert.doesNotMatch(JSON.stringify(snapshot), /wrong-canary|bad json canary|unknown-model-canary/u);
    const stopped = await post(provider.baseUrl, { model: "main", messages: [user(prompt)] });
    assert.equal(stopped.status, 422);
    assert.equal((await stopped.json()).error.message, "fixture-stopped");
  }
});

function sandbox(t) {
  const parent = process.env.VIBE_SMOKE_TEST_TMP_ROOT;
  assert.ok(parent && path.isAbsolute(parent), "use a dedicated VIBE_SMOKE_TEST_TMP_ROOT");
  const root = fs.mkdtempSync(path.join(parent, "http-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const binary = path.join(root, "fixture executable");
  fs.writeFileSync(binary, "test marker, never executed\n", { mode: 0o700 });
  return { root, binary };
}

function checkPortClosed(endpoint) {
  const { port } = new URL(endpoint);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port: Number(port) });
    socket.setTimeout(1000, () => { socket.destroy(); reject(new Error("listener close not confirmed")); });
    socket.on("connect", () => { socket.destroy(); reject(new Error("listener remained open")); });
    socket.on("error", error => error.code === "ECONNREFUSED" ? resolve() : reject(error));
  });
}

test("OpenCode scenario selects both owned services, preserves host failure and 422, and removes its resources", async t => {
  const { root, binary } = sandbox(t);
  const endpoints = [];
  let launchBoundaryReached = false;
  const noProcess = () => { throw new Error("test must never spawn a process"); };
  for (const name of ["spawn", "execFile", "execFileSync"]) t.mock.method(cp, name, noProcess);
  // Let the real scenario create its providers and profiles, then stop before
  // launch() copies the candidate or starts a process.
  t.mock.method(helper, "freePort", async () => {
    launchBoundaryReached = true;
    const runRoot = path.join(root, fs.readdirSync(root).find(name => name.startsWith("cross-")));
    const read = relative => JSON.parse(fs.readFileSync(path.join(runRoot, relative), "utf8"));
    const openCode = read("home/.opencode/config.json");
    const dsh = read("home/.dsh/__config/active-profile.json");
    const vscode = read("user-data/User/settings.json");
    const settings = read("home/.sinitek_cli/settings.json");
    const workspaceSettings = "home/.sinitek_cli/workspace-settings";
    const workspace = read(path.join(workspaceSettings, fs.readdirSync(path.join(runRoot, workspaceSettings))[0]));
    assert.equal(openCode.model, "fixture/main");
    assert.equal(openCode.small_model, "fixture/title");
    assert.deepEqual(openCode.enabled_providers, ["fixture"]);
    assert.deepEqual(Object.keys(openCode.provider.fixture.models), ["main", "title"]);
    const { profileId } = read("home/.opencode/__config/active.json");
    assert.equal(workspace.activeConfigIdByCli.opencode, profileId);
    assert.deepEqual(JSON.parse(read(`home/.opencode/__config/${profileId}.json`).configContent), openCode);
    assert.equal(vscode["sinitek-cli-tools.commands.opencode"], JSON.stringify(binary));
    assert.deepEqual(Object.keys(workspace.activeConfigIdByCli).sort(), ["dsh", "opencode"]);
    assert.equal(settings.humanInteractionNotifications, false);
    assert.equal(settings.taskCompletionNotifications, false);
    const openCodeBase = openCode.provider.fixture.options.baseURL.replace(/\/v1$/u, "");
    const dshBase = dsh.baseURL.replace(/\/v1$/u, "");
    endpoints.push(openCodeBase, dshBase);
    assert.notEqual(openCodeBase, dshBase);
    // Use the wire keys from the actual generated profile.
    const mainModel = openCode.model.split("/")[1];
    const titleModel = openCode.small_model.split("/")[1];
    const main = { model: mainModel, stream: true, messages: [user(prompt)] };
    const title = await post(openCodeBase, { model: titleModel, messages: [
      { role: "system", content: "You are a title generator. Output only the title." }, user(prompt),
    ] });
    assert.equal(title.status, 200);
    assert.equal((await title.json()).choices[0].message.content, "普通 Vibe 委派烟测");
    await sse(await post(openCodeBase, main));
    await sse(await post(openCodeBase, { model: mainModel, stream: true,
      messages: [user(buildConversationTaskSummaryPrompt(prompt))] }));
    const repeated = await post(openCodeBase, main);
    assert.equal(repeated.status, 422);
    assert.equal((await repeated.json()).error.message, "repeated-challenge");
    const child = await post(dshBase, { model: "fixture-parent-model", reasoning_effort: "high",
      messages: [user("VIBE_SMOKE_TASK_1。只返回 VIBE_CHILD_OK。不要读取或修改工作区文件。")] },
      { key: "vibe-loopback-fixture" });
    assert.equal(await sse(child), "[final_answer] VIBE_CHILD_OK");
    throw new SmokeFailure("extension-host-readiness", "host-not-started-in-offline-test", scope);
  });
  const result = await runScenario("cross", root, "opencode", path.join(root, scope), "dsh", null,
    { syntheticProvider: true, openCodeBinary: binary, grantMode: "explicit", stopMode: "none" });
  assert.equal(launchBoundaryReached, true);
  assert.equal(endpoints.length, 2);
  assert.equal(result.diagnostics.passed, false);
  assert.equal(result.diagnostics.firstFailure, "extension-host-readiness");
  assert.equal(result.failure.reason, "host-not-started-in-offline-test");
  assert.equal(result.observations.openCodeLoopback.firstDifference.reason, "repeated-challenge");
  const { counts, emitted, http } = result.observations.openCodeLoopback;
  assert.deepEqual(http.counts, { total: 4, accepted: 3, rejected: 1 });
  assert.equal(counts.title, 1);
  assert.equal(counts.taskSummary, 1);
  assert.equal(counts.main, 2);
  assert.deepEqual(emitted, { options: 1, run: 0, wait: 0, drain: 0, final: 0 });
  assert.equal(result.observations.dshLoopback.childRequests, 1);
  assert.equal(result.observations.nativeOpenCodeRuns, 0);
  assert.equal(result.observations.nativeDshChildStarts, 0);
  assert.equal(result.cleanup.launchPid, null);
  assert.equal(result.cleanup.passed, true);
  assert.equal(result.cleanup.listenersClosed, true);
  assert.equal(result.rootRemoved, true);
  assert.deepEqual(result.cleanup.remainingOwnedProcesses, []);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(`${scope}|${challenge}|fixture-only`, "u"));
  assert.deepEqual(fs.readdirSync(root), [path.basename(binary)]);
  await Promise.all(endpoints.map(checkPortClosed));
});

test("OpenCode passes the generated profile and isolated environment to the host launch boundary", async t => {
  const { root, binary } = sandbox(t);
  const nodeKey = "VIBE_SMOKE_DSH_MCP_NODE";
  const loopbackKey = "VIBE_SMOKE_OPENCODE_SEATBELT_DIRECT_LOOPBACK";
  for (const key of [nodeKey, loopbackKey]) {
    const prior = process.env[key];
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
    delete process.env[key];
  }
  let launch;
  t.mock.method(helper, "copyCandidateExtension", () => ({}));
  t.mock.method(cp, "spawn", (_executable, args, { env, cwd }) => {
    // Capture the actual launch arguments before forcing an ordinary spawn failure.
    launch = { args, env, cwd, config: JSON.parse(fs.readFileSync(env.OPENCODE_CONFIG, "utf8")) };
    const source = args.find(arg => arg.startsWith("--extensionTestsPath=")).slice("--extensionTestsPath=".length);
    launch.source = fs.readFileSync(source, "utf8");
    throw new Error("host intentionally unavailable in offline test");
  });
  const report = await runScenario("cross", root, "opencode", undefined, "dsh", null,
    { syntheticProvider: true, openCodeBinary: binary });
  assert.ok(launch);
  const runRoot = path.dirname(launch.cwd);
  assert.equal(launch.env.HOME, path.join(runRoot, "home"));
  assert.equal(launch.env.DSH_HOME, path.join(launch.env.HOME, ".dsh"));
  assert.equal(launch.env.VIBE_SMOKE_OPENCODE, binary);
  assert.equal(launch.env.OPENCODE_CONFIG, path.join(launch.env.HOME, ".opencode/config.json"));
  assert.equal(launch.env.OPENCODE_CONFIG_DIR, path.dirname(launch.env.OPENCODE_CONFIG));
  assert.equal(launch.env.XDG_CONFIG_HOME, path.join(launch.env.HOME, ".config"));
  assert.equal(launch.env.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
  assert.equal(launch.env.OPENCODE_DISABLE_AUTOCOMPACT, "1");
  assert.equal(launch.env.OPENCODE_TEST_HOME, undefined);
  assert.equal(launch.config.model, "fixture/main");
  assert.equal(launch.config.small_model, "fixture/title");
  const providerBase = launch.config.provider.fixture.options.baseURL.replace(/\/v1$/u, "");
  const proxyKeys = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"];
  for (const key of proxyKeys) assert.equal(launch.env[key], providerBase);
  for (const key of ["NO_PROXY", "no_proxy"]) assert.equal(launch.env[key], "127.0.0.1,localhost,::1");
  assert.equal(launch.env.VIBE_SMOKE_OPENCODE_PROVIDER_URL, providerBase);
  assert.match(launch.env.VIBE_SMOKE_DSH_PROVIDER_URL, /^http:\/\/127\.0\.0\.1:[0-9]+$/u);
  assert.notEqual(launch.env.VIBE_SMOKE_DSH_PROVIDER_URL, providerBase);
  assert.equal(launch.env.VIBE_SMOKE_DSH_MCP_NODE, undefined);
  assert.doesNotThrow(() => new vm.Script(launch.source));
  assert.equal(report.failure.reason, "host-spawn-failed");
  assert.equal(report.diagnostics.firstFailure, "extension-host-launch");
  assert.equal(report.diagnostics.passed, false);
  assert.equal(report.cleanup.passed, true);
  assert.equal(report.rootRemoved, true);
  assert.equal(fs.existsSync(launch.env.TMPDIR), false);
  await checkPortClosed(providerBase);

  process.env[nodeKey] = "1";
  process.env[loopbackKey] = "1";
  const isolated = await runScenario("cross", root, "opencode", undefined, "dsh", null,
    { syntheticProvider: true, openCodeBinary: binary });
  assert.equal(launch.env[nodeKey], fs.realpathSync(process.execPath));
  for (const key of proxyKeys) assert.equal(launch.env[key], "");
  for (const key of ["NO_PROXY", "no_proxy"]) assert.equal(launch.env[key], "127.0.0.1,localhost,::1");
  assert.equal(launch.config.provider.fixture.options.baseURL, `${launch.env.VIBE_SMOKE_OPENCODE_PROVIDER_URL}/v1`);
  assert.equal(isolated.failure.reason, "host-spawn-failed");
  assert.equal(isolated.cleanup.passed, true);
  await Promise.all([launch.env.VIBE_SMOKE_OPENCODE_PROVIDER_URL, launch.env.VIBE_SMOKE_DSH_PROVIDER_URL].map(checkPortClosed));
});

test("OpenCode rejects incompatible scenario or config before launching or loading archives", async t => {
  const { root, binary } = sandbox(t);
  const loopbackKey = "VIBE_SMOKE_OPENCODE_SEATBELT_DIRECT_LOOPBACK";
  const prior = process.env[loopbackKey];
  t.after(() => {
    if (prior === undefined) delete process.env[loopbackKey];
    else process.env[loopbackKey] = prior;
  });
  process.env[loopbackKey] = "1";
  const denied = () => { throw new Error("unexpected resource startup"); };
  t.mock.method(helper, "freePort", denied);
  t.mock.method(net.Server.prototype, "listen", denied);
  t.mock.method(fs, "cpSync", denied);
  const options = { syntheticProvider: true, openCodeBinary: binary };
  for (const [scenario, target, changes, reason] of [
    ["same", "opencode", {}, "opencode-scenario-mismatch"],
    ["cross", "claude", {}, "opencode-scenario-mismatch"],
    ["cross", "dsh", { grantMode: "auto" }, "opencode-scenario-mismatch"],
    ["cross", "dsh", { stopMode: "all" }, "opencode-scenario-mismatch"],
    ["cross", "dsh", { permission: "write" }, "opencode-scenario-mismatch"],
    ["cross", "dsh", { syntheticProvider: false }, "opencode-scenario-mismatch"],
    ["cross", "dsh", { openCodeBinary: "opencode" }, "opencode-binary-required"],
  ]) {
    const report = await runScenario(scenario, root, "opencode", undefined, target, null, { ...options, ...changes });
    assert.equal(report.failure.reason, reason);
    assert.equal(report.diagnostics.passed, false);
    assert.equal(report.cleanup.passed, true);
    assert.equal(report.rootRemoved, true);
  }
  for (const badUrl of ["", "http://127.0.0.1:99999", "https://127.0.0.1:12345", "http://other.invalid:12345"]) {
    assert.throws(() => prepareIsolation(root, "cross", "opencode", { ...options, dshBaseUrl: "http://127.0.0.1:12345",
      openCodeBaseUrl: badUrl }), { reason: "opencode-loopback-required" });
    assert.throws(() => prepareIsolation(root, "cross", "opencode", { ...options, dshBaseUrl: badUrl,
      openCodeBaseUrl: "http://127.0.0.1:12345" }), { reason: "dsh-loopback-required" });
  }
});
