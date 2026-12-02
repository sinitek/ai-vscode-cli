import * as assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { resolveCodexReviewProvider } from "../../interactive/codexReviewProvider";
import { CodexReviewBindingTrace } from "../../interactive/codexReviewBindingTrace";

const providerId = "main-provider";
const codexExecutable = process.env.CODEX_REVIEW_TEST_EXECUTABLE;
const actualCodexAppServer = codexExecutable ? test : test.skip;
const fileContent = 'model_provider = "main-provider"\n\n[model_providers.main-provider]\nname = "existing"\nbase_url = "https://api.example.test/v1"\nrequires_openai_auth = true\n';

async function fixture(overrides: { wireApi?: string; writeStatus?: string; mismatchedOrigin?: boolean; authMethod?: string; key?: string; keyAfterAuth?: string; invalidateOnAuth?: () => void; effectiveDefaults?: Record<string, unknown>; sourceFile?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), "codex-review-provider-"));
  const configFile = join(root, "config.toml");
  await writeFile(configFile, fileContent);
  const canonicalConfigFile = await realpath(configFile);
  let version = "v1";
  const writes: unknown[] = [];
  const rpc = async (method: string, params: Record<string, unknown>) => {
    if (method === "account/read") return { account: { type: "apiKey" }, requiresOpenaiAuth: true };
    if (method === "getAuthStatus") {
      overrides.invalidateOnAuth?.();
      return { authMethod: overrides.authMethod ?? "apikey", requiresOpenaiAuth: true, authToken: overrides.keyAfterAuth ?? overrides.key ?? "memory-only-key" };
    }
    if (method === "config/value/write") {
      writes.push(params);
      if (overrides.writeStatus && overrides.writeStatus !== "ok") return { status: overrides.writeStatus, filePath: configFile };
      await writeFile(configFile, `${fileContent}\nwire_api = "responses"\n`);
      version = "v2";
      return { status: "ok", filePath: overrides.sourceFile ?? canonicalConfigFile, overriddenMetadata: null };
    }
    const userProvider: Record<string, unknown> = { name: "existing", base_url: "https://api.example.test/v1", requires_openai_auth: true,
      ...(overrides.wireApi === undefined ? {} : { wire_api: overrides.wireApi }) };
    const effectiveProvider = { ...userProvider, wire_api: "responses", ...overrides.effectiveDefaults };
    const layerProvider = { ...userProvider };
    if (version === "v2" || writes.length) layerProvider.wire_api = "responses";
    const user = { type: "user", file: overrides.sourceFile ?? canonicalConfigFile, profile: null };
    return { config: { model_provider: providerId, model_providers: { [providerId]: effectiveProvider } },
      origins: { model_provider: { name: user }, [`model_providers.${providerId}.base_url`]: { name: overrides.mismatchedOrigin ? { type: "system", file: "managed" } : user } },
      layers: [{ name: user, version, config: { model_provider: providerId, model_providers: { [providerId]: layerProvider } } }] };
  };
  return { configFile, canonicalConfigFile, writes, rpc, dispose: () => rm(root, { recursive: true, force: true }) };
}

test("fills only missing Responses protocol using a versioned user-file write before yielding auth in memory", async () => {
  const data = await fixture();
  try {
    const trace = new CodexReviewBindingTrace();
    const binding = await resolveCodexReviewProvider({ providerId, configFile: data.configFile, cwd: tmpdir(), env: {}, mayFill: true, trace,
      signal: new AbortController().signal, current: () => true, rpc: data.rpc });
    assert.equal(binding?.responseUrl, "https://api.example.test/v1/responses");
    assert.equal(binding?.apiKey, "memory-only-key");
    assert.equal(data.writes.length, 1);
    const detail = trace.snapshot();
    assert.equal(detail.steps["config/read"].calls, 2);
    assert.equal(detail.steps["account/read"].calls, 1);
    assert.equal(detail.steps["config/value/write"].calls, 1);
    assert.equal(detail.steps.getAuthStatus.calls, 2);
    assert.equal(detail.steps["config-source"].calls, 2);
    assert.doesNotMatch(JSON.stringify(detail), /memory-only-key|https|config\.toml|main-provider/u);
    assert.deepEqual(data.writes[0], { keyPath: "model_providers.main-provider.wire_api", value: "responses", mergeStrategy: "upsert",
      filePath: data.canonicalConfigFile, expectedVersion: "v1" });
  } finally { await data.dispose(); }
});

