"use strict";

// Real macOS Extension Development Host smoke test for Vibe cross-CLI delegation.
// The test uses real CLIs and isolated profile archives or synthetic loopback profiles.
// It deliberately records only CLI names, options, status, and process names.

const assert = require("node:assert/strict");
const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { createOpenCodeParentResponder, openCodeFixtureModels } = require("./vibe_cli_delegation_smoke_opencode.cjs");
const helper = require("./fixtures/loop_plus_group_continue_ui.cjs");
const { smokeSecretStorageArgs } = require("./fixtures/vscode_smoke_args.cjs");

const { createSmokeLifecycle, SmokeFailure, waitForSmokeCondition, waitForPromptSend } = require("./vibe_cli_delegation_smoke_lifecycle.cjs");

const {
  grantPrefix: dshGrantPrefix, noGrant: dshNoGrant, taskPrompt,
  parseBridge, parseResults, renderToolFrame,
} = require("./vibe_cli_delegation_smoke_protocol.cjs");

const repo = path.resolve(__dirname, "..");
const taskDateParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
}).formatToParts(new Date()).reduce((parts, part) => {
  if (["year", "month", "day"].includes(part.type)) parts[part.type] = part.value;
  return parts;
}, {});
const taskDate = `${taskDateParts.year}${taskDateParts.month}${taskDateParts.day}`;
function resolveSmokeTempRoot(env = process.env, home = os.homedir(), date = taskDate) {
  if (env.VIBE_SMOKE_TEMP_ROOT !== undefined) {
    const configuredRoot = env.VIBE_SMOKE_TEMP_ROOT;
    if (typeof configuredRoot !== "string" || !configuredRoot.trim() || !path.isAbsolute(configuredRoot)) {
      throw new Error("VIBE_SMOKE_TEMP_ROOT 须为非空绝对路径。");
    }
    return path.resolve(configuredRoot);
  }
  return path.join(home, "work", "tmp", date);
}
const dateRoot = resolveSmokeTempRoot();
const cliNames = ["codex", "claude", "opencode", "grok", "dsh", "kimi-code", "zcode", "pi"];
const profileIds = {
  codex: "config_1774255517037_j3noqy1rp",
  claude: "vibe_claude_loopback_fixture",
  opencode: "opencode_loopback_profile_fixture",
  grok: "config_grok_4_7_kedaya",
  dsh: "config_1792844366759_bpp0txf6s",
  "kimi-code": "config_1793062846038_c20jx2h34",
  zcode: "config_1793163819368_klcq5qdn8",
  pi: "config_1797126105174_sm1mwv0l2",
};
const profileRoots = {
  codex: ".codex",
  claude: ".claude",
  opencode: ".opencode",
  grok: ".grok",
  dsh: ".dsh",
  "kimi-code": ".kimi-code",
  zcode: ".zcode",
  pi: ".pi/agent",
};
const executable = process.env.SINITEK_VSCODE_EXE || "/Applications/Visual Studio Code.app/Contents/MacOS/Code";

function pause(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } }
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
async function until(fn, label, budget = 60000) {
  const deadline = Date.now() + budget;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) { lastError = error; }
    await pause(150);
  }
  throw new Error(`Timed out: ${label}${lastError ? ` (${lastError.message})` : ""}`);
}
function redactError(error) {
  return redactText(error && error.stack ? error.stack : error);
}
function redactText(value) {
  return String(value ?? "")
    .replace(/sk-[A-Za-z0-9._-]+/g, "<redacted>")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer <redacted>")
    .replace(/\/Users\/[^\s"']+/g, "<path>");
}
function eventRecords(root) {
  const file = path.join(root, "host-events.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(line => {
    try { return JSON.parse(line); } catch { return { kind: "malformed", line: redactText(line) }; }
  });
}

function readIdentityTrace(root) {
  const file = path.join(root, "identity-trace.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map(line => {
    try {
      const value = JSON.parse(line);
      const stable = value && typeof value === "object" ? value : {};
      return {
        sequence: Number.isSafeInteger(stable.sequence) ? stable.sequence : undefined,
        phase: typeof stable.phase === "string" ? stable.phase : "unknown",
        callbackAcceptedByTab: stable.callbackAcceptedByTab === true,
        callbackThrew: stable.callbackThrew === true,
        incomingSessionIdState: typeof stable.incomingSessionIdState === "string" ? stable.incomingSessionIdState : undefined,
        tabSessionIdBeforeState: typeof stable.tabSessionIdBeforeState === "string" ? stable.tabSessionIdBeforeState : undefined,
        tabSessionIdAfterState: typeof stable.tabSessionIdAfterState === "string" ? stable.tabSessionIdAfterState : undefined,
        finalStatus: typeof stable.finalStatus === "string" ? stable.finalStatus : "",
        uiSessionIdState: typeof stable.uiSessionIdState === "string" ? stable.uiSessionIdState : "missing",
        finalSessionIdState: typeof stable.finalSessionIdState === "string" ? stable.finalSessionIdState : "missing",
        tabSessionIdState: typeof stable.tabSessionIdState === "string" ? stable.tabSessionIdState : "missing",
        nativeSessionIdState: typeof stable.nativeSessionIdState === "string" ? stable.nativeSessionIdState : "missing",
        lookupSessionIdState: typeof stable.lookupSessionIdState === "string" ? stable.lookupSessionIdState : "missing",
        finalEqualsIncoming: stable.finalEqualsIncoming === true,
        uiEqualsFinal: stable.uiEqualsFinal === true,
        finalEqualsTab: stable.finalEqualsTab === true,
        finalEqualsNative: stable.finalEqualsNative === true,
        nativeEqualsTab: stable.nativeEqualsTab === true,
        tabEqualsLookup: stable.tabEqualsLookup === true,
        registeredStrict: stable.registeredStrict === true,
        callbackCount: Number.isSafeInteger(stable.callbackCount) ? stable.callbackCount : 0,
        nativeBindingSequence: Number.isSafeInteger(stable.nativeBindingSequence) ? stable.nativeBindingSequence : undefined,
        lastSessionCallbackSequence: Number.isSafeInteger(stable.lastSessionCallbackSequence) ? stable.lastSessionCallbackSequence : undefined,
        childCli: typeof stable.childCli === "string" ? stable.childCli : "",
        failureBranch: typeof stable.failureBranch === "string" ? stable.failureBranch : "",
        at: Number.isFinite(stable.at) ? stable.at : undefined,
      };
    } catch {
      return { phase: "malformed" };
    }
  });
}

function readParentTraceEvents(root) {
  const logsDir = path.join(root, "home", ".sinitek_cli", "logs");
  if (!fs.existsSync(logsDir)) return [];
  const files = fs.readdirSync(logsDir)
    .filter(file => /^sinitek-cli\.\d{4}-\d{2}-\d{2}(?:\.\d+)?\.log$/.test(file))
    .sort()
    .map(file => path.join(logsDir, file));
  const allowedPayloadKeys = new Set([
    "tabId", "turnId", "userMessageId", "cli", "iteration", "authorization", "continuation",
    "status", "hasContent", "invalidFrame", "tools", "code", "taskCount", "responses",
    "hasTarget", "hasSession", "targetIsLocalSession", "replyHasSession", "targetMatchesReply",
    "originalSessionWasBound", "targetMatchesOriginal", "configMatches", "configCurrentChecked", "configCurrent", "aborted",
    "current", "hasTarget",
  ]);
  const sanitizePayload = value => {
    if (!value || typeof value !== "object") return {};
    const output = {};
    for (const [key, item] of Object.entries(value)) {
      if (!allowedPayloadKeys.has(key)) continue;
      if (["tabId", "turnId", "userMessageId", "cli", "authorization", "status", "code"].includes(key)
        && typeof item === "string" && item.length <= 256) output[key] = redactText(item);
      else if (["iteration", "taskCount"].includes(key) && Number.isSafeInteger(item)) output[key] = item;
      else if (["continuation", "hasContent", "invalidFrame", "hasTarget", "hasSession", "targetIsLocalSession",
        "replyHasSession", "targetMatchesReply", "originalSessionWasBound", "targetMatchesOriginal", "configMatches",
        "configCurrentChecked", "configCurrent", "aborted", "current"].includes(key) && typeof item === "boolean") output[key] = item;
      else if (key === "tools" && Array.isArray(item)) output.tools = item.slice(0, 16).map(tool => redactText(tool));
      else if (key === "responses" && Array.isArray(item)) output.responses = item.slice(0, 16).map(response => {
        if (!response || typeof response !== "object") return {};
        return Object.fromEntries(Object.entries(response).filter(([name]) => ["tool", "code"].includes(name))
          .map(([name, item]) => [name, redactText(item)]));
      });
    }
    return output;
  };
  const events = [];
  for (const file of files) {
    let lines = [];
    try { lines = fs.readFileSync(file, "utf8").split(/\r?\n/); } catch { continue; }
    for (const line of lines) {
      const match = line.match(/^\[([^\]]+)\] \[([^\]]+)\] (vibe-delegation-parent-[^ |]+)(?: \| (.*))?$/);
      if (!match) continue;
      let payload = {};
      if (match[4]) {
        try { payload = JSON.parse(match[4]); } catch { payload = {}; }
      }
      events.push({ at: match[1], level: match[2], event: match[3], payload: sanitizePayload(payload) });
    }
  }
  return events;
}

function currentParentRejection(parentTraceEvents) {
  const parent = parentTraceEvents.find(event => event.event === "vibe-delegation-parent-bound")?.payload;
  if (!parent?.tabId || !parent.turnId || !parent.userMessageId) return null;
  return parentTraceEvents.find(event => {
    if (event.payload?.tabId !== parent.tabId || event.payload?.turnId !== parent.turnId
      || event.payload?.userMessageId !== parent.userMessageId) return false;
    if (event.event === "vibe-delegation-parent-terminal") return Boolean(event.payload.code);
    return ["vibe-delegation-parent-reply", "vibe-delegation-parent-tools"].includes(event.event)
      && event.payload.responses?.some(response => response?.tool === "vibe_run" && response.code);
  }) ?? null;
}

function readRuntimeEvents(root) {
  const logsDir = path.join(root, "home", ".sinitek_cli", "logs");
  if (!fs.existsSync(logsDir)) return [];
  const allowedTypes = new Set([
    "runPrompt-interactive-start", "runPrompt-interactive-end", "runPrompt-interactive-stop-requested", "runPrompt-interactive-error",
    "runPrompt-interactive-hidden-retry", "codex-app-server-spawn-runner", "codex-app-server-connection-switch",
    "runPrompt-failed", "runPrompt-abort-ignored", "task-cli-command-auto-repair-failed",
    "runPrompt-interactive-claude-session",
  ]);
  const allowedKeys = new Set([
    "type", "cli", "tabId", "turnId", "runId", "sessionId", "status", "model", "thinkingMode", "configId",
    "promptLength", "modelPromptLength", "attempt", "retryCount", "maxRetries", "retryDelayMs", "connectionId",
    "listeners", "changedFields", "ownedExecution", "usesShell", "resolvedFrom", "threadId",
    "errorCode", "errorName", "status", "attempt", "retryCount", "maxRetries", "retryDelayMs",
    "callbackSessionIsLocal", "uiSessionIsLocal", "uiSessionMatchesCallback", "mappedSessionMatchesCallback", "tabSessionMatchesUi",
  ]);
  const events = [];
  for (const file of fs.readdirSync(logsDir).filter(name => name.endsWith(".log")).sort()) {
    let lines;
    try { lines = fs.readFileSync(path.join(logsDir, file), "utf8").split(/\r?\n/); } catch { continue; }
    for (const line of lines) {
      const match = line.match(/^\[([^\]]+)\] \[([^\]]+)\] ([^|]+?)(?: \| (\{.*\}))?$/);
      if (!match) continue;
      const type = match[3].trim();
      if (!allowedTypes.has(type)) continue;
      let payload;
      try { payload = match[4] ? JSON.parse(match[4]) : {}; } catch { payload = {}; }
      const item = { at: match[1], level: match[2], type };
      for (const key of allowedKeys) {
        if (key === "type" || payload[key] === undefined) continue;
        if (["changedFields"].includes(key) && Array.isArray(payload[key])) item[key] = payload[key].slice(0, 16).map(value => redactText(value));
        else if (typeof payload[key] === "string" && payload[key].length <= 256) item[key] = redactText(payload[key]);
        else if (typeof payload[key] === "number" || typeof payload[key] === "boolean") item[key] = payload[key];
      }
      if (typeof payload.error === "string") {
        const errorText = payload.error.toLowerCase();
        item.errorCategory = /auth|credential|token|login|unauthor/.test(errorText) ? "auth"
          : /timeout|timed out|deadline/.test(errorText) ? "timeout"
            : /rate|quota|limit/.test(errorText) ? "rate-limit"
              : /network|connect|socket|dns|proxy|tls/.test(errorText) ? "network"
                : /invalid|malformed|parameter|request/.test(errorText) ? "invalid-request" : "other";
        item.errorMessageLength = payload.error.length;
        item.errorMessage = redactText(payload.error).slice(0, 240);
      }
      events.push(item);
    }
  }
  return events;
}

function startupFailureStage(report) {
  const text = [...(report.hostLogExcerpt || []), ...(report.errors || [])].join("\n");
  if (/ReferenceError|SyntaxError|TypeError|extension host with pid .* exited/i.test(text)) return "extension-host-activation";
  if (/Timed out: Extension Development Host readiness/i.test(text)) return "extension-host-readiness";
  return null;
}

function piDelegationDiagnostics({ events, parentTrace, cards, receipts, providerRequests, stop, permission, stopMode, selection }) {
  const parent = parentTrace.find(event => event.event === "vibe-delegation-parent-bound")?.payload;
  const sameParent = event => Boolean(parent?.tabId && parent.turnId && parent.userMessageId
    && event.tabId === parent.tabId && event.turnId === parent.turnId && event.userMessageId === parent.userMessageId);
  const parentEvents = parentTrace.filter(event => sameParent(event.payload));
  const hostErrors = parentEvents.flatMap(({ at, event, payload }) => (event === "vibe-delegation-parent-terminal"
    ? [payload.code] : (payload.responses ?? []).map(response => response.code))
    .filter(Boolean).map(code => ({ at: Date.parse(at), code })));
  const scope = events.filter(event => event.kind === "piTask" && sameParent(event));
  const taskIds = new Set(scope.map(event => event.taskId));
  const task = scope.at(-1);
  const childTabId = task?.childTabId;
  const boundChild = event => Boolean(childTabId && event.childTabId === childTabId);
  const nativeEvents = events.filter(event => event.kind === "piNative");
  const native = nativeEvents.filter(boundChild);
  const phase = (name, source = native) => source.filter(event => event.phase === name);
  const sessions = phase("session");
  const sessionId = sessions[0]?.sessionId;
  const runnerId = sessions[0]?.runnerId;
  const started = phase("agent_start");
  const written = phase("written").filter(event => event.method === "prompt");
  const acks = phase("ack").filter(event => event.method === "prompt");
  const [binding] = events.filter(event => event.kind === "piBinding" && boundChild(event));
  const finals = events.filter(event => event.kind === "piFinal" && boundChild(event));
  const [final] = finals;
  const card = cards.filter(item => item.parentMessageId === parent?.userMessageId);
  const pageTask = card.flatMap(item => item.tasks);
  const rejections = events.filter(event => event.kind === "piRejection" && sameParent(event));
  const rejectionIds = new Set(rejections.map(event => event.callId));
  const parentSessions = events.filter(event => event.kind === "runner" && event.role === "parent"
    && event.runnerCli === "dsh" && event.phase === "prompt-start").map(event => event.threadId);
  const errors = [
    ...hostErrors,
    ...[...scope, ...rejections].filter(event => event.code).map(({ at, code }) => ({ at, code })),
    ...native.filter(event => event.errorKind).map(({ at, errorKind }) => ({ at, code: errorKind })),
  ].sort((left, right) => left.at - right.at);
  const firstCode = errors[0]?.code ?? card.flatMap(item => item.errors)[0] ?? null;
  const oneAuthorizedTask = Boolean(parent?.authorization === "read" && card.length === 1
    && parentTrace.every(event => sameParent(event.payload)) && taskIds.size === 1 && childTabId !== parent.tabId
    && task?.permission === "read" && task.maxCalls === 1 && task.targets?.length === 1 && task.targets[0] === "pi"
    && pageTask.length === 1 && pageTask[0].taskId === task.taskId);
  const sentInOwnedSession = Boolean(sessionId && runnerId && sessions.length === 1 && sessions[0].fresh
    && native.length === nativeEvents.length && native.every(event => event.runnerId === runnerId
      && (!event.sessionId || event.sessionId === sessionId))
    && phase("spawn").length === 1 && binding?.verified && binding.fresh && binding.registered
    && binding.sessionId === sessionId && binding.tabSessionId === sessionId
    && (!selection?.model || binding.model === selection.model)
    && (!selection?.thinkingMode || binding.thinkingMode === selection.thinkingMode)
    && parentSessions.length && parentSessions.every(value => value && value === parentSessions[0] && value !== sessionId)
    && written.length === 1 && written[0].correlationId && acks.length === 1
    && acks[0].correlationId === written[0].correlationId && acks[0].disposition === "started"
    && started.length === 1 && started[0].at >= written[0].at);
  const nativeTerminal = finals.length === 1 && final.registered && final.sessionId === sessionId
    && final.tabSessionId === sessionId && task?.sessionId === sessionId;
  const toolsStarted = phase("tool_execution_start");
  const toolsEnded = phase("tool_execution_end");
  const toolRead = toolsStarted.length === 1 && toolsEnded.length === 1 && toolsStarted[0].toolName === "vibe_read_file"
    && toolsEnded[0].toolName === toolsStarted[0].toolName && Boolean(toolsStarted[0].toolCallId)
    && toolsEnded[0].toolCallId === toolsStarted[0].toolCallId && toolsEnded[0].isError === false
    && providerRequests.length === 2 && providerRequests.every(request => request.responseSent && !request.rejected)
    && providerRequests[1].sampleRead === true;
  const replies = parentEvents.filter(event => event.event === "vibe-delegation-parent-reply");
  const parentFinal = replies.at(-1)?.payload;
  const oneReturn = receipts.length === 1 && receipts[0].taskId === task?.taskId && receipts[0].childTabId === childTabId
    && receipts[0].sessionId === sessionId && receipts[0].status === "completed" && receipts[0].hasSummary === true
    && parentSessions.length >= 2 && parentFinal?.status === "end" && parentFinal.hasContent && !parentFinal.invalidFrame
    && !parentFinal.tools?.length && pageTask[0]?.showsResult;
  const closed = phase("close");
  const stopped = Boolean(stop && stop.taskId === task?.taskId && started[0]?.at <= stop.at
    && nativeTerminal && final.status === "stopped" && task.status === "cancelled" && pageTask[0]?.status === "已停止"
    && closed.length === 1 && closed[0].at >= stop.at && closed[0].exitCode === 0 && !closed[0].signal
    && providerRequests.length === 1 && providerRequests[0].at <= stop.at && providerRequests[0].clientClosed
    && providerRequests[0].clientClosedAt >= stop.at
    && providerRequests[0].lateResponseAttemptedAt >= providerRequests[0].clientClosedAt && !providerRequests[0].responseSent
    && receipts.every(receipt => receipt.taskId === task.taskId && receipt.status === "cancelled" && !receipt.hasSummary)
    && !pageTask[0].showsResult);
  const rejectedBeforeStart = parent?.authorization === "proposal" && card.length === 1
    && parentTrace.every(event => sameParent(event.payload)) && card[0].errors.includes("NOT_AUTHORIZED")
    && rejections.length > 0 && rejectionIds.size === 1 && rejections.every(event => event.code === "NOT_AUTHORIZED"
      && event.permission === "write" && event.maxCalls === 1 && event.targets?.length === 1 && event.targets[0] === "pi")
    && !scope.length && !nativeEvents.length && !receipts.length && !providerRequests.length
    && !events.some(event => ["piBinding", "piFinal"].includes(event.kind));
  const completed = Boolean(nativeTerminal && final.status === "end" && task.status === "completed"
    && pageTask[0]?.status === "已完成" && phase("settled").some(event => event.result === "success"
      && event.correlationId === written[0]?.correlationId));
  const outcome = permission === "write" ? "expected-admission-rejection" : stopMode === "all" ? "cancelled" : "completed";
  const firstFailure = permission === "write" && rejectedBeforeStart && firstCode === "NOT_AUTHORIZED" ? null
    : !parent ? "parent-runner-dispatch"
    : hostErrors.length && !scope.length ? "host-child-admission"
    : !oneAuthorizedTask ? "host-child-ownership"
    : !sentInOwnedSession ? "native-child-session-start"
    : stopMode === "all" ? (stopped && !firstCode ? null : "native-child-stop")
    : permission === "write" ? "host-child-admission"
    : !completed ? "native-child-terminal"
    : !toolRead ? "native-child-tool"
    : !oneReturn || firstCode ? "parent-result-return" : null;
  const aliases = new Map();
  const ref = value => {
    if (!value) return undefined;
    if (!aliases.has(value)) aliases.set(value, `id-${aliases.size + 1}`);
    return aliases.get(value);
  };
  return {
    passed: firstFailure === null, firstFailure, firstCode, outcome,
    childRunnerRuns: phase("spawn").length, childRpcRequests: written.length, childRpcResponses: acks.length,
    childTurnStarted: started.length, childTurnCompleted: finals.length,
    pi: {
      oneAuthorizedTask, sentInOwnedSession, nativeTerminal, toolRead, oneReturn, stopped, rejectedBeforeStart,
      taskCount: taskIds.size, processCount: phase("spawn", nativeEvents).length, processCloseCount: closed.length,
      toolStartCount: toolsStarted.length, toolEndCount: toolsEnded.length, receipts: receipts.length,
      completedReceipts: receipts.filter(receipt => receipt.status === "completed").length,
      identity: {
        parentTab: ref(parent?.tabId), parentTurn: ref(parent?.turnId), parentMessage: ref(parent?.userMessageId),
        parentSession: ref(parentSessions[0]), task: ref(task?.taskId), childTab: ref(childTabId),
        nativeSession: ref(sessionId), boundSession: ref(binding?.sessionId), finalSession: ref(final?.sessionId),
        returnedTask: ref(receipts[0]?.taskId), returnedSession: ref(receipts[0]?.sessionId),
        promptRpc: ref(written[0]?.correlationId), promptAck: ref(acks[0]?.correlationId),
      },
      pageStatus: pageTask.map(item => item.status), terminalStatus: final?.status, taskStatus: task?.status,
      model: binding?.model, thinkingMode: binding?.thinkingMode, exitCode: closed[0]?.exitCode,
      providerRequests: providerRequests.map(({ stage, model, toolExposed, sampleRead, clientClosed, responseSent, lateResponseAttempted, rejected }) =>
        ({ stage, model, toolExposed, sampleRead, clientClosed, responseSent, lateResponseAttempted, rejected })),
    },
  };
}

