import assert = require("node:assert/strict");
import test = require("node:test");
import { createPiReplayStream, projectPiReplayEvent, projectPiToolCompletion, projectPiToolInstruction } from "../../interactive/piReplay";
import type { PiRpcRecord } from "../../interactive/piRpcClient";

function repeatedToolText(text: string) {
  return { content: [{ type: "text", text }], structuredContent: text };
}

test("Pi replay bounds large tool results while retaining status metadata and redacting secrets", () => {
  const replay = projectPiReplayEvent({
    type: "tool_execution_end",
    toolCallId: "large-result",
    isError: false,
    durationMs: 37,
    result: {
      content: [{ type: "text", text: `${"😀output ".repeat(4000)} token=private-value` }],
      structuredContent: { exit_code: 0, output: "repeated tool output ".repeat(4000), truncated: true },
      details: { fullOutputPath: "/tmp/pi-output.txt", truncation: { totalBytes: 90000 } },
      apiKey: "private-key",
    },
  });

  assert.equal(replay?.type, "tool_execution_end");
  assert.equal(replay?.isError, false);
  assert.equal(replay?.durationMs, 37);
  assert.equal((replay?.result as Record<string, unknown>).apiKey, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(replay), "utf8") < 7 * 1024);
  assert.ok(JSON.stringify(replay).includes("…[truncated]"));
  assert.ok(!JSON.stringify(replay).includes("private-value"));
  assert.ok(!JSON.stringify(replay).includes("private-key"));
});

test("Pi replay leaves small tool results unchanged", () => {
  assert.deepEqual(projectPiReplayEvent({
    type: "tool_execution_end",
    toolCallId: "small-result",
    isError: false,
    result: { content: ["done"], structuredContent: { exit_code: 0 } },
  }), {
    type: "tool_execution_end",
    toolCallId: "small-result",
    isError: false,
    result: { content: ["done"], structuredContent: { exit_code: 0 } },
  });
});
test("Pi replay coalesces successful tool events into a bounded batch", () => {
  const events: PiRpcRecord[] = [];
  const replay = createPiReplayStream((event) => events.push(event));
  const r1 = { type: "tool_execution_start", toolCallId: "r1", toolName: "read", args: { path: "src/app.ts" } };
  const r2 = { type: "tool_execution_start", toolCallId: "r2", toolName: "bash", args: { command: "npm test" } };
  replay.push(r1);
  replay.push(r2);
  replay.push({ type: "tool_execution_end", toolCallId: "r1", toolName: "read", isError: false, durationMs: 7,
    result: { ...repeatedToolText("file contents"), details: { truncation: { totalBytes: 90000 } } } });
  replay.push({ type: "tool_execution_end", toolCallId: "r2", toolName: "bash", isError: false, durationMs: 12,
    result: { ...repeatedToolText("test output"), structuredContent: { exit_code: 0, output: "test output" } } });
  replay.flush();
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "tool_execution_batch");
  const batch = events[0].events as PiRpcRecord[];
  assert.deepEqual(batch.map((event) => event.toolCallId), ["r1", "r2"]);
  assert.equal(batch[0].type, "tool_execution_end");
  assert.deepEqual(batch[0].result, { details: { truncation: { totalBytes: 90000 } }, outputOmitted: true });
  assert.equal(batch[1].type, "tool_execution_end");
  assert.equal((batch[1].result as PiRpcRecord).content, undefined);
  assert.equal(((batch[1].result as PiRpcRecord).structuredContent as PiRpcRecord).output, "test output");
});

test("Pi replay bounds tool batches by event count and serialized bytes", () => {
  const events: PiRpcRecord[] = [];
  const replay = createPiReplayStream((event) => events.push(event));
  for (let index = 0; index < 17; index += 1) {
    replay.push({ type: "tool_execution_start", toolCallId: `short-${index}`, toolName: "read", args: { path: `${index}.txt` } });
  }
  for (let index = 0; index < 30; index += 1) {
    replay.push({ type: "tool_execution_start", toolCallId: `large-${index}`, toolName: "read", args: { path: `${"x".repeat(2000)}-${index}` } });
  }
  replay.flush();
  const batchItems = events.flatMap((event): PiRpcRecord[] => event.type === "tool_execution_batch"
    ? Array.isArray(event.events) ? event.events as PiRpcRecord[] : [] : [event]);
  assert.deepEqual(batchItems.map((event) => event.toolCallId), [
    ...Array.from({ length: 17 }, (_, index) => `short-${index}`),
    ...Array.from({ length: 30 }, (_, index) => `large-${index}`),
  ]);
  assert.ok(events.every((event) => {
    const items = Array.isArray(event.events) ? event.events as PiRpcRecord[] : undefined;
    return (!items || items.length <= 16) && Buffer.byteLength(JSON.stringify(event), "utf8") <= 32 * 1024;
  }));
  assert.ok(events.filter((event) => event.type === "tool_execution_batch").length >= 3);
});

test("Pi replay emits a long-running tool start after the bounded batch delay", (context) => {
  context.mock.timers.enable();
  const events: PiRpcRecord[] = [];
  const replay = createPiReplayStream((event) => events.push(event));
  const start = { type: "tool_execution_start", toolCallId: "slow", toolName: "bash", args: { command: "sleep 2" } };
  replay.push(start);
  assert.equal(events.length, 0);
  context.mock.timers.tick(250);
  assert.deepEqual(events, [start]);
  replay.push({ type: "tool_execution_end", toolCallId: "slow", toolName: "bash", isError: false, result: { content: ["done"] } });
  replay.flush();
  assert.equal(events.length, 2);
  assert.equal(events[1].type, "tool_execution_end");
});

