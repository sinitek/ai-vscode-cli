"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const { createServer } = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {
  launchExtensionHost, createSession, child, waitParked, finishDelivery, waitUntil,
  snapshotOf, activeReviews, taskRecord, settle,
} = require("./loop_plus_protocol_regression_smoke.cjs");

const scenario = { id: "clone-review-extension-host", lane: "extension-host", timeoutMs: 180_000 };
const receiptMarker = "LOOP_PLUS_CLONE_REVIEW_EVIDENCE ";

function sanitizedTransportError(stage, value) {
  const outer = value && typeof value === "object" ? value : { error: value };
  const error = outer.error && typeof outer.error === "object" ? outer.error : outer;
  const runtimeStage = typeof outer.stage === "string" && /^[a-z-]{1,40}$/u.test(outer.stage) ? outer.stage : stage;
  const code = typeof error.code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/u.test(error.code) ? error.code : undefined;
  const name = typeof error.name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(error.name) ? error.name : undefined;
  const statusValue = [error.status, error.statusCode, outer.status, outer.statusCode]
    .find((candidate) => Number.isInteger(candidate) && candidate >= 100 && candidate <= 599);
  const stderr = typeof outer.stderr === "string" ? outer.stderr : "";
  const message = typeof error.message === "string" ? error.message : "";
  const signature = `${code || ""} ${message} ${stderr}`.toLowerCase();
  const reason = /enoent|not found|no such file/u.test(signature) ? "executable-missing"
    : /eacces|permission denied/u.test(signature) ? "permission-denied"
      : /econnrefused|connection refused/u.test(signature) ? "connection-refused"
        : /\b401\b|unauthorized/u.test(signature) ? "upstream-unauthorized"
          : /\b429\b|rate limit/u.test(signature) ? "upstream-rate-limited"
            : /timeout|etimedout/u.test(signature) ? "timeout"
              : /protocol|invalid codex|json-rpc/u.test(signature) ? "protocol-rejected"
                : (message || stderr.split(/\r?\n/u).filter(Boolean).slice(-1)[0] || "unclassified-transport-error")
                    .replace(/\bBearer\s+\S+/giu, "Bearer [redacted]")
                    .replace(/\b(?:OPENAI_API_KEY|CODEX_API_KEY|LOOPPLUS_RELAY_TOKEN)\b\s*[=:]\s*\S+/giu, "[secret]")
                    .replace(/(?:\/Users\/|\/private\/|\/tmp\/)[^\s"'`]+/gu, "[path]")
                    .replace(/https?:\/\/\S+/gu, "[endpoint]")
                    .replace(/\bsk-[A-Za-z0-9_-]{10,}\b/gu, "[secret]")
                    .replace(/\b[A-Fa-f0-9]{32,}\b/gu, "[identifier]")
                    .slice(0, 160);
  return Object.freeze({ stage: runtimeStage, category: code || name || "transport-error", status: statusValue, reason,
    hostRuntime: Object.freeze({ platform: process.platform, electron: Boolean(process.versions.electron),
      executable: path.basename(process.execPath) }) });
}

function mainVerdict(eventIds) {
  return { status: "accept", reviewEventIds: eventIds, progressPercent: 30, progressEstimate: { delivered: 3, implementation: 0, verification: 7, rework: 0 },
    reviews: eventIds.map((eventId) => ({ reviewEventId: eventId, acceptance: "passed", reason: "Synthetic main task independently verified" })) };
}

function parallelReviewDecision(eventIds) {
  return { status: "parallel_review", reviewEventIds: eventIds, progressEstimate: { delivered: 0, implementation: 0, verification: 1, rework: 0 } };
}

function decisionContext(prompt) {
  const match = prompt.match(/LOOP_PLUS_DECISION_HELPER_CONTEXT\s*`{3}json\s*([\s\S]*?)\s*`{3}/u);
  assert.ok(match, "the main decision prompt includes its frozen decision-helper context");
  return JSON.parse(match[1]);
}

async function startResponsesProvider(review, rejectRequest) {
  const errors = [];
  const server = createServer(async (request, response) => {
    const controller = new AbortController();
    response.once("close", () => controller.abort());
    try {
      assert.equal(request.method, "POST");
      assert.equal(request.url, "/v1/responses");
      let body = "";
      request.setEncoding("utf8");
      for await (const chunk of request) body += chunk;
      const input = JSON.parse(body);
      const prompt = input.input[0].content[0].text;
      assert.deepEqual(input, { model: "gpt-6.2-sol", input: [{ type: "message", role: "user",
        content: [{ type: "input_text", text: prompt }] }], tools: [], tool_choice: "none", store: false,
        stream: true, reasoning: { effort: "low" }, max_output_tokens: 8_192 });
      const answer = await review({ model: input.model, effort: input.reasoning.effort, prompt, signal: controller.signal });
      if (rejectRequest) {
        response.writeHead(400).end();
        return;
      }
      const completed = { type: "response.completed", response: { model: answer.model, status: "completed",
        output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: answer.text }] }] } };
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end("data: " + JSON.stringify(completed) + "\n\n");
    } catch (error) {
      errors.push(error);
      response.writeHead(500).end();
    }
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return { url: "http://127.0.0.1:" + server.address().port + "/v1/responses", errors,
    close: () => new Promise(resolve => server.close(resolve)) };
}

