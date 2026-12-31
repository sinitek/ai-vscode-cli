import test = require("node:test");
import assert = require("node:assert/strict");
import { ConfiguredModelRepository, type ConfiguredModelReadPort } from "../../config/configuredModelRepository";
import { parseCodexConfigModel } from "../../cli/codexConfigModel";
import { parseGrokConfigModels } from "../../cli/grokConfigModels";
import { createDshExampleDocument, parseDshConfigModels, toDshModelWireValue, DSH_VERIFIED_MODEL_ID } from "../../cli/dshConfigModels";
import { parseKimiCodeConfigModels } from "../../config/kimiCodeConfig";
import { createZcodeExampleText, readZcodeConfigModels, ZCODE_EXAMPLE_MODEL_ID } from "../../config/zcodeConfig";
import { t } from "../../i18n";

type ConfiguredCli = Parameters<ConfiguredModelReadPort["getCurrentConfig"]>[0];
type Current = Awaited<ReturnType<ConfiguredModelReadPort["getCurrentConfig"]>>;

function grokText(alias: string): string {
  return `[models]\ndefault = "${alias}"\n[model."${alias}"]\nmodel = "underlying-${alias}"`;
}

function kimiText(alias: string): string {
  return `default_model = "${alias}"\n[models."${alias}"]\nprovider = "fixture"\nmodel = "underlying-${alias}"`;
}

function dshText(model: string = DSH_VERIFIED_MODEL_ID): string {
  const document = createDshExampleDocument();
  document.models[0].id = model;
  document.acpModel = model;
  return JSON.stringify(document);
}

function zcodeText(model: string): string {
  return createZcodeExampleText().split(ZCODE_EXAMPLE_MODEL_ID).join(model);
}

function fixture(logError?: (event: string, payload: { error: string }) => Promise<void> | void) {
  const current: Record<ConfiguredCli, Current> = {
    codex: { configContent: 'model = "codex-model"', content: 'model = "wrong-field"' },
    grok: { content: grokText("wrong-source") },
    dsh: { content: dshText("native-dsh"), configContent: "invalid ignored content" },
    "kimi-code": { content: kimiText("kimi-alias"), configContent: "invalid ignored content" },
    zcode: { content: createZcodeExampleText(), configContent: "invalid ignored content" },
  };
  const state = { grok: grokText("grok-alias"), failure: undefined as unknown, onRead: (_source: string) => undefined as void };
  const profiles = new Map<string, Current | null>([["profile", { content: dshText(), configContent: "invalid ignored content" }]]);
  const reads: string[] = [];
  const errors: { event: string; payload: { error: string } }[] = [];
  const read = (source: string) => {
    reads.push(source);
    state.onRead(source);
    if (state.failure !== undefined) throw state.failure;
  };
  const port: ConfiguredModelReadPort = {
    async getCurrentConfig(cli) { read(`current:${cli}`); return current[cli]; },
    async getConfigById(cli, configId) { read(`profile:${cli}:${configId}`); return profiles.get(configId) ?? null; },
    async readGrokConfigText() { read("grok-text"); return state.grok; },
  };
  const repository = new ConfiguredModelRepository(port, (event, payload) => {
    errors.push({ event, payload });
    return logError?.(event, payload);
  });
  return { repository, port, current, profiles, state, reads, errors };
}

async function refreshAll(repository: ConfiguredModelRepository, configId: string | null): Promise<void> {
  const commit = await repository.prepareRefresh({
    codex: configId, grok: configId, dsh: configId, "kimi-code": configId, zcode: configId,
  });
  commit();
}

function snapshots(repository: ConfiguredModelRepository, configId: string | null | undefined) {
  return [
    repository.getCodexConfigModel(configId),
    repository.getGrokConfigModels(configId),
    repository.getDshConfigModels(configId),
    repository.getKimiCodeConfigModels(configId),
    repository.getZcodeConfigModels(configId),
  ];
}