function delegationDiagnostics(events, target, parentTraceEvents = [], parentCli = "codex") {
  const runners = events.filter(event => event.kind === "runner");
  const parentRuns = runners.filter(event => event.role === "parent");
  const childRuns = runners.filter(event => event.role === "child" && event.runnerCli === target);
  const parentRpcRequests = events.filter(event => event.kind === "rpcRequest" && event.role === "parent");
  const childRpcRequests = events.filter(event => event.kind === "rpcRequest" && event.role === "child" && event.runnerCli === target);
  const parentTurnStartRpc = parentRpcRequests.filter(event => event.method === "turn/start");
  const childTurnStartRpc = childRpcRequests.filter(event => event.method === "turn/start");
  const parentRpcSent = events.filter(event => event.kind === "rpcSent" && event.role === "parent");
  const childRpcSent = events.filter(event => event.kind === "rpcSent" && event.role === "child" && event.runnerCli === target);
  const parentRpcResponses = events.filter(event => event.kind === "rpcResponse" && event.role === "parent");
  const childRpcResponses = events.filter(event => event.kind === "rpcResponse" && event.role === "child" && event.runnerCli === target);
  const parentRequests = events.filter(event => event.kind === "runnerRequest" && event.role === "parent");
  const childRequests = events.filter(event => event.kind === "runnerRequest" && event.role === "child" && event.runnerCli === target);
  const parentMainPrompt = parentCli === "grok"
    ? parentRpcRequests.find(event => event.method === "session/prompt" && event.containsDelegationFrame === true)
    : undefined;
  const parentMainAt = Number.isFinite(parentMainPrompt?.at) ? parentMainPrompt.at : undefined;
  const isParentMainEvent = event => parentCli !== "grok" || parentMainAt === undefined
    || !Number.isFinite(event.at) || event.at >= parentMainAt;
  const modelEvent = event => event.kind === "assistantDelta"
    || (event.kind === "runnerEvent" && /agent.?message|assistant|response.?item/i.test(String(event.type || "")))
    || (event.kind === "nativeNotification" && /agent.?message|assistant|response.?item/i.test(String(event.itemType || "")));
  const parentToolRequests = events.filter(event => modelEvent(event) && isParentMainEvent(event)
    && event.role === "parent" && (event.containsVibeRun || event.containsVibeGetOptions));
  const parentModelResponses = events.filter(event => modelEvent(event) && isParentMainEvent(event) && event.role === "parent");
  const parentTurnStarted = events.filter(event => event.kind === "turnStarted" && isParentMainEvent(event) && event.role === "parent");
  const childTurnStarted = events.filter(event => event.kind === "turnStarted" && event.role === "child" && event.runnerCli === target);
  const childTurnCompleted = events.filter(event => event.kind === "turnCompleted" && event.role === "child" && event.runnerCli === target);
  const parentTurnCompleted = events.filter(event => event.kind === "turnCompleted" && event.role === "parent");
  const parentAssistant = events.filter(event => event.kind === "assistantDelta" && event.role === "parent");
  const parentNativeNotifications = events.filter(event => event.kind === "nativeNotification" && event.role === "parent");
  const parentServiceRequestObserved = parentCli === "grok"
    ? Boolean(parentMainPrompt)
    : parentCli === "dsh"
    ? events.some(event => (event.kind === "rpcRequest" || event.kind === "rpcSent")
      && event.role === "parent" && ["initialize", "session/new", "session/resume", "session/prompt"].includes(event.method))
    : parentCli === "claude" ? parentTurnStarted.length > 0 : parentTurnStartRpc.length > 0;
  const parentTurnStartedObserved = parentCli === "dsh"
    ? events.some(event => event.kind === "turnStarted" && event.role === "parent")
    : parentCli === "grok" ? parentTurnStarted.length > 0
    : parentTurnStarted.length > 0;
  const parentModelResponseObserved = parentModelResponses.length > 0;
  const boundParent = parentTraceEvents.find(event => event.event === "vibe-delegation-parent-bound")?.payload;
  const sameParent = event => Boolean(boundParent?.tabId && boundParent.turnId && boundParent.userMessageId
    && event?.tabId === boundParent.tabId && event?.turnId === boundParent.turnId
    && event?.userMessageId === boundParent.userMessageId);
  const parentTrace = parentTraceEvents
    .filter(event => event.event.startsWith("vibe-delegation-parent-"))
    .filter(event => !boundParent || sameParent(event.payload));
  const traceToolRequests = parentTrace.filter(event => {
    const tools = [
      ...(Array.isArray(event.payload.tools) ? event.payload.tools : []),
      ...(Array.isArray(event.payload.responses) ? event.payload.responses.map(response => response?.tool) : []),
    ];
    return ["vibe-delegation-parent-reply", "vibe-delegation-parent-tools"].includes(event.event)
      && tools.some(tool => ["vibe_run", "vibe_get_options"].includes(tool));
  });
  const observedParentToolRequests = [...parentToolRequests, ...traceToolRequests];
  const traceByPhase = phase => parentTrace.filter(event => event.event === `vibe-delegation-parent-${phase}`);
  const terminalTrace = traceByPhase("terminal");
  const replyTrace = traceByPhase("reply");
  const dispatchTrace = traceByPhase("dispatch");
  const parentResponseConclusion = parentModelResponseObserved
    ? "assistant-response-observed"
    : terminalTrace.some(event => ["PARENT_RUN_FAILED", "PARENT_NO_TERMINAL"].includes(event.payload.code))
      ? "parent-terminal-error"
      : terminalTrace.length
        ? "parent-terminal-without-assistant-response"
        : replyTrace.length
          ? "reply-trace-without-runner-assistant-observation"
          : dispatchTrace.length
            ? "parent-dispatched-without-reply-trace"
            : "no-parent-trace";
  const first = !parentRuns.length ? "parent-runner-dispatch"
    : !parentServiceRequestObserved ? "parent-service-request"
    : !parentTurnStartedObserved ? "parent-service-response"
    : !parentModelResponseObserved ? "parent-model-response"
    : !observedParentToolRequests.length ? "parent-model-vibe-run-request"
    : !childRuns.length ? "host-child-admission"
    : !childTurnStarted.length ? "native-child-session-start"
    : !childTurnCompleted.length ? "native-child-terminal"
    : parentRuns.length < 2 || !parentAssistant.some(event => event.at > childTurnCompleted[0].at) ? "parent-result-return"
    : null;
  const passed = first === null;
  return {
    passed,
    firstFailure: first,
    target,
    parentCli,
    parentRunnerRuns: parentRuns.length,
    childRunnerRuns: childRuns.length,
    parentRpcRequests: parentRpcRequests.length,
    childRpcRequests: childRpcRequests.length,
    parentTurnStartRpc: parentTurnStartRpc.length,
    parentServiceRequestObserved,
    parentTurnStartedObserved,
    childTurnStartRpc: childTurnStartRpc.length,
    parentRpcSent: parentRpcSent.length,
    childRpcSent: childRpcSent.length,
    parentRpcResponses: parentRpcResponses.length,
    childRpcResponses: childRpcResponses.length,
    parentRpcResponseDetails: parentRpcResponses.map(event => ({
      at: event.at,
      ownerId: event.ownerId,
      method: event.method,
      threadId: event.threadId,
      turnId: event.turnId,
      ok: event.ok,
      response: event.response,
      error: event.error,
    })),
    appServerProcesses: events.filter(event => event.kind === "process" && event.args?.includes("app-server"))
      .map(event => ({ at: event.at, api: event.api, pid: event.pid, file: event.file, args: event.args })),
    appServerProcessResults: events.filter(event => event.kind === "processExit" || event.kind === "processError")
      .map(event => ({ at: event.at, kind: event.kind, pid: event.pid, code: event.code, signal: event.signal, error: event.error })),
    parentRequests: parentRequests.length,
    childRequests: childRequests.length,
    parentTurnStarted: parentTurnStarted.length,
    parentToolRequests: observedParentToolRequests.map(event => ({
      source: event.event ? "host-trace" : "runner-observation",
      containsVibeRun: event.containsVibeRun || event.payload?.tools?.includes("vibe_run")
        || event.payload?.responses?.some(response => response?.tool === "vibe_run") || false,
      containsVibeGetOptions: event.containsVibeGetOptions || event.payload?.tools?.includes("vibe_get_options")
        || event.payload?.responses?.some(response => response?.tool === "vibe_get_options") || false,
      threadId: event.threadId || null,
      at: event.at,
    })),
    parentModelResponses: parentModelResponses.length,
    parentModelResponseObserved,
    parentResponseConclusion,
    parentTrace: parentTrace.map(event => ({ event: event.event, at: event.at, payload: event.payload })),
    parentTraceCorrelation: parentTrace.map(event => ({ event: event.event, tabId: event.payload.tabId, turnId: event.payload.turnId, userMessageId: event.payload.userMessageId })),
    parentMainSession: parentMainPrompt?.sessionId || null,
    parentMainPromptCount: parentMainPrompt ? 1 : 0,
    parentTurnCompleted: parentTurnCompleted.length,
    childTurnStarted: childTurnStarted.length,
    childTurnCompleted: childTurnCompleted.length,
    parentAssistantDeltas: parentAssistant.length,
    parentNativeNotificationCount: parentNativeNotifications.length,
    parentNativeNotificationMethods: [...new Set(parentNativeNotifications.map(event => event.method))],
    parentNativeNotifications: parentNativeNotifications.map(event => ({
      at: event.at,
      method: event.method,
      ownerId: event.ownerId,
      threadId: event.threadId,
      turnId: event.turnId,
      itemType: event.itemType,
      status: event.status,
      errorCode: event.errorCode,
      errorType: event.errorType,
      errorCategory: event.errorCategory,
      errorFieldCount: event.errorFieldCount,
      errorMessageLength: event.errorMessageLength,
    })),
    runnerIdentities: runners.map(event => ({
      phase: event.phase,
      role: event.role,
      runnerClass: event.runnerClass,
      ownerId: event.ownerId,
      runnerCli: event.runnerCli,
      sessionId: event.sessionId,
      nativeSessionId: event.nativeSessionId,
      nativeSessionIsLocal: String(event.nativeSessionId || event.sessionId || "").startsWith("local_"),
      threadId: event.threadId,
      model: event.model,
      thinkingMode: event.thinkingMode,
      interactiveMode: event.interactiveMode,
      readOnly: event.readOnly,
      error: event.phase === "error" ? redactText(event.error).slice(0, 240) : undefined,
      at: event.at,
    })),
    childRunnerFailures: runners.filter(event => event.role === "child" && event.phase === "error")
      .map(event => ({
        runnerCli: event.runnerCli,
        ownerId: event.ownerId,
        sessionId: event.sessionId,
        nativeSessionId: event.nativeSessionId,
        error: redactText(event.error).slice(0, 240),
        at: event.at,
      })),
    parentRunsAfterChild: parentRuns.filter(event => event.at > (childTurnCompleted[0]?.at || Number.POSITIVE_INFINITY)).length,
    runnerClasses: [...new Set(runners.map(event => event.runnerClass || event.role))],
    summaryRunnerRuns: runners.filter(event => event.role === "summary").length,
    summaryRpcRequests: events.filter(event => event.kind === "rpcRequest" && event.role === "summary").length,
  };
}
function snapshotProcessRows() {
  try {
    return cp.execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,stat=,command="], { encoding: "utf8" }).trim().split(/\n/).filter(Boolean)
      .map(line => {
        const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
        return match ? { pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), stat: match[4], command: redactText(match[5]) } : null;
      }).filter(Boolean);
  } catch { return []; }
}

function snapshotNativeCliProcesses(root) {
  const events = eventRecords(root).filter(event => event.kind === "nativeCliProcess" && event.cli === "claude");
  const currentPids = new Map(snapshotProcessRows().map(row => [row.pid, row.stat]));
  const spawned = new Map();
  for (const event of events) {
    if (event.phase === "spawn" && Number.isSafeInteger(event.pid)) spawned.set(event.pid, { spawn: event, exit: null });
    if (event.phase === "exit" && Number.isSafeInteger(event.pid) && spawned.has(event.pid)) spawned.get(event.pid).exit = event;
  }
  return [...spawned.entries()].map(([pid, evidence]) => ({
    processRef: crypto.createHash("sha256").update(`${process.pid}:${pid}`).digest("hex").slice(0, 10),
    state: currentPids.has(pid) ? "running" : evidence.exit ? "exited" : "unobserved",
    processStat: currentPids.get(pid) || "",
    exitCode: evidence.exit?.code ?? null,
    exitSignal: evidence.exit?.signal || "",
  }));
}

function readHostLogExcerpt(root) {
  const file = path.join(root, "vscode.log");
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\r?\n/)
    .filter(line => /error|activation|extension host|ReferenceError|SyntaxError|TypeError/i.test(line)).slice(-40)
    .map(line => redactText(line));
}

function copyProfileArchives(root) {
  const sourceHome = os.homedir();
  for (const cli of cliNames) {
    if (cli === "claude") continue;
    const source = path.join(sourceHome, profileRoots[cli], "__config");
    if (!fs.existsSync(source)) continue;
    const destination = path.join(root, "home", profileRoots[cli], "__config");
    fs.mkdirSync(destination, { recursive: true });
    for (const file of fs.readdirSync(source)) {
      // Only profile archives are needed for capability resolution. Runtime files can
      // contain personal session history and are intentionally excluded.
      if (file === "config-order.json" || file === "active.json" || file === "active-profile.json"
        || file === "active-patch.yaml" || file.startsWith("config_")) {
        fs.cpSync(path.join(source, file), path.join(destination, file), { recursive: true });
      }
    }
  }
  const modelStore = path.join(sourceHome, ".sinitek_cli", "models.json");
  if (fs.existsSync(modelStore)) fs.cpSync(modelStore, path.join(root, "home/.sinitek_cli/models.json"));
}

function materializeCodexRuntime(root) {
  const profileFile = path.join(root, "home", ".codex", "__config", `${profileIds.codex}.json`);
  const profile = readJson(profileFile);
  if (!profile || typeof profile.configContent !== "string") return false;
  const codexHome = path.join(root, "home", ".codex");
  fs.mkdirSync(codexHome, { recursive: true });
  fs.writeFileSync(path.join(codexHome, "config.toml"), profile.configContent);
  if (typeof profile.authContent === "string") {
    fs.writeFileSync(path.join(codexHome, "auth.json"), profile.authContent, { mode: 0o600 });
  }
  return true;
}

function profileDigest(profile) {
  return crypto.createHash("sha256").update(JSON.stringify([
    profile.platform,
    profile.content ?? profile.configContent ?? "",
    profile.configContent ?? profile.content ?? "",
    profile.authContent ?? "{}",
    profile.mcpContent ?? "{}",
    profile.envContent ?? "",
    profile.codexSkills ?? [],
    profile.claudeSkills ?? [],
    profile.openCodeSkills ?? [],
    profile.grokSkills ?? [],
  ])).digest("hex");
}

function createClaudeLoopback(delayMs = 0) {
  const requests = [];
  const server = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url?.split("?")[0] !== "/v1/messages") {
      response.writeHead(404).end();
      return;
    }
    if (request.headers["x-api-key"] !== "vibe-loopback-fixture") {
      response.writeHead(401).end();
      return;
    }
    let body = "";
    request.setEncoding("utf8").on("data", chunk => { body += chunk; });
    request.on("end", async () => {
      let payload;
      try { payload = JSON.parse(body); } catch { response.writeHead(400).end(); return; }
      const messages = JSON.stringify(payload.messages ?? []);
      const requestRecord = {
        model: String(payload.model ?? ""),
        effort: String(payload.output_config?.effort ?? ""),
        promptLength: messages.length,
        taskMarker: messages.match(/VIBE_SMOKE_TASK_[1-9][0-9]*/)?.[0] || "",
        startedAt: Date.now(),
        delayMs,
        responseSent: false,
        clientClosed: false,
      };
      requests.push(requestRecord);
      let timer;
      const markClientClosed = () => {
        if (requestRecord.responseSent || requestRecord.clientClosed) return;
        requestRecord.clientClosed = true;
        requestRecord.clientClosedAt = Date.now();
      };
      // IncomingMessage#close also fires after a complete request body has
      // been read. Only aborted requests or an unfinished response connection
      // prove that the child canceled the native request.
      request.once("aborted", markClientClosed);
      response.once("close", () => {
        if (!response.writableFinished) markClientClosed();
      });
      const frames = [
        { type: "message_start", message: { id: "msg_vibe_loopback", type: "message", role: "assistant", content: [], model: String(payload.model ?? "claude-sonnet-4-6"), stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "[final_answer] VIBE_CHILD_OK" } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ];
      const send = () => {
        if (requestRecord.clientClosed || response.destroyed) {
          requestRecord.lateResponseAttempted = true;
          requestRecord.lateResponseAttemptedAt = Date.now();
          return;
        }
        response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" }).flushHeaders();
        response.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""));
        requestRecord.responseSent = true;
        requestRecord.finishedAt = Date.now();
      };
      timer = setTimeout(send, Math.max(0, delayMs));
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") { server.close(); reject(new Error("Claude loopback provider did not bind")); return; }
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}`, requests });
    });
  });
}

function createClaudeParentLoopback(targetCli) {
  const requests = [];
  const server = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url?.split("?")[0] !== "/v1/messages") {
      response.writeHead(404).end();
      return;
    }
    if (request.headers["x-api-key"] !== "vibe-loopback-fixture") {
      response.writeHead(401).end();
      return;
    }
    let body = "";
    request.setEncoding("utf8").on("data", chunk => { body += chunk; });
    request.on("end", async () => {
      let payload;
      try { payload = JSON.parse(body); } catch { response.writeHead(400).end(); return; }
      const flatten = value => {
        if (typeof value === "string") return value;
        if (Array.isArray(value)) return value.map(flatten).join("\n");
        if (value && typeof value === "object") return Object.values(value).map(flatten).join("\n");
        return "";
      };
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      const transcript = flatten(messages);
      const latestUserText = flatten([...messages].reverse().find(message => message?.role === "user")?.content);
      const challenge = [...transcript.matchAll(/\[vibe_tool_calls:([^\]]+)\]/g)].at(-1)?.[1] || "fixture-challenge";
      const revision = latestUserText.match(/"revision"\s*:\s*"([^"\\]{4,})"/)?.[1];
      const taskId = [...latestUserText.matchAll(/"taskId"\s*:\s*"([^"\\]+)"/g)].at(-1)?.[1];
      const hasSummary = /"summary"\s*:/.test(latestUserText);
      const hasCompletedChildResult = /"status"\s*:\s*"completed"/.test(latestUserText) && /VIBE_CHILD_OK/u.test(latestUserText);
      let content;
      let stage;
      if (hasSummary || hasCompletedChildResult) {
        stage = "final";
        content = "[final_answer] 父回合已收到子会话结果。";
      } else if (taskId) {
        stage = "wait";
        content = `[final_answer]\n[vibe_tool_calls:${challenge}]\n${JSON.stringify([
          { callId: "wait-1", tool: "vibe_wait", input: { taskId, timeoutMs: 30000 } },
        ])}\n[/vibe_tool_calls]`;
      } else if (revision) {
        stage = "run";
        content = `[final_answer]\n[vibe_tool_calls:${challenge}]\n${JSON.stringify([
          { callId: "run-1", tool: "vibe_run", input: {
            cli: targetCli, revision, model: "fixture-parent-model", thinkingMode: "high",
            prompt: "VIBE_SMOKE_TASK_1。只返回 VIBE_CHILD_OK。不要读取或修改工作区文件。",
          } },
        ])}\n[/vibe_tool_calls]`;
      } else {
        stage = "options";
        content = `[final_answer]\n[vibe_tool_calls:${challenge}]\n${JSON.stringify([
          { callId: "options-1", tool: "vibe_get_options", input: { cli: targetCli } },
        ])}\n[/vibe_tool_calls]`;
      }
      requests.push({ stage, model: String(payload.model ?? ""), promptLength: transcript.length,
        hasRevision: Boolean(revision), hasTask: Boolean(taskId), hasSummary, hasCompletedChildResult });
      const frames = [
        { type: "message_start", message: { id: `msg_vibe_parent_${requests.length}`, type: "message", role: "assistant", content: [], model: String(payload.model ?? "claude-sonnet-4-6"), stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: content } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: "message_stop" },
      ];
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" }).flushHeaders();
      response.end(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""));
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") { server.close(); reject(new Error("Claude parent loopback provider did not bind")); return; }
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}`, requests });
    });
  });
}

const piFixtureFile = "pi-smoke-sample.txt";
const piReadTask = `使用只读工具读取工作区样本 ${piFixtureFile}，仅报告读取结果，不读取其他文件或修改文件。`;
const dshTaskPrompt = (index, target) => target === "pi" ? `VIBE_SMOKE_TASK_${index}。${piReadTask}` : taskPrompt(index);

const dshPanelStoppedFinal = "父回合已收到子会话停止结果。";

function createDshReply(taskCount, targetCli, observeReceipt, panelPrompt) {
  const pending = new Map();
  const awaitingResults = new Set();
  const taskIdValid = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value);
  const completed = result => result?.status === "completed"
    && typeof result.summary === "string" && (targetCli === "pi" ? Boolean(result.summary.trim()) : result.summary.includes("VIBE_CHILD_OK"));
  const failed = reason => ({ tools: [], reason });
  const terminal = values => ({ tools: [], hasTask: true, childResultCount: values.filter(completed).length,
    ...(panelPrompt ? { terminalReceipts: values.filter(result => ["completed", "failed", "cancelled"].includes(result.status))
      .map(({ taskId, childTabId, sessionId, status }) => ({ taskId, childTabId, sessionId, status })) } : {}),
  });

  function expect(tools) {
    const group = new Map(tools.map(call => [call.callId, call]));
    for (const id of group.keys()) pending.set(id, group);
    return { tools };
  }

  return function replyTo(latestUserText, effort) {
    const current = parseBridge(latestUserText);
    const { lines, bridge, challenge, grantLine, continuation } = current;
    if (!challenge) {
      if (panelPrompt && bridge === -1 && effort === "high" && lines.includes(panelPrompt)) {
        return { tools: [], childRequest: true, supplemental: true };
      }
      const childRequest = bridge === -1 && effort === "high" && lines.some(line =>
        /^VIBE_SMOKE_TASK_[1-9][0-9]*。只返回 VIBE_CHILD_OK。不要读取或修改工作区文件。$/u.test(line));
      return childRequest ? { tools: [], childRequest: true } : failed("missing-current-bridge");
    }
    // The production runtime appends its own instructions after this bridge.
    let grant;
    if (grantLine?.startsWith(dshGrantPrefix)) {
      try { grant = JSON.parse(grantLine.slice(dshGrantPrefix.length)); } catch {}
      if (!grant || !(grant.targets === "auto" || (Array.isArray(grant.targets) && grant.targets.includes(targetCli)))
        || !Number.isInteger(grant.maxCalls) || grant.maxCalls < taskCount || taskCount > 8) {
        return failed("grant-mismatch");
      }
    } else if (grantLine !== dshNoGrant) {
      return failed("missing-current-grant");
    }
    const autoGrant = grant?.targets === "auto";
    const selection = {};
    if (grant && !autoGrant) {
      if (grant.model) selection.model = grant.model;
      if (grant.thinkingMode) selection.thinkingMode = grant.thinkingMode;
    }
    const callId = (stage, index = 1) => `${stage}-${challenge}-${index}`;
    let decision;
    if (continuation === -1) {
      if (!lines.slice(0, bridge).some(line =>
        /^VIBE_LIVE_SMOKE_(?:same|cross)_[0-9]+。/u.test(line))) return failed("missing-fixture-prompt");
      decision = expect([{ callId: callId("options"), tool: "vibe_get_options", input: {
        cli: targetCli, ...(selection.model ? { model: selection.model } : {}),
      } }]);
    } else {
      const results = parseResults(current);
      if (!results) return failed("missing-current-results");
      observeReceipt(results);
      const group = pending.get(results[0]?.callId);
      if (!group) {
        // After a bounded wait, the host may independently deliver outstanding terminal results.
        const ids = new Set(results.map(result => result?.taskId));
        if (ids.size !== results.length || results.some(result =>
          !awaitingResults.has(result?.taskId) || result.cli !== targetCli)) return failed("unexpected-tool-result");
        for (const result of results) awaitingResults.delete(result.taskId);
        return terminal(results);
      }
      for (const id of group.keys()) pending.delete(id);
      const resultIds = new Set(results.map(result => result?.callId));
      if (results.length !== resultIds.size
        || results.some(result => !group.has(result?.callId) || group.get(result.callId).tool !== result.tool)) {
        return failed("unexpected-tool-result");
      }
      const error = results.find(result => result.error);
      if (error) return failed(/^[A-Z][A-Z_]{1,79}$/u.test(error.error.code) ? error.error.code : "tool-rejected");
      if (results.length !== group.size) return failed("missing-current-results");
      const tool = results[0].tool;
      if (tool === "vibe_get_options") {
        const { result } = results[0];
        if (result?.cli !== targetCli || group.get(results[0].callId).input.model !== selection.model) {
          return failed("options-target-mismatch");
        }
        if (result.error) return failed("INVALID_OPTION");
        if (result.availability === "unavailable") return failed("TARGET_UNAVAILABLE");
        if (typeof result.revision !== "string" || !result.revision.trim() || result.revision.length > 512) {
          return failed("missing-current-revision");
        }
        decision = { ...expect(Array.from({ length: taskCount }, (_, index) => ({
          callId: callId("run", index + 1), tool: "vibe_run", input: {
            cli: targetCli, revision: result.revision, ...selection, prompt: dshTaskPrompt(index + 1, targetCli),
          },
        }))), hasRevision: true };
      } else if (tool === "vibe_run") {
        const ids = results.map(result => result.result?.taskId);
        if (!ids.every(taskIdValid) || new Set(ids).size !== ids.length
          || results.some(result => result.result.status !== "queued")) return failed("missing-current-task");
        decision = { ...expect(ids.map((taskId, index) => ({
          // One bounded wait for this batch. The host drains pending results after the final answer.
          callId: callId("wait", index + 1), tool: "vibe_wait", input: { taskId, timeoutMs: index === 0 ? 30000 : 0 },
        }))), hasTask: true };
      } else {
        const bound = results.every(({ callId, result }) => result?.taskId === group.get(callId).input.taskId
          && result.cli === targetCli);
        if (!bound) return failed("wait-task-mismatch");
        const values = results.map(reply => reply.result);
        for (const result of values) {
          if (["queued", "running", "stopping", "waiting_user"].includes(result.status)) awaitingResults.add(result.taskId);
        }
        decision = terminal(values);
      }
    }
    return { ...decision, challenge, autoGrant };
  };
}

const fixtureApiKey = "fixture-only";

function jsonResponse(status, reason) {
  return { status, contentType: "application/json", body: JSON.stringify({ error: {
    type: "vibe_smoke_fixture", message: reason,
  } }) };
}

// Shared Chat Completions transport for the DSH and OpenCode fixtures.
function createChatCompletionsLoopback(respond, { apiKey } = {}) {
  const maxBytes = 1024 * 1024;
  const counts = { total: 0, accepted: 0, rejected: 0 };
  let firstHttpFailure;
  function recordHttpFailure(sequence, status, reason) {
    counts.rejected++;
    firstHttpFailure ??= { sequence, status, reason, at: Date.now() };
  }
  const server = http.createServer({ requestTimeout: 10000, connectionsCheckingInterval: 1000 }, (request, response) => {
    const sequence = ++counts.total;
    function send({ status, contentType, body }, reason) {
      if (status >= 400) recordHttpFailure(sequence, status, reason);
      else counts.accepted++;
      response.writeHead(status, { "content-type": contentType, "cache-control": "no-cache" }).end(body);
    }
    const reject = (status, reason) => send(jsonResponse(status, reason), reason);
    if (request.method !== "POST" || request.url?.split("?")[0] !== "/v1/chat/completions") {
      reject(404, "unexpected-route");
      return;
    }
    if (apiKey && request.headers.authorization !== `Bearer ${apiKey}`) {
      reject(401, "fixture-auth-mismatch");
      return;
    }
    const chunks = [];
    let bytes = 0;
    request.setTimeout(8000, () => {
      if (response.writableEnded) return;
      response.setHeader("connection", "close");
      reject(408, "request-body-timeout");
    });
    request.on("data", chunk => {
      if (response.writableEnded) return;
      bytes += chunk.length;
      if (bytes > maxBytes) {
        chunks.length = 0;
        response.setHeader("connection", "close");
        reject(413, "request-too-large");
      } else chunks.push(chunk);
    });
    let abandoned = false;
    const markAborted = () => {
      if (response.writableEnded || abandoned) return;
      abandoned = true;
      recordHttpFailure(sequence, null, "request-aborted");
    };
    request.once("aborted", markAborted);
    request.once("error", markAborted);
    request.on("end", async () => {
      if (response.writableEnded) return;
      let payload;
      try { payload = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { reject(400, "invalid-request-json"); return; }
      if (!payload || !Array.isArray(payload.messages)) {
        reject(422, "invalid-model-request");
        return;
      }
      if (apiKey && firstHttpFailure) {
        reject(422, "fixture-stopped");
        return;
      }
      try {
        const reply = await respond(payload, { request, response });
        if (response.destroyed || response.writableEnded) return;
        send(reply, reply.reason || (reply.status === 422 ? "responder-rejected" : undefined));
      } catch {
        reject(422, "responder-error");
      }
    });
  });
  if (apiKey) server.on("connect", (_request, socket) => {
    recordHttpFailure(++counts.total, 403, "unexpected-proxy-connect");
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n", () => socket.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Chat Completions fixture did not bind"));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}`,
        httpSnapshot: () => structuredClone({ counts, firstHttpFailure }) });
    });
  });
}

async function createOpenCodeLoopback() {
  const responder = createOpenCodeParentResponder();
  const provider = await createChatCompletionsLoopback(responder.respond, { apiKey: fixtureApiKey });
  return { ...provider, snapshot: () => ({ ...responder.snapshot(), http: provider.httpSnapshot() }) };
}

async function createDshLoopback(taskCount, targetCli, { childOnly = false, holdChildResponses = false, panelPrompt } = {}) {
  const requests = [];
  const piReceipts = [];
  const completedDshReceipts = [];
  const heldChildResponses = [];
  const replyTo = createDshReply(taskCount, targetCli, results => {
    if (!["pi", "dsh"].includes(targetCli)) return;
    for (const entry of results) {
      const value = entry?.tool === "vibe_wait" ? entry.result : entry;
      if (targetCli === "dsh" && value?.cli === "dsh" && value.status === "completed") {
        completedDshReceipts.push({ taskId: value.taskId, sessionId: value.sessionId, childTabId: value.childTabId,
          summary: smokeIdentityTag(value.summary, "summary") });
      }
      if (value?.cli === "pi" && typeof value.taskId === "string"
        && ["completed", "failed", "cancelled"].includes(value.status)) {
        piReceipts.push({ taskId: value.taskId, childTabId: value.childTabId, sessionId: value.sessionId,
          status: value.status, code: value.error?.code, hasSummary: Boolean(value.summary?.trim?.()) });
      }
    }
  }, panelPrompt);
  function respond(payload, transport = {}) {
    const messages = Array.isArray(payload.messages) ? payload.messages : [];
    // DSH ACP appends a separate user-role system reminder after the current
    // user message. Skip only a whole reminder, without skipping a new user
    // message just because it has no delegation bridge.
    const userMessages = messages.filter(message => message?.role === "user").map(({ content }) => (
      typeof content === "string" ? content
        : Array.isArray(content) ? content.filter(block => block?.type === "text").map(block => block.text).join("\n") : ""
    ));
    const reminder = /^<system-reminder>(?:(?!<\/?system-reminder>)[\s\S])*<\/system-reminder>$/u;
    const latestUserText = userMessages.findLast(message => !reminder.test(message.trim())) ?? "";
    const effort = String(payload.reasoning_effort ?? payload.thinking_effort ?? "");
    const { tools, challenge, reason, childRequest = false, autoGrant = false, hasRevision = false,
      hasTask = false, childResultCount = 0, supplemental = false, terminalReceipts = [] } = replyTo(latestUserText, effort);
    if (childOnly && (!childRequest || payload.model !== "fixture-parent-model")) {
      return { ...jsonResponse(422, "dsh-child-request-mismatch"), reason: "dsh-child-request-mismatch" };
    }
    const content = childRequest
      ? "[final_answer] VIBE_CHILD_OK"
      : tools.length
        ? renderToolFrame(challenge, tools)
        : childResultCount
          ? "[final_answer] 父回合已收到子会话结果。"
          : terminalReceipts.some(receipt => receipt.status === "cancelled")
            ? `[final_answer] ${dshPanelStoppedFinal}`
            : `[final_answer] 合成父回合结束（${reason || "未收到成功的子结果"}）。`;
    const requestRecord = { model: String(payload.model || ""), effort, promptLength: latestUserText.length,
      tool: tools[0]?.tool || "final", toolCount: tools.length, toolTarget: tools[0]?.input.cli, childRequest, hasRevision, hasTask,
      hasSummary: childResultCount > 0, autoGrant, childResultCount, reason,
      clientClosed: false, responseSent: false, lateResponseAttempted: false,
      ...(panelPrompt ? { supplemental, terminalReceipts } : {}),
    };
    requests.push(requestRecord);
    const id = `dsh-loopback-${requests.length}`;
    const frames = [
      { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: String(payload.model || "fixture-parent-model"), choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
      { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: String(payload.model || "fixture-parent-model"), choices: [{ index: 0, delta: { content }, finish_reason: null }] },
      { id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: String(payload.model || "fixture-parent-model"), choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
    ];
    if (holdChildResponses && childRequest) {
      transport.response?.once("close", () => { requestRecord.clientClosed = true; });
      return new Promise(resolve => heldChildResponses.push({ request: requestRecord, resolve, released: false }))
        .then(() => {
          requestRecord.lateResponseAttempted = requestRecord.clientClosed;
          requestRecord.responseSent = !requestRecord.clientClosed;
          return frames;
        });
    }
    requestRecord.responseSent = true;
    return frames;
  }
  if (childOnly) {
    const provider = await createChatCompletionsLoopback(payload => {
      const frames = respond(payload);
      if (!Array.isArray(frames)) return frames;
      return { status: 200, contentType: "text/event-stream",
        body: frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n" };
    }, { apiKey: "vibe-loopback-fixture" });
    return { ...provider, requests, piReceipts };
  }
  let httpRequestCount = 0;
  const server = http.createServer((request, response) => {
    httpRequestCount++;
    if (request.method !== "POST" || request.url?.split("?")[0] !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    request.setEncoding("utf8").on("data", chunk => { body += chunk; });
    request.on("end", async () => {
      let payload;
      try { payload = JSON.parse(body); } catch { response.writeHead(400).end(); return; }
      let frames;
      try { frames = await respond(payload, { request, response }); }
      catch { if (!response.destroyed) response.writeHead(422).end(); return; }
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" }).flushHeaders();
      for (const frame of frames) response.write(`data: ${JSON.stringify(frame)}\n\n`);
      response.end("data: [DONE]\n\n");
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") { server.close(); reject(new Error("DSH loopback provider did not bind")); return; }
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}`, requests, piReceipts, completedDshReceipts,
        releaseHeldChildResponses() {
          for (const held of heldChildResponses) {
            if (held.released) continue;
            held.released = true;
            held.resolve();
          }
          return heldChildResponses.length;
        },
        httpRequestCount: () => httpRequestCount,
        heldChildRequestCount: () => heldChildResponses.length });
    });
  });
}

