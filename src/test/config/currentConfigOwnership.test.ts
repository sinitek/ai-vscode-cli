import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";
import type { CliName } from "../../cli/types";
import type { PanelState } from "../../webview/types";

installVscodeMock();

const { buildConfigHeartbeatSnapshot, shouldRefreshConfigHeartbeat } = require("../../configHeartbeatSnapshot") as typeof import("../../configHeartbeatSnapshot");
const { ensureCliModelStore } = require("../../modelSelectionStore") as typeof import("../../modelSelectionStore");
const { areConfigStateRevisionsCurrent, createConfigHeartbeatCoordinator, loadConfigStateByCli, loadConfigStateWithDeps } = require("../../webviewCommandCoordinator") as typeof import("../../webviewCommandCoordinator");

test("refreshing native configuration cannot change or invent the user's profile selection", async () => {
  for (const preferred of ["selected", "deleted", undefined]) {
    const commits: (string | null)[] = [];
    const state = await loadConfigStateWithDeps("claude", {
      workspaceSettings: { activeConfigIdByCli: { claude: preferred } },
      getConfigList: async () => ["selected", "native-matched"].map((id) => ({
        id, name: id, platform: "claude", content: JSON.stringify({ profile: id }), createdAt: 1, updatedAt: 1,
      })),
      getConfigOrder: async () => ({}),
      getCurrentConfig: async () => ({ content: '{"profile":"native-matched"}' }),
      setWorkspaceActiveConfigId: (_cli, configId) => { commits.push(configId); },
      setLastConfigStateLoadError: () => undefined,
      logInfo: () => undefined,
      logError: () => undefined,
      errorToMessage: String,
    });
    assert.equal(state.activeConfigId, preferred === "selected" ? "selected" : null);
    assert.deepEqual(commits, preferred === "deleted" ? [null] : []);
  }
});

test("Pi uses its first saved profile until a shared profile is explicitly selected", async () => {
  const observe = (configId: string | null) => loadConfigStateWithDeps("pi", {
    workspaceSettings: {},
    getConfigList: async () => ["first", "second"].map((id) => ({
      id, name: id, platform: "pi", configContent: '{"schemaVersion":2}', createdAt: 1, updatedAt: 1,
    })),
    getConfigOrder: async () => ({ pi: ["second", "first"] }),
    getCurrentConfig: async () => ({ content: '{"schemaVersion":2}' }),
    readSharedConfigSelection: async () => ({ configId, revision: configId ?? "empty", profileDigest: null, ready: true }),
    setWorkspaceActiveConfigId: () => undefined,
    setLastConfigStateLoadError: () => undefined,
    logInfo: () => undefined,
    logError: () => undefined,
    errorToMessage: String,
  });
  const fallback = await observe(null);
  assert.equal(fallback.activeConfigId, "second");
  assert.equal(await areConfigStateRevisionsCurrent({ pi: fallback }, async () => ({ configId: null, revision: "empty" })), true);
  assert.equal(await areConfigStateRevisionsCurrent({ pi: fallback }, async () => ({ configId: "first", revision: "first" })), false);
  assert.equal((await observe("first")).activeConfigId, "first");
});

test("heartbeat follows another window's committed selection instead of the stale local preference or disk match", async () => {
  const commits: (string | null)[] = [];
  const state = await loadConfigStateWithDeps("claude", {
    workspaceSettings: { activeConfigIdByCli: { claude: "before" } },
    getConfigList: async () => ["before", "after"].map((id) => ({ id, name: id, platform: "claude", content: JSON.stringify({ profile: id }), createdAt: 1, updatedAt: 1 })),
    getConfigOrder: async () => ({}),
    getCurrentConfig: async () => ({ content: '{"profile":"before"}' }),
    readSharedConfigSelection: async () => ({ configId: "after", revision: "committed-after", profileDigest: "digest", ready: true }),
    setWorkspaceActiveConfigId: (_cli, configId) => { commits.push(configId); },
    setLastConfigStateLoadError: () => undefined,
    logInfo: () => undefined,
    logError: () => undefined,
    errorToMessage: String,
  });
  assert.equal(state.activeConfigId, "after");
  assert.equal(state.revision, "committed-after");
  assert.deepEqual(commits, ["after"]);
});

test("same-profile edits refresh the heartbeat when only the committed revision changes", () => {
  const config = { activeConfigId: "same-profile", revision: "before", configs: [{ id: "same-profile", name: "同一档案", platform: "codex" as const }] };
  const store = ensureCliModelStore();
  const deps = { resolveModelConfigIdForCli: () => "same-profile" };
  const before = buildConfigHeartbeatSnapshot("codex", config, store, deps);
  const unchanged = buildConfigHeartbeatSnapshot("codex", config, store, deps);
  const edited = buildConfigHeartbeatSnapshot("codex", { ...config, revision: "after" }, store, deps);
  assert.equal(shouldRefreshConfigHeartbeat(before, unchanged), false);
  assert.equal(shouldRefreshConfigHeartbeat(before, edited), true);
  assert.equal(edited.activeConfigId, before.activeConfigId);
});

