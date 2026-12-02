"use strict";

// Exercise the installed extension's group-chat Continue command or automatic wake after process loss.
// Only the saved subtask deliveries and the model's answers are fixtures.
const assert = require("node:assert/strict");
const { execFile, spawn } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { createServer } = require("node:http");
const path = require("node:path");
const { smokeSecretStorageArgs } = require("./vscode_smoke_args.cjs");
const { setTimeout: pause } = require("node:timers/promises");
const { promisify } = require("node:util");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { freePort, debugAllowOrigin, connect, bindGroupEditor, waitForTarget, attach, testEntrySource } = require("./loop_plus_group_continue_ui.cjs");

const command = promisify(execFile);
const model = "gpt-6.2-sol";
const cli = "codex";
const extensionId = "sinitek.sinitek-cli-tools";
const profileId = "installed-review-fixture";
const product = path.resolve(__dirname, "../..");
const native = process.env.CODEX_REVIEW_TEST_EXECUTABLE;
const exe = "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
const codeCli = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";
const hash = data => createHash("sha256").update(data).digest("hex");
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
function write(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data), { mode: 0o600 });
}
async function until(label, fn, ms = 30000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await pause(100);
  }
  throw new Error("Timed out waiting for " + label);
}
function events(reply, selectedModel, tier) {
  const item = { id: "msg_" + randomUUID(), type: "message", role: "assistant", phase: "final_answer", status: "completed",
    content: [{ type: "output_text", text: reply, annotations: [] }] };
  const response = { id: "resp_" + randomUUID(), object: "response", model: selectedModel, status: "completed",
    ...(tier ? { service_tier: tier } : {}), output: [item], usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 } };
  return [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, content: [], status: "in_progress" } },
    { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: reply },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ];
}

const frame = event => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n";