async function waitForPanel(panel, matches, description) {
  const deadline = Date.now() + 10000;
  let seen;
  do {
    seen = await panel.read();
    if (matches(seen)) return seen;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  throw new Error("Group chat did not show " + description + ": " + JSON.stringify(seen));
}

async function openReviewPanel(session) {
  const vscode = require("vscode");
  const dist = process.env.LOOP_PLUS_PROTOCOL_REGRESSION_DIST;
  const { buildLoopGroupChatPanelStateWithDeps } = require(path.join(dist, "loopGroupChatPanelState"));
  const { LoopGroupChatPanel } = require(path.join(dist, "webview/loopGroupChatPanel"));
  const { t } = require(path.join(dist, "i18n"));
  const task = taskRecord(session);
  const host = session.fixture.adapter.host();
  const extension = vscode.extensions.getExtension(process.env.LOOP_PLUS_PROTOCOL_EXTENSION_ID);
  const panel = new LoopGroupChatPanel(extension.extensionUri, { onMessage() {} });
  function state() {
    return buildLoopGroupChatPanelStateWithDeps(taskRecord(session), {
      collectRunningLoopTaskIds: () => new Set([task.id]), getActiveLoopSubtaskIds: () => [],
      getActiveReviewEventIds: host.getActiveReviewEventIds, parallelReviewPhase: host.getParallelReviewPhase(task.id),
      parallelReviewProgress: host.getParallelReviewProgress(task.id), parallelReviewSupported: true, readOnlyTranscript: true, t,
      fileExists: fs.existsSync, readTextFileIfNonEmpty: file => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null,
      writeTextFileEnsuringDir: () => false, buildLoopCompletedConclusionAndSummaryMarkdown: () => "",
    });
  }
  panel.show(state());
  const { connect, bindGroupEditor, waitForTarget, attach } = require("./fixtures/loop_plus_group_continue_ui.cjs");
  const port = Number(process.env.LOOP_PLUS_REVIEW_UI_PORT);
  const browser = await connect(port);
  try {
    const page = await attach(browser, await waitForTarget(port, target => target.type === "page" && target.url.includes("workbench"), 10000));
    await browser.send("Emulation.setFocusEmulationEnabled", { enabled: true }, page.sessionId);
    const editor = await bindGroupEditor(browser, port, extension.id, task.id);
    await browser.send("Emulation.setFocusEmulationEnabled", { enabled: true }, editor.session.sessionId);
    return {
      update: () => panel.update(state()),
      read: () => editor.evaluate(`({
        members: Array.from(document.querySelectorAll(".roster-member-row")).filter(row =>
          row.getBoundingClientRect().width > 0 && row.querySelector(".member-meta")?.innerText.includes("并行验收")
        ).map(row => row.querySelector(".member-name").innerText),
        count: document.querySelector('[data-loop-plus-count="reviewing"]')?.innerText,
        waiting: document.querySelector('[data-loop-plus-count="waiting_repair"]')?.innerText,
        repairing: document.querySelector('[data-loop-plus-count="repairing"]')?.innerText,
        waitingMembers: Array.from(document.querySelectorAll(".roster-member-row")).filter(row =>
          row.querySelector(".member-status-pending")?.textContent === "等待返修"
        ).map(row => row.querySelector(".member-name").innerText),
        activity: document.querySelector('[data-loop-plus-field="activity"]')?.innerText,
      })`),
      async screenshot(file) {
        const { data } = await browser.send("Page.captureScreenshot", { format: "png" }, page.sessionId);
        fs.writeFileSync(file, Buffer.from(data, "base64"));
      },
      close: () => browser.close(),
    };
  } catch (error) {
    browser.close();
    throw error;
  }
}

async function exercise(mode, settings, baseBinding, transport, logger, singleSlot = false, recover = false) {
  settings.updateToolSettings({ loopPlusCloneReviewEnabled: mode === "disabled" ? false : undefined });
  const readEnabled = () => settings.readToolSettings().loopPlusCloneReviewEnabled !== false;
  assert.equal(readEnabled(), mode !== "disabled");
  if (mode !== "disabled") assert.equal(settings.readToolSettings().loopPlusCloneReviewEnabled, undefined);
  const checkRepairCapacity = mode === "repair-limit";
  const runsReviewer = checkRepairCapacity || mode === "success" || mode === "code-drift" || mode === "provider-rejected";
  const expectsForkAttempts = runsReviewer || mode === "fork-denied";
  const slots = singleSlot ? 1 : 3;
  const fullBatch = !singleSlot && mode === "success";
  const itemCount = singleSlot ? 1 : fullBatch ? 9 : checkRepairCapacity ? 5 : 4;
  let dispatchLimit = 10;
  const approved = new Map();
  const diagnostics = [];
  const outbound = [];
  const parallelPromptEvents = [];
  const assignments = [];
  let panel, panelEvidence;
  const groupChat = [];
  const transportErrors = [];
  const reviewerErrors = [];
  const forkBindingChecks = [];
  const forkedThreadIds = [];
  let approvedSnapshotId = "synthetic-approval";
  let reads = 0;
  let releaseReplies;
  const allRequests = new Promise((resolve) => { releaseReplies = resolve; });
  async function review({ model, effort, prompt, signal }) {
    assert.match(prompt, /^你正在执行 Loop\+ 并行验收（独立 reviewer）/mu);
    const { materials } = JSON.parse(prompt.slice(prompt.lastIndexOf("\n") + 1));
    assert.equal(model, binding.model);
    assert.equal(effort, binding.thinking);
    assert.ok(materials.length > 0 && materials.length <= 3);
    for (const material of materials) {
      const criteria = material.criteria.map(({ id, text }) => ({ id, text }));
      assert.deepEqual({ ...material, criteria }, approved.get(material.event.eventId));
    }
    assert.doesNotMatch(prompt, /SYNTHETIC_PROTOCOL_ROOT|SYNTHETIC_DELIVERY|\.md\b|\.ts\b/u);
    const assigned = materials.map(material => material.event.eventId);
    assignments.push(assigned);
    outbound.push(...assigned);
    parallelPromptEvents.push(...assigned);
    if (assignments.length === slots) {
      if (mode === "code-drift") approvedSnapshotId = "synthetic-approval-changed";
      if (panel) {
        panel.update();
        const seen = await waitForPanel(panel, state => state.members.length === itemCount, itemCount + " active reviewers");
        assert.equal(new Set(seen.members).size, itemCount, JSON.stringify(seen));
        assert.equal(seen.count, "并行验收 " + itemCount);
        panelEvidence = seen;
        if (!checkRepairCapacity && process.env.LOOP_PLUS_CLONE_REVIEW_EVIDENCE_FILE) {
          await panel.screenshot(path.join(path.dirname(process.env.LOOP_PLUS_CLONE_REVIEW_EVIDENCE_FILE), recover ? "recovered-parallel-review.png" : "parallel-review.png"));
        }
      }
      releaseReplies();
    }
    await new Promise((resolve, reject) => {
      const cancel = () => reject(new Error("synthetic request cancelled"));
      signal.addEventListener("abort", cancel, { once: true });
      allRequests.then(() => { signal.removeEventListener("abort", cancel); resolve(); });
      if (signal.aborted) cancel();
    });
    const text = materials.map(material => {
      const checks = checkRepairCapacity ? material.criteria.map(({ id }) => id === "dispatched-work"
        ? { criterionId: id, verdict: "fail", evidenceIds: ["synthetic-test"],
            ratings: [["fail", "synthetic-test", "返回值缺少约定字段", ["required_delivery"]]] }
        : { criterionId: id, verdict: "inconclusive", evidenceIds: [], ratings: [] })
        : [{ criterionId: "synthetic-check", verdict: "fail", evidenceIds: ["synthetic-test"] }];
      return ["buildReceipt " + material.event.eventId, JSON.stringify({ verdict: "fail", checks }), "endReceipt"].join("\n");
    }).join("\n");
    return { model, effort, text };
  }
  const checkedReview = async (request) => {
    try { return await review(request); } catch (error) { reviewerErrors.push(error); releaseReplies(); throw error; }
  };
  const provider = (singleSlot || fullBatch) && runsReviewer ? await startResponsesProvider(checkedReview, mode === "provider-rejected") : undefined;
  const binding = provider ? { ...baseBinding, responseUrl: provider.url, model: "gpt-6.2-sol", thinking: "low" } : baseBinding;
  const route = { cli: "codex", configId: binding.configurationId, model: binding.model,
    thinking: binding.thinking, mainSessionId: binding.mainSessionId };
  const transientForkProbes = singleSlot && mode === "success" ? 3 : 0;
  const codex = transport.createCodexReviewTransport(binding, {
    beforeFork: async (signal, report) => {
      forkBindingChecks.push(!signal.aborted);
      if (forkBindingChecks.length <= transientForkProbes) { report("provider-unavailable"); return false; }
      return !signal.aborted && mode !== "fork-denied";
    },
    onProbeError: (error) => transportErrors.push(sanitizedTransportError("probe", error)),
    onRelayError: (error) => transportErrors.push(sanitizedTransportError("relay", error)),
    syntheticUpstream: provider ? undefined : checkedReview,
  });
  const reviewTransport = {
    async openVerifiedSession(...args) {
      const reviewSession = await codex.openVerifiedSession(...args);
      if (reviewSession) forkedThreadIds.push(reviewSession.sessionId);
      return reviewSession;
    },
  };
  let bindingLost = false;
  let reviewQueuedDeliveries = singleSlot;
  const makeSession = () => createSession({
    maxConcurrency: checkRepairCapacity ? undefined : 10, decisionSubtaskMax: () => dispatchLimit,
    loadedExtensionInstallPath: () => process.env.LOOP_PLUS_PROTOCOL_PRODUCT,
    onMainActivityChange: () => panel?.update(),
    appendSubtaskChat: (_target, notice) => { groupChat.push(notice); },
    cloneReview: {
      ...(checkRepairCapacity ? { observeVersion: true } : {}),
      diagnosticSink(event, fields) {
        diagnostics.push({ event, fields });
        return logger.logEssential(event, fields);
      },
      readEnabled: () => reviewQueuedDeliveries && readEnabled(),
      needsRecoveryBinding: () => bindingLost,
      refreshRoute: async () => true,
      readEffective(owner) {
        reads += 1;
        const task = taskRecord(session);
        if (mode === "unsupported" || owner.taskId !== task.id || owner.target.tabId !== session.fixture.target.tabId
          || owner.target.sessionId !== route.mainSessionId) return undefined;
        return { taskId: task.id, currentRoute: route, verified: { route, confinement: "frozen-input-only/no-writes" }, transport: reviewTransport,
          ...(checkRepairCapacity ? { observeVersion: async () => true } : {}),
          readApprovedMaterial(input, _owner, report) {
            if (mode === "identity-lock-present") {
              report("identity-lock-present");
              return;
            }
            const queue = [task.loopPlus.currentReview, ...task.loopPlus.reviewQueue];
            const materials = input.events.map(({ eventId, attemptId }) => queue.some((item) => item?.eventId === eventId
              && item.attemptId === attemptId && item.outcome === "completed") ? approved.get(eventId) : undefined);
            if (materials.some((material) => !material)) return undefined;
            return { parentTaskId: task.id, route, snapshot: { id: approvedSnapshotId, materials } };
          },
        };
      },
    },
  });
  let session = makeSession();
  try {
    const initial = session.arm("clone review dispatch");
    session.start();
    const first = await initial();
    let next = session.arm("first review after dispatch");
    const queued = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta", "iota"].slice(0, itemCount);
    const dispatched = singleSlot ? queued : ["anchor", ...queued];
    first.reply({ status: "dispatch", progressEstimate: { delivered: 0, implementation: dispatched.length, verification: 1, rework: 0 },
      subtasks: dispatched.map(name => ({ ...child(name), progressWeightPercent: 10 })) });
    await waitParked(session, dispatched);
    let anchor, anchorTurn;
    if (!singleSlot) {
      anchor = finishDelivery(session, "anchor");
      anchorTurn = await next();
      reviewQueuedDeliveries = true;
      next = session.arm("clone review frozen batch");
    }
    const events = [];
    const attempts = new Map();
    const criteria = checkRepairCapacity
      ? require(path.join(process.env.LOOP_PLUS_PROTOCOL_REGRESSION_DIST, "loopPlusAcceptancePlan")).LOOP_PLUS_DEFAULT_ACCEPTANCE_CHECK_NAMES
        .map(name => ({ id: name.replace(/ /gu, "-"), text: name }))
      : [{ id: "synthetic-check", text: "The approved fixture test must pass." }];
    for (const subtaskId of queued) {
      const { eventId, attemptId } = finishDelivery(session, subtaskId);
      events.push(eventId);
      attempts.set(eventId, attemptId);
      if (expectsForkAttempts) approved.set(eventId, Object.freeze({ event: Object.freeze({ eventId, subtaskId, attemptId }),
        criteria: Object.freeze(criteria),
        evidence: Object.freeze([Object.freeze({ id: "synthetic-test", kind: "test", text: "Synthetic failed assertion." })]),
      }));
      if (anchorTurn) await waitUntil(() => snapshotOf(session).reviewQueue.some((item) => item.eventId === eventId), `${subtaskId} completion`);
    }
    if (!recover && (fullBatch || checkRepairCapacity)) {
      panel = await openReviewPanel(session);
    }
    if (checkRepairCapacity) dispatchLimit = 1;
    if (anchorTurn) anchorTurn.reply({ status: "accept", reviewEventId: anchor.eventId, progressPercent: 10, progressEstimate: { delivered: 1, implementation: 0, verification: 9, rework: 0 },
      reviews: [{ reviewEventId: anchor.eventId, acceptance: "passed", reason: "Synthetic anchor verified" }],
    });
    const expected = events;
    if (checkRepairCapacity) {
      const decision = await next();
      assert.ok(decisionContext(decision.input.modelPrompt).allowParallelReview);
      assert.deepEqual(assignments, []);
      decision.reply(parallelReviewDecision(expected));
      await waitParked(session, queued);
      panel.update();
      await waitForPanel(panel, ui => ui.waiting === "等待返修 0" && ui.repairing === "修复中 " + queued.length
        && ui.waitingMembers.length === 0, "all independent repairs running above the ordinary limit");
      const saved = snapshotOf(session);
      assert.deepEqual(saved.running.map(item => item.subtaskId), queued);
      assert.equal(saved.maxConcurrency, dispatchLimit);
      assert.ok(saved.running.every(item => item.attemptId !== attempts.get(events[queued.indexOf(item.subtaskId)])));
      assert.ok(saved.seenAttempts.every(item => !item.repairRequired));
      return { mode, fifo: expected.length, automatic: queued.length, ordinaryCapacity: dispatchLimit, waiting: 0 };
    }
    let reviewTurn = await next();
    if (recover) {
      assert.deepEqual(outbound, [], "recovered review waits for a fresh main-task decision");
      const saved = JSON.parse(JSON.stringify(taskRecord(session)));
      await settle(session);
      session = makeSession();
      session.fixture.createdTaskIds.push(saved.id);
      session.fixture.saveTask({ ...saved, taskStoreFile: session.fixture.storeFile, status: "needs-review", runtimeInterrupted: true });
      bindingLost = true;
      const restored = session.arm("restore original main session");
      session.resume();
      reviewTurn = await restored();
      assert.match(reviewTurn.input.modelPrompt, /只回复「已就绪」/u);
      bindingLost = false;
      panel = await openReviewPanel(session);
      const decisionTurn = session.arm("recovered batch parallel-review decision");
      reviewTurn.reply(null, "已就绪");
      reviewTurn = await decisionTurn();
    }
    const parallelReviewOffered = decisionContext(reviewTurn.input.modelPrompt).statuses.includes("parallel_review");
    if (parallelReviewOffered) {
      assert.deepEqual(assignments, [], "the main task decides before any reviewer session opens");
      assert.deepEqual(snapshotOf(session).frozenCloneReviewEventIds, expected);
      const mainVerdictTurn = session.arm("main verdict after parallel reviewer receipts", 45000);
      reviewTurn.reply(parallelReviewDecision(expected));
      reviewTurn = await mainVerdictTurn();
      assert.equal(decisionContext(reviewTurn.input.modelPrompt).statuses.includes("parallel_review"), false,
        "the consumed decision is not offered again for its frozen batch");
    } else {
      assert.deepEqual(assignments, []);
      assert.deepEqual(snapshotOf(session).frozenCloneReviewEventIds, expected,
        "the ordinary decision retains its frozen review prefix");
    }
    if (provider?.errors.length) throw provider.errors[0];
    if (reviewerErrors.length) throw reviewerErrors[0];
    assert.deepEqual(activeReviews(session), expected, JSON.stringify({ mode, parallelReviewOffered,
      assignments: assignments.map(group => group.length), transportErrors,
      reasons: diagnostics.map(({fields}) => [fields.slot, fields.reason]) }));
    const expectedErrors = mode === "code-drift" ? Array(slots).fill("relay")
      : mode === "fork-denied" ? Array(slots).fill("thread-fork-binding-check") : [];
    if (mode === "provider-rejected") expectedErrors.push("relay");
    assert.deepEqual(transportErrors.map(error => error.stage), expectedErrors, JSON.stringify({ mode, transportErrors }));
    if (mode === "code-drift") assert.ok(transportErrors.every(error => error.reason === "本轮验收已失效"));
    assert.deepEqual(outbound.slice().sort(), runsReviewer ? expected.slice().sort() : []);
    assert.equal(forkBindingChecks.length, expectsForkAttempts ? slots + transientForkProbes : 0);
    assert.ok(forkBindingChecks.every(Boolean));
    assert.equal(forkedThreadIds.length, runsReviewer ? slots : 0);
    assert.equal(new Set(forkedThreadIds).size, forkedThreadIds.length);
    assert.ok(!forkedThreadIds.includes(route.mainSessionId));
    assert.equal(parallelPromptEvents.length, runsReviewer ? expected.length : 0);
    if (fullBatch) {
      assert.deepEqual(assignments.map(group => group.slice()).sort(), [expected.slice(0, 3), expected.slice(3, 6), expected.slice(6)].sort());
      await waitForPanel(panel, state => state.members.length === 0 && state.count === "补充需求 " + expected.length, "verified receipts in main review");
    }
    assert.equal(reads === 0, mode === "disabled");
    const prompt = reviewTurn.input.modelPrompt;
    const compactBatch = /^冻结验收（按序） (\[.*\])$/mu.exec(prompt);
    if (compactBatch) {
      assert.deepEqual(JSON.parse(compactBatch[1]).map(item => [item.eventId, item.attemptId]),
        expected.map(eventId => [eventId, attempts.get(eventId)]));
    } else {
      assert.ok(prompt.includes(`Acceptance batch count: ${expected.length}\n`));
      assert.ok(prompt.includes("\n" + expected.map((eventId, i) => `${i + 1}. ${eventId}`).join("\n") + "\n"));
    }
    const report = prompt.split("\n").find((line) => line.startsWith(receiptMarker));
    assert.equal(!!report, mode === "success");
    if (report) {
      assert.deepEqual(JSON.parse(report.slice(receiptMarker.length)), expected.map(eventId => ({
        eventId, attemptId: attempts.get(eventId), recommendation: "fail",
        checks: [{ criterionId: "synthetic-check", verdict: "fail", evidenceIds: ["synthetic-test"] }],
        sources: [{ id: "synthetic-test", kind: "test" }],
      })));
      assert.match(reviewTurn.input.modelPrompt, /Submit the final verdict for each frozen event/u);
    }
    assert.doesNotMatch(JSON.stringify([groupChat, reviewTurn.input.displayPrompt,
      session.fixture.getMessages(session.fixture.target.tabId)]), /loop-plus-clone-review-|LOOP_PLUS_CLONE_REVIEW_EVIDENCE|synthetic-check|synthetic-test/u);
    assert.ok(groupChat.length > 0);
    assert.ok(snapshotOf(session).seenAttempts.filter((attempt) => queued.includes(attempt.subtaskId))
      .every((attempt) => attempt.disposition === "finished"));
    const following = session.arm("clone review after verdict");
    reviewTurn.reply(mainVerdict(expected));
    await following();
    const seen = snapshotOf(session).seenAttempts;
    assert.deepEqual(seen.filter(({ subtaskId }) => queued.slice(0, expected.length).includes(subtaskId))
      .map(({ attemptId, acceptance, disposition }) => [attemptId, acceptance, disposition]),
    expected.map(eventId => [attempts.get(eventId), "passed", "reviewed"]));
    if (mode === "disabled") {
      assert.equal(parallelReviewOffered, false);
      assert.deepEqual(diagnostics, []);
      return { mode, fifo: expected.length, relayRequests: 0, ordinaryAccepted: expected.length };
    }
    const dir = path.join(os.homedir(), ".sinitek_cli", "logs");
    const mainReason = { success: "reports-read", disabled: "disabled", unsupported: "unverified-route",
      "missing-material": "material-missing", "code-drift": "material-drift", "fork-denied": "thread-fork-binding-check",
      "provider-rejected": "provider-bad-request", "identity-lock-present": "identity-lock-present" }[mode];
    await waitUntil(() => diagnostics.some(({ event }) => event === "loop-plus-clone-review-main"), `${mode} diagnostic main handoff`);
    const mainDiagnostics = diagnostics.filter(({ event }) => event === "loop-plus-clone-review-main");
    const mainDiagnostic = mainDiagnostics.find(({ fields }) => fields.reason === mainReason && fields.count === expected.length);
    assert.ok(mainDiagnostic, `expected main handoff diagnostic ${mainReason} for ${expected.length} events, got ${JSON.stringify(
      mainDiagnostics.map(({ fields }) => [fields.reason, fields.count, fields.slot]),
    )}`);
    let records;
    await waitUntil(() => {
      const lines = fs.readdirSync(dir).filter((name) => /^sinitek-cli\.\d.*\.log$/u.test(name))
        .flatMap((name) => fs.readFileSync(path.join(dir, name), "utf8").split("\n"));
      const entries = lines.flatMap((line) => {
        const match = line.match(/\] loop-plus-clone-review-(\w+) \| (\{.*\})$/u);
        return match ? [{ stage: match[1], fields: JSON.parse(match[2]) }] : [];
      });
      const main = entries.find(({ stage, fields }) => fields.batch === mainDiagnostic.fields.batch && stage === "main"
        && fields.reason === mainReason && fields.count === expected.length);
      if (main) records = entries.filter(({ fields }) => fields.batch === main.fields.batch);
      return !!main;
    }, `${mode} diagnostic main record`);
    if (mode === "fork-denied") {
      const errors = records.filter(({ stage }) => stage === "transport");
      assert.deepEqual(errors.map(({ fields }) => fields.slot).sort(), [1, 2, 3]);
      assert.ok(errors.every(({ fields }) => fields.reason === "thread-fork-binding-check" && fields.count === expected.length));
      assert.ok(!records.some(({ stage }) => stage === "panel"));
    } else if (runsReviewer) {
      const countEvents = (stage, reason) => records.filter((record) => record.stage === stage && record.fields.reason === reason).length;
      assert.equal(countEvents("admission", "eligible"), 1);
      assert.equal(countEvents("freeze", "frozen"), 1);
      assert.equal(countEvents("start", "opening"), slots);
      assert.equal(countEvents("start", "reviewer-started"), slots);
      assert.equal(countEvents("panel", "activity-active"), 1);
      assert.equal(countEvents("panel", "activity-inactive"), 1);
      const receiptReason = { "code-drift": "stale", "provider-rejected": "provider-bad-request", success: "verified" }[mode];
      assert.equal(countEvents("receipt", receiptReason), slots);
      assert.equal(countEvents("main", mainReason), 1);
      const transportFailures = records.filter(({ stage }) => stage === "transport");
      assert.deepEqual(transportFailures.map(({ fields }) => [fields.slot, fields.reason]), mode === "provider-rejected"
        ? [[1, "provider-bad-request"], [1, "review-turn-response"]] : []);
      const retries = records.filter(record => record.fields.reason === "binding-retry-requested");
      assert.deepEqual(retries.map(({ fields }) => [fields.phase, fields.probeRetry]), transientForkProbes
        ? [["fork", 1], ["fork", 2], ["fork", 3]] : []);
      const failedProbes = countEvents("binding", "provider-unavailable");
      assert.equal(failedProbes, transientForkProbes ? 1 : 0);
      assert.equal(records.length, 5 + 3 * slots + transportFailures.length + retries.length + failedProbes);
      for (let slot = 1; slot <= slots; slot++) {
        assert.equal(records.filter(({ stage, fields }) => stage === "start" && fields.reason === "opening" && fields.slot === slot).length, 1);
        assert.equal(records.filter(({ stage, fields }) => stage === "start" && fields.reason === "reviewer-started" && fields.slot === slot).length, 1);
        assert.equal(records.filter(({ stage, fields }) => stage === "receipt" && fields.reason === receiptReason && fields.slot === slot).length, 1);
      }
      const firstReviewStart = records.findIndex(({ stage, fields }) => stage === "start" && fields.reason === "reviewer-started");
      const activityStart = records.findIndex(({ stage, fields }) => stage === "panel" && fields.reason === "activity-active");
      const firstReceipt = records.findIndex(({ stage }) => stage === "receipt");
      const activityEnd = records.findIndex(({ stage, fields }) => stage === "panel" && fields.reason === "activity-inactive");
      const mainRead = records.findIndex(({ stage }) => stage === "main");
      assert.ok(firstReviewStart >= 0 && activityStart > firstReviewStart && firstReceipt > activityStart
        && activityEnd > firstReceipt && mainRead > activityEnd,
      "parallel activity must cover reviewer startup through receipt collection and finish before main-task handoff");
      if (mode === "provider-rejected") {
        const rejection = records.indexOf(transportFailures[0]);
        assert.ok(activityStart < rejection && rejection < firstReceipt);
      }
    } else {
      const stages = [];
      if (mode === "missing-material" || mode === "identity-lock-present") stages.push(["freeze", mainReason]);
      stages.push(["admission", mainReason], ["main", mainReason]);
      assert.deepEqual(records.map(({ stage, fields }) => [stage, fields.reason]), stages);
      assert.equal(records.some(({ stage }) => stage === "start" || stage === "panel" || stage === "receipt"), false);
    }
    const { loopPlusReviewTaskRef } = require(path.join(process.env.LOOP_PLUS_PROTOCOL_REGRESSION_DIST, "extensionHost/loopplusclonereviewdiagnostics"));
    const taskRef = loopPlusReviewTaskRef(taskRecord(session).id);
    for (const { stage, fields } of records) {
      const hasSize = stage === "receipt" || stage === "transport" || fields.reason === "reviewer-started";
      const providerRejected = stage === "transport" && fields.reason === "provider-bad-request";
      assert.deepEqual(Object.keys(fields).sort(), ["batch", "count", "elapsedMs", ...(providerRejected ? ["providerDiagnostic"] : []), ...(fields.probeRetry ? ["phase", "probeRetry"] : []),
        "reason", "slot", ...(hasSize ? ["slotItems"] : []), "taskRef"]);
      if (providerRejected) {
        assert.equal(fields.providerDiagnostic.field, "response.status");
        assert.equal(fields.providerDiagnostic.status, 400);
      }
      if (hasSize) assert.equal(fields.slotItems, Math.floor(expected.length / slots) + Number(fields.slot <= expected.length % slots));
      assert.match(fields.batch, /^[\da-f-]{36}$/u);
      assert.match(fields.taskRef, /^[\da-f]{16}$/u);
      assert.equal(fields.taskRef, taskRef);
      // A failed material probe counts clone candidates before ordinary review selects up to four.
      assert.equal(fields.count, expected.length);
      assert.ok(!JSON.stringify(groupChat).includes(fields.batch));
    }
    assert.doesNotMatch(JSON.stringify(records), /synthetic|SYNTHETIC|\.md\b|\.ts\b/u);
    return { mode: recover ? "recovered-" + mode : singleSlot ? "single-" + mode : mode, fifo: expected.length,
      relayRequests: outbound.length, parallelPromptCount: parallelPromptEvents.length, forkedThreadIds, mainReceivedReports: !!report,
      batch: mainDiagnostic.fields.batch, slotSizes: assignments.map(group => group.length), panel: panelEvidence,
      diagnostics: records.filter(({ stage }) => ["admission", "start", "receipt", "main"].includes(stage)),
      ...(singleSlot ? { eventId: expected[0], attemptId: attempts.get(expected[0]),
        stages: records.map(({ stage, fields }) => [stage, fields.slot, fields.reason]) } : {}),
      groupNotices: groupChat.length, diagnosticRecords: records.length, mainReason };
  } catch (error) {
    const stages = diagnostics.map(({ event, fields }) => [event, fields.slot, fields.reason]);
    throw new Error(mode + (recover ? " (recovered)" : "") + ": " + String(error?.stack || error) + "\nDiagnostics: " + JSON.stringify(stages) + "\nProtocol: " + JSON.stringify(session.fixture.logs.filter(row => row.event === "loop-plus-protocol-miss").map(row => row.detail.reasonCode)));
  } finally {
    releaseReplies();
    panel?.close();
    panel = undefined;
    try { await settle(session); } finally { await provider?.close(); }
  }
}

