import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "node:fs";
import * as path from "node:path";
import {
  createLoopPlusDecisionDirectory,
  inspectLoopPlusDecisionSubmission,
  readLoopPlusDecisionReceipt,
  writeLoopPlusDecisionReceipt,
} from "../../loopPlusDecisionReceipt";

function withDirectory(run: (directory: string) => void): void {
  const directory = createLoopPlusDecisionDirectory();
  try {
    run(directory);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

test("Loop+ decision receipt preserves inline and short-receipt submissions", () => {
  withDirectory((directory) => {
    const inline = JSON.stringify({ status: "wait" });
    assert.deepEqual(inspectLoopPlusDecisionSubmission(directory, inline), { kind: "inline", decisionText: inline });
    assert.equal(readLoopPlusDecisionReceipt(directory, inline), undefined);

    const receipt = writeLoopPlusDecisionReceipt(directory, inline);
    assert.equal(readLoopPlusDecisionReceipt(directory, receipt), inline);
    const submission = inspectLoopPlusDecisionSubmission(directory, receipt);
    assert.equal(submission.kind, "receipt");
    if (submission.kind !== "receipt") return;
    assert.equal(submission.receiptText, inline);
  });
});

test("Loop+ decision receipt exposes a single mixed candidate without its receipt field", () => {
  withDirectory((directory) => {
    const decision = { status: "wait", answerConclusion: "检查完成" };
    const receipt = writeLoopPlusDecisionReceipt(directory, JSON.stringify(decision));
    const ref = JSON.parse(receipt).loopPlusDecisionRef as string;
    const submission = inspectLoopPlusDecisionSubmission(directory, JSON.stringify({ ...decision, loopPlusDecisionRef: ref }));
    assert.equal(readLoopPlusDecisionReceipt(directory, JSON.stringify({ ...decision, loopPlusDecisionRef: ref })), null);
    assert.equal(submission.kind, "mixed");
    if (submission.kind !== "mixed") return;
    assert.deepEqual(JSON.parse(submission.decisionText), decision);
    assert.deepEqual(JSON.parse(submission.receiptText), decision);
  });
});

test("Loop+ decision receipt classifies invalid, missing, unreadable and ambiguous references", () => {
  withDirectory((directory) => {
    const invalid = inspectLoopPlusDecisionSubmission(directory, JSON.stringify({ loopPlusDecisionRef: "../private" }));
    assert.deepEqual(invalid, { kind: "invalid", reason: "invalid_reference" });

    const missing = inspectLoopPlusDecisionSubmission(directory, JSON.stringify({ loopPlusDecisionRef: "A".repeat(22) }));
    assert.deepEqual(missing, { kind: "invalid", reason: "missing" });

    const unreadableRef = "B".repeat(22);
    fs.mkdirSync(path.join(directory, unreadableRef + ".json"));
    const unreadable = inspectLoopPlusDecisionSubmission(directory, JSON.stringify({ loopPlusDecisionRef: unreadableRef }));
    assert.deepEqual(unreadable, { kind: "invalid", reason: "unreadable" });

    const ref = "C".repeat(22);
    const ambiguous = inspectLoopPlusDecisionSubmission(directory,
      JSON.stringify({ loopPlusDecisionRef: ref }) + "\n" + JSON.stringify({ loopPlusDecisionRef: ref }));
    assert.deepEqual(ambiguous, { kind: "invalid", reason: "multiple_candidates" });
  });
});
