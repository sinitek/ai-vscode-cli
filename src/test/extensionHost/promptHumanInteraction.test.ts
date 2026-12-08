import test = require("node:test");
import assert = require("node:assert/strict");
import {
  buildPromptHumanInteractionContinuation,
  buildPromptHumanInteractionSubmissionMessage,
  requestPromptHumanInteraction,
} from "../../extensionHost/promptHumanInteraction";
import { formatHumanInteractionSubmittedText, type HumanInteractionRequest, type HumanInteractionSubmission } from "../../humanInteraction";

const request: HumanInteractionRequest = {
  interactionId: "original-interaction", tabId: "original-tab", title: "补充信息", instruction: "请选择",
  formFields: [{ id: "answer", label: "范围", type: "text" }], submitLabel: "继续", cancelLabel: "拒绝",
};

for (const status of ["completed", "aborted"] as const) {
  test(`human interaction echoes ${status} only after the pending request resolves`, async () => {
    const events: string[] = [];
    const submission: HumanInteractionSubmission = {
      interactionId: request.interactionId, status, values: { answer: "当前文件" },
    };
    let resolveSubmission!: (value: HumanInteractionSubmission) => void;
    const pending = new Promise<HumanInteractionSubmission>((resolve) => { resolveSubmission = resolve; });
    const result = requestPromptHumanInteraction(request, {
      showWaiting: () => { events.push("waiting"); },
      requestHumanInteraction: (actual) => {
        assert.equal(actual, request);
        events.push("request");
        return pending;
      },
      appendSubmission: (actual, original) => {
        assert.equal(actual, submission);
        assert.equal(original, request);
        events.push("echo");
      },
    }).then((value) => { events.push(status === "completed" ? "continue" : "stop"); return value; });
    assert.deepEqual(events, ["waiting", "request"]);
    resolveSubmission(submission);
    assert.equal(await result, submission);
    assert.deepEqual(events, ["waiting", "request", "echo", status === "completed" ? "continue" : "stop"]);
    const message = buildPromptHumanInteractionSubmissionMessage("original-message-id", "original-model", submission, request);
    assert.equal(message.id, "original-message-id");
    assert.equal(message.role, "user");
    assert.equal(message.executionModel, "original-model");
    assert.equal(message.merge, false);
    assert.equal(message.content, formatHumanInteractionSubmittedText(submission, request.formFields));
    assert.equal(typeof message.createdAt, "number");
  });
}

test("human interaction propagates request errors without a submission echo", async () => {
  const failure = new Error("request failed");
  let echoed = false;
  await assert.rejects(requestPromptHumanInteraction(request, {
    showWaiting: () => undefined,
    requestHumanInteraction: async () => { throw failure; },
    appendSubmission: () => { echoed = true; },
  }), (error) => error === failure);
  assert.equal(echoed, false);
});

for (const includeFinalAnswerInstruction of [true, false]) {
  test(`human interaction continuation preserves thinking and final-answer options (${includeFinalAnswerInstruction})`, () => {
    const submission: HumanInteractionSubmission = {
      interactionId: request.interactionId, status: "completed", values: {}, timedOut: true,
    };
    const prompt = buildPromptHumanInteractionContinuation(submission, request, {
      cli: "opencode", thinkingMode: "medium", includeFinalAnswerInstruction, includeHumanInteractionInstruction: true,
      buildThinkingPrompt: (cli, thinking, text, options) => {
        assert.equal(cli, "opencode");
        assert.equal(thinking, "medium");
        assert.deepEqual(options, {
          includePrefix: false, includeSuffix: false, includeFinalAnswerInstruction, includeHumanInteractionInstruction: true,
        });
        return text;
      },
    });
    assert.equal(prompt, `${formatHumanInteractionSubmittedText(submission, request.formFields)}\n\n请根据以上补充信息继续完成原始任务。`);
  });
}
