import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as TOML from "@iarna/toml";
import { buildCodexWorkspaceTrustConfigOverride } from "../../interactive/codexRuntimeConfig";

import {
  buildCodexAppServerArgs,
  buildCodexAppServerClientInfo,
  buildCodexAppServerConfig,
  buildCodexAppServerInitializeParams,
  buildCodexAppServerSandboxMode,
  buildCodexAppServerSandboxPolicy,
  buildCodexThreadOptions,
  buildCodexThreadParams,
  buildCodexTurnInput,
  buildCodexTurnStartParams,
  collectArgValues,
  createCodexTurnAssistantObserver,
  emitCodexVisibleErrorTrace,
  applyCodexReasoningDelta,
  commitCodexReasoningSnapshot,
  handleCodexItemEvent,
  handleCodexReasoningNotification,
  isCodexRetryProgressTraceKind,
  mapCodexReasoningEffort,
  pickArgValue,
  resolveCodexPackageVersionFromCommand,
  resolveCodexAssistantMessageContinuation,
  separateCodexReasoningItemDelta,
  shouldEmitItemTraceCandidate,
} from "../../interactive/codexRunnerRuntime";

test("visible Codex errors use an error trace kind", () => {
  const traces: Array<{ content: string; kind?: string; merge?: boolean }> = [];

  emitCodexVisibleErrorTrace((content, kind, meta) => {
    traces.push({ content, kind, merge: meta?.merge });
  }, "unexpected status 402 Payment Required");

  assert.deepEqual(traces, [{
    content: "error\nunexpected status 402 Payment Required",
    kind: "error",
    merge: false,
  }]);
});

test("immediate thread unload is explicit and takes precedence over conflicting overrides", () => {
  const overrides = ["model=\"gpt-5\"", "thread_unload_delay_secs=90", "features.multi_agent=true"];
  const compatible = buildCodexAppServerArgs(overrides, { requestUserInputEnabled: true });
  assert.deepEqual(buildCodexAppServerArgs(overrides, {
    requestUserInputEnabled: true, immediateThreadUnload: false,
  }), compatible);
  const enabled = buildCodexAppServerArgs(overrides, {
    requestUserInputEnabled: true, immediateThreadUnload: true,
  });
  assert.deepEqual(enabled, [
    "app-server", "--enable", "default_mode_request_user_input",
    "-c", "model=\"gpt-5\"", "-c", "thread_unload_delay_secs=90", "-c", "features.multi_agent=true",
    "-c", "thread_unload_delay_secs=0", "--listen", "stdio://",
  ]);
  assert.deepEqual(overrides, ["model=\"gpt-5\"", "thread_unload_delay_secs=90", "features.multi_agent=true"]);
});

test("only non-error Codex traces count as retry recovery progress", () => {
  assert.equal(isCodexRetryProgressTraceKind("error"), false);
  assert.equal(isCodexRetryProgressTraceKind("thinking"), false);
  assert.equal(isCodexRetryProgressTraceKind("normal"), true);
  assert.equal(isCodexRetryProgressTraceKind(undefined), true);
});

test("argument helpers parse first values, repeated values, and flags", () => {
  const args = ["--model", "gpt-5", "--add-dir", " a ", "--add-dir", "b", "--image", "img.png"];

  assert.equal(pickArgValue(args, ["--model", "-m"]), "gpt-5");
  assert.equal(pickArgValue(args, ["--missing"]), null);
  assert.deepEqual(collectArgValues(args, ["--add-dir"]), [" a ", "b"]);
});

test("buildCodexThreadOptions preserves CLI behavior and plan overrides", () => {
  assert.deepEqual(
    buildCodexThreadOptions(
      [
        "--model",
        "ignored",
        "--ask-for-approval",
        "on-request",
        "--sandbox",
        "workspace-write",
        "--add-dir",
        " /tmp/extra ",
        "--enable",
        "web_search_request",
      ],
      "/repo",
      "high",
      "coding",
      "gpt-5"
    ),
    {
      workingDirectory: "/repo",
      skipGitRepoCheck: true,
      modelReasoningEffort: "high",
      model: "gpt-5",
      approvalPolicy: "on-request",
      sandboxMode: "workspace-write",
      additionalDirectories: ["/tmp/extra"],
      webSearchEnabled: true,
      webSearchMode: "live",
      networkAccessEnabled: true,
    }
  );

  assert.deepEqual(
    buildCodexThreadOptions(
      ["--dangerously-bypass-approvals-and-sandbox"],
      "/repo",
      "medium",
      "plan",
      null
    ),
    {
      workingDirectory: "/repo",
      skipGitRepoCheck: true,
      modelReasoningEffort: "medium",
      approvalPolicy: "untrusted",
      sandboxMode: "read-only",
    }
  );
});

