import test = require("node:test");
import assert = require("node:assert/strict");
import { installVscodeMock } from "../vscodeMock";

installVscodeMock();

const {
  createInteractiveTurnStrategies,
  runInteractiveTurn,
  resolveInteractiveTurnCapability,
} = require("../../extensionHost/interactiveTurnStrategy") as typeof import("../../extensionHost/interactiveTurnStrategy");

test("interactive turn strategy registry includes ZCode and Pi beside the existing CLIs", () => {
  const strategies = createInteractiveTurnStrategies();
  assert.deepEqual(Object.keys(strategies).sort(), ["claude", "codex", "dsh", "grok", "kimi-code", "pi", "zcode"]);
  assert.equal(Object.prototype.hasOwnProperty.call(strategies, "opencode"), false);
  assert.equal("opencode" in strategies, false);
  assert.equal(typeof strategies.codex.runAttempt, "function");
  assert.equal(typeof strategies.claude.runAttempt, "function");
  assert.equal(typeof strategies.grok.runAttempt, "function");
  assert.equal(typeof strategies.dsh.runAttempt, "function");
  assert.equal(typeof strategies["kimi-code"].runAttempt, "function");
  assert.equal(typeof strategies.zcode.runAttempt, "function");
  assert.equal(typeof strategies.pi.runAttempt, "function");
});

test("interactive turn capability resolves every registered strategy and reports unsupported CLIs", () => {
  const strategies = createInteractiveTurnStrategies();
  for (const cli of ["claude", "codex", "dsh", "grok", "kimi-code", "pi", "zcode"] as const) {
    const capability = resolveInteractiveTurnCapability(cli, strategies);
    assert.equal(capability.supported, true, `${cli} should have an interactive turn strategy`);
    if (capability.supported) {
      assert.equal(capability.cli, cli);
      assert.equal(capability.strategy, strategies[cli]);
    }
  }

  const unsupported = resolveInteractiveTurnCapability("opencode", strategies);
  assert.deepEqual(unsupported, {
    supported: false,
    cli: "opencode",
    feature: "interactive-turn",
    reason: "opencode CLI 不支持交互式回合执行。",
  });
});

test("running an unsupported interactive turn fails with a structured CLI capability code", async () => {
  const strategies = createInteractiveTurnStrategies();
  await assert.rejects(
    runInteractiveTurn(strategies, { cli: "opencode" } as unknown as import("../../extensionHost/interactiveTurnStrategy").InteractiveTurnAttemptPort),
    error => {
      assert.equal((error as NodeJS.ErrnoException).code, "UNSUPPORTED_CLI_FEATURE");
      assert.equal((error as { cli?: string }).cli, "opencode");
      assert.equal((error as { feature?: string }).feature, "interactive-turn");
      assert.match((error as Error).message, /不支持交互式回合执行/u);
      return true;
    },
  );
});
