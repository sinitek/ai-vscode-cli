import { toPiNativeThinkingLevel } from "../config/piConfig";
import { CodexReviewBindingTrace, type BindingReporter } from "../interactive/codexReviewBindingTrace";
import type { readGrokReviewProvider } from "../interactive/grokReviewProvider";
import type { InteractiveRunnerManager } from "../interactive/manager";
import type { CloneReviewBindingDiagnosticReason, CloneReviewRoute } from "../loopplusclonereview";
import type { LoopTaskRecord, readLoopTaskRecord } from "../loopTaskStore";
import { grokReviewRoute } from "./loopPlusGrokReviewTransport";
import { readLoopPlusMainReviewBinding, readLoopPlusMainReviewIdentity, waitForLoopPlusReviewCompaction,
  type ReviewMainTarget } from "./loopPlusMainReviewBinding";
import type { CloneReviewOwner } from "./loopPlusOrchestration";
import type { readPiReviewBinding, verifyPiReviewBinding } from "./loopPlusPiReviewTransport";
import { reviewTaskReadFailure, type NativeReviewTarget } from "./loopPlusReviewPermit";
import type { CodexReviewBinding } from "./loopplusclonereviewcodextransport";

type IdentityDependencies = Parameters<typeof readLoopPlusMainReviewIdentity>[2];
type CodexRunner = Pick<NonNullable<ReturnType<InteractiveRunnerManager["getCodexRunner"]>>,
  "readCloneReviewBinding" | "refreshCloneReviewBindingForReview" | "cloneReviewContextFailure">;
type GrokEntry = NonNullable<ReturnType<InteractiveRunnerManager["getGrokReviewEntry"]>>;
type ReviewRouteHost = Pick<IdentityDependencies, "getTab" | "tabContext"> & {
  workspaceKey: () => string;
  workspaceRoot: () => string | undefined;
  mappedThread: (cli: ReviewMainTarget["cli"], session: string) => ReturnType<IdentityDependencies["mappedThread"]>;
  readTask: typeof readLoopTaskRecord;
  isDeactivating: () => boolean;
  reviewEnabled: () => boolean;
  activeCompaction: (tabId: CloneReviewOwner["target"]["tabId"]) => ReturnType<Parameters<typeof waitForLoopPlusReviewCompaction>[0]>;
  compactionTimeoutMs: number;
};
type CodexRoutes = {
  runner: (session: string) => CodexRunner | null;
  selection: IdentityDependencies["selection"];
};
type GrokRoutes = {
  entry: (session: ReviewMainTarget["sessionId"]) => (Pick<GrokEntry, "configId" | "model" | "thinkingMode" | "cwd">
    & { runner: Pick<GrokEntry["runner"], "readReviewIdentity"> }) | undefined;
  readProvider: (model: string, onReadError: () => void) => ReturnType<typeof readGrokReviewProvider>;
};
type PiRoutes = {
  runner: (session: string) => ReturnType<InteractiveRunnerManager["getPiRunner"]>;
  readBinding: typeof readPiReviewBinding;
  verifyBinding: typeof verifyPiReviewBinding;
  realpath: (root: string) => Promise<string>;
};

export type LoopPlusReviewRouteCapability = Readonly<
  | { cli: ReviewMainTarget["cli"]; supported: true }
  | { cli: ReviewMainTarget["cli"]; supported: false; reason: "unverified-cli" }
>;