test("app server passes the exact workspace as one project key in a TOML value", () => {
  for (const cwd of ['/work/with.dot/quote"=dir', String.raw`C:\work\with.dot\space dir`, String.raw`\\server\share\with.dot`]) {
    const args = buildCodexAppServerArgs([buildCodexWorkspaceTrustConfigOverride(cwd)]);
    assert.deepEqual(args.slice(0, 2), ["app-server", "-c"]);
    assert.deepEqual(args.slice(3), ["--listen", "stdio://"]);
    const [key, ...value] = args[2].split("=");
    assert.equal(key, "projects");
    assert.deepEqual(TOML.parse(`projects=${value.join("=")}`), {
      projects: { [cwd]: { trust_level: "trusted" } },
    });
  }
});

test("app server builders produce stable config, args, input, and sandbox policies", () => {
  assert.equal(mapCodexReasoningEffort("on"), "low");
  assert.equal(mapCodexReasoningEffort("xhigh"), "xhigh");
  assert.equal(mapCodexReasoningEffort("ultra"), "ultra");
  assert.equal(mapCodexReasoningEffort("max"), "max");
  assert.deepEqual(
    buildCodexAppServerArgs(['projects={ "/repo" = { trust_level = "trusted" } }']),
    [
      "app-server",
      "-c",
      'projects={ "/repo" = { trust_level = "trusted" } }',
      "--listen",
      "stdio://",
    ]
  );
  assert.deepEqual(
    buildCodexAppServerArgs([], { requestUserInputEnabled: true }),
    [
      "app-server",
      "--enable",
      "default_mode_request_user_input",
      "--listen",
      "stdio://",
    ]
  );
  assert.deepEqual(
    buildCodexTurnInput("prompt", ["", " /tmp/a.png "]),
    [
      { type: "text", text: "prompt", text_elements: [] },
      { type: "localImage", path: "/tmp/a.png" },
    ]
  );
  assert.deepEqual(
    buildCodexAppServerConfig({ webSearchEnabled: true }),
    {
      agents: { job_max_runtime_seconds: 86400 },
      model_reasoning_summary: "detailed",
      web_search: "live",
    }
  );
  assert.equal(buildCodexAppServerSandboxMode("invalid"), "workspace-write");
  assert.deepEqual(
    buildCodexAppServerSandboxPolicy({
      sandboxMode: "workspace-write",
      workingDirectory: "/repo",
      additionalDirectories: ["/repo", "/extra", ""],
      networkAccessEnabled: true,
    }),
    {
      type: "workspaceWrite",
      writableRoots: ["/repo", "/extra"],
      readOnlyAccess: { type: "fullAccess" },
      networkAccess: true,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    }
  );
  assert.deepEqual(
    buildCodexAppServerSandboxPolicy({ sandboxMode: "danger-full-access" }),
    { type: "dangerFullAccess" }
  );
});