test("Pi replay keeps failed tools standalone and preserves incomplete calls", () => {
  const events: PiRpcRecord[] = [];
  const replay = createPiReplayStream((event) => events.push(event));
  const start = { type: "tool_execution_start", toolCallId: "r1", toolName: "read", args: { path: "missing.txt" } };
  const failed = { type: "tool_execution_end", toolCallId: "r1", toolName: "read", isError: true, result: repeatedToolText("not found") };
  replay.push(start);
  replay.push(failed);
  replay.push({ type: "tool_execution_start", toolCallId: "r2", toolName: "read", args: { path: "pending.txt" } });
  replay.flush();
  assert.deepEqual(events, [start, failed, { type: "tool_execution_start", toolCallId: "r2", toolName: "read", args: { path: "pending.txt" } }]);
});

test("Pi replay keeps nonduplicate successful results and flushes before retry state", () => {
  const events: PiRpcRecord[] = [];
  const replay = createPiReplayStream((event) => events.push(event));
  const start = { type: "tool_execution_start", toolCallId: "r1", toolName: "read", args: { path: "custom.txt" } };
  const custom = { type: "tool_execution_end", toolCallId: "r1", toolName: "read", isError: false,
    result: { ...repeatedToolText("preview"), structuredContent: "different" } };
  replay.push(start);
  replay.push(custom);
  replay.push({ type: "auto_retry_start", attempt: 1 });
  replay.flush();
  assert.deepEqual(events, [{ ...custom, args: start.args, result: custom.result }, { type: "auto_retry_start", attempt: 1 }]);
});

test("Pi replay keeps one bounded preview of successful bash output and preserves failure diagnostics", () => {
  const output = `token=private-value ${"😀".repeat(1000)}`;
  const end = {
    type: "tool_execution_end", toolCallId: "shell", toolName: "bash", isError: false, durationMs: 10,
    result: {
      content: [{ type: "text", text: output }],
      structuredContent: { exit_code: 0, output, truncated: false, wall_time_seconds: 0.01 },
    },
  };
  const completed = projectPiReplayEvent(end);
  const preview = (completed?.result as typeof end.result).structuredContent as Record<string, unknown>;
  assert.equal(completed?.durationMs, 10);
  assert.equal((completed?.result as typeof end.result).content, undefined);
  assert.deepEqual({ ...preview, output: undefined }, { exit_code: 0, output: undefined, truncated: false, wall_time_seconds: 0.01 });
  assert.match(String(preview.output), /^token=\[redacted\] .*…\[truncated\]$/u);
  assert.ok(Buffer.byteLength(JSON.stringify(preview.output), "utf8") <= 512);
  const result = { content: [{ type: "text", text: "permission denied" }], structuredContent: { exit_code: 1, output: "permission denied" } };
  assert.deepEqual(projectPiReplayEvent({ ...end, isError: true, result })?.result, result);
  assert.deepEqual(projectPiReplayEvent({ ...end, isError: false, result })?.result, result);
});

test("Pi replay drops blank normal assistant snapshots but keeps replies, errors and aborts", () => {
  const snapshot = (stopReason: string, text: string) => ({ type: "message_end", message: {
    role: "assistant", stopReason, content: [{ type: "thinking", thinking: "reasoning" }, { type: "text", text }],
  } });
  assert.equal(projectPiReplayEvent(snapshot("stop", "\n ")), undefined);
  assert.equal(projectPiReplayEvent(snapshot("toolUse", "")), undefined);
  assert.deepEqual((projectPiReplayEvent(snapshot("toolUse", "Checking next."))?.message as PiRpcRecord).content,
    [{ type: "text", text: "Checking next." }]);
  assert.ok(projectPiReplayEvent(snapshot("error", "")));
  assert.ok(projectPiReplayEvent(snapshot("aborted", "")));
});

test("Pi projects a complete shell instruction and updates it with execution status", () => {
  const instruction = projectPiToolInstruction({
    type: "message_update",
    assistantMessageEvent: {
      type: "toolcall_end",
      toolCall: { id: "call-1", name: "bash", arguments: { command: "echo token=private-value" } },
    },
  });
  assert.deepEqual(instruction, { toolCallId: "call-1", content: "exec echo token=[redacted]" });

  assert.deepEqual(projectPiToolInstruction({
    type: "tool_execution_start", toolCallId: "call-1", toolName: "bash",
    args: { command: "echo token=private-value" },
  }), instruction);
  assert.deepEqual(projectPiToolCompletion({
    type: "tool_execution_end", toolCallId: "call-1", isError: true, durationMs: 12,
    result: { content: [{ type: "text", text: "sensitive output is not forwarded" }] },
  }, instruction!.content), {
    toolCallId: "call-1", content: "exec echo token=[redacted]\nstatus: failed\nduration: 12 ms",
  });
});

test("Pi omits secret and bulky non-shell tool arguments from instruction bubbles", () => {
  const instruction = projectPiToolInstruction({
    type: "tool_execution_start", toolCallId: "read-1", toolName: "edit",
    args: { path: "src/app.ts", apiKey: "private-key", content: "private file body", oldText: "old", newText: "new" },
  });
  assert.equal(instruction?.content, 'tool: edit\nInput:\n{\n  "path": "src/app.ts"\n}');
  assert.ok(!instruction?.content.includes("private"));
  assert.equal(projectPiToolInstruction({ type: "tool_execution_start", toolName: "bash", args: {} }), undefined);
  assert.equal(projectPiToolCompletion({ type: "tool_execution_end", toolCallId: "", isError: false }, "exec true"), undefined);
});