function configState(configId: string | null, revision: string): PanelState["configState"] {
  return { configs: [], activeConfigId: configId, revision };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function publicationFixture() {
  const store = ensureCliModelStore();
  const posted: Array<PanelState["configState"]> = [];
  const committed: Array<PanelState["configState"]> = [];
  const fixture = {
    cli: "grok" as CliName,
    workspace: "workspace",
    config: configState("profile-a", "a"),
    childConfig: configState("kimi-a", "kimi-revision-a"),
    prepare: async () => {},
    synchronized: 0,
  };
  const coordinator = createConfigHeartbeatCoordinator({
    intervalMs: 1000,
    prepareWorkspace: () => undefined,
    getCurrentCli: () => fixture.cli,
    getWorkspaceKey: () => fixture.workspace,
    loadConfigState: async () => ({ state: fixture.config, error: null, commit: () => undefined }),
    readSharedSelection: async (cli) => {
      const state = cli === "kimi-code" ? fixture.childConfig : fixture.config;
      return { configId: state.activeConfigId, revision: state.revision! };
    },
    getModelStore: () => store,
    readNormalizedModelStoreFromDisk: () => store,
    setModelStore: () => undefined,
    resolveModelConfigIdForCli: (_cli, state) => state?.activeConfigId ?? null,
    preparePanelState: async ({ cli }, seed) => {
      const state = seed?.state ?? fixture.config;
      const states = await loadConfigStateByCli(async (targetCli) => {
        if (targetCli === cli) return state;
        if (targetCli === "kimi-code") return fixture.childConfig;
        return { configs: [], activeConfigId: null };
      });
      await fixture.prepare();
      return () => {
        committed.push(state);
        return { currentCli: cli, configState: state, configStateByCli: states } as PanelState;
      };
    },
    postState: (state) => { posted.push(state.configState); },
    syncConfigManagerPanel: () => { fixture.synchronized++; },
    logError: (event) => assert.fail(event),
    createDisposable: (dispose) => ({ dispose }),
  });
  return { fixture, coordinator, posted, committed };
}

test("a heartbeat already building an old profile cannot commit after an explicit publication", async () => {
  const { fixture, coordinator, posted, committed } = publicationFixture();
  const started = deferred();
  const finish = deferred();
  fixture.prepare = () => { started.resolve(); return finish.promise; };
  const heartbeat = coordinator.poll();
  await started.promise;
  fixture.prepare = async () => {};
  fixture.config = configState("profile-b", "b");
  await coordinator.publish();
  finish.resolve();
  await heartbeat;
  assert.deepEqual(committed, [fixture.config]);
  assert.deepEqual(posted, [fixture.config]);
  assert.equal(coordinator.getSnapshot()?.revision, "b");
  assert.equal(fixture.synchronized, 0);
  await coordinator.poll();
  assert.deepEqual(posted, [fixture.config]);
});

test("an overlapping explicit publisher waits for the newer request and a heartbeat leaves it alone", async () => {
  const { fixture, coordinator, posted } = publicationFixture();
  const first = deferred();
  const second = deferred();
  fixture.prepare = () => first.promise;
  let acknowledged = false;
  const older = coordinator.publish().then(() => { acknowledged = true; });
  fixture.config = configState(null, "b");
  fixture.prepare = () => second.promise;
  const newer = coordinator.publish();
  await coordinator.poll();
  first.resolve();
  await Promise.resolve();
  assert.equal(acknowledged, false);
  assert.deepEqual(posted, []);
  second.resolve();
  await Promise.all([older, newer]);
  assert.deepEqual(posted, [fixture.config]);
  assert.equal(coordinator.getSnapshot()?.activeConfigId, null);
});

test("refresh preparation cannot cross a workspace or CLI switch", async () => {
  for (const change of [{ workspace: "other" }, { cli: "codex" as CliName }]) {
    const { fixture, coordinator, posted, committed } = publicationFixture();
    const finish = deferred();
    fixture.prepare = () => finish.promise;
    const pending = coordinator.publish();
    Object.assign(fixture, change);
    finish.resolve();
    await pending;
    assert.deepEqual(posted, []);
    assert.deepEqual(committed, []);
    assert.equal(coordinator.getSnapshot(), null);
  }
});

test("a heartbeat refreshes a child CLI's same-profile edit while the selected CLI is unchanged", async () => {
  const { fixture, coordinator, posted } = publicationFixture();
  await coordinator.publish();
  fixture.childConfig = configState("kimi-a", "kimi-revision-b");
  await coordinator.poll();
  assert.equal(posted.length, 2);
  assert.equal(fixture.synchronized, 1);
  await coordinator.poll();
  assert.equal(posted.length, 2);
});

test("a non-current CLI revision change rejects the batch, including edits to the same profile", async () => {
  const states = await loadConfigStateByCli(async () => ({ configs: [], activeConfigId: null }));
  states.grok = configState("grok-profile", "grok-before");
  states.codex = configState(null, "codex-native");
  const selection = {
    grok: { configId: "grok-profile", revision: "grok-before" },
    codex: { configId: null, revision: "codex-native" },
  };
  const read = async (cli: CliName) => cli === "grok" || cli === "codex" ? selection[cli] : assert.fail(cli);
  assert.equal(await areConfigStateRevisionsCurrent(states, read), true);
  selection.grok.revision = "grok-edited";
  assert.equal(await areConfigStateRevisionsCurrent(states, read), false);
  selection.grok.revision = "grok-before";
  selection.grok.configId = "other-grok-profile";
  assert.equal(await areConfigStateRevisionsCurrent(states, read), false);
});
