import test = require("node:test");
import assert = require("node:assert/strict");
import { resolveLoopPlusControlledFields } from "../../extensionHost/loopPlusControlMapping";

test("controlled field mapping shares inheritance while retaining reprompt defaults", () => {
  const previous = {
    dependsOn: [" source "], conflictGroup: "old-group", writeFiles: ["old.ts"],
    taskType: "backend" as const, codingDelivery: true, requiresAcceptance: false,
  };
  assert.deepEqual(resolveLoopPlusControlledFields({}, previous), {
    dependsOn: [" source "], conflictGroup: "old-group", writeFiles: ["old.ts"],
    taskType: "backend", codingDelivery: true, requiresAcceptance: undefined,
  }, "omitted values inherit except acceptance, which is reconsidered for the new attempt");
  assert.deepEqual(resolveLoopPlusControlledFields({
    dependsOn: [], conflictGroup: "", writeFiles: [], requiresAcceptance: false,
  }, previous), {
    dependsOn: [], conflictGroup: "", writeFiles: [], taskType: "backend",
    codingDelivery: true, requiresAcceptance: false,
  }, "explicit empty collections and false remain explicit values");
  assert.deepEqual(resolveLoopPlusControlledFields({
    taskType: "frontend", codingDelivery: false,
  }, previous), {
    dependsOn: [" source "], conflictGroup: "old-group", writeFiles: ["old.ts"],
    taskType: "frontend", codingDelivery: false, requiresAcceptance: undefined,
  }, "changing classification does not inherit the old coding-delivery declaration");
  assert.deepEqual(resolveLoopPlusControlledFields({}, undefined, ["closed-legacy"]), {
    dependsOn: ["closed-legacy"], conflictGroup: undefined, writeFiles: undefined,
    taskType: undefined, codingDelivery: undefined, requiresAcceptance: undefined,
  }, "record projection may supply a legacy historical dependency fallback");
  const copied = resolveLoopPlusControlledFields({}, previous);
  copied.dependsOn?.push("mutated");
  assert.deepEqual(previous.dependsOn, [" source "], "inherited dependencies are copied");
});
