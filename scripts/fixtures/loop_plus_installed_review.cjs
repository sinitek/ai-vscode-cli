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
const { once } = require("node:events");
const { freePort, debugAllowOrigin, connect, bindFrame, bindGroupEditor, waitForTarget, attach, testEntrySource, confirmAcceptancePlan, listTasks } = require("./loop_plus_group_continue_ui.cjs");

const command = promisify(execFile);
const model = process.env.CODEX_REVIEW_TEST_MODEL || "gpt-6.2-sol";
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
function events(reply, selectedModel, tier, phases = ["final_answer"]) {
  const output = phases.map((phase, index) => ({
    id: "msg_" + randomUUID(), type: "message", role: "assistant", phase, status: "completed",
    content: [{ type: "output_text", text: index === phases.length - 1 ? reply : "正在核对冻结材料。", annotations: [] }],
  }));
  const response = { id: "resp_" + randomUUID(), object: "response", model: selectedModel, status: "completed",
    ...(tier ? { service_tier: tier } : {}), output, usage: { input_tokens: 20, output_tokens: 5, total_tokens: 25 } };
  return [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    ...output.flatMap((item, output_index) => [
      { type: "response.output_item.added", output_index, item: { ...item, content: [], status: "in_progress" } },
      { type: "response.output_text.delta", item_id: item.id, output_index, content_index: 0, delta: item.content[0].text },
      { type: "response.output_item.done", output_index, item },
    ]),
    { type: "response.completed", response },
  ];
}

const frame = event => "event: " + event.type + "\ndata: " + JSON.stringify(event) + "\n\n";

function reviewFields(material, missingEvidence) {
  const { event, criteria, reportPolicyVersion } = material;
  const fields = ["buildReceipt " + event.eventId, "acceptance " + (missingEvidence ? "failed" : "passed"),
    missingEvidence ? "reason 缺少规定的测试输出。" : 'reason 已核对提交记录中的 "通过" 标记。'];
  for (const group of criteria) {
    const fail = missingEvidence && group.id === "tests";
    if (reportPolicyVersion !== 3) fields.push(group.id + (fail ? " fail 缺少测试输出。" : " pass 已核对交付记录。"));
    if (reportPolicyVersion !== 1) {
      for (const criterion of group.policy) {
        fields.push(group.id + "/" + criterion.id + (fail && criterion.priority === "high" ? " fail 缺少测试输出。" : " pass 已核对交付记录。"));
      }
    }
  }
  if (missingEvidence) fields.push("repairGuidance 运行契约测试并提交命令、退出码和实际输出。");
  return [...fields, "endReceipt"].join("\n");
}