const piFixtureModel = "vibe-smoke-pi";

function createPiLoopback(sample, delayMs) {
  const requests = [];
  const server = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url?.split("?")[0] !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    let body = "";
    request.setEncoding("utf8").on("data", chunk => { body += chunk; });
    request.on("end", () => {
      let payload;
      try { payload = JSON.parse(body); } catch { response.writeHead(400).end(); return; }
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      const latest = messages.at(-1);
      const toolName = "vibe_read_file";
      const toolExposed = payload.tools?.some(tool => tool.function?.name === toolName) === true;
      const stage = latest?.role === "tool" ? "tool-result" : latest?.role === "user" ? "initial" : "unexpected";
      const toolCallId = "call_" + crypto.randomBytes(12).toString("hex");
      const expectedToolCallId = requests.find(item => item.stage === "initial")?.toolCallId;
      const sampleRead = stage === "tool-result" && Boolean(expectedToolCallId) && latest.tool_call_id === expectedToolCallId
        && JSON.stringify(latest.content ?? "").includes(sample);
      const item = { stage, model: payload.model, toolExposed, sampleRead, toolCallId,
        at: Date.now(), clientClosed: false, responseSent: false, lateResponseAttempted: false };
      requests.push(item);
      response.on("close", () => {
        if (!response.writableFinished) {
          item.clientClosed = true;
          item.clientClosedAt = Date.now();
        }
      });
      if (payload.model !== piFixtureModel || !toolExposed
        || (stage === "initial" ? requests.length !== 1 : !sampleRead || requests.length !== 2)) {
        item.rejected = true;
        response.writeHead(422).end();
        return;
      }
      const send = () => {
        if (response.destroyed || item.clientClosed) {
          item.lateResponseAttempted = true;
          item.lateResponseAttemptedAt = Date.now();
          return;
        }
        const delta = stage === "initial" ? { tool_calls: [{ index: 0, id: toolCallId, type: "function",
          function: { name: toolName, arguments: JSON.stringify({ path: piFixtureFile }) } }] }
          : { content: "[final_answer] 已完成授权范围内的样本读取。" };
        const frame = (value, finish_reason) => JSON.stringify({
          id: "pi-smoke", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: piFixtureModel,
          choices: [{ index: 0, delta: value, finish_reason }],
        });
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.write(`data: ${frame({ role: "assistant" }, null)}\n\ndata: ${frame(delta, null)}\n\n`);
        item.responseSent = true;
        response.end(`data: ${frame({}, stage === "initial" ? "tool_calls" : "stop")}\n\ndata: [DONE]\n\n`);
      };
      if (stage === "initial" && delayMs > 0) setTimeout(send, delayMs);
      else send();
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve({
      server, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, requests,
    }));
  });
}

function materializePiFixture(root, baseURL) {
  const provider = "vibe-smoke";
  const agentDir = path.join(root, "home/.pi/agent");
  const configRoot = path.join(agentDir, "__config");
  const profile = {
    id: profileIds.pi, name: "Vibe 隔离 Pi 回环档案", platform: "pi", createdAt: Date.now(), updatedAt: Date.now(),
    content: JSON.stringify({
      schemaVersion: 2,
      settings: { defaultProvider: provider, defaultModel: piFixtureModel, defaultThinkingLevel: "low" },
      models: { providers: { [provider]: { baseUrl: baseURL, api: "openai-completions", apiKey: "vibe-loopback-fixture",
        models: [{ id: piFixtureModel, reasoning: true, input: ["text"], contextWindow: 16000, maxTokens: 4096,
          compat: { supportsDeveloperRole: false, supportsReasoningEffort: false } }] } } },
    }),
  };
  writeJson(path.join(configRoot, `${profile.id}.json`), profile);
  writeJson(path.join(configRoot, "config-order.json"), { pi: [profile.id] });
  writeJson(path.join(agentDir, ".sinitek-runtime-coordination", "settings.json", "selection.json"), {
    version: 1, configId: profile.id, profileDigest: profileDigest(profile), revision: crypto.randomUUID(), ready: true,
  });
}

function materializeDshFixture(root, baseUrl) {
  const configRoot = path.join(root, "home/.dsh/__config");
  fs.mkdirSync(configRoot, { recursive: true });
  const profileContent = JSON.stringify({
    schemaVersion: 1,
    provider: "sinitek-custom",
    api: "openai-completions",
    apiKeyEnv: "SINITEK_DSH_API_KEY",
    baseURL: `${baseUrl}/v1`,
    models: [{
      id: "fixture-parent-model",
      name: "fixture-parent-model",
      input: ["text"],
      reasoningEfforts: { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
      compat: { thinkingFormat: "deepseek", supportsReasoningEffort: true },
    }],
    acpModel: "fixture-parent-model",
  }, null, 2);
  const profile = { id: profileIds.dsh, name: "Vibe 隔离 DSH 回环档案", platform: "dsh", content: profileContent, configContent: profileContent, createdAt: Date.now(), updatedAt: Date.now() };
  writeJson(path.join(configRoot, `${profileIds.dsh}.json`), profile);
  writeJson(path.join(configRoot, "config-order.json"), { dsh: [profileIds.dsh] });
  writeJson(path.join(configRoot, "active-profile.json"), JSON.parse(profileContent));
  writeJson(path.join(configRoot, "active.json"), { profileId: profileIds.dsh, patchPath: path.join(configRoot, "active-patch.yaml"), activatedAt: Date.now() });
  fs.writeFileSync(path.join(configRoot, "active-patch.yaml"), [
    "- id: llm-pi-ai",
    "  config:",
    "    providers:",
      "      sinitek-custom:",
    "        apiKeyEnv: SINITEK_DSH_API_KEY",
    "        api: openai-completions",
    `        baseURL: ${JSON.stringify(baseUrl + "/v1")}`,
    "        models:",
    "          - id: fixture-parent-model",
    "            name: fixture-parent-model",
    "            input:",
    "              - text",
    "            reasoningEfforts:",
    "              low: low",
    "              medium: medium",
    "              high: high",
    "              xhigh: xhigh",
    "              max: max",
    "            compat:",
    "              thinkingFormat: deepseek",
    "              supportsReasoningEffort: true",
    "- id: acp",
    "  config:",
    "    provider: sinitek-custom",
    "    model: fixture-parent-model",
    "",
  ].join("\n"));
  return profile;
}

function materializeClaudeFixture(root, baseUrl) {
  const configRoot = path.join(root, "home/.claude/__config");
  fs.mkdirSync(configRoot, { recursive: true });
  const profile = {
    id: profileIds.claude,
    name: "Vibe 隔离 Claude 回环档案",
    platform: "claude",
    content: JSON.stringify({
      effortLevel: "high",
      language: "zh-CN",
      env: {
        ANTHROPIC_BASE_URL: baseUrl,
        ANTHROPIC_API_KEY: "vibe-loopback-fixture",
        ANTHROPIC_DEFAULT_SONNET_MODEL: "claude-sonnet-4-6",
      },
    }),
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  writeJson(path.join(configRoot, `${profileIds.claude}.json`), profile);
  writeJson(path.join(configRoot, "config-order.json"), { claude: [profileIds.claude] });
  writeJson(path.join(root, "home/.claude/settings.json"), JSON.parse(profile.content));
  return profile;
}

function validateOpenCodeScenario(scenario, target, options) {
  if (scenario !== "cross" || target !== "dsh" || options.syntheticProvider !== true
    || (options.grantMode ?? "explicit") !== "explicit" || (options.stopMode ?? "none") !== "none"
    || (options.permission ?? "read") !== "read") {
    throw new SmokeFailure("isolation-setup", "opencode-scenario-mismatch",
      "OpenCode 父端只支持合成 cross 场景，目标 DSH，显式只读，单次委派且无停止操作。");
  }
  const binary = options.openCodeBinary;
  try {
    if (typeof binary !== "string" || !path.isAbsolute(binary) || /["\r\n\u0000]/u.test(binary)
      || !fs.statSync(binary).isFile()) throw new Error();
    fs.accessSync(binary, fs.constants.X_OK);
  } catch {
    throw new SmokeFailure("isolation-setup", "opencode-binary-required",
      "OpenCode 父端需要 --opencode-binary 指定隔离准备的可执行文件绝对路径。");
  }
}

function isSmokeLoopbackUrl(baseUrl) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(baseUrl ?? "");
  return Boolean(match && Number(match[1]) <= 65535);
}

function materializeOpenCodeFixture(root, baseUrl) {
  if (!isSmokeLoopbackUrl(baseUrl)) {
    throw new SmokeFailure("isolation-setup", "opencode-loopback-required", "OpenCode 父端缺少自有的本机回环服务。");
  }
  const home = path.join(root, "home");
  const configDir = path.join(home, ".opencode");
  const configPath = path.join(configDir, "config.json");
  const id = profileIds.opencode;
  const config = {
    model: `${openCodeFixtureModels.provider}/${openCodeFixtureModels.routes.main}`,
    small_model: `${openCodeFixtureModels.provider}/${openCodeFixtureModels.routes.title}`,
    enabled_providers: [openCodeFixtureModels.provider],
    permission: { "*": "deny" },
    provider: { [openCodeFixtureModels.provider]: {
      npm: "@ai-sdk/openai-compatible", name: "Vibe local fixture",
      options: { baseURL: `${baseUrl}/v1`, apiKey: fixtureApiKey },
      models: Object.fromEntries([...new Set(Object.values(openCodeFixtureModels.routes))].map(model => [model, {
        name: `Vibe fixture ${model}`, limit: { context: 32768, output: 4096 },
      }])),
    } },
  };
  const content = JSON.stringify(config);
  writeJson(configPath, config);
  writeJson(path.join(configDir, "__config", `${id}.json`), {
    id, name: "Vibe 隔离 OpenCode 回环档案", platform: "opencode",
    content, configContent: content, openCodeSkills: [], createdAt: 1, updatedAt: 1,
  });
  writeJson(path.join(configDir, "__config", "active.json"), { profileId: id });
  writeJson(path.join(configDir, "__config", "config-order.json"), { opencode: [id] });
  // Use direct fixture requests when the supplied CLI wrapper enforces its own
  // loopback-only outbound policy. Preserve the proxy tripwire for other runs.
  const proxy = process.env.VIBE_SMOKE_OPENCODE_SEATBELT_DIRECT_LOOPBACK === "1" ? "" : baseUrl;
  const fixtures = {
    OPENCODE_CONFIG: configPath,
    OPENCODE_CONFIG_DIR: configDir,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
    XDG_DATA_HOME: path.join(home, ".local/share"),
    XDG_STATE_HOME: path.join(home, ".local/state"),
    HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy,
    http_proxy: proxy, https_proxy: proxy, all_proxy: proxy,
    NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1",
  };
  for (const flag of ["DISABLE_MODELS_FETCH", "DISABLE_AUTOUPDATE", "DISABLE_PROJECT_CONFIG", "DISABLE_DEFAULT_PLUGINS",
    "DISABLE_EXTERNAL_SKILLS", "DISABLE_LSP_DOWNLOAD", "DISABLE_CLAUDE_CODE", "DISABLE_AUTOCOMPACT", "PURE"]) {
    fixtures[`OPENCODE_${flag}`] = "1";
  }
  return fixtures;
}

function materializeSharedSelection(root, cli) {
  const profileRoot = profileRoots[cli];
  const profile = readJson(path.join(root, "home", profileRoot, "__config", `${profileIds[cli]}.json`));
  if (!profile || profile.id !== profileIds[cli]) return false;
  const targetFile = cli === "codex"
    ? path.join(root, "home", ".codex", ".sinitek-runtime-coordination", "config.toml", "selection.json")
    : cli === "dsh"
      ? path.join(root, "home", ".dsh", "__config", ".sinitek-runtime-coordination", "active-patch.yaml", "selection.json")
      : cli === "claude"
        ? path.join(root, "home", ".claude", ".sinitek-runtime-coordination", "settings.json", "selection.json")
      : null;
  if (!targetFile) return false;
  writeJson(targetFile, {
    version: 1,
    configId: profile.id,
    profileDigest: profileDigest(profile),
    revision: crypto.randomUUID(),
    ready: true,
  });
  return true;
}

function targetCliForScenario(parentCli, scenario, targetOverride) {
  if (scenario === "same") return parentCli;
  if (scenario === "cross") return targetOverride || (parentCli === "dsh" ? "codex" : "dsh");
  throw new Error(`未知烟测场景: ${scenario}`);
}

function prepareIsolation(root, scenario, parentCli, options = {}) {
  const targetCli = targetCliForScenario(parentCli, scenario, options.targetCli);
  if (parentCli === "opencode") validateOpenCodeScenario(scenario, targetCli, options);
  const workspace = path.join(root, "workspace");
  for (const relative of ["home/.sinitek_cli/workspace-settings", "home/.sinitek_cli/prompt-history",
    "home/.sinitek_cli/logs", "workspace", "user-data/User", "extensions", "tmp"]) {
    fs.mkdirSync(path.join(root, relative), { recursive: true });
  }
  if (!options.syntheticProvider && (parentCli !== "dsh" || targetCli !== "claude")) copyProfileArchives(root);
  const syntheticProfiles = new Set();
  let openCodeEnv;
  if (parentCli === "opencode") {
    if (!isSmokeLoopbackUrl(options.dshBaseUrl)) {
      throw new SmokeFailure("isolation-setup", "dsh-loopback-required", "OpenCode→DSH 缺少自有的 DSH 回环服务。");
    }
    openCodeEnv = materializeOpenCodeFixture(root, options.openCodeBaseUrl);
    syntheticProfiles.add("opencode");
  }
  if (parentCli === "dsh" || targetCli === "dsh") {
    if (!options.dshBaseUrl) throw new Error("DSH 入口缺少隔离回环服务");
    materializeDshFixture(root, options.dshBaseUrl);
    syntheticProfiles.add("dsh");
  }
  if (targetCli === "claude" || parentCli === "claude") {
    if (!options.claudeBaseUrl || !options.claudeBinary) throw new Error("Claude CLI 缺少隔离二进制或回环服务");
    materializeClaudeFixture(root, options.claudeBaseUrl);
    syntheticProfiles.add("claude");
  }
  if (targetCli === "pi" && options.syntheticProvider) {
    if (!options.piBaseUrl || !options.piBinary) throw new Error("Pi 入口缺少隔离二进制或回环服务");
    materializePiFixture(root, options.piBaseUrl);
    fs.writeFileSync(path.join(workspace, piFixtureFile), options.piSample);
    syntheticProfiles.add("pi");
  }
  const useCodexArchive = !options.syntheticProvider && (parentCli === "codex" || targetCli === "codex");
  const codexRuntimeMaterialized = useCodexArchive && materializeCodexRuntime(root);
  if (useCodexArchive) materializeSharedSelection(root, "codex");
  if (parentCli === "dsh" || targetCli === "dsh") materializeSharedSelection(root, "dsh");
  if (parentCli === "claude" || targetCli === "claude") materializeSharedSelection(root, "claude");
  const workspaceName = path.basename(workspace).replace(/[^a-zA-Z0-9-_]/g, "_").slice(0, 80);
  const workspaceHash = crypto.createHash("sha256").update(workspace).digest("hex").slice(0, 12);
  const workspaceKey = `${workspaceName}_${workspaceHash}`;
  const activeConfigIdByCli = Object.fromEntries(Object.entries(profileIds)
    .filter(([cli]) => options.syntheticProvider ? syntheticProfiles.has(cli) : cli !== "opencode"));
  const tabId = `vibe-live-${scenario}-${crypto.randomUUID().slice(0, 8)}`;
  const settingsFile = path.join(root, "home/.sinitek_cli/settings.json");
  let settings = {};
  try {
    settings = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("隔离宿主设置必须是 JSON 对象。");
  }
  writeJson(settingsFile, {
    ...settings,
    currentCli: parentCli,
    loopEnabled: true,
    loopPlusEnabled: true,
    memoryAutoExtractAfterCompact: false,
    memoryAutoExtractAfterLoopTask: false,
    humanInteractionNotifications: false,
    taskCompletionNotifications: false,
    cliEnabledByName: { ...settings.cliEnabledByName, ...Object.fromEntries(cliNames.map(cli => [cli, true])) },
  });
  writeJson(path.join(root, "home/.sinitek_cli/workspace-settings", `${workspaceKey}.json`), {
    currentCli: parentCli,
    thinkingMode: "low",
    interactiveModeByCli: { [parentCli]: "coding" },
    activeConfigIdByCli,
    conversationTabs: {
      activeTabId: tabId,
      tabs: [{ id: tabId, cli: parentCli, sessionId: null, sessionIdByCli: {}, createdAt: Date.now() }],
    },
  });
  writeJson(path.join(root, "user-data/User/settings.json"), {
    "window.title": "Vibe CLI live smoke",
    "window.confirmBeforeClose": "never",
    "workbench.startupEditor": "none",
    "security.workspace.trust.enabled": false,
    "extensions.autoCheckUpdates": false,
    "extensions.autoUpdate": false,
    "update.mode": "none",
    "telemetry.telemetryLevel": "off",
    "window.restoreWindows": "none",
    "sinitek-cli-tools.autoOpenPanel": false,
    "sinitek-cli-tools.defaultCli": parentCli,
    "sinitek-cli-tools.humanInteractionNotifications": false,
    ...Object.fromEntries(cliNames.map(cli => {
      // Other native commands have no configured synthetic endpoint in this entry.
      // Keep them in the directory without letting them discover local defaults.
      const command = options.syntheticProvider && !syntheticProfiles.has(cli)
        ? JSON.stringify(path.join(root, "unconfigured-cli", cli))
        : cli === "opencode" && openCodeEnv ? JSON.stringify(options.openCodeBinary)
          : cli === "dsh" && options.syntheticProvider && process.env.VIBE_DSH_BINARY
          ? process.env.VIBE_DSH_BINARY
          : cli === "claude" ? options.claudeBinary || "claude" : cli === "pi" && options.piBinary
          ? JSON.stringify(options.piBinary) : cli === "kimi-code" ? "kimi" : cli;
      return [`sinitek-cli-tools.commands.${cli}`, command];
    })),
  });
  return { workspace, workspaceKey, tabId, codexRuntimeMaterialized, openCodeEnv };
}

function locatePersistedParentSession(root, workspaceKey, parentCli, tabId, userMessageId) {
  if (![workspaceKey, parentCli, tabId, userMessageId].every(value => typeof value === "string" && value.length > 0)) {
    return { ok: false, reason: "parent-binding-incomplete" };
  }
  const homeStore = path.join(root, "home/.sinitek_cli");
  let workspaceSettings;
  let sessionIndex;
  try {
    workspaceSettings = JSON.parse(fs.readFileSync(path.join(homeStore, "workspace-settings", `${workspaceKey}.json`), "utf8"));
    sessionIndex = JSON.parse(fs.readFileSync(path.join(homeStore, "sessions", `${workspaceKey}.json`), "utf8"));
  } catch {
    return { ok: false, reason: "parent-session-index-unreadable" };
  }
  const tabs = workspaceSettings?.conversationTabs?.tabs;
  const parentTabs = Array.isArray(tabs) ? tabs.filter(tab => tab?.id === tabId && tab?.cli === parentCli) : [];
  if (parentTabs.length !== 1) return { ok: false, reason: "parent-tab-binding-not-unique" };
  const tab = parentTabs[0];
  const mappedSessionId = tab.sessionIdByCli?.[parentCli] || tab.sessionId;
  if (typeof mappedSessionId !== "string" || !mappedSessionId.trim()) {
    return { ok: false, reason: "parent-tab-session-missing" };
  }
  const bucket = sessionIndex?.[parentCli];
  const indexedSessions = Array.isArray(bucket?.sessions) ? bucket.sessions : [];
  const indexed = indexedSessions.filter(session => session?.id === mappedSessionId);
  if (indexed.length !== 1) return { ok: false, reason: "parent-session-index-mismatch" };
  let messageStore;
  try {
    messageStore = JSON.parse(fs.readFileSync(path.join(homeStore, "messages", workspaceKey, parentCli, `${mappedSessionId}.json`), "utf8"));
  } catch {
    return { ok: false, reason: "parent-message-file-unreadable" };
  }
  const messages = Array.isArray(messageStore?.messages) ? messageStore.messages : [];
  const matches = messages.filter(message => message?.id === userMessageId && message?.role === "user");
  if (matches.length !== 1) return { ok: false, reason: matches.length ? "parent-message-not-unique" : "parent-message-not-found" };
  return { ok: true, sessionId: mappedSessionId, messageCount: matches.length };
}

function sessionIndexSnapshot(root, workspaceKey, cli) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(root, "home/.sinitek_cli/sessions", `${workspaceKey}.json`), "utf8"));
    const bucket = saved?.[cli];
    if (!bucket || !Array.isArray(bucket.sessions)) return { ok: false, sessionIds: [] };
    const sessionIds = bucket.sessions.map(session => session?.id).filter(id => typeof id === "string" && id.length > 0);
    return { ok: sessionIds.length === bucket.sessions.length && new Set(sessionIds).size === sessionIds.length, sessionIds };
  } catch {
    return { ok: false, sessionIds: [] };
  }
}

// Runs inside the isolated host. Observe existing runner callbacks and the
// native process handle without adding RPC calls or retaining prompt content.
function observePiRunner(Pi, context, record) {
  const owners = new WeakMap();
  const start = Pi.prototype.start;
  const prompt = Pi.prototype.prompt;
  Pi.prototype.start = function (...args) {
    const childTabId = context.getStore();
    if (!childTabId || !this.options.vibeReadOnlyWorkspaceRoot || owners.has(this)) return start.apply(this, args);
    const owner = { childTabId, runnerId: require("node:crypto").randomUUID() };
    owners.set(this, owner);
    const pending = start.apply(this, args);
    const child = this.child;
    if (child?.pid) {
      record("piNative", { ...owner, phase: "spawn" });
      child.once("close", (exitCode, signal) => record("piNative", { ...owner, phase: "close", exitCode, signal }));
    }
    this.onEvent(event => {
      const { type, toolName, toolCallId, isError, aborted } = event;
      if (["agent_start", "agent_settled", "tool_execution_start", "tool_execution_end"].includes(type)) {
        record("piNative", { ...owner, phase: type, toolName, toolCallId, isError, aborted });
      }
    });
    return pending.then(state => {
      owner.sessionId = state.sessionId;
      record("piNative", { ...owner, phase: "session", fresh: !this.options.sessionPath && !this.options.args.includes("--fork") });
      return state;
    });
  };
  Pi.prototype.prompt = function (message, listener) {
    const owner = owners.get(this);
    if (!owner) return prompt.call(this, message, listener);
    return prompt.call(this, message, event => {
      const { method, phase, correlationId, disposition, result, stopReason, errorKind } = event;
      record("piNative", { ...owner, phase, method, correlationId, disposition, result, stopReason, errorKind });
      return listener?.(event);
    });
  };
}

function observePanelControls(hostModule, record) {
  const create = hostModule.createVibeDelegationHost;
  hostModule.createVibeDelegationHost = function (deps) {
    const host = create.call(this, {
      ...deps,
      async openTab(tabId) {
        record("panelOpenTab", { tabId, phase: "called" });
        const result = await deps.openTab(tabId);
        record("panelOpenTab", { tabId, phase: "returned" });
        return result;
      },
      send(message) {
        if (message.type === "vibeDelegationControlResult" && message.action === "close") {
          const { tabId, turnId, taskId, requestId, result, error } = message;
          record("panelCloseResult", { tabId, turnId, taskId, requestId, ok: result?.ok === true,
            status: result?.status, resultMatchesTask: result?.taskId === taskId, failed: Boolean(error),
            code: error?.code ?? result?.code });
        }
        if (message.type === "vibeDelegationState") {
          const { tabId, turnId, revoked, recovery } = message;
          for (const task of message.tasks) {
            const { taskId, childTabId, sessionId, status, availableControls, tabClosed } = task;
            record("panelTaskState", { tabId, turnId, taskId, childTabId, sessionId, status, availableControls, tabClosed, revoked, recovery });
          }
        }
        deps.send(message);
      },
    });
    const handle = host.handleMessage;
    host.handleMessage = function (message) {
      if (message?.type === "vibeDelegationOpenTask" || message?.type === "vibeDelegationControl") {
        const { type, tabId, turnId, taskId, action, requestId } = message;
        const open = type === "vibeDelegationOpenTask";
        record(open ? "panelOpenMessage" : "panelControlMessage", { tabId, turnId, taskId, ...(open ? {} : { action, requestId }) });
      }
      return handle.call(this, message);
    };
    return host;
  };
}

function observeOpenCodeManagedRequests(commandRunner, transport, workspace, record) {
  // Match the native message POST to a server started for this workspace.
  // Keep the capability and native IDs in memory. Persist only ordinals.
  const servers = new Map();
  const sessions = new Map();
  const messages = new Map();
  let sequence = 0;
  const start = commandRunner.startOpenCodeServer;
  commandRunner.startOpenCodeServer = function (port, handlers, options) {
    const handle = start.call(this, port, handlers, options);
    const { OPENCODE_SERVER_USERNAME: user, OPENCODE_SERVER_PASSWORD: password } = options?.envOverrides ?? {};
    if (handle?.pid && options?.cwd === workspace && user && password) {
      const owner = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
      servers.set(port, owner);
      const release = () => { if (servers.get(port) === owner) servers.delete(port); };
      void handle.lifecycle?.then(release, release);
    }
    return handle;
  };
  const request = transport.request;
  transport.request = function (url, options, ...args) {
    const req = request.call(this, url, options, ...args);
    const owner = url instanceof URL && url.origin === `http://127.0.0.1:${url.port}` && servers.get(Number(url.port));
    const route = owner && options?.method === "POST" && url.searchParams.get("directory") === workspace
      && /^\/session\/(ses_[A-Za-z0-9]+)\/message$/u.exec(url.pathname);
    if (!route) return req;

    const end = req.end;
    req.end = function (data, ...rest) {
      const id = ++sequence;
      let payload;
      try { payload = JSON.parse(data); } catch { /* Missing JSON remains a failed observation. */ }
      const { messageID, parts } = payload ?? {};
      if (!sessions.has(route[1])) sessions.set(route[1], sessions.size + 1);
      if (typeof messageID === "string" && /^msg_[A-Za-z0-9]+$/u.test(messageID) && !messages.has(messageID)) {
        messages.set(messageID, messages.size + 1);
      }
      record("openCodeManagedSend", {
        id, session: sessions.get(route[1]), message: messages.get(messageID) ?? null,
        authenticated: options.headers?.Authorization === owner,
        hasPrompt: Array.isArray(parts) && parts.length === 1 && parts[0]?.type === "text"
          && typeof parts[0].text === "string" && Boolean(parts[0].text.trim()),
      });
      req.once("response", response => record("openCodeManagedResult", { id, status: response.statusCode }));
      return end.call(this, data, ...rest);
    };
    return req;
  };
}

