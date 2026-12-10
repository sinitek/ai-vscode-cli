import assert = require("node:assert/strict");
import test = require("node:test");
import { createLoopPlusReviewMaterials } from "../../extensionHost/loopPlusReviewMaterials";
import { prepareLoopPlusReviewPermit } from "../../extensionHost/loopPlusReviewPermit";
import { CloneReviewDiagnostics, loopPlusReviewTaskRef, type ReviewDiagnosticSink } from "../../extensionHost/loopplusclonereviewdiagnostics";
import type { LoopTaskRecord } from "../../loopTaskStore";
import type { CloneReviewRoute } from "../../loopplusclonereview";
import { captureReviewOutputScope } from "../../loopPlusReviewScope";

function fixture() {
  const task = { id: "parent", taskStoreFile: "task.json", workspaceKey: "workspace", cli: "codex",
    sessionId: "main-session", schedulingMode: "event_driven", status: "running" } as LoopTaskRecord;
  const target = { tabId: "main-tab", cli: "codex" as const, sessionId: task.sessionId! };
  const route: CloneReviewRoute = { cli: "codex", mainSessionId: "native-thread", model: "fixture", thinking: "low", configId: "fixture-config" };
  const binding = {};
  const state = { task, target, runner: {}, thread: route.mainSessionId, route: { binding, route },
    root: "/workspace", enabled: true, locked: false, refreshes: 0 };
  const materials = createLoopPlusReviewMaterials();
  const scope = captureReviewOutputScope([], "system_default")!;
  const deps: Parameters<typeof prepareLoopPlusReviewPermit>[0] = {
    enabled: () => state.enabled, workspaceRoot: () => state.root, currentRoute: () => state.route,
    runner: () => state.runner, thread: () => state.thread, resolveTarget: () => state.target,
    readTask: (_id, options) => {
      if (!state.locked) return state.task;
      options.onUnavailable?.("identity-lock-present");
      return null;
    },
    refresh: async (_owner, report) => {
      state.refreshes++;
      report("binding-refresh-timeout");
      report("binding-refresh-failed");
      return undefined;
    },
    materials,
  };
  const controller = new AbortController();
  return { state, deps, materials, scope, controller, task, target, route, binding,
    prepare: () => prepareLoopPlusReviewPermit(deps, task, target, scope),
    admission: { owner: { taskId: task.id, target }, route, binding } };
}

test("a failed native-turn probe preserves its cause and can issue on the very binding verified at admission", async () => {
  const f = fixture();
  const issue = f.prepare();
  const report: string[] = [];
  assert.equal(await issue(f.controller.signal, code => report.push(code)), "binding-refresh-timeout");
  assert.deepEqual(report, ["binding-refresh-timeout", "binding-refresh-failed"]);
  assert.equal(f.materials.hasPermit(f.task.id), false);
  assert.equal(await issue(f.controller.signal, assert.fail, f.admission), "permit-issued");
  assert.equal(f.materials.sameGrant(f.task, f.target.tabId, f.state.root, f.route, f.scope), true);
  assert.equal(await f.prepare()(f.controller.signal, assert.fail), "permit-current");
  assert.equal(f.state.refreshes, 1);
});

test("an unavailable task read on the native turn can recover from the same observed owner", async () => {
  const f = fixture();
  f.state.locked = true;
  const issue = f.prepare();
  assert.equal(await issue(f.controller.signal, assert.fail), "identity-lock-present");
  f.state.locked = false;
  assert.equal(await issue(f.controller.signal, assert.fail, f.admission), "permit-issued");
  assert.equal(f.state.refreshes, 0);
});