test("construction and all cache getters perform no I/O; undefined is never the null key", async () => {
  const { repository, reads } = fixture();
  assert.deepEqual(snapshots(repository, undefined), Array(5).fill(undefined));
  assert.deepEqual(snapshots(repository, null), Array(5).fill(undefined));
  assert.deepEqual(snapshots(repository, "unloaded"), Array(5).fill(undefined));
  assert.deepEqual(reads, []);
  await refreshAll(repository, null);
  assert.ok(snapshots(repository, null).every((value) => value !== undefined));
  assert.deepEqual(snapshots(repository, undefined), Array(5).fill(undefined));
  assert.deepEqual(snapshots(repository, "unloaded"), Array(5).fill(undefined));
  assert.equal(reads.length, 5);
});

test("the prepared refresh retains their exact sources, parse helpers and field priority", async () => {
  const { repository, current, state, profiles, reads, errors } = fixture();
  await refreshAll(repository, "profile");
  assert.deepEqual(reads, ["current:codex", "grok-text", "current:kimi-code", "current:zcode", "profile:dsh:profile"]);
  assert.deepEqual(snapshots(repository, "profile"), [
    parseCodexConfigModel(current.codex.configContent!), parseGrokConfigModels(state.grok),
    parseDshConfigModels(profiles.get("profile")!.content!), parseKimiCodeConfigModels(current["kimi-code"].content!),
    readZcodeConfigModels(current.zcode.content!),
  ]);
  assert.equal(repository.getCodexConfigModel("profile"), "codex-model");
  assert.equal(repository.getGrokConfigModels("profile")?.defaultModel, "grok-alias");
  assert.equal(repository.getDshConfigModels("profile")?.defaultModel, DSH_VERIFIED_MODEL_ID);
  assert.equal(repository.getKimiCodeConfigModels("profile")?.defaultModel, "kimi-alias");
  assert.deepEqual(errors, []);
});

test("nullish field fallbacks preserve empty content rather than coalescing it", async () => {
  const { repository, current, profiles } = fixture();
  current.codex = { content: 'model = "legacy-codex"' };
  profiles.set("profile", { configContent: dshText("legacy-dsh") });
  await refreshAll(repository, "profile");
  assert.equal(repository.getCodexConfigModel("profile"), "legacy-codex");
  assert.equal(repository.getDshConfigModels("profile")?.defaultModel, "legacy-dsh");
  current.codex = { configContent: "", content: 'model = "must-not-use"' };
  profiles.set("profile", { content: "", configContent: dshText("must-not-use") });
  current["kimi-code"] = { configContent: kimiText("must-not-use") };
  current.zcode = { configContent: createZcodeExampleText() };
  await refreshAll(repository, "profile");
  assert.equal(repository.getCodexConfigModel("profile"), null);
  assert.deepEqual(repository.getDshConfigModels("profile"), parseDshConfigModels(""));
  assert.deepEqual(repository.getKimiCodeConfigModels("profile"), parseKimiCodeConfigModels(""));
  assert.deepEqual(repository.getZcodeConfigModels("profile"), readZcodeConfigModels(""));
  current.codex = {};
  profiles.set("profile", {});
  await refreshAll(repository, "profile");
  assert.equal(repository.getCodexConfigModel("profile"), null);
  assert.deepEqual(repository.getDshConfigModels("profile"), parseDshConfigModels(""));
});