function useSmokeNodeForReadOnlyDshMcp(mcp, node, hostExecutable, script, workspace) {
  const build = mcp.buildDshDelegationMcpServer;
  mcp.buildDshDelegationMcpServer = function (directory) {
    const server = build.call(this, directory);
    if (server.command !== hostExecutable || server.name !== "vibe_readonly_files"
      || server.args?.length !== 3 || server.args[0] !== script
      || server.args[1] !== "--sinitek-vibe-readonly-mcp" || server.args[2] !== workspace
      || !Array.isArray(server.env) || server.env.length !== 0) {
      throw new Error("isolated DSH read-only MCP launch mismatch");
    }
    return { ...server, command: node };
  };
}

function hostSource(root, product, piSynthetic, panelControls) {
  return `"use strict";
const fs=require("node:fs"),path=require("node:path"),os=require("node:os"),cp=require("node:child_process"),vscode=require("vscode");
const root=${JSON.stringify(root)},product=${JSON.stringify(product)};
const openCodeBinary=process.env.VIBE_SMOKE_OPENCODE;
const redactProcessArgs=Boolean(openCodeBinary);
 const sanitize=(value,key="")=>{if(value===null||value===undefined)return value;if(typeof value==="string"){if(/token|key|secret|password|auth|credential/i.test(key))return "<redacted>";return value.replace(/sk-[A-Za-z0-9._-]+/g,"<redacted>").replace(/Bearer\\s+[A-Za-z0-9._-]+/gi,"Bearer <redacted>").replace(/\\/Users\\/[^\\s"']+/g,"<path>").slice(0,400);}if(Array.isArray(value))return value.slice(0,20).map(item=>sanitize(item,key));if(typeof value==="object")return Object.fromEntries(Object.entries(value).slice(0,40).map(([name,item])=>[name,sanitize(item,name)]));return value;};
 const redactText=value=>String(value??"").replace(/sk-[A-Za-z0-9._-]+/g,"<redacted>").replace(/Bearer\\s+[A-Za-z0-9._-]+/gi,"Bearer <redacted>").replace(/\\/Users\\/[^\\s"']+/g,"<path>").slice(0,400);
 const record=(kind,value={})=>fs.appendFileSync(path.join(root,"host-events.jsonl"),JSON.stringify(sanitize({kind,at:Date.now(),...value}))+"\\n");
 for(const name of ["spawn","execFile","execFileSync"]){const prior=cp[name];if(typeof prior!=="function")continue;cp[name]=function(file,args,...rest){let nextArgs=Array.isArray(args)?args.slice():args;if((name==="spawn"||name==="execFile")&&Array.isArray(nextArgs)&&/codex(?:\\.exe)?$/i.test(path.basename(String(file)))&&nextArgs.includes("app-server")&&!nextArgs.includes("plugins")){nextArgs.push("--disable","plugins");}const result=prior.call(this,file,nextArgs,...rest);if(name==="spawn"&&openCodeBinary&&String(file)===openCodeBinary&&nextArgs?.includes("run")&&result?.pid){record("openCodeNativeRun",{resumed:nextArgs.includes("--session")||nextArgs.includes("-s")});}if(name==="spawn"&&path.basename(String(file)).toLowerCase()==="claude"){record("nativeCliProcess",{cli:"claude",phase:"spawn",pid:Number(result?.pid)||null});if(result?.once)result.once("exit",(code,signal)=>record("nativeCliProcess",{cli:"claude",phase:"exit",pid:Number(result.pid)||null,code:code===null?null:code,signal:String(signal||"")}));}else if((name==="spawn"||name==="execFile")&&Array.isArray(nextArgs)&&nextArgs.includes("app-server")){record("process",{api:name,file:String(file),args:redactProcessArgs?[]:nextArgs.map(String),pid:Number(result?.pid)||null});if(result?.once){result.once("exit",(code,signal)=>record("processExit",{api:name,pid:Number(result.pid)||null,code:code===null?null:code,signal:String(signal||"")}));result.once("error",error=>record("processError",{api:name,pid:Number(result.pid)||null,error:redactText(error?.message||error)}));}}else{record("process",{api:name,file:String(file),args:!redactProcessArgs&&Array.isArray(nextArgs)?nextArgs.map(String):[]});}return result;};}
exports.run=async()=>{
 if(os.homedir()!==path.join(root,"home"))throw Error("HOME isolation failed");
 if(openCodeBinary){
  const workspace=fs.realpathSync(path.join(root,"workspace"));
  (${observeOpenCodeManagedRequests.toString()})(require(path.join(product,"dist/cli/commandRunner")),require("node:http"),workspace,record);
  if(process.env.VIBE_SMOKE_DSH_MCP_NODE){
   const script=require.resolve(path.join(product,"dist/interactive/dshDelegationFiles.js"));
   (${useSmokeNodeForReadOnlyDshMcp.toString()})(require(script),process.env.VIBE_SMOKE_DSH_MCP_NODE,process.execPath,script,workspace);
  }
 }
 const Runner=require(path.join(product,"dist/interactive/codexRunnerCore")).CodexInteractiveRunner;
 const Pool=require(path.join(product,"dist/interactive/codexAppServerPoolCore"));
 const DelegationRuntime=require(path.join(product,"dist/vibeDelegationRuntime")).VibeDelegationRuntime;
 if(${JSON.stringify(panelControls)}) {
  (${observePanelControls.toString()})(require(path.join(product,"dist/extensionHost/vibeDelegationHost")),record);
 }
 const piContext=new (require("node:async_hooks").AsyncLocalStorage)();
 if(${JSON.stringify(piSynthetic)}) {
  const Pi=require(path.join(product,"dist/interactive/piRunner")).PiInteractiveRunner;
  (${observePiRunner.toString()})(Pi,piContext,record);
  const snapshot=DelegationRuntime.prototype.snapshot;
  DelegationRuntime.prototype.snapshot=function(owner){
   const state=snapshot.call(this,owner);
   const {tabId,turnId,userMessageId,sequence}=state;
   const grant=state.grant||state.proposal?.grant;
   const base={tabId,turnId,userMessageId,sequence,permission:grant?.permission,maxCalls:grant?.maxCalls,targets:grant?.targets};
   for(const task of state.tasks.filter(task=>task.cli==="pi")) {
    const {taskId,childTabId,sessionId,status,effective,startedAt}=task;
    record("piTask",{...base,taskId,childTabId,sessionId,status,effective,startedAt,code:task.error?.code});
   }
   if(state.error?.code==="NOT_AUTHORIZED")for(const call of state.proposal?.tasks||[])if(call.cli==="pi")
    record("piRejection",{...base,callId:call.callId,code:state.error.code});
   for(const call of state.rejectedCalls||[])if(call.cli==="pi")record("piRejection",{...base,callId:call.callId,code:call.error?.code});
   return state;
  };
 }
 const originalRunStreamed=Runner.prototype.runStreamed;
 const originalHandleNotification=Runner.prototype.handleNotification;
 const originalRequestInternal=Pool.CodexAppServerConnection.prototype.requestInternal;
 const originalDelegationProcess=DelegationRuntime.prototype.process;
 const Dsh=require(path.join(product,"dist/interactive/dshRunner")).DshInteractiveRunner;
 const Claude=require(path.join(product,"dist/interactive/claudeRunner")).ClaudeInteractiveRunner;
 const Grok=require(path.join(product,"dist/interactive/grokRunner")).GrokInteractiveRunner;
 const dshOriginalStart=Dsh.prototype.start;
 const dshOriginalPrompt=Dsh.prototype.prompt;
 const dshOriginalRequest=Dsh.prototype.request;
 const dshOriginalWrite=Dsh.prototype.write;
 const dshStates=new WeakMap();
 const claudeStates=new WeakMap();
 const grokStates=new WeakMap();
 const identityDiag={sequence:0,children:new Map()};
 const identityState=value=>value===undefined?"missing":value===null?"null":typeof value!=="string"?"non-string":value.length===0?"empty":"present";
 const identityEqual=(left,right)=>typeof left==="string"&&left.length>0&&left===right;
 const identityRecord=value=>{const next={sequence:++identityDiag.sequence,at:Date.now(),...value};fs.appendFileSync(path.join(root,"identity-trace.jsonl"),JSON.stringify(next)+"\\n");return next.sequence;};
 const currentChildTab=child=>{try{return child?.deps?.getTab(child.tabId);}catch{return undefined;}};
 const currentClaudeChild=runner=>{const candidates=[...identityDiag.children.values()].filter(child=>child.cli==="claude"&&currentChildTab(child)===child.tab);return candidates.length===1?candidates[0]:null;};
 const claudeState=runner=>{let state=claudeStates.get(runner);if(!state){const options=runner.options||{};state={ownerId:"claude-"+Math.random().toString(36).slice(2,10),role:options.vibeChild?"child":"parent",model:String(options.model||runner.getConfiguredModel?.()||""),thinkingMode:String(options.thinkingMode||runner.getConfiguredThinkingMode?.()||""),sessionId:String(runner.getSessionId?.()||"")};claudeStates.set(runner,state);}return state;};
 const claudeBase=(runner,method)=>{const state=claudeState(runner);return {role:state.role,runnerClass:state.role,runnerCli:"claude",ownerId:state.ownerId,method:String(method||""),sessionId:String(runner.getSessionId?.()||state.sessionId||""),model:String(runner.getConfiguredModel?.()||state.model),thinkingMode:String(runner.getConfiguredThinkingMode?.()||state.thinkingMode)};};
 const claudeOriginalRunStreamed=Claude.prototype.runStreamed;
 const claudeOriginalPrepare=Claude.prototype.prepareVibeChildSession;
 Claude.prototype.prepareVibeChildSession=async function(){const base=claudeBase(this,"prepareVibeChildSession");record("runner",{...base,phase:"prepare-start"});try{const result=await claudeOriginalPrepare.call(this);record("runner",{...base,phase:"session-start",sessionId:String(result?.sessionId||""),nativeSessionId:String(result?.sessionId||""),model:String(result?.model||base.model),thinkingMode:String(result?.thinkingMode||base.thinkingMode)});return result;}catch(error){record("runner",{...base,phase:"error",error:redactText(error?.message||error)});throw error;}};
 Claude.prototype.runStreamed=async function(prompt,handlers){const base=claudeBase(this,"runStreamed");record("runner",{...base,phase:"start",promptLength:String(prompt||"").length});const wrapped={...handlers,onPromptSent:()=>{record("turnStarted",{...claudeBase(this,"runStreamed"),promptLength:String(prompt||"").length});return handlers.onPromptSent?.();},onSessionId:sessionId=>{record("runner",{...claudeBase(this,"runStreamed"),phase:"session-bound",sessionId:String(sessionId||"")});const child=currentClaudeChild(this);const tab=currentChildTab(child);const before=tab?.sessionId;const enterSequence=identityRecord({phase:"session-callback-enter",childCli:"claude",incomingSessionIdState:identityState(sessionId),tabSessionIdBeforeState:identityState(before),registeredStrict:Boolean(child&&tab===child.tab)});if(child){child.callbackCount=(child.callbackCount||0)+1;child.lastIncomingSessionId=sessionId;}let result;try{result=handlers.onSessionId?.(sessionId);}catch(error){if(child)child.lastSessionCallbackSequence=identityRecord({phase:"session-callback-throw",callbackThrew:true,incomingSessionIdState:identityState(sessionId),tabSessionIdBeforeState:identityState(before),tabSessionIdAfterState:identityState(currentChildTab(child)?.sessionId),registeredStrict:Boolean(currentChildTab(child)===child.tab),callbackCount:child.callbackCount||0,callbackEnteredAt:enterSequence});throw error;}const after=currentChildTab(child)?.sessionId;const accepted=Boolean(child&&identityEqual(after,sessionId));if(child)child.lastSessionCallbackSequence=identityRecord({phase:"session-callback-return",callbackAcceptedByTab:accepted,incomingSessionIdState:identityState(sessionId),tabSessionIdBeforeState:identityState(before),tabSessionIdAfterState:identityState(after),registeredStrict:Boolean(currentChildTab(child)===child.tab),callbackCount:child.callbackCount||0,callbackEnteredAt:enterSequence});return result;},onAssistantDelta:chunk=>{const text=String(chunk||"");record("assistantDelta",{...claudeBase(this,"runStreamed"),length:text.length,containsVibeRun:/vibe_run/.test(text),containsVibeGetOptions:/vibe_get_options/.test(text),containsChildOk:/VIBE_CHILD_OK/.test(text)});return handlers.onAssistantDelta?.(chunk);},onEvent:event=>{const text=jsonText(event);record("nativeNotification",{...claudeBase(this,"runStreamed"),method:String(event?.type||""),itemType:String(event?.type||""),status:String(event?.subtype||event?.stop_reason||""),containsChildOk:/VIBE_CHILD_OK/.test(text),length:text.length});return handlers.onEvent?.(event);}};try{const result=await claudeOriginalRunStreamed.call(this,prompt,wrapped);const done={...claudeBase(this,"runStreamed"),status:"end"};record("turnCompleted",done);record("runner",{...done,phase:"done"});return result;}catch(error){record("runner",{...claudeBase(this,"runStreamed"),phase:"error",error:redactText(error?.message||error)});throw error;}};
 const wrapCancel=(Class,method,base)=>{const original=Class.prototype[method];if(typeof original!=="function")return;Class.prototype[method]=function(...args){record("cancel",{...base(this),argCount:args.length});return original.apply(this,args);};};
 wrapCancel(Claude,"cancelTurn",runner=>claudeBase(runner,"cancelTurn"));
 const dshState=runner=>{let state=dshStates.get(runner);if(!state){const options=runner.options||{};const args=Array.isArray(options.agentArgs)?options.agentArgs.map(String):[];const isolatedChild=Boolean(options.delegatedReadOnlyWorkspace);state={ownerId:"dsh-"+Math.random().toString(36).slice(2,10),role:isolatedChild?"child":"pending",args,model:String(options.model||""),thinkingMode:String(options.thinkingMode||"")};dshStates.set(runner,state);}return state;};
 const dshBase=(runner,method)=>{const state=dshState(runner);return {role:state.role,runnerClass:state.role,runnerCli:"dsh",ownerId:state.ownerId,method:String(method||""),sessionId:String(runner.getSessionInfo?.()?.acpSessionId||"")};};
 const grokState=runner=>{let state=grokStates.get(runner);if(!state){state={ownerId:"grok-"+Math.random().toString(36).slice(2,10),role:"parent",model:String(runner.options?.model||""),thinkingMode:String(runner.options?.thinkingMode||"")};grokStates.set(runner,state);}return state;};
 const grokBase=(runner,method)=>{const state=grokState(runner);return {role:state.role,runnerClass:state.role,runnerCli:"grok",ownerId:state.ownerId,method:String(method||""),sessionId:String(runner.sessionId||"")};};
 const grokContainsDelegation=value=>/VIBE_DELEGATION|vibe_run|vibe_get_options/u.test(jsonText(value));
 const grokContainsVibeRun=value=>/vibe_run/u.test(jsonText(value));
 const grokContainsVibeGetOptions=value=>/vibe_get_options/u.test(jsonText(value));
 const grokOriginalStart=Grok.prototype.start;
 const grokOriginalPrompt=Grok.prototype.prompt;
 const grokOriginalRequest=Grok.prototype.request;
 Grok.prototype.start=async function(options){const state=grokState(this);const base={role:state.role,runnerClass:state.role,runnerCli:"grok",ownerId:state.ownerId,phase:"start",model:state.model,thinkingMode:state.thinkingMode};record("runner",base);try{const result=await grokOriginalStart.call(this,options);record("runner",{...base,phase:"session-start",sessionId:String(result?.acpSessionId||""),nativeSessionId:String(result?.acpSessionId||""),resumed:Boolean(result?.resumed)});return result;}catch(error){record("runner",{...base,phase:"error",error:redactText(error?.message||error)});throw error;}};
 Grok.prototype.request=function(method,params){const base={...grokBase(this,method),promptLength:method==="session/prompt"?String(params?.prompt||params?.content||"").length:0,containsDelegationFrame:grokContainsDelegation(params),containsVibeRun:grokContainsVibeRun(params),containsVibeGetOptions:grokContainsVibeGetOptions(params)};record("rpcRequest",base);record("rpcSent",base);if(method==="session/prompt"&&base.containsDelegationFrame)record("turnStarted",base);return Promise.resolve(grokOriginalRequest.call(this,method,params)).then(value=>{const result=value&&typeof value==="object"?{sessionId:String(value.sessionId||value.session?.id||""),model:String(value.model||""),reasoningEffort:String(value.reasoningEffort||""),stopReason:String(value.stopReason||"")}:{};record("rpcResponse",{...base,ok:true,response:result});return value;},error=>{record("rpcResponse",{...base,ok:false,error:redactText(error?.message||error)});throw error;});};
 Grok.prototype.prompt=async function(text,handlers={}){const state=grokState(this);const base=()=>({...grokBase(this,"session/prompt"),threadId:String(this.sessionId||""),model:state.model,thinkingMode:state.thinkingMode});const promptContainsDelegation=grokContainsDelegation(text);record("runner",{...base(),phase:"prompt-start",promptLength:String(text||"").length,containsDelegationFrame:promptContainsDelegation,containsVibeRun:grokContainsVibeRun(text),containsVibeGetOptions:grokContainsVibeGetOptions(text)});const wrapped={...handlers,onAssistantDelta:chunk=>{const value=base();record("assistantDelta",{...value,length:String(chunk||"").length,containsDelegationFrame:grokContainsDelegation(chunk),containsVibeRun:grokContainsVibeRun(chunk),containsVibeGetOptions:grokContainsVibeGetOptions(chunk),containsChildOk:/VIBE_CHILD_OK/u.test(String(chunk||""))});return handlers.onAssistantDelta?.(chunk);},onEvent:event=>{const value=base();record("nativeNotification",{...value,itemType:String(event?.method||""),containsDelegationFrame:grokContainsDelegation(event),containsVibeRun:grokContainsVibeRun(event),containsVibeGetOptions:grokContainsVibeGetOptions(event)});return handlers.onEvent?.(event);},onComplete:meta=>{const value=base();record("turnCompleted",{...value,status:String(meta?.stopReason||"")});return handlers.onComplete?.(meta);}};try{const result=await grokOriginalPrompt.call(this,text,wrapped);record("runner",{...base(),phase:"done",status:String(result?.stopReason||"")});return result;}catch(error){record("runner",{...base(),phase:"error",error:redactText(error?.message||error)});throw error;}};
 Dsh.prototype.start=async function(options){const state=dshState(this);record("runner",{role:state.role,runnerClass:state.role,runnerCli:"dsh",ownerId:state.ownerId,phase:"start",model:state.model,thinkingMode:state.thinkingMode,interactiveMode:"coding",readOnly:false});try{const result=await dshOriginalStart.call(this,options);record("runner",{role:state.role,runnerClass:state.role,runnerCli:"dsh",ownerId:state.ownerId,phase:"session-start",sessionId:String(result?.acpSessionId||""),model:String(this.getConfigSnapshot?.()?.model||state.model),thinkingMode:String(this.getConfigSnapshot?.()?.reasoningEffort||state.thinkingMode),nativeSessionId:String(result?.acpSessionId||"")});return result;}catch(error){record("runner",{role:state.role,runnerClass:state.role,runnerCli:"dsh",ownerId:state.ownerId,phase:"error",error:redactText(error?.message||error)});throw error;}};
 Dsh.prototype.request=function(method,params){const state=dshState(this);const base={...dshBase(this,method),promptLength:method==="session/prompt"?String(params?.prompt||params?.content||"").length:0,model:String(params?.model||""),effort:String(params?.effort||params?.reasoningEffort||"")};record("rpcRequest",base);record("rpcSent",base);return Promise.resolve(dshOriginalRequest.call(this,method,params)).then(value=>{const result=value&&typeof value==="object"?{sessionId:String(value.sessionId||value.session?.id||""),model:String(value.model||value.currentValue||""),reasoningEffort:String(value.reasoningEffort||""),stopReason:String(value.stopReason||"")}:{};record("rpcResponse",{...base,ok:true,response:result});return value;},error=>{record("rpcResponse",{...base,ok:false,error:redactText(error?.message||error)});throw error;});};
 Dsh.prototype.write=function(message){const state=dshState(this);const method=String(message?.method||"");if(method==="session/cancel"||method==="session/prompt")record("rpcSent",{...dshBase(this,method),promptLength:method==="session/prompt"?String(message?.params?.prompt||message?.params?.content||"").length:0});return dshOriginalWrite.call(this,message);};
 Dsh.prototype.prompt=async function(text,handlers={},...rest){const state=dshState(this);if(state.role!=="child")state.role=String(text||"").includes("携宁 Vibe 宿主工具。")?"parent":"summary";const base=()=>({...dshBase(this,"session/prompt"),threadId:String(this.getSessionInfo?.()?.acpSessionId||""),model:String(this.getConfigSnapshot?.()?.model||state.model),thinkingMode:String(this.getConfigSnapshot?.()?.reasoningEffort||state.thinkingMode)});record("runner",{...base(),phase:"prompt-start",promptLength:String(text||"").length});const wrapped={...handlers,onPromptSent:()=>{const value=base();record("rpcSent",value);record("turnStarted",value);return handlers.onPromptSent?.();},onAssistantDelta:(chunk)=>{const value=base();record("assistantDelta",{...value,length:String(chunk||"").length,containsVibeRun:/vibe_run/.test(String(chunk||"")),containsVibeGetOptions:/vibe_get_options/.test(String(chunk||"")),containsChildOk:/VIBE_CHILD_OK/.test(String(chunk||""))});return handlers.onAssistantDelta?.(chunk);},onEvent:event=>{const params=event?.params&&typeof event.params==="object"?event.params:{};record("nativeNotification",{...base(),method:String(event?.method||""),itemType:String(params?.update?.sessionUpdate||params?.sessionUpdate||params?.type||""),status:String(params?.stopReason||params?.status||""),errorCategory:String(params?.error?.message||"").toLowerCase().includes("network")?"network":"",errorMessageLength:String(params?.error?.message||"").length});return handlers.onEvent?.(event);},onComplete:meta=>{const value=base();record("turnCompleted",{...value,status:String(meta?.stopReason||"")});return handlers.onComplete?.(meta);}};try{const result=await dshOriginalPrompt.call(this,text,wrapped,...rest);record("runner",{...base(),phase:"done",status:String(result?.stopReason||"")});return result;}catch(error){record("runner",{...base(),phase:"error",error:redactText(error?.message||error)});throw error;}};
 wrapCancel(Dsh,"cancelTurn",runner=>dshBase(runner,"cancelTurn"));
 const childExecutorModule=require(path.join(product,"dist/extensionHost/vibeDelegationChild"));
 const originalCreateChildExecutor=childExecutorModule.createVibeDelegationChildExecutor;
 childExecutorModule.createVibeDelegationChildExecutor=function(deps){
  const wrappedDeps={...deps};
  const originalOpenTab=deps.openTab;
  const originalRunPrompt=deps.runPrompt;
  wrappedDeps.openTab=function(input){
   const tab=originalOpenTab.call(this,input);
   identityDiag.children.set(String(input.tabId),{tabId:String(input.tabId),tab,cli:String(input.cli||""),deps,callbackCount:0});
   return tab;
  };
  wrappedDeps.runPrompt=async function(input,options){
   const tabId=String(options?.targetTabId||"");
   const child=identityDiag.children.get(tabId);
   if(!child||!input?.vibeChild)return originalRunPrompt.call(this,input,options);
   const originalVerify=input.vibeChild.verifyBeforeSend;
   const originalFinal=input.onVibeFinal;
   const wrappedInput={...input,
    vibeChild:{...input.vibeChild,verifyBeforeSend:async actual=>{
     child.nativeSessionId=actual?.nativeSessionId;
     child.nativeBindingSequence=identityRecord({phase:"native-binding",childCli:child.cli,nativeSessionIdState:identityState(child.nativeSessionId),tabSessionIdState:identityState(currentChildTab(child)?.sessionId),registeredStrict:currentChildTab(child)===child.tab});
     const verified=originalVerify?.call(input.vibeChild,actual);
     if(${JSON.stringify(piSynthetic)}&&child.cli==="pi"){
      await verified;
      record("piBinding",{childTabId:tabId,sessionId:actual?.nativeSessionId,tabSessionId:currentChildTab(child)?.sessionId,registered:currentChildTab(child)===child.tab,fresh:actual?.freshSession,verified:actual?.sessionVerified,model:actual?.model,thinkingMode:actual?.thinkingMode});
     }
     return verified;
    }},
    onVibeFinal:final=>{
     const current=currentChildTab(child);
     const finalSessionId=final?.sessionId;
     const tabSessionId=current?.sessionId;
     const lookupSessionId=current?.sessionIdByCli?.[child.cli];
     const finalStatus=String(final?.status||"");
     if(${JSON.stringify(piSynthetic)}&&child.cli==="pi")record("piFinal",{childTabId:tabId,sessionId:finalSessionId,tabSessionId,registered:current===child.tab,status:finalStatus});
     const failureBranch=finalStatus==="end"&&!finalSessionId?"final-session-missing":finalStatus==="end"&&!identityEqual(finalSessionId,tabSessionId)?"final-tab-session-mismatch":finalStatus==="end"&&child.nativeSessionId&&!identityEqual(finalSessionId,child.nativeSessionId)?"final-native-session-mismatch":"";
     identityRecord({phase:"terminal-final",childCli:child.cli,finalStatus,uiSessionIdState:identityState(finalSessionId),finalSessionIdState:identityState(finalSessionId),tabSessionIdState:identityState(tabSessionId),nativeSessionIdState:identityState(child.nativeSessionId),lookupSessionIdState:identityState(lookupSessionId),finalEqualsIncoming:identityEqual(finalSessionId,child.lastIncomingSessionId),uiEqualsFinal:true,finalEqualsTab:identityEqual(finalSessionId,tabSessionId),finalEqualsNative:identityEqual(finalSessionId,child.nativeSessionId),nativeEqualsTab:identityEqual(child.nativeSessionId,tabSessionId),tabEqualsLookup:identityEqual(tabSessionId,lookupSessionId),registeredStrict:current===child.tab,callbackCount:child.callbackCount||0,nativeBindingSequence:child.nativeBindingSequence,lastSessionCallbackSequence:child.lastSessionCallbackSequence,failureBranch});
     return originalFinal?.(final);
    },
   };
   if(${JSON.stringify(piSynthetic)}&&child.cli==="pi")return piContext.run(tabId,()=>originalRunPrompt.call(this,wrappedInput,options));
   return originalRunPrompt.call(this,wrappedInput,options);
  };
  return originalCreateChildExecutor.call(this,wrappedDeps);
 };
 const runnerRoles=new Map();
 const jsonText=value=>{try{return JSON.stringify(value)}catch{return String(value)}};
 DelegationRuntime.prototype.process=async function(turn,calls){
  record("delegationProcess",{tabId:String(turn?.tabId||""),turnId:String(turn?.turnId||""),calls:Array.isArray(calls)?calls.slice(0,16).map(call=>({callId:String(call?.callId||""),tool:String(call?.tool||""),input:call?.input&&typeof call.input==="object"?{cli:String(call.input.cli||""),model:call.input.model===undefined?null:String(call.input.model),thinkingMode:call.input.thinkingMode===undefined?null:String(call.input.thinkingMode),revisionPresent:typeof call.input.revision==="string",revisionLength:String(call.input.revision||"").length,promptLength:String(call.input.prompt||"").length,taskId:call.input.taskId===undefined?null:String(call.input.taskId)}:{}})):[]});
  return originalDelegationProcess.call(this,turn,calls);
 };
 const safeRequest=(requestOrParams, method="")=>{
  const request=requestOrParams?.params&&typeof requestOrParams.params==="object"?requestOrParams.params:requestOrParams;
  const text=jsonText(request);
  const params=request&&typeof request==="object"?request:{};
  const input=Array.isArray(params.input)?params.input:[];
  const joined=input.map(item=>jsonText(item)).join(" ");
  return {method:String(method||requestOrParams?.method||""),threadId:String(params.threadId||params.thread_id||""),turnId:String(params.turnId||params.turn_id||""),userMessageId:String(params.userMessageId||params.user_message_id||""),model:String(params.model||""),effort:String(params.effort||params.reasoningEffort||params.reasoning_effort||""),inputCount:input.length,promptLength:joined.length,containsVibeRun:/vibe_run/.test(joined),containsVibeGetOptions:/vibe_get_options/.test(joined),containsDelegationFrame:/VIBE_DELEGATION|vibe_run|vibe_get_options/.test(text)};
 };
 const roleForOwner=ownerId=>runnerRoles.get(String(ownerId))||"system";
 Pool.CodexAppServerConnection.prototype.requestInternal=function(ownerId,method,params,claimThreadFromResult,expectedThreadId,commit,onSent,signal){
  const role=roleForOwner(ownerId);
  const summary=safeRequest(params,method);
  const base={role,ownerId:String(ownerId||"").slice(0,120),...summary};
  record("rpcRequest",base);
  const wrappedOnSent=()=>{record("rpcSent",base);return onSent?.();};
  let result;
  try { result=originalRequestInternal.call(this,ownerId,method,params,claimThreadFromResult,expectedThreadId,commit,wrappedOnSent,signal); }
  catch(error){ record("rpcResponse",{...base,ok:false,error:redactText(error?.message||error)}); throw error; }
  return Promise.resolve(result).then(value=>{const response=value&&typeof value==="object"?{threadId:String(value.thread?.id||value.threadId||""),model:String(value.model||value.thread?.model||""),reasoningEffort:String(value.reasoningEffort||value.thread?.reasoningEffort||""),status:String(value.status||value.thread?.status?.type||"")}:{ };record("rpcResponse",{...base,ok:true,response});return value;},error=>{record("rpcResponse",{...base,ok:false,error:redactText(error?.message||error)});throw error;});
 };
 const runnerClass=options=>options?.vibeChild?"child":(options?.readOnly===true&&options?.interactiveMode==="plan")?"summary":"parent";
 const errorCategory=value=>{const text=String(value||"").toLowerCase();if(/auth|credential|token|login|unauthor/.test(text))return "auth";if(/timeout|timed out|deadline/.test(text))return "timeout";if(/rate|quota|limit/.test(text))return "rate-limit";if(/network|connect|socket|dns|proxy|tls/.test(text))return "network";if(/invalid|malformed|parameter|request/.test(text))return "invalid-request";return text?"other":"unknown";};
 Runner.prototype.handleNotification=function(message,source){const params=message?.params&&typeof message.params==="object"?message.params:{};const runnerClassName=runnerClass(this.options);const error=params.error&&typeof params.error==="object"?params.error:null;const errorText=error?.message||message?.error?.message||"";record("nativeNotification",{role:runnerClassName,runnerClass:runnerClassName,runnerCli:this.cli,ownerId:String(this.listenerId||"").slice(0,120),method:String(message?.method||""),threadId:String(params.threadId||""),turnId:String(params.turnId||""),itemType:String(params.item?.type||""),itemId:String(params.item?.id||params.itemId||""),deltaLength:String(params.delta||"").length,status:String(params.turn?.status||params.status?.type||""),errorCode:String(error?.code||params.code||message?.code||""),errorType:String(error?.type||error?.name||""),errorCategory:errorCategory(errorText),errorFieldCount:error?Object.keys(error).length:0,errorMessageLength:String(errorText).length});return originalHandleNotification.call(this,message,source);};
 Runner.prototype.runStreamed=async function(prompt,handlers,...rest){
  const role=runnerClass(this.options);
  runnerRoles.set(String(this.listenerId||""),role);
  const recordRunner=(kind,value={})=>record(kind,{role,runnerClass:role,ownerId:String(this.listenerId||"").slice(0,120),runnerCli:this.cli,threadId:String(this.options?.threadId||""),model:String(this.options?.model||""),thinkingMode:String(this.options?.thinkingMode||""),interactiveMode:String(this.options?.interactiveMode||""),readOnly:this.options?.readOnly===true,...value});
  recordRunner("runner",{phase:"start",promptLength:String(prompt||"").length});
  const wrapped={...handlers,
   onRequest:request=>{const value=safeRequest(request);recordRunner("runnerRequest",value);return handlers.onRequest?.(request)},
   onTurnStarted:id=>{recordRunner("turnStarted",{turnId:String(id||"")});return handlers.onTurnStarted?.(id)},
   onTurnCompleted:value=>{recordRunner("turnCompleted",{turnId:String(value?.turnId||""),threadId:String(value?.threadId||""),userMessageId:String(value?.userMessageId||""),status:String(value?.status||"")});return handlers.onTurnCompleted?.(value)},
   onAssistantDelta:(chunk,meta)=>{const text=String(chunk||"");recordRunner("assistantDelta",{turnId:String(meta?.turnId||""),userMessageId:String(meta?.userMessageId||""),length:text.length,containsVibeRun:/vibe_run/.test(text),containsChildOk:/VIBE_CHILD_OK/.test(text),metaType:String(meta?.type||""),assistantItemId:String(meta?.assistantItemId||"")});return handlers.onAssistantDelta?.(chunk,meta)},
   onEvent:event=>{const text=jsonText(event);recordRunner("runnerEvent",{type:String(event?.type||event?.method||""),threadId:String(event?.threadId||event?.params?.threadId||""),turnId:String(event?.turnId||event?.params?.turnId||""),userMessageId:String(event?.userMessageId||event?.params?.userMessageId||""),status:String(event?.status||event?.params?.status||""),errorCode:String(event?.code||event?.params?.code||""),containsVibeRun:/vibe_run/.test(text),containsChildOk:/VIBE_CHILD_OK/.test(text),length:text.length});return handlers.onEvent?.(event)},
  };
  try { const result=await originalRunStreamed.call(this,prompt,wrapped,...rest);recordRunner("runner",{phase:"done"});return result; }
  catch(error){recordRunner("runner",{phase:"error",error:redactText(error?.message||error)});throw error;}
 };
 const hostRunId=process.env.VIBE_SMOKE_HOST_RUN_ID||"initial";
 const extension=vscode.extensions.getExtension("sinitek.sinitek-cli-tools");
 await extension.activate();
 if(extension.extensionPath!==product)throw Error("candidate isolation failed");
 await vscode.commands.executeCommand("sinitek-cli-tools.openPanel");
 fs.writeFileSync(path.join(root,"ready-"+hostRunId+".json"),JSON.stringify({extensionPath:extension.extensionPath,vscode:vscode.version,pid:process.pid,home:os.homedir(),hostRunId}));
 const deadline=Date.now()+300000;
 while(Date.now()<deadline&&!fs.existsSync(path.join(root,"finish-"+hostRunId+".signal")))await new Promise(resolve=>setTimeout(resolve,100));
 await vscode.commands.executeCommand("workbench.action.quit");
};
`;
}

