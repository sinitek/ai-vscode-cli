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
test("Pi replay emits one record per successful concurrent tool call in completion order", () => {
  const events: PiRpcRecord[] = [];
  const replay = createPiReplayStream((event) => events.push(event));
  const readArgs = { path: "src/app.ts" };
  const bashArgs = { command: "npm test" };
  replay.push({ type: "tool_execution_start", toolCallId: "r1", toolName: "read", args: readArgs });
  replay.push({ type: "tool_execution_start", toolCallId: "r2", toolName: "bash", args: bashArgs });
  assert.deepEqual(events, []);
  const bashResult = { exit_code: 0, output: "test output" };
  const bashEnd = { type: "tool_execution_end", toolCallId: "r2", toolName: "bash", isError: false, durationMs: 12,
    result: { ...repeatedToolText(bashResult.output), structuredContent: bashResult } };
  replay.push(bashEnd);
  const bashRecord = { ...bashEnd, args: bashArgs, result: { structuredContent: bashResult } };
  assert.deepEqual(events, [bashRecord]);
  const details = { truncation: { totalBytes: 90000 } };
  const readEnd = { type: "tool_execution_end", toolCallId: "r1", toolName: "read", isError: false, durationMs: 7,
    result: { ...repeatedToolText("file contents"), details } };
  replay.push(readEnd);
  replay.flush();
  assert.deepEqual(events, [bashRecord, { ...readEnd, args: readArgs, result: { details, outputOmitted: true } }]);
});

test("Pi replay keeps a failed tool's arguments, status and diagnostics together", () => {
  const events: PiRpcRecord[] = [];
  const replay = createPiReplayStream((event) => events.push(event));
  const readArgs = { path: "missing.txt" };
  const bashArgs = { command: "exit 1" };
  replay.push({ type: "tool_execution_start", toolCallId: "r1", toolName: "read", args: readArgs });
  replay.push({ type: "tool_execution_start", toolCallId: "r2", toolName: "bash", args: bashArgs });
  const failedRead = { type: "tool_execution_end", toolCallId: "r1", toolName: "read", isError: true, result: repeatedToolText("not found") };
  const failedBash = { type: "tool_execution_end", toolCallId: "r2", toolName: "bash", isError: false,
    result: { content: [{ type: "text", text: "failed" }], structuredContent: { exit_code: 1, output: "failed" } } };
  replay.push(failedRead);
  replay.push(failedBash);
  assert.deepEqual(events, [{ ...failedRead, args: readArgs }, { ...failedBash, args: bashArgs }]);
});

test("Pi replay keeps pending arguments across retry and compaction events", () => {
  const events: PiRpcRecord[] = [];
  const replay = createPiReplayStream((event) => events.push(event));
  const start = { type: "tool_execution_start", toolCallId: "r1", toolName: "read", args: { path: "custom.txt" } };
  const custom = { type: "tool_execution_end", toolCallId: "r1", toolName: "read", isError: false,
    result: { ...repeatedToolText("preview"), structuredContent: "different" } };
  const retry = { type: "auto_retry_start", attempt: 1 };
  const compaction = { type: "compaction_start", reason: "threshold" };
  replay.push(start);
  replay.push(retry);
  replay.push(compaction);
  replay.push({ type: "agent_end" });
  assert.deepEqual(events, [retry, compaction]);
  replay.push(custom);
  assert.deepEqual(events, [retry, compaction, { ...custom, args: start.args }]);
});

test("Pi replay emits unfinished calls once before settlement or when flushed without settlement", () => {
  for (const settled of [false, true]) {
    const events: PiRpcRecord[] = [];
    const replay = createPiReplayStream((event) => events.push(event));
    const start = { type: "tool_execution_start", toolCallId: "pending", toolName: "read", args: { path: "pending.txt" } };
    const terminal = { type: "agent_settled", aborted: true };
    replay.push(start);
    assert.deepEqual(events, []);
    if (settled) replay.push(terminal);
    replay.flush();
    replay.flush();
    assert.deepEqual(events, settled ? [start, terminal] : [start]);
  }
});

test("Pi replay emits unpaired tool results without taking another tool's arguments", () => {
  const events: PiRpcRecord[] = [];
  const replay = createPiReplayStream((event) => events.push(event));
  const start = { type: "tool_execution_start", toolCallId: "pending", toolName: "read", args: { path: "pending.txt" } };
  const mismatchedName = { type: "tool_execution_end", toolCallId: "pending", toolName: "bash", isError: false, result: { content: ["done"] } };
  const end = { type: "tool_execution_end", toolCallId: "other", toolName: "read", isError: false, result: { content: ["done"] } };
  const noId = { type: "tool_execution_end", toolName: "read", isError: false, result: { content: ["done"] } };
  replay.push(start);
  replay.push(mismatchedName);
  replay.push(end);
  replay.push(noId);
  replay.flush();
  assert.deepEqual(events, [mismatchedName, end, noId, start]);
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