test("a stale, unverified or cancelled admission cannot issue the missing permit", async t => {
  const cases: [string, (f: ReturnType<typeof fixture>) => void][] = [
    ["cancelled", f => f.controller.abort()],
    ["disabled", f => { f.state.enabled = false; }],
    ["permit-workspace-changed", f => { f.state.root += "-moved"; }],
    ["permit-parent-changed", f => { f.state.task = { ...f.task, taskStoreFile: "new-task.json" }; }],
    ["task-inactive", f => { f.state.task = { ...f.task, runtimeInterrupted: true }; }],
    ["permit-tab-changed", f => { f.state.target = { ...f.target, tabId: "other" }; }],
    ["permit-session-changed", f => { f.state.thread = "another-thread"; }],
    ["identity-mismatch", f => { f.admission.owner = { ...f.admission.owner, taskId: "another-parent" }; }],
    ["permit-plan-changed", f => { f.state.task = { ...f.task, loopPlusAcceptancePlan: { id: "custom", name: "改动", checks: [], otherText: "", systemDefault: false } }; }],
    ["runner-replaced", f => { f.state.runner = {}; }],
    ["route-changed", f => { f.state.route = { ...f.state.route, binding: {} }; }],
    ["route-changed", f => {
      const route = { ...f.route, configId: "fixture-config-changed" };
      f.state.route = { ...f.state.route, route };
      f.admission.route = route;
    }],
  ];
  for (const [index, [expected, change]] of cases.entries()) {
    await t.test(`${index + 1} ${expected}`, async () => {
      const f = fixture();
      const issue = f.prepare();
      assert.equal(await issue(f.controller.signal, () => {}), "binding-refresh-timeout");
      change(f);
      assert.equal(await issue(f.controller.signal, assert.fail, f.admission), expected);
      assert.equal(f.materials.hasPermit(f.task.id), false);
    });
  }
});

test("initial signing rechecks ownership even after a successful refresh", async () => {
  const f = fixture();
  f.deps.refresh = async () => {
    f.state.task = { ...f.task, status: "stopped" };
    return f.binding;
  };
  assert.equal(await f.prepare()(f.controller.signal, assert.fail), "task-inactive");
  assert.equal(f.materials.hasPermit(f.task.id), false);
});

test("changing the runner during the first binding probe invalidates the native grant", async () => {
  const f = fixture();
  f.deps.refresh = async () => { f.state.runner = {}; return f.binding; };
  const issue = f.prepare();
  assert.equal(await issue(f.controller.signal, assert.fail), "runner-replaced");
  assert.equal(await issue(f.controller.signal, assert.fail, f.admission), "runner-replaced");
  assert.equal(f.materials.hasPermit(f.task.id), false);
});

test("permit diagnostics retain a store refusal and the safe location of an unexpected exception", async () => {
  const f = fixture();
  f.deps.readTask = (_id, options) => { options.onUnavailable?.("store-read-rejected"); return null; };
  const refusal = await f.prepare()(f.controller.signal, assert.fail);
  assert.equal(refusal, "store-read-rejected");
  const records: Parameters<ReviewDiagnosticSink>[1][] = [];
  const diagnostics = new CloneReviewDiagnostics((_event, fields) => { records.push(fields); }, f.task.id);
  const ref = loopPlusReviewTaskRef("private-run-id");
  const error = new TypeError("private error");
  error.stack = "TypeError: private error\n    at probe (/private/config/loopPlusReviewPermit.js:35:2)";
  diagnostics.recordPermit(refusal, ref, 0, []);
  diagnostics.recordPermit("permit-issue-failed", ref, 1, ["private-event"], "issue", undefined, error);
  await Promise.resolve();
  assert.equal(records[0].reason, refusal);
  assert.deepEqual(records[1].permitError, { errorType: "TypeError", errorOrigin: "loopPlusReviewPermit.js:35" });
  assert.deepEqual(records[1].eventRefs, [loopPlusReviewTaskRef("private-event")]);
  assert.doesNotMatch(JSON.stringify(records), /private/u);
});


test("a batch triggered before disabling can issue its permit with the frozen owner", async () => {
  const f = fixture();
  const issue = f.prepare();
  f.state.enabled = false;
  assert.equal(await issue(f.controller.signal, assert.fail, f.admission), "disabled");
  const admission = { ...f.admission, owner: { ...f.admission.owner, reviewEnabledAtTrigger: true as const } };
  assert.equal(await issue(f.controller.signal, assert.fail, admission), "permit-issued");
  f.state.task = { ...f.task, status: "stopped" };
  assert.equal(await issue(f.controller.signal, assert.fail, admission), "task-inactive");
});