test("CLI, config ID, null key and repository instances have independent caches", async () => {
  const first = fixture();
  const second = fixture();
  await refreshAll(first.repository, "profile");
  const saved = snapshots(first.repository, "profile");
  first.current.codex = { content: 'model = "other-codex"' };
  first.state.grok = grokText("other-grok");
  first.current["kimi-code"] = { content: kimiText("other-kimi") };
  first.current.zcode = { content: zcodeText("other-zcode") };
  first.profiles.set("other", { content: dshText("other-dsh") });
  await refreshAll(first.repository, "other");
  const other = snapshots(first.repository, "other");
  first.current.codex = { content: 'model = "null-codex"' };
  first.state.grok = grokText("null-grok");
  first.current["kimi-code"] = { content: kimiText("null-kimi") };
  first.current.zcode = { content: zcodeText("null-zcode") };
  await refreshAll(first.repository, null);
  assert.deepEqual(snapshots(first.repository, "profile"), saved);
  assert.deepEqual(snapshots(first.repository, "other"), other);
  assert.equal(first.repository.getCodexConfigModel("other"), "other-codex");
  assert.equal(first.repository.getGrokConfigModels("other")?.defaultModel, "other-grok");
  assert.equal(first.repository.getKimiCodeConfigModels("other")?.defaultModel, "other-kimi");
  assert.equal(first.repository.getDshConfigModels("other")?.defaultModel, "other-dsh");
  assert.equal(first.repository.getCodexConfigModel(null), "null-codex");
  assert.equal(first.repository.getGrokConfigModels(null)?.defaultModel, "null-grok");
  assert.equal(first.repository.getKimiCodeConfigModels(null)?.defaultModel, "null-kimi");
  assert.ok(first.repository.getZcodeConfigModels("other")?.defaultModel?.endsWith("/other-zcode"));
  assert.ok(first.repository.getZcodeConfigModels(null)?.defaultModel?.endsWith("/null-zcode"));
  assert.equal(first.repository.getDshConfigModels(null)?.defaultModel, "native-dsh");
  for (const configId of ["profile", "other", null]) {
    assert.deepEqual(snapshots(second.repository, configId), Array(5).fill(undefined));
  }
  await refreshAll(second.repository, "profile");
  second.state.failure = new Error("second instance failure");
  await refreshAll(second.repository, "profile");
  assert.deepEqual(snapshots(first.repository, "profile"), saved);
  assert.deepEqual(second.repository.getZcodeConfigModels("profile")?.models, []);
  assert.ok(first.repository.getZcodeConfigModels("profile")!.models.length > 0);
});

test("editing cache ports replace entries without I/O and share the getter storage", () => {
  const { repository, reads } = fixture();
  const grok = parseGrokConfigModels(grokText("edited-grok"));
  const dsh = parseDshConfigModels(dshText("edited-dsh"));
  const kimi = parseKimiCodeConfigModels(kimiText("edited-kimi"));
  repository.cacheGrokConfigModels(null, grok);
  repository.cacheDshConfigModels(null, dsh);
  repository.cacheKimiCodeConfigModels(null, kimi);
  assert.equal(repository.getGrokConfigModels(null), grok);
  assert.equal(repository.getDshConfigModels(null), dsh);
  assert.equal(repository.getKimiCodeConfigModels(null), kimi);
  const parsed = repository.cacheKimiCodeConfigContent(null, kimiText("saved-kimi"));
  assert.equal(repository.getKimiCodeConfigModels(null), parsed);
  assert.equal(parsed.defaultModel, "saved-kimi");
  assert.deepEqual(reads, []);
});

test("read failures replace every stale cache with its original fallback and fire non-awaited logs", async () => {
  const { repository, state, errors } = fixture(() => new Promise<void>(() => undefined));
  await refreshAll(repository, "profile");
  state.failure = new Error("synthetic read failure");
  await refreshAll(repository, "profile");
  const empty = { models: [], labels: {}, defaultModel: null, error: "synthetic read failure" };
  assert.deepEqual(snapshots(repository, "profile"), [
    null, empty, { ...empty, wireByModelId: {}, reasoningOptionsByModelId: {} },
    { ...empty, thinkingEffort: null, permissionMode: null, thinkingOptionsByModel: {}, defaultThinkingByModel: {} }, empty,
  ]);
  assert.deepEqual(errors.map(({ event }) => event).sort(), [
    "codex-config-model-read-failed", "grok-config-models-read-failed", "dsh-config-models-read-failed",
    "kimi-code-config-models-read-failed", "zcode-config-models-read-failed",
  ].sort());
  assert.ok(errors.every(({ payload }) => JSON.stringify(payload) === '{"error":"synthetic read failure"}'));
});

