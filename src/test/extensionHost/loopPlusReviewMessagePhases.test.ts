import assert = require("node:assert/strict");
import test = require("node:test");
import { responseText } from "../../extensionHost/loopPlusReviewProvider";
import { CloneReviewDiagnostics } from "../../extensionHost/loopplusclonereviewdiagnostics";
import { CLONE_REVIEW_OUTPUT_MAX_BYTES } from "../../loopplusclonereview";
import type { ProviderResponseDiagnostic, ReviewProviderReason } from "../../loopPlusReviewProviderReasons";

const binding = { model: "test-model", responseModel: "test-model", serviceTier: "priority", apiKey: "unused" };
const privateText = "PRIVATE_FIXTURE_MUST_NEVER_APPEAR";
function message(phase?: string | null, text = "review") {
  return { type: "message", role: "assistant", status: "completed", ...(phase === undefined ? {} : { phase }),
    content: [{ type: "output_text", text }] };
}
const progress = message("commentary", privateText);
const final = message("final_answer");
const reasoning = { type: "reasoning" };

for (const protocol of ["responses", "responses-sse"] as const) {
  test(protocol + " selects only final review text and diagnoses ambiguous or malformed messages", async t => {
    let output: unknown[] = [];
    t.mock.method(globalThis, "fetch", async () => {
      const response = { status: "completed", model: binding.model, service_tier: binding.serviceTier, output };
      if (protocol === "responses") return Response.json(response);
      return new Response("data: " + JSON.stringify({ type: "response.completed", response }) + "\n\n",
        { headers: { "content-type": "text/event-stream" } });
    });
    const records: ProviderResponseDiagnostic[] = [];
    const diagnostics = new CloneReviewDiagnostics((_event, fields) => {
      if (fields.providerDiagnostic) records.push(fields.providerDiagnostic);
    });
    let providerCall = 0;
    const read = () => responseText(binding, "fixture", "low", new AbortController().signal, undefined,
      (reason, detail) => diagnostics.record("transport", reason, 1, 1, 1, undefined, { ...detail, providerCall: ++providerCall }), 1,
      (url, init) => globalThis.fetch(url, { ...init, redirect: "error" }));
    for (output of [[message()], [message(null)], [final], [reasoning, progress, final],
      [message(null, privateText), final], [progress, message(undefined, privateText), reasoning, final],
      [progress, reasoning, progress, { ...final, content: [{ type: "output_text", text: "re" }, { type: "output_text", text: "view" }] }]]) {
      assert.equal(await read(), "review");
    }
    assert.equal(records.length, 0);
    const cases: [unknown[], ReviewProviderReason][] = [
      [[], "provider-message-count"],
      [[progress], "provider-message-count"],
      [[final, final], "provider-message-count"],
      [[progress, message()], "provider-message-count"],
      [[final, progress], "provider-message-phase-invalid"],
      [[message(), message()], "provider-message-count"],
      [[final, message()], "provider-message-phase-invalid"],
      [[{ ...message(null), status: "in_progress" }, final], "provider-message-invalid"],
      [[message(privateText), final], "provider-message-phase-invalid"],
      [[{ ...progress, role: "user" }, final], "provider-message-invalid"],
      [[{ ...progress, status: "in_progress" }, final], "provider-message-invalid"],
      [[progress, { ...final, role: "tool" }], "provider-message-invalid"],
      [[{ ...progress, refusal: privateText }, final], "provider-refusal"],
      [[{ ...progress, content: [{ type: "refusal", refusal: privateText }] }, final], "provider-refusal"],
      [[{ ...progress, content: [{ type: privateText }] }, final], "provider-content-invalid"],
      [[progress, { type: "function_call" }, final], "provider-output-item-invalid"],
      [[progress, message("final_answer", "")], "provider-text-empty"],
      [[progress, message("final_answer", "x".repeat(CLONE_REVIEW_OUTPUT_MAX_BYTES + 1))], "provider-text-limit"],
    ];
    for (const [items, reason] of cases) {
      output = items;
      await assert.rejects(read, { message: reason });
      const diagnostic = records.at(-1)!;
      assert.equal(diagnostic.protocol, protocol);
      if (items[0] && (items[0] as Record<string, unknown>).phase === privateText) {
        assert.deepEqual(diagnostic.messagePhases, { commentary: 0, final_answer: 1, unmarked: 0, other: 1 });
      }
    }
    assert.equal(records.length, cases.length);
    assert.ok(!JSON.stringify(records).includes(privateText));
  });
}
