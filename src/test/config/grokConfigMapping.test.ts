import assert = require("node:assert/strict");
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test = require("node:test");
import {
  GROK_KEDAYA_PROFILE,
  GROK_VISUAL_BLOCKED_KEYS,
  GROK_VISUAL_FIELDS,
  applyGrokKedayaProfile,
  applyGrokVisualPatch,
  commitGrokText,
  serializeGrokDocument,
  grokActiveModelHasOwnCredential,
  isGrokVisualSaveDisabled,
  mergeGrokKedayaProfile,
  resolveGrokEditorStatus,
  validateGrokDocument,
} from "../../config/grokConfig";
import { cloneGrokToml, isGrokTomlTable, parseGrokToml, serializeGrokToml } from "../../config/grokToml";
import { resolveGrokConfigPath, resolveGrokHomeDir } from "../../shared/userHomePaths";

test("maps documented Grok fields and merges the kedaya profile without secrets", () => {
  const existing = `
custom_root = "keep"

[models]
default = "old"

[model."grok-4.7"]
custom_note = "keep"
service_tier = "fast"

[projects."/workspace"]
trust_level = "trusted"
`;
  const merged = mergeGrokKedayaProfile(existing);
  assert.equal(merged.ok, true);
  if (!merged.ok) {
    return;
  }
  const parsed = parseGrokToml(merged.content);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    return;
  }
  const models = parsed.value.models as Record<string, unknown>;
  const modelTable = parsed.value.model as Record<string, Record<string, unknown>>;
  const model = modelTable[GROK_KEDAYA_PROFILE.modelId];
  assert.equal(models.default, GROK_KEDAYA_PROFILE.modelId);
  assert.equal(models.default_reasoning_effort, "xhigh");
  assert.equal(model.model, GROK_KEDAYA_PROFILE.modelId);
  assert.equal(model.name, undefined);
  assert.equal(model.base_url, GROK_KEDAYA_PROFILE.baseUrl);
  assert.equal(model.api_backend, "responses");
  assert.equal(model.context_window, 500000);
  assert.equal(model.compaction_at_tokens, 450000);
  assert.equal(model.custom_note, "keep");
  assert.equal(model.service_tier, "fast");
  assert.equal(parsed.value.custom_root, "keep");
  assert.equal((parsed.value.projects as Record<string, unknown>)["/workspace"] !== undefined, true);
  assert.equal(model.wire_api, undefined);
  assert.equal(model.api_key, "");
  assert.equal(model.env_key, undefined);
  assert.match(merged.content, /api_key = ""/);
  assert.doesNotMatch(merged.content, /requires_openai_auth|disable_response_storage|apiKey/);
  assert.match(merged.content, /\[model\."grok-4\.7"\]/);
  assert.deepEqual(GROK_VISUAL_FIELDS.map((field) => field.id), [
    "models.default",
    "models.default_reasoning_effort",
    "model.model",
    "model.base_url",
    "model.api_key",
    "model.api_backend",
    "model.env_key",
    "model.context_window",
    "model.reasoning_summary",
    "model.compaction_at_tokens",
  ]);
  assert.equal(GROK_VISUAL_FIELDS.some((field) => GROK_VISUAL_BLOCKED_KEYS.includes(field.id as never)), false);
  assert.equal(GROK_VISUAL_FIELDS.every((field) => field.label.zh && field.label.en && field.tooltip.zh && field.tooltip.en), true);
});

test("Grok model names are optional and hidden legacy names survive visual edits and profile merges", () => {
  const parsed = parseGrokToml(`
[models]
default = "gpt-6.1-sol"
[model."gpt-6.1-sol"]
model = "gpt-6.1-sol"
api_backend = "chat_completions"
[model."grok-4.7"]
model = "grok-4.7"
name = "  Legacy name  "
`);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  assert.equal(validateGrokDocument(parsed.value), null);
  const edited = applyGrokVisualPatch(parsed.value, { model: { id: "gpt-6.1-sol", baseUrl: "https://api.example.com/v1" } });
  assert.ok(edited.ok);
  if (!edited.ok) return;
  const serialized = serializeGrokDocument(edited.document);
  assert.ok(serialized.ok);
  if (!serialized.ok) return;
  const merged = mergeGrokKedayaProfile(serialized.content);
  assert.ok(merged.ok);
  if (!merged.ok) return;
  const result = parseGrokToml(merged.content);
  assert.ok(result.ok);
  if (!result.ok) return;
  const models = result.value.model as Record<string, Record<string, unknown>>;
  assert.equal(models["gpt-6.1-sol"].name, undefined);
  assert.equal(models["gpt-6.1-sol"].base_url, "https://api.example.com/v1");
  assert.equal(models["grok-4.7"].name, "  Legacy name  ");
  assert.equal(GROK_VISUAL_FIELDS.some((field) => field.id === "model.name"), false);
});