async function runExtensionHostScenario() {
  assert.equal(process.env.LOOP_PLUS_PROTOCOL_REGRESSION_INSIDE_HOST, "1");
  assert.equal(fs.realpathSync(os.homedir()), fs.realpathSync(process.env.LOOP_PLUS_PROTOCOL_HOME));
  const dist = path.resolve(process.env.LOOP_PLUS_PROTOCOL_REGRESSION_DIST);
  const settings = require(path.join(dist, "toolSettings.js"));
  const logger = require(path.join(dist, "logger.js"));
  await logger.initLogger();
  const transport = require(path.join(dist, "extensionHost/loopplusclonereviewcodextransport.js"));
  const executable = fs.realpathSync(process.env.CODEX_REVIEW_TEST_EXECUTABLE);
  const binding = { provider: "openai-api-key", providerId: "synthetic-openai", providerIdentity: "synthetic-provider",
    executable, executableIdentity: transport.codexReviewExecutableIdentity(executable, fs.statSync(executable, { bigint: true })),
    configurationId: randomUUID(),
    apiKey: "synthetic-key-not-a-real-credential", project: "synthetic-project", model: "gpt-test-synthetic",
    thinking: "high", mainSessionId: "session" };
  const cases = [];
  for (const mode of ["success", "disabled", "unsupported", "missing-material", "code-drift", "fork-denied", "repair-limit"]) {
    cases.push(await exercise(mode, settings, binding, transport, logger));
  }
  cases.push(await exercise("success", settings, binding, transport, logger, false, true));
  for (const mode of ["success", "provider-rejected", "identity-lock-present"]) {
    cases.push(await exercise(mode, settings, binding, transport, logger, true));
  }
  const result = { ...scenario, result: "pass", cases };
  const evidencePath = process.env.LOOP_PLUS_CLONE_REVIEW_EVIDENCE_FILE;
  if (evidencePath) fs.writeFileSync(evidencePath, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
  return result;
}

module.exports = { runExtensionHostScenario };

if (require.main === module) {
  const executable = process.env.CODEX_REVIEW_TEST_EXECUTABLE;
  assert.ok(executable, "Set CODEX_REVIEW_TEST_EXECUTABLE to the native Codex app-server executable");
  launchExtensionHost(scenario, { script: __filename, codexExecutable: fs.realpathSync(executable) }).then((outcome) => {
    if (outcome.result !== "pass") process.exitCode = 1;
  }, (error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
