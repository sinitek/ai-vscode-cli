import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as path from "node:path";
import {
  createInteractiveTurnTracePresenter,
  type InteractiveTurnTracePresenterPort,
} from "../../extensionHost/interactiveTurnTracePresenter";

function createFixture() {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  let createdMessageCount = 0;
  const record = (name: string, ...args: unknown[]): void => {
    calls.push({ name, args });
  };
  const port: InteractiveTurnTracePresenterPort = {
    tabId: "trace-tab",
    appendAssistantChunkForTab: (...args) => record("assistant", ...args),
    appendTraceMessageForTab: (...args) => record("trace", ...args),
    appendTraceLog: (...args) => record("log", ...args),
    appendDebugEvent: (...args) => record("debug", ...args),
    sendPanelMessage: (...args) => record("panel", ...args),
    createMessageId: () => {
      createdMessageCount += 1;
      return `message-${createdMessageCount}`;
    },
  };
  return {
    port,
    calls,
    get createdMessageCount() {
      return createdMessageCount;
    },
  };
}

function readHostSource(file: string): string {
  return fs.readFileSync(path.join(process.cwd(), "src/extensionHost", file), "utf8");
}

test("tool updates reuse their message ID across interleaved events", () => {
  const fixture = createFixture();
  const presenter = createInteractiveTurnTracePresenter(fixture.port, () => true);
  presenter.onTrace("exec first", "tool-use", { toolCallId: "first" });
  presenter.onTrace("exec second", "tool-use", { toolCallId: "second" });
  presenter.onTrace("exec first\nresult", "tool-use", { toolCallId: "first" });
  presenter.onTrace("exec first\nfinished", "normal", { toolCallId: "first" });

  assert.equal(fixture.createdMessageCount, 2);
  assert.deepEqual(fixture.calls, [
    { name: "trace", args: ["exec first", undefined, { id: "message-1", merge: false }] },
    { name: "log", args: ["exec first"] },
    { name: "trace", args: ["exec second", undefined, { id: "message-2", merge: false }] },
    { name: "log", args: ["exec second"] },
    { name: "trace", args: ["exec first\nresult", undefined, { id: "message-1", merge: false }] },
    { name: "log", args: ["exec first\nresult"] },
    { name: "trace", args: ["exec first\nfinished", undefined, { id: "message-1", merge: false }] },
    { name: "log", args: ["exec first\nfinished"] },
  ]);
});

test("thinking reaches the assistant thinking channel and trace log before tool ID allocation", () => {
  const fixture = createFixture();
  const presenter = createInteractiveTurnTracePresenter(fixture.port, () => true);
  presenter.onTrace("consider", "thinking", { toolCallId: "first" });
  assert.equal(fixture.createdMessageCount, 0);
  assert.deepEqual(fixture.calls, [
    { name: "assistant", args: ["consider", "thinking"] },
    { name: "log", args: ["consider"] },
  ]);
  presenter.onTrace("exec first", "tool-use", { toolCallId: "first" });
  assert.equal(fixture.createdMessageCount, 1);
});

test("unkeyed traces retain legacy classification and merge options", () => {
  const fixture = createFixture();
  const presenter = createInteractiveTurnTracePresenter(fixture.port, () => true);
  presenter.onTrace("normal", "normal");
  presenter.onTrace("error", "error", {});
  presenter.onTrace("tool", "tool-use", { toolCallId: "" });
  presenter.onTrace("legacy");
  assert.equal(fixture.createdMessageCount, 0);
  assert.deepEqual(fixture.calls, [
    { name: "trace", args: ["normal", undefined, { id: undefined, merge: false }] },
    { name: "log", args: ["normal"] },
    { name: "trace", args: ["error", undefined, { id: undefined, merge: false }] },
    { name: "log", args: ["error"] },
    { name: "trace", args: ["tool", undefined, { id: undefined, merge: false }] },
    { name: "log", args: ["tool"] },
    { name: "trace", args: ["legacy", undefined, { id: undefined, merge: false }] },
    { name: "log", args: ["legacy"] },
  ]);
});

