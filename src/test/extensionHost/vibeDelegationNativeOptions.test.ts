import test = require("node:test");
import assert = require("node:assert/strict");
import {
  captureVibeDelegationNativeTurn,
  getVibeDelegationNativePermissionReason,
  publishVibeDelegationNativeOptions,
  readVibeDelegationNativeOptions,
  verifyVibeDelegationNativeSend,
  type VibeNativeOptions,
} from "../../extensionHost/vibeDelegationNativeOptions";

function setup() {
  let current = true;
  let selection = { ready: true, configId: "profile", revision: "revision-1" };
  const verified: unknown[] = [];
  const boundary = { kind: "read-only" as const };
  return {
    async turn(cli: "kimi-code" | "zcode" | "pi", child = false) {
      return captureVibeDelegationNativeTurn({
        cli, workspaceKey: "workspace", configId: "profile",
        readSelection: async () => selection,
        isCurrent: () => current,
        ...(child ? { child: {
          model: cli === "pi" ? "provider/model" : "model",
          thinkingMode: cli === "pi" ? "ultra" : "high",
          verifyBeforeSend: async (actual) => { verified.push(actual); },
        } } : {}),
      });
    },
    options: (cli: "kimi-code" | "zcode" | "pi"): VibeNativeOptions => ({
      model: cli === "pi" ? "provider/model" : "model",
      modelOptions: [{ value: cli === "pi" ? "provider/model" : "model", label: "Model" }],
      thinkingMode: cli === "pi" ? "max" : "high",
      thinkingLevels: cli === "pi" ? ["off", "low", "max"] : ["off", "high"],
      thinkingStatus: "ready",
      modeId: "yolo",
    }),
    select(value: typeof selection) { selection = value; },
    stale() { current = false; },
    boundary,
    verified,
  };
}

test("native capability turns bind profile selection and publish only live session snapshots", async () => {
  const state = setup();
  const turn = await state.turn("kimi-code");
  const runner = {};
  const read = () => state.options("kimi-code");
  publishVibeDelegationNativeOptions(turn, { tabId: "tab", sessionId: "session", freshSession: true }, runner, () => true, read);
  assert.deepEqual(readVibeDelegationNativeOptions({
    cli: "kimi-code", workspaceKey: "workspace", configId: "profile", profileRevision: "revision-1",
  }, "model")?.snapshot.thinkingLevels, ["off", "high"]);
  assert.equal(readVibeDelegationNativeOptions({
    cli: "kimi-code", workspaceKey: "other", configId: "profile", profileRevision: "revision-1",
  }, "model"), null);
});

test("native send verification accepts the confirmed requested values and rejects changed profile or session", async () => {
  const state = setup();
  const turn = await state.turn("pi", true);
  assert.ok(turn);
  const session = { tabId: "child", sessionId: "native", freshSession: true };
  await verifyVibeDelegationNativeSend(turn, session, () => state.options("pi"), state.boundary);
  assert.deepEqual(state.verified, [{
    ...turn.profile, ...session, nativeSessionId: session.sessionId, model: "provider/model", thinkingMode: "max", thinkingLevels: ["off", "low", "max"],
    thinkingStatus: "ready", modeId: "yolo", boundary: state.boundary, sessionVerified: true,
  }]);
  const changed = await state.turn("zcode", true);
  assert.ok(changed);
  state.select({ ready: true, configId: "profile", revision: "revision-2" });
  await assert.rejects(verifyVibeDelegationNativeSend(changed, session, () => state.options("zcode"), state.boundary), { code: "STALE_OPTIONS" });
});

test("native send verification blocks a model or thinking value that the prepared session did not apply", async () => {
  const state = setup();
  const turn = await state.turn("kimi-code", true);
  assert.ok(turn);
  await assert.rejects(verifyVibeDelegationNativeSend(turn, {
    tabId: "child", sessionId: "native", freshSession: true,
  }, () => ({ ...state.options("kimi-code"), model: "other-model" }), state.boundary), { code: "INVALID_OPTION" });
  await assert.rejects(verifyVibeDelegationNativeSend(turn, {
    tabId: "child", sessionId: "native", freshSession: true,
  }, () => ({ ...state.options("kimi-code"), thinkingMode: "low" }), state.boundary), { code: "INVALID_OPTION" });
  assert.deepEqual(state.verified, []);
});

test("native send verification blocks a changed Tab owner before prompting", async () => {
  const state = setup();
  const turn = await state.turn("pi", true);
  assert.ok(turn);
  state.stale();
  await assert.rejects(verifyVibeDelegationNativeSend(turn, {
    tabId: "child", sessionId: "native", freshSession: true,
  }, () => state.options("pi"), state.boundary), { code: "STALE_OPTIONS" });
});

test("empty native thinking capabilities are distinct from unknown capabilities", async () => {
  const state = setup();
  const turn = await state.turn("zcode", true);
  assert.ok(turn);
  const options = { ...state.options("zcode"), thinkingLevels: [], thinkingStatus: "ready" as const };
  await assert.rejects(verifyVibeDelegationNativeSend(turn, {
    tabId: "child", sessionId: "native", freshSession: true,
  }, () => options, state.boundary), { code: "INVALID_OPTION" });
});

test("switching ownership while the final profile read is pending prevents native dispatch", async () => {
  const state = setup();
  const turn = await state.turn("kimi-code", true);
  assert.ok(turn);
  const selection = await turn.readSelection();
  let reads = 0;
  turn.readSelection = async () => {
    if (++reads === 2) state.stale();
    return selection;
  };
  await assert.rejects(verifyVibeDelegationNativeSend(turn, {
    tabId: "late-child", sessionId: "native", freshSession: true,
  }, () => state.options("kimi-code"), state.boundary), { code: "STALE_OPTIONS" });
  assert.equal(state.verified.length, 1);
});

test("native sessions need a fresh identity and independent permission evidence", async () => {
  const state = setup();
  for (const cli of ["kimi-code", "zcode", "pi"] as const) {
    const turn = await state.turn(cli, true);
    assert.ok(turn);
    const session = { tabId: "isolated-child", sessionId: "native", freshSession: true };
    await assert.rejects(verifyVibeDelegationNativeSend(turn, session, () => state.options(cli), undefined), {
      code: "PERMISSION_UNAVAILABLE",
    });
    await assert.rejects(verifyVibeDelegationNativeSend(turn, { ...session, freshSession: false },
      () => state.options(cli), state.boundary), { code: "STALE_OPTIONS" });
  }
  assert.deepEqual(state.verified, []);
});

test("Pi permission reason identifies missing read-only evidence and unavailable write grants", () => {
  const reason = getVibeDelegationNativePermissionReason("pi");
  assert.match(reason, /缺少独立新会话的受控只读边界证据/);
  assert.match(reason, /写入委派当前不可用/);
});

test("Pi native verification forwards only the confirmed read-only child boundary", async () => {
  const state = setup();
  const turn = await state.turn("pi", true);
  assert.ok(turn);
  const session = { tabId: "child-read", sessionId: "native-read", freshSession: true };
  await verifyVibeDelegationNativeSend(turn, session, () => state.options("pi"), state.boundary);
  assert.equal((state.verified[0] as { boundary: { kind: string } }).boundary.kind, "read-only");

  await assert.rejects(verifyVibeDelegationNativeSend(turn, session, () => state.options("pi"), {
    kind: "workspace-write", writableRoots: ["/workspace"],
  }), { code: "PERMISSION_UNAVAILABLE" });
  assert.equal(state.verified.length, 1);
});
