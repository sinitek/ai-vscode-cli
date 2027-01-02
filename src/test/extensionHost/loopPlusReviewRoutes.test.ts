import * as assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import type { CloneReviewOwner } from "../../extensionHost/loopPlusOrchestration";
import type { PiReviewBinding } from "../../extensionHost/loopPlusPiReviewTransport";
import type { CodexReviewBinding } from "../../extensionHost/loopplusclonereviewcodextransport";
import type { BindingReporter } from "../../interactive/codexReviewBindingTrace";
import type { GrokReviewIdentity, GrokReviewProvider } from "../../interactive/grokReviewProvider";
import { PiInteractiveRunner } from "../../interactive/piRunner";
import { CLI_LIST } from "../../cli/types";
import { supportsLoopPlusCloneReview } from "../../loopplusclonereview";
import type { LoopTaskReadUnavailableReason, LoopTaskRecord } from "../../loopTaskStore";
import type { ConversationTabRecord } from "../../sessionTabs";
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();
const { createLoopPlusReviewRoutes } = require("../../extensionHost/loopPlusReviewRoutes") as typeof import("../../extensionHost/loopPlusReviewRoutes");

type CliRoutes = Parameters<typeof createLoopPlusReviewRoutes>[1];
type CodexRunner = NonNullable<ReturnType<CliRoutes["codex"]["runner"]>>;
type CodexRefresh = CodexRunner["refreshCloneReviewBindingForReview"];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const root = "/fixture/workspace";
const config = "fixture-config";
const model = "fixture/model";
const session = "local-main";
const nativeThread = "native-main";
const sessionFile = "/fixture/sessions/main.jsonl";
const codexBinding: CodexReviewBinding = Object.freeze({
  provider: "openai-api-key", providerId: "fixture-provider", providerIdentity: "fixture-identity", apiKey: "fixture-key",
  executable: "/fixture/codex", executableIdentity: "fixture-executable", model, thinking: "high",
  mainSessionId: nativeThread, configurationId: config,
});
const grokBinding: GrokReviewIdentity = Object.freeze({
  executable: "/fixture/grok", providerIdentity: "fixture-identity", apiKey: "fixture-key", model,
  wireModel: model, responseModel: model, effort: "high", mainSessionId: nativeThread,
});
const grokProvider: GrokReviewProvider = {
  backend: "responses", wireModel: model, url: "https://example.invalid/responses",
  apiKey: grokBinding.apiKey, providerIdentity: grokBinding.providerIdentity,
};
const piBinding: PiReviewBinding = Object.freeze({
  launch: { command: "fixture-pi", agentDir: "/fixture/agent", cwd: root, configId: config,
    selectedModel: model, thinkingMode: "ultra" as const },
  route: { cli: "pi" as const, configId: config, model, thinking: "max" as const, mainSessionId: nativeThread },
  model: { provider: "fixture", id: "model" }, thinking: "max", uiSessionId: session, sessionFile,
  profileFingerprint: "fixture-profile",
});

function makePiRunner() {
  return new PiInteractiveRunner({ command: "fixture-pi", cwd: root, args: [], spawnImpl() { assert.fail("unexpected Pi process"); } });
}

