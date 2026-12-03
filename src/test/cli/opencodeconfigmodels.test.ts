import test = require("node:test");
import assert = require("node:assert/strict");
import { parseEnvText, parseOpenCodeModelVariants, validateOpenCodeConfigForRun } from "../../config/openCodeConfigValidation";

import {
  applyOpenCodeRuntimeModelOverlay,
  parseOpenCodeConfigModels,
  validateOpenCodeModelOverride,
} from "../../cli/opencodeconfigmodels";

test("parses main and subtask models while keeping display labels separate from exact refs", () => {
  const parsed = parseOpenCodeConfigModels(JSON.stringify({
    model: "main/chat",
    small_model: "utility/title",
    provider: {
      main: {
        name: "Main Provider",
        models: {
          chat: { name: "Shared Name" },
          backup: { name: "Shared Name" },
        },
      },
      utility: {
        models: {
          title: { name: "Small Tasks" },
        },
      },
    },
  }));

  assert.equal(parsed.mainModel?.ref, "main/chat");
  assert.equal(parsed.subtaskModel?.ref, "utility/title");
  assert.equal(parsed.primaryModel?.ref, "main/chat");
  assert.equal(parsed.smallModel?.ref, "utility/title");
  assert.deepEqual(parsed.candidates.map((candidate) => candidate.value), [
    "main/chat",
    "main/backup",
    "utility/title",
  ]);
  assert.deepEqual(parsed.candidates.map((candidate) => candidate.label), [
    "Shared Name",
    "Shared Name",
    "Small Tasks",
  ]);
  assert.notEqual(parsed.candidates[0].ref, parsed.candidates[1].ref);
  assert.equal(parsed.candidates[0].label, parsed.candidates[1].label);
  parsed.candidates.forEach((candidate) => {
    assert.equal(candidate.label.includes(`(${candidate.ref})`), false);
  });
  assert.equal(parsed.candidates[0].providerLabel, "Main Provider");
  assert.equal(parsed.candidates[0].resolution, "unverified");
  assert.deepEqual(parsed.issues, []);
});

test("uses the model id when the configured model name is missing or blank", () => {
  const parsed = parseOpenCodeConfigModels(JSON.stringify({
    provider: {
      gateway: {
        models: {
          named: { name: "  Display Name  " },
          missing: {},
          blank: { name: "   " },
        },
      },
    },
  }));

  assert.deepEqual(parsed.candidates.map(({ ref, label }) => ({ ref, label })), [
    { ref: "gateway/named", label: "Display Name" },
    { ref: "gateway/missing", label: "missing" },
    { ref: "gateway/blank", label: "blank" },
  ]);
  parsed.candidates.forEach((candidate) => {
    assert.equal(candidate.label.includes(`(${candidate.ref})`), false);
  });
});

test("allows an empty subtask model to follow OpenCode automatic behavior", () => {
  const parsed = parseOpenCodeConfigModels(JSON.stringify({
    model: "gateway/main",
    small_model: "",
    provider: { gateway: { models: { main: {} } } },
  }));

  assert.equal(parsed.mainModelRef, "gateway/main");
  assert.equal(parsed.subtaskModelRef, null);
  assert.equal(parsed.subtaskModel, null);
  assert.equal(parsed.primaryModelRef, "gateway/main");
  assert.equal(parsed.smallModelRef, null);
  assert.equal(parsed.smallModel, null);
  assert.equal(parsed.issues.some((issue) => issue.role === "subtask"), false);
});

