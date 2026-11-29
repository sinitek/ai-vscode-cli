import test = require("node:test");
import assert = require("node:assert/strict");
import { hasRetiredDepartmentIdentity, isRetiredDepartmentTab } from "../retiredDepartmentIdentity";

test("retired department identity rejects valid and recognizable malformed records, not absent metadata", () => {
  assert.equal(hasRetiredDepartmentIdentity(undefined), false);
  assert.equal(hasRetiredDepartmentIdentity({}), false);
  assert.equal(hasRetiredDepartmentIdentity({ department: { version: 1, role: "director" } }), true);
  assert.equal(hasRetiredDepartmentIdentity({ department: { role: "leader" } }), true);
  assert.equal(hasRetiredDepartmentIdentity({ department: { rootTaskId: "legacy" } }), true);
  assert.equal(hasRetiredDepartmentIdentity({ department: {} }), true);
  assert.equal(hasRetiredDepartmentIdentity({ department: "malformed" }), true);
  assert.equal(hasRetiredDepartmentIdentity({ departmentInvalid: true }), true);
  assert.equal(hasRetiredDepartmentIdentity({ department: { unrelated: true } }), true);
});

test("tab task references are checked through trusted identities without guessing ordinary IDs", () => {
  const retiredIds = new Set(["legacy"]);
  const isRetired = (taskId: string) => retiredIds.has(taskId);
  assert.equal(isRetiredDepartmentTab({ loopTaskId: "legacy" }, null, isRetired), true);
  assert.equal(isRetiredDepartmentTab({ pendingLoopMainTaskId: "legacy" }, null, isRetired), true);
  assert.equal(isRetiredDepartmentTab({ loopTaskId: "ordinary" }, null, isRetired), false);
});