test("treats empty Grok config input as an empty document", () => {
  const committed = commitGrokText("default = \"keep\"\n", " \n");
  assert.equal(committed.ok, true);
  if (!committed.ok) {
    return;
  }
  assert.equal(committed.reason, "empty");
  assert.equal(committed.content, "");
  assert.deepEqual(committed.document, {});
  assert.equal(resolveGrokEditorStatus({ loading: false, content: "", parseError: null }), "empty");
  assert.equal(resolveGrokEditorStatus({ loading: true, content: "", parseError: null }), "loading");
  assert.equal(isGrokVisualSaveDisabled({ status: "empty", fieldError: null }), false);
  assert.equal(resolveGrokHomeDir({ GROK_HOME: "" }, "/home/user"), path.join("/home/user", ".grok"));
  const windowsConfig = resolveGrokConfigPath(
    { GROK_HOME: "%USERPROFILE%\\grok-home", USERPROFILE: "/Users/tester" },
    "/Users/tester",
    "win32",
  );
  assert.equal(windowsConfig.includes("%USERPROFILE%"), false);
  assert.equal(windowsConfig.includes("grok-home"), true);
  assert.equal(windowsConfig.endsWith(`${path.sep}config.toml`) || windowsConfig.endsWith("config.toml"), true);
});

test("keeps an existing Grok api_key and accepts toml underscores", () => {
  const merged = mergeGrokKedayaProfile(`[model."grok-4.7"]\napi_key = "keep-me"\ncontext_window = 500_000\n`);
  assert.equal(merged.ok, true);
  if (!merged.ok) {
    return;
  }
  const parsed = parseGrokToml(merged.content);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    return;
  }
  const model = (parsed.value.model as Record<string, Record<string, unknown>>)[GROK_KEDAYA_PROFILE.modelId];
  assert.equal(model.api_key, "keep-me");
  assert.equal(model.base_url, GROK_KEDAYA_PROFILE.baseUrl);
  assert.equal(model.context_window, 500000);
  const cleared = applyGrokVisualPatch(parsed.value, {
    model: { id: GROK_KEDAYA_PROFILE.modelId, apiKey: "" },
  });
  assert.equal(cleared.ok, true);
  if (!cleared.ok) {
    return;
  }
  const serialized = serializeGrokDocument(cleared.document);
  assert.equal(serialized.ok, true);
  assert.match(serialized.content, /api_key = ""/);
});

test("keeps the last valid Grok TOML when parsing or visual values fail", () => {
  const previous = "custom_root = \"keep\"\n";
  const invalid = commitGrokText(previous, "[[[");
  assert.equal(invalid.ok, false);
  if (invalid.ok) {
    return;
  }
  assert.equal(invalid.reason, "invalid");
  assert.equal(invalid.content, previous);
  const parsed = parseGrokToml(previous);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    return;
  }
  const rejected = applyGrokVisualPatch(parsed.value, {
    model: { id: "grok-4.7", apiBackend: "wire_api", envKey: "not a var" },
  });
  assert.equal(rejected.ok, false);
  assert.equal(parsed.value.model, undefined);
  assert.equal(validateGrokDocument({
    model: { demo: { context_window: -1 } },
  }), "context_window 必须是非负整数。");
  assert.equal(resolveGrokEditorStatus({ loading: false, content: previous, parseError: "bad" }), "parse-error");
  assert.equal(isGrokVisualSaveDisabled({ status: "ready", fieldError: "api_backend 无效。" }), true);
  assert.equal(isGrokVisualSaveDisabled({ status: "parse-error", fieldError: null }), true);
});

test("writes the kedaya profile by merge without touching settings snapshots", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "grok-config-"));
  const grokHome = path.join(home, ".grok");
  await fs.mkdir(grokHome, { recursive: true });
  await fs.writeFile(path.join(grokHome, "settings.json"), "{\"unrelated\":true}\n", "utf8");
  await fs.writeFile(path.join(grokHome, "config.toml"), 'custom_root = "keep"\ntext = """\nhello\n"""\nempty = []\n', "utf8");
  const applied = await applyGrokKedayaProfile({
    env: { GROK_HOME: grokHome },
    homeDir: home,
    now: 10,
  });
  assert.equal(applied.configPath, path.join(grokHome, "config.toml"));
  const saved = await fs.readFile(applied.configPath, "utf8");
  assert.match(saved, /custom_root = "keep"/);
  const parsedSaved = parseGrokToml(saved);
  assert.ok(parsedSaved.ok);
  if (parsedSaved.ok) {
    assert.equal(parsedSaved.value.text, "hello\n");
    assert.deepEqual(parsedSaved.value.empty, []);
  }
  assert.match(saved, /\[model\."grok-4\.7"\]/);
  assert.match(saved, /api_key = ""/);
  assert.doesNotMatch(saved, /apiKey/);
  const profile = JSON.parse(await fs.readFile(applied.profilePath, "utf8")) as Record<string, unknown>;
  assert.equal(profile.platform, "grok");
  assert.equal(profile.sourceConfigId, GROK_KEDAYA_PROFILE.sourceConfigId);
  assert.equal("authContent" in profile, false);
  assert.equal(await fs.readFile(path.join(grokHome, "settings.json"), "utf8"), "{\"unrelated\":true}\n");
  assert.doesNotMatch(saved, /apiKey/);
  await fs.rm(home, { recursive: true, force: true });
});