test("a synchronous reporter failure rejects preparation without changing existing entries", async () => {
  const reporterFailure = new Error("reporter failed");
  const { repository, state } = fixture(() => { throw reporterFailure; });
  await refreshAll(repository, "profile");
  const before = snapshots(repository, "profile");
  state.failure = new Error("reader failed");
  await assert.rejects(refreshAll(repository, "profile"), (error: unknown) => error === reporterFailure);
  assert.deepEqual(snapshots(repository, "profile"), before);
});

for (const failure of [new Error(""), "non-Error failure"]) {
  test(`refresh preserves error formatting for ${String(failure)}`, async () => {
    const { repository, state, errors } = fixture();
    state.failure = failure;
    await refreshAll(repository, null);
    assert.ok(errors.every(({ payload }) => payload.error === String(failure)));
    assert.equal(errors.length, 5);
  });
}

test("parser failures replace stale models without inventing read-failed log events", async () => {
  const { repository, current, state, profiles, errors } = fixture();
  await refreshAll(repository, "profile");
  current.codex = { content: "[" };
  state.grok = "[";
  current["kimi-code"] = { content: "[" };
  current.zcode = { content: "{" };
  profiles.set("profile", { content: "{" });
  await refreshAll(repository, "profile");
  assert.equal(repository.getCodexConfigModel("profile"), null);
  for (const config of snapshots(repository, "profile").slice(1)) {
    assert.equal(typeof config, "object");
    assert.ok(config && typeof config === "object" && config.error);
    assert.deepEqual(config && typeof config === "object" ? config.models : undefined, []);
  }
  assert.deepEqual(errors, []);
});

test("DSH missing profile produces the original empty shape without current-config fallback", async () => {
  const { repository, profiles, reads, errors } = fixture();
  await repository.refreshDshConfigModels("profile");
  profiles.delete("profile");
  await repository.refreshDshConfigModels("profile");
  assert.deepEqual(repository.getDshConfigModels("profile"), {
    models: [], labels: {}, defaultModel: null, wireByModelId: {}, reasoningOptionsByModelId: {}, error: "DSH profile was not found.",
  });
  assert.deepEqual(reads, ["profile:dsh:profile", "profile:dsh:profile"]);
  assert.deepEqual(errors, []);
  await repository.refreshDshConfigModels(null);
  assert.equal(repository.getDshConfigModels(null)?.defaultModel, "native-dsh");
});

test("concurrent preparation leaves all five cached values unpublished until it commits", async () => {
  const { port, reads } = fixture();
  let releaseCodex!: (value: Current) => void;
  const pendingCodex = new Promise<Current>((resolve) => { releaseCodex = resolve; });
  const repository = new ConfiguredModelRepository({
    ...port,
    getCurrentConfig: (cli) => cli === "codex" ? pendingCodex : port.getCurrentConfig(cli),
    async readGrokConfigText() { reads.push("failed-grok-text"); throw new Error("only Grok fails"); },
  }, () => undefined);
  const refreshing = refreshAll(repository, "profile");
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(reads, ["failed-grok-text", "current:kimi-code", "current:zcode", "profile:dsh:profile"]);
  assert.deepEqual(snapshots(repository, "profile"), Array(5).fill(undefined));
  releaseCodex({ content: 'model = "late-codex"' });
  await refreshing;
  assert.equal(repository.getCodexConfigModel("profile"), "late-codex");
  assert.equal(repository.getGrokConfigModels("profile")?.error, "only Grok fails");
  assert.equal(repository.getKimiCodeConfigModels("profile")?.defaultModel, "kimi-alias");
  assert.ok(repository.getZcodeConfigModels("profile")?.models.length);
  assert.equal(repository.getDshConfigModels("profile")?.defaultModel, DSH_VERIFIED_MODEL_ID);
});