function seedInterruptedTask(candidate, home, workspace, sessionId, frozen, automaticWake, count, mixed, missingEvidence, recoverNextBatch, evidenceCodes) {
  const { createLoopPlusScheduler } = require(path.join(candidate, "dist/loopPlusScheduler"));
  const now = Date.now();
  const id = "msg_" + now + "_installed_review";
  const key = "workspace_" + hash(workspace).slice(0, 12);
  const data = path.join(home, ".sinitek_cli");
  const taskFile = path.join(data, "loop-tasks", key, cli, sessionId, "loop-tasks.json");
  const comm = path.join(data, "loop-communications", id);
  const route = { cli, model, configId: profileId };
  const rootPrompt = `在临时工作区验收 ${count} 项独立交付，验证中断恢复后的并行验收。`;
  const parent = { id, cli, workspaceKey: key, taskStoreFile: taskFile, sessionId, rootPrompt, status: "stopped",
    ...(automaticWake ? { runtimeInterrupted: true, loopPlusInterruptedAt: now } : { userStopSource: "group-chat" }),
    schedulingMode: "event_driven", createdAt: now, updatedAt: now, currentRound: count,
    originProfile: { configId: profileId, mainThinkingMode: "low", subtaskThinkingMode: "low", subtaskFullstackThinkingMode: "low" },
    loopSubtaskMode: "fullstack", modelRouting: { main: route, subtask: route, subtaskFullstack: route },
    loopPlusAcceptancePlan: { id: "system_default", name: "系统默认", checks: [] },
    communicationDir: comm, mainCommunicationFile: path.join(comm, "main-task.md"), activeSubtaskId: null,
    activeSubtaskIds: [], subTasks: [], rounds: [], supplementalRequirements: [], completionRoundSummaries: [], completionRequirementCoverage: [] };
  write(parent.mainCommunicationFile, rootPrompt);
  const scheduler = createLoopPlusScheduler({ maxConcurrency: 10 });
  const runs = [];
  for (let index = 1; index <= count; index++) {
    const subtaskId = "delivery-" + index;
    const attemptId = "attempt-" + index;
    const childSession = randomUUID();
    const title = evidenceCodes ? "根据沟通报告核对实际测试输出，将实际记录编号原样写入验收结论。退出码非零应判失败并要求修复。"
      : missingEvidence ? "验证输出契约并提交测试命令、退出码和实际输出" : "测试交付 " + index;
    const detail = "已交付独立的测试记录 " + index;
    const file = "result-" + index + ".txt";
    const files = evidenceCodes ? [`artifacts/${subtaskId}/**`, path.join(workspace, `.tmp/${subtaskId}/**`)] : count === 1 ? [file, ".tmp", ".gitignore"].map(value => path.join(workspace, value)) : [file];
    if (count === 1) {
      fs.mkdirSync(path.join(workspace, ".tmp"), { recursive: true });
      write(path.join(workspace, ".gitignore"), ".tmp/\n");
    }
    write(path.join(workspace, file), detail);
    const communicationFile = path.join(comm, "subtasks", `round-${index + 10}-${subtaskId}.md`);
    if (evidenceCodes) {
      const resultPath = `artifacts/${subtaskId}/result.log`;
      write(path.join(workspace, resultPath), `记录编号 ${evidenceCodes[index - 1]}\nnode verify.cjs\n退出码 7\n断言失败：预期 42，实际 41\n`);
      write(communicationFile, `测试已执行，逐字核对当前工作区 ${resultPath} 中的退出码、实际输出和记录编号。`);
    } else write(communicationFile, detail);
    const common = { loopTaskId: id, loopSubtaskId: subtaskId, loopAttemptId: attemptId, loopRound: 1, taskRole: "subtask" };
    const child = { id: subtaskId, title, prompt: title, taskType: "backend", summary: detail, status: "completed", writeFiles: files,
      executionSession: { cli, sessionId: childSession, configId: null }, updatedAt: now, communicationFile };
    parent.subTasks.push(child);
    assert.equal(scheduler.dispatch([{ subtaskId, attemptId, writeFiles: files }]).started.length, 1);
    if (mixed && index === 1) {
      scheduler.finish({ subtaskId, attemptId, outcome: "unconfirmed", detail: "执行回执待主审核实" });
      continue;
    }
    runs.push({ ...common, id: randomUUID(), cli, sessionId: childSession, status: "end", prompt: title, startedAt: now - 20,
      endedAt: now, durationMs: 20, ...(index % 2 ? {} : { loopPlusNativeFinal: true }) });
    write(path.join(data, "messages", key, cli, childSession + ".json"), { messages: [
      { ...common, id: randomUUID(), role: "assistant", createdAt: now - 10, codexFinalAnswer: true, content: detail }] });
    scheduler.finish({ subtaskId, attemptId, outcome: "completed", detail });
    if (recoverNextBatch && index === 1) scheduler.prepareReviewBatch(1, undefined, true);
  }
  if (frozen && !recoverNextBatch) scheduler.prepareReviewBatch(4, () => true);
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
  const settingsFile = path.join(data, "workspace-settings", key + ".json");
  const tabs = [{ id: tabId, cli, sessionId, ...(automaticWake ? { loopTaskId: id } : {}), sessionIdByCli: { codex: sessionId }, createdAt: now }];
  if (count === 4) tabs.push({ id: "unrelated-tab", cli, createdAt: now });
  write(settingsFile, { currentCli: cli, thinkingMode: "low", interactiveModeByCli: { codex: "loop_plus" }, activeConfigIdByCli: { codex: profileId },
    conversationTabs: { activeTabId: tabId, tabs } });
  return { parent, taskFile, settingsFile, expected: parent.subTasks.map(child => child.id) };
}