function fixture(cli: CloneReviewOwner["target"]["cli"]) {
  const target = { tabId: "main-tab", cli, sessionId: session };
  const owner: CloneReviewOwner = { taskId: "task", target };
  const task: LoopTaskRecord = {
    id: owner.taskId, cli, workspaceKey: "workspace", taskStoreFile: "fixture-tasks.json", rootPrompt: "fixture",
    schedulingMode: "event_driven", sessionId: session, status: "running", createdAt: 1, updatedAt: 1, currentRound: 1,
    communicationDir: root, mainCommunicationFile: "fixture.md", subTasks: [], rounds: [],
    modelRouting: { main: { cli, configId: config, model }, subtask: {} },
    originProfile: { configId: config, mainThinkingMode: cli === "pi" ? "ultra" : "high" },
    completionRoundSummaries: [], completionRequirementCoverage: [],
  };
  const tab: ConversationTabRecord = { id: target.tabId, cli, sessionId: session, sessionIdByCli: {}, createdAt: 1 };
  const state = {
    task: task as LoopTaskRecord | null, taskFailure: "unknown" as LoopTaskReadUnavailableReason,
    tab, workspaceKey: task.workspaceKey, root, enabled: true, deactivating: false,
    mapped: cli === "pi" ? sessionFile : nativeThread, flight: undefined as { ready: Promise<boolean> } | undefined,
    codexRunner: null as CodexRunner | null, grokBinding,
    grokCwd: root, piRunner: makePiRunner(), piBinding,
  };
  const reads = { task: 0, codex: 0, grok: 0, pi: 0 };
  const refreshes: Array<{ runner: CodexRunner; expectedProvider: CodexReviewBinding | undefined }> = [];
  const diagnostics: Parameters<BindingReporter>[] = [];
  const report: BindingReporter = (...args) => diagnostics.push(args);
  const reasons = () => diagnostics.map(([reason]) => reason);

  function makeCodexRunner(binding = codexBinding, refresh?: CodexRefresh): CodexRunner {
    const runner: CodexRunner = {
      readCloneReviewBinding: thread => thread === binding.mainSessionId ? binding : undefined,
      cloneReviewContextFailure: () => "binding-context-missing",
      async refreshCloneReviewBindingForReview(thread, report, guard) {
        refreshes.push({ runner, expectedProvider: guard?.expectedProvider });
        if (!guard?.current()) { report?.("identity-changed"); return false; }
        assert.equal(thread, nativeThread);
        return refresh ? refresh(thread, report, guard) : true;
      },
    };
    return runner;
  }
  state.codexRunner = makeCodexRunner();
  const grokRunner = { readReviewIdentity: (thread: string) => thread === nativeThread ? state.grokBinding : undefined };
  let readProvider: CliRoutes["grok"]["readProvider"] = async () => grokProvider;
  let verifyPi: CliRoutes["pi"]["verifyBinding"] = async () => true;
  let realpath: CliRoutes["pi"]["realpath"] = async () => root;
  const routes = createLoopPlusReviewRoutes({
    workspaceKey: () => state.workspaceKey, workspaceRoot: () => state.root,
    getTab: id => id === target.tabId ? state.tab : null,
    tabContext: () => ({ taskRole: "main", loopTaskId: owner.taskId }),
    mappedThread: (seenCli, seenSession) => {
      assert.equal(seenCli, cli);
      assert.equal(seenSession, session);
      return state.mapped;
    },
    readTask: (id, options) => {
      reads.task++;
      assert.equal(id, owner.taskId);
      assert.equal(options?.waitForIdentityLock, true);
      if (!state.task) options?.onUnavailable?.(state.taskFailure);
      return state.task;
    },
    isDeactivating: () => state.deactivating, reviewEnabled: () => state.enabled,
    activeCompaction: id => id === target.tabId ? state.flight : undefined,
    compactionTimeoutMs: 2_000,
  }, {
    codex: { runner: () => { reads.codex++; return state.codexRunner; }, selection: () => ({ configId: config, model }) },
    grok: {
      entry: () => {
        reads.grok++;
        return { cwd: state.grokCwd, model, configId: config, thinkingMode: "high", runner: grokRunner };
      },
      readProvider: (...args) => readProvider(...args),
    },
    pi: {
      runner: () => { reads.pi++; return state.piRunner; },
      readBinding: runner => runner === state.piRunner ? state.piBinding : undefined,
      verifyBinding: (...args) => verifyPi(...args), realpath: path => realpath(path),
    },
  });

  return {
    state, routes, task, target, owner, reads, refreshes, makeCodexRunner, grokRunner, diagnostics, report, reasons,
    setGrokProvider: (read: typeof readProvider) => { readProvider = read; },
    setPiVerification: (verify: typeof verifyPi) => { verifyPi = verify; },
    setRealpath: (read: typeof realpath) => { realpath = read; },
    holdCompaction() {
      const wait = deferred<boolean>();
      state.flight = { ready: wait.promise };
      return () => { state.flight = undefined; wait.resolve(true); };
    },
  };
}