test("withholds the fork binding when the post-write config read still reports the old user layer", async () => {
  const data = await fixture();
  try {
    const params = { cwd: tmpdir(), includeLayers: true };
    const stale = await data.rpc("config/read", params);
    const operations: string[] = [];
    const binding = await resolveCodexReviewProvider({ providerId, configFile: data.configFile, cwd: params.cwd, env: {}, mayFill: true,
      signal: new AbortController().signal, current: () => true, rpc: async (method, request) => {
        if (method === "config/read") {
          assert.deepEqual(request, params);
          operations.push(method);
          return stale;
        }
        if (method === "config/value/write") operations.push(method);
        return data.rpc(method, request);
      } });
    assert.deepEqual(operations, ["config/read", "config/value/write", "config/read"]);
    assert.equal(binding, undefined);
    assert.equal(data.writes.length, 1);
    assert.match(await readFile(data.configFile, "utf8"), /wire_api = "responses"/u);
  } finally { await data.dispose(); }
});

test("does not write when disabled, a higher-priority origin overrides the provider, the CAS write fails, or auth is unavailable", async () => {
  for (const overrides of [{ mismatchedOrigin: true }, { writeStatus: "okOverridden" }, { authMethod: "chatgpt" }]) {
    const data = await fixture(overrides);
    try {
      const binding = await resolveCodexReviewProvider({ providerId, configFile: data.configFile, cwd: tmpdir(), env: {},
        mayFill: true, signal: new AbortController().signal, current: () => true, rpc: data.rpc });
      if ("mismatchedOrigin" in overrides || "writeStatus" in overrides || "authMethod" in overrides) assert.equal(binding, undefined);
      assert.ok(data.writes.length <= 1);
    } finally { await data.dispose(); }
  }
  const disabled = await fixture();
  try {
    const binding = await resolveCodexReviewProvider({ providerId, configFile: disabled.configFile, cwd: tmpdir(), env: {}, mayFill: false,
      signal: new AbortController().signal, current: () => true, rpc: disabled.rpc });
    assert.equal(binding, undefined);
    assert.equal(disabled.writes.length, 0);
  } finally { await disabled.dispose(); }
});

test("three successive pre-fork checks fill the same missing field only once", async () => {
  const data = await fixture();
  try {
    const check = () => resolveCodexReviewProvider({ providerId, configFile: data.configFile, cwd: tmpdir(), env: {}, mayFill: true,
      signal: new AbortController().signal, current: () => true, rpc: data.rpc });
    const first = await check();
    assert.ok(first);
    assert.deepEqual(await check(), first);
    assert.deepEqual(await check(), first);
    assert.equal(data.writes.length, 1);
    assert.equal(await readFile(data.configFile, "utf8"), `${fileContent}\nwire_api = "responses"\n`);
  } finally { await data.dispose(); }
});

test("refuses unknown active provider options before reading credentials or writing config", async () => {
  for (const effectiveDefaults of [{ http_headers: { "x-extra": "test" } }, { query_params: { flag: "value" } }, { capabilities: { supportsImages: true } }]) {
    const data = await fixture({ effectiveDefaults });
    try {
      const binding = await resolveCodexReviewProvider({ providerId, configFile: data.configFile, cwd: tmpdir(), env: {}, mayFill: true,
        signal: new AbortController().signal, current: () => true, rpc: async (method, params) => {
          assert.notEqual(method, "getAuthStatus");
          return data.rpc(method, params);
        } });
      assert.equal(binding, undefined);
      assert.equal(data.writes.length, 0);
    } finally { await data.dispose(); }
  }
});

test("does not write either destination when the selected config link changes during auth", { skip: process.platform === "win32" }, async () => {
  const data = await fixture();
  const alias = join(dirname(data.configFile), "selected.toml"), other = join(dirname(data.configFile), "other.toml");
  try {
    await writeFile(other, fileContent);
    await symlink(data.configFile, alias);
    const binding = await resolveCodexReviewProvider({ providerId, configFile: alias, cwd: tmpdir(), env: {}, mayFill: true,
      signal: new AbortController().signal, current: () => true, rpc: async (method, params) => {
        if (method === "getAuthStatus") { await rm(alias); await symlink(other, alias); }
        return data.rpc(method, params);
      } });
    assert.equal(binding, undefined);
    assert.equal(data.writes.length, 0);
    assert.equal(await readFile(data.configFile, "utf8"), fileContent);
    assert.equal(await readFile(other, "utf8"), fileContent);
  } finally { await data.dispose(); }
});

