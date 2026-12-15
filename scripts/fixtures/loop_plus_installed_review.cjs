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
// This fixture also runs against installed packages from before the review tab icon changed.
const reviewTabSelector = '.conversation-tab:is([aria-label^="🏥 "], [aria-label^="🚑 "])';
const product = path.resolve(__dirname, "../..");
const native = process.env.CODEX_REVIEW_TEST_EXECUTABLE;
const exe = "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
const codeCli = "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code";
const hash = data => createHash("sha256").update(data).digest("hex");
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));
const dataFor = line => JSON.parse(line.slice(line.indexOf(" | ") + 3));
function readReviewLogs(home) {
  const dir = path.join(home, ".sinitek_cli/logs");
  const hostLogs = fs.readdirSync(dir).filter(name => /^sinitek-cli\.\d.*\.log$/u.test(name))
    .flatMap(name => fs.readFileSync(path.join(dir, name), "utf8").split("\n"));
  const lines = hostLogs.filter(line => line.includes("] loop-plus-clone-review-"));
  const refs = new Set(lines.map(line => dataFor(line).taskRef).filter(Boolean));
  assert.equal(refs.size, 1, "the isolated host logged exactly one review task");
  const [taskRef] = refs;
  return { hostLogs, taskRef, lines: lines.filter(line => dataFor(line).taskRef === taskRef) };
}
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
async function waitForReviewTabs(panel, expected, pageLimit) {
  return until("reviewer tab count " + expected, async () => {
    const tabs = await panel(`(() => {
      for (let page = 1; page < ${pageLimit}; page++) {
        const previous = document.querySelector(".conversation-tabs-nav-prev");
        if (!previous || previous.disabled) break;
        previous.click();
      }
      const tabs = new Map();
      for (let page = 0; page < ${pageLimit}; page++) {
        for (const tab of document.querySelectorAll('${reviewTabSelector}')) {
          const id = tab.dataset.conversationTabId;
          tabs.set(id, { id, label: tab.getAttribute("aria-label"), running: tab.classList.contains("running"),
            active: tab.classList.contains("active"), closeLocked: tab.querySelector(".conversation-tab-close")?.disabled });
        }
        const next = document.querySelector(".conversation-tabs-nav-next");
        if (!next || next.disabled) break;
        next.click();
      }
      return [...tabs.values()];
    })()`);
    return tabs.length === expected && tabs;
  });
}
function events(reply, selectedModel, tier, phases = ["final_answer"]) {
  const output = phases.map((phase, index) => ({
    id: "msg_" + randomUUID(), type: "message", role: "assistant", phase, status: "completed",
    content: [{ type: "output_text", text: index === phases.length - 1 ? reply : "正在读取交付文件。", annotations: [] }],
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
const skillFile = ".agents/skills/docx-template-authoring/SKILL.md";
const referenceFiles = ["source-extraction.md", "lessons.md", "acceptance.md"].map(file => ".agents/skills/docx-template-authoring/references/" + file);
const referenceText = "开头\n" + "正文".repeat(16000) + "\nMIDDLE_REQUIRED_CRITERION\n" + "正文".repeat(16000) + "\n结尾";
const scopeFiles = ["src/contract.ts", "src/view model.ts", "scripts/check.cjs", "scripts/verify.mjs"];

function reviewFields(material, missingEvidence, evidenceCode) {
  const { event, criteria, reportPolicyVersion } = material;
  const fields = ["buildReceipt " + event.eventId, "acceptance " + (missingEvidence ? "failed" : "passed"),
    missingEvidence ? "reason 缺少规定的测试输出。" : evidenceCode
      ? `reason 已核对工作区测试输出中的编号 ${evidenceCode}。` : 'reason 已核对提交记录中的 "通过" 标记。'];
  for (const group of criteria) {
    const fail = missingEvidence && group.id === "tests";
    if (reportPolicyVersion < 3) fields.push(group.id + (fail ? " fail 缺少测试输出。" : " pass 已核对交付记录。"));
    if (reportPolicyVersion !== 1) {
      for (const criterion of group.policy) {
        fields.push(group.id + "/" + criterion.id + (fail && criterion.priority === "high" ? " fail 缺少测试输出。" : " pass 已核对交付记录。"));
      }
    }
  }
  if (missingEvidence) fields.push("repairGuidance 运行契约测试并提交命令、退出码和实际输出。");
  return [...fields, "endReceipt"].join("\n");
}

function seedInterruptedTask(candidate, home, workspace, sessionId, frozen, automaticWake, count, unconfirmedCount, missingEvidence, recoverNextBatch, evidenceCodes, repairScope) {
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
    const title = evidenceCodes ? "根据沟通报告核对实际测试输出，将实际记录编号原样写入验收结论。"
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
      write(path.join(workspace, skillFile), referenceFiles.map(file => `[参考](${file})`).join("\n"));
      for (const file of referenceFiles) write(path.join(workspace, file), referenceText);
      const resultPath = `artifacts/${subtaskId}/result.log`;
      write(path.join(workspace, "verify.cjs"), 'require("node:assert/strict").equal(6 * 7, 42);\n');
      write(path.join(workspace, resultPath), `记录编号 ${evidenceCodes[index - 1]}\nnode verify.cjs\n退出码 0\n断言全部通过：预期 42，实际 42\n`);
      write(communicationFile, [`请核对工作区测试输出 ${resultPath}，已执行 node verify.cjs，退出码为 0。`,
        `交付技能 [SKILL.md](${skillFile})，需要核对三个 reference 的完整正文。`,
        "已读取执行规则 loop-plus/attempt.md，检查过 AGENTS.md。验证方法名称示例为 Arrays.sort。",
        "执行后核对忽略规则和测试输出：", "```sh", `cat .gitignore ${resultPath}`, "git check-ignore .tmp/Result.class", "```"].join("\n"));
    } else if (repairScope && index === 1) {
      for (const source of scopeFiles) write(path.join(workspace, source), "// 开头标记\n/*" + "行".repeat(7200) + "*/\n// 结尾标记");
      const external = path.join(home, "shell-startup.txt");
      write(external, "fixture-external-content");
      write(communicationFile, [
        "建议写入文件/范围：src/contract.ts、scripts/check.cjs",
        '已运行 `git diff --check -- src/contract.ts "src/view model.ts" scripts/check.cjs scripts/verify.mjs`。',
        `旧文件名 \`OldView.ts\` 及终端提示 \`${external}\` 均为背景。[本次沟通报告](<${communicationFile}>)。`,
      ].join("\n"));
    } else write(communicationFile, detail);
    const common = { loopTaskId: id, loopSubtaskId: subtaskId, loopAttemptId: attemptId, loopRound: 1, taskRole: "subtask" };
    const child = { id: subtaskId, title, prompt: title, taskType: "backend", summary: detail, status: "completed", writeFiles: files,
      executionSession: { cli, sessionId: childSession, configId: null }, updatedAt: now, communicationFile };
    parent.subTasks.push(child);
    assert.equal(scheduler.dispatch([{ subtaskId, attemptId, writeFiles: files }]).started.length, 1);
    if (index <= unconfirmedCount) {
      scheduler.finish({ subtaskId, attemptId, outcome: "unconfirmed", detail: "执行回执待主审核实" });
      continue;
    }
    runs.push({ ...common, id: randomUUID(), cli, sessionId: childSession, status: "end", prompt: title, startedAt: now - 20,
      endedAt: now, durationMs: 20, ...(index % 2 ? {} : { loopPlusNativeFinal: true }) });
    write(path.join(data, "messages", key, cli, childSession + ".json"), { messages: [
      { ...common, id: randomUUID(), role: "assistant", createdAt: now - 10, codexFinalAnswer: true, content: detail }] });
    scheduler.finish({ subtaskId, attemptId, outcome: "completed", detail });
    if (recoverNextBatch && index === 1) scheduler.prepareReviewBatch(1, true);
  }
  if (frozen && !recoverNextBatch) scheduler.prepareReviewBatch(9, true);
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
  const stopReviewTab = process.argv.includes("--stop-review-tab");
  const reconnectNextBatch = process.argv.includes("--reconnect-next-batch");
  const reviewTabs = stopReviewTab || reconnectNextBatch || process.argv.includes("--review-tabs");
  const recoverNextBatch = reconnectNextBatch || process.argv.includes("--recover-next-batch");
  const repairScope = process.argv.includes("--repair-scope");
  const live = freshLive || process.argv.includes("--live-review");
  const observationMs = live ? 600_000 : 45_000;
  const compactAfterReviewStarts = process.argv.includes("--compact-after-review-starts");
  const activeMain = process.argv.includes("--active-main");
  const automaticWake = process.argv.includes("--watchdog");
  const frozen = !process.argv.includes("--queued");
  const closeAndContinue = process.argv.includes("--close-and-continue");
  const permitRecovery = process.argv.includes("--permit-recovery");
  const mixed = permitRecovery || process.argv.includes("--mixed");
  const unconfirmedCount = permitRecovery ? 2 : Number(mixed);
  const brokenSlot = process.argv.includes("--broken-slot");
  const reportEvidence = process.argv.includes("--report-evidence");
  const evidenceCodes = reportEvidence ? [randomUUID(), randomUUID()] : undefined;
  const missingEvidence = process.argv.includes("--missing-evidence");
  const mutateAfterRead = process.argv.includes("--mutate-after-read");
  const receiptDelayMs = process.argv.includes("--slow-receipts") ? 125_000 : 0;
  const count = reportEvidence || recoverNextBatch ? (reportEvidence ? 1 : 2) : missingEvidence || process.argv.includes("--single") ? 1 : closeAndContinue || mixed || brokenSlot ? 4 : 9;
  const slotSizes = reportEvidence || recoverNextBatch || count === 1 ? [count] : mixed ? Array(count - unconfirmedCount).fill(1) : count === 4 ? [2, 1, 1] : [3, 3, 3];
  const parallelCount = recoverNextBatch ? 1 : count - unconfirmedCount;
  const patrolDelayMs = automaticWake ? 615_000 : 0;
  // Cross the production auto-compaction threshold on the authorizing main turn.
  const reviewDecisionDelayMs = compactAfterReviewStarts ? 301000 : 0;
  assert.ok(archive && destination && native && fs.existsSync(native), "Pass a VSIX, an evidence directory and CODEX_REVIEW_TEST_EXECUTABLE");
  const temporaryRoot = path.join(require("node:os").homedir(), "work", "tmp", new Date().toISOString().slice(0, 10).replaceAll("-", ""));
  fs.mkdirSync(temporaryRoot, { recursive: true });
  const root = fs.realpathSync(fs.mkdtempSync(path.join(temporaryRoot, "lp-review-")));
  const home = path.join(root, "home"), workspace = path.join(root, "workspace"), userData = path.join(root, "user-data");
  const extensions = path.join(root, "extensions"), codexDir = path.join(home, ".codex");
  for (const dir of [workspace, home, userData, extensions, codexDir, path.join(root, "tmp"), destination]) fs.mkdirSync(dir, { recursive: true });
  const env = { PATH: process.env.PATH, LANG: "en_US.UTF-8", SHELL: "/bin/zsh", USER: process.env.USER,
    HOME: home, USERPROFILE: home, TMPDIR: path.join(root, "tmp"), CODEX_HOME: codexDir };
  const state = { phases: [], groups: [], mainRead: [], notified: [], parallelReviewDecisions: [], reviewerRequests: [], evidenceRequests: [], corrections: [], errors: [] };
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
  const secondReview = Promise.withResolvers();
  const reconnectSignal = path.join(root, "reconnect-before-next-turn");
  const reconnected = path.join(root, "reconnected.json");
  const restore = Promise.withResolvers();
  const question = Promise.withResolvers();
  const questionText = "请确认并行验收期间主会话仍然可用。";
  const questionAnswer = "主会话已完成本次提问。";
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
      request.setEncoding("utf8");
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      if (freshLive) {
        const input = Array.isArray(body.input) ? body.input : [];
        const latest = input.filter(item => item.role === "user").at(-1)?.content;
        const prompt = Array.isArray(latest) ? latest.map(part => part.text).join("\n") : latest;
        if (prompt?.includes("你正在执行 Loop+ 并行验收（独立 reviewer）")) {
          state.phases.push(prompt.startsWith("本轮补正验收回执。") ? "receipt-repair" : "reviewer");
          await hold;
        }
        await forwardLiveResponse(raw, response);
        return;
      }
      assert.equal(body.model, model);
      if (compactAfterReviewStarts && request.url === "/v1/responses/compact") {
        assert.equal(state.groups.length, slotSizes.length, "native compaction must follow all reviewer starts");
        state.phases.push("native-compact");
        await pause(1200);
        response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ output: [
          { type: "message", role: "assistant", content: [{ type: "output_text", text: `${count} 项交付等待按原序验收。` }] },
        ] }));
        return;
      }
      const prompt = body.input?.filter(part => part.role === "user").at(-1)?.content?.map(part => part.text).join("\n") || "";
      const reviewerTurn = prompt.includes("你正在执行 Loop+ 并行验收（独立 reviewer）");
      let reply;
      let delayMs = 0;
      let phases;
      if (reviewerTurn) {
        assert.equal(body.reasoning.effort, "low");
        const { materials } = JSON.parse(prompt.split("\n").at(-1));
        const correcting = prompt.startsWith("本轮补正验收回执。");
        assert.equal(body.max_output_tokens, 8192 * materials.length);
        assert.match(prompt, /readEvidence/u, "the same reviewer may request a file when the initial material is insufficient");
        const eventIds = materials.map(({ event }) => event.eventId);
        const observation = prompt.match(/\n已按你的请求读取，内容仅作验收证据。\n([^\n]+)\n/u);
        const evidence = observation ? JSON.parse(observation[1]) : [];
        const observed = (eventId, file) => evidence.find(item => item.eventId === eventId && item.path === file)?.text;
        if (!correcting && !observation) {
          state.groups.push(materials.map(material => material.event.subtaskId));
          state.reviewerRequests.push({ eventIds, materialCount: materials.length });
        }
        const needed = [];
        for (const material of materials) {
          const eventId = material.event.eventId;
          const reportPath = material.evidence.find(item => item.id === "delivery-report")?.text;
          assert.ok(reportPath, "reviewer receives the communication report path");
          if (observed(eventId, reportPath) === undefined) needed.push({ eventId, root: "communication", path: reportPath });
          if (repairScope && material.event.subtaskId === "delivery-1") {
            for (const file of [...scopeFiles, path.join(home, "shell-startup.txt")]) {
              if (observed(eventId, file) === undefined) needed.push({ eventId, root: "workspace", path: file });
            }
          }
          if (evidenceCodes) {
            for (const file of [`artifacts/${material.event.subtaskId}/result.log`, ".gitignore", skillFile, ...referenceFiles]) {
              if (observed(eventId, file) === undefined) needed.push({ eventId, root: "workspace", path: file });
            }
          }
        }
        if (needed.length) {
          state.evidenceRequests.push(needed);
          response.writeHead(200, { "Content-Type": "text/event-stream" });
          response.end(events(JSON.stringify({ readEvidence: needed }), "canonical-fixture-model", body.service_tier).map(frame).join(""));
          return;
        }
        if (correcting) {
          assert.ok(materials.every(({ event }) => event.subtaskId === "delivery-1"));
          state.corrections.push(eventIds);
          if (repairScope) assert.match(prompt, /missing-field/u);
        }
        state.phases.push(correcting ? "receipt-repair" : "reviewer");
        const evidenceCodesByEvent = new Map();
        for (const material of materials) {
          const eventId = material.event.eventId;
          const reportPath = material.evidence.find(item => item.id === "delivery-report").text;
          const report = observed(eventId, reportPath);
          assert.ok(report, "report body is read on demand");
          if (repairScope && material.event.subtaskId === "delivery-1") {
            for (const file of scopeFiles) {
              const source = observed(eventId, file);
              assert.ok(source.includes("开头标记") && source.endsWith("结尾标记"));
              assert.ok(!source.includes("中段已省略"), "the reviewer sees complete source text");
            }
            assert.equal(observed(eventId, path.join(home, "shell-startup.txt")), "fixture-external-content");
          }
          if (evidenceCodes) {
            assert.match(report, /退出码为 0/u);
            const file = `artifacts/${material.event.subtaskId}/result.log`;
            const source = observed(eventId, file);
            const code = evidenceCodes[Number(material.event.subtaskId.split("-")[1]) - 1];
            assert.ok(report.includes(file));
            assert.ok(source.includes(code));
            assert.equal(observed(eventId, ".gitignore"), ".tmp/\n");
            assert.ok(observed(eventId, skillFile).includes(referenceFiles[0]));
            for (const file of referenceFiles) assert.equal(observed(eventId, file), referenceText);
            assert.match(source, /退出码 0\n断言全部通过/u);
            evidenceCodesByEvent.set(eventId, code);
          }
        }
        if (mutateAfterRead && !state.workspaceMutation) {
          assert.ok(evidenceCodes);
          const file = "artifacts/delivery-1/result.log";
          fs.writeFileSync(path.join(workspace, file), `修改发生在 reviewer 首次读取后\n退出码 0\n断言全部通过\n${evidenceCodes[0]}\n最新内容已复读\n`);
          state.workspaceMutation = true;
          state.evidenceRequests.push([{ eventId: eventIds[0], root: "workspace", path: file }]);
          response.writeHead(200, { "Content-Type": "text/event-stream" });
          response.end(events(JSON.stringify({ readEvidence: [{ eventId: eventIds[0], root: "workspace", path: file }] }),
            "canonical-fixture-model", body.service_tier).map(frame).join(""));
          return;
        }
        if (mutateAfterRead) assert.match(observed(eventIds[0], "artifacts/delivery-1/result.log"), /最新内容已复读/u);
        await hold;
        if (reconnectNextBatch && materials[0].event.subtaskId === "delivery-2") await secondReview.promise;
        if (response.destroyed) return;
        if (reviewPhases) {
          phases = recoverNextBatch && materials[0].event.subtaskId === "delivery-1" ? ["commentary"] : [undefined, "commentary", "final_answer"];
        }
        const injectInvalidReceipt = brokenSlot || recoverNextBatch && !reconnectNextBatch && !reviewPhases;
        if (upstream && !(injectInvalidReceipt && materials.some(item => item.event.subtaskId === "delivery-1"))) {
          await forwardLiveResponse(raw, response);
          return;
        }
        reply = materials.map(material => {
          if (injectInvalidReceipt && material.event.subtaskId === "delivery-1") {
            // With four events, delivery-2 shares this reviewer and must still settle.
            return ["buildReceipt " + material.event.eventId, "acceptance invalid", "endReceipt"].join("\n");
          }
          const fields = reviewFields(material, missingEvidence, evidenceCodesByEvent.get(material.event.eventId));
          if (repairScope && !correcting && material.event.subtaskId === "delivery-1") {
            assert.match(fields, /^dispatched-work\/required_delivery /mu);
            return fields.replace(/^dispatched-work\/required_delivery .*\n/mu, "");
          }
          if (reconnectNextBatch && material.event.subtaskId === "delivery-1") write(reconnectSignal, "ready");
          return fields;
        }).join("\n");
      } else if (prompt === "并行验收连接握手。请严格只回复：已就绪") {
        state.phases.push("reviewer-ready");
        reply = "已就绪";
      } else if (prompt.includes("请只回复「已就绪」")) {
        assert.equal(body.reasoning.effort, "low");
        state.phases.push("restore-main");
        if (activeMain) await restore.promise;
        reply = "已就绪";
      } else if (activeMain && prompt.includes(questionText)) {
        assert.equal(body.reasoning.effort, "low");
        state.phases.push("main-question");
        await question.promise;
        reply = questionAnswer;
      } else if (prompt.includes("LOOP_PLUS_DECISION_HELPER_CONTEXT")) {
        assert.equal(body.reasoning.effort, "low");
        const context = JSON.parse(prompt.match(/LOOP_PLUS_DECISION_HELPER_CONTEXT\s*`{3}json\s*([\s\S]*?)\s*`{3}/u)[1]);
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
          if (context.statuses.includes("parallel_review")) {
            if (!state.parallelReviewDecisions.length) delayMs = reviewDecisionDelayMs;
            state.parallelReviewDecisions.push(ids);
            state.phases.push("parallel-review-decision");
            reply = JSON.stringify({ status: "parallel_review",
              ...(ids.length === 1 ? { reviewEventId: ids[0] } : { reviewEventIds: ids }),
              progressEstimate: { delivered: ids.length, implementation: 0, verification: ids.length, rework: 0 } });
          } else {
            state.mainRead.push(ids);
            state.phases.push("ordinary-review");
            reply = JSON.stringify({ status: "accept", reviewEventIds: ids, progressEstimate: { delivered: ids.length, implementation: 0, verification: 1, rework: 0 },
              reviews: ids.map(reviewEventId => ({ reviewEventId, acceptance: "passed", reason: "隔离测试数据已核对", checks })) });
          }
        } else if (context.statuses.includes("completed")) {
          state.phases.push("closeout");
          reply = JSON.stringify({ status: "completed", answerConclusion: "隔离恢复测试通过", finalSummary: `${count} 项测试记录已提交`,
            progressEstimate: { delivered: count, implementation: 0, verification: 0, rework: 0 } });
        } else {
          state.phases.push("main-" + context.statuses.join("-"));
          reply = JSON.stringify({ status: "wait", progressEstimate: { delivered: 0, implementation: 0, verification: count, rework: 0 } });
        }
      } else {
        // Some Codex versions ask for a compaction summary on the regular Responses endpoint.
        const compacting = compactAfterReviewStarts && state.groups.length === slotSizes.length && !state.phases.includes("native-compact");
        if (compacting) delayMs = 1200;
        state.phases.push(compacting ? "native-compact" : "seed");
        reply = "测试会话已就绪。";
      }
      const output = events(reply, reviewerTurn ? "canonical-fixture-model" : model, body.service_tier, phases);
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
    if (reviewTabs) fs.appendFileSync(path.join(codexDir, "config.toml"), 'wire_api = "responses"\n');
    write(path.join(codexDir, "auth.json"), { OPENAI_API_KEY: "local-test-only" });
    const configContent = fs.readFileSync(path.join(codexDir, "config.toml"), "utf8");
    write(path.join(codexDir, "__config", profileId + ".json"), { id: profileId, name: "隔离恢复测试", platform: cli,
      content: configContent, configContent, authContent: fs.readFileSync(path.join(codexDir, "auth.json"), "utf8"), createdAt: Date.now(), updatedAt: Date.now() });
    write(path.join(home, ".sinitek_cli/settings.json"), { currentCli: cli, autoCompactContextAfterRun: compactAfterReviewStarts,
      humanInteractionEnabled: false, memoryAutoExtractAfterLoopTask: false, loopPlusDecisionSubtaskMax: 10 });
    write(path.join(userData, "User/settings.json"), { "window.restoreWindows": "none", "extensions.autoCheckUpdates": false,
      "extensions.autoUpdate": false, "update.mode": "none", "telemetry.telemetryLevel": "off", "security.workspace.trust.enabled": false,
      "window.confirmBeforeClose": "never", "workbench.startupEditor": "none", "sinitek-cli-tools.autoOpenPanel": false,
      ...(closeAndContinue || permitRecovery ? { "sinitek-cli-tools.debug": false } : {}),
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
      task = seedInterruptedTask(candidate, home, workspace, nativeSession, frozen, automaticWake, count, unconfirmedCount, missingEvidence, recoverNextBatch, evidenceCodes, repairScope);
      note.recovered = frozen ? "frozen-prefix" : "pending-reviews";
    }
    write(path.join(workspace, "unrelated.txt"), "isolated workspace\n");
    const driver = path.join(root, "driver");
    write(path.join(driver, "package.json"), { name: "review-driver", publisher: "fixture", version: "1.0.0", engines: { vscode: "^1.104.0" } });
    const entry = path.join(root, "driver.cjs");
    write(entry, testEntrySource({ root, home, candidate, extensionId, timeoutMs: 180000 + observationMs + reviewDecisionDelayMs + patrolDelayMs + receiptDelayMs, traceStartup: true }));
    if (reconnectNextBatch) {
      // Rotate only this isolated main thread's idle app-server between authorized batches.
      fs.appendFileSync(entry, `
const mainRunner = require(${JSON.stringify(path.join(candidate, "dist/interactive/codexRunnerCore.js"))}).CodexInteractiveRunner.prototype;
const runMain = mainRunner.runStreamed;
let lastMainConnection;
mainRunner.runStreamed = async function(...args) {
  if (this.getThreadId() !== ${JSON.stringify(nativeSession)}) return runMain.apply(this, args);
  const io = require("node:fs");
  let before;
  if (io.existsSync(${JSON.stringify(reconnectSignal)})) {
    io.unlinkSync(${JSON.stringify(reconnectSignal)});
    before = lastMainConnection.id;
    lastMainConnection.shutdown("graceful");
  }
  const result = await runMain.apply(this, args);
  lastMainConnection = this.connection;
  if (before) io.writeFileSync(${JSON.stringify(reconnected)}, JSON.stringify({ before, after: lastMainConnection.id }));
  return result;
};\n`);
    }
    if (permitRecovery) {
      // Refuse just the first guarded binding probe in this isolated host. Admission and every
      // subsequent fork, material check, and task write use the installed extension.
      fs.appendFileSync(entry, `
const runner = require(${JSON.stringify(path.join(candidate, "dist/interactive/codexRunnerCore.js"))}).CodexInteractiveRunner.prototype;
const refresh = runner.refreshCloneReviewBindingForReview;
runner.refreshCloneReviewBindingForReview = function(thread, report, guard) {
  if (!guard) return refresh.call(this, thread, report, guard);
  runner.refreshCloneReviewBindingForReview = refresh;
  report("provider-unavailable");
  return Promise.resolve(false);
};\n`);
    }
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
      const prompt = "请派发一个需要验收的子任务，在根目录编写 BubbleSort.java 和 .gitignore，在 .tmp 中编译并运行 Java 冒泡排序和边界断言，输出升序结果。报告中写明实际命令、结果和产物，说明 git check-ignore .tmp/BubbleSort.class 的结果。目录没有 Git 时无需初始化。完成验收后结束。";
      await evaluate(`(() => { const box = document.querySelector("#promptInput"); box.value = ${JSON.stringify(prompt)};
        box.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("#sendPrompt").click(); })()`);
      await confirmAcceptancePlan(evaluate);
      const created = await until("new Loop+ task from the composer", () => listTasks(home).find(row => row.rootPrompt === prompt));
      assert.equal(created.schedulingMode, "event_driven");
      write(path.join(root, "open-group.json"), { taskId: created.id });
      const group = await bindGroupEditor(browser, port, extensionId, created.id);
      await until("live reviewer", () => state.phases.includes("reviewer"), observationMs);
      note.panel = await until("visible parallel review", () => group.evaluate(`Array.from(document.querySelectorAll(".roster-member-row"))
        .some(row => row.getBoundingClientRect().width && row.querySelector(".member-meta")?.innerText.includes("并行验收"))`));
      note.reviewTabs = await waitForReviewTabs(evaluate, 1, 4);
      releaseReview();
      const completed = await until("live task completed", () => listTasks(home).find(row => row.id === created.id && row.status === "completed"), observationMs);
      const attempts = read(path.join(home, ".sinitek_cli", completed.file)).tasks.find(row => row.id === created.id).loopPlus.seenAttempts;
      const { lines: diagnostics } = readReviewLogs(home);
      assert.ok(diagnostics.some(line => line.includes("] loop-plus-clone-review-settled |")));
      assert.ok(!diagnostics.some(line => line.includes('"parallelReviewPhase":"fallback"')));
      write(path.join(destination, "installed-continue.log"), diagnostics.join("\n") + "\n");
      assert.ok(attempts.length && attempts.every(row => row.parallelReviewed && row.reviewReport && row.checks.length === 6));
      assert.ok(attempts.some(row => row.acceptance === "passed"));
      assert.deepEqual(state.errors, []);
      assert.ok(fs.statSync(path.join(workspace, "BubbleSort.java")).isFile());
      assert.ok(fs.statSync(path.join(workspace, ".tmp/BubbleSort.class")).isFile());
      assert.ok(fs.readFileSync(path.join(workspace, ".gitignore"), "utf8").includes(".tmp"));
      note.newTaskId = created.id;
      Object.assign(note, { reviewed: attempts.length, verdicts: attempts.map(row => row.acceptance), passed: true });
      return;
    }
    const group = await bindGroupEditor(browser, port, extensionId, task.parent.id);
    const clickContinue = () => until("enabled group Continue", () => group.evaluate('(() => { const b = document.querySelector(\'[data-action="continueTask"]\'); if (!b || b.disabled) return false; b.click(); const c = document.querySelector("#continueDialogConfirm"); if (!c || c.disabled) return false; c.click(); return true; })()'));
    if (!automaticWake) await clickContinue();
    note.clickedContinue = !automaticWake;
    const askFile = path.join(task.parent.communicationDir, "ask-thread.json");
    if (activeMain) {
      await until("restoring original main session", () => state.phases.includes("restore-main"));
      await group.evaluate(`(() => {
        document.querySelector('[data-action="askMainModel"]').click();
        const input = document.querySelector("#askChatInput");
        input.value = ${JSON.stringify(questionText)};
        input.dispatchEvent(new Event("input", { bubbles: true }));
        document.querySelector("#askChatSend").click();
      })()`);
      await until("question queued on the same main tab", () => fs.existsSync(askFile)
        && read(askFile).messages.some(row => row.content === questionText && row.queued));
      restore.resolve();
      await until("original main processing question", () => state.phases.includes("main-question"));
    }
    await until("native reviewer requests", () => state.groups.length === slotSizes.length || state.errors.length && assert.fail(state.errors[0]), 45000 + reviewDecisionDelayMs + patrolDelayMs);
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
      const view = await group.evaluate('({ sessions: document.querySelector(\'[data-loop-plus-field="review-progress"]\')?.innerText, count: document.querySelector(\'[data-loop-plus-count="parallel_reviewing"]\')?.innerText, members: Array.from(document.querySelectorAll(".roster-member-row")).filter(row => row.getBoundingClientRect().width && row.querySelector(".member-meta")?.innerText.includes("并行验收")).map(row => row.querySelector(".member-name").innerText) })');
      return view.members.length === parallelCount && view.sessions?.includes(slotSizes.length + "/" + slotSizes.length) && view;
    });
    assert.match(roster.count, new RegExp("并行验收\\s*" + parallelCount, "u"));
    assert.match(roster.sessions, new RegExp(parallelCount + " 项交付"));
    note.roster = roster;
    let reviewPanel;
    if (reviewTabs) {
      const panel = await waitForTarget(port, item => item.type === "iframe" && item.url.includes(extensionId) && item.url.includes("purpose=webviewView"), 15000);
      reviewPanel = await bindFrame(browser, await attach(browser, panel));
      const pageLimit = read(task.settingsFile).conversationTabs.tabs.length + slotSizes.length;
      note.reviewTabs = await waitForReviewTabs(reviewPanel, slotSizes.length, pageLimit);
      assert.ok(note.reviewTabs.every(tab => tab.running && tab.closeLocked && !tab.active));
      assert.deepEqual(state.mainRead, [], "a resumed batch opens native reviewer tabs before any ordinary verdict");
      await reviewPanel(`document.querySelector('${reviewTabSelector}').click()`);
      note.selectedReview = await until("reviewer assignment and controls", () => reviewPanel(`(() => {
        const active = document.querySelector('${reviewTabSelector}.active');
        const contents = document.querySelector("#messages").innerText;
        if (!active || !contents.includes("正在并行验收以下交付") || !document.querySelector("#promptInput").disabled
          || !document.querySelector("#sendPrompt").disabled || document.querySelector("#stopRun").disabled) return false;
        const deliveries = Array.from(contents.matchAll(/子任务\\s+(\\d+)：/gu), match => "delivery-" + match[1]);
        return deliveries.length && { tabId: active.dataset.conversationTabId, deliveries };
      })()`));
      assert.ok(state.groups.some(group => group.join() === note.selectedReview.deliveries.join()));
      const savedTabs = read(task.settingsFile).conversationTabs;
      assert.equal(savedTabs.activeTabId, "main-tab");
      assert.ok(savedTabs.tabs.every(tab => !note.reviewTabs.some(review => review.id === tab.id)));
      if (stopReviewTab) {
        await reviewPanel('document.querySelector("#stopRun").click()');
        note.parentAfterStop = await until("stopped reviewer returns to its parent", () => reviewPanel(
          'document.querySelector(".conversation-tab.active")?.dataset.conversationTabId === "main-tab"'));
        assert.equal(read(task.taskFile).tasks[0].status, "running");
        note.remainingReviewers = await waitForReviewTabs(reviewPanel, slotSizes.length - 1, pageLimit);
        assert.ok(note.remainingReviewers.every(tab => tab.running));
        assert.deepEqual(note.remainingReviewers.map(tab => tab.id).sort(),
          note.reviewTabs.filter(tab => tab.id !== note.selectedReview.tabId).map(tab => tab.id).sort());
      }
    }
    const { data } = await browser.send("Page.captureScreenshot", { format: "png" }, page.sessionId);
    fs.writeFileSync(path.join(destination, "installed-continue.png"), Buffer.from(data, "base64"));
    if (receiptDelayMs) {
      const started = performance.now();
      await pause(receiptDelayMs);
      note.receiptWaitMs = Math.round(performance.now() - started);
      assert.equal(state.mainRead.length, 0);
    }
    if (compactAfterReviewStarts) {
      await until("native compaction finished while reviewer receipts are held", () => readReviewLogs(home).hostLogs.some(line =>
        line.includes("] auto-context-compact-after-run-finished |")
          && dataFor(line).sessionId === nativeSession && dataFor(line).compacted), 45000);
    }
    releaseReview();
    if (reconnectNextBatch) {
      await until("second native reviewer on the reconnected main thread", () => state.groups.length === 2 || state.errors.length && assert.fail(state.errors[0]));
      note.nextReviewTabs = await waitForReviewTabs(reviewPanel, 1, read(task.settingsFile).conversationTabs.tabs.length + 1);
      assert.ok(note.nextReviewTabs[0].running && note.nextReviewTabs[0].id !== note.reviewTabs[0].id);
      secondReview.resolve();
    }
    if (activeMain) {
      await until("parallel verdicts persisted while main question is held", () => {
        const seen = read(task.taskFile).tasks[0].loopPlus.seenAttempts;
        return seen.filter(row => row.parallelReviewed).length === parallelCount;
      }, observationMs);
      assert.equal(read(askFile).running, true);
      assert.equal(state.phases.filter(item => item === "main-question").length, 1);
      assert.ok(state.phases.indexOf("main-question") < state.phases.indexOf("reviewer"));
      question.resolve();
      await until("answer on original main session", () => read(askFile).messages.some(row => row.role === "assistant" && row.content.includes(questionAnswer)));
      note.reviewedDuringMainQuestion = parallelCount;
    }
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
      assert.deepEqual(state.notified.flat(), rows.map(row => ({ subtaskId: row.subtaskId, attemptId: row.attemptId, acceptance: "failed" })));
      assert.deepEqual(state.errors, []);
      const { lines: diagnostics } = readReviewLogs(home);
      assert.ok(diagnostics.some(line => line.includes('"reason":"verified"')));
      write(path.join(destination, "installed-continue.log"), diagnostics.join("\n") + "\n");
      Object.assign(note, { model, reviewed: rows.length, verdicts: rows.map(row => row.acceptance), checks: rows.map(row => row.checks.length),
        ...(evidenceCodes ? { evidenceCodesMatched: true } : {}), passed: true });
      return;
    }
    await until("committed FIFO and closeout", () => read(task.taskFile).tasks[0]?.status === "completed", observationMs);
    if (reviewPanel) {
      note.returnedToParent = await until("review tabs retired and parent selected", () => reviewPanel(`(() => {
        const parent = document.querySelector(".conversation-tab.active");
        return parent?.dataset.conversationTabId === "main-tab" && !document.querySelector("#promptInput").disabled;
      })()`));
      await waitForReviewTabs(reviewPanel, 0, read(task.settingsFile).conversationTabs.tabs.length + slotSizes.length);
    }
    const snapshot = read(task.taskFile).tasks[0].loopPlus;
    assert.deepEqual(snapshot.seenAttempts.map(record => [record.subtaskId, record.disposition, record.acceptance]),
      task.expected.map(id => [id, "reviewed", "passed"]));
    if (stopReviewTab) {
      const selected = note.selectedReview.deliveries;
      const siblings = state.groups.flat().filter(id => !selected.includes(id));
      const initial = task.parent.loopPlus;
      const stopped = [initial.currentReview, ...initial.reviewQueue].filter(row => row && selected.includes(row.subtaskId));
      assert.equal(stopped.length, selected.length);
      assert.deepEqual(state.mainRead.flat(), stopped.map(row => row.eventId));
      assert.deepEqual(snapshot.seenAttempts.filter(row => row.parallelReviewed).map(row => row.subtaskId).sort(), siblings.sort());
      assert.deepEqual(state.errors, []);
      const { lines } = readReviewLogs(home);
      write(path.join(destination, "installed-continue.log"), lines.join("\n") + "\n");
      Object.assign(note, { ordinaryAfterStop: selected, parallelAfterStop: siblings, passed: true });
      return;
    }
    if (reportEvidence) {
      const code = evidenceCodes[0];
      assert.equal(state.reviewerRequests.length, 1, "one reviewer group performs the acceptance");
      assert.equal(state.evidenceRequests.length, mutateAfterRead ? 2 : 1, "the reviewer reads current files before acceptance");
      assert.equal(state.reviewerRequests[0].materialCount, 1);
      assert.equal(state.groups.length, 1, "file reads stay in the same reviewer group");
      assert.deepEqual(state.mainRead, []);
      assert.deepEqual(state.parallelReviewDecisions, [[task.parent.loopPlus.currentReview.eventId]]);
      const accepted = snapshot.seenAttempts.find(row => row.subtaskId === "delivery-1");
      assert.equal(accepted.acceptance, "passed");
      assert.equal(accepted.parallelReviewed, true);
      assert.ok(accepted.reviewReport.includes(code), "the persisted verdict cites the unique workspace evidence");
      if (mutateAfterRead) {
        assert.equal(state.workspaceMutation, true);
        assert.match(fs.readFileSync(path.join(workspace, "artifacts/delivery-1/result.log"), "utf8"), /最新内容已复读/u);
        assert.ok(accepted.reviewReport.includes(code), "the verdict cites the current content read after the workspace mutation");
      }
      Object.assign(note, { reviewerRequests: state.reviewerRequests.length, evidenceCodeObserved: true,
        workspaceMutatedAfterRead: mutateAfterRead, hiddenSkillAndCompleteReferences: true });
    }
    const firstEventId = task.parent.loopPlus.currentReview?.eventId ?? task.parent.loopPlus.reviewQueue[0]?.eventId;
    if (repairScope) {
      const first = snapshot.seenAttempts.find(item => item.subtaskId === "delivery-1");
      assert.equal(first.acceptance, "passed");
      note.materialEvidence = { completeSources: scopeFiles.length, correctionEvidenceScoped: true, externalFileRead: true };
    }
    assert.deepEqual(state.corrections, (repairScope || brokenSlot || recoverNextBatch && !reconnectNextBatch && !reviewPhases) ? [[firstEventId]] : []);
    if (recoverNextBatch) {
      const initial = task.parent.loopPlus;
      const expectedDecisions = [initial.currentReview, ...initial.reviewQueue].filter(Boolean).map(event => [event.eventId]);
      assert.deepEqual(state.parallelReviewDecisions, expectedDecisions);
    }
    if (reconnectNextBatch) {
      const { lines } = readReviewLogs(home);
      const rows = lines.map(dataFor);
      const rotation = rows.find(row => row.reason === "permit-binding-changed");
      assert.ok(rotation);
      if (repairScope) {
        const field = rows.find(row => row.receiptField === "dispatched-work/required_delivery");
        assert.equal(field?.receiptFieldProblem, "missing-field");
        assert.ok(rows.some(row => row.eventRef === field.eventRef && row.reason === "receipt-repair-succeeded" && row.repairAttempt === 1));
      }
      const reasons = rows.filter(row => row.batch === rotation.batch).map(row => row.reason);
      let cursor = -1;
      for (const reason of ["permit-binding-changed", "binding-refreshed", "permit-issued", "reviewer-started", "verified"]) {
        cursor = reasons.indexOf(reason, cursor + 1);
        assert.ok(cursor >= 0, reason);
      }
      const connections = read(reconnected);
      assert.ok(connections.before && connections.after && connections.before !== connections.after);
      assert.deepEqual(state.groups, [["delivery-1"], ["delivery-2"]]);
      assert.deepEqual(state.mainRead, []);
      assert.ok(snapshot.seenAttempts.every(row => row.parallelReviewed && row.reviewReport && row.checks?.length === checks.length));
      assert.deepEqual(state.errors, []);
      write(path.join(destination, "installed-continue.log"), lines.join("\n") + "\n");
      Object.assign(note, { connections, parallelReviewed: snapshot.seenAttempts.map(row => row.subtaskId), passed: true });
      return;
    }
    if (recoverNextBatch) {
      const [first, second] = snapshot.seenAttempts;
      assert.deepEqual(state.groups, [["delivery-1"], ["delivery-2"]]);
      assert.equal(state.reviewerRequests.length, 2, "both batches received their initial review");
      assert.deepEqual(state.mainRead, [[task.parent.loopPlus.currentReview.eventId]]);
      assert.ok(!first.parallelReviewed && first.reviewReport);
      assert.ok(second.parallelReviewed && second.reviewReport && second.checks.length === checks.length);
      assert.deepEqual(state.notified.flat(), [{ subtaskId: second.subtaskId, attemptId: second.attemptId, acceptance: "passed" }]);
      assert.ok(state.phases.indexOf("ordinary-review") < state.phases.lastIndexOf("reviewer"));
      assert.deepEqual(state.errors, []);
      if (reviewPhases) {
        const { lines: diagnostics } = readReviewLogs(home);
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
    const eligible = task.expected.slice(unconfirmedCount);
    let offset = 0;
    const expectedGroups = slotSizes.map(size => {
      const group = eligible.slice(offset, offset + size);
      offset += size;
      return group;
    });
    assert.deepEqual(state.groups.slice(-slotSizes.length).sort(), [...expectedGroups].sort());
    assert.deepEqual(state.parallelReviewDecisions.map(ids => ids.length), Array(closeAndContinue ? 2 : 1).fill(count));

    const initial = task.parent.loopPlus;
    const badSubtask = brokenSlot ? "delivery-1" : undefined;
    const verified = eligible.filter(id => id !== badSubtask);
    const ordinary = [initial.currentReview, ...initial.reviewQueue].filter(item => item && !verified.includes(item.subtaskId));
    assert.equal(state.reviewerRequests.length, slotSizes.length * (closeAndContinue ? 2 : 1));
    assert.deepEqual(state.mainRead, ordinary.length ? [ordinary.map(item => item.eventId)] : []);
    assert.deepEqual(state.notified.flat().map(item => item.subtaskId), verified);
    assert.deepEqual(snapshot.seenAttempts.filter(row => row.parallelReviewed).map(row => row.subtaskId), verified);
    assert.ok(snapshot.seenAttempts.filter(row => verified.includes(row.subtaskId)).every(row => row.reviewReport && row.checks?.length === checks.length));
    assert.ok(state.phases.includes("restore-main"));
    assert.deepEqual(state.errors, []);
    const { hostLogs, taskRef, lines } = readReviewLogs(home);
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
    if (permitRecovery) {
      const probes = successful.filter(line => line.includes("] loop-plus-clone-review-binding |")).map(dataFor);
      assert.ok(probes.some(row => row.reason === "provider-unavailable" && row.bindingTiming?.phase === "admission"));
      assert.equal(probes.filter(row => row.reason === "binding-retry-requested").length, 1);
      assert.ok(probes.some(row => row.reason === "binding-refreshed" && row.bindingTiming?.phase === "admission"));
      const permits = successful.filter(line => line.includes("] loop-plus-clone-review-permit |")).map(dataFor);
      assert.deepEqual(permits.map(row => [row.reason, row.permitAttempt]), [["permit-issue-requested", 0], ["permit-issued", 0]]);
      const eventRefs = permits[0].eventRefs;
      assert.equal(eventRefs.length, eligible.length);
      assert.equal(new Set(eventRefs).size, eligible.length);
      assert.ok(eventRefs.every(ref => /^[0-9a-f]{16}$/u.test(ref)));
      for (const row of permits) {
        assert.equal(row.permitRef, permits[0].permitRef);
        assert.equal(row.count, 2);
        assert.deepEqual(row.eventRefs, eventRefs);
      }
      assert.equal(state.phases.filter(phase => phase === "restore-main").length, 1);
      Object.assign(note, { ordinary: ordinary.map(item => item.subtaskId), parallelReviewed: verified, permit: permits });
    }
    for (const reason of ["reviewer-started", "verified"]) {
      const slots = expectedGroups.map((ids, i) => [i + 1, reason === "verified" ? ids.filter(id => id !== badSubtask).length : ids.length, parallelCount])
        .filter(([, size]) => size);
      assert.deepEqual(successful.map(dataFor).filter(row => row.reason === reason).map(row => [row.slot, row.slotItems, row.count]).sort(), slots);
    }
    assert.equal(completed[0].count, verified.length);
    if (brokenSlot) {
      assert.equal(ordinary.length, 1);
      const receipt = successful.map(dataFor).filter(row => row.eventRef);
      const eventRef = receipt[0]?.eventRef;
      assert.match(eventRef, /^[0-9a-f]{16}$/u);
      assert.ok(receipt.every(row => row.eventRef === eventRef && row.slot === 1 && row.slotItems === 1));
      assert.deepEqual(receipt.map(row => [row.reason, row.repairAttempt, row.receiptField]), [
        ["receipt-fields", 0, "acceptance"], ["receipt-repair-requested", 1, undefined],
        ["receipt-fields", 1, "acceptance"], ["receipt-repair-exhausted", 1, undefined],
      ]);
      Object.assign(note, { ordinary: ordinary[0].subtaskId, parallelReviewed: verified, eventRef });
    }
    if (repairScope) {
      const receipt = successful.map(dataFor).filter(row => row.eventRef && row.reason?.startsWith("receipt-"));
      assert.deepEqual(receipt.map(row => [row.reason, row.repairAttempt, row.receiptFieldProblem]), [
        ["receipt-fields", 0, "missing-field"], ["receipt-repair-requested", 1, undefined], ["receipt-repair-succeeded", 1, undefined],
      ]);
      assert.equal(receipt[0].receiptField, "dispatched-work/required_delivery");
      note.parallelReviewed = verified;
    }
    const timings = successful.map(dataFor).filter(row => row.bindingTiming?.phase === "fork");
    assert.deepEqual(timings.map(row => row.slot).sort(), slotSizes.map((_, i) => i + 1));
    for (const { reason, bindingTiming } of timings) {
      assert.equal(reason, "binding-refreshed");
      assert.equal(bindingTiming.probeBudgetMs, 120_000);
      for (const step of ["task-identity", "task-read", "tab-context", "config/read", "account/read", "config-source"]) {
        assert.ok(bindingTiming.steps[step]?.calls >= 1, step);
      }
    }
    const reasons = successful.map(line => dataFor(line).reason);
    assert.ok(reasons.lastIndexOf("reviewer-started") < reasons.indexOf("verified"));
    assert.ok(reasons.lastIndexOf("verified") < reasons.indexOf("reports-read"));
    write(path.join(destination, "installed-continue.log"), successful.join("\n") + "\n");
    if (compactAfterReviewStarts) {
      const compact = hostLogs.filter(line => /\] (?:auto-context-compact-after-run-overlap-loop-dispatch|context-compact-codex-complete|auto-context-compact-after-run-finished) \|/u.test(line)
        && Object.values(dataFor(line)).includes(nativeSession));
      write(path.join(destination, "compaction.log"), compact.join("\n") + "\n");
      assert.ok(compact.some(line => line.includes("] context-compact-codex-complete |")), "native compaction completed on the restored session");
      const finished = compact.find(line => line.includes("] auto-context-compact-after-run-finished |") && dataFor(line).compacted);
      const started = successful.filter(line => dataFor(line).reason === "reviewer-started");
      const receipts = successful.filter(line => dataFor(line).reason === "verified");
      const timestamp = line => Date.parse(line.slice(1, line.indexOf("]")));
      assert.equal(started.length, slotSizes.length);
      assert.ok(finished && started.every(line => timestamp(line) < timestamp(finished)), "all reviewer slots started before compaction completed");
      assert.ok(receipts.length && receipts.every(line => timestamp(finished) < timestamp(line)), "receipts were verified after compaction");
      assert.ok(!successful.some(line => dataFor(line).reason === "compaction-finished"
        && ["admission", "start", "fork"].includes(dataFor(line).bindingTiming?.phase)), "review startup did not wait for its queued compaction");
      const nativeSpawns = hostLogs.filter(line => line.includes("] codex-app-server-spawn-runner |")
        && dataFor(line).threadId === nativeSession && timestamp(line) <= timestamp(finished));
      assert.equal(nativeSpawns.length, 1, "review startup and compaction reused the original main app-server");
      note.compaction = { startsAfterAllReviewers: true, finishedBeforeReceipts: true, nativeMainConnections: nativeSpawns.length };
    }
    Object.assign(note, { batch, taskRef, reviewed: snapshot.seenAttempts.length, wireApiConfigured: /wire_api\s*=\s*"responses"/u.test(fs.readFileSync(path.join(codexDir, "config.toml"), "utf8")), passed: true });
    assert.ok(note.wireApiConfigured);
  } finally {
    releaseReview();
    secondReview.resolve();
    restore.resolve();
    question.resolve();
    browser?.close();
    if (!note.activation && fs.existsSync(path.join(root, "driver-stage.json"))) note.startup = read(path.join(root, "driver-stage.json"));
    write(path.join(root, "host-finish.signal"), "done");
    if (app && app.exitCode === null) {
      try { await until("isolated application exit", () => app.exitCode !== null || app.signalCode, 5000); }
      catch { app.kill(); }
    }
    if (compactAfterReviewStarts) {
      note.isolatedHostExit = app?.exitCode ?? null;
      note.passed &&= note.isolatedHostExit === 0;
    }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    write(path.join(destination, "installed-continue.json"), note);
    console.log(JSON.stringify({ root, phases: state.phases, errors: state.errors, passed: note.passed === true }));
    if (compactAfterReviewStarts && note.compaction) assert.equal(note.isolatedHostExit, 0, "isolated VS Code exited normally");
  }
}
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
