import test = require("node:test");
import assert = require("node:assert/strict");
import { createKeyedStateOwnershipCoordinator, type StateOwnershipFields } from "../../extensionHost/modelSettingsStateOwnership";

type FixtureState = {
  primary: { value: number };
  secondary: { value: number };
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((finish) => { resolve = finish; });
  return { promise, resolve };
}

function createFixture() {
  let external: FixtureState = {
    primary: { value: 0 },
    secondary: { value: 0 },
  };
  let owned: FixtureState = structuredClone(external);
  const commits: string[] = [];
  const fields: StateOwnershipFields<FixtureState, keyof FixtureState> = {
    primary: {
      read: () => external.primary,
      write: (value) => { commits.push("primary"); external = { ...external, primary: value }; },
      adopt: (_external, cloneOperationValue) => { owned = { ...owned, primary: cloneOperationValue() }; },
    },
    secondary: {
      read: () => external.secondary,
      write: (value) => { commits.push("secondary"); external = { ...external, secondary: value }; },
      adopt: (_external, cloneOperationValue) => { owned = { ...owned, secondary: cloneOperationValue() }; },
    },
  };
  const coordinator = createKeyedStateOwnershipCoordinator({
    fields,
    getOwnedState: () => owned,
  });
  return {
    coordinator,
    get external() { return external; },
    get owned() { return owned; },
    commits,
    setExternal(next: FixtureState) { external = next; },
  };
}

test("captures a cloned owned value before committing a changed key", () => {
  const fixture = createFixture();
  const update = fixture.coordinator.wrap(() => {
    fixture.owned.primary.value = 2;
    assert.equal(fixture.external.primary.value, 0, "the operation mutates its clone");
  }, ["primary"]);

  update();

  assert.deepEqual(fixture.external.primary, { value: 2 });
  assert.deepEqual(fixture.commits, ["primary"]);
});

test("does not overwrite an external write made during an async operation", async () => {
  const fixture = createFixture();
  const wait = deferred();
  const update = fixture.coordinator.wrap(async () => {
    fixture.owned.primary.value = 4;
    await wait.promise;
  }, ["primary"]);

  const running = update();
  await Promise.resolve();
  fixture.setExternal({ ...fixture.external, primary: { value: 99 } });
  wait.resolve();
  await running;

  assert.equal(fixture.external.primary.value, 99);
  assert.deepEqual(fixture.commits, []);
});

test("runs independent keys in parallel", async () => {
  const fixture = createFixture();
  const primaryWait = deferred();
  const secondaryWait = deferred();
  let active = 0;
  let maximumActive = 0;
  const updatePrimary = fixture.coordinator.wrap(async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    fixture.owned.primary.value = 1;
    await primaryWait.promise;
    active -= 1;
  }, ["primary"]);
  const updateSecondary = fixture.coordinator.wrap(async () => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    fixture.owned.secondary.value = 2;
    await secondaryWait.promise;
    active -= 1;
  }, ["secondary"]);

  const primary = updatePrimary();
  await Promise.resolve();
  const secondary = updateSecondary();
  await Promise.resolve();
  assert.equal(maximumActive, 2);

  primaryWait.resolve();
  secondaryWait.resolve();
  await Promise.all([primary, secondary]);
  assert.deepEqual(fixture.external, { primary: { value: 1 }, secondary: { value: 2 } });
});

test("serializes operations that own a shared key in call order", async () => {
  const fixture = createFixture();
  const firstWait = deferred();
  const secondWait = deferred();
  const events: string[] = [];
  const first = fixture.coordinator.wrap(async () => {
    events.push("first-start");
    fixture.owned.primary.value = 1;
    await firstWait.promise;
    events.push("first-end");
  }, ["primary"]);
  const second = fixture.coordinator.wrap(async () => {
    events.push("second-start");
    fixture.owned.primary.value = 2;
    await secondWait.promise;
    events.push("second-end");
  }, ["primary"]);

  const firstRun = first();
  await Promise.resolve();
  const secondRun = second();
  await Promise.resolve();
  assert.deepEqual(events, ["first-start"]);

  firstWait.resolve();
  await firstRun;
  await Promise.resolve();
  assert.deepEqual(events, ["first-start", "first-end", "second-start"]);

  secondWait.resolve();
  await secondRun;
  assert.deepEqual(fixture.external.primary, { value: 2 });
});