test("Codex, Grok and Pi expose synchronous identity and route reads and refresh the same binding", async () => {
  for (const binding of [codexBinding, grokBinding, piBinding]) {
    const cli = binding === codexBinding ? "codex" : binding === grokBinding ? "grok" : "pi";
    const env = fixture(cli);
    assert.deepEqual(env.routes.readIdentity(env.task, env.target), {
      sessionId: session, model, thread: cli === "pi" ? sessionFile : nativeThread,
    });
    const verified = env.routes.readRoute(env.task, env.target, env.report);
    assert.equal(verified?.binding, binding);
    assert.deepEqual(verified?.route, { cli, configId: config, model, thinking: cli === "pi" ? "max" : "high", mainSessionId: nativeThread });
    assert.equal(env.reads.task, 0);
    assert.deepEqual(env.reasons(), []);
    assert.equal(env.routes.readPermitRunner(env.target),
      cli === "codex" ? env.state.codexRunner : cli === "grok" ? env.grokRunner : env.state.piRunner);
    assert.equal(await env.routes.refresh(env.owner, env.report), binding);
    assert.deepEqual(env.reasons(), cli === "codex" ? ["binding-refreshed"] : []);
    assert.ok(env.reads[cli] > 0);
    assert.equal(Object.values(env.reads).slice(1).filter(count => count > 0).length, 1);

    env.task.modelRouting!.main.configId = "changed-config";
    assert.equal(env.routes.readRoute(env.task, env.target, env.report), undefined);
    assert.equal(await env.routes.refresh(env.owner, env.report), undefined);
    assert.deepEqual(env.reasons().slice(-2), ["route-changed", "route-changed"]);
  }
});

test("unsupported routes reject synchronously with the shared reason and never attempt a refresh", async () => {
  const env = fixture("claude");
  for (const cli of CLI_LIST) {
    const capability = env.routes.readCapability(cli);
    assert.equal(capability.supported, supportsLoopPlusCloneReview(cli));
    assert.deepEqual(capability, capability.supported
      ? { cli, supported: true }
      : { cli, supported: false, reason: "unverified-cli" });
  }
  assert.equal(env.routes.readIdentity(env.task, env.target, env.report), undefined);
  assert.equal(env.routes.readRoute(env.task, env.target, env.report), undefined);
  assert.equal(env.routes.readPermitRunner(env.target), undefined);
  assert.equal(await env.routes.refresh(env.owner, env.report), undefined);
  assert.deepEqual(env.reasons(), ["unverified-cli", "unverified-cli", "unverified-cli"]);
  assert.deepEqual(env.reads, { task: 0, codex: 0, grok: 0, pi: 0 });
});

test("Codex admission can take a runner installed during compaction while a frozen fork cannot", async () => {
  const env = fixture("codex");
  const verified = env.routes.readRoute(env.task, env.target);
  assert.equal(verified?.cli, "codex");
  const oldRunner = env.state.codexRunner;
  const fork = env.routes.prepareCodexFork(env.owner, verified, root);
  const finishCompaction = env.holdCompaction();
  const controller = new AbortController();
  const admission = env.routes.refresh(env.owner, env.report);
  const opening = fork(controller.signal, env.report);
  assert.deepEqual(env.refreshes, []);
  const newBinding = { ...codexBinding };
  const newRunner = env.makeCodexRunner(newBinding);
  env.state.codexRunner = newRunner;
  assert.notEqual(newRunner, oldRunner);
  finishCompaction();
  assert.equal(await admission, newBinding);
  assert.equal(await opening, false);
  assert.deepEqual(env.refreshes, [{ runner: newRunner, expectedProvider: undefined }]);
  assert.equal(env.reasons().filter(reason => reason === "compaction-finished").length, 2);
  assert.ok(env.reasons().includes("runner-replaced"));
  assert.ok(env.reasons().includes("binding-refreshed"));
  assert.deepEqual(getEventListeners(controller.signal, "abort"), []);
});

test("Codex rejects a replacement and a remapped thread after a probe has started", async () => {
  for (const drift of ["runner-replaced", "thread-mismatch"] as const) {
    const env = fixture("codex");
    const entered = deferred<void>();
    const release = deferred<boolean>();
    env.state.codexRunner = env.makeCodexRunner(codexBinding, () => { entered.resolve(); return release.promise; });
    const pending = env.routes.refresh(env.owner, env.report);
    await entered.promise;
    if (drift === "runner-replaced") env.state.codexRunner = env.makeCodexRunner();
    else env.state.mapped = "new-thread";
    release.resolve(true);
    assert.equal(await pending, undefined);
    assert.deepEqual(env.reasons(), [drift]);
    assert.equal(env.diagnostics[0][1]?.steps["task-identity"]?.calls, 2);
  }
});