function seedInterruptedTask(candidate, home, workspace, sessionId, frozen, automaticWake) {
  const { createLoopPlusScheduler } = require(path.join(candidate, "dist/loopPlusScheduler"));
  const now = Date.now();
  const id = "msg_" + now + "_installed_review";
  const key = "workspace_" + hash(workspace).slice(0, 12);
  const data = path.join(home, ".sinitek_cli");
  const taskFile = path.join(data, "loop-tasks", key, cli, sessionId, "loop-tasks.json");
  const comm = path.join(data, "loop-communications", id);
  const route = { cli, model, configId: profileId };
  const rootPrompt = "在临时工作区验收九项独立交付，验证中断恢复后的并行验收。";
  const parent = { id, cli, workspaceKey: key, taskStoreFile: taskFile, sessionId, rootPrompt, status: "stopped",
    ...(automaticWake ? { runtimeInterrupted: true, loopPlusInterruptedAt: now } : { userStopSource: "group-chat" }),
    schedulingMode: "event_driven", createdAt: now, updatedAt: now, currentRound: 9,
    originProfile: { configId: profileId, mainThinkingMode: "low", subtaskThinkingMode: "low", subtaskFullstackThinkingMode: "low" },
    loopSubtaskMode: "fullstack", modelRouting: { main: route, subtask: route, subtaskFullstack: route },
    loopPlusAcceptancePlan: { id: "system_default", name: "系统默认", checks: [] },
    communicationDir: comm, mainCommunicationFile: path.join(comm, "main-task.md"), activeSubtaskId: null,
    activeSubtaskIds: [], subTasks: [], rounds: [], supplementalRequirements: [], completionRoundSummaries: [], completionRequirementCoverage: [] };
  write(parent.mainCommunicationFile, rootPrompt);
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 10 });
  const runs = [];
  for (let index = 1; index <= 9; index++) {
    const subtaskId = "delivery-" + index;
    const attemptId = "attempt-" + index;
    const childSession = randomUUID();
    const title = "测试交付 " + index;
    const detail = "已交付独立的测试记录 " + index;
    const file = "result-" + index + ".txt";
    const files = [file];
    write(path.join(workspace, file), detail);
    const communicationFile = path.join(comm, "subtasks", subtaskId + ".md");
    write(communicationFile, detail);
    const common = { loopTaskId: id, loopSubtaskId: subtaskId, loopAttemptId: attemptId, loopRound: index, taskRole: "subtask" };
    const child = { id: subtaskId, title, prompt: title, taskType: "backend", summary: detail, status: "completed", writeFiles: files,
      executionSession: { cli, sessionId: childSession, configId: null }, updatedAt: now, communicationFile };
    parent.subTasks.push(child);
    runs.push({ ...common, id: randomUUID(), cli, sessionId: childSession, status: "end", prompt: title, startedAt: now - 20,
      endedAt: now, durationMs: 20, ...(index % 2 ? {} : { loopPlusNativeFinal: true }) });
    write(path.join(data, "messages", key, cli, childSession + ".json"), { messages: [
      { ...common, id: randomUUID(), role: "assistant", createdAt: now - 10, codexFinalAnswer: true, content: detail }] });
    assert.equal(scheduler.dispatch([{ subtaskId, attemptId, writeFiles: files }]).started.length, 1);
    scheduler.finish({ subtaskId, attemptId, outcome: "completed", detail });
  }
  if (frozen) scheduler.prepareReviewBatch(4, () => true);
  scheduler.stopParent();
  parent.loopPlus = scheduler.snapshot();
  write(taskFile, { tasks: [parent] });
  write(path.join(data, "tasks.json"), { runs });
  const tabId = "main-tab";
  write(path.join(data, "sessions", key + ".json"), { codex: { currentId: sessionId, sessions: [
    { id: sessionId, label: "恢复测试", firstPrompt: rootPrompt, createdAt: now, lastUsedAt: now },
    ...parent.subTasks.map(child => ({ id: child.executionSession.sessionId, label: child.title, firstPrompt: child.title, createdAt: now, lastUsedAt: now }))] } });
  write(path.join(data, "messages", key, cli, sessionId + ".json"), { messages: [
    { id, role: "user", taskRole: "main", loopTaskId: id, content: rootPrompt, createdAt: now }] });
  write(path.join(data, "workspace-settings", key + ".json"), { currentCli: cli, thinkingMode: "low", interactiveModeByCli: { codex: "loop_plus" }, activeConfigIdByCli: { codex: profileId },
    conversationTabs: { activeTabId: tabId, tabs: [{ id: tabId, cli, sessionId, ...(automaticWake ? { loopTaskId: id } : {}), sessionIdByCli: { codex: sessionId }, createdAt: now }] } });
  return { parent, taskFile, expected: parent.subTasks.map(child => child.id) };
}

