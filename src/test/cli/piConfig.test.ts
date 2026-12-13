import * as os from "node:os";
import * as path from "node:path";
import test = require("node:test");
import assert = require("node:assert/strict");
import { buildPiRunArgs, buildPiRunEnvOverrides, resolvePiProfileConfig } from "../../config/piConfig";

test("Pi native arguments preserve provider/model IDs and native thinking levels exactly", () => {
  const profile = resolvePiProfileConfig(JSON.stringify({
    schemaVersion: 1,
    agentDir: "/tmp/pi agent",
    sessionDir: "/tmp/pi sessions",
    model: "openrouter/anthropic/claude-sonnet-4.5",
    thinking: "max",
  }), { platform: "linux" });
  assert.deepEqual(buildPiRunArgs(profile), [
    "--session-dir", path.posix.join(os.homedir(), ".pi", "session"),
    "--model", "openrouter/anthropic/claude-sonnet-4.5",
    "--thinking", "max",
  ]);
  assert.deepEqual(buildPiRunEnvOverrides(profile), { PI_CODING_AGENT_DIR: "/tmp/pi agent" });
});

test("Pi arguments omit model and thinking when native defaults are inherited", () => {
  const profile = resolvePiProfileConfig('{"schemaVersion":1}', { homeDir: "/home/tester", platform: "linux" });
  assert.deepEqual(buildPiRunArgs(profile), [
    "--session-dir", "/home/tester/.pi/session",
  ]);
  assert.deepEqual(buildPiRunEnvOverrides(profile), { PI_CODING_AGENT_DIR: "/home/tester/.pi/agent" });
});