test("Codex fork passes its frozen provider and rejects workspace and refreshed configuration drift", async () => {
  const env = fixture("codex");
  let refreshed = codexBinding;
  const runner = env.makeCodexRunner(codexBinding, async (_thread, _report, guard) => {
    assert.equal(guard?.expectedProvider, codexBinding);
    return true;
  });
  let reads = 0;
  env.state.codexRunner = { ...runner, readCloneReviewBinding: () => { reads++; return refreshed; } };
  const verified = env.routes.readRoute(env.task, env.target);
  assert.equal(verified?.cli, "codex");
  const fork = env.routes.prepareCodexFork(env.owner, verified, root);
  const controller = new AbortController();
  assert.equal(await fork(controller.signal, env.report), true);
  env.state.root = "/other-workspace";
  assert.equal(await fork(controller.signal, env.report), false);
  assert.equal(reads, 2);
  env.state.root = root;
  refreshed = { ...codexBinding, configurationId: "other-config" };
  assert.equal(await fork(controller.signal, env.report), false);
  assert.deepEqual(env.reasons(), ["binding-refreshed", "permit-workspace-changed", "binding-refreshed", "route-changed"]);
});

test("Codex cancellation during compaction or verification refuses the binding and removes abort listeners", async () => {
  const env = fixture("codex");
  const finish = env.holdCompaction();
  const compacting = new AbortController();
  const pendingCompaction = env.routes.refresh(env.owner, env.report, compacting.signal);
  compacting.abort();
  assert.equal(await pendingCompaction, undefined);
  finish();
  assert.deepEqual(env.refreshes, []);
  assert.deepEqual(getEventListeners(compacting.signal, "abort"), []);
  assert.deepEqual(env.diagnostics[0][1]?.pendingAtAbort, ["compaction"]);

  const entered = deferred<void>();
  const release = deferred<boolean>();
  env.state.codexRunner = env.makeCodexRunner(codexBinding, (_thread, _report, guard) => {
    entered.resolve();
    return guard!.trace!.measure("probe", () => release.promise);
  });
  const verifying = new AbortController();
  const pendingVerification = env.routes.refresh(env.owner, env.report, verifying.signal);
  await entered.promise;
  verifying.abort();
  release.resolve(true);
  assert.equal(await pendingVerification, undefined);
  assert.deepEqual(getEventListeners(verifying.signal, "abort"), []);
  assert.deepEqual(env.diagnostics[1][1]?.pendingAtAbort, ["probe"]);
  assert.deepEqual(env.reasons(), ["binding-refresh-cancelled", "binding-refresh-cancelled"]);
});

test("Grok requires the native cwd, selected model, thinking and verified provider", async () => {
  const env = fixture("grok");
  env.state.grokCwd = "/other-workspace";
  assert.equal(env.routes.readRoute(env.task, env.target, env.report), undefined);
  env.state.grokCwd = root;
  env.state.grokBinding = { ...grokBinding, model: "other-model" };
  assert.equal(env.routes.readRoute(env.task, env.target, env.report), undefined);
  env.state.grokBinding = grokBinding;
  env.task.originProfile!.mainThinkingMode = "low";
  assert.equal(env.routes.readRoute(env.task, env.target, env.report), undefined);
  env.task.originProfile!.mainThinkingMode = "high";
  env.setGrokProvider(async () => undefined);
  assert.equal(await env.routes.refresh(env.owner, env.report), undefined);
  env.setGrokProvider(async (_model, onReadError) => { onReadError(); return undefined; });
  assert.equal(await env.routes.refresh(env.owner, env.report), undefined);
  env.setGrokProvider(async () => ({ ...grokProvider, providerIdentity: "other-provider" }));
  assert.equal(await env.routes.refresh(env.owner, env.report), undefined);
  env.setGrokProvider(async () => ({ ...grokProvider, apiKey: "other-fixture-key" }));
  assert.equal(await env.routes.refresh(env.owner, env.report), undefined);
  assert.deepEqual(env.reasons(), ["permit-workspace-changed", "route-changed", "route-changed",
    "unverified-route", "provider-unavailable", "route-changed", "route-changed"]);
});