export function createLoopPlusReviewRoutes(host: ReviewRouteHost, { codex, grok, pi }: {
  codex: CodexRoutes; grok: GrokRoutes; pi: PiRoutes;
}) {
  const grokSelection: IdentityDependencies["selection"] = session => {
    const entry = grok.entry(session);
    return entry ? { configId: entry.configId ?? null, model: entry.model } : null;
  };
  const piSelection: IdentityDependencies["selection"] = session => {
    const binding = pi.readBinding(pi.runner(session));
    return binding ? { configId: binding.launch.configId, model: binding.launch.selectedModel } : null;
  };

  function identityDependencies(cli: ReviewMainTarget["cli"], selection: IdentityDependencies["selection"],
    trace?: CodexReviewBindingTrace): IdentityDependencies {
    return {
      workspaceKey: host.workspaceKey(), getTab: host.getTab, selection,
      tabContext: trace ? tab => trace.measureSync("tab-context", () => host.tabContext(tab)) : host.tabContext,
      mappedThread: session => host.mappedThread(cli, session),
      readBinding: (session, thread) => codex.runner(session)?.readCloneReviewBinding(thread),
    };
  }

  function readCodexRoute(task: LoopTaskRecord, target: ReviewMainTarget, report?: BindingReporter) {
    const binding = readLoopPlusMainReviewBinding(task, target, identityDependencies("codex", codex.selection), report);
    if (!binding) return;
    const route: CloneReviewRoute = Object.freeze({ cli: "codex", configId: binding.configurationId,
      model: binding.model, thinking: binding.thinking, mainSessionId: binding.mainSessionId });
    return { cli: "codex" as const, route, binding };
  }

  function readGrokRoute(task: LoopTaskRecord, target: ReviewMainTarget, report?: BindingReporter) {
    const main = readLoopPlusMainReviewIdentity(task, target, identityDependencies("grok", grokSelection), report);
    if (!main) return;
    const entry = grok.entry(target.sessionId);
    if (!entry) { report?.("runner-unavailable"); return; }
    if (entry.cwd !== host.workspaceRoot()) { report?.("permit-workspace-changed"); return; }
    const binding = entry.runner.readReviewIdentity(main.thread);
    if (!binding) { report?.("binding-context-missing"); return; }
    if (binding.model !== main.model || task.originProfile?.mainThinkingMode && entry.thinkingMode !== task.originProfile.mainThinkingMode) {
      report?.("route-changed");
      return;
    }
    return { cli: "grok" as const, binding, route: grokReviewRoute(binding, entry.configId, entry.thinkingMode) };
  }

  function readPiRoute(task: LoopTaskRecord, target: ReviewMainTarget, report?: BindingReporter) {
    const main = readLoopPlusMainReviewIdentity(task, target, identityDependencies("pi", piSelection), report);
    if (!main) return;
    const runner = pi.runner(main.sessionId);
    const binding = pi.readBinding(runner);
    if (!binding || !runner) { report?.("binding-context-missing"); return; }
    if (binding.sessionFile !== main.thread || binding.uiSessionId !== main.sessionId) {
      report?.("thread-mismatch");
      return;
    }
    const taskThinking = task.originProfile?.mainThinkingMode;
    if (taskThinking && toPiNativeThinkingLevel(taskThinking) !== toPiNativeThinkingLevel(binding.route.thinking)) {
      report?.("route-changed");
      return;
    }
    return { cli: "pi" as const, runner, binding, route: binding.route };
  }

  function waitForCompaction(owner: CloneReviewOwner, signal?: AbortSignal) {
    return waitForLoopPlusReviewCompaction(() => host.activeCompaction(owner.target.tabId), signal, host.compactionTimeoutMs);
  }

  function canRefresh(owner: CloneReviewOwner, report?: BindingReporter) {
    if (host.isDeactivating()) { report?.("host-deactivating"); return false; }
    if (!owner.reviewEnabledAtTrigger && !host.reviewEnabled()) { report?.("disabled"); return false; }
    return true;
  }

  function readRunningTask(owner: CloneReviewOwner, report?: BindingReporter, trace?: CodexReviewBindingTrace) {
    let missing: CloneReviewBindingDiagnosticReason = "task-read-unavailable";
    const read = () => host.readTask(owner.taskId, { waitForIdentityLock: true,
      onUnavailable: reason => {
        missing = reviewTaskReadFailure(reason);
        if (trace) report?.(missing);
      } });
    const task = trace ? trace.measureSync("task-read", read) : read();
    if (!task) {
      if (trace) trace.reject("task-read");
      else report?.(missing);
      return;
    }
    if (task.status !== "running" || task.runtimeInterrupted || task.userStopSource) {
      report?.("task-inactive");
      return;
    }
    return task;
  }

  async function refreshCodex(owner: CloneReviewOwner, reportDiagnostic?: BindingReporter, signal?: AbortSignal,
    expected?: { binding: CodexReviewBinding; root: string; runner: CodexRunner | null }) {
    const trace = new CodexReviewBindingTrace();
    let outcome: CloneReviewBindingDiagnosticReason = "binding-refresh-failed";
    const report = (reason: CloneReviewBindingDiagnosticReason) => {
      if (reason === "compaction-finished") reportDiagnostic?.(reason);
      else if (outcome === "binding-refresh-failed" || (reason !== "binding-refresh-failed" && reason !== "identity-changed")) outcome = reason;
    };
    const interrupted = () => trace.interrupted();
    signal?.addEventListener("abort", interrupted, { once: true });
    try {
      const session = owner.target.sessionId;
      if (!session) { report("session-unavailable"); return; }
      const thread = host.mappedThread("codex", session) ?? session;
      const root = expected?.root ?? host.workspaceRoot();
      const wait = await trace.measure("compaction", () => waitForCompaction(owner, signal));
      if (wait) {
        report(wait);
        if (wait !== "compaction-finished") return;
      }
      // Admission can use a runner registered by compaction. A fork keeps the runner that authorized its route.
      const runner = codex.runner(session);
      if (expected && expected.runner !== runner) { report("runner-replaced"); return; }
      if (!runner) { report("runner-unavailable"); return; }
      const current = () => trace.measureSync("task-identity", () => {
        if (signal?.aborted) { report("binding-refresh-cancelled"); return false; }
        if (!root || host.workspaceRoot() !== root) { report("permit-workspace-changed"); return false; }
        if (!canRefresh(owner, report)) return false;
        if (codex.runner(session) !== runner) { report("runner-replaced"); return false; }
        const task = readRunningTask(owner, report, trace);
        if (!task) return false;
        const identity = readLoopPlusMainReviewIdentity(task, owner.target, identityDependencies("codex", codex.selection, trace), report, thread);
        if (!identity) return false;
        if (expected && expected.binding.mainSessionId !== thread) { report("thread-mismatch"); return false; }
        if (expected && (identity.model !== expected.binding.model
          || task.originProfile?.mainThinkingMode && task.originProfile.mainThinkingMode !== expected.binding.thinking)) {
          report("route-changed");
          return false;
        }
        return true;
      });
      if (!await runner.refreshCloneReviewBindingForReview(thread, report, { current, expectedProvider: expected?.binding, signal, trace })
        || !current()) return;
      const binding = runner.readCloneReviewBinding(thread);
      if (binding) outcome = "binding-refreshed";
      else report(runner.cloneReviewContextFailure(thread) ?? "binding-context-missing");
      return binding;
    } finally {
      signal?.removeEventListener("abort", interrupted);
      reportDiagnostic?.(signal?.aborted ? "binding-refresh-cancelled" : outcome, trace.snapshot());
    }
  }

  type GrokRoute = NonNullable<ReturnType<typeof readGrokRoute>>;
  type PiRoute = NonNullable<ReturnType<typeof readPiRoute>>;
  type VerifiedRoute = NonNullable<ReturnType<typeof readCodexRoute>> | GrokRoute | PiRoute;

  function currentAfterCompaction<T extends GrokRoute | PiRoute>(owner: CloneReviewOwner,
    readRoute: (task: LoopTaskRecord, target: ReviewMainTarget, report?: BindingReporter) => T | undefined,
    report?: BindingReporter, signal?: AbortSignal,
  ) {
    if (signal?.aborted) { report?.("binding-refresh-cancelled"); return; }
    if (!canRefresh(owner, report)) return;
    const task = readRunningTask(owner, report);
    const verified = task && readRoute(task, owner.target, report);
    return verified?.cli === owner.target.cli ? verified : undefined;
  }

  async function refreshGrok(owner: CloneReviewOwner, report?: BindingReporter, signal?: AbortSignal) {
    const wait = await waitForCompaction(owner, signal);
    if (wait) { report?.(wait); if (wait !== "compaction-finished") return; }
    const current = () => currentAfterCompaction(owner, readGrokRoute, report, signal);
    const verified = current();
    if (!verified) return;
    const { binding } = verified;
    let unreadable = false;
    const provider = await grok.readProvider(binding.model, () => { unreadable = true; });
    if (!provider || provider.providerIdentity !== binding.providerIdentity || provider.apiKey !== binding.apiKey) {
      report?.(unreadable ? "provider-unavailable" : provider ? "route-changed" : "unverified-route");
      return;
    }
    const latest = current();
    if (!latest) return;
    if (latest.binding !== binding) { report?.("route-changed"); return; }
    return binding;
  }

  async function refreshPi(owner: CloneReviewOwner, report?: BindingReporter, signal?: AbortSignal) {
    const wait = await waitForCompaction(owner, signal);
    if (wait) { report?.(wait); if (wait !== "compaction-finished") return; }
    const current = () => currentAfterCompaction(owner, readPiRoute, report, signal);
    const verified = current();
    if (!verified) return;
    const { runner, binding } = verified;
    const root = host.workspaceRoot();
    if (!root || await pi.realpath(root).catch(() => undefined) !== binding.launch.cwd) {
      report?.("permit-workspace-changed");
      return;
    }
    if (!await pi.verifyBinding(runner, binding) || current()?.binding !== binding) {
      report?.("route-changed");
      return;
    }
    return binding;
  }

  type RouteStrategy = {
    runner: (session: string) => object | null | undefined;
    selection: IdentityDependencies["selection"];
    readRoute: (task: LoopTaskRecord, target: ReviewMainTarget, report?: BindingReporter) => VerifiedRoute | undefined;
    refresh: (owner: CloneReviewOwner, report?: BindingReporter, signal?: AbortSignal) => Promise<VerifiedRoute["binding"] | undefined>;
  };
  const grokRunner = (session: string) => grok.entry(session)?.runner;
  const strategies = new Map<ReviewMainTarget["cli"], RouteStrategy>([
    ["codex", { runner: codex.runner, selection: codex.selection, readRoute: readCodexRoute,
      refresh: async (owner, report, signal) => refreshCodex(owner, report, signal) }],
    ["grok", { runner: grokRunner, selection: grokSelection, readRoute: readGrokRoute, refresh: refreshGrok }],
    ["pi", { runner: pi.runner, selection: piSelection, readRoute: readPiRoute, refresh: refreshPi }],
  ]);

  function readIdentity(task: LoopTaskRecord, target: ReviewMainTarget, report?: BindingReporter) {
    const strategy = strategies.get(target.cli);
    if (!strategy) { report?.("unverified-cli"); return; }
    return readLoopPlusMainReviewIdentity(task, target, identityDependencies(target.cli, strategy.selection), report);
  }

  function refresh(owner: CloneReviewOwner, report?: BindingReporter, signal?: AbortSignal) {
    const strategy = strategies.get(owner.target.cli);
    if (!strategy) { report?.("unverified-cli"); return Promise.resolve(undefined); }
    return strategy.refresh(owner, report, signal);
  }

  return {
    readCapability(cli: ReviewMainTarget["cli"]): LoopPlusReviewRouteCapability {
      return strategies.has(cli) ? { cli, supported: true } : { cli, supported: false, reason: "unverified-cli" };
    },
    readIdentity,
    readPermitRunner(target: NativeReviewTarget) {
      return strategies.get(target.cli)?.runner(target.sessionId);
    },
    readRoute(task: LoopTaskRecord, target: ReviewMainTarget, report?: BindingReporter) {
      const strategy = strategies.get(target.cli);
      if (strategy) return strategy.readRoute(task, target, report);
      report?.("unverified-cli");
      return undefined;
    },
    refresh,
    prepareCodexFork(owner: CloneReviewOwner, verified: NonNullable<ReturnType<typeof readCodexRoute>>, root: string) {
      const runner = owner.target.sessionId ? codex.runner(owner.target.sessionId) : null;
      return async (signal: AbortSignal, report?: BindingReporter) => {
        const refreshed = await refreshCodex(owner, report, signal, { binding: verified.binding, root, runner });
        if (signal.aborted || !refreshed) return false;
        if (refreshed.configurationId === verified.route.configId) return true;
        report?.("route-changed");
        return false;
      };
    },
    preparePiFork(owner: CloneReviewOwner, verified: PiRoute, root: string) {
      return async (signal: AbortSignal, report?: BindingReporter) => {
        const refreshed = await refresh(owner, report, signal);
        return refreshed === verified.binding && host.workspaceRoot() === root;
      };
    },
  };
}