test("reports invalid JSON, exact refs, missing providers, and missing models", () => {
  assert.deepEqual(
    parseOpenCodeConfigModels("not-json").issues.map((issue) => issue.code),
    ["invalid-json"]
  );
  assert.match(
    parseOpenCodeConfigModels("[]").issues[0]?.message ?? "",
    /OpenCode config must be a JSON object/,
  );

  const invalidRef = parseOpenCodeConfigModels(JSON.stringify({
    model: "bare-model",
    provider: { gateway: { models: { "bare-model": {} } } },
  }));
  assert.deepEqual(invalidRef.issues.map((issue) => issue.code), ["role-model-invalid-ref"]);

  const missingProvider = parseOpenCodeConfigModels(JSON.stringify({
    model: "missing/model",
    provider: {},
  }));
  assert.equal(missingProvider.issues[0].code, "role-provider-not-found");
  assert.equal(missingProvider.issues[0].ref, "missing/model");

  const missingModel = parseOpenCodeConfigModels(JSON.stringify({
    model: "gateway/missing",
    provider: { gateway: { models: { present: {} } } },
  }));
  assert.equal(missingModel.issues[0].code, "role-model-not-found");
  assert.equal(missingModel.issues[0].role, "main");
});

test("accepts OpenCode JSONC comments and trailing commas", () => {
  const parsed = parseOpenCodeConfigModels(`{
    // Keep this note in the source editor.
    "model": "gateway/main",
    "provider": {
      "gateway": {
        "models": { "main": {}, },
      },
    },
  }`);

  assert.equal(parsed.mainModelRef, "gateway/main");
  assert.deepEqual(parsed.issues, []);
});

test("applies provider and model filters without inferring adapter capabilities", () => {
  const parsed = parseOpenCodeConfigModels(JSON.stringify({
    model: "active/main",
    small_model: "active/alpha",
    enabled_providers: ["active", "disabled"],
    disabled_providers: ["disabled"],
    provider: {
      active: {
        npm: "@ai-sdk/openai-compatible",
        whitelist: ["main", "alpha", "deprecated", "disabled-model"],
        blacklist: ["blocked"],
        models: {
          main: {},
          alpha: { status: "alpha" },
          blocked: {},
          hidden: {},
          deprecated: { status: "deprecated" },
          "disabled-model": { disabled: true },
        },
      },
      disabled: { models: { model: {} } },
      omitted: { models: { model: {} } },
    },
  }));

  assert.deepEqual(parsed.candidates.map((candidate) => candidate.ref), [
    "active/main",
    "active/alpha",
  ]);
  assert.equal(parsed.subtaskModel?.resolution, "conditional");
  assert.deepEqual(new Set(parsed.issues.map((issue) => issue.code)), new Set([
    "model-resolution-conditional",
    "model-blacklisted",
    "model-not-whitelisted",
    "model-deprecated",
    "model-disabled",
    "provider-disabled",
    "provider-not-enabled",
  ]));
});

test("validates temporary role overrides only against current exact candidates", () => {
  const parsed = parseOpenCodeConfigModels(JSON.stringify({
    model: "one/main",
    provider: {
      one: { models: { main: {} } },
      two: { models: { small: {} } },
    },
  }));

  assert.deepEqual(validateOpenCodeModelOverride(parsed, "main", null), {
    ok: true,
    role: "main",
    modelRef: null,
    issue: null,
  });
  assert.deepEqual(validateOpenCodeModelOverride(parsed, "primary", null), {
    ok: true,
    role: "main",
    modelRef: null,
    issue: null,
  });
  assert.equal(validateOpenCodeModelOverride(parsed, "subtask", "two/small").ok, true);
  assert.equal(validateOpenCodeModelOverride(parsed, "small", "two/small").role, "subtask");
  assert.equal(
    validateOpenCodeModelOverride(parsed, "main", "main").issue?.code,
    "override-model-invalid-ref"
  );
  assert.equal(
    validateOpenCodeModelOverride(parsed, "main", "one/missing").issue?.code,
    "override-model-unavailable"
  );
});