test("raw events normalize content, preserve trailing newlines and forward the original debug value", () => {
  const fixture = createFixture();
  const presenter = createInteractiveTurnTracePresenter(fixture.port, () => true);
  const event = { jsonrpc: "2.0", method: "session/update" };
  const circular: { self?: unknown } = {};
  circular.self = circular;
  const cases: Array<{ event: unknown; content: string }> = [
    { event, content: '{"jsonrpc":"2.0","method":"session/update"}\n' },
    { event: "raw", content: "raw\n" },
    { event: "raw\n", content: "raw\n" },
    { event: "raw\n\n", content: "raw\n\n" },
    { event: "", content: "\n" },
    { event: null, content: "\n" },
    { event: undefined, content: "\n" },
    { event: circular, content: "[object Object]\n" },
  ];
  for (const item of cases) {
    fixture.calls.length = 0;
    presenter.onEvent(item.event);
    assert.deepEqual(fixture.calls, [
      { name: "panel", args: [{ type: "rawStreamDelta", content: item.content, stream: "event", tabId: "trace-tab" }] },
      { name: "debug", args: [item.event] },
    ]);
    assert.equal(fixture.calls[1].args[0], item.event);
  }
});

test("ownership rejection suppresses messages, raw events, logs, debug and ID allocation", () => {
  const fixture = createFixture();
  let owned = false;
  const presenter = createInteractiveTurnTracePresenter(fixture.port, () => owned);
  const rejectAll = () => {
    presenter.onTrace("late tool", "tool-use", { toolCallId: "tool" });
    presenter.onTrace("late thought", "thinking");
    presenter.onTrace("late error", "error");
    presenter.onEvent({ method: "late" });
  };
  rejectAll();
  assert.deepEqual(fixture.calls, []);
  assert.equal(fixture.createdMessageCount, 0);

  owned = true;
  presenter.onTrace("active tool", "tool-use", { toolCallId: "tool" });
  assert.equal(fixture.createdMessageCount, 1);
  fixture.calls.length = 0;
  owned = false;
  rejectAll();
  assert.deepEqual(fixture.calls, []);
  assert.equal(fixture.createdMessageCount, 1);

  owned = true;
  presenter.onTrace("flush tool", "tool-use", { toolCallId: "tool" });
  presenter.onEvent("flush event");
  assert.equal(fixture.createdMessageCount, 1);
  assert.deepEqual(fixture.calls, [
    { name: "trace", args: ["flush tool", undefined, { id: "message-1", merge: false }] },
    { name: "log", args: ["flush tool"] },
    { name: "panel", args: [{ type: "rawStreamDelta", content: "flush event\n", stream: "event", tabId: "trace-tab" }] },
    { name: "debug", args: ["flush event"] },
  ]);
});

test("each prompt presenter owns its tool ID mapping", () => {
  const fixture = createFixture();
  const first = createInteractiveTurnTracePresenter(fixture.port, () => true);
  const second = createInteractiveTurnTracePresenter(fixture.port, () => true);
  first.onTrace("first prompt", "tool-use", { toolCallId: "shared" });
  second.onTrace("second prompt", "tool-use", { toolCallId: "shared" });
  first.onTrace("first update", "tool-use", { toolCallId: "shared" });
  assert.equal(fixture.createdMessageCount, 2);
  assert.deepEqual(fixture.calls.filter((call) => call.name === "trace").map((call) => call.args[2]), [
    { id: "message-1", merge: false },
    { id: "message-2", merge: false },
    { id: "message-1", merge: false },
  ]);
});