test("detects a default model credential without treating env_key as the secret", () => {
  const parsed = parseGrokToml(`
[models]
default = "grok-4.7"

[model."grok-4.7"]
api_key = ""
env_key = "GROK_GATEWAY_KEY"
`);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    return;
  }
  assert.equal(grokActiveModelHasOwnCredential(parsed.value, {}), false);
  assert.equal(grokActiveModelHasOwnCredential(parsed.value, { GROK_GATEWAY_KEY: "present" }), true);
  const keyed = parseGrokToml(`
[models]
default = "grok-4.7"

[model."grok-4.7"]
api_key = "present"
`);
  assert.equal(keyed.ok, true);
  if (!keyed.ok) {
    return;
  }
  assert.equal(grokActiveModelHasOwnCredential(keyed.value, {}), true);
  keyed.value.model = {
    ...(keyed.value.model as Record<string, never>),
    "gpt-6.1-sol": { model: "gpt-6.1-sol", api_key: "" },
    authenticated: { model: "gpt-6.1-sol", env_key: "SOL_TEST_KEY" },
  };
  assert.equal(grokActiveModelHasOwnCredential(keyed.value, {}, "gpt-6.1-sol"), false);
  assert.equal(grokActiveModelHasOwnCredential(keyed.value, {}, "missing"), false);
  assert.equal(grokActiveModelHasOwnCredential(keyed.value, { SOL_TEST_KEY: "present" }, "authenticated"), true);
  delete keyed.value.models;
  assert.equal(grokActiveModelHasOwnCredential(keyed.value, { SOL_TEST_KEY: "present" }, "authenticated"), true);
});

test("Grok parses multiline strings and ignores quote tokens inside trailing comments", () => {
  const cases: Array<[string, string]> = [
    ['text = """\nhello\n"""\nnext = 1', "hello\n"],
    ["text = '''\nhello # literal\n''' # trailing \"\"\"\nnext = 1", "hello # literal\n"],
    ['text = """one\\\"two # three""" # """\nnext = 1', 'one"two # three'],
    ['text = """\nhello \\\n  world\n""" # comment\nnext = 1', 'hello world\n'],
    ['text = "plain # value" # """\nnext = 1', 'plain # value'],
    ['text = "\\u4F60\\U0001F680" # escape\nnext = 1', '你🚀'],
  ];
  for (const [source, expected] of cases) {
    const committed = commitGrokText("old = true\n", source);
    assert.ok(committed.ok);
    if (!committed.ok) continue;
    assert.equal(committed.document.text, expected);
    assert.equal(committed.document.next, 1);
    assert.equal(committed.content, source);
    const saved = serializeGrokDocument(committed.document);
    assert.ok(saved.ok);
    if (saved.ok) assert.deepEqual(parseGrokToml(saved.content), { ok: true, value: committed.document });
  }
});

test("Grok keeps plain data, empty arrays and nested array tables through serialization", () => {
  const source = '\uFEFF' + `title = 'legacy'
empty = []
numbers = [1_000, 2_000]
floats = [1.0, 2.5, -0.0]
inline = { a = true, b = 'keep' }
[quoted."a.b"]
key = 'value'
[[agents]]
name = 'one'
[agents.options]
limit = 2
[[agents.children]]
name = 'nested'
[[agents]]
[agents.options]
limit = 3
`;
  const parsed = parseGrokToml(source);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  const plain = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    assert.deepEqual(Object.getOwnPropertySymbols(value), []);
    assert.equal(Object.getPrototypeOf(value), Array.isArray(value) ? Array.prototype : Object.prototype);
    Object.values(value).forEach(plain);
  };
  plain(parsed.value);
  assert.deepEqual(cloneGrokToml(parsed.value), parsed.value);
  const serialized = serializeGrokDocument(parsed.value);
  assert.ok(serialized.ok);
  if (!serialized.ok) return;
  assert.match(serialized.content, /empty = \[\]/);
  assert.match(serialized.content, /\[agents.options\]/);
  assert.match(serialized.content, /\[\[agents.children\]\]/);
  assert.match(serialized.content, /floats = \[1.0, 2.5, -0.0\]/);
  assert.deepEqual(parseGrokToml(serialized.content), parsed);
  assert.deepEqual(parseGrokToml("\uFEFF \n# comment only\n"), { ok: true, value: {} });
  assert.deepEqual(serializeGrokToml({ a: 1, child: { flag: true } }), {
    ok: true, content: 'a = 1\n\n[child]\nflag = true\n',
  });
});