test("Pi models publish only at commit and a profile switch or clear hides the previous snapshot", async () => {
  const { repository, port } = fixture();
  let profile: { schemaVersion: 2; models: { providers: Record<string, { models: Array<{ id: string }> }> } } = {
    schemaVersion: 2, models: { providers: { fixture: { models: [{ id: "first" }] } } },
  };
  port.readPiProfileModelConfig = async () => profile;
  const firstCommit = await repository.prepareRefresh({
    codex: null, grok: null, dsh: null, "kimi-code": null, zcode: null, pi: "first-profile",
  });
  assert.equal(repository.getPiLoopModels("first-profile"), undefined);
  firstCommit();
  assert.deepEqual(repository.getPiLoopModels("first-profile")?.models, ["fixture/first"]);

  profile = { schemaVersion: 2, models: { providers: { fixture: { models: [{ id: "second" }] } } } };
  const switchCommit = await repository.prepareRefresh({
    codex: null, grok: null, dsh: null, "kimi-code": null, zcode: null, pi: "second-profile",
  });
  assert.deepEqual(repository.getPiLoopModels("first-profile")?.models, ["fixture/first"]);
  assert.equal(repository.getPiLoopModels("second-profile"), undefined);
  switchCommit();
  assert.equal(repository.getPiLoopModels("first-profile"), undefined);
  assert.deepEqual(repository.getPiLoopModels("second-profile")?.models, ["fixture/second"]);

  const clearCommit = await repository.prepareRefresh({
    codex: null, grok: null, dsh: null, "kimi-code": null, zcode: null, pi: null,
  });
  assert.deepEqual(repository.getPiLoopModels("second-profile")?.models, ["fixture/second"]);
  clearCommit();
  assert.equal(repository.getPiLoopModels("second-profile"), undefined);
});

test("Pi refresh without a read port clears the active snapshot at commit", async () => {
  const { repository, port } = fixture();
  port.readPiProfileModelConfig = async () => ({
    schemaVersion: 2, models: { providers: { fixture: { models: [{ id: "active" }] } } },
  });
  const initialCommit = await repository.prepareRefresh({
    codex: null, grok: null, dsh: null, "kimi-code": null, zcode: null, pi: "active-profile",
  });
  initialCommit();
  delete port.readPiProfileModelConfig;
  const withoutPortCommit = await repository.prepareRefresh({
    codex: null, grok: null, dsh: null, "kimi-code": null, zcode: null, pi: "next-profile",
  });
  assert.deepEqual(repository.getPiLoopModels("active-profile")?.models, ["fixture/active"]);
  withoutPortCommit();
  assert.equal(repository.getPiLoopModels("active-profile"), undefined);
  assert.equal(repository.getPiLoopModels("next-profile"), undefined);
  assert.equal(repository.getPiLoopModelError("next-profile"), undefined);
});

test("Pi read failures preserve the active profile identity and expose its error only after commit", async () => {
  const { repository, port, errors } = fixture();
  port.readPiProfileModelConfig = async () => { throw new Error("Pi profile read failed"); };
  const commit = await repository.prepareRefresh({
    codex: null, grok: null, dsh: null, "kimi-code": null, zcode: null, pi: "broken-profile",
  });
  assert.equal(repository.getPiLoopModelError("broken-profile"), undefined);
  commit();
  assert.equal(repository.getPiLoopModels("broken-profile"), undefined);
  assert.equal(repository.getPiLoopModelError("broken-profile"), "Pi profile read failed");
  assert.deepEqual(errors, [{ event: "pi-profile-models-read-failed", payload: { error: "Pi profile read failed" } }]);
});