test("Pi verifies its native session file, UI session, thinking and canonical cwd", async () => {
  const env = fixture("pi");
  env.state.piBinding = { ...piBinding, sessionFile: "/fixture/other.jsonl" };
  assert.equal(env.routes.readRoute(env.task, env.target, env.report), undefined);
  env.state.piBinding = { ...piBinding, uiSessionId: "other-ui-session" };
  assert.equal(env.routes.readRoute(env.task, env.target, env.report), undefined);
  env.state.piBinding = { ...piBinding, route: { ...piBinding.route, thinking: "low" } };
  assert.equal(env.routes.readRoute(env.task, env.target, env.report), undefined);
  env.state.piBinding = piBinding;
  env.setRealpath(async () => { throw new Error("fixture realpath failure"); });
  assert.equal(await env.routes.refresh(env.owner, env.report), undefined);
  env.state.root = "/fixture/symlink";
  env.setRealpath(async path => { assert.equal(path, env.state.root); return root; });
  const verified = env.routes.readRoute(env.task, env.target);
  assert.equal(verified?.cli, "pi");
  const fork = env.routes.preparePiFork(env.owner, verified, env.state.root);
  const signal = new AbortController().signal;
  assert.equal(await fork(signal, env.report), true);
  env.state.root = "/different-alias";
  assert.equal(await fork(signal, env.report), false);
  env.setPiVerification(async () => false);
  assert.equal(await env.routes.refresh(env.owner, env.report), undefined);
  assert.deepEqual(env.reasons(), ["thread-mismatch", "thread-mismatch", "route-changed", "permit-workspace-changed", "route-changed"]);
});

test("Grok and Pi reject replaced bindings and cancelled owners after asynchronous verification", async () => {
  for (const cli of ["grok", "pi"] as const) {
    for (const cancelled of [false, true]) {
      const env = fixture(cli);
      const entered = deferred<void>();
      const release = deferred<void>();
      if (cli === "grok") {
        env.setGrokProvider(async () => { entered.resolve(); await release.promise; return grokProvider; });
      } else {
        env.setPiVerification(async (runner, binding) => {
          assert.equal(runner, env.state.piRunner);
          assert.equal(binding, piBinding);
          entered.resolve();
          await release.promise;
          return true;
        });
      }
      const finish = env.holdCompaction();
      const controller = new AbortController();
      const pending = env.routes.refresh(env.owner, env.report, controller.signal);
      assert.equal(env.reads.task, 0);
      finish();
      await entered.promise;
      if (cancelled) controller.abort();
      else if (cli === "grok") env.state.grokBinding = { ...grokBinding };
      else {
        env.state.piRunner = makePiRunner();
        env.state.piBinding = { ...piBinding };
      }
      release.resolve();
      assert.equal(await pending, undefined);
      const rejection = cancelled ? ["binding-refresh-cancelled", ...(cli === "pi" ? ["route-changed"] : [])] : ["route-changed"];
      assert.deepEqual(env.reasons(), ["compaction-finished", ...rejection]);
      assert.deepEqual(getEventListeners(controller.signal, "abort"), []);
    }
  }
});

test("all refreshes respect stopping, task-read failures and the trigger-time preference", async () => {
  for (const cli of ["codex", "grok", "pi"] as const) {
    const env = fixture(cli);
    env.state.enabled = false;
    assert.equal(await env.routes.refresh(env.owner, env.report), undefined);
    assert.equal(env.reasons().at(-1), "disabled");
    const triggered = { ...env.owner, reviewEnabledAtTrigger: true } as const;
    assert.ok(await env.routes.refresh(triggered, env.report));
    env.state.deactivating = true;
    assert.equal(await env.routes.refresh(triggered, env.report), undefined);
    assert.equal(env.reasons().at(-1), "host-deactivating");
    env.state.deactivating = false;
    env.state.task = { ...env.task, userStopSource: "ai-panel" };
    assert.equal(await env.routes.refresh(triggered, env.report), undefined);
    assert.equal(env.reasons().at(-1), "task-inactive");
    env.state.task = null;
    env.state.taskFailure = "identity-lock-present";
    assert.equal(await env.routes.refresh(triggered, env.report), undefined);
    assert.equal(env.reasons().at(-1), "identity-lock-present");
  }
});