test("commits changed values on rejection and releases the key lock", async () => {
  const fixture = createFixture();
  const failing = fixture.coordinator.wrap(async () => {
    fixture.owned.primary.value = 3;
    throw new Error("operation failed");
  }, ["primary"]);

  await assert.rejects(failing(), /operation failed/);
  assert.deepEqual(fixture.external.primary, { value: 3 });

  const following = fixture.coordinator.wrap(async () => {
    fixture.owned.primary.value = 4;
  }, ["primary"]);
  await following();
  assert.deepEqual(fixture.external.primary, { value: 4 });
});

test("commits only keys owned by the operation", () => {
  const fixture = createFixture();
  const update = fixture.coordinator.wrap(() => {
    fixture.owned.primary.value = 5;
    fixture.owned.secondary.value = 6;
  }, ["primary"]);

  update();

  assert.deepEqual(fixture.external, { primary: { value: 5 }, secondary: { value: 0 } });
  assert.deepEqual(fixture.commits, ["primary"]);
});

test("commits an in-place workspace settings update through its setter", () => {
  type WorkspaceFixture = {
    workspaceSettings: { interactiveModeByCli: { codex?: string } };
  };
  let external: WorkspaceFixture = { workspaceSettings: { interactiveModeByCli: {} } };
  let owned: WorkspaceFixture = structuredClone(external);
  let setterCalls = 0;
  const coordinator = createKeyedStateOwnershipCoordinator({
    fields: {
      workspaceSettings: {
        read: () => external.workspaceSettings,
        write: (value) => {
          setterCalls += 1;
          external = { workspaceSettings: value };
        },
        adopt: (_external, cloneOperationValue) => {
          owned = { workspaceSettings: cloneOperationValue() };
        },
      },
    } satisfies StateOwnershipFields<WorkspaceFixture, keyof WorkspaceFixture>,
    getOwnedState: () => owned,
  });
  const update = coordinator.wrap(() => {
    owned.workspaceSettings.interactiveModeByCli.codex = "coding";
  }, ["workspaceSettings"]);

  update();

  assert.equal(setterCalls, 1);
  assert.equal(external.workspaceSettings.interactiveModeByCli.codex, "coding");
});

test("captures only a comparison baseline when a field retains external identity", () => {
  type StoreFixture = {
    store: { models: string[] };
  };
  let external: StoreFixture = { store: { models: ["original"] } };
  let owned = external;
  let cloneCalls = 0;
  let setterCalls = 0;
  const coordinator = createKeyedStateOwnershipCoordinator({
    fields: {
      store: {
        read: () => external.store,
        write: (value) => {
          setterCalls += 1;
          external = { store: value };
        },
        adopt: (value) => { owned = { store: value }; },
      },
    } satisfies StateOwnershipFields<StoreFixture, keyof StoreFixture>,
    getOwnedState: () => owned,
    clone: <T>(value: T): T => {
      cloneCalls += 1;
      return structuredClone(value);
    },
  });
  const read = coordinator.wrap(() => owned.store, ["store"]);

  assert.strictEqual(read(), external.store);
  assert.equal(cloneCalls, 1);
  assert.strictEqual(read(), external.store);
  assert.equal(cloneCalls, 2);
  assert.equal(setterCalls, 0);

  const update = coordinator.wrap(() => {
    owned = { store: { models: ["stale"] } };
    external.store.models.push("concurrent");
  }, ["store"]);

  update();

  assert.equal(cloneCalls, 3);
  assert.equal(setterCalls, 0);
  assert.deepEqual(external.store.models, ["original", "concurrent"]);
});