test("leaves Codex implicit-subagent capability to the target CLI configuration", () => {
  assert.deepEqual(buildCodexAppServerArgs(), ["app-server", "--listen", "stdio://"]);
  for (const input of [{}, { webSearchEnabled: true }, { webSearchEnabled: false }]) {
    const config = buildCodexAppServerConfig(input);
    assert.equal(Object.prototype.hasOwnProperty.call(config, "features"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(config, "multi_agent"), false);
  }
});

test("request builders produce initialize, thread, and turn params", () => {
  const options = {
    workingDirectory: "/repo",
    model: "gpt-5",
    modelProvider: "gateway",
    modelReasoningEffort: "high",
    approvalPolicy: "on-request",
    sandboxMode: "workspace-write",
    additionalDirectories: ["/extra"],
    webSearchEnabled: true,
  };

  assert.deepEqual(buildCodexAppServerInitializeParams("/missing/codex"), {
    clientInfo: {
      name: "codex",
      title: "Codex",
      version: "0.0.0",
    },
    capabilities: {
      experimentalApi: false,
      requestAttestation: false,
      optOutNotificationMethods: [],
    },
  });
  assert.deepEqual(buildCodexAppServerInitializeParams("/missing/codex", { requestUserInputEnabled: true }), {
    clientInfo: {
      name: "codex",
      title: "Codex",
      version: "0.0.0",
    },
    capabilities: {
      experimentalApi: true,
      requestAttestation: false,
      optOutNotificationMethods: [],
    },
  });
  assert.deepEqual(buildCodexThreadParams(options), {
    cwd: "/repo",
    sandbox: "workspace-write",
    config: {
      agents: { job_max_runtime_seconds: 86400 },
      model_reasoning_summary: "detailed",
      web_search: "live",
    },
    experimentalRawEvents: false,
    model: "gpt-5",
    modelProvider: "gateway",
    approvalPolicy: "on-request",
  });
  assert.deepEqual(buildCodexTurnStartParams("thread-1", "prompt", [" /tmp/a.png "], options), {
    threadId: "thread-1",
    input: [
      { type: "text", text: "prompt", text_elements: [] },
      { type: "localImage", path: "/tmp/a.png" },
    ],
    cwd: "/repo",
    sandboxPolicy: {
      type: "workspaceWrite",
      writableRoots: ["/repo", "/extra"],
      readOnlyAccess: { type: "fullAccess" },
      networkAccess: false,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    },
    model: "gpt-5",
    effort: "high",
    approvalPolicy: "on-request",
  });
});

test("client info resolves package version near command path and falls back", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-runtime-"));
  try {
    const packageDir = path.join(dir, "node_modules", "@openai", "codex", "bin");
    fs.mkdirSync(packageDir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "node_modules", "@openai", "codex", "package.json"),
      JSON.stringify({ name: "@openai/codex", version: "1.2.3" })
    );
    const commandPath = path.join(packageDir, "codex.js");
    fs.writeFileSync(commandPath, "#!/usr/bin/env node\n");

    assert.equal(resolveCodexPackageVersionFromCommand(commandPath), "1.2.3");
    assert.deepEqual(buildCodexAppServerClientInfo(commandPath), {
      name: "codex",
      title: "Codex",
      version: "1.2.3",
    });
    assert.deepEqual(buildCodexAppServerClientInfo(path.join(dir, "missing")), {
      name: "codex",
      title: "Codex",
      version: "0.0.0",
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("item event helper emits completed assistant snapshots, traces, todos, and deduped command output", () => {
  const assistant: Array<{ chunk: string; final?: boolean; snapshot?: boolean; kind?: string }> = [];
  const traces: Array<{ content: string; kind?: string }> = [];
  const todos: { text: string; done: boolean }[][] = [];
  const assistantBuffers = new Map<string, string>([["msg-1", "hello"]]);
  const emittedTraceContents = new Map<string, string>();
  const handlers = {
    onAssistantDelta: (chunk: string, meta?: { codexFinalAnswer?: boolean; assistantItemSnapshot?: boolean; kind?: "thinking" }) => {
      assistant.push({ chunk, final: meta?.codexFinalAnswer, snapshot: meta?.assistantItemSnapshot, kind: meta?.kind });
    },
    onTrace: (content: string, kind?: string) => {
      traces.push({ content, kind });
    },
    onTaskListUpdate: (items: { text: string; done: boolean }[]) => {
      todos.push(items);
    },
  };
  const visibleErrors: string[] = [];

  handleCodexItemEvent({
    eventType: "item.completed",
    rawItem: { type: "agent_message", id: "msg-1", text: "hello world", phase: "final_answer" },
    assistantBuffers,
    emittedTraceContents,
    handlers,
    onVisibleError: (message) => visibleErrors.push(message),
    formatCollabToolFailure: (failure) => `failed ${failure.tool}`,
  });
  handleCodexItemEvent({
    eventType: "item.completed",
    rawItem: {
      type: "agent_message",
      id: "msg-deepseek",
      message: "Hi! I'm ready to help with the `sinitek-ai-vscode-cli` repo.",
      phase: null,
    },
    assistantBuffers,
    emittedTraceContents,
    handlers,
    onVisibleError: (message) => visibleErrors.push(message),
    formatCollabToolFailure: (failure) => `failed ${failure.tool}`,
  });
  handleCodexItemEvent({
    eventType: "item.completed",
    rawItem: { type: "reasoning", text: [{ text: "Think\n\n<!-- -->" }] },
    assistantBuffers,
    emittedTraceContents,
    handlers,
    onVisibleError: (message) => visibleErrors.push(message),
    formatCollabToolFailure: (failure) => `failed ${failure.tool}`,
  });
  handleCodexItemEvent({
    eventType: "item.completed",
    rawItem: { type: "todo_list", items: [{ text: "Ship", status: "completed" }] },
    assistantBuffers,
    emittedTraceContents,
    handlers,
    onVisibleError: (message) => visibleErrors.push(message),
    formatCollabToolFailure: (failure) => `failed ${failure.tool}`,
  });
  const commandItem = {
    type: "command_execution",
    id: "cmd-1",
    command: "npm test",
    aggregated_output: "ok",
    exit_code: 0,
  };
  handleCodexItemEvent({
    eventType: "item.completed",
    rawItem: commandItem,
    assistantBuffers,
    emittedTraceContents,
    handlers,
    onVisibleError: (message) => visibleErrors.push(message),
    formatCollabToolFailure: (failure) => `failed ${failure.tool}`,
  });
  handleCodexItemEvent({
    eventType: "item.completed",
    rawItem: commandItem,
    assistantBuffers,
    emittedTraceContents,
    handlers,
    onVisibleError: (message) => visibleErrors.push(message),
    formatCollabToolFailure: (failure) => `failed ${failure.tool}`,
  });

  assert.deepEqual(assistant, [
    { chunk: "hello world", final: true, snapshot: true, kind: undefined },
    { chunk: "Hi! I'm ready to help with the `sinitek-ai-vscode-cli` repo.", final: undefined, snapshot: true, kind: undefined },
    { chunk: "Think", final: undefined, snapshot: undefined, kind: "thinking" },
  ]);
  assert.equal(assistantBuffers.get("msg-1"), "hello world");
  assert.deepEqual(todos, [[{ text: "Ship", done: true }]]);
  assert.equal(traces.filter((trace) => trace.kind === "thinking").length, 0);
  assert.equal(traces.filter((trace) => trace.content.includes("npm test")).length, 1);
  assert.deepEqual(visibleErrors, []);
});

test("completed assistant snapshots skip unchanged identity text and preserve changed and independent items", () => {
  const emitted: Array<{ text: string; identity?: string; snapshot?: boolean; final?: boolean }> = [];
  const completedPhases: unknown[] = [];
  const completedAssistantItems = new Set<string>();
  const options = {
    eventType: "item.completed" as const,
    threadId: "thread-a",
    primaryThreadId: "thread-a",
    assistantBuffers: new Map<string, string>(),
    completedAssistantItems,
    emittedTraceContents: new Map<string, string>(),
    handlers: {
      onAssistantDelta: (text: string, meta?: { assistantItemIdentity?: string; assistantItemSnapshot?: boolean; codexFinalAnswer?: boolean }) => {
        emitted.push({ text, identity: meta?.assistantItemIdentity, snapshot: meta?.assistantItemSnapshot, final: meta?.codexFinalAnswer });
      },
      onTrace: () => {},
      onTaskListUpdate: () => {},
      onPrimaryAgentMessageCompleted: (phase: unknown) => completedPhases.push(phase),
    },
    onVisibleError: () => assert.fail("unexpected item error"),
    formatCollabToolFailure: () => "unexpected collaboration failure",
  };
  const items = [
    { turnId: "turn-a", item: { type: "agent_message", id: "short", text: "x" } },
    { turnId: "turn-a", item: { type: "agent_message", id: "rewrite", text: "prefix new middle suffix" } },
    { turnId: "turn-a", item: { type: "agent_message", id: "unstreamed", text: "full snapshot only" } },
    { turnId: "turn-a", item: { type: "agent_message", id: "same", text: "same", phase: "final_answer" } },
    { turnId: "turn-b", item: { type: "agent_message", id: "same", text: "same" } },
    { turnId: "turn-a", item: { type: "agent_message", id: "special", text: "雪😀\\\"\n" } },
  ];
  options.assistantBuffers.set("short", "previously longer");
  options.assistantBuffers.set("rewrite", "prefix old middle suffix");
  options.assistantBuffers.set("same", "same");
  options.assistantBuffers.set(JSON.stringify(["thread-a", "turn-a", "same"]), "same");
  items.forEach(({ turnId, item }) => handleCodexItemEvent({ ...options, turnId, rawItem: item }));

  assert.deepEqual(emitted.map((event) => event.text), [
    "x",
    "prefix new middle suffix",
    "full snapshot only",
    "",
    "same",
    "雪😀\\\"\n",
  ]);
  assert.equal(emitted[0]?.identity, JSON.stringify(["thread-a", "turn-a", "short"]));
  assert.equal(emitted[4]?.identity, JSON.stringify(["thread-a", "turn-b", "same"]));
  assert.equal(emitted[3]?.snapshot, undefined);
  assert.equal(emitted[3]?.final, true);
  assert.equal(completedPhases[3], "final_answer");
  assert.equal(completedAssistantItems.size, items.length);
});

test("completed assistant snapshots preserve text when item identity is unavailable", () => {
  const emitted: Array<{ text: string; snapshot?: boolean; final?: boolean }> = [];
  const completedPhases: unknown[] = [];
  handleCodexItemEvent({
    eventType: "item.completed",
    rawItem: { type: "agent_message", phase: "final_answer", text: "final-only" },
    threadId: "thread-without-item-id",
    primaryThreadId: "thread-without-item-id",
    turnId: "turn-without-item-id",
    assistantBuffers: new Map(),
    completedAssistantItems: new Set(),
    emittedTraceContents: new Map(),
    handlers: {
      onAssistantDelta: (text, meta) => emitted.push({
        text,
        snapshot: meta?.assistantItemSnapshot,
        final: meta?.codexFinalAnswer,
      }),
      onTrace: () => {},
      onTaskListUpdate: () => {},
      onPrimaryAgentMessageCompleted: (phase) => completedPhases.push(phase),
    },
    onVisibleError: () => assert.fail("unexpected item error"),
    formatCollabToolFailure: () => "unexpected collaboration failure",
  });

  assert.deepEqual(emitted, [{ text: "final-only", snapshot: true, final: true }]);
  assert.deepEqual(completedPhases, ["final_answer"]);
});

test("completed snapshots propagate final state without repeating an unchanged item", () => {
  const emitted: Array<{ text: string; itemId?: string; snapshot?: boolean; final?: boolean }> = [];
  const event = {
    eventType: "item.completed" as const,
    rawItem: { type: "agent_message", id: "answer", phase: "final_answer", text: "parent final" },
    threadId: "thread-final-state",
    primaryThreadId: "thread-final-state",
    turnId: "turn-final-state",
    assistantBuffers: new Map([[JSON.stringify(["thread-final-state", "turn-final-state", "answer"]), "parent final"]]),
    completedAssistantItems: new Set<string>(),
    emittedTraceContents: new Map(),
    handlers: {
      onAssistantDelta: (text: string, meta?: { assistantItemId?: string; assistantItemSnapshot?: boolean; codexFinalAnswer?: boolean }) => emitted.push({
        text,
        itemId: meta?.assistantItemId,
        snapshot: meta?.assistantItemSnapshot,
        final: meta?.codexFinalAnswer,
      }),
      onTrace: () => {},
      onTaskListUpdate: () => {},
    },
    onVisibleError: () => assert.fail("unexpected item error"),
    formatCollabToolFailure: () => "unexpected collaboration failure",
  };
  handleCodexItemEvent({ ...event, rawItem: { ...event.rawItem, id: "empty", text: "" } });
  handleCodexItemEvent(event);
  handleCodexItemEvent(event);

  assert.deepEqual(emitted, [{ text: "", itemId: "answer", snapshot: undefined, final: true }]);
});

test("item event helper keeps child-thread output out of the parent assistant stream", () => {
  const assistant: string[] = [];
  const subagents: Array<{ threadId: string; status: string; delta?: string; error?: string }> = [];
  const assistantBuffers = new Map<string, string>([["child-1:msg-1", "hello"]]);
  const handlers = {
    onAssistantDelta: (chunk: string) => assistant.push(chunk),
    onSubagentUpdate: (update: { threadId: string; status: string; delta?: string; error?: string }) => {
      subagents.push(update);
    },
    onTrace: () => {},
    onTaskListUpdate: () => {},
  };

  handleCodexItemEvent({
    eventType: "item.completed",
    rawItem: { type: "agentMessage", id: "msg-1", text: "hello child", phase: "final_answer" },
    threadId: "child-1",
    primaryThreadId: "parent",
    assistantBuffers,
    emittedTraceContents: new Map(),
    handlers,
    onVisibleError: () => assert.fail("child errors must not fail the parent turn"),
    formatCollabToolFailure: () => "failed",
  });

  assert.deepEqual(assistant, []);
  assert.deepEqual(subagents, [{ threadId: "child-1", status: "running", delta: " child" }]);
  assert.equal(assistantBuffers.has("child-1:msg-1"), false);
});

test("Codex assistant observer forwards only explicit final-answer metadata", () => {
  const emitted: Array<{ chunk: string; final?: boolean }> = [];
  const observer = createCodexTurnAssistantObserver((chunk, meta) => {
    emitted.push({ chunk, final: meta?.codexFinalAnswer });
  });

  observer.emit("Commentary answer");
  observer.emit("Explicit final", { codexFinalAnswer: true });

  assert.equal("promoteCommentaryOnCompletedTurn" in observer, false);
  assert.equal(observer.promoteUnspecifiedFinalOnCompletedTurn(), false);
  assert.deepEqual(emitted, [
    { chunk: "Commentary answer", final: undefined },
    { chunk: "Explicit final", final: true },
  ]);
});

test("Codex assistant observer promotes phase-null completed replies without later tools", () => {
  const emitted: Array<{ chunk: string; final?: boolean }> = [];
  const observer = createCodexTurnAssistantObserver((chunk, meta) => {
    emitted.push({ chunk, final: meta?.codexFinalAnswer });
  });

  observer.emit("Hi! I'm ready to help with the `sinitek-ai-vscode-cli` repo.");
  observer.observeAgentMessagePhase(null);

  assert.equal(observer.promoteUnspecifiedFinalOnCompletedTurn(), true);
  assert.deepEqual(emitted, [
    { chunk: "Hi! I'm ready to help with the `sinitek-ai-vscode-cli` repo.", final: undefined },
    { chunk: "", final: true },
  ]);
});

test("Codex assistant observer does not promote commentary or tool-followed unspecified replies", () => {
  const commentary: Array<{ chunk: string; final?: boolean }> = [];
  const commentaryObserver = createCodexTurnAssistantObserver((chunk, meta) => {
    commentary.push({ chunk, final: meta?.codexFinalAnswer });
  });
  commentaryObserver.emit("Hi! 我在这里，随时可以帮你处理这个工作区的任务。");
  commentaryObserver.observeAgentMessagePhase("commentary");
  assert.equal(commentaryObserver.promoteUnspecifiedFinalOnCompletedTurn(), false);
  assert.equal(commentary.some((item) => item.final === true), false);

  const toolFollowed: Array<{ chunk: string; final?: boolean }> = [];
  const toolObserver = createCodexTurnAssistantObserver((chunk, meta) => {
    toolFollowed.push({ chunk, final: meta?.codexFinalAnswer });
  });
  toolObserver.emit("I'll inspect the repo next.");
  toolObserver.observeAgentMessagePhase(null);
  toolObserver.observeToolActivity();
  assert.equal(toolObserver.promoteUnspecifiedFinalOnCompletedTurn(), false);
  assert.equal(toolFollowed.some((item) => item.final === true), false);

  const thinkingOnly = createCodexTurnAssistantObserver(() => undefined);
  thinkingOnly.observeAgentMessagePhase(null);
  assert.equal(thinkingOnly.promoteUnspecifiedFinalOnCompletedTurn(), false);
});

test("trace candidate helper rejects blanks and repeated item content", () => {
  const emitted = new Map<string, string>();

  assert.equal(shouldEmitItemTraceCandidate(emitted, "command_execution", "1", ""), false);
  assert.equal(shouldEmitItemTraceCandidate(emitted, "command_execution", "1", "ok"), true);
  assert.equal(shouldEmitItemTraceCandidate(emitted, "command_execution", "1", "ok"), false);
  assert.equal(shouldEmitItemTraceCandidate(emitted, "", "", "ok"), true);
});

test("Codex thread config requests a detailed reasoning summary for every model", () => {
  assert.equal(
    buildCodexAppServerConfig({ model: "grok-4.7" }).model_reasoning_summary,
    "detailed",
  );
  assert.equal(
    buildCodexAppServerConfig({ model: "gpt-5.6" }).model_reasoning_summary,
    "detailed",
  );
  assert.equal(
    buildCodexAppServerConfig({}).model_reasoning_summary,
    "detailed",
  );
});

test("thinking deltas stay on the same reasoning item after a tool bubble", () => {
  const messages = [
    { id: "think-1", role: "assistant", kind: "thinking" },
    { id: "trace-1", role: "trace", kind: "normal" },
  ];
  assert.deepEqual(resolveCodexAssistantMessageContinuation({
    messages,
    activeMessageId: "think-1",
    activeThinkingMessageId: "think-1",
    activeThinkingItemId: "rs-1",
    kind: "thinking",
    reasoningItemId: "rs-1",
  }), {
    reuseMessageId: "think-1",
    thinkingMessageId: "think-1",
    thinkingItemId: "rs-1",
  });
  assert.deepEqual(resolveCodexAssistantMessageContinuation({
    messages,
    activeMessageId: "think-1",
    activeThinkingMessageId: "think-1",
    activeThinkingItemId: "rs-1",
    kind: "thinking",
    reasoningItemId: "rs-2",
  }), {
    thinkingItemId: "rs-2",
  });
  assert.deepEqual(resolveCodexAssistantMessageContinuation({
    messages,
    activeMessageId: "think-1",
    activeThinkingMessageId: "think-1",
    activeThinkingItemId: "rs-1",
    kind: "normal",
  }), {
    thinkingMessageId: "think-1",
    thinkingItemId: "rs-1",
  });
});

test("reasoning deltas buffer blank prefixes until visible text arrives", () => {
  const blank = applyCodexReasoningDelta(undefined, " \n\t");
  assert.equal(blank.delta, "");
  assert.equal(blank.state.raw, " \n\t");
  assert.equal(blank.state.emitted, "");
  assert.equal(commitCodexReasoningSnapshot(blank.state, "").delta, "");

  const visible = applyCodexReasoningDelta(blank.state, "Inspecting the renderer.");
  assert.equal(visible.delta, " \n\tInspecting the renderer.");
  const separator = applyCodexReasoningDelta(visible.state, "\n\n");
  assert.equal(separator.delta, "\n\n");
  assert.equal(separator.state.emitted, " \n\tInspecting the renderer.\n\n");
});

test("reasoning item changes separate adjacent Markdown emphasis runs", () => {
  const delta = "**Inspecting tooltip conventions**";
  assert.equal(separateCodexReasoningItemDelta({
    previousContent: "**Sizing tooltip for scripts**",
    previousReasoningItemId: "reasoning-1",
    nextReasoningItemId: "reasoning-2",
    delta,
  }), `\n\n${delta}`);
  assert.equal(separateCodexReasoningItemDelta({
    previousContent: "**Sizing tooltip for scripts**\n",
    previousReasoningItemId: "reasoning-1",
    nextReasoningItemId: "reasoning-2",
    delta,
  }), delta);
  assert.equal(separateCodexReasoningItemDelta({
    previousContent: "**Sizing tooltip for scripts**",
    previousReasoningItemId: "reasoning-1",
    nextReasoningItemId: "reasoning-1",
    delta,
  }), delta);
});

test("empty reasoning snapshots never create assistant messages", () => {
  const reasoningBuffers = new Map();
  const handlers = {
    onAssistantDelta: () => assert.fail("empty reasoning must not create a bubble"),
    onTrace: () => assert.fail("empty reasoning must not create a trace"),
    onTaskListUpdate: () => {},
  };
  handleCodexReasoningNotification({
    method: "item/reasoning/summaryPartAdded",
    params: { threadId: "parent", itemId: "rs-empty" },
    primaryThreadId: "parent",
    reasoningBuffers,
    handlers,
  });
  handleCodexReasoningNotification({
    method: "item/reasoning/summaryTextDelta",
    params: { threadId: "parent", itemId: "rs-empty", delta: " \n" },
    primaryThreadId: "parent",
    reasoningBuffers,
    handlers,
  });
  handleCodexItemEvent({
    eventType: "item.completed",
    rawItem: { type: "reasoning", id: "rs-empty", summary: [], text: [] },
    threadId: "parent",
    primaryThreadId: "parent",
    assistantBuffers: new Map(),
    reasoningBuffers,
    emittedTraceContents: new Map(),
    handlers,
    onVisibleError: () => assert.fail("empty reasoning is not an error"),
    formatCollabToolFailure: () => "failed",
  });
  assert.equal(reasoningBuffers.size, 0);
});

test("reasoning deltas concatenate without extra newlines and ignore leaked final_answer snapshots", () => {
  const first = applyCodexReasoningDelta(undefined, "Ah! This is likely the root cause:");
  assert.equal(first.delta, "Ah! This is likely the root cause:");
  const second = applyCodexReasoningDelta(first.state, "\nLet me inspect the table CSS.");
  assert.equal(second.delta, "\nLet me inspect the table CSS.");
  const leaked = applyCodexReasoningDelta(second.state, "\n[final_answer]已修复审计日志和性能观测页面的表格宽度问题。\n\n1.");
  assert.equal(leaked.delta, "");
  assert.equal(leaked.state.closed, true);
  assert.equal(leaked.state.emitted, "Ah! This is likely the root cause:\nLet me inspect the table CSS.");

  const snapshot = commitCodexReasoningSnapshot(
    leaked.state,
    "Ah! This is likely the root cause:\n[final_answer]已修复审计日志和性能观测页面的表格宽度问题。",
  );
  assert.equal(snapshot.delta, "");
  assert.equal(snapshot.state.emitted, leaked.state.emitted);
});

test("completed reasoning snapshot emits thinking without replacing a longer streamed buffer", () => {
  const streamed = applyCodexReasoningDelta(undefined, "The wrapper min-width is 1420px, so overflow is clipped.");
  const snapshot = commitCodexReasoningSnapshot(streamed.state, "The wrapper min-width is 1420px...");
  assert.equal(snapshot.delta, "");
  assert.equal(snapshot.state.emitted, "The wrapper min-width is 1420px, so overflow is clipped.");

  const fresh = commitCodexReasoningSnapshot(
    undefined,
    "There's a test file.\n[final_answer]已修复审计日志页面表格在窄屏下无法横向滚动的问题。",
  );
  assert.equal(fresh.delta, "There's a test file.");
});

test("reasoning notifications stream thinking and skip truncated completed items", () => {
  const assistant: Array<{ chunk: string; kind?: string }> = [];
  const reasoningBuffers = new Map();
  const handlers = {
    onAssistantDelta: (chunk: string, meta?: { kind?: "thinking" }) => {
      assistant.push({ chunk, kind: meta?.kind });
    },
    onTrace: () => {
      throw new Error("reasoning must not use onTrace");
    },
    onTaskListUpdate: () => {},
  };

  handleCodexReasoningNotification({
    method: "item/reasoning/summaryTextDelta",
    params: { threadId: "parent", itemId: "rs-1", delta: "This is the key:\n\n```javascript" },
    primaryThreadId: "parent",
    reasoningBuffers,
    handlers,
  });
  handleCodexReasoningNotification({
    method: "item/reasoning/summaryTextDelta",
    params: { threadId: "parent", itemId: "rs-1", delta: "[final_answer]已修复审计日志和性能观测页面的水平滚动条问题。" },
    primaryThreadId: "parent",
    reasoningBuffers,
    handlers,
  });
  handleCodexItemEvent({
    eventType: "item.completed",
    rawItem: {
      type: "reasoning",
      id: "rs-1",
      summary_text: ["This is the key:\n\n```javascript[final_answer]已修复审计日志和性能观测页面的水平滚动条问题。"],
    },
    threadId: "parent",
    primaryThreadId: "parent",
    assistantBuffers: new Map(),
    reasoningBuffers,
    emittedTraceContents: new Map(),
    handlers,
    onVisibleError: () => {
      throw new Error("unexpected error");
    },
    formatCollabToolFailure: () => "failed",
  });

  assert.deepEqual(assistant, [{ chunk: "This is the key:\n\n```javascript", kind: "thinking" }]);
  assert.equal(reasoningBuffers.size, 0);
});

test("Codex assistant observer ignores thinking deltas when promoting final answers", () => {
  const emitted: Array<{ chunk: string; final?: boolean; kind?: string }> = [];
  const observer = createCodexTurnAssistantObserver((chunk, meta) => {
    emitted.push({ chunk, final: meta?.codexFinalAnswer, kind: meta?.kind });
  });
  observer.emit("hidden thought", { kind: "thinking" });
  observer.observeAgentMessagePhase(null);
  assert.equal(observer.promoteUnspecifiedFinalOnCompletedTurn(), false);
  observer.emit("Visible reply");
  observer.observeAgentMessagePhase(null);
  assert.equal(observer.promoteUnspecifiedFinalOnCompletedTurn(), true);
  assert.deepEqual(emitted, [
    { chunk: "hidden thought", final: undefined, kind: "thinking" },
    { chunk: "Visible reply", final: undefined, kind: undefined },
    { chunk: "", final: true, kind: undefined },
  ]);
});
