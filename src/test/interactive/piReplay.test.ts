import assert = require("node:assert/strict");
import test = require("node:test");
import { projectPiReplayEvent, projectPiToolCompletion, projectPiToolInstruction } from "../../interactive/piReplay";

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
