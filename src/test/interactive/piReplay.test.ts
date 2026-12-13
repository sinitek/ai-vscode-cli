import assert = require("node:assert/strict");
import test = require("node:test");
import { projectPiToolCompletion, projectPiToolInstruction } from "../../interactive/piReplay";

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
