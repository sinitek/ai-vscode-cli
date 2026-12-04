import assert = require("node:assert/strict");
import fs = require("node:fs/promises");
import { tmpdir } from "node:os";
import { join } from "node:path";
import test = require("node:test");
import { readWorkspaceEvidence, reviewWithEvidence } from "../../extensionHost/loopPlusReviewEvidence";
import { completeReviewReceipts, type ReviewReceiptSlot } from "../../extensionHost/loopPlusReviewReceiptRelay";

function slot(signal: AbortSignal, text: string): ReviewReceiptSlot {
  const event = { eventId: "event", attemptId: "attempt", subtaskId: "task" };
  return { current: () => true, eventIds: ["event"], request: { parentTaskId: "parent", reviewRunId: "run",
    events: [event], expiresAt: null, signal, route: { cli: "codex", model: "model", thinking: "low", mainSessionId: "main", configId: "a".repeat(64) },
    snapshot: { id: "snapshot", materials: [{ event, criteria: [{ id: "result", text: "核对结果" }],
      evidence: [{ id: "reported-source-1", kind: "delivery", text }] }] } } };
}

for (const change of ["modify", "delete"]) test("receipt uses first workspace read after " + change, async t => {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), "review-freeze-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = join(root, "proof.txt");
  await fs.writeFile(file, "first read");
  const evidence = await readWorkspaceEvidence(root, "proof.txt");
  assert.equal(evidence.size, Buffer.byteLength(evidence.text));
  assert.equal(evidence.ino, (await fs.stat(file, { bigint: true })).ino);
  const assigned = slot(new AbortController().signal, evidence.text);
  const result = await reviewWithEvidence(evidence.text, async prompt => {
    assert.equal(prompt, "first read");
    if (change === "modify") await fs.writeFile(file, "replacement");
    else await fs.unlink(file);
    for (const name of ["open", "readFile", "stat", "lstat", "realpath"] as const) {
      const spy = t.mock.method(fs, name);
      t.after(() => assert.equal(spy.mock.callCount(), 0, name));
    }
    return JSON.stringify({ verdict: "pass", checks: [{ criterionId: "result", verdict: "pass", evidenceIds: ["reported-source-1"] }] });
  }, assigned);
  assert.equal(JSON.parse(result)[0].verdict, "pass");
});

test("receipt rejects stale attempt and cancellation even with a current slot", async () => {
  const controller = new AbortController();
  const assigned = slot(controller.signal, "first read");
  const changed = { ...assigned.request.events[0], attemptId: "replacement" };
  await assert.rejects(completeReviewReceipts({ ...assigned, request: { ...assigned.request, events: [changed] } }, "{}"), /已失效/u);
  await assert.rejects(completeReviewReceipts({ ...assigned, eventIds: ["other-event"] }, "{}"), /已失效/u);
  await assert.rejects(reviewWithEvidence("review", async () => {
    controller.abort();
    return "{}";
  }, assigned), /已失效/u);
});