test("uses the app-server canonical config path for identity and versioned writes", async () => {
  const data = await fixture({ sourceFile: "canonical-config.toml" });
  try {
    const canonicalConfigFile = await realpath(data.configFile);
    data.writes.length = 0;
    const binding = await resolveCodexReviewProvider({ providerId, configFile: data.configFile, cwd: tmpdir(), env: {}, mayFill: true,
      signal: new AbortController().signal, current: () => true,
      rpc: async (method, params) => {
        const result = await data.rpc(method, params);
        return method === "config/read" ? {
          ...result,
          origins: Object.fromEntries(Object.entries(result.origins as Record<string, unknown>).map(([key, origin]) => [key,
            { ...(origin as Record<string, unknown>), name: { type: "user", file: canonicalConfigFile, profile: null } }])),
          layers: (result.layers as Array<Record<string, unknown>>).map(layer => ({ ...layer,
            name: { type: "user", file: canonicalConfigFile, profile: null } })),
        } : method === "config/value/write" ? { ...result, filePath: canonicalConfigFile } : result;
      } });
    assert.ok(binding);
    assert.equal(data.writes.length, 1);
    assert.equal(data.writes[0] && (data.writes[0] as Record<string, unknown>).filePath, canonicalConfigFile);
  } finally { await data.dispose(); }
});

