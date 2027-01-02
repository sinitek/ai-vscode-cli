import test = require("node:test");
import assert = require("node:assert/strict");
import * as fs from "fs";
import * as path from "path";

import { createOpenCodeRuntimeConfigOverlay } from "../../cli/opencoderuntimeconfig";

const configContent = JSON.stringify({
  model: "provider/default",
  small_model: "provider/small",
  provider: {
    provider: {
      models: { default: {}, selected: {}, small: {}, tiny: {} },
    },
  },
});

test("creates a private runtime overlay and cleans it idempotently", () => {
  const result = createOpenCodeRuntimeConfigOverlay({
    configContent,
    primaryModel: "provider/selected",
    smallModel: "provider/tiny",
  });
  assert.equal(result.ok, true);
  assert.ok(result.overlay);
  const overlay = result.overlay!;
  assert.equal(overlay.envOverrides.OPENCODE_CONFIG, overlay.configPath);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(overlay.configPath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(overlay.configPath)).mode & 0o777, 0o700);
  }
  const parsed = JSON.parse(fs.readFileSync(overlay.configPath, "utf8")) as Record<string, unknown>;
  assert.equal(parsed.model, "provider/selected");
  assert.equal(parsed.small_model, "provider/tiny");
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, "permission"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(overlay.envOverrides, "OPENCODE_CONFIG_CONTENT"), false);
  overlay.cleanup();
  overlay.cleanup();
  assert.equal(fs.existsSync(overlay.configPath), false);
});

test("rejects unavailable runtime role models before writing a file", () => {
  const result = createOpenCodeRuntimeConfigOverlay({
    configContent,
    primaryModel: "provider/missing",
    smallModel: "provider/tiny",
  });
  assert.equal(result.ok, false);
  assert.equal(result.overlay, null);
  assert.match(result.issues[0]?.message ?? "", /not an available model/u);
});

test("overlay cleanup reports unknown content and can retry only after it is removed", () => {
  const overlay = createOpenCodeRuntimeConfigOverlay({ configContent, primaryModel: "provider/selected", smallModel: null }).overlay!;
  const root = path.dirname(overlay.configPath), unknown = path.join(root, "unowned.txt");
  try {
    fs.writeFileSync(unknown, "fixture");
    assert.deepEqual(overlay.cleanup(), { status: "failed", reason: "overlay-directory-has-unknown-content" });
    assert.equal(fs.existsSync(overlay.configPath), true);
    fs.unlinkSync(unknown);
    assert.equal(overlay.cleanup().status, "confirmed");
    assert.equal(overlay.cleanup().status, "confirmed");
    assert.equal(fs.existsSync(root), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("overlay cleanup preserves a replacement directory and reports removal errors without caching success", (t) => {
  const overlay = createOpenCodeRuntimeConfigOverlay({ configContent, primaryModel: "provider/selected", smallModel: null }).overlay!;
  const root = path.dirname(overlay.configPath), retained = root + "-retained";
  try {
    fs.renameSync(root, retained);
    fs.mkdirSync(root);
    assert.deepEqual(overlay.cleanup(), { status: "failed", reason: "overlay-directory-identity-changed" });
    assert.equal(fs.existsSync(root), true);
    fs.rmdirSync(root);
    fs.renameSync(retained, root);
    const removal = t.mock.method(fs, "rmdirSync", () => { throw Object.assign(new Error("busy fixture"), { code: "EBUSY" }); });
    assert.deepEqual(overlay.cleanup(), { status: "failed", reason: "overlay-removal-failed" });
    assert.equal(fs.existsSync(root), true);
    removal.mock.restore();
    assert.equal(overlay.cleanup().status, "confirmed");
    assert.equal(fs.existsSync(root), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(retained, { recursive: true, force: true });
  }
});

test("creates runtime overlays from OpenCode JSONC configuration", () => {
  const result = createOpenCodeRuntimeConfigOverlay({
    configContent: `{
      // Keep the official JSONC syntax supported.
      "model": "provider/default",
      "provider": {
        "provider": { "models": { "default": {}, "selected": {}, }, },
      },
    }`,
    primaryModel: "provider/selected",
    smallModel: null,
  });

  assert.equal(result.ok, true);
  assert.ok(result.overlay);
  const overlay = result.overlay!;
  const parsed = JSON.parse(fs.readFileSync(overlay.configPath, "utf8")) as Record<string, unknown>;
  assert.equal(parsed.model, "provider/selected");
  overlay.cleanup();
});


test("writes independent OpenCode reasoning effort overlays for both role models", () => {
  const result = createOpenCodeRuntimeConfigOverlay({
    configContent,
    primaryModel: "provider/selected",
    smallModel: "provider/tiny",
    primaryVariant: "high",
    smallVariant: "low",
  });
  assert.equal(result.ok, true);
  assert.ok(result.overlay);
  const overlay = result.overlay!;
  const parsed = JSON.parse(fs.readFileSync(overlay.configPath, "utf8")) as {
    provider: { provider: { models: Record<string, { options?: { reasoningEffort?: string } }> } };
  };
  assert.equal(parsed.provider.provider.models.selected.options?.reasoningEffort, "high");
  assert.equal(parsed.provider.provider.models.tiny.options?.reasoningEffort, "low");
  overlay.cleanup();
});

test("adds Loop peer MCP only to the private OpenCode runtime overlay", () => {
  const peer = {
    configure: () => ({ "mcp_servers.sinitek_loop_peer": {
      url: "http://127.0.0.1:46000/v1/peer/mcp",
      http_headers: { Authorization: "Bearer synthetic-secret" },
      enabled_tools: ["exchange"],
      tools: { exchange: { approval_mode: "approve" } },
    } }),
    isDiscovered: () => true,
    setAvailable: () => undefined,
    markReady: () => undefined,
  };
  const result = createOpenCodeRuntimeConfigOverlay({
    configContent: JSON.stringify({
      provider: { provider: { models: { default: {} } } },
      mcp: { servers: { existing: { type: "local", command: "fixture" } } },
    }),
    primaryModel: "provider/default",
    smallModel: null,
    loopPeerMcp: peer,
  });
  assert.equal(result.ok, true);
  const overlay = result.overlay!;
  const parsed = JSON.parse(fs.readFileSync(overlay.configPath, "utf8")) as {
    mcp: { servers: Record<string, { type: string; url?: string; headers?: Record<string, string>; protocol?: string }> };
  };
  assert.equal(parsed.mcp.servers.existing.type, "local");
  assert.deepEqual(parsed.mcp.servers.sinitek_loop_peer, {
    type: "remote",
    url: "http://127.0.0.1:46000/v1/peer/mcp",
    headers: { Authorization: "Bearer synthetic-secret" },
    oauth: false,
    codemode: false,
    pool: false,
    protocol: "legacy",
  });
  overlay.cleanup();
});

test("preserves the target profile's explicit task denial in the temporary config", () => {
  const result = createOpenCodeRuntimeConfigOverlay({
    configContent: JSON.stringify({
      model: "provider/default",
      permission: { edit: "ask", task: "deny" },
      provider: { provider: { models: { default: {} } } },
    }),
    primaryModel: "provider/default",
    smallModel: null,
  });
  assert.equal(result.ok, true);
  assert.ok(result.overlay);
  const overlay = result.overlay!;
  const parsed = JSON.parse(fs.readFileSync(overlay.configPath, "utf8")) as {
    permission?: Record<string, unknown>;
  };
  assert.deepEqual(parsed.permission, { edit: "ask", task: "deny" });
  overlay.cleanup();
});
