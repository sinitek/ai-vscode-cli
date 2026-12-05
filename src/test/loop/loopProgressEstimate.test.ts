import test = require("node:test");
import assert = require("node:assert/strict");
import { buildLoopPlusBatchProgressPatch, readLoopDecisionProgress } from "../../loopProgressEstimate";
import type { LoopTaskRecord } from "../../loopTaskStore";

function task(progress: number): LoopTaskRecord {
  return { loopPlusProgressPercent: progress, loopProgressRequirementCount: 0 } as LoopTaskRecord;
}

test("Loop+ adds a first accepted subtask weight and keeps one decimal place", () => {
  assert.deepEqual(buildLoopPlusBatchProgressPatch(task(40), 30, "all", 0, 7.7), {
    loopPlusProgressPercent: 47.7,
  });
});

test("Loop+ keeps the greater of the accepted estimate and new subtask weights", () => {
  assert.deepEqual(buildLoopPlusBatchProgressPatch(task(40), 55, "partial", 0, 7.7), {
    loopPlusProgressPercent: 55,
  });
});

test("failed or cancelled batches and repeated accepted weights do not add progress", () => {
  assert.equal(buildLoopPlusBatchProgressPatch(task(40), 90, "none", 0, 7.7).loopPlusProgressPercent, undefined);
  assert.equal(buildLoopPlusBatchProgressPatch(task(40), 30, "all", 0, 0).loopPlusProgressPercent, undefined);
});

test("weighted Loop+ progress stops below completion", () => {
  assert.deepEqual(buildLoopPlusBatchProgressPatch(task(96), 20, "all", 0, 7.7), {
    loopPlusProgressPercent: 99,
  });
});

test("fractional legacy progress remains Loop+ specific", () => {
  assert.equal(readLoopDecisionProgress({ progressPercent: 23.5, status: "wait" }), null);
  assert.equal(readLoopDecisionProgress({ progressPercent: 23.5, status: "wait" }, true), 23.5);
});