test("presenter contract exposes two callbacks through a narrow attempt port projection", () => {
  const fixture = createFixture();
  assert.deepEqual(Object.keys(createInteractiveTurnTracePresenter(fixture.port, () => true)).sort(), ["onEvent", "onTrace"]);
  const source = readHostSource("interactiveTurnTracePresenter.ts");
  assert.match(source, /import type \{ InteractiveTurnAttemptPort \} from "\.\/interactiveTurnStrategy"/);
  assert.match(source, /InteractiveTurnTracePresenterPort = Pick<InteractiveTurnAttemptPort,/);
  assert.match(source, /canEmitPresentation: \(\) => boolean/);
  const runtimeImports = Array.from(source.matchAll(/^import (?!type ).*from "([^"]+)";/gm), (match) => match[1]);
  assert.deepEqual(runtimeImports, ["../promptRunState"]);
  assert.doesNotMatch(source, /runner|isCurrentRunActive|interactiveRunsByTabId|attemptHadNormalReply|contextWindowSource|settleInteractiveAttempt/);
});

for (const name of ["Dsh", "Grok", "Kimi"]) {
  test(`${name} strategy composes the presenter at prompt time and retains runner-specific responsibilities`, () => {
    const source = readHostSource(`interactiveTurn${name}.ts`);
    const lowerName = name.toLowerCase();
    assert.match(source, /import \{ createInteractiveTurnTracePresenter \} from "\.\/interactiveTurnTracePresenter"/);
    assert.ok(source.includes(`const tracePresenter = createInteractiveTurnTracePresenter(port, canEmit${name}Presentation);`));
    assert.match(source, /const tracePresenter = [^\n]+;\s*await runner\.prompt\(port\.attemptPrompt, \{/);
    assert.match(source, /onTrace: tracePresenter\.onTrace,/);
    assert.match(source, /onEvent: tracePresenter\.onEvent,/);
    assert.ok(source.includes(`entry && entry.runId === port.runId && (!entry.stopped || flushing${name}Stop)`));
    assert.ok(source.includes(`flushing${name}Stop = true;`));
    assert.ok(source.includes(`flushing${name}Stop = false;`));
    assert.doesNotMatch(source, /ToolMessageIds|normalizeRawStreamContent|appendDebugEvent\(event\)/);
    for (const fragment of [
      "onAssistantDelta:", "onTaskListUpdate:", "onTokenUsageUpdate:", "onComplete:",
      "port.attemptHadNormalReply = true", "port.appendDebugStdout(chunk)",
      "runner.cancelTurn()", "runner.dispose()", "if (!runnerWasManaged)", "if (!retained)",
      `is${name}CompletedStopReason(${lowerName}StopReason)`,
      `port.observed${name}FinalAnswer = true`,
      `${lowerName}PromptCompleted = port.isCurrentRunActive()`,
    ]) {
      assert.ok(source.includes(fragment), `${name} retains ${fragment}`);
    }
    if (name === "Dsh") {
      assert.match(source, /contextWindowSource: "adapter-fallback"/);
      assert.match(source, /await applyAdvertisedDshConfig\(port, runner, modelWire\)/);
      assert.match(source, /await persistDshSessionHome\(launch, started\.acpSessionId\)/);
      assert.match(source, /settleInteractiveAttempt\("dsh"\)/);
    }
    if (name === "Grok") {
      assert.match(source, /onRequest: port\.handleStructuredHumanInteractionRequest/);
      assert.match(source, /requireResume && started\.acpSessionId !== resumeSessionId/);
      assert.match(source, /onTaskListUpdate: \(items\) => \{\s*if \(port\.isCurrentRunActive\(\)\)/);
      assert.match(source, /settleInteractiveAttempt\("grok"\)/);
    }
    if (name === "Kimi") {
      assert.match(source, /contextWindowSource: "kimi-config-window"/);
      assert.match(source, /readKimiCompactionUpdate\(chunk\)/);
      assert.match(source, /onCompactionUpdate: \(update\) => \{\s*if \(canEmitKimiPresentation\(\) \|\| canEmitKimiSettledNotification\(\)\)/);
      assert.match(source, /onModeUpdate: \(modeId\) => \{\s*if \(!canEmitKimiPresentation\(\)\)/);
      assert.match(source, /settleInteractiveAttempt\("kimi-code"\)/);
    }
  });
}