test("Grok and Kimi execution read new native models and leave profile and native display caches intact", async () => {
  const { repository, current, state, reads } = fixture();
  await refreshAll(repository, "profile");
  await refreshAll(repository, null);
  const profile = snapshots(repository, "profile");
  const native = snapshots(repository, null);
  reads.length = 0;
  state.grok = grokText("fresh-grok");
  current["kimi-code"] = { content: kimiText("fresh-alias"), configContent: kimiText("wrong-field") };
  assert.equal(await repository.resolveGrokModelForRun("missing"), "fresh-grok");
  assert.equal(await repository.resolveKimiCodeModelForRun(null), "fresh-alias");
  assert.deepEqual(reads, ["grok-text", "current:kimi-code"]);
  assert.deepEqual(snapshots(repository, "profile"), profile);
  assert.deepEqual(snapshots(repository, null), native);
});

test("each ZCode run reads current content once and preserves its display cache", async (context) => {
  const { repository, current, reads, errors } = fixture();
  await repository.refreshZcodeConfigModels("profile");
  const previous = repository.getZcodeConfigModels("profile");
  const content = zcodeText("synthetic-fresh-model");
  current.zcode = { content, configContent: "must not parse" };
  const parseJson = JSON.parse;
  context.mock.method(JSON, "parse", (...args: Parameters<typeof JSON.parse>) => {
    if (args[0] === content) reads.push("parse:zcode");
    return parseJson(...args);
  });

  assert.equal(await repository.resolveZcodeModelWireForRun(null), "local-glm/synthetic-fresh-model$high");
  assert.equal(await repository.resolveZcodeModelWireForRun(null), "local-glm/synthetic-fresh-model$high");
  assert.deepEqual(reads, ["current:zcode", "current:zcode", "parse:zcode", "current:zcode", "parse:zcode"]);
  assert.strictEqual(repository.getZcodeConfigModels("profile"), previous);
  assert.deepEqual(errors, []);
});

test("runtime parse failures preserve the display snapshot and original errors", async () => {
  const { repository, current, state, errors } = fixture();
  await refreshAll(repository, "profile");
  const before = snapshots(repository, "profile");
  state.grok = "[";
  current["kimi-code"] = { content: "[" };
  current.zcode = { content: "{" };
  await assert.rejects(repository.resolveGrokModelForRun(null), { message: t("grok.invalidConfig") });
  await assert.rejects(repository.resolveKimiCodeModelForRun(null), { message: t("kimi.invalidConfig") });
  await assert.rejects(repository.resolveZcodeModelWireForRun(null), { message: "ZCode provider config could not be parsed." });
  assert.deepEqual(snapshots(repository, "profile"), before);
  assert.deepEqual(errors, []);
});

test("runtime empty-model failures preserve native display data and original errors", async () => {
  const { repository, current, state } = fixture();
  await refreshAll(repository, null);
  const before = snapshots(repository, null);
  state.grok = "";
  current["kimi-code"] = { content: "" };
  current.zcode = { content: "" };
  await assert.rejects(repository.resolveGrokModelForRun(null), { message: t("grok.noConfiguredModels") });
  await assert.rejects(repository.resolveKimiCodeModelForRun(null), { message: t("kimi.noConfiguredModels") });
  await assert.rejects(repository.resolveZcodeModelWireForRun(null), { message: "请先在 ZCode provider_config.json 中添加模型。" });
  assert.deepEqual(snapshots(repository, null), before);
});

test("runtime missing content keeps Kimi/ZCode content-only reads and DSH empty-profile parsing", async () => {
  const { repository, current, profiles } = fixture();
  current["kimi-code"] = { configContent: kimiText("must-not-use") };
  current.zcode = { configContent: createZcodeExampleText() };
  profiles.set("profile", {});
  await assert.rejects(repository.resolveKimiCodeModelForRun(null), { message: t("kimi.noConfiguredModels") });
  await assert.rejects(repository.resolveZcodeModelWireForRun(null), { message: "请先在 ZCode provider_config.json 中添加模型。" });
  await assert.rejects(repository.resolveDshModelForRun(null, "profile"), { message: parseDshConfigModels("").error! });
  assert.deepEqual(snapshots(repository, null), Array(5).fill(undefined));
  assert.deepEqual(snapshots(repository, "profile"), Array(5).fill(undefined));
});