test("Grok safely rejects invalid syntax and unrepresentable values without exposing source", () => {
  const previous = 'old = "valid"\n';
  for (const source of [
    'api_key = synthetic-credential-do-not-display',
    '"synthetic-credential-do-not-display" = 1\n"synthetic-credential-do-not-display" = 2',
    'x = """\nnever closed', 'x = "bad\\q"', 'x = [1',
    'x = 1\nx = 2', '[t]\n[t]', 'x = { a = 1 }\nx.b = 2',
    'x = 2026-01-01', 'x = 2026-01-01T12:00:00Z', 'x = 12:00:00',
    'x = 9007199254740993', 'x = 1e100', 'x = nan', 'x = +inf',
  ]) {
    const committed = commitGrokText(previous, source);
    assert.equal(committed.ok, false, source);
    if (committed.ok) continue;
    assert.equal(committed.content, previous);
    assert.doesNotMatch(committed.error, /synthetic-credential|api_key|never closed/);
  }
  assert.equal(parseGrokToml(null as unknown as string).ok, false);
  assert.equal(isGrokTomlTable(new Date()), false);
  assert.equal(serializeGrokToml({ x: new Date() } as never).ok, false);
  assert.equal(serializeGrokToml({ x: 1n } as never).ok, false);
  assert.equal(serializeGrokToml({ x: NaN }).ok, false);
  assert.deepEqual(parseGrokToml('x = [1, "two"]'), { ok: true, value: { x: [1, "two"] } });
  assert.deepEqual(serializeGrokToml({ x: [1, "two"] }), { ok: true, content: 'x = [1, "two"]\n' });
  // Existing plain representation supports nested arrays; writing them remains
  // an explicit failure rather than flattening or dropping user data.
  const nested = parseGrokToml('x = [[1], [2]]');
  assert.ok(nested.ok);
  if (nested.ok) assert.equal(serializeGrokToml(nested.value).ok, false);
  assert.equal(parseGrokToml('x.'.repeat(66) + 'leaf = 1').ok, false);
});

test("Grok blocks decoded unsafe keys before dependency table construction", () => {
  const globals = [Object, Object.prototype, Object.prototype.toString];
  const before = globals.map((value) => Object.getOwnPropertyDescriptors(value));
  for (const source of [
    '__proto__ = "synthetic"', '[constructor]\nsynthetic_marker = true',
    '["constr\\u0075ctor"]\nsynthetic_marker = true',
    'constructor.synthetic_marker = true', '[[prototype]]\nsynthetic_marker = true',
    'x = { __proto__ = { synthetic_marker = true } }',
    'x = [{ constructor = "synthetic" }]', '[toString]\nsynthetic_marker = true',
    'toString.synthetic_marker = true', 'x = { toString.synthetic_marker = true }',
    'toString = "first"\ntoString = "duplicate"',
  ]) {
    assert.equal(parseGrokToml(source).ok, false, source);
  }
  globals.forEach((value, index) => assert.deepEqual(Object.getOwnPropertyDescriptors(value), before[index]));
  // Unsafe-looking words in values/comments remain ordinary data.
  assert.deepEqual(parseGrokToml('note = "constructor __proto__ prototype" # constructor\n'), {
    ok: true, value: { note: "constructor __proto__ prototype" },
  });
});

test("Grok legacy array policy uses parsed values while strict callers retain dependency checks", () => {
  for (const [source, expected] of [
    ['x = [1, "two", true]', [1, "two", true]],
    ['x = [1, 2.5]', [1, 2.5]],
    ['x = [true, 1, "two"] # trailing', [true, 1, "two"]],
    ['x = [1,\n# retained grammar\n"two",]', [1, "two"]],
  ] as const) {
    const parsed = parseGrokToml(source);
    assert.ok(parsed.ok);
    if (!parsed.ok) continue;
    assert.deepEqual(parsed.value.x, expected);
    const committed = commitGrokText("old = true", source);
    assert.ok(committed.ok);
    assert.equal(parseGrokToml(source, { allowMixedArrays: false }).ok, false);
  }
  for (const source of ['x=[1 "two"]', 'x=[1,,"two"]', 'x=[1,"two"',
    'x=[1,9007199254740993]', 'x=[true,2026-01-01]', 'x=[1,nan]']) {
    assert.equal(parseGrokToml(source).ok, false, source);
  }
});