async function launch(lifecycle, root, workspace, candidateRoot = repo, extraEnv = {}, piSynthetic = false, hostRunId = crypto.randomUUID().slice(0, 10)) {
  const port = await helper.freePort();
  lifecycle.trackPort(port);
  const product = path.join(root, "candidate-extension");
  const fingerprint = helper.copyCandidateExtension(candidateRoot, product);
  fs.writeFileSync(path.join(root, "extension-test.cjs"), hostSource(root, product, piSynthetic, extraEnv.VIBE_SMOKE_PANEL_CONTROLS === "1"));
  // Keep the temporary directory under the task date root while retaining a
  // short path for macOS VS Code/AgentHost Unix sockets. The run root itself
  // is intentionally not used because its timestamped name is longer.
  fs.mkdirSync(dateRoot, { recursive: true });
  const shortTmpDir = fs.mkdtempSync(path.join(dateRoot, "t-"));
  lifecycle.trackTempDir(shortTmpDir);
  const env = Object.fromEntries(["PATH", "LANG", "SHELL", "USER"].filter(key => process.env[key]).map(key => [key, process.env[key]]));
  Object.assign(env, {
    HOME: path.join(root, "home"), USERPROFILE: path.join(root, "home"),
    CODEX_HOME: path.join(root, "home/.codex"), DSH_HOME: path.join(root, "home/.dsh"),
    PI_CODING_AGENT_DIR: path.join(root, "home/.pi/agent"), TMPDIR: shortTmpDir, ...extraEnv,
  });
  const log = fs.openSync(path.join(root, "vscode.log"), "w");
  lifecycle.trackLog(log);
  const args = ["--new-window", "--skip-welcome", "--skip-release-notes", "--disable-updates", "--disable-telemetry",
    "--disable-workspace-trust", ...smokeSecretStorageArgs(), "--log=trace", "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
    `--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1",
    `--remote-allow-origins=http://127.0.0.1:${port}`, `--user-data-dir=${path.join(root, "user-data")}`,
    `--extensions-dir=${path.join(root, "extensions")}`, `--extensionDevelopmentPath=${product}`,
    `--extensionTestsPath=${path.join(root, "extension-test.cjs")}`, workspace];
  env.VIBE_SMOKE_HOST_RUN_ID = hostRunId;
  const readyFile = path.join(root, `ready-${hostRunId}.json`);
  const finishSignalPath = path.join(root, `finish-${hostRunId}.signal`);
  try { fs.rmSync(readyFile, { force: true }); fs.rmSync(finishSignalPath, { force: true }); }
  catch { throw new SmokeFailure("extension-host-launch", "host-generation-file-cleanup-failed", "无法准备新宿主轮次标记。"); }
  lifecycle.spawnHost(executable, args, { env, cwd: workspace, stdio: ["ignore", log, log] }, { finishSignalPath });
  const waitOptions = { stage: "extension-host-readiness", assertHostAlive: lifecycle.assertHostAlive };
  await waitForSmokeCondition(() => {
    if (!fs.existsSync(readyFile)) return null;
    try {
      const ready = JSON.parse(fs.readFileSync(readyFile, "utf8"));
      return ready.hostRunId === hostRunId && ready.extensionPath === product ? ready : null;
    } catch { return null; }
  }, {
    ...waitOptions, label: "Extension Development Host readiness", timeoutMs: 90000, timeoutReason: "host-readiness-timeout",
  });
  const browser = await waitForSmokeCondition(async signal => {
    const connection = await helper.connect(port);
    if (signal.aborted) {
      connection.close();
      return null;
    }
    lifecycle.trackBrowser(connection);
    return connection;
  }, {
    ...waitOptions, label: "loopback DevTools connection", timeoutMs: 30000, timeoutReason: "devtools-timeout",
  });
  return { browser, port, fingerprint, hostRunId, readyFile, finishSignalPath };
}

async function panel(browser, port) {
  const target = await until(async () => {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
    return list.find(item => item.type === "iframe" && item.url.includes("sinitek.sinitek-cli-tools") && item.url.includes("purpose=webviewView"));
  }, "Vibe webview target", 60000);
  const session = await helper.attach(browser, target);
  return { session, evaluate: await helper.bindFrame(browser, session) };
}

async function click(browser, binding, selectorOrText, parentMessageId, taskId) {
  const point = await binding.evaluate(`(()=>{
    const selector=${JSON.stringify(selectorOrText)}, parentMessageId=${JSON.stringify(parentMessageId)};
    const taskId=${JSON.stringify(taskId)};
    const card=parentMessageId
      ? [...document.querySelectorAll(".vibe-delegation-card")].find(card=>(card.dataset?.vibeUserMessageId || card.parentElement?.dataset.messageId)===parentMessageId)
      : document;
    const scope=taskId ? card?.querySelector("[data-vibe-task-id="+CSS.escape(taskId)+"]") : card;
    const button=[...(scope?.querySelectorAll("button")||[])]
      .find(item=>item.textContent.trim()===selector);
    const control=button||scope?.querySelector(selector);
    if(!control||control.disabled||!control.getClientRects().length)throw Error("control unavailable: "+selector);
    control.scrollIntoView({block:"center"});
    const r=control.getBoundingClientRect();
    return {x:r.left+r.width/2,y:r.top+r.height/2};
  })()`);
  await browser.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point }, binding.session.sessionId);
  await browser.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point }, binding.session.sessionId);
}
async function fill(binding, selector, value) {
  await binding.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error("missing "+${JSON.stringify(selector)});e.focus();const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set;setter.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event("input",{bubbles:true}));})()`);
}
async function domSnapshot(binding, expectedTabId = null) {
  return binding.evaluate(`(()=>({
    managementHidden:document.querySelector("#vibeDelegationManage")?.hidden,
    writeScopes:[...document.querySelectorAll("[data-vibe-write-scope]")].map(e=>e.dataset.vibeWriteScope),
    parentTabSelected:document.querySelector(".conversation-tab.active[data-conversation-tab-id]:not([aria-busy=true])")
      ?.dataset.conversationTabId===${JSON.stringify(expectedTabId)},
    sendDisabled:document.querySelector("#sendPrompt")?.disabled,
    parentRunning:document.querySelector("#stopRun")?.disabled===false,
    prompt:document.querySelector("#promptInput")?.value,
    cards:[...document.querySelectorAll(".vibe-delegation-card")].map(card=>({parentMessageId:(card.dataset?.vibeUserMessageId || card.parentElement?.dataset.messageId)||null,text:card.textContent,buttons:[...card.querySelectorAll("button")].map(button=>({text:button.textContent.trim(),disabled:button.disabled})),tasks:[...card.querySelectorAll(".vibe-delegation-task")].map(task=>({text:task.textContent,status:task.querySelector(".vibe-delegation-status")?.textContent||"",nativeTaskId:task.querySelector("details[data-vibe-detail]")?.dataset.vibeDetail.match(/^task-(.+)-prompt$/)?.[1]||"",taskMarker:task.querySelector("details")?.textContent.match(/VIBE_SMOKE_TASK_[1-9][0-9]*/)?.[0]||"",buttons:[...task.querySelectorAll("button")].map(button=>({text:button.textContent.trim(),disabled:button.disabled}))}))})),
    piCards:[...document.querySelectorAll(".vibe-delegation-card")].map(card=>({
      parentMessageId:(card.dataset?.vibeUserMessageId || card.parentElement?.dataset.messageId),
      tasks:[...card.querySelectorAll(".vibe-delegation-task")].map(task=>({
        taskId:task.querySelector("details[data-vibe-detail]")?.dataset.vibeDetail.match(/^task-(.+)-prompt$/)?.[1],
        status:task.querySelector(".vibe-delegation-status")?.textContent,
        showsResult:Boolean(task.querySelector('details[data-vibe-detail$="-result"]')),
      })),
      errors:[...card.querySelectorAll(".vibe-delegation-error")].map(error=>error.textContent.match(/（([A-Z_]+)）$/)?.[1]).filter(Boolean),
    })),
    parentFinalShown:Object.keys((${countVisibleFinalReplies})(${JSON.stringify(dshParentFinal)})).length > 0,
    activeTab:document.querySelector(".conversation-tab.active[data-conversation-tab-id]")?.textContent||"",
  }))()`);
}

// Serialized for evaluation inside the Webview.
function countVisibleFinalReplies(finalText) {
  const counts = Object.create(null);
  let originalUser = null;
  for (const message of document.querySelectorAll("#messages .message.user[data-message-id], #messages .message.assistant[data-message-id]")) {
    if (message.parentElement?.closest(".message")) continue;
    const bubble = message.querySelector(":scope > .bubble");
    if (!bubble) continue;
    if (message.classList.contains("user")) {
      // Continuation prompts stay associated with the original Webview submission.
      if (bubble.textContent.trim() !== "Vibe 委派工具回传") originalUser = message.dataset.messageId;
      continue;
    }
    if (!originalUser || message.classList.contains("trace")) continue;
    const content = bubble.querySelector(":scope > .assistant-message-content");
    if (content?.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      && content.innerText.includes(finalText)) {
      counts[originalUser] = (counts[originalUser] || 0) + 1;
    }
  }
  return counts;
}

async function finalMessageCounts(binding, finalText = dshParentFinal) {
  return binding.evaluate(`(${countVisibleFinalReplies})(${JSON.stringify(finalText)})`);
}

function smokeIdentityTag(value, prefix) {
  if (typeof value !== "string" || !value) return null;
  return `${prefix}-${crypto.createHash("sha256").update(value).digest("hex").slice(0, 10)}`;
}

function coldRestartCardHasOnlyUnknownTask(cards, parentMessageId) {
  const matches = cards.filter(card => card.parentMessageId === parentMessageId);
  return matches.length === 1 && matches[0].tasks.length === 1
    && /未知|unknown/iu.test(matches[0].tasks[0].status);
}


const dshParentFinal = "父回合已收到子会话结果。";

function readCompletedDshStore(root, workspaceKey, bound) {
  const parent = locatePersistedParentSession(root, workspaceKey, "dsh", bound.tabId, bound.userMessageId);
  if (!parent.ok) return;
  const store = path.join(root, "home/.sinitek_cli");
  const load = id => readJson(path.join(store, "messages", workspaceKey, "dsh", id + ".json"))?.messages ?? [];
  const messages = load(parent.sessionId);
  const snapshot = messages.find(message => message.id === bound.userMessageId)?.vibeDelegationRecovery;
  const task = snapshot?.state?.tasks?.[0];
  const parentReplies = messages.filter(message => message.role === "assistant" && message.content?.includes(dshParentFinal));
  if (snapshot?.state?.tasks?.length !== 1 || task?.status !== "completed" || !Number.isFinite(task.finishedAt)
    || !task.summary?.includes("VIBE_CHILD_OK") || !task.sessionId || parentReplies.length !== 1) return;
  const childMessages = load(task.sessionId);
  const childPrompts = childMessages.filter(message => message.role === "user" && message.content === task.prompt);
  const childReplies = childMessages.filter(message => message.role === "assistant" && message.content?.includes("VIBE_CHILD_OK"));
  const index = sessionIndexSnapshot(root, workspaceKey, "dsh");
  const workspace = readJson(path.join(store, "workspace-settings", workspaceKey + ".json"));
  const childOwners = workspace?.conversationTabs?.tabs?.filter(tab => tab.cli === "dsh"
    && (tab.sessionIdByCli?.dsh || tab.sessionId) === task.sessionId);
  if (!index.ok || !index.sessionIds.includes(parent.sessionId) || !index.sessionIds.includes(task.sessionId)
    || childPrompts.length !== 1 || childReplies.length !== 1) return;
  return { parentId: parent.sessionId, snapshot, task, index: index.sessionIds, parentReplyId: parentReplies[0].id,
    childPromptId: childPrompts[0].id, childReplyId: childReplies[0].id, childOwners };
}

function dshCompletedCounts(root, provider) {
  const events = eventRecords(root);
  const native = events.filter(event => event.runnerCli === "dsh");
  const prompts = native.filter(event => event.kind === "runner" && event.phase === "prompt-start");
  const calls = events.flatMap(event => event.kind === "delegationProcess" ? event.calls : []);
  return {
    httpRequests: provider.httpRequestCount(),
    requests: provider.requests.length,
    parentRequests: provider.requests.filter(request => !request.childRequest && request.reason !== "missing-current-bridge").length,
    auxiliaryRequests: provider.requests.filter(request => !request.childRequest && request.reason === "missing-current-bridge").length,
    childRequests: provider.requests.filter(request => request.childRequest).length,
    parentPrompts: prompts.filter(event => event.role === "parent").length,
    childPrompts: prompts.filter(event => event.role === "child").length,
    summaryPrompts: prompts.filter(event => event.role === "summary").length,
    sessionNew: native.filter(event => event.kind === "rpcRequest" && event.method === "session/new").length,
    sessionResume: native.filter(event => event.kind === "rpcRequest" && event.method === "session/resume").length,
    sessionList: native.filter(event => event.kind === "rpcRequest" && event.method === "session/list").length,
    runCalls: calls.filter(call => call.tool === "vibe_run").length,
    waitCalls: calls.filter(call => call.tool === "vibe_wait").length,
    resultDeliveries: provider.requests.reduce((sum, request) => sum + request.childResultCount, 0),
    completedReceipts: provider.completedDshReceipts.length,
  };
}

function panelControlTask(cards, parentMessageId, taskId) {
  if (!parentMessageId || !taskId) return;
  const matches = cards.filter(card => card.parentMessageId === parentMessageId);
  const tasks = matches[0]?.tasks ?? [];
  if (matches.length === 1 && tasks.length === 1 && tasks[0].nativeTaskId === taskId) return tasks[0];
}

// Runs in the active Webview. Observe the actual button click and focus without
// changing the page's focus or generating a DOM event.
function watchPanelManagement(parentMessageId, taskId) {
  const button = document.querySelector("#vibeDelegationManage");
  if (!button || button.hidden || button.disabled || !button.getClientRects().length) return false;
  const originalCard = element => Boolean(element?.classList.contains("vibe-delegation-card")
    && (element.dataset?.vibeUserMessageId || element.parentElement?.dataset.messageId) === parentMessageId
    && Array.from(element.querySelectorAll("[data-vibe-task-id]")).some(row => row.dataset.vibeTaskId === taskId));
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  const evidence = { clicks: 0, target: null, targetClicks: 0, focusedOnClick: null, focusEntered: 0, focusLeft: 0 };
  document.addEventListener("click", event => {
    if (!event.isTrusted) return;
    evidence.clicks++;
    const hit = button.contains(event.target);
    evidence.target = hit ? "manage-button" : "other";
    if (hit) evidence.targetClicks++;
  }, options);
  button.addEventListener("click", event => {
    if (event.isTrusted) evidence.focusedOnClick = originalCard(document.activeElement);
  }, { signal: listeners.signal });
  document.addEventListener("focusin", event => {
    if (originalCard(event.target)) evidence.focusEntered++;
  }, options);
  document.addEventListener("focusout", event => {
    if (originalCard(event.target)) evidence.focusLeft++;
  }, options);
  globalThis.vibeSmokeManagement = {
    read: () => ({ ...evidence, originalCardActive: originalCard(document.activeElement) }),
    stop: () => {
      listeners.abort();
      delete globalThis.vibeSmokeManagement;
    },
  };
  return true;
}

function panelCloseReceipt(events, { tabId, turnId }, taskId) {
  const matching = events.filter(event => event.tabId === tabId && event.turnId === turnId && event.taskId === taskId);
  const requests = matching.filter(event => event.kind === "panelControlMessage" && event.action === "close");
  const results = matching.filter(event => event.kind === "panelCloseResult");
  const [request] = requests;
  const [result] = results;
  const matchesRequest = Boolean(request?.requestId && request.requestId === result?.requestId);
  const matchesTask = result?.resultMatchesTask === true;
  const ok = result?.ok === true;
  const status = result?.status ?? null;
  const code = result?.code ?? null;
  const accepted = requests.length === 1 && results.length === 1 && matchesRequest && matchesTask
    && ok && status === "accepted" && result.failed === false && code === null;
  return { requests: requests.length, results: results.length, matchesRequest, matchesTask, ok, status, code, accepted };
}

async function runDshPanelControls({ lifecycle, root, setup, report, dshProvider, panelPrompt, runOptions, browser, binding }) {
  const evidence = report.observations.panelControls = {};
  const wait = (stage, check) => waitForSmokeCondition(check, {
    stage, label: stage, timeoutMs: runOptions.observationMs ?? 30000, timeoutReason: `${stage}-timeout`,
    assertHostAlive: lifecycle.assertHostAlive,
  });
  const store = path.join(root, "home/.sinitek_cli");
  const savedTabs = () => readJson(path.join(store, "workspace-settings", `${setup.workspaceKey}.json`))?.conversationTabs;
  const sessionMessages = id => readJson(path.join(store, "messages", setup.workspaceKey, "dsh", `${id}.json`))?.messages ?? [];
  const childTabSession = tabId => {
    const tabs = savedTabs()?.tabs?.filter(tab => tab.id === tabId && tab.cli === "dsh");
    return tabs?.length === 1 ? tabs[0].sessionIdByCli?.dsh || tabs[0].sessionId : null;
  };
  const snapshot = async () => {
    const page = await domSnapshot(binding, setup.tabId);
    const tabs = await binding.evaluate(`Array.from(document.querySelectorAll(".conversation-tab[data-conversation-tab-id]"), tab => ({
      id: tab.dataset.conversationTabId, starred: /^⭐/u.test(tab.getAttribute("aria-label") || ""),
      active: tab.getAttribute("aria-selected") === "true" && tab.getAttribute("aria-busy") !== "true",
      visible: tab.getClientRects().length > 0,
    }))`);
    return { ...page, tabs };
  };
  const childRequests = () => dshProvider.requests.filter(request => request.childRequest);
  const pending = request => !request.clientClosed && !request.responseSent;
  const childPrompts = () => eventRecords(root).filter(event => event.kind === "runner" && event.runnerCli === "dsh"
    && event.role === "child" && event.phase === "prompt-start");
  const bound = await wait("panel-controls-child-bound", async () => {
    const trace = readParentTraceEvents(root);
    const parents = trace.filter(event => event.event === "vibe-delegation-parent-bound");
    const parent = parents[0]?.payload;
    const rejection = currentParentRejection(trace);
    if (rejection) throw new SmokeFailure("panel-controls-child-bound", "parent-rejected", "宿主拒绝了父轮委派。");
    if (parents.length !== 1 || parent?.tabId !== setup.tabId || parent.authorization !== "read") return;
    const parentSession = locatePersistedParentSession(root, setup.workspaceKey, "dsh", parent.tabId, parent.userMessageId);
    if (!parentSession.ok) return;
    const file = path.join(store, "messages", setup.workspaceKey, "dsh", `${parentSession.sessionId}.json`);
    const readState = () => readJson(file)?.messages?.find(message => message.id === parent.userMessageId)?.vibeDelegationRecovery?.state;
    const state = readState();
    const task = state?.tasks?.[0];
    const [native] = childPrompts();
    const [request] = childRequests();
    const childSession = childTabSession(task?.childTabId);
    const page = await snapshot();
    const card = page.cards.find(item => item.parentMessageId === parent.userMessageId);
    if (!task?.taskId || task.childTabId === parent.tabId || state?.turnId !== parent.turnId
      || state.tasks.length !== 1 || task.status !== "running"
      || !childSession || childSession === parentSession.sessionId || native?.threadId !== childSession
      || childPrompts().length !== 1 || !request || childRequests().length !== 1 || !pending(request)
      || !panelControlTask(page.cards, parent.userMessageId, task.taskId) || !/只读.*最多 1 次.*仅本轮/u.test(card.text)) return;
    return { parent, parentSession: parentSession.sessionId, task, childSession, readState, request };
  });
  const { parent, task, childSession } = bound;
  Object.assign(evidence, { explicitReadOnce: true, nativeChildInFlight: true,
    parentMessage: smokeIdentityTag(parent.userMessageId, "message"), task: smokeIdentityTag(task.taskId, "task"),
    parentTab: smokeIdentityTag(parent.tabId, "tab"), childTab: smokeIdentityTag(task.childTabId, "tab"),
    parentSession: smokeIdentityTag(bound.parentSession, "session"), childSession: smokeIdentityTag(childSession, "session") });
  const parentTask = page => page.parentTabSelected && panelControlTask(page.cards, parent.userMessageId, task.taskId);
  const assertNoControlError = (page, stage) => {
    const code = page.piCards.find(card => card.parentMessageId === parent.userMessageId)?.errors?.[0];
    if (code) throw new SmokeFailure(stage, code, `父消息的子任务操作返回 ${code}。`);
  };
  const tabSelector = id => `.conversation-tab[data-conversation-tab-id=${JSON.stringify(id)}]`;
  const clickControl = async (stage, control, taskScoped = false) => {
    try {
      await click(browser, binding, control, taskScoped ? parent.userMessageId : undefined, taskScoped ? task.taskId : undefined);
    } catch (error) {
      throw new SmokeFailure(stage, "control-click-failed", redactError(error));
    }
  };
  const childSelected = page => {
    const selected = page.tabs.some(tab => tab.id === task.childTabId && tab.active && tab.visible);
    if (selected) evidence.childDelegationDisabled = page.managementHidden === true && page.cards.length === 0;
    return selected;
  };
  await wait("panel-controls-auto-star", async () => {
    const page = await snapshot();
    const owned = page.tabs.filter(tab => tab.id === task.childTabId);
    evidence.initialTabs = { parent: page.tabs.filter(tab => tab.id === parent.tabId).length,
      child: owned.length, starred: page.tabs.filter(tab => tab.starred).length };
    return evidence.initialTabs.parent === 1 && owned.length === 1 && owned[0].visible && owned[0].starred && evidence.initialTabs.starred === 1;
  });

  const openStage = "panel-controls-open-child";
  const open = evidence.openFromOriginalCard = {};
  const openLabel = "打开子会话";
  const beforeOpen = eventRecords(root).length;
  try {
    await wait(openStage, async () => {
      const page = await snapshot();
      const buttons = parentTask(page)?.buttons.filter(button => button.text === openLabel);
      open.buttonCount = buttons?.length ?? null;
      open.buttonEnabled = buttons?.length === 1 ? !buttons[0].disabled : null;
      return open.buttonEnabled;
    });
    await clickControl(openStage, openLabel, true);
    open.clickSent = true;
    await wait(openStage, async () => {
      const events = eventRecords(root).slice(beforeOpen);
      open.matchingMessages = events.filter(event => event.kind === "panelOpenMessage" && event.tabId === parent.tabId
        && event.turnId === parent.turnId && event.taskId === task.taskId).length;
      const calls = events.filter(event => event.kind === "panelOpenTab" && event.tabId === task.childTabId);
      open.matchingOpenCalls = calls.filter(event => event.phase === "called").length;
      open.matchingOpenReturns = calls.filter(event => event.phase === "returned").length;
      const activeTabId = savedTabs()?.activeTabId;
      open.persistedChildActive = activeTabId ? activeTabId === task.childTabId : null;
      open.pageChildActive = childSelected(await snapshot());
      open.originalRequestPending = pending(bound.request) && childRequests().length === 1;
      return open.matchingMessages === 1 && open.matchingOpenCalls === 1 && open.matchingOpenReturns === 1
        && open.persistedChildActive && open.pageChildActive && evidence.childDelegationDisabled && open.originalRequestPending;
    });
    open.passed = true;
  } catch (error) {
    if (!(error instanceof SmokeFailure) || error.stage !== openStage) throw error;
    open.passed = false;
    open.failure = error.reason;
    evidence.firstFailure = openStage;
  }
  if (!open.passed) {
    await clickControl("panel-controls-switch-child", tabSelector(task.childTabId));
    evidence.childSelectedByTab = await wait("panel-controls-switch-child", async () =>
      savedTabs()?.activeTabId === task.childTabId && childSelected(await snapshot()) && evidence.childDelegationDisabled);
  }
  await clickControl("panel-controls-switch-parent", tabSelector(parent.tabId));
  evidence.parentChildSwitch = Boolean(await wait("panel-controls-switch-parent", async () =>
    savedTabs()?.activeTabId === parent.tabId && parentTask(await snapshot())));

  const action = async (stage, label) => {
    await wait(stage, async () => parentTask(await snapshot())?.buttons
      ?.some(button => button.text === label && !button.disabled));
    await clickControl(stage, label, true);
  };
  const manageStage = "panel-controls-manage";
  const management = evidence.management = { ready: false };
  await wait(manageStage, async () => {
    if (!parentTask(await snapshot())) return false;
    management.ready = await binding.evaluate(`(${watchPanelManagement})(${JSON.stringify(parent.userMessageId)}, ${JSON.stringify(task.taskId)})`);
    return management.ready;
  });
  try {
    await clickControl(manageStage, "#vibeDelegationManage");
    evidence.managementFocusedOriginalCard = await wait(manageStage, async () => {
      management.click = await binding.evaluate("globalThis.vibeSmokeManagement?.read()");
      return management.click?.clicks === 1 && management.click.targetClicks === 1
        && (management.click.focusedOnClick || management.click.focusEntered > 0) && management.click.originalCardActive;
    });
  } finally {
    await binding.evaluate("globalThis.vibeSmokeManagement?.stop()").catch(() => {});
  }

  const rowSelector = `[data-vibe-task-id=${JSON.stringify(task.taskId)}]`;
  const editor = `textarea[data-vibe-reprompt=${JSON.stringify(task.taskId)}]`;
  const summary = `details:has(> ${editor}) > summary`;
  await wait("panel-controls-reprompt-button", () => binding.evaluate(
    `Boolean(document.querySelector(${JSON.stringify(`${rowSelector} ${summary}`)})?.getClientRects().length)`));
  await clickControl("panel-controls-reprompt-button", summary, true);
  await wait("panel-controls-reprompt-editor", () => binding.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(editor)});
    return input?.closest("details")?.open && !input.disabled && input.getClientRects().length > 0;
  })()`));
  await fill(binding, editor, panelPrompt);
  await action("panel-controls-reprompt-send", "发送补充");
  const supplement = await wait("panel-controls-reprompt-native", async () => {
    const requests = childRequests();
    const starts = childPrompts();
    const current = bound.readState()?.tasks?.[0];
    const page = await snapshot();
    assertNoControlError(page, "panel-controls-reprompt-native");
    const session = childTabSession(task.childTabId);
    evidence.repromptProgress = { childRequests: requests.length, childPrompts: starts.length,
      currentSupplement: requests[1]?.supplemental ?? null, taskStatus: current?.status ?? null };
    return requests.length === 2 && requests[1].supplemental && pending(requests[1]) && starts.length === 2
      && session && session !== bound.parentSession && starts[1].threadId === session
      && current?.taskId === task.taskId && current.childTabId === task.childTabId && current.status === "running"
      && page.tabs.filter(tab => tab.starred).length === 1 && parentTask(page) ? { request: requests[1], session } : null;
  });
  evidence.supplementReachedOriginalChild = true;
  evidence.supplementSession = smokeIdentityTag(supplement.session, "session");
  const beforeStop = eventRecords(root).length;
  await action("panel-controls-stop-button", "停止此项");
  const stopped = await wait("panel-controls-stop-terminal", async () => {
    const page = await snapshot();
    assertNoControlError(page, "panel-controls-stop-terminal");
    const state = bound.readState();
    const receipts = dshProvider.requests.flatMap(request => request.terminalReceipts ?? []);
    const [receipt] = receipts;
    const events = eventRecords(root).slice(beforeStop);
    const childCancel = events.some(event => event.kind === "rpcSent" && event.method === "session/cancel"
      && event.runnerCli === "dsh" && event.role === "child" && event.sessionId === supplement.session);
    const parentCancel = events.some(event => event.kind === "rpcSent" && event.method === "session/cancel"
      && event.runnerCli === "dsh" && event.sessionId === bound.parentSession);
    const parentFinals = await finalMessageCounts(binding, dshPanelStoppedFinal);
    evidence.stopProgress = { cardStatus: parentTask(page)?.status ?? null, taskStatus: state?.tasks?.[0]?.status ?? null,
      childCancel, parentCancel, receipts: receipts.length, receiptStatus: receipt?.status ?? null,
      receiptMatchesTask: Boolean(receipt && receipt.taskId === task.taskId && receipt.childTabId === task.childTabId),
      receiptMatchesSession: Boolean(receipt && receipt.sessionId === supplement.session),
      originalParentFinal: parentFinals[parent.userMessageId] ?? 0,
      stoppedChildTabRetained: page.tabs.some(tab => tab.id === task.childTabId),
      childRequestClosed: supplement.request.clientClosed, childResponseSent: supplement.request.responseSent };
    return parentTask(page)?.status === "已停止" && state?.tasks?.[0]?.status === "cancelled" && childCancel && !parentCancel
      && receipts.length === 1 && receipt.taskId === task.taskId && receipt.status === "cancelled"
      && receipt.childTabId === task.childTabId && receipt.sessionId === supplement.session
      && parentFinals[parent.userMessageId] === 1 && supplement.request.clientClosed && !supplement.request.responseSent
      && page.tabs.some(tab => tab.id === task.childTabId);
  });
  evidence.singleStopAndParentReceipt = stopped;
  const originalPrompt = sessionMessages(childSession).find(message => message.role === "user" && message.content === task.prompt);
  const supplementPrompt = sessionMessages(supplement.session).find(message => message.role === "user" && message.content === panelPrompt);
  const closeStage = "panel-controls-close-button";
  const close = evidence.closeFromOriginalCard = {};
  const closeLabel = "关闭子会话";
  const isOriginalTask = event => event.tabId === parent.tabId && event.turnId === parent.turnId && event.taskId === task.taskId;
  await wait(closeStage, async () => {
    const page = await snapshot();
    const buttons = parentTask(page)?.buttons.filter(button => button.text === closeLabel);
    const hostState = eventRecords(root).findLast(event => event.kind === "panelTaskState" && isOriginalTask(event));
    close.buttonCount = buttons?.length ?? null;
    close.buttonEnabled = buttons?.length === 1 ? !buttons[0].disabled : null;
    close.parentRunning = page.parentRunning;
    close.hostState = hostState ? { status: hostState.status, controls: hostState.availableControls ?? null,
      revoked: hostState.revoked ?? null, recovery: hostState.recovery ?? null,
      sameTab: hostState.childTabId === task.childTabId, sameSession: hostState.sessionId === supplement.session } : null;
    return close.buttonEnabled && page.parentRunning === false && hostState?.revoked === true
      && hostState.status === "cancelled" && hostState.availableControls?.join(",") === "close"
      && close.hostState.sameTab && close.hostState.sameSession;
  });
  const beforeClose = eventRecords(root).length;
  await clickControl(closeStage, closeLabel, true);
  const closed = async () => {
    const page = await snapshot();
    assertNoControlError(page, "panel-controls-close-terminal");
    const row = parentTask(page);
    const state = bound.readState();
    const historyRetained = (session, message) => Boolean(message?.id
      && sessionMessages(session).some(saved => saved.id === message.id && saved.role === "user" && saved.content === message.content));
    evidence.closeHistory = { originalChild: historyRetained(childSession, originalPrompt),
      supplement: historyRetained(supplement.session, supplementPrompt) };
    close.result = panelCloseReceipt(eventRecords(root).slice(beforeClose), parent, task.taskId);
    close.childTabAbsent = !page.tabs.some(tab => tab.id === task.childTabId || tab.starred);
    const persistedTabs = savedTabs();
    close.persistedChildTabAbsent = persistedTabs?.activeTabId === parent.tabId
      && persistedTabs.tabs?.every(tab => tab.id !== task.childTabId);
    return row?.status === "已停止" && state?.tasks?.length === 1 && state.tasks[0].taskId === task.taskId
      && state.tasks[0].status === "cancelled" && state.tasks[0].tabClosed === true && close.result.accepted
      && close.childTabAbsent && close.persistedChildTabAbsent && evidence.closeHistory.originalChild && evidence.closeHistory.supplement;
  };
  evidence.closeKeptOriginalCard = await wait("panel-controls-close-terminal", closed);
  close.passed = close.buttonEnabled === true;
  dshProvider.releaseHeldChildResponses();
  await pause(Math.min(runOptions.observationMs ?? 30000, 2000));
  const counts = dshCompletedCounts(root, dshProvider);
  const terminalReceipts = dshProvider.requests.flatMap(request => request.terminalReceipts ?? []);
  const parentFinals = await finalMessageCounts(binding, dshPanelStoppedFinal);
  evidence.final = { childRequests: counts.childRequests, childPrompts: counts.childPrompts, runCalls: counts.runCalls,
    terminalReceipts: terminalReceipts.length, successfulDeliveries: counts.resultDeliveries,
    originalParentFinal: parentFinals[parent.userMessageId] ?? 0,
    lateResponsesBlocked: [bound.request, supplement.request].filter(request => request.lateResponseAttempted && !request.responseSent).length };
  if (!await closed() || counts.childRequests !== 2 || counts.childPrompts !== 2 || counts.runCalls !== 1
    || terminalReceipts.length !== 1 || counts.resultDeliveries !== 0 || evidence.final.originalParentFinal !== 1
    || evidence.final.lateResponsesBlocked !== 2) {
    throw new SmokeFailure("panel-controls-after-close", "unexpected-result-or-redispatch", "关闭后仍有子 Tab、重复派发或结果回传。");
  }
  evidence.passed = open.passed && close.passed;
  return evidence;
}