test("runtime read errors propagate unchanged without stale writes or refresh logging", async () => {
  const { repository, state, errors } = fixture();
  await refreshAll(repository, "profile");
  const before = snapshots(repository, "profile");
  const failure = new Error("runtime read error");
  state.failure = failure;
  for (const resolving of [
    repository.resolveGrokModelForRun(null),
    repository.resolveKimiCodeModelForRun(null),
    repository.resolveZcodeModelWireForRun(null),
    repository.resolveDshModelForRun(null, "profile"),
    repository.resolveDshModelWireForRun(null, "profile"),
  ]) await assert.rejects(resolving, (error: unknown) => error === failure);
  assert.deepEqual(snapshots(repository, "profile"), before);
  assert.deepEqual(errors, []);
});

test("DSH execution requires an active existing profile and never falls back to native config or cached models", async () => {
  const { repository, profiles, reads } = fixture();
  await repository.refreshDshConfigModels("profile");
  for (const resolve of [repository.resolveDshModelForRun.bind(repository), repository.resolveDshModelWireForRun.bind(repository)]) {
    const readCount = reads.length;
    await assert.rejects(resolve(null, null), { message: "DSH profile is not active." });
    assert.equal(reads.length, readCount);
    await assert.rejects(resolve(null, "absent"), { message: "DSH profile was not found." });
    profiles.delete("profile");
    await assert.rejects(resolve(null, "profile"), { message: "DSH profile was not found." });
  }
  assert.equal(repository.getDshConfigModels("profile")?.defaultModel, DSH_VERIFIED_MODEL_ID);
  assert.ok(reads.every((source) => source.startsWith("profile:dsh:")));
});

test("DSH fresh profile resolution preserves captured identity, field precedence, wire and exact failures", async () => {
  const { repository, profiles, state, reads } = fixture();
  await repository.refreshDshConfigModels("profile");
  profiles.set("profile", { content: dshText("fresh-dsh"), configContent: dshText("wrong-field") });
  let activeId = "profile";
  state.onRead = () => { activeId = "changed-during-read"; };
  assert.equal(await repository.resolveDshModelForRun(null, activeId), "fresh-dsh");
  assert.equal(repository.getDshConfigModels("profile")?.defaultModel, DSH_VERIFIED_MODEL_ID);
  assert.equal(repository.getDshConfigModels(activeId), undefined);
  assert.equal(await repository.resolveDshModelWireForRun("fresh-dsh", "profile"), toDshModelWireValue("fresh-dsh"));
  await assert.rejects(repository.resolveDshModelForRun("removed", "profile"), { message: "DSH has no configured executable model." });
  await assert.rejects(repository.resolveDshModelWireForRun("removed", "profile"), { message: "DSH model selection is not the configured wire value." });
  await assert.rejects(repository.resolveDshModelWireForRun('["other-provider","fresh-dsh"]', "profile"), { message: "DSH model selection is not the configured wire value." });
  profiles.set("profile", { configContent: dshText("legacy-dsh") });
  assert.equal(await repository.resolveDshModelForRun(null, "profile"), "legacy-dsh");
  profiles.set("profile", { content: "{" });
  const expectedError = parseDshConfigModels("{").error!;
  await assert.rejects(repository.resolveDshModelForRun(null, "profile"), { message: expectedError });
  await assert.rejects(repository.resolveDshModelWireForRun(null, "profile"), { message: expectedError });
  assert.equal(repository.getDshConfigModels("profile")?.error, null);
  assert.equal(reads.length, 9);
  assert.ok(reads.every((source) => source === "profile:dsh:profile"));
});