test("creates a runtime overlay without mutating the source config", () => {
  const source = {
    model: "one/main",
    small_model: "one/small",
    theme: "system",
    provider: {
      one: { models: { main: {}, small: {} } },
      two: { models: { main: {}, small: {} } },
    },
  };
  const snapshot = JSON.parse(JSON.stringify(source));
  const result = applyOpenCodeRuntimeModelOverlay(source, {
    main: "two/main",
    subtask: "two/small",
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.config, {
    ...source,
    model: "two/main",
    small_model: "two/small",
  });
  assert.deepEqual(source, snapshot);

  const followingConfig = applyOpenCodeRuntimeModelOverlay(source, {
    main: null,
    subtask: null,
  });
  assert.deepEqual(followingConfig.config, source);
  assert.notEqual(followingConfig.config, source);

  const legacyAliasConfig = applyOpenCodeRuntimeModelOverlay(source, {
    primary: "two/main",
    small: "two/small",
  });
  assert.equal(legacyAliasConfig.ok, true);
  assert.deepEqual(legacyAliasConfig.config, {
    ...source,
    model: "two/main",
    small_model: "two/small",
  });
});

test("keeps the configured subtask model when a Vibe run overrides only the main model", () => {
  const source = {
    model: "one/main",
    small_model: "one/small",
    provider: {
      one: { models: { main: {}, small: {} } },
      two: { models: { main: {} } },
    },
  };

  const result = applyOpenCodeRuntimeModelOverlay(source, {
    main: "two/main",
    subtask: null,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.config, {
    ...source,
    model: "two/main",
  });
});

test("keeps configured OpenCode task permissions unchanged when applying runtime models", () => {
  for (const permission of [undefined, "allow", "deny", { edit: "ask", task: { "review-*": "deny" } }, { task: "allow" }, { task: "deny" }]) {
    const source = {
      model: "one/main",
      provider: { one: { models: { main: {} } } },
      ...(permission === undefined ? {} : { permission }),
    };
    const snapshot = JSON.parse(JSON.stringify(source));
    const overlay = applyOpenCodeRuntimeModelOverlay(source, { main: "one/main" });
    assert.equal(overlay.ok, true);
    assert.deepEqual(overlay.config, source);
    assert.notEqual(overlay.config, source);
    assert.deepEqual(source, snapshot);
  }
});


test("OpenCode pure validation module stays isolated from configService", () => {
  assert.equal(require.cache[require.resolve("../../config/configService")], undefined);
  assert.deepEqual(parseEnvText("export TOKEN='value'"), { TOKEN: "value" });
  assert.equal(typeof validateOpenCodeConfigForRun, "function");
});

test("OpenCode variant lookup reads configured variants for parsed candidates only", () => {
  const content = JSON.stringify({
    model: "gateway/chat",
    provider: { gateway: { models: { chat: { variants: { low: {}, disabled: { disabled: true } } } } } },
  });
  assert.deepEqual(parseOpenCodeModelVariants(content, "gateway", "chat"), ["low"]);
  assert.deepEqual(parseOpenCodeModelVariants(content, "gateway", "unknown"), []);
  assert.deepEqual(parseOpenCodeModelVariants(undefined, "gateway", "chat"), []);
});


test("OpenCode preflight reads the process environment at call time by default", () => {
  const config = JSON.stringify({
    model: "gateway/chat",
    provider: { gateway: { npm: "@ai-sdk/openai-compatible", options: { baseURL: "https://gateway.example/v1", apiKey: "{env:OPENCODE_CALL_TIME_TEST}" }, models: { chat: {} } } },
  });
  const original = process.env.OPENCODE_CALL_TIME_TEST;
  try {
    delete process.env.OPENCODE_CALL_TIME_TEST;
    assert.deepEqual(validateOpenCodeConfigForRun(config, undefined).issues.map((issue) => issue.code), ["missing-env"]);
    process.env.OPENCODE_CALL_TIME_TEST = "test-value";
    assert.deepEqual(validateOpenCodeConfigForRun(config, undefined).issues, []);
  } finally {
    if (original === undefined) delete process.env.OPENCODE_CALL_TIME_TEST;
    else process.env.OPENCODE_CALL_TIME_TEST = original;
  }
});