async function runCompletedDshRestart({ lifecycle, root, candidateRoot, setup, report, dshProvider, runOptions, launched, binding }) {
  const wait = (label, check) => waitForSmokeCondition(check, {
    stage: "completed-restart", label, timeoutMs: runOptions.observationMs,
    timeoutReason: label, assertHostAlive: lifecycle.assertHostAlive,
  });
  const original = await wait("completed-result-persisted", async () => {
    const boundEvents = readParentTraceEvents(root).filter(event => event.event === "vibe-delegation-parent-bound");
    if (boundEvents.length !== 1) return;
    const bound = boundEvents[0].payload;
    const state = await domSnapshot(binding, bound.tabId);
    const saved = readCompletedDshStore(root, setup.workspaceKey, bound);
    if (!saved || state.parentRunning || !state.parentTabSelected || !state.parentFinalShown) return;
    return { bound, state, saved };
  });
  const { bound, state, saved } = original;
  const { snapshot, task } = saved;
  const card = state.cards.find(candidate => candidate.parentMessageId === bound.userMessageId);
  const readyBefore = readJson(launched.readyFile);
  const parentFinalsBefore = await finalMessageCounts(binding);
  const before = dshCompletedCounts(root, dshProvider);
  const firstEvents = eventRecords(root);
  const nativeStarts = firstEvents.filter(event => event.kind === "runner" && event.runnerCli === "dsh" && event.phase === "prompt-start");
  const parentPrompts = nativeStarts.filter(event => event.role === "parent");
  const childPrompts = nativeStarts.filter(event => event.role === "child");
  const summaryPrompts = nativeStarts.filter(event => event.role === "summary");
  const childNative = firstEvents.filter(event => event.kind === "runner" && event.runnerCli === "dsh"
    && event.role === "child" && event.phase === "session-start");
  const receipt = dshProvider.completedDshReceipts[0];
  const allParentTraces = readParentTraceEvents(root);
  const originalWait = firstEvents.filter(event => event.kind === "delegationProcess").flatMap(event => event.calls)
    .find(call => call.tool === "vibe_wait");
  const matchesCard = (candidate, requireRevoked) => candidate.cards.length === 1
    && candidate.cards[0].parentMessageId === bound.userMessageId && candidate.cards[0].tasks.length === 1
    && candidate.cards[0].tasks[0].nativeTaskId === task.taskId && candidate.cards[0].tasks[0].status === "已完成"
    && candidate.cards[0].tasks[0].text.includes("VIBE_CHILD_OK")
    && (!requireRevoked || /本轮授权已失效/u.test(candidate.cards[0].text));
  const sumFinals = counts => Object.values(counts).reduce((total, count) => total + count, 0);
  const verification = {
    explicitReadOnly: bound.authorization === "read" && /只读.*最多 1 次.*仅本轮/u.test(card?.text ?? "")
      && report.observations.noDelegatedTargetProcessBeforeSend,
    originalTurnAndMessage: snapshot.version === 1 && snapshot.workspaceKey === setup.workspaceKey
      && snapshot.parentCli === "dsh" && snapshot.parentSessionId === saved.parentId
      && snapshot.userMessageId === bound.userMessageId && snapshot.state.userMessageId === bound.userMessageId
      && snapshot.state.turnId === bound.turnId && snapshot.state.tabId === bound.tabId
      && allParentTraces.every(({ payload }) => payload.userMessageId === bound.userMessageId
        && payload.turnId === bound.turnId && payload.tabId === bound.tabId),
    independentOriginalNativeSessions: saved.parentId !== task.sessionId && childNative.length === 1
      && childNative[0].nativeSessionId === task.sessionId && childPrompts.length === 1
      && childPrompts[0].threadId === task.sessionId && parentPrompts.length === 4
      && parentPrompts.every(event => event.threadId === saved.parentId),
    auxiliarySummarySeparate: summaryPrompts.length === before.auxiliaryRequests && summaryPrompts.every(event =>
      event.threadId && ![saved.parentId, task.sessionId].includes(event.threadId)),
    childTabOwnsOriginalSession: saved.childOwners?.length === 1 && saved.childOwners[0].id === task.childTabId,
    singleReceiptForOriginalTask: before.childRequests === 1 && before.childPrompts === 1 && before.runCalls === 1
      && before.waitCalls === 1 && before.resultDeliveries === 1 && before.completedReceipts === 1
      && originalWait?.input.taskId === task.taskId && receipt?.taskId === task.taskId && receipt.sessionId === task.sessionId
      && receipt.childTabId === task.childTabId && receipt.summary === smokeIdentityTag(task.summary, "summary"),
    originalParentCardAndReply: matchesCard(state, false) && parentFinalsBefore[bound.userMessageId] === 1
      && sumFinals(parentFinalsBefore) === 1,
  };
  const evidence = report.observations.completedRestart = {
    identifiers: { parentTab: smokeIdentityTag(bound.tabId, "tab"), parentMessage: smokeIdentityTag(bound.userMessageId, "message"),
      turn: smokeIdentityTag(bound.turnId, "turn"), task: smokeIdentityTag(task.taskId, "task"), childTab: smokeIdentityTag(task.childTabId, "tab"),
      parentSession: smokeIdentityTag(saved.parentId, "session"), childSession: smokeIdentityTag(task.sessionId, "session"),
      parentReply: smokeIdentityTag(saved.parentReplyId, "message"), childReply: smokeIdentityTag(saved.childReplyId, "message") },
    nativePromptSessions: Object.fromEntries([["parent", parentPrompts], ["child", childPrompts], ["summary", summaryPrompts]]
      .map(([role, events]) => [role, events.map(event => smokeIdentityTag(event.threadId, "session"))])),
    loopbackPort: Number(new URL(dshProvider.baseUrl).port),
    before, firstUi: { cards: state.cards.length, tasks: card?.tasks.length, status: card?.tasks[0]?.status,
      finalRepliesOnOriginalMessage: parentFinalsBefore[bound.userMessageId] ?? 0 },
    firstHost: { extensionHostPid: readyBefore.pid, generation: readyBefore.hostRunId, vscode: readyBefore.vscode, cdpPort: launched.port },
    verification,
  };
  const firstExit = await lifecycle.stopHostForRestart(runOptions.observationMs);
  Object.assign(evidence.firstHost, firstExit);
  verification.firstHostExitedNormally = firstExit.exit.code === 0 && !firstExit.exit.signal;
  evidence.afterFirstExit = dshCompletedCounts(root, dshProvider);
  const savedAfterExit = readCompletedDshStore(root, setup.workspaceKey, bound);
  verification.persistedAfterExit = savedAfterExit?.parentReplyId === saved.parentReplyId
    && savedAfterExit?.childReplyId === saved.childReplyId
    && JSON.stringify(savedAfterExit?.snapshot) === JSON.stringify(snapshot);

  const second = await launch(lifecycle, root, setup.workspace, candidateRoot, {
    SINITEK_DSH_API_KEY: "vibe-loopback-fixture", VIBE_IDENTITY_TRACE: path.join(root, "identity-trace.jsonl"),
  });
  const ready = readJson(second.readyFile);
  report.candidateAfterRestart = second.fingerprint;
  evidence.secondHost = { extensionHostPid: ready.pid, generation: ready.hostRunId, vscode: ready.vscode, cdpPort: second.port };
  verification.freshHostSameCandidateAndHome = ready.pid !== readyBefore.pid && ready.hostRunId !== readyBefore.hostRunId
    && second.port !== launched.port && ready.home === readyBefore.home && ready.extensionPath === readyBefore.extensionPath
    && second.fingerprint.sha256 === launched.fingerprint.sha256;
  const recovered = await panel(second.browser, second.port);
  const recoveredUi = await wait("original-completed-card", async () => {
    const page = await domSnapshot(recovered, bound.tabId);
    return page.parentTabSelected && page.cards.some(candidate => candidate.parentMessageId === bound.userMessageId) ? page : null;
  });
  evidence.firstRestoredUi = { cards: recoveredUi.cards.length, tasks: recoveredUi.cards[0]?.tasks.length,
    status: recoveredUi.cards[0]?.tasks[0]?.status, note: /本轮授权已失效/u.test(recoveredUi.cards[0]?.text ?? "") };
  verification.completedAndRevokedOnOriginalCard = matchesCard(recoveredUi, true)
    && recoveredUi.cards[0].buttons.every(button => !/本轮委派|停止|继续/u.test(button.text));
  if (recoveredUi.cards[0]?.buttons.some(button => button.text === "打开子会话" && !button.disabled)) {
    await click(second.browser, recovered, "打开子会话", bound.userMessageId);
    evidence.childTabOpened = await wait("original-child-tab-and-reply", () => recovered.evaluate(`(() => {
      const active = document.querySelector(".conversation-tab.active[data-conversation-tab-id]:not([aria-busy=true])");
      const reply = document.querySelector(".message.assistant[data-message-id=" + CSS.escape(${JSON.stringify(saved.childReplyId)}) + "]");
      return active?.dataset.conversationTabId === ${JSON.stringify(task.childTabId)} && Boolean(reply?.textContent.includes("VIBE_CHILD_OK"));
    })()`));
    const parentSelector = '.conversation-tab[data-conversation-tab-id="' + bound.tabId + '"]';
    await click(second.browser, recovered, parentSelector);
    await wait("return-original-parent", async () => {
      const page = await domSnapshot(recovered, bound.tabId);
      return page.parentTabSelected && matchesCard(page, true);
    });
  }
  verification.openedVerifiedOriginalChildTab = evidence.childTabOpened === true;
  await pause(runOptions.observationMs);
  const after = await domSnapshot(recovered, bound.tabId);
  const parentFinalsAfter = await finalMessageCounts(recovered);
  const afterSaved = readCompletedDshStore(root, setup.workspaceKey, bound);
  evidence.after = dshCompletedCounts(root, dshProvider);
  evidence.finalUi = { cards: after.cards.length, tasks: after.cards[0]?.tasks.length, status: after.cards[0]?.tasks[0]?.status,
    finalRepliesOnOriginalMessage: parentFinalsAfter[bound.userMessageId] ?? 0 };
  evidence.sessionIndex = { before: saved.index.map(id => smokeIdentityTag(id, "session")),
    after: afterSaved?.index.map(id => smokeIdentityTag(id, "session")) };
  verification.finalOriginalCardAndReply = after.parentTabSelected && matchesCard(after, true)
    && parentFinalsAfter[bound.userMessageId] === 1 && sumFinals(parentFinalsAfter) === 1;
  verification.originalSnapshotAndMessagesUnchanged = afterSaved?.parentReplyId === saved.parentReplyId
    && afterSaved?.childReplyId === saved.childReplyId && afterSaved?.childPromptId === saved.childPromptId
    && JSON.stringify(afterSaved?.snapshot) === JSON.stringify(snapshot);
  verification.noGrantInStore = [snapshot.state, afterSaved?.snapshot?.state].every(round => round
    && !["grant", "proposal", "writeScopes", "taskWriteRoots"].some(key => Object.hasOwn(round, key)));
  verification.noPromptRedispatchOrResultReplay = Object.keys(before).filter(key => key !== "sessionList").every(key =>
    before[key] === evidence.after[key] && before[key] === evidence.afterFirstExit[key]);
  verification.originalSessionsStillIndexed = Boolean(afterSaved && saved.index.every(id => afterSaved.index.includes(id)));
  report.diagnostics = {
    passed: Object.values(verification).every(Boolean),
    firstFailure: Object.keys(verification).find(key => !verification[key]) ?? null,
  };
  report.observations.positivePathPassed = report.diagnostics.passed;
}

