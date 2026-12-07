import test = require("node:test");
import assert = require("node:assert/strict");
import { normalizeLoopTaskDispatchLimit, resolveEffectiveLoopTaskDispatchLimit, resolveLoopPlusDecisionSubtaskMax } from "../../loopDispatchLimit";

test("strict task limits stay distinct from the existing global setting normalization", () => {
  for (const value of [1, 21, 30]) {
    assert.equal(normalizeLoopTaskDispatchLimit(value), value);
    assert.equal(resolveEffectiveLoopTaskDispatchLimit(value, 9), value);
  }
  for (const value of [undefined, null, 0, 31, -1, 1.5, "21", true, NaN, Infinity, {}]) {
    assert.equal(normalizeLoopTaskDispatchLimit(value), undefined);
    assert.equal(resolveEffectiveLoopTaskDispatchLimit(value, 9), 9);
  }
  assert.equal(resolveEffectiveLoopTaskDispatchLimit(undefined, undefined), 6);
  assert.equal(resolveEffectiveLoopTaskDispatchLimit(undefined, 30), 20);
  assert.equal(resolveLoopPlusDecisionSubtaskMax("8.9"), 8);
});