actualCodexAppServer("repairs only the isolated Codex user config through app-server CAS", { timeout: 15_000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), "codex-review-app-server-"));
  const executable = codexExecutable!;
  const env = { HOME: home, CODEX_HOME: home, TMPDIR: home, OPENAI_API_KEY: "synthetic-openai-key", MAIN_API_KEY: "synthetic-provider-key" };
  let server: ReturnType<typeof spawn> | undefined;
  try {
    const command = /\.[cm]?js$/iu.test(await realpath(executable)) ? process.execPath : executable;
    const prefix = command === process.execPath ? [executable] : [];
    const login = spawnSync(command, [...prefix, "-c", 'cli_auth_credentials_store="file"', "login", "--with-api-key"], {
      cwd: home, env: { ...env, PATH: dirname(process.execPath) }, input: "synthetic-openai-key\n", encoding: "utf8", timeout: 5_000, windowsHide: true,
    });
    assert.equal(login.status, 0, "isolated Codex API-key login must succeed");
    const configFile = join(home, "config.toml");
    await writeFile(configFile, 'model_provider = "main-provider"\nweb_search = "disabled"\n[model_providers.main-provider]\nname = "synthetic"\nbase_url = "https://api.example.test/v1"\nrequires_openai_auth = true\nenv_key = "MAIN_API_KEY"\n');
    server = spawn(command, [...prefix, "-c", 'cli_auth_credentials_store="file"', "app-server", "--listen", "stdio://", "--strict-config"], {
      cwd: home, env: { ...env, PATH: dirname(process.execPath) }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    });
    let stderr = "";
    server.stderr?.on("data", chunk => { stderr = `${stderr}${chunk.toString("utf8")}`.slice(-1_024); });
    const pending = new Map<number, { resolve(value: Record<string, unknown>): void; reject(error: Error): void }>();
    let nextId = 1;
    createInterface({ input: server.stdout! }).on("line", line => {
      let frame: Record<string, unknown>;
      try { frame = JSON.parse(line) as Record<string, unknown>; } catch { return; }
      if (typeof frame.id !== "number") return;
      const request = pending.get(frame.id);
      if (!request) return;
      pending.delete(frame.id);
      if (frame.error && typeof frame.error === "object") request.reject(new Error("Codex app-server RPC failed."));
      else request.resolve((frame.result ?? {}) as Record<string, unknown>);
    });
    const rpc = (method: string, params: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Codex app-server ${method} timed out.`)); }, 5_000);
      pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      server!.stdin!.write(`${JSON.stringify({ id, method, params })}\n`);
    });
    server.once("error", error => { for (const request of pending.values()) request.reject(error); });
    await rpc("initialize", { clientInfo: { name: "loopplus-config-test", version: "1" }, capabilities: { experimentalApi: true } });
    server.stdin!.write('{"method":"initialized"}\n');
    let writes = 0;
    const configOperations: string[] = [];
    const trackedRpc = (method: string, params: Record<string, unknown>) => {
      if (method === "config/read") assert.deepEqual(params, { cwd: home, includeLayers: true });
      if (method.startsWith("config/")) configOperations.push(method);
      if (method === "config/value/write") writes += 1;
      return rpc(method, params);
    };
    const check = (request = trackedRpc) => resolveCodexReviewProvider({ providerId, configFile, cwd: home, env, mayFill: true,
      signal: new AbortController().signal, current: () => true, rpc: request });
    await t.test("a competing versioned write prevents a stale provider repair and preserves the newer edit", async () => {
      let competingWrites = 0;
      await assert.rejects(check(async (method, params) => {
        if (method === "config/value/write") {
          assert.equal(params.keyPath, "model_providers.main-provider.wire_api");
          assert.equal(typeof params.expectedVersion, "string");
          const newer = await rpc(method, { ...params, keyPath: "model_reasoning_effort", value: "low" });
          assert.equal(newer.status, "ok");
          competingWrites++;
        }
        return rpc(method, params);
      }), /Codex app-server RPC failed/u);
      assert.equal(competingWrites, 1);
      const current = await readFile(configFile, "utf8");
      assert.match(current, /model_reasoning_effort = "low"/u);
      assert.doesNotMatch(current, /wire_api/u);
    });
    const first = await check();
    assert.ok(first, `isolated config repair failed; stderr=${stderr.replace(/synthetic[^\s]*/giu, "[redacted]")}`);
    assert.equal(first.responseUrl, "https://api.example.test/v1/responses");
    assert.deepEqual(configOperations, ["config/read", "config/value/write", "config/read"]);
    const repaired = await readFile(configFile, "utf8");
    assert.match(repaired, /model_reasoning_effort = "low"/u);
    configOperations.length = 0;
    assert.deepEqual(await check(), first);
    assert.deepEqual(await check(), first);
    assert.deepEqual(configOperations, ["config/read", "config/read"]);
    assert.equal(await readFile(configFile, "utf8"), repaired);
    assert.equal(writes, 1);
    assert.match(await readFile(configFile, "utf8"), /wire_api = "responses"/u);
  } finally {
    if (server) {
      server.kill("SIGTERM");
      await new Promise<void>(resolve => server!.exitCode !== null ? resolve() : server!.once("close", () => resolve()));
    }
    await rm(home, { recursive: true, force: true });
  }
});

test("pre-fork check leaves concurrent edits to the active provider untouched", async () => {
  const data = await fixture();
  try {
    const edited = fileContent.replace("api.example.test", "edited.example.test");
    await writeFile(data.configFile, edited);
    const binding = await resolveCodexReviewProvider({ providerId, configFile: data.configFile, cwd: tmpdir(), env: {}, mayFill: true,
      signal: new AbortController().signal, current: () => true, rpc: data.rpc });
    assert.equal(binding, undefined);
    assert.equal(data.writes.length, 0);
    assert.equal(await readFile(data.configFile, "utf8"), edited);
  } finally { await data.dispose(); }
});

test("does not fill config after main-task identity changes during auth refresh", async () => {
  let active = true;
  const data = await fixture({ invalidateOnAuth: () => { active = false; } });
  try {
    const binding = await resolveCodexReviewProvider({ providerId, configFile: data.configFile, cwd: tmpdir(), env: {}, mayFill: true,
      signal: new AbortController().signal, current: () => active, rpc: data.rpc });
    assert.equal(binding, undefined);
    assert.equal(data.writes.length, 0);
    assert.equal(await readFile(data.configFile, "utf8"), fileContent);
  } finally { await data.dispose(); }
});

test("rejects a changed effective API key before filling a missing protocol field", async () => {
  const data = await fixture({ keyAfterAuth: "changed-key" });
  try {
    const binding = await resolveCodexReviewProvider({ providerId, configFile: data.configFile, cwd: tmpdir(), env: {}, mayFill: true,
      expectedProvider: { providerDigest: createHash("sha256").update(JSON.stringify([providerId,
        "https://api.example.test/v1/responses", null, "responses"])).digest("hex"), apiKey: "previous-key" },
      signal: new AbortController().signal, current: () => true, rpc: data.rpc });
    assert.equal(binding, undefined);
    assert.equal(data.writes.length, 0);
    assert.equal(await readFile(data.configFile, "utf8"), fileContent);
  } finally { await data.dispose(); }
});

test("refuses stale task context", async () => {
  const data = await fixture();
  try {
    const binding = await resolveCodexReviewProvider({ providerId, configFile: data.configFile, cwd: tmpdir(), env: {}, mayFill: true,
      signal: new AbortController().signal, current: () => false, rpc: data.rpc });
    assert.equal(binding, undefined);
  } finally { await data.dispose(); }
});