async function runDshColdRestart({ lifecycle, root, workspace, candidateRoot, extraEnv, setup, report, dshProvider, runOptions }) {
  await waitForSmokeCondition(() => {
    const events = eventRecords(root);
    const bound = readParentTraceEvents(root).find(event => event.event === "vibe-delegation-parent-bound")?.payload;
    const childStarted = events.some(event => event.kind === "runner" && event.runnerCli === "dsh"
      && event.role === "child" && event.phase === "prompt-start");
    const pendingRequests = dshProvider.requests.filter(request => request.childRequest && !request.responseSent);
    const pendingTasks = events.some(event => event.kind === "delegationProcess"
      && (event.calls || []).some(call => call.tool === "vibe_wait" && typeof call.input?.taskId === "string"));
    const parentBound = locatePersistedParentSession(root, setup.workspaceKey, "dsh", bound?.tabId, bound?.userMessageId).ok;
    return bound && parentBound && childStarted && pendingRequests.length === 1 && pendingTasks
      && dshProvider.heldChildRequestCount() === 1 ? true : null;
  }, { stage: "cold-restart-pending-child", label: "唯一父会话、任务和挂起子请求", timeoutMs: runOptions.observationMs,
    timeoutReason: "pending-child-evidence-timeout", assertHostAlive: lifecycle.assertHostAlive });
  const firstHostEvents = eventRecords(root);
  const parentTrace = readParentTraceEvents(root);
  const bound = parentTrace.find(event => event.event === "vibe-delegation-parent-bound")?.payload;
  const sessionBinding = locatePersistedParentSession(root, setup.workspaceKey, "dsh", bound?.tabId, bound?.userMessageId);
  const runner = firstHostEvents.filter(event => event.kind === "runner" && event.runnerCli === "dsh");
  const childSessionEvents = runner.filter(event => event.role === "child" && event.phase === "session-start");
  const childPromptEvents = runner.filter(event => event.role === "child" && event.phase === "prompt-start");
  const childRequests = dshProvider.requests.filter(request => request.childRequest);
  const taskIds = [...new Set(firstHostEvents.flatMap(event => event.kind === "delegationProcess"
    ? (event.calls || []).filter(call => call.tool === "vibe_wait").map(call => call.input?.taskId).filter(Boolean) : []))];
  if (!sessionBinding.ok || childSessionEvents.length !== 1 || childPromptEvents.length !== 1
    || childRequests.length !== 1 || dshProvider.heldChildRequestCount() !== 1 || taskIds.length !== 1) {
    throw new SmokeFailure("cold-restart-pending-child", "pending-child-evidence-incomplete",
      "冷重启前无法唯一关联原父消息、DSH 会话、子任务和挂起子请求。");
  }
  const childSessionId = childSessionEvents[0].nativeSessionId || childSessionEvents[0].sessionId;
  if (!childSessionId || childSessionId === sessionBinding.sessionId) {
    throw new SmokeFailure("cold-restart-pending-child", "native-session-not-independent", "子会话原生身份缺失或与父会话相同。");
  }
  const beforeIndex = sessionIndexSnapshot(root, setup.workspaceKey, "dsh");
  if (!beforeIndex.ok || !beforeIndex.sessionIds.includes(sessionBinding.sessionId) || !beforeIndex.sessionIds.includes(childSessionId)) {
    throw new SmokeFailure("cold-restart-pending-child", "session-index-evidence-incomplete", "冷重启前父子原生会话未同时登记。");
  }
  report.observations.coldRestart = {
    phase: "first-host-pending-child-response",
    parentMessage: smokeIdentityTag(bound.userMessageId, "message"),
    parentSession: smokeIdentityTag(sessionBinding.sessionId, "session"),
    task: smokeIdentityTag(taskIds[0], "task"),
    childSession: smokeIdentityTag(childSessionId, "session"),
    childPromptCountBefore: childPromptEvents.length,
    childRequestCountBefore: childRequests.length,
    sessionCountBefore: beforeIndex.sessionIds.length,
  };

  const firstHost = report.observations.firstHost = await lifecycle.stopHostForRestart(runOptions.observationMs);
  const disconnected = await until(() => dshProvider.requests.filter(request => request.childRequest)
    .every(request => request.clientClosed), "旧子请求断开", 10000).then(() => true).catch(() => false);
  report.observations.coldRestart.firstHostExited = firstHost.exit.code === 0 && !firstHost.exit.signal;
  report.observations.coldRestart.firstHostDrained = firstHost.exit.code === 0 && disconnected;

  const secondHostId = crypto.randomUUID().slice(0, 10);
  const launched = await launch(lifecycle, root, workspace, candidateRoot, extraEnv, false, secondHostId);
  report.candidateAfterRestart = launched.fingerprint;
  const binding = await panel(launched.browser, launched.port);
  const restored = await waitForSmokeCondition(async () => {
    const state = await domSnapshot(binding, setup.tabId);
    const matches = state.cards.filter(card => card.parentMessageId === bound.userMessageId);
    return state.parentTabSelected && matches.length === 1 ? { state, card: matches[0] } : null;
  }, { stage: "cold-restart-parent-restoration", label: "原父消息委派卡片恢复", timeoutMs: 30000,
    timeoutReason: "original-parent-card-not-restored", assertHostAlive: lifecycle.assertHostAlive });
  const statusText = restored.card.tasks.map(task => task.status).join(" ");
  const visibleUnknown = /未知|unknown/iu.test(statusText || restored.card.text);
  const noTaskActions = restored.card.tasks.every(task => task.buttons.every(button => button.disabled)
    && !task.buttons.some(button => /打开|停止|继续/u.test(button.text)))
    && restored.card.buttons.every(button => button.disabled || !/打开|停止/u.test(button.text));

  // Keep the abandoned HTTP response pending while the restored Webview and
  // its task/session inventory are observed for a bounded interval.
  await pause(Math.min(runOptions.observationMs, 10000));
  const releaseCount = dshProvider.releaseHeldChildResponses();
  await pause(250);
  const afterIndex = sessionIndexSnapshot(root, setup.workspaceKey, "dsh");
  const afterEvents = eventRecords(root);
  const afterRunner = afterEvents.filter(event => event.kind === "runner" && event.runnerCli === "dsh");
  const childPromptCountAfter = afterRunner.filter(event => event.role === "child" && event.phase === "prompt-start").length;
  const childRequestCountAfter = dshProvider.requests.filter(request => request.childRequest).length;
  const allToolCalls = afterEvents.flatMap(event => event.kind === "delegationProcess" ? event.calls || [] : []);
  const waitToolCalls = allToolCalls.filter(call => call.tool === "vibe_wait");
  const currentState = await domSnapshot(binding, setup.tabId);
  const currentCards = currentState.cards.filter(card => card.parentMessageId === bound.userMessageId);
  const uniqueOriginalTask = currentCards.length === 1 && currentCards[0].tasks.length === 1
    && currentCards[0].tasks[0].nativeTaskId === taskIds[0];
  const onlyOriginalSessionSet = afterIndex.ok && afterIndex.sessionIds.length === beforeIndex.sessionIds.length
    && beforeIndex.sessionIds.every(id => afterIndex.sessionIds.includes(id));
  const heldRequest = dshProvider.requests.find(request => request.childRequest);
  const verification = {
    parentMessageSessionUnique: sessionBinding.ok && sessionBinding.messageCount === 1,
    independentNativeSessions: childSessionId !== sessionBinding.sessionId,
    firstHostExitedAndDrained: report.observations.coldRestart.firstHostExited && disconnected,
    sameParentMessageUniqueUnknownCard: currentCards.length === 1 && visibleUnknown,
    unknownTaskHasNoOpenOrStopAction: noTaskActions,
    noChildSessionRecreated: onlyOriginalSessionSet,
    noNewChildPromptOrRequest: childPromptCountAfter === childPromptEvents.length && childRequestCountAfter === 1,
    noAuthorizationReplay: waitToolCalls.length === 1 && allToolCalls.filter(call => call.tool === "vibe_run").length === 1
      && childRequestCountAfter === 1,
    lateResponseIsolated: releaseCount === 1 && heldRequest?.clientClosed === true
      && heldRequest.lateResponseAttempted === true && heldRequest.responseSent === false,
    noChildResultDelivered: dshProvider.requests.reduce((sum, request) => sum + request.childResultCount, 0) === 0,
    uniqueOriginalTask,
    noChildResultOnCard: coldRestartCardHasOnlyUnknownTask(currentState.cards, bound.userMessageId),
  };
  report.observations.coldRestart = {
    ...report.observations.coldRestart,
    secondHost: launched.hostRunId,
    secondHostReady: true,
    childPromptCountAfter,
    childRequestCountAfter,
    sessionCountAfter: afterIndex.sessionIds.length,
    lateResponseReleaseCount: releaseCount,
    oldRequestClosed: heldRequest?.clientClosed === true,
    oldResponseSent: heldRequest?.responseSent === true,
    originalCardCount: currentCards.length,
    originalTaskCount: currentCards[0]?.tasks.length ?? 0,
    originalTaskMatchesRegisteredId: uniqueOriginalTask,
    originalTaskStatus: currentCards[0]?.tasks.map(task => task.status || "unlabelled") ?? [],
    originalTaskHasAction: !noTaskActions,
  };
  report.observations.finalCards = currentState.cards;
  report.observations.parentFinalShown = currentState.parentFinalShown;
  report.parentTraceEvents = readParentTraceEvents(root);
  report.processEvents = eventRecords(root);
  report.runtimeEvents = readRuntimeEvents(root);
  report.identityTrace = readIdentityTrace(root);
  report.diagnostics = {
    passed: Object.values(verification).every(Boolean),
    firstFailure: Object.keys(verification).find(key => !verification[key]) ?? null,
    verification,
    firstHostExit: firstHost.exit,
    hostRestartCount: 1,
  };
  report.observations.positivePathPassed = report.diagnostics.passed;
}

function smokeDelegationPrompt({ scenario, targetCli, grantMode, taskCount, permission, piScenario, dshFixture }) {
  const assignment = grantMode === "auto" ? `选择${taskCount}个模型` : `让 ${targetCli}`;
  const scope = permission === "write" ? "提交写入验证方案，先确认目录" : "只读执行以下验证任务";
  const effort = dshFixture ? "，使用 high 思考力度" : "";
  const task = piScenario ? `读取工作区样本 ${piFixtureFile}，仅报告读取结果。`
    : "让独立子会话只返回 VIBE_CHILD_OK。若工具不可用就返回工具错误。仅处理给定文本。";
  return `${assignment} ${scope}${effort}。\nVIBE_LIVE_SMOKE_${scenario}_${Date.now()}。请先调用 vibe_get_options 查询 ${targetCli} 当前可用的模型和思考力度，再使用该响应的 revision、模型和力度调用 vibe_run。任务内容为${task}`;
}

