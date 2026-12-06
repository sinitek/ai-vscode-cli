import test = require("node:test");
import assert = require("node:assert/strict");
import { buildLoopBatchProgressPatch, buildLoopPlusBatchProgressPatch, readLoopDecisionProgress } from "../../loopProgressEstimate";
import type { LoopTaskRecord } from "../../loopTaskStore";

function task(progress: number): LoopTaskRecord {
  return { loopPlusProgressPercent: progress, loopProgressRequirementCount: 0 } as LoopTaskRecord;
}

test("Loop and Loop+ accept a lower whole-task estimate in the same scope", () => {
  assert.deepEqual(buildLoopBatchProgressPatch({ loopProgressPercent: 84 } as LoopTaskRecord, "loopProgressPercent", 37, 0), {
    loopProgressRequirementCount: 0,
    loopProgressPercent: 37,
  });
  assert.deepEqual(buildLoopPlusBatchProgressPatch(task(84), 37, 0), {
    loopPlusProgressPercent: 37,
  });
});

test("latest estimates apply even when no delivery was accepted in this batch", () => {
  assert.deepEqual(buildLoopBatchProgressPatch(task(40), "loopProgressPercent", 65, 0), {
    loopProgressPercent: 65,
  });
  assert.deepEqual(buildLoopPlusBatchProgressPatch(task(40), 65, 0), {
    loopPlusProgressPercent: 65,
  });
});

test("unchanged estimates are idempotent and completion remains host-owned", () => {
  assert.deepEqual(buildLoopBatchProgressPatch({ loopProgressPercent: 40, loopProgressRequirementCount: 0 } as LoopTaskRecord, "loopProgressPercent", 40, 0), {});
  assert.deepEqual(buildLoopPlusBatchProgressPatch(task(40), 40, 0), {});
  assert.deepEqual(buildLoopPlusBatchProgressPatch(task(96), 100, 0), {});
});

test("a visible requirement scope becomes the new progress baseline", () => {
  assert.deepEqual(buildLoopBatchProgressPatch(task(40), "loopProgressPercent", 35, 2), {
    loopProgressRequirementCount: 2,
    loopProgressPercent: 35,
  });
});

test("fractional legacy progress remains Loop+ specific", () => {
  assert.equal(readLoopDecisionProgress({ progressPercent: 23.5, status: "wait" }), null);
  assert.equal(readLoopDecisionProgress({ progressPercent: 23.5, status: "wait" }, true), 23.5);
});