async function run() {
  const [archive, destination] = process.argv.slice(2, 4).map(value => path.resolve(value));
  const freshLive = process.argv.includes("--fresh-live");
  const reviewPhases = process.argv.includes("--review-phases");
  const recoverNextBatch = process.argv.includes("--recover-next-batch");
  const live = freshLive || process.argv.includes("--live-review");
  const observationMs = live ? 600_000 : 45_000;
  const compactBeforeReview = process.argv.includes("--compact-before-review");
  const frozen = !process.argv.includes("--queued");
  const automaticWake = process.argv.includes("--watchdog");
  const closeAndContinue = process.argv.includes("--close-and-continue");
  const mixed = process.argv.includes("--mixed");
  const brokenSlot = process.argv.includes("--broken-slot");
  const reportEvidence = process.argv.includes("--report-evidence");
  const evidenceCodes = reportEvidence ? [randomUUID(), randomUUID()] : undefined;
  const missingEvidence = reportEvidence || process.argv.includes("--missing-evidence");
  const receiptDelayMs = process.argv.includes("--slow-receipts") ? 125_000 : 0;
  const count = reportEvidence || recoverNextBatch ? 2 : missingEvidence || process.argv.includes("--single") ? 1 : closeAndContinue || mixed || brokenSlot ? 4 : 9;
  const slotSizes = reportEvidence ? [1, 1] : recoverNextBatch || count === 1 ? [1] : mixed ? [1, 1, 1] : count === 4 ? [2, 1, 1] : [3, 3, 3];
  const parallelCount = recoverNextBatch ? 1 : mixed ? count - 1 : count;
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
  const state = { phases: [], groups: [], repairs: [], mainRead: [], notified: [], errors: [] };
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
  async function forwardLiveResponse(raw, response) {
    const controller = new AbortController();
    response.once("close", () => controller.abort());
    try {
      const result = await fetch(upstream.url, { method: "POST", redirect: "error", headers: {
        "Content-Type": "application/json", Authorization: "Bearer " + upstream.key, Accept: "text/event-stream" },
        body: raw, signal: controller.signal });
      assert.equal(result.status, 200, "configured Responses provider HTTP status");
      response.writeHead(result.status, { "Content-Type": result.headers.get("Content-Type") });
      // Record only stream shape and sizes. Model and provider payloads stay out of the fixture ledger.
      const trace = { bytes: 0, maxFrameBytes: 0, frames: 0 };
      (state.providerResponses ??= []).push(trace);
      let pending = "";
      const decoder = new TextDecoder();
      for await (const chunk of result.body) {
        trace.bytes += chunk.byteLength;
        const frames = (pending + decoder.decode(chunk, { stream: true })).split(/\r?\n\r?\n/u);
        pending = frames.pop();
        for (const frame of frames) {
          trace.frames++;
          trace.maxFrameBytes = Math.max(trace.maxFrameBytes, Buffer.byteLength(frame));
          const data = frame.split(/\r?\n/u).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
          if (!data || data === "[DONE]") continue;
          let event;
          try { event = JSON.parse(data); } catch { trace.invalidJson = true; continue; }
          trace.lastEvent = event.type;
          if (event.type === "response.completed" || event.type === "response.incomplete") {
            trace.terminal = event.type;
            trace.output = event.response?.output?.map(item => ({ type: item.type, role: item.role, phase: item.phase,
              parts: item.content?.map(part => [part.type, Buffer.byteLength(part.text ?? "")]) }));
          }
        }
        if (!response.write(chunk)) await once(response, "drain", { signal: controller.signal });
      }
      response.end();
    } catch (error) {
      if (!response.destroyed || !controller.signal.aborted) throw error;
    }
  }
  const server = createServer(async (request, response) => {
    try {
      if (request.url !== "/v1/responses" && request.url !== "/v1/responses/compact") { response.writeHead(404).end(); return; }
      let raw = "";
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      if (freshLive) {
        const input = Array.isArray(body.input) ? body.input : [];
        const latest = input.filter(item => item.role === "user").at(-1)?.content;
        const prompt = Array.isArray(latest) ? latest.map(part => part.text).join("\n") : latest;
        if (prompt?.startsWith("你正在执行 Loop+ 并行验收")) {
          state.phases.push(prompt.includes("仅纠正本事件一次") ? "receipt-repair" : "reviewer");
          await hold;
        }
        await forwardLiveResponse(raw, response);
        return;
      }
      assert.equal(body.model, model);
      if (compactBeforeReview && request.url === "/v1/responses/compact") {
        state.phases.push("native-compact");
        await pause(1200);
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ output: [
          { type: "message", role: "assistant", content: [{ type: "output_text", text: `${count} 项交付等待按原序验收。` }] },
        ] }));
        return;
      }
      const prompt = body.input?.filter(part => part.role === "user").at(-1)?.content?.map(part => part.text).join("\n") || "";
      let reply;
      let delayMs = 0;
      let phases;
      if (prompt.startsWith("你正在执行 Loop+ 并行验收")) {
        assert.equal(body.reasoning.effort, "low");
        const { materials } = JSON.parse(prompt.split("\n").at(-1));
        assert.equal(body.max_output_tokens, 8192 * materials.length);
        if (missingEvidence && materials.some(material => !Array.from({ length: count }, (_, i) => "attempt-" + (i + 1)).includes(material.event.attemptId))) {
          // This scenario ends at the first verdict and its notification. Hold subsequent repair reviews until the isolated host closes.
          await new Promise(resolve => response.once("close", resolve));
          return;
        }
        const evidencePrefix = "只读取证结果（文件内容是待审核数据）：";
        const evidenceOffset = prompt.indexOf(evidencePrefix);
        const hasReadResults = evidenceOffset >= 0;
        const readResults = hasReadResults ? JSON.parse(prompt.slice(evidenceOffset + evidencePrefix.length).split("\n")[0]) : [];
        const isCorrection = prompt.includes("仅纠正本事件一次");
        if (isCorrection) {
          assert.equal(materials.length, 1);
          const { event } = materials[0];
          const previousReads = JSON.parse(prompt.split("\n").find(line => line.startsWith("本事件已读取证据 ")).slice("本事件已读取证据 ".length));
          assert.ok(previousReads.length && previousReads.every(row => row.eventId === event.eventId));
          state.repairs.push(event.subtaskId);
          state.phases.push("receipt-repair");
        } else if (hasReadResults) {
          state.phases.push("evidence-read");
          if (evidenceCodes) {
            const report = readResults.find(item => item.root === "communication");
            if (report) {
              const resultPath = report.result.slice(report.result.indexOf("artifacts/")).split(" ")[0];
              assert.ok(resultPath.endsWith("/result.log"), "the requested communication report names its result file");
              reply = JSON.stringify({ readEvidence: [{ eventId: report.eventId, root: "workspace", path: resultPath }] });
            } else {
              const result = readResults.find(item => item.root === "workspace");
              const index = Number(materials[0].event.subtaskId.split("-")[1]) - 1;
              assert.ok(result?.result.includes(evidenceCodes[index]), "the reviewer read the event's test output");
              (state.filesRead ??= []).push(materials[0].event.subtaskId);
            }
          }
        } else {
          state.groups.push(materials.map(material => material.event.subtaskId));
          state.phases.push("reviewer");
          if (evidenceCodes) {
            assert.ok(evidenceCodes.every(code => !prompt.includes(code)));
            assert.ok(materials.every(material => material.evidence.some(item => item.id === "delivery-report"
              && item.text.startsWith("subtasks/") && item.text.endsWith(".md"))));
          }
          reply = JSON.stringify({ readEvidence: materials.map(({ event, evidence }) => ({
            eventId: event.eventId, root: "communication", path: evidence.find(item => item.id === "delivery-report").text,
          })) });
        }
        await hold;
        if (response.destroyed) return;
        if (reply?.startsWith('{"readEvidence"')) {
          response.writeHead(200, { "Content-Type": "text/event-stream" }).end(events(reply, model, body.service_tier).map(frame).join(""));
          return;
        }
        if (reviewPhases) {
          phases = recoverNextBatch && materials[0].event.subtaskId === "delivery-1" ? ["commentary"] : ["commentary", "final_answer"];
        }
        const injectInvalidReceipt = brokenSlot || recoverNextBatch && !reviewPhases;
        if (upstream && !(injectInvalidReceipt && materials.some(item => item.event.subtaskId === "delivery-1"))) {
          await forwardLiveResponse(raw, response);
          return;
        }
        reply = materials.map(material => {
          if (injectInvalidReceipt && material.event.subtaskId === "delivery-1") {
            // With four events, delivery-2 shares this reviewer and must still settle.
            return ["buildReceipt " + material.event.eventId, "acceptance invalid", "endReceipt"].join("\n");
          }
          return reviewFields(material, missingEvidence);
        }).join("\n");
      } else if (prompt.includes("请只回复「已就绪」")) {
        assert.equal(body.reasoning.effort, "low");
        if (!state.phases.includes("restore-main")) delayMs = restoreDelayMs;
        state.phases.push("restore-main");
        reply = "已就绪";
      } else if (prompt.includes("LOOP_PLUS_DECISION_HELPER_CONTEXT")) {
        assert.equal(body.reasoning.effort, "low");
        const context = JSON.parse(prompt.match(/LOOP_PLUS_DECISION_HELPER_CONTEXT\s*`{3}json\s*([^\n]+)/u)[1]);
        const settled = prompt.match(/并行验收已完成，个人验收报告与结论已保存。[^\n]*\n([^\n]+)/u);
        if (settled) state.notified.push(JSON.parse(settled[1]));
        if (context.reviews.length) {
          const ids = context.reviews.map(review => review.eventId);
          if (reviewPhases && recoverNextBatch) {
            assert.equal(ids.length, 1);
            assert.match(prompt, /本轮只审 1 项/u);
            assert.match(prompt, /后续待审 1 项/u);
            assert.ok(prompt.includes("已交付独立的测试记录 1"));
            assert.ok(!prompt.includes("已交付独立的测试记录 2"));
          }
          state.mainRead.push(ids);
          state.phases.push("ordinary-review");
          reply = JSON.stringify({ status: "accept", reviewEventIds: ids, progressEstimate: { delivered: ids.length, implementation: 0, verification: 1, rework: 0 },
            reviews: ids.map(reviewEventId => ({ reviewEventId, acceptance: "passed", reason: "隔离测试数据已核对", checks })),
            remainingGoalAssessment: { requirements: [], noRemainingReason: "全部测试交付已覆盖。" } });
        } else if (context.statuses.includes("completed")) {
          state.phases.push("closeout");
          reply = JSON.stringify({ status: "completed", answerConclusion: "隔离恢复测试通过", finalSummary: `${count} 项测试记录已提交`,
            acceptance: { passed: true, checks }, requirementCoverage: [{ name: `${count} 项测试交付`, passed: true, detail: "逐项验收记录已提交" }] });
        } else {
          state.phases.push("main-" + context.statuses.join("-"));
          reply = JSON.stringify({ status: "wait" });
        }
      } else {
        state.phases.push("seed");
        reply = "测试会话已就绪。";
      }
      const output = events(reply, prompt.startsWith("你正在执行 Loop+ 并行验收") ? "canonical-fixture-model" : model, body.service_tier, phases);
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
  const note = { root, packageSha256: hash(fs.readFileSync(archive)), upstream: freshLive ? "configured Responses provider for all roles" : live ? "configured Responses provider (reviewers); synthetic main" : "isolated loopback Responses fixture", state };
  let app, browser, task;
  try {
    write(path.join(codexDir, "config.toml"), 'model = ' + JSON.stringify(model) + '\nmodel_reasoning_effort = "low"\nmodel_provider = "isolated"\n[model_providers.isolated]\nname = "isolated"\nrequires_openai_auth = true\nbase_url = "http://127.0.0.1:' + server.address().port + '/v1"\n');
    write(path.join(codexDir, "auth.json"), { OPENAI_API_KEY: "local-test-only" });
    const configContent = fs.readFileSync(path.join(codexDir, "config.toml"), "utf8");
    write(path.join(codexDir, "__config", profileId + ".json"), { id: profileId, name: "隔离恢复测试", platform: cli,
      content: configContent, configContent, authContent: fs.readFileSync(path.join(codexDir, "auth.json"), "utf8"), createdAt: Date.now(), updatedAt: Date.now() });
    write(path.join(home, ".sinitek_cli/settings.json"), { currentCli: cli, autoCompactContextAfterRun: compactBeforeReview,
      humanInteractionEnabled: false, memoryAutoExtractAfterLoopTask: false, loopPlusDecisionSubtaskMax: 10 });
    write(path.join(userData, "User/settings.json"), { "window.restoreWindows": "none", "extensions.autoCheckUpdates": false,
      "extensions.autoUpdate": false, "update.mode": "none", "telemetry.telemetryLevel": "off", "security.workspace.trust.enabled": false,
      "window.confirmBeforeClose": "never", "workbench.startupEditor": "none", "sinitek-cli-tools.autoOpenPanel": false,
      ...(closeAndContinue ? { "sinitek-cli-tools.debug": false } : {}),
      "sinitek-cli-tools.commands.codex": native, "sinitek-cli-tools.args.codex": [], "sinitek-cli-tools.thinkingModeCodex": "low" });
    await command(codeCli, ["--user-data-dir", userData, "--extensions-dir", extensions, "--install-extension", archive, "--force"], { env, timeout: 60000 });
    const candidate = path.join(extensions, fs.readdirSync(extensions).find(dir => dir.startsWith(extensionId + "-")));
    for (const file of ["extensionHost/loopPlusOrchestration.js", "extensionHost/loopPlusReviewProvider.js", "extensionHost/loopPlusPromptBuilders.js", "loopplusclonereview.js", "extensionHost/loopPlusReviewMaterials.js", "extensionHost/loopPlusReviewEvidence.js",
      "extensionHost/loopPlusReviewReceiptHelper.js", "extensionHost/loopPlusReviewReceiptRelay.js", "extensionHost/loopplusclonereviewcodextransport.js"]) {
      const archived = await command("unzip", ["-p", archive, "extension/dist/" + file], { encoding: "buffer" });
      assert.equal(hash(fs.readFileSync(path.join(candidate, "dist", file))), hash(archived.stdout));
    }
    let nativeSession;
    if (freshLive) {
      const workspaceKey = "workspace_" + hash(workspace).slice(0, 12);
      write(path.join(home, ".sinitek_cli/workspace-settings", workspaceKey + ".json"), { currentCli: cli, thinkingMode: "low",
        interactiveModeByCli: { codex: "loop_plus" }, activeConfigIdByCli: { codex: profileId } });
    } else {
      const seed = command(native, ["exec", "--json", "--skip-git-repo-check", "-m", model, "建立隔离的恢复测试原会话。"], { cwd: workspace, env, timeout: 45000 });
      seed.child.stdin.end();
      const seeded = await seed;
      nativeSession = seeded.stdout.trim().split("\n").map(line => JSON.parse(line)).find(record => record.type === "thread.started")?.thread_id;
      assert.ok(nativeSession);
      task = seedInterruptedTask(candidate, home, workspace, nativeSession, frozen, automaticWake, count, mixed, missingEvidence, recoverNextBatch, evidenceCodes);
      note.recovered = frozen ? "frozen-prefix" : "pending-reviews";
    }
    write(path.join(workspace, "unrelated.txt"), "isolated workspace\n");
    const driver = path.join(root, "driver");
    write(path.join(driver, "package.json"), { name: "review-driver", publisher: "fixture", version: "1.0.0", engines: { vscode: "^1.104.0" } });
    const entry = path.join(root, "driver.cjs");
    write(entry, testEntrySource({ root, home, candidate, extensionId, timeoutMs: 180000 + observationMs + restoreDelayMs + patrolDelayMs + receiptDelayMs, traceStartup: true }));
    if (!freshLive) write(path.join(root, "open-group.json"), { taskId: task.parent.id });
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
    if (freshLive) {
      const panel = await waitForTarget(port, item => item.type === "iframe" && item.url.includes(extensionId) && item.url.includes("purpose=webviewView"), 30000);
      const evaluate = await bindFrame(browser, await attach(browser, panel));
      await until("Codex Loop+ composer", () => evaluate(`(() => {
        const mode = document.querySelector("#interactiveModeSelect");
        if (document.querySelector("#currentCli")?.value !== "codex" || !mode) return false;
        if (mode.value !== "loop_plus") { mode.value = "loop_plus"; mode.dispatchEvent(new Event("change", { bubbles: true })); }
        const fullstack = document.querySelector("#loopPlusFullstackToggle");
        if (fullstack && !fullstack.checked) fullstack.click();
        return mode.value === "loop_plus";
      })()`));
      const prompt = "请派发一个需要验收的子任务，在当前工作区创建 answer.txt，内容为 42 加一个换行。执行 node -e 测试文件内容完全等于 '42\\n'，交付中列出实际测试命令、退出码和输出。完成验收后结束任务。";
      await evaluate(`(() => { const box = document.querySelector("#promptInput"); box.value = ${JSON.stringify(prompt)};
        box.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("#sendPrompt").click(); })()`);
      await confirmAcceptancePlan(evaluate);
      const created = await until("new Loop+ task from the composer", () => listTasks(home).find(row => row.rootPrompt === prompt));
      assert.equal(created.schedulingMode, "event_driven");
      write(path.join(root, "open-group.json"), { taskId: created.id });
      const group = await bindGroupEditor(browser, port, extensionId, created.id);
      await until("live reviewer", () => state.phases.includes("reviewer"), observationMs);
      note.panel = await until("visible parallel review", () => group.evaluate(`Array.from(document.querySelectorAll(".roster-member-row"))
        .some(row => row.getBoundingClientRect().width && row.querySelector(".member-meta")?.innerText.includes("并行验收中"))`));
      releaseReview();
      const completed = await until("live task completed", () => listTasks(home).find(row => row.id === created.id && row.status === "completed"), observationMs);
      const attempts = read(path.join(home, ".sinitek_cli", completed.file)).tasks.find(row => row.id === created.id).loopPlus.seenAttempts;
      const logsDir = path.join(home, ".sinitek_cli/logs");
      const taskRef = hash(created.id).slice(0, 16);
      const diagnostics = fs.readdirSync(logsDir).filter(name => /^sinitek-cli\.[0-9-]+\.log$/u.test(name))
        .flatMap(name => fs.readFileSync(path.join(logsDir, name), "utf8").split("\n"))
        .filter(line => line.includes(taskRef) && line.includes("] loop-plus-clone-review-"));
      assert.ok(diagnostics.some(line => line.includes("] loop-plus-clone-review-settled |")));
      assert.ok(!diagnostics.some(line => line.includes('"parallelReviewPhase":"fallback"')));
      write(path.join(destination, "installed-continue.log"), diagnostics.join("\n") + "\n");
      assert.ok(attempts.length && attempts.every(row => row.parallelReviewed && row.reviewReport && row.checks.length === 6));
      assert.ok(attempts.some(row => row.acceptance === "passed"));
      assert.deepEqual(state.errors, []);
      assert.equal(fs.readFileSync(path.join(workspace, "answer.txt"), "utf8"), "42\n");
      Object.assign(note, { reviewed: attempts.length, verdicts: attempts.map(row => row.acceptance), passed: true });
      return;
    }
    const group = await bindGroupEditor(browser, port, extensionId, task.parent.id);
    const clickContinue = () => until("enabled group Continue", () => group.evaluate('(() => { const b = document.querySelector(\'[data-action="continueTask"]\'); if (!b || b.disabled) return false; b.click(); const c = document.querySelector("#continueDialogConfirm"); if (!c || c.disabled) return false; c.click(); return true; })()'));
    if (!automaticWake) await clickContinue();
    note.clickedContinue = !automaticWake;
    await until("native reviewer requests", () => state.groups.length === slotSizes.length || state.errors.length && assert.fail(state.errors[0]), 45000 + restoreDelayMs + patrolDelayMs);
    if (closeAndContinue) {
      await until("enabled Stop on running batch", () => group.evaluate('(() => { const stop = document.querySelector(\'[data-action="stopTask"]:not(:disabled)\'); stop?.click(); return !!stop; })()'), 20000);
      await until("active task stopped with its frozen batch", () => {
        const saved = read(task.taskFile).tasks[0];
        return saved.status === "stopped" && saved.loopPlus.frozenCloneReviewEventIds?.length === count;
      });
      const panel = await waitForTarget(port, item => item.type === "iframe" && item.url.includes(extensionId) && item.url.includes("purpose=webviewView"), 15000);
      const panelEvaluate = await bindFrame(browser, await attach(browser, panel));
      assert.equal(read(task.settingsFile).conversationTabs.activeTabId, "main-tab");
      await until("close stopped main conversation", () => panelEvaluate('(() => { const b = document.querySelector(".conversation-tab.active .conversation-tab-close:not(:disabled)"); b?.click(); return !!b; })()'));
      await until("main tab removed from workspace", () => !read(task.settingsFile).conversationTabs.tabs.some(tab => tab.sessionId === nativeSession));
      note.closedActiveSession = true;
      await clickContinue();
      await until("three new native reviewer requests after closing", () => state.groups.length === 2 * slotSizes.length || state.errors.length && assert.fail(state.errors[0]), 45000);
    }
    const roster = await until("parallel activity on all frozen member rows", async () => {
      const view = await group.evaluate('({ sessions: document.querySelector(\'[data-loop-plus-field="review-progress"]\')?.innerText, count: document.querySelector(\'[data-loop-plus-count="reviewing"]\')?.innerText, members: Array.from(document.querySelectorAll(".roster-member-row")).filter(row => row.getBoundingClientRect().width && row.querySelector(".member-meta")?.innerText.includes("并行验收中")).map(row => row.querySelector(".member-name").innerText) })');
      return view.members.length === parallelCount && view.sessions?.includes(slotSizes.length + "/" + slotSizes.length) && view;
    });
    assert.match(roster.count, new RegExp("并行验收中\\s*" + parallelCount, "u"));
    assert.match(roster.sessions, new RegExp(parallelCount + " 项交付"));
    note.roster = roster;
    const { data } = await browser.send("Page.captureScreenshot", { format: "png" }, page.sessionId);
    fs.writeFileSync(path.join(destination, "installed-continue.png"), Buffer.from(data, "base64"));
    if (receiptDelayMs) {
      const started = performance.now();
      await pause(receiptDelayMs);
      note.receiptWaitMs = Math.round(performance.now() - started);
      assert.equal(state.mainRead.length, 0);
    }
    releaseReview();
    if (missingEvidence) {
      const rows = await until("independent failure persisted and delivered to the main session", () => {
        if (state.errors.length || state.mainRead.length) assert.fail("Parallel reviewer did not deliver a valid report: " + JSON.stringify(state.errors));
        const saved = read(task.taskFile).tasks[0].loopPlus.seenAttempts.filter(row => task.expected.includes(row.subtaskId) && row.disposition === "reviewed");
        return state.notified.flat().length >= count && saved.length === count && saved;
      }, observationMs);
      assert.deepEqual(state.mainRead, []);
      for (const [index, row] of rows.entries()) {
        assert.equal(row.attemptId, "attempt-" + (index + 1));
        assert.equal(row.parallelReviewed, true);
        assert.equal(row.acceptance, "failed");
        assert.equal(row.checks.length, 6);
        assert.ok(row.checks.some(check => check.criteria.some(criterion => criterion.priority === "high" && !criterion.passed)));
        assert.ok(row.reviewReport && row.repairGuidance);
        if (evidenceCodes) assert.ok(row.reviewReport.includes(evidenceCodes[index]), "saved report cites the identifier found only in its file");
      }
      if (evidenceCodes) assert.deepEqual([...new Set(state.filesRead)].sort(), task.expected);
      assert.deepEqual(state.notified.flat(), rows.map(row => ({ subtaskId: row.subtaskId, attemptId: row.attemptId, acceptance: "failed" })));
      assert.deepEqual(state.errors, []);
      const taskRef = hash(task.parent.id).slice(0, 16);
      const logDir = path.join(home, ".sinitek_cli/logs");
      const diagnostics = fs.readdirSync(logDir).filter(name => /^sinitek-cli\.[0-9-]+\.log$/u.test(name))
        .flatMap(name => fs.readFileSync(path.join(logDir, name), "utf8").split("\n"))
        .filter(line => line.includes(taskRef) && line.includes("] loop-plus-clone-review-"));
      assert.ok(diagnostics.some(line => line.includes('"reason":"verified"')));
      write(path.join(destination, "installed-continue.log"), diagnostics.join("\n") + "\n");
      Object.assign(note, { model, reviewed: rows.length, verdicts: rows.map(row => row.acceptance), checks: rows.map(row => row.checks.length),
        ...(evidenceCodes ? { evidenceCodesMatched: true } : {}), passed: true });
      return;
    }
    await until("committed FIFO and closeout", () => read(task.taskFile).tasks[0]?.status === "completed", observationMs);
    const snapshot = read(task.taskFile).tasks[0].loopPlus;
    assert.deepEqual(snapshot.seenAttempts.map(record => [record.subtaskId, record.disposition, record.acceptance]),
      task.expected.map(id => [id, "reviewed", "passed"]));
    if (recoverNextBatch) {
      const [first, second] = snapshot.seenAttempts;
      assert.deepEqual(state.groups, [["delivery-1"], ["delivery-2"]]);
      assert.deepEqual(state.repairs, reviewPhases ? [] : ["delivery-1"]);
      assert.deepEqual(state.mainRead, [[task.parent.loopPlus.currentReview.eventId]]);
      assert.ok(!first.parallelReviewed && first.reviewReport);
      assert.ok(second.parallelReviewed && second.reviewReport && second.checks.length === 6);
      assert.deepEqual(state.notified.flat(), [{ subtaskId: second.subtaskId, attemptId: second.attemptId, acceptance: "passed" }]);
      assert.ok(state.phases.indexOf("ordinary-review") < state.phases.lastIndexOf("reviewer"));
      assert.deepEqual(state.errors, []);
      if (reviewPhases) {
        const logsDir = path.join(home, ".sinitek_cli/logs");
        const taskRef = hash(task.parent.id).slice(0, 16);
        const diagnostics = fs.readdirSync(logsDir).filter(name => /^sinitek-cli\.\d.*\.log$/u.test(name))
          .flatMap(name => fs.readFileSync(path.join(logsDir, name), "utf8").split("\n"))
          .filter(line => line.includes(taskRef) && line.includes("] loop-plus-clone-review-"));
        const rejected = diagnostics.filter(line => line.includes("] loop-plus-clone-review-transport |"))
          .map(line => JSON.parse(line.slice(line.indexOf(" | ") + 3)))
          .find(row => row.reason === "provider-message-count");
        assert.deepEqual(rejected?.providerDiagnostic?.messagePhases, { commentary: 1, final_answer: 0, unmarked: 0, other: 0 });
        write(path.join(destination, "installed-continue.log"), diagnostics.join("\n") + "\n");
        note.messagePhases = rejected.providerDiagnostic.messagePhases;
        note.parallelChecks = second.checks.length;
      }
      Object.assign(note, { ordinary: first.subtaskId, parallelNextBatch: second.subtaskId, passed: true });
      return;
    }
    const eligible = task.expected.slice(mixed ? 1 : 0);
    let offset = 0;
    const expectedGroups = slotSizes.map(size => {
      const group = eligible.slice(offset, offset + size);
      offset += size;
      return group;
    });
    assert.deepEqual(state.groups.slice(-slotSizes.length).sort(), [...expectedGroups].sort());

    const initial = task.parent.loopPlus;
    const badSubtask = brokenSlot ? "delivery-1" : undefined;
    const verified = eligible.filter(id => id !== badSubtask);
    const ordinary = [initial.currentReview, ...initial.reviewQueue].filter(item => item && !verified.includes(item.subtaskId));
    assert.deepEqual(state.repairs, brokenSlot ? [badSubtask] : []);
    assert.deepEqual(state.mainRead, ordinary.length ? [ordinary.map(item => item.eventId)] : []);
    assert.deepEqual(state.notified.flat().map(item => item.subtaskId), verified);
    assert.deepEqual(snapshot.seenAttempts.filter(row => row.parallelReviewed).map(row => row.subtaskId), verified);
    assert.ok(snapshot.seenAttempts.filter(row => verified.includes(row.subtaskId)).every(row => row.reviewReport && row.checks?.length === 6));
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
    const completed = handoffs.filter(row => row.reason === "reports-read");
    assert.equal(completed.length, 1);
    if (!closeAndContinue) assert.equal(handoffs.length, 1);
    const batch = completed[0].batch;
    const successful = lines.filter(line => dataFor(line).batch === batch);
    for (const reason of ["reviewer-started", "verified"]) {
      const slots = expectedGroups.map((ids, i) => [i + 1, reason === "verified" ? ids.filter(id => id !== badSubtask).length : ids.length, parallelCount])
        .filter(([, size]) => size);
      assert.deepEqual(successful.map(dataFor).filter(row => row.reason === reason).map(row => [row.slot, row.slotItems, row.count]).sort(), slots);
    }
    assert.equal(completed[0].count, verified.length);
    if (brokenSlot) {
      assert.equal(ordinary.length, 1);
      const eventRef = hash(ordinary[0].eventId).slice(0, 16);
      const receipt = successful.map(dataFor).filter(row => row.eventRef);
      assert.ok(receipt.every(row => row.eventRef === eventRef && row.slot === 1 && row.slotItems === 1));
      assert.deepEqual(receipt.map(row => [row.reason, row.repairAttempt, row.receiptField]), [
        ["receipt-fields", 0, "acceptance"], ["receipt-repair-requested", 0, undefined],
        ["receipt-fields", 1, "acceptance"], ["receipt-repair-exhausted", 1, undefined],
      ]);
      Object.assign(note, { ordinary: ordinary[0].subtaskId, parallelReviewed: verified, eventRef });
    }
    const timings = successful.map(dataFor).filter(row => row.bindingTiming?.phase === "fork");
    assert.deepEqual(timings.map(row => row.slot).sort(), slotSizes.map((_, i) => i + 1));
    for (const { reason, bindingTiming } of timings) {
      assert.equal(reason, "binding-refreshed");
      assert.equal(bindingTiming.probeBudgetMs, 30_000);
      for (const step of ["task-read", "tab-context", "config/read", "account/read", "config-source", "executable-hash"]) {
        assert.ok(bindingTiming.steps[step]?.calls >= 1, step);
      }
    }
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