async function runScenario(scenario, baseRoot, parentCli, candidateRoot = repo, targetOverride = null, claudeBinary = null, runOptions = {}) {
  const targetCli = targetCliForScenario(parentCli, scenario, targetOverride);
  const piScenario = parentCli === "dsh" && targetCli === "pi" && runOptions.syntheticProvider === true;
  const panelPrompt = runOptions.panelControls
    ? `VIBE_SMOKE_REPROMPT_${crypto.randomUUID()}。仅核对补充提示词已送达，不执行任何工具。` : undefined;
  const root = fs.mkdtempSync(path.join(baseRoot, scenario + "-"));
  // Give DSH auxiliary processes time to exit naturally after the host quits.
  const lifecycle = createSmokeLifecycle(root, (piScenario || runOptions.completedRestart || panelPrompt) ? { graceMs: 10000 } : undefined);
  const stopMode = runOptions.stopMode || "none";
  const grantMode = runOptions.grantMode || "explicit";
  const childDelayMs = Number.isFinite(runOptions.childDelayMs) ? Math.max(0, runOptions.childDelayMs) : 0;
  const taskCount = stopMode === "none" ? 1 : grantMode === "auto" ? Math.max(2, Number(runOptions.taskCount) || 2) : 1;
  const report = { scenario, parentCli, targetCli, rootRemoved: false, realExtensionHost: true, realCli: true, workspace: "isolated", processEvents: [], errors: [], observations: {} };
  let claudeProvider;
  let claudeParentProvider;
  let dshProvider;
  let piProvider;
  let openCodeProvider;
  let piCards = [];
  let piStop;
  let piSelection;
  const trackProvider = provider => {
    lifecycle.trackServer(provider.server);
    return provider;
  };
  let stage = "isolation-setup";
  try {
    if (parentCli === "opencode") {
      validateOpenCodeScenario(scenario, targetCli, runOptions);
      openCodeProvider = trackProvider(await createOpenCodeLoopback());
    }
    if (targetCli === "claude") claudeProvider = trackProvider(await createClaudeLoopback(childDelayMs));
    if (parentCli === "claude") claudeParentProvider = trackProvider(await createClaudeParentLoopback(targetCli));
    if (parentCli === "dsh" || targetCli === "dsh") {
      dshProvider = trackProvider(await createDshLoopback(taskCount, targetCli, {
        childOnly: Boolean(openCodeProvider), holdChildResponses: runOptions.coldRestart === true || Boolean(panelPrompt), panelPrompt,
      }));
    }
    const piSample = piScenario ? crypto.randomUUID() : undefined;
    if (piScenario) piProvider = trackProvider(await createPiLoopback(piSample, childDelayMs));
    const setup = prepareIsolation(root, scenario, parentCli, {
      targetCli,
      claudeBinary,
      syntheticProvider: runOptions.syntheticProvider === true,
      claudeBaseUrl: claudeProvider?.baseUrl || claudeParentProvider?.baseUrl,
      dshBaseUrl: dshProvider?.baseUrl,
      piBaseUrl: piProvider?.baseUrl,
      piBinary: runOptions.piBinary,
      piSample,
      openCodeBinary: runOptions.openCodeBinary,
      openCodeBaseUrl: openCodeProvider?.baseUrl,
      grantMode, stopMode, permission: runOptions.permission,
    });
    report.observations.codexRuntimeMaterialized = setup.codexRuntimeMaterialized;
    stage = "extension-host-launch";
    const launched = await launch(lifecycle, root, setup.workspace, candidateRoot,
      {
        ...(dshProvider ? { SINITEK_DSH_API_KEY: "vibe-loopback-fixture" } : {}),
        ...(setup.openCodeEnv ? {
          ...setup.openCodeEnv,
          VIBE_SMOKE_OPENCODE: runOptions.openCodeBinary,
          VIBE_SMOKE_OPENCODE_PROVIDER_URL: openCodeProvider.baseUrl,
          VIBE_SMOKE_DSH_PROVIDER_URL: dshProvider.baseUrl,
          ...(process.env.VIBE_SMOKE_DSH_MCP_NODE === "1" ? { VIBE_SMOKE_DSH_MCP_NODE: fs.realpathSync(process.execPath) } : {}),
        } : {}),
        VIBE_IDENTITY_TRACE: path.join(root, "identity-trace.jsonl"),
        ...(panelPrompt ? { VIBE_SMOKE_PANEL_CONTROLS: "1" } : {}),
      }, piScenario);
    const { browser } = launched;
    stage = "webview-panel";
    report.candidate = launched.fingerprint;
    const binding = await panel(browser, launched.port);
    const before = await waitForSmokeCondition(async () => {
      const state = await domSnapshot(binding, setup.tabId);
      return state.parentTabSelected && state.prompt !== undefined && state.sendDisabled !== undefined ? state : null;
    }, { stage, label: "Vibe parent tab", timeoutMs: 30000,
      timeoutReason: "parent-tab-not-ready", assertHostAlive: lifecycle.assertHostAlive });
    report.observations.panel = { activeTab: before.activeTab, parentTabSelected: true };
    report.observations.target = grantMode === "auto" ? "auto" : targetCli;
    report.observations.delegatedTarget = targetCli;
    report.observations.grantMode = grantMode;
    stage = "send-control";
    const prompt = smokeDelegationPrompt({ scenario, targetCli, grantMode, taskCount, permission: runOptions.permission,
      piScenario, dshFixture: targetCli === "dsh" && Boolean(dshProvider) });
    await fill(binding, "#promptInput", prompt);
    const ready = await waitForPromptSend(() => domSnapshot(binding, setup.tabId), prompt, {
      stage, label: "普通发送按钮", timeoutMs: 30000, assertHostAlive: lifecycle.assertHostAlive,
    });
    if (piScenario) piSelection = { model: `vibe-smoke/${piFixtureModel}` };
    report.observations.beforeSend = { sendDisabled: ready.sendDisabled, promptLength: ready.prompt.length };
    const processEventsBeforeSend = fs.existsSync(path.join(root, "host-events.jsonl"))
      ? fs.readFileSync(path.join(root, "host-events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
    report.observations.noDelegatedTargetProcessBeforeSend = !processEventsBeforeSend.some(event => (
      (event.kind === "process" && /(?:codex|dsh|kimi|zcode|pi|grok)(?:$|[\\/])/.test(String(event.file)))
      || (openCodeProvider && event.kind === "runner" && event.runnerCli === "dsh" && event.role === "child")
    ));
    await click(browser, binding, "#sendPrompt");
    stage = null;
    const proposal = await until(async () => {
      const state = await domSnapshot(binding);
      const rejection = currentParentRejection(readParentTraceEvents(root));
      return state.cards.length || rejection ? { state, rejection } : null;
    }, "父会话委派卡片", 120000);
    if (!piScenario) report.observations.proposalOrRun = proposal.state.cards;
    if (proposal.rejection) {
      const response = proposal.rejection.payload.responses?.find(item => item?.tool === "vibe_run" && item.code);
      report.observations.parentRejection = {
        code: response?.code ?? proposal.rejection.payload.code,
        event: proposal.rejection.event,
      };
    }
    const grantButton = proposal.state.cards.flatMap(card => card.buttons).find(button => button.text === "本轮委派" && !button.disabled);
    if (grantButton) {
      if (runOptions.permission !== "write") {
        throw new SmokeFailure("send-control", "unexpected-confirmation", "明确的只读委派未自动执行。");
      }
      for (const id of proposal.state.writeScopes) {
        await fill(binding, `[data-vibe-write-scope="${id}"]`, ".");
      }
      await click(browser, binding, "本轮委派");
      report.observations.granted = true;
    } else report.observations.granted = false;
    if (panelPrompt) {
      const ready = readJson(launched.readyFile);
      report.observations.panelHost = { vscode: ready.vscode, extensionHostPid: ready.pid };
      const verification = await runDshPanelControls({ lifecycle, root, setup, report, dshProvider, panelPrompt, runOptions, browser, binding });
      report.diagnostics = { passed: verification.passed, firstFailure: verification.firstFailure ?? null };
    } else if (runOptions.completedRestart) {
      await runCompletedDshRestart({ lifecycle, root, candidateRoot, setup, report, dshProvider, runOptions, launched, binding });
    } else if (runOptions.coldRestart) {
      await runDshColdRestart({ lifecycle, root, workspace: setup.workspace, candidateRoot, extraEnv: {
        ...(dshProvider ? { SINITEK_DSH_API_KEY: "vibe-loopback-fixture" } : {}),
        ...(setup.openCodeEnv ? { ...setup.openCodeEnv, VIBE_SMOKE_OPENCODE: runOptions.openCodeBinary } : {}),
        VIBE_IDENTITY_TRACE: path.join(root, "identity-trace.jsonl"),
      }, setup, report, dshProvider, runOptions });
    } else {
    const observationMs = runOptions.observationMs ?? 60000;
    const settledAt = Date.now();
    if (proposal.rejection) {
      report.observations.settlement = {
        waitMs: Date.now() - settledAt,
        timeout: false,
        observationMs,
        rejection: report.observations.parentRejection,
      };
    } else if (piScenario && stopMode === "all") {
      const active = await until(async () => {
        const state = await domSnapshot(binding);
        const requests = piProvider.requests.filter(request => !request.responseSent && !request.clientClosed && !request.rejected);
        const events = eventRecords(root);
        const parent = readParentTraceEvents(root).find(event => event.event === "vibe-delegation-parent-bound")?.payload;
        const running = events.find(event => event.kind === "piTask" && event.status === "running"
          && parent?.userMessageId === event.userMessageId);
        const card = state.cards.find(item => item.parentMessageId === running?.userMessageId);
        if (requests.length === 1 && running && card?.buttons.some(button => button.text === "全部停止" && !button.disabled)
          && events.some(event => event.kind === "piNative" && event.childTabId === running.childTabId && event.phase === "agent_start")) {
          return { request: requests[0], running };
        }
        return null;
      }, "Pi 子回合及页面停止控件在途", observationMs);
      await pause(runOptions.stopAfterMs ?? 250);
      if (active.request.responseSent || active.request.clientClosed) throw new Error("点击前 Pi 请求已离开在途状态");
      piStop = { taskId: active.running.taskId, at: Date.now() };
      await click(browser, binding, "全部停止", active.running.userMessageId);
      await until(async () => {
        piCards = (await domSnapshot(binding)).piCards;
        return piCards.some(card => card.parentMessageId === active.running.userMessageId
          && card.tasks.some(task => task.taskId === piStop.taskId && task.status === "已停止"))
          && active.request.clientClosed && active.request.lateResponseAttempted;
      }, "Pi 停止、请求关闭及迟到响应隔离", Math.max(observationMs, childDelayMs + 5000));
      await until(() => eventRecords(root).some(event => event.kind === "piNative" && event.phase === "close"
        && event.childTabId === active.running.childTabId), "Pi 原生 RPC 关闭", 10000);
    } else if (stopMode !== "none") {
      const stopLabel = stopMode === "single" ? "停止此项" : "全部停止";
      const active = await until(async () => {
        const state = await domSnapshot(binding);
        const buttons = state.cards.flatMap(card => card.buttons);
        const enabled = buttons.filter(button => button.text === stopLabel && !button.disabled);
        return enabled.length ? state : null;
      }, `运行中停止控件 ${stopLabel}`, observationMs);
      const activeStopButtons = active.cards.flatMap(card => card.buttons)
        .filter(button => button.text === "停止此项" && !button.disabled).length;
      report.observations.stopBefore = {
        waitMs: Date.now() - settledAt,
        activeStopButtons,
        cards: active.cards,
        processEvents: eventRecords(root).filter(event => ["runner", "turnStarted", "rpcSent"].includes(event.kind)),
        nativeCliProcesses: snapshotNativeCliProcesses(root),
      };
      if (stopMode === "single" && grantMode === "auto" && activeStopButtons < 2) {
        throw new Error(`单项停止缺少同轮未选任务，当前可停止任务数为 ${activeStopButtons}`);
      }
      const inFlight = await until(() => claudeProvider?.requests.some(request => !request.responseSent && !request.clientClosed),
        "Claude 子请求在途", observationMs).catch(() => false);
      report.observations.stopBefore.childRequestInFlight = Boolean(inFlight);
      if (!inFlight) throw new Error("页面出现运行中停止控件时，Claude 原生请求尚未进入在途状态");
      const inFlightTaskMarkers = await until(() => {
        const markers = [...new Set(claudeProvider?.requests
          .filter(request => request.taskMarker && !request.responseSent && !request.clientClosed)
          .map(request => request.taskMarker) || [])];
        return markers.length >= taskCount ? markers : null;
      }, "每个子任务的 Claude 原生请求在途", observationMs).catch(() => []);
      report.observations.stopBefore.inFlightTaskMarkers = inFlightTaskMarkers;
      if (grantMode === "auto" && inFlightTaskMarkers.length < taskCount) {
        throw new Error(`页面停止前只有 ${inFlightTaskMarkers.length}/${taskCount} 个独立子任务请求在途`);
      }
      const nativeCliProcesses = await until(() => {
        const processes = snapshotNativeCliProcesses(root);
        return processes.length >= taskCount && processes.every(process => process.state === "running") ? processes : null;
      }, "每个子任务的 Claude 原生进程在途", observationMs);
      report.observations.stopBefore.nativeCliProcesses = nativeCliProcesses;
      await pause(runOptions.stopAfterMs ?? 250);
      const beforeClickRequests = claudeProvider?.requests.map(request => ({ ...request })) || [];
      await click(browser, binding, stopLabel);
      report.observations.stopAction = stopLabel;
      report.observations.stopClickedAt = Date.now();
      const afterClick = await pause(300).then(() => domSnapshot(binding));
      report.observations.afterStopClick = afterClick;
      const expectedRunningProcesses = stopMode === "single" ? taskCount - 1 : 0;
      report.observations.nativeCliProcessesAfterClick = await until(() => {
        const processes = snapshotNativeCliProcesses(root);
        const running = processes.filter(process => process.state === "running").length;
        return processes.length >= taskCount && running === expectedRunningProcesses
          && processes.every(process => process.state !== "unobserved") ? processes : null;
      }, "页面停止对应的 Claude 原生进程状态", Math.max(10000, observationMs)).catch(() => snapshotNativeCliProcesses(root));
      const taskTextAfterClick = (afterClick.cards || []).flatMap(card => card.tasks || []).map(task => task.text);
      const taskRowsAfterClick = (afterClick.cards || []).flatMap(card => card.tasks || []);
      const selectedTaskMarker = taskRowsAfterClick[0]?.taskMarker || "";
      const runningTaskMarker = taskRowsAfterClick.find(task => /运行中|等待用户/.test(task.text))?.taskMarker || "";
      const stoppedTasksAfterClick = taskTextAfterClick.filter(text => /已停止|停止中/.test(text)).length;
      const activeTasksAfterClick = taskTextAfterClick.filter(text => /运行中|等待用户/.test(text)).length;
      const openRequestsAfterClick = claudeProvider?.requests.filter(request => !request.responseSent && !request.clientClosed).length || 0;
      const stopped = await until(async () => {
        const state = await domSnapshot(binding);
        const text = state.cards.map(card => card.text).join("\n");
        const enabledStop = state.cards.flatMap(card => card.buttons).some(button => button.text === stopLabel && !button.disabled);
        return !enabledStop && /已停止|停止中|失败/.test(text) ? state : null;
      }, "页面停止状态", Math.max(10000, observationMs)).catch(async error => ({ timeout: redactError(error), ...(await domSnapshot(binding).catch(() => ({}))) }));
      report.observations.stopAfter = stopped;
      await pause(Math.max(500, childDelayMs + 500));
      report.observations.nativeCliProcessesAfterDrain = snapshotNativeCliProcesses(root);
      const nativeProcessCount = processes => processes.filter(process => process.state === "running").length;
      report.observations.stopVerification = {
        mode: stopMode,
        sameRoundUnselectedTaskObserved: grantMode === "auto" && activeStopButtons >= 2,
        hadInFlightRequestBeforeClick: beforeClickRequests.some(request => !request.responseSent && !request.clientClosed),
        nativeProcessCountBeforeClick: nativeProcessCount(report.observations.stopBefore.nativeCliProcesses),
        nativeProcessCountAfterClick: nativeProcessCount(report.observations.nativeCliProcessesAfterClick),
        nativeProcessCountAfterDrain: nativeProcessCount(report.observations.nativeCliProcessesAfterDrain),
        nativeProcessTrackingComplete: report.observations.stopBefore.nativeCliProcesses.length >= taskCount
          && report.observations.stopBefore.nativeCliProcesses.every(process => process.state === "running")
          && report.observations.nativeCliProcessesAfterDrain.length >= taskCount
          && report.observations.nativeCliProcessesAfterDrain.every(process => process.state === "exited"),
        openRequestsAfterClick,
        stoppedTasksAfterClick,
        activeTasksAfterClick,
        selectedTaskMarker,
        runningTaskMarker,
        inFlightTaskMarkers,
        taskRequestEvidence: Object.fromEntries([...new Set(claudeProvider?.requests.map(request => request.taskMarker).filter(Boolean) || [])]
          .map(marker => [marker, claudeProvider.requests.filter(request => request.taskMarker === marker).map(request => ({
            clientClosed: request.clientClosed,
            responseSent: request.responseSent,
            lateResponseAttempted: request.lateResponseAttempted === true,
          }))])),
        requestsClosedByStop: claudeProvider?.requests.filter(request => request.clientClosed).length || 0,
        requestsCompletedAfterStop: claudeProvider?.requests.filter(request => request.responseSent && request.finishedAt > report.observations.stopClickedAt).length || 0,
        lateResponseAttemptsAfterStop: claudeProvider?.requests.filter(request => request.lateResponseAttempted && request.lateResponseAttemptedAt > report.observations.stopClickedAt).length || 0,
        pageStopped: !stopped.timeout && stopped.cards?.some(card => /已停止/.test(card.text)),
        lateResultIsolated: Boolean(claudeProvider?.requests.length) && (stopMode === "all"
          ? claudeProvider.requests.every(request => request.clientClosed && !request.responseSent
            && request.lateResponseAttempted && request.lateResponseAttemptedAt > report.observations.stopClickedAt)
          : claudeProvider.requests.some(request => request.clientClosed && !request.responseSent
            && request.lateResponseAttempted && request.lateResponseAttemptedAt > report.observations.stopClickedAt)
            && claudeProvider.requests.some(request => request.responseSent && request.finishedAt > report.observations.stopClickedAt)),
      };
      const verification = report.observations.stopVerification;
      const stopScopeVerified = stopMode === "all"
        ? verification.stoppedTasksAfterClick >= taskCount && verification.activeTasksAfterClick === 0
          && verification.requestsClosedByStop === claudeProvider?.requests.length
          && verification.nativeProcessTrackingComplete
          && verification.nativeProcessCountBeforeClick >= taskCount
          && verification.nativeProcessCountAfterClick === 0
        : verification.stoppedTasksAfterClick === 1 && verification.activeTasksAfterClick >= taskCount - 1
          && verification.openRequestsAfterClick > 0 && verification.requestsCompletedAfterStop > 0
          && verification.nativeProcessTrackingComplete
          && verification.nativeProcessCountBeforeClick >= taskCount
          && verification.nativeProcessCountAfterClick >= taskCount - 1
          && verification.nativeProcessCountAfterClick < verification.nativeProcessCountBeforeClick
          && verification.nativeProcessCountAfterDrain === 0
          && Boolean(verification.selectedTaskMarker) && Boolean(verification.runningTaskMarker)
          && verification.selectedTaskMarker !== verification.runningTaskMarker
          && verification.inFlightTaskMarkers.includes(verification.selectedTaskMarker)
          && verification.inFlightTaskMarkers.includes(verification.runningTaskMarker)
          && verification.taskRequestEvidence[verification.selectedTaskMarker]?.some(request => request.clientClosed
            && !request.responseSent && request.lateResponseAttempted)
          && verification.taskRequestEvidence[verification.runningTaskMarker]?.some(request => request.responseSent
            && !request.clientClosed);
      verification.passed = verification.hadInFlightRequestBeforeClick && stopScopeVerified
        && verification.requestsClosedByStop >= (stopMode === "all" ? taskCount : 1)
        && verification.pageStopped && verification.lateResultIsolated;
      report.observations.positivePathPassed = false;
      report.stopVerification = verification;
    } else {
      const expectsParentFinal = parentCli === "opencode" || (parentCli === "dsh" && ["claude", "dsh"].includes(targetCli));
      const settled = await until(async () => {
        const state = await domSnapshot(binding);
        const text = state.cards.map(card => card.text).join("\n");
        if (piScenario) {
          piCards = state.piCards;
          const terminal = piCards.some(card => card.errors.length || card.tasks.some(task => task.status === "已停止"));
          const accepted = dshProvider.requests.some(request => request.childResultCount > 0);
          return terminal || (accepted && !state.parentRunning && piCards.some(card => card.tasks.some(task => task.status === "已完成")))
            ? state : null;
        }
        if (parentCli === "opencode" && state.parentRunning) return null;
        if (expectsParentFinal && /已完成/.test(text) && !/失败/.test(text) && !state.parentFinalShown) return null;
        return /已完成|失败|已停止|PARENT_NO_DELEGATION|PARENT_RUN_FAILED|PARENT_CONTINUATION_FAILED|未提交可执行的委派请求/.test(text) ? state : null;
      }, "父子会话结果或停止状态", observationMs).catch(async error => ({
        timeout: redactError(error),
        waitMs: Date.now() - settledAt,
        ...(await domSnapshot(binding).catch(() => ({}))),
      }));
      if (!settled.waitMs) settled.waitMs = Date.now() - settledAt;
      report.observations.settlement = {
        waitMs: settled.waitMs,
        timeout: Boolean(settled.timeout),
        observationMs,
      };
      if (!piScenario) report.observations.finalCards = settled.cards || [];
      report.observations.parentFinalShown = settled.parentFinalShown === true;
      if (openCodeProvider) report.observations.parentFinalByMessage = await finalMessageCounts(binding);
    }
    report.processEvents = fs.existsSync(path.join(root, "host-events.jsonl"))
      ? fs.readFileSync(path.join(root, "host-events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
    report.runtimeEvents = readRuntimeEvents(root);
    if (!openCodeProvider) report.hostLogExcerpt = readHostLogExcerpt(root);
    report.parentTraceEvents = readParentTraceEvents(root);
    report.identityTrace = readIdentityTrace(root);
    report.diagnostics = piScenario ? null : delegationDiagnostics(report.processEvents, targetCli, report.parentTraceEvents, parentCli);
    if (stopMode === "none" && parentCli === "dsh" && targetCli === "claude") {
      const parents = report.diagnostics.parentTraceCorrelation;
      const bound = parents.find(event => event.event === "vibe-delegation-parent-bound");
      const card = report.observations.finalCards?.find(item => bound?.userMessageId
        && item.parentMessageId === bound.userMessageId);
      const childFinal = report.identityTrace.find(event => event.phase === "terminal-final" && event.childCli === "claude");
      const parentSessions = report.diagnostics.runnerIdentities
        .filter(event => event.role === "parent" && event.runnerCli === "dsh" && event.phase === "prompt-start")
        .map(event => event.threadId);
      const childSession = report.diagnostics.runnerIdentities.find(event => event.role === "child"
        && event.runnerCli === "claude" && event.phase === "session-start")?.nativeSessionId;
      const childResultsDelivered = dshProvider.requests.reduce((count, request) => count + request.childResultCount, 0);
      const verification = {
        anchoredCompletedTask: card?.tasks.filter(task => /已完成/.test(task.text)).length === 1
          && card.tasks.length === 1 && !/失败/.test(card.text),
        originalParent: Boolean(bound) && parents.every(event => event.tabId === bound.tabId
          && event.turnId === bound.turnId && event.userMessageId === bound.userMessageId),
        sameNativeParent: Boolean(childSession) && parentSessions.length >= 2 && parentSessions.every(sessionId =>
          sessionId && sessionId === parentSessions[0] && sessionId !== childSession),
        verifiedChildIdentity: childFinal?.registeredStrict === true && childFinal.finalEqualsNative
          && childFinal.finalEqualsTab && childFinal.tabEqualsLookup,
        childResultsDelivered,
        parentFinalShown: report.observations.parentFinalShown,
      };
      report.observations.positiveVerification = verification;
      if (!verification.anchoredCompletedTask || !verification.originalParent || !verification.sameNativeParent || !verification.verifiedChildIdentity
        || verification.childResultsDelivered !== 1 || !verification.parentFinalShown) {
        report.diagnostics.passed = false;
        report.diagnostics.firstFailure ||= "parent-result-return";
      }
    }
    if (stopMode === "none" && parentCli === "dsh" && targetCli === "dsh") {
      const { parentTrace, runnerIdentities } = report.diagnostics;
      const bound = parentTrace.find(event => event.event === "vibe-delegation-parent-bound")?.payload;
      const card = report.observations.finalCards?.find(item => item.parentMessageId === bound?.userMessageId);
      const starts = runnerIdentities.filter(event => event.runnerCli === "dsh" && event.phase === "prompt-start");
      const parents = starts.filter(event => event.role === "parent");
      const children = starts.filter(event => event.role === "child");
      const requests = dshProvider.requests;
      const tools = requests.filter(request => request.toolCount);
      const childRequests = requests.filter(request => request.childRequest);
      const verification = {
        explicitPageSelection: report.observations.target === "dsh" && report.observations.noDelegatedTargetProcessBeforeSend
          && bound?.authorization === "read" && /只读.*最多 1 次.*仅本轮/u.test(card?.text ?? ""),
        currentToolReceipts: tools.map(request => request.tool).join(",") === "vibe_get_options,vibe_run,vibe_wait"
          && tools.every(request => request.toolCount === 1)
          && tools[0].toolTarget === targetCli && tools[1].toolTarget === targetCli && tools[1].hasRevision && tools[2].hasTask,
        independentNativeSessions: Boolean(children.length === 1 && children[0].threadId && parents.length >= 2
          && parents.every(parent => parent.threadId && parent.threadId === parents[0].threadId && parent.threadId !== children[0].threadId)),
        oneChildExecution: report.diagnostics.childTurnStarted === 1 && report.diagnostics.childTurnCompleted === 1
          && childRequests.length === 1 && childRequests[0].effort === "high",
        originalParent: Boolean(bound?.userMessageId) && parentTrace.every(({ payload }) =>
          payload.tabId === bound.tabId && payload.turnId === bound.turnId && payload.userMessageId === bound.userMessageId),
        oneResultOnOriginalMessage: card?.tasks.length === 1 && /已完成.*VIBE_CHILD_OK/su.test(card.tasks[0].text)
          && requests.reduce((count, request) => count + request.childResultCount, 0) === 1,
        parentFinalShown: report.observations.parentFinalShown,
      };
      report.observations.positiveVerification = verification;
      if (!Object.values(verification).every(Boolean)) {
        report.diagnostics.passed = false;
        report.diagnostics.firstFailure ||= "dsh-child-result-return";
      }
    }
    if (!piScenario) report.observations.positivePathPassed = report.diagnostics.passed;
    }
  } catch (error) {
    report.errors.push(redactError(error));
    if (error instanceof SmokeFailure) report.failure = { stage: error.stage, reason: error.reason };
  } finally {
    if (piScenario) {
      // Snapshot before the lifecycle controller can stop any remaining child.
      try {
        const events = eventRecords(root);
        const parentTrace = readParentTraceEvents(root);
        report.diagnostics = piDelegationDiagnostics({
          events, parentTrace, cards: piCards, receipts: dshProvider?.piReceipts ?? [],
          providerRequests: piProvider?.requests ?? [], stop: piStop, stopMode, permission: runOptions.permission, selection: piSelection,
        });
        report.observations.positivePathPassed = report.diagnostics.passed && report.diagnostics.outcome === "completed";
        if (stopMode === "all") report.stopVerification = { passed: report.diagnostics.passed, ...report.diagnostics.pi };
        report.processEvents = [];
        report.parentTraceEvents = [];
        report.runtimeEvents = [];
        report.identityTrace = [];
        report.hostLogExcerpt = [];
      } catch (error) {
        report.errors.push(redactError(error));
      }
    }
    report.cleanup = await lifecycle.finish();
    try {
      if (!report.runtimeEvents) report.runtimeEvents = readRuntimeEvents(root);
      if (!openCodeProvider && !report.hostLogExcerpt) report.hostLogExcerpt = readHostLogExcerpt(root);
      if (openCodeProvider || !report.parentTraceEvents) report.parentTraceEvents = readParentTraceEvents(root);
      if (!report.identityTrace) report.identityTrace = readIdentityTrace(root);
      if (!report.diagnostics) {
        report.processEvents = eventRecords(root);
        report.diagnostics = delegationDiagnostics(report.processEvents, report.observations.target || null, report.parentTraceEvents, parentCli);
      }
    } catch (error) {
      report.errors.push(redactError(error));
    } finally {
      lifecycle.removeDirectories();
      report.rootRemoved = report.cleanup.rootRemoved;
      report.remainingOwnedProcesses = report.cleanup.remainingOwnedProcesses;
    }
    report.startupFailureStage = report.failure?.stage.startsWith("extension-host-") ? report.failure.stage
      : stage === "extension-host-launch" ? startupFailureStage(report) : null;
    if (report.errors.length) {
      report.diagnostics = {
        ...report.diagnostics, passed: false,
        firstFailure: report.observations.panelControls?.firstFailure
          ?? report.failure?.stage ?? stage ?? report.startupFailureStage ?? report.diagnostics?.firstFailure,
      };
    }
    if (claudeProvider) report.observations.claudeLoopback = {
      requestCount: claudeProvider.requests.length,
      requests: claudeProvider.requests.map(request => ({ model: request.model, effort: request.effort, promptLength: request.promptLength,
        clientClosed: request.clientClosed, responseSent: request.responseSent, lateResponseAttempted: request.lateResponseAttempted === true })),
    };
    if (claudeParentProvider) report.observations.claudeParentLoopback = {
      requestCount: claudeParentProvider.requests.length,
      requests: claudeParentProvider.requests,
    };
    if (dshProvider) report.observations.dshLoopback = {
      requestCount: dshProvider.requests.length,
      requests: panelPrompt ? dshProvider.requests.map(({ terminalReceipts, ...request }) => ({
        ...request, terminalStatuses: terminalReceipts.map(receipt => receipt.status),
      })) : dshProvider.requests,
    };
  }
  return parentCli === "opencode" ? openCodeScenarioReport(report, openCodeProvider, dshProvider) : report;
}

function openCodeManagedContinuations(events, dispatches, replies, providerEvents = []) {
  const sends = events.filter(event => event.kind === "openCodeManagedSend");
  const results = events.filter(event => event.kind === "openCodeManagedResult");
  const main = providerEvents.filter(event => event.request === "main");
  const count = sends.length;
  // Each managed POST must enclose one accepted main-model request and finish
  // inside the corresponding parent dispatch/reply interval in the host trace.
  const verified = count > 0 && count === dispatches.length && count === replies.length
    && count === results.length && count === main.length
    && new Set(sends.map(send => send.session)).size === 1
    && new Set(sends.map(send => send.message)).size === count
    && sends.every((send, index) => {
      const result = results[index];
      const reply = replies[index];
      const dispatch = dispatches[index];
      const request = main[index];
      return send.id === index + 1 && send.session > 0 && send.message > 0 && send.authenticated && send.hasPrompt
        && result.id === send.id && result.status === 200
        && reply.payload.iteration === dispatch.payload.iteration && reply.payload.status === "end" && !reply.payload.invalidFrame
        && Date.parse(dispatch.at) <= send.at && send.at <= request.at && request.at <= result.at
        && result.at <= Date.parse(reply.at) && request.modelMatchesRole && Boolean(request.reply);
    });
  return { submissions: count, responses: results.length, statuses: results.map(result => result.status), verified };
}

function openCodeScenarioReport(report, parentProvider, dshProvider) {
  const parentService = parentProvider?.snapshot();
  const childHttp = dshProvider?.httpSnapshot();
  const trace = report.parentTraceEvents ?? [];
  const bound = trace.find(event => event.event === "vibe-delegation-parent-bound")?.payload;
  const continued = trace.filter(event => event.event === "vibe-delegation-parent-continuation-check");
  const tools = trace.filter(event => event.event === "vibe-delegation-parent-tools")
    .flatMap(event => event.payload.responses ?? []);
  const dispatch = trace.filter(event => event.event === "vibe-delegation-parent-dispatch");
  const replies = trace.filter(event => event.event === "vibe-delegation-parent-reply");
  const firstHostError = trace.flatMap(({ at, event, payload }) => {
    const code = payload.responses?.find(response => response.code)?.code ?? payload.code;
    const rejectedReply = event === "vibe-delegation-parent-reply" && (payload.status !== "end" || payload.invalidFrame);
    const rejectedBinding = event === "vibe-delegation-parent-continuation-check"
      && (!payload.hasSession || payload.targetIsLocalSession || !payload.targetMatchesReply
        || !payload.targetMatchesOriginal || !payload.configMatches || !payload.configCurrent);
    return code || rejectedReply || rejectedBinding ? [{ at, event, iteration: payload.iteration,
      code: /^[A-Z][A-Z_]{1,79}$/u.test(code ?? "") ? code : rejectedReply ? "PARENT_REPLY_FAILED"
        : rejectedBinding ? "PARENT_CONTINUATION_CHECK_FAILED" : "HOST_ERROR" }] : [];
  })[0];
  const cards = report.observations.finalCards ?? [];
  const card = cards.find(item => bound?.userMessageId && item.parentMessageId === bound.userMessageId);
  const children = (report.diagnostics?.runnerIdentities ?? []).filter(event => event.role === "child"
    && event.runnerCli === "dsh" && event.phase === "prompt-start");
  const openCodeRuns = report.processEvents.filter(event => event.kind === "openCodeNativeRun");
  const managed = openCodeManagedContinuations(report.processEvents, dispatch, replies, parentService?.events);
  const childRequests = dshProvider?.requests.filter(request => request.childRequest) ?? [];
  const nativeChild = report.identityTrace?.find(event => event.childCli === "dsh" && event.phase === "terminal-final");
  const { emitted, firstDifference } = parentService ?? {};
  const verification = {
    explicitPageAuthorization: Boolean(bound?.authorization === "read" && report.observations.target === "dsh"
      && report.observations.beforeSend?.sendDisabled === false && report.observations.noDelegatedTargetProcessBeforeSend
      && /只读.*最多 1 次.*仅本轮/u.test(card?.text ?? "")),
    oneCurrentToolSequence: tools.map(tool => tool.tool).join(",") === "vibe_get_options,vibe_run,vibe_wait"
      && !tools.some(tool => tool.code) && emitted?.options === 1 && emitted.run === 1 && emitted.wait === 1,
    originalParent: Boolean(bound?.tabId && bound.turnId && bound.userMessageId && bound.cli === "opencode" && dispatch.length >= 4
      && trace.every(({ payload }) => payload.tabId === bound.tabId && payload.turnId === bound.turnId
        && payload.userMessageId === bound.userMessageId)),
    nativeParentContinuation: (managed.submissions || managed.responses ? managed.verified
      : openCodeRuns.length >= dispatch.length && openCodeRuns.filter(run => run.resumed).length >= dispatch.length - 1)
      && continued.length >= 3 && continued.every(({ payload }) =>
      payload.hasSession && !payload.targetIsLocalSession && payload.targetMatchesReply
        && payload.targetMatchesOriginal && payload.configMatches && payload.configCurrent),
    independentChildExecution: Boolean(children.length === 1 && children[0].threadId
      && nativeChild?.finalStatus === "end" && nativeChild.registeredStrict
      && nativeChild.finalEqualsNative && nativeChild.finalEqualsTab && nativeChild.tabEqualsLookup
      && report.diagnostics?.childTurnStarted === 1 && report.diagnostics.childTurnCompleted === 1
      && childRequests.length === 1 && childRequests[0].model === "fixture-parent-model"
      && childRequests[0].effort === "high"),
    oneTerminalResultOnOriginalMessage: Boolean(cards.length === 1 && card?.tasks.length === 1
      && /已完成.*VIBE_CHILD_OK/su.test(card.tasks[0].text) && !/失败|已停止/u.test(card.text)
      && parentService?.phase === "done" && emitted?.final === 1),
    oneFinalReplyOnOriginalMessage: report.observations.parentFinalShown === true
      && report.observations.parentFinalByMessage?.[bound?.userMessageId] === 1
      && Object.values(report.observations.parentFinalByMessage ?? {}).reduce((sum, count) => sum + count, 0) === 1
      && replies.at(-1)?.payload.status === "end" && !replies.at(-1)?.payload.invalidFrame
      && !report.observations.settlement?.timeout,
  };
  const failedHttp = Boolean(parentService?.http.firstHttpFailure || childHttp?.firstHttpFailure);
  const firstFailure = report.failure?.stage ?? firstHostError?.event ?? (failedHttp || firstDifference ? "loopback-fixture"
    : report.errors.length ? "smoke-exception"
      : Object.keys(verification).find(key => !verification[key]) ?? null);
  const aliases = new Map();
  function alias(id, kind) {
    if (!id) return undefined;
    const key = `${kind}:${id}`;
    if (!aliases.has(key)) aliases.set(key, `${kind}-${aliases.size + 1}`);
    return aliases.get(key);
  }
  const summarizedTrace = trace.map(({ at, event, payload }) => ({
    at, event, iteration: payload.iteration, status: payload.status, authorization: payload.authorization,
    tab: alias(payload.tabId, "tab"), turn: alias(payload.turnId, "turn"), message: alias(payload.userMessageId, "message"),
    tools: payload.tools, toolResults: payload.responses,
    nativeParentMatched: event === "vibe-delegation-parent-continuation-check"
      ? Boolean(payload.hasSession && !payload.targetIsLocalSession && payload.targetMatchesReply && payload.targetMatchesOriginal)
      : undefined,
  }));
  const { scenario, parentCli, targetCli, candidate, rootRemoved, cleanup, failure, startupFailureStage } = report;
  return { scenario, parentCli, targetCli, candidate, rootRemoved, cleanup, failure, startupFailureStage,
    errors: report.errors.map(() => failure?.reason ?? "smoke-exception"),
    diagnostics: { passed: firstFailure === null, firstFailure, firstHostError, verification, parentTrace: summarizedTrace },
    observations: {
      openCodeLoopback: parentService,
      dshLoopback: { http: childHttp, childRequests: childRequests.length,
        expectedModel: childRequests.length === 1 && childRequests[0].model === "fixture-parent-model",
        highEffort: childRequests.length === 1 && childRequests[0].effort === "high" },
      nativeOpenCodeRuns: openCodeRuns.length, nativeOpenCodeResumes: openCodeRuns.filter(run => run.resumed).length,
      managedOpenCode: managed,
      nativeDshChildStarts: children.length,
      childSession: alias(children[0]?.threadId, "child-session"),
      settlement: report.observations.settlement,
    },
  };
}

function smokeArguments(argv, env = process.env) {
  const keys = ["parent-cli", "target-cli", "scenarios", "claude-binary", "pi-binary", "opencode-binary", "synthetic-provider", "stop-mode",
    "grant-mode", "permission", "child-delay-ms", "candidate-root", "observation-ms", "stop-after-ms", "panel-controls"];
  const { values, tokens } = parseArgs({
    args: argv, options: Object.fromEntries(keys.map(key => [key, { type: "string" }])), tokens: true,
  });
  const seen = new Set();
  for (const { name } of tokens) {
    if (seen.has(name)) throw new Error(`重复的烟测参数: --${name}`);
    seen.add(name);
  }
  const parentCli = values["parent-cli"] ?? "codex";
  const targetOverride = values["target-cli"] ?? null;
  if (!cliNames.includes(parentCli)) throw new Error("不支持的父 CLI。");
  if (targetOverride !== null && !cliNames.includes(targetOverride)) throw new Error("不支持的目标 CLI。");
  const scenarios = (values.scenarios ?? "cross,same").split(",").map(value => value.trim());
  if (scenarios.some(scenario => !["cross", "same"].includes(scenario)) || new Set(scenarios).size !== scenarios.length) {
    throw new Error("烟测场景须为 cross、same 或两者各一次。");
  }
  const syntheticMode = values["synthetic-provider"] ?? "false";
  if (!["true", "false"].includes(syntheticMode)) throw new Error("--synthetic-provider 须为 true 或 false。");
  const syntheticProvider = syntheticMode === "true";
  const stopMode = values["stop-mode"] ?? "none";
  if (!["none", "single", "all"].includes(stopMode)) throw new Error("不支持的停止模式。");
  const grantMode = values["grant-mode"] ?? "explicit";
  if (!["explicit", "auto"].includes(grantMode)) throw new Error("不支持的授权模式。");
  const permission = values.permission ?? "read";
  if (!["read", "write"].includes(permission)) throw new Error("不支持的委派任务权限。");
  const coldRestartSetting = env.VIBE_COLD_RESTART ?? "0";
  if (!["0", "1", "completed"].includes(coldRestartSetting)) throw new Error("VIBE_COLD_RESTART 须为 0、1 或 completed。");
  const coldRestart = coldRestartSetting === "1";
  const completedRestart = coldRestartSetting === "completed";
  const panelSetting = values["panel-controls"] ?? "false";
  if (!["true", "false"].includes(panelSetting)) throw new Error("--panel-controls 须为 true 或 false。");
  const panelControls = panelSetting === "true";
  const milliseconds = (key, fallback, min) => {
    const raw = values[key] ?? String(fallback);
    const value = Number(raw);
    if (!/^[0-9]+$/u.test(raw) || value < min || value > 2147483647) throw new Error(`无效的 --${key}。`);
    return value;
  };
  const childDelayMs = milliseconds("child-delay-ms", stopMode === "none" ? 0 : 12000, 0);
  const observationMs = milliseconds("observation-ms", 60000, 1);
  const stopAfterMs = milliseconds("stop-after-ms", 250, 0);
  const usedTargets = scenarios.map(scenario => targetCliForScenario(parentCli, scenario, targetOverride));
  if (panelControls && !(parentCli === "dsh" && scenarios.length === 1 && scenarios[0] === "same"
    && (targetOverride === "dsh" || targetOverride === null) && syntheticProvider && grantMode === "explicit" && stopMode === "none"
    && permission === "read" && !coldRestart && !completedRestart)) {
    throw new Error("--panel-controls 仅支持 DSH→DSH same、显式只读授权和无冷重启场景，单项停止由页面执行。");
  }
  if ((coldRestart || completedRestart) && !(parentCli === "dsh" && targetOverride === "dsh" && scenarios.length === 1
    && scenarios[0] === "same" && syntheticProvider && grantMode === "explicit" && stopMode === "none" && permission === "read")) {
    throw new Error("VIBE_COLD_RESTART 仅支持 DSH→DSH same、显式只读授权和无停止场景。");
  }
  const piBinary = values["pi-binary"] ?? null;
  if (parentCli === "dsh" && usedTargets.includes("pi")) {
    if (!syntheticProvider || grantMode !== "explicit" || stopMode === "single"
      || (permission === "write" && stopMode !== "none")) {
      throw new Error("DSH→Pi 烟测需要合成模式和显式授权，写权限仅支持拒绝场景。");
    }
    if (!piBinary || !path.isAbsolute(piBinary) || !fs.existsSync(piBinary)) throw new Error("Pi CLI 需要有效的绝对路径 --pi-binary。");
  } else if (permission === "write") {
    throw new Error("写权限拒绝场景仅用于 DSH→Pi 合成烟测。");
  }
  const claudeBinary = values["claude-binary"] || null;
  const openCodeBinary = values["opencode-binary"] || null;
  if (parentCli === "opencode") {
    if (scenarios.length !== 1) throw new Error("OpenCode 父端需要单独使用 --scenarios cross。");
    validateOpenCodeScenario(scenarios[0], usedTargets[0], { syntheticProvider, grantMode, stopMode, permission, openCodeBinary });
  } else if (openCodeBinary) throw new Error("--opencode-binary 仅适用于 OpenCode 父端。");
  if (parentCli === "claude" || usedTargets.includes("claude")) {
    if (!claudeBinary || !fs.existsSync(claudeBinary)) throw new Error("Claude CLI 需要有效的 --claude-binary。");
    if (parentCli === "claude" && usedTargets.includes("dsh") && !syntheticProvider) {
      throw new Error("Claude→DSH smoke 需要显式 --synthetic-provider true，避免读取个人 CLI 档案");
    }
  }
  if (values["candidate-root"] === "") throw new Error("--candidate-root 须为非空路径。");
  const candidateRoot = path.resolve(values["candidate-root"] ?? repo);
  return { parentCli, targetOverride, scenarios, claudeBinary, openCodeBinary, piBinary, permission, candidateRoot, syntheticProvider,
    stopMode, grantMode, childDelayMs, observationMs, stopAfterMs, coldRestart, completedRestart, panelControls };
}

async function main() {
  const { parentCli, targetOverride, scenarios, claudeBinary, openCodeBinary, piBinary, permission, candidateRoot, syntheticProvider,
    stopMode, grantMode, childDelayMs, observationMs, stopAfterMs, coldRestart, completedRestart, panelControls } = smokeArguments(process.argv.slice(2));
  if (process.platform !== "darwin") throw new Error("该真实 Extension Development Host 烟测脚本要求 macOS VS Code 应用。");
  if (!fs.existsSync(executable)) throw new Error(`VS Code executable not found: ${executable}`);
  if (!fs.existsSync(path.join(candidateRoot, "dist", "extension.js"))) {
    throw new Error(`候选构建缺少 dist/extension.js: ${candidateRoot}`);
  }
  const command = parentCli === "opencode" ? { parentCli, targetCli: "dsh", scenarios, grantMode, stopMode }
    : process.argv.slice(2);
  const report = { date: taskDate, command, candidateRoot: candidateRoot === repo ? "workspace" : "isolated",
    syntheticProvider, coldRestart, completedRestart, panelControls, scenarios: [], availableExecutables: {}, startedAt: new Date().toISOString() };
  // Native version probes can read configuration before the isolated host exists.
  // Synthetic runs use installed-state evidence from the isolated Webview instead.
  if (!syntheticProvider) {
    for (const cli of cliNames) {
      const command = cli === "kimi-code" ? "kimi" : cli;
      try { report.availableExecutables[cli] = cp.execFileSync(command, ["--version"], { encoding: "utf8", timeout: 10000 }).trim().split(/\r?\n/)[0]; }
      catch { report.availableExecutables[cli] = null; }
    }
    if (parentCli === "claude" && claudeBinary) {
      report.availableExecutables.claude = cp.execFileSync(claudeBinary, ["--version"], { encoding: "utf8", timeout: 10000 }).trim().split(/\r?\n/)[0];
    }
  }
  fs.mkdirSync(dateRoot, { recursive: true });
  const baseRoot = fs.mkdtempSync(path.join(dateRoot, "v-"));
  const baseIdentity = fs.lstatSync(baseRoot, { bigint: true });
  try {
    for (const scenario of scenarios) report.scenarios.push(await runScenario(scenario, baseRoot, parentCli, candidateRoot, targetOverride, claudeBinary, {
      stopMode, grantMode, childDelayMs, syntheticProvider, observationMs, stopAfterMs, piBinary, permission, openCodeBinary, coldRestart, completedRestart, panelControls,
    }));
  } finally {
    report.baseRootRemoved = false;
    try {
      const current = fs.lstatSync(baseRoot, { bigint: true });
      if (current.isDirectory() && current.dev === baseIdentity.dev && current.ino === baseIdentity.ino
        && current.birthtimeNs === baseIdentity.birthtimeNs) {
        fs.rmdirSync(baseRoot);
        report.baseRootRemoved = true;
      }
    } catch (error) {
      if (error.code !== "ENOTEMPTY" && error.code !== "EEXIST") report.baseCleanupError = error.code || "unknown";
    }
  }
  report.finishedAt = new Date().toISOString();
  report.passed = report.baseRootRemoved && report.scenarios.length > 0 && report.scenarios.every(scenario =>
    scenario.cleanup?.passed === true && !scenario.errors.length && (stopMode === "none"
      ? scenario.diagnostics?.passed === true
      : scenario.stopVerification?.passed === true));
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
  return report;
}

if (require.main === module && (process.argv.includes("--help") || process.argv.includes("-h"))) {
  console.log("Usage: node scripts/vibe_cli_delegation_smoke.cjs --parent-cli <cli> --target-cli <cli> --scenarios cross --grant-mode explicit --stop-mode none --synthetic-provider true [--claude-binary <path>] [--pi-binary <path>] [--opencode-binary <path>] [--permission read|write] [--panel-controls true (DSH same)] --candidate-root <path>");
} else if (require.main === module) {
  main().catch(error => { console.error(redactError(error)); process.exitCode = 1; });
}

module.exports = { smokeDelegationPrompt, coldRestartCardHasOnlyUnknownTask, createClaudeParentLoopback, createDshLoopback, createOpenCodeLoopback, createPiLoopback, currentParentRejection, delegationDiagnostics, finalMessageCounts, locatePersistedParentSession, observeOpenCodeManagedRequests, observePanelControls, observePiRunner, openCodeScenarioReport, panelCloseReceipt, panelControlTask, piDelegationDiagnostics, prepareIsolation, resolveSmokeTempRoot, runScenario, sessionIndexSnapshot, smokeArguments, useSmokeNodeForReadOnlyDshMcp, watchPanelManagement };