async function run() {
  const [archive, destination] = process.argv.slice(2, 4).map(value => path.resolve(value));
  const live = process.argv.includes("--live-review");
  const compactBeforeReview = process.argv.includes("--compact-before-review");
  const frozen = !process.argv.includes("--queued");
  const automaticWake = process.argv.includes("--watchdog");
  const patrolDelayMs = automaticWake ? 315000 : 0;
  // Cross the production five-minute threshold on the restored main turn.
  const restoreDelayMs = compactBeforeReview ? 301000 : 0;
  assert.ok(archive && destination && native && fs.existsSync(native), "Pass a VSIX, an evidence directory and CODEX_REVIEW_TEST_EXECUTABLE");
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/lp-review-"));
  const home = path.join(root, "home"), workspace = path.join(root, "workspace"), userData = path.join(root, "user-data");
  const extensions = path.join(root, "extensions"), codexDir = path.join(home, ".codex");
  for (const dir of [workspace, home, userData, extensions, codexDir, path.join(root, "tmp"), destination]) fs.mkdirSync(dir, { recursive: true });
  const env = { PATH: process.env.PATH, LANG: "en_US.UTF-8", SHELL: "/bin/zsh", USER: process.env.USER,
    HOME: home, USERPROFILE: home, TMPDIR: path.join(root, "tmp"), CODEX_HOME: codexDir };
  const state = { phases: [], groups: [], mainRead: [], errors: [] };
  let upstream;
  if (live) {
    const codexHome = process.env.CODEX_HOME || path.join(require("node:os").homedir(), ".codex");
    const config = require("@iarna/toml").parse(fs.readFileSync(path.join(codexHome, "config.toml"), "utf8"));
    const provider = config.model_providers?.[config.model_provider];
    const url = require(path.join(product, "dist/interactive/codexReviewProvider")).codexReviewResponsesUrl(provider?.base_url);
    assert.ok(url && provider.requires_openai_auth && provider.wire_api === "responses");
    const key = provider.env_key ? process.env[provider.env_key] : read(path.join(codexHome, "auth.json")).OPENAI_API_KEY;
    assert.ok(key);
    upstream = { url, key };
  }
  let releaseReview;
  const hold = new Promise(resolve => { releaseReview = resolve; });
  const { loopPlusAcceptanceChecksFixture } = require(path.join(product, "dist/test/loopPlusAcceptFixture"));
  const checks = loopPlusAcceptanceChecksFixture();
  const server = createServer(async (request, response) => {
    try {
      if (request.url !== "/v1/responses" && request.url !== "/v1/responses/compact") { response.writeHead(404).end(); return; }
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      assert.equal(body.model, model);
      if (compactBeforeReview && request.url === "/v1/responses/compact") {
        state.phases.push("native-compact");
        await pause(1200);
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ output: [
          { type: "message", role: "assistant", content: [{ type: "output_text", text: "九项交付等待按原序验收。" }] },
        ] }));
        return;
      }
      const prompt = body.input?.filter(part => part.role === "user").at(-1)?.content?.map(part => part.text).join("\n") || "";
      let reply;
      let delayMs = 0;
      if (prompt.startsWith("你正在执行 Loop+ 并行验收")) {
        assert.equal(body.reasoning.effort, "low");
        const { parentTaskId, reviewRunId, snapshotId, materials } = JSON.parse(prompt.split("\n").at(-1));
        state.groups.push(materials.map(material => material.event.subtaskId));
        state.phases.push("reviewer");
        await hold;
        if (upstream) {
          const result = await fetch(upstream.url, { method: "POST", redirect: "error", headers: {
            "Content-Type": "application/json", Authorization: "Bearer " + upstream.key, Accept: "text/event-stream" },
            body: raw, signal: AbortSignal.timeout(105000) });
          assert.equal(result.status, 200, "configured Responses provider HTTP status");
          response.writeHead(result.status, { "Content-Type": result.headers.get("Content-Type") });
          try {
            await pipeline(Readable.fromWeb(result.body), response);
          } catch (error) {
            // The native reviewer closes this stream as soon as it reads response.completed.
            if (error.code !== "ERR_STREAM_PREMATURE_CLOSE" || !response.destroyed) throw error;
          }
          return;
        }
        reply = JSON.stringify(materials.map(({ event, criteria }) => ({ parentTaskId, reviewRunId, snapshotId, ...event,
          verdict: "inconclusive", checks: criteria.map(({ id }) => ({ criterionId: id, verdict: "inconclusive", evidenceIds: [] })) })));
      } else if (prompt.includes("请只回复「已就绪」")) {
        assert.equal(body.reasoning.effort, "low");
        state.phases.push("restore-main");
        delayMs = restoreDelayMs;
        reply = "已就绪";
      } else if (prompt.includes("LOOP_PLUS_DECISION_HELPER_CONTEXT")) {
        assert.equal(body.reasoning.effort, "low");
        const context = JSON.parse(prompt.match(/LOOP_PLUS_DECISION_HELPER_CONTEXT\s*`{3}json\s*([^\n]+)/u)[1]);
        if (context.reviews.length) {
          const ids = context.reviews.map(review => review.eventId);
          if (prompt.includes("LOOP_PLUS_CLONE_REVIEW_EVIDENCE ")) {
            state.mainRead.push(JSON.parse(prompt.match(/LOOP_PLUS_CLONE_REVIEW_EVIDENCE ([^\n]+)/u)[1]).map(item => item.eventId));
            state.phases.push("reports-read");
          } else state.phases.push("main-review-window");
          reply = JSON.stringify({ status: "accept", reviewEventIds: ids, progressPercent: 99,
            reviews: ids.map(reviewEventId => ({ reviewEventId, acceptance: "passed", reason: "隔离测试数据已核对", checks })),
            remainingGoalAssessment: { requirements: [], noRemainingReason: "全部测试交付已覆盖。" } });
        } else if (context.statuses.includes("completed")) {
          state.phases.push("closeout");
          reply = JSON.stringify({ status: "completed", answerConclusion: "隔离恢复测试通过", finalSummary: "九项测试记录已提交",
            acceptance: { passed: true, checks }, requirementCoverage: [{ name: "九项测试交付", passed: true, detail: "逐项验收记录已提交" }] });
        } else {
          state.phases.push("main-" + context.statuses.join("-"));
          reply = JSON.stringify({ status: "wait" });
        }
      } else {
        state.phases.push("seed");
        reply = "测试会话已就绪。";
      }
      const output = events(reply, model, body.service_tier);
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      if (delayMs) {
        response.write(output.splice(0, 2).map(frame).join(""));
        const controller = new AbortController();
        response.once("close", () => controller.abort());
        // Codex measures idle time between model events. SSE comments alone do not reset that timer.
        const heartbeat = setInterval(() => response.write(frame({ ...output[0], delta: " " })), 5000);
        try { await pause(delayMs, undefined, { signal: controller.signal }); }
        catch (error) { if (controller.signal.aborted) return; throw error; }
        finally { clearInterval(heartbeat); }
      }
      response.end(output.map(frame).join(""));
    } catch (error) {
      state.errors.push(String(error));
      if (!response.headersSent && !response.destroyed) response.writeHead(500).end();
      else if (!response.destroyed) response.destroy();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const note = { root, packageSha256: hash(fs.readFileSync(archive)), upstream: live ? "configured Responses provider (reviewers); synthetic main" : "isolated loopback Responses fixture", state };
  let app, browser, task;
  try {
    write(path.join(codexDir, "config.toml"), 'model = "' + model + '"\nmodel_reasoning_effort = "low"\nmodel_provider = "isolated"\n[model_providers.isolated]\nname = "isolated"\nrequires_openai_auth = true\nbase_url = "http://127.0.0.1:' + server.address().port + '/v1"\n');
    write(path.join(codexDir, "auth.json"), { OPENAI_API_KEY: "local-test-only" });
    const configContent = fs.readFileSync(path.join(codexDir, "config.toml"), "utf8");
    write(path.join(codexDir, "__config", profileId + ".json"), { id: profileId, name: "隔离恢复测试", platform: cli,
      content: configContent, configContent, authContent: fs.readFileSync(path.join(codexDir, "auth.json"), "utf8"), createdAt: Date.now(), updatedAt: Date.now() });
    write(path.join(home, ".sinitek_cli/settings.json"), { currentCli: cli, autoCompactContextAfterRun: compactBeforeReview,
      humanInteractionEnabled: false, memoryAutoExtractAfterLoopTask: false, loopPlusDecisionSubtaskMax: 10 });
    write(path.join(userData, "User/settings.json"), { "window.restoreWindows": "none", "extensions.autoCheckUpdates": false,
      "extensions.autoUpdate": false, "update.mode": "none", "telemetry.telemetryLevel": "off", "security.workspace.trust.enabled": false,
      "window.confirmBeforeClose": "never", "workbench.startupEditor": "none", "sinitek-cli-tools.autoOpenPanel": false,
      "sinitek-cli-tools.commands.codex": native, "sinitek-cli-tools.args.codex": [], "sinitek-cli-tools.thinkingModeCodex": "low" });
    await command(codeCli, ["--user-data-dir", userData, "--extensions-dir", extensions, "--install-extension", archive, "--force"], { env, timeout: 60000 });
    const candidate = path.join(extensions, fs.readdirSync(extensions).find(dir => dir.startsWith(extensionId + "-")));
    for (const file of ["extensionHost/loopPlusOrchestration.js", "loopplusclonereview.js", "extensionHost/loopPlusReviewMaterials.js"]) {
      const archived = await command("unzip", ["-p", archive, "extension/dist/" + file], { encoding: "buffer" });
      assert.equal(hash(fs.readFileSync(path.join(candidate, "dist", file))), hash(archived.stdout));
    }
    const seed = command(native, ["exec", "--json", "--skip-git-repo-check", "-m", model, "建立隔离的恢复测试原会话。"], { cwd: workspace, env, timeout: 45000 });
    seed.child.stdin.end();
    const seeded = await seed;
    const nativeSession = seeded.stdout.trim().split("\n").map(line => JSON.parse(line)).find(record => record.type === "thread.started")?.thread_id;
    assert.ok(nativeSession);
    task = seedInterruptedTask(candidate, home, workspace, nativeSession, frozen, automaticWake);
    note.recovered = frozen ? "frozen-prefix" : "pending-reviews";
    write(path.join(workspace, "unrelated.txt"), "isolated workspace\n");
    const driver = path.join(root, "driver");
    write(path.join(driver, "package.json"), { name: "review-driver", publisher: "fixture", version: "1.0.0", engines: { vscode: "^1.104.0" } });
    const entry = path.join(root, "driver.cjs");
    write(entry, testEntrySource({ root, home, candidate, extensionId, timeoutMs: 180000 + restoreDelayMs + patrolDelayMs, traceStartup: true }));
    write(path.join(root, "open-group.json"), { taskId: task.parent.id });
    const port = await freePort();
    const fd = fs.openSync(path.join(root, "vscode.log"), "w");
    try {
      app = spawn(exe, [...smokeSecretStorageArgs(), "--new-window", "--skip-welcome", "--skip-release-notes", "--disable-updates", "--disable-workspace-trust",
        "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
        "--remote-debugging-port=" + port, "--remote-debugging-address=127.0.0.1", "--remote-allow-origins=" + debugAllowOrigin(port),
        "--user-data-dir=" + userData, "--extensions-dir=" + extensions, "--extensionDevelopmentPath=" + driver, "--extensionTestsPath=" + entry, workspace],
        { env, stdio: ["ignore", fd, fd] });
    } finally { fs.closeSync(fd); }
    console.log("Installed candidate " + candidate + " | fixture " + root);
    const readyFile = path.join(root, "host-ready.json");
    await until("installed product activation", () => fs.existsSync(readyFile), 60000);
    note.activation = read(readyFile);
    assert.equal(note.activation.extensionPath, candidate);
    browser = await connect(port);
    const page = await attach(browser, await waitForTarget(port, target => target.type === "page" && target.url.includes("workbench"), 10000));
    const group = await bindGroupEditor(browser, port, extensionId, task.parent.id);
    if (!automaticWake) {
      assert.equal(await group.evaluate('(() => { const b = document.querySelector(\'[data-action="continueTask"]\'); if (!b || b.disabled) return false; b.click(); const c = document.querySelector("#continueDialogConfirm"); if (!c || c.disabled) return false; c.click(); return true; })()'), true);
    }
    note.clickedContinue = !automaticWake;
    await until("three native reviewer requests", () => state.groups.length === 3 || state.errors.length && assert.fail(state.errors[0]), 45000 + restoreDelayMs + patrolDelayMs);
    const roster = await until("parallel activity on all nine member rows", async () => {
      const view = await group.evaluate('({ count: document.querySelector(\'[data-loop-plus-count="reviewing"]\')?.innerText, members: Array.from(document.querySelectorAll(".roster-member-row")).filter(row => row.getBoundingClientRect().width && row.querySelector(".member-meta")?.innerText.includes("并行验收中")).map(row => row.querySelector(".member-name").innerText) })');
      return view.members.length === 9 && view;
    });
    assert.match(roster.count, /并行验收中\s*9/u);
    note.roster = roster;
    const { data } = await browser.send("Page.captureScreenshot", { format: "png" }, page.sessionId);
    fs.writeFileSync(path.join(destination, "installed-continue.png"), Buffer.from(data, "base64"));
    releaseReview();
    await until("committed FIFO and closeout", () => read(task.taskFile).tasks[0]?.status === "completed", live ? 115000 : 45000);
    const snapshot = read(task.taskFile).tasks[0].loopPlus;
    assert.deepEqual(snapshot.seenAttempts.map(record => [record.subtaskId, record.disposition, record.acceptance]),
      task.expected.map(id => [id, "reviewed", "passed"]));
    assert.deepEqual(state.groups.slice().sort(), [task.expected.slice(0, 3), task.expected.slice(3, 6), task.expected.slice(6)].sort());
    assert.equal(state.mainRead.length, 1);
    const initial = task.parent.loopPlus;
    assert.deepEqual(state.mainRead[0], [initial.currentReview, ...initial.reviewQueue].filter(Boolean).map(item => item.eventId));
    assert.ok(state.phases.includes("restore-main"));
    assert.deepEqual(state.errors, []);
    const logsDir = path.join(home, ".sinitek_cli/logs");
    const taskRef = hash(task.parent.id).slice(0, 16);
    const hostLogs = fs.readdirSync(logsDir).filter(name => /^sinitek-cli\.\d.*\.log$/u.test(name))
      .flatMap(name => fs.readFileSync(path.join(logsDir, name), "utf8").split("\n"));
    const lines = hostLogs.filter(line => line.includes("] loop-plus-clone-review-") && line.includes(taskRef));
    const dataFor = (line) => JSON.parse(line.slice(line.indexOf(" | ") + 3));
    if (automaticWake) {
      const wake = hostLogs.find(line => line.includes("] loop-plus-main-woken |") && dataFor(line).taskId === task.parent.id);
      assert.ok(wake, "host patrol recovered the stopped main task without a Continue click");
      write(path.join(destination, "watchdog.log"), wake + "\n");
    }
    const handoffs = lines.filter(line => line.includes("] loop-plus-clone-review-main |")).map(dataFor);
    assert.equal(handoffs.length, 1);
    assert.equal(handoffs[0].reason, "reports-read");
    const batch = handoffs[0].batch;
    const successful = lines.filter(line => dataFor(line).batch === batch);
    for (const reason of ["reviewer-started", "verified"]) assert.deepEqual(successful.map(dataFor).filter(row => row.reason === reason)
      .map(row => [row.slot, row.slotItems, row.count]).sort(), [[1, 3, 9], [2, 3, 9], [3, 3, 9]]);
    const reasons = successful.map(line => dataFor(line).reason);
    assert.ok(reasons.lastIndexOf("reviewer-started") < reasons.indexOf("verified"));
    assert.ok(reasons.lastIndexOf("verified") < reasons.indexOf("reports-read"));
    write(path.join(destination, "installed-continue.log"), successful.join("\n") + "\n");
    if (compactBeforeReview) {
      const compact = hostLogs.filter(line => /\] (?:auto-context-compact-after-run-overlap-loop-dispatch|context-compact-codex-complete|auto-context-compact-after-run-finished) \|/u.test(line)
        && Object.values(dataFor(line)).includes(nativeSession));
      write(path.join(destination, "compaction.log"), compact.join("\n") + "\n");
      assert.ok(compact.some(line => line.includes("] context-compact-codex-complete |")), "native compaction completed on the restored session");
      const finished = compact.find(line => line.includes("] auto-context-compact-after-run-finished |") && dataFor(line).compacted);
      const opening = successful.find(line => dataFor(line).reason === "opening");
      const timestamp = line => Date.parse(line.slice(1, line.indexOf("]")));
      assert.ok(finished && opening && timestamp(finished) <= timestamp(opening), "the recovered thread finished compacting before fork");
      note.compaction = { finishedBeforeFork: true, waitedAtAdmission: successful.some(line => dataFor(line).reason === "compaction-finished") };
    }
    Object.assign(note, { batch, taskRef, reviewed: snapshot.seenAttempts.length, wireApiConfigured: /wire_api\s*=\s*"responses"/u.test(fs.readFileSync(path.join(codexDir, "config.toml"), "utf8")), passed: true });
    assert.ok(note.wireApiConfigured);
  } finally {
    releaseReview();
    browser?.close();
    if (!note.activation && fs.existsSync(path.join(root, "driver-stage.json"))) note.startup = read(path.join(root, "driver-stage.json"));
    write(path.join(root, "host-finish.signal"), "done");
    if (app && app.exitCode === null) {
      try { await until("isolated application exit", () => app.exitCode !== null || app.signalCode, 5000); }
      catch { app.kill(); }
    }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    write(path.join(destination, "installed-continue.json"), note);
    console.log(JSON.stringify({ root, phases: state.phases, errors: state.errors, passed: note.passed === true }));
  }
}
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
