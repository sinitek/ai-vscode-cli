import * as path from "path";
import { buildCliArgs, parseOpenCodeRunOutput, type runCliStream } from "../cli/commandRunner";
import { getKimiAgentArgs, readExplicitKimiAcpArgs } from "../cli/config";
import type { CliCapabilityResult, CliName, ThinkingMode } from "../cli/types";
import type { createConfigPaths } from "../config/configPaths";
import { resolveZcodeProviderConfigPath, resolveZcodeModelWireForRun } from "../config/zcodeConfig";
import { parseKimiCodeConfigModels } from "../config/kimiCodeConfig";
import { parseGrokConfigModels, resolveGrokConfigModel } from "../cli/grokConfigModels";
import { commitDshDocument, parseDshConfigModels, readDshModelWireForRun, resolveDshConfigModel, serializeDshPatchYaml } from "../cli/dshConfigModels";
import { parseGrokToml, serializeGrokToml } from "../config/grokToml";
import { buildDshChildEnv, isDshCompletedStopReason } from "../interactive/dshAppServerProtocol";
import { buildKimiChildEnv, isKimiCompletedStopReason } from "../interactive/kimiAppServerProtocol";
import { buildZcodeChildEnv, ZCODE_PLAN_MODE } from "../interactive/zcodeAppServerProtocol";
import { isGrokCompletedStopReason } from "../interactive/grokAppServerProtocol";
import { CodexInteractiveRunner } from "../interactive/codexRunner";
import { ClaudeInteractiveRunner } from "../interactive/claudeRunner";
import { DshInteractiveRunner } from "../interactive/dshRunner";
import { KimiInteractiveRunner } from "../interactive/kimiRunner";
import { ZcodeInteractiveRunner } from "../interactive/zcodeRunner";
import { GrokInteractiveRunner } from "../interactive/grokRunner";
import { parseJsonObjectText } from "../shared/jsonObject";
import { resolveKimiThinkingValue } from "./kimiInteractiveLaunch";
import { resolveZcodeThinkingRequest } from "./zcodeInteractiveLaunch";

export type ConversationTaskSummaryStrategyInput = {
  model: string | null;
  thinkingMode: ThinkingMode;
  claudeEntrypoint?: string;
  args?: readonly string[];
  openCodeVariant?: string | null;
};

type SummaryCaptureContext = {
  input: ConversationTaskSummaryStrategyInput;
  source: ReturnType<typeof createConfigPaths>;
  sourceHome: string;
  parentEnv: NodeJS.ProcessEnv;
  command: string;
  prompt: string;
  cwd: string;
  env: NodeJS.ProcessEnv;
  readConfig: (filePath: string) => string;
  writeConfig: (relativePath: string, content: string) => string;
};

type SummaryRunContext = {
  ownRunner: <Runner extends { dispose: () => void }>(runner: Runner) => Runner;
  startProcess: (...args: Parameters<typeof runCliStream>) => void;
  killProcess: () => void;
  acceptOutput: (text: string) => boolean;
};

type RunSummary = (context: SummaryRunContext) => Promise<string | undefined>;
type CaptureSummary = (context: SummaryCaptureContext) => RunSummary;

type ConversationTaskSummaryCapabilityResult = CliCapabilityResult<
  CliName,
  "conversation-task-summary",
  "strategy-unavailable"
>;

export type ConversationTaskSummaryCapability =
  | (Extract<ConversationTaskSummaryCapabilityResult, { supported: true }> & { strategy: CaptureSummary })
  | Extract<ConversationTaskSummaryCapabilityResult, { supported: false }>;

function providerToml(content: string, keys: readonly string[]): string {
  const parsed = parseGrokToml(content);
  if (!parsed.ok) throw new Error("Invalid summary provider configuration.");
  const selected = Object.fromEntries(Object.entries(parsed.value).filter(([key]) => keys.includes(key)));
  const serialized = serializeGrokToml(selected);
  if (!serialized.ok) throw new Error("Invalid summary provider snapshot.");
  return serialized.content;
}

function collectSummaryText(acceptOutput: SummaryRunContext["acceptOutput"]) {
  let text = "";
  return {
    append: (delta: string): void => { if (acceptOutput(delta)) text += delta; },
    get text(): string { return text; },
  };
}

function captureCodexSummary({
  input, source, command, cwd, env, prompt, readConfig, writeConfig,
}: SummaryCaptureContext): RunSummary {
  const { model } = input;
  const config = providerToml(readConfig(source.codex.config), [
    "model", "model_provider", "model_providers", "preferred_auth_method", "forced_login_method",
  ]);
  writeConfig(".codex/config.toml", config);
  const auth = readConfig(source.codex.auth);
  if (auth) writeConfig(".codex/auth.json", auth);

  return async ({ ownRunner, acceptOutput }) => {
    const codex = ownRunner(new CodexInteractiveRunner({ command, args: [], cwd, env, readOnly: true,
      model, thinkingMode: input.thinkingMode, interactiveMode: "plan", threadId: null }));
    const messages = new Map<string, string>();
    let finalMessageId: string | undefined;
    await codex.runStreamed(prompt, {
      onAssistantDelta: (text, meta) => {
        if (meta?.kind === "thinking" || !acceptOutput(text)) return;
        const messageId = meta?.assistantItemId ?? "answer";
        messages.set(messageId, (messages.get(messageId) ?? "") + text);
        if (meta?.codexFinalAnswer) finalMessageId = messageId;
      },
      onTrace: () => undefined, onTaskListUpdate: () => undefined, onThreadId: () => undefined,
      onRequest: () => ({ error: { code: -32601, message: "Text-only summary." } }),
    });
    return finalMessageId ? messages.get(finalMessageId) ?? "" : "";
  };
}

function captureClaudeSummary({
  input, source, command, cwd, env, prompt, readConfig,
}: SummaryCaptureContext): RunSummary {
  const { model } = input;
  const settings = JSON.parse(readConfig(source.claude.settings) || "{}");
  if (settings.env && typeof settings.env === "object") {
    for (const [key, value] of Object.entries(settings.env)) {
      if (typeof value === "string") env[key] = value;
    }
  }
  if (env.ANTHROPIC_AUTH_TOKEN && !env.ANTHROPIC_API_KEY) env.ANTHROPIC_API_KEY = env.ANTHROPIC_AUTH_TOKEN;

  return async ({ ownRunner, acceptOutput }) => {
    const claude = ownRunner(new ClaudeInteractiveRunner({ command, args: [], cwd, env, textOnly: true,
      model, thinkingMode: input.thinkingMode, interactiveMode: "plan", sessionId: null,
      entrypoint: input.claudeEntrypoint, isolateProjectInstructions: true }));
    const output = collectSummaryText(acceptOutput);
    await claude.runStreamed(prompt, { onAssistantDelta: output.append, onTrace: () => undefined,
      onTaskListUpdate: () => undefined, onSessionId: () => undefined });
    return output.text;
  };
}

function captureGrokSummary({
  input, source, command, cwd, env, prompt, readConfig, writeConfig,
}: SummaryCaptureContext): RunSummary {
  const config = readConfig(source.grok.config);
  writeConfig(".grok/config.toml", providerToml(config, ["models", "model"]));
  const model = resolveGrokConfigModel(parseGrokConfigModels(config), input.model);
  if (!model) throw new Error("No configured Grok summary model.");

  return async ({ ownRunner, acceptOutput }) => {
    const grok = ownRunner(new GrokInteractiveRunner({ command, agentArgs: [], cwd, env, model,
      thinkingMode: input.thinkingMode, textOnly: true, localSessionId: null }));
    const output = collectSummaryText(acceptOutput);
    await grok.start();
    const result = await grok.prompt(prompt, { onAssistantDelta: output.append });
    return isGrokCompletedStopReason(result.stopReason) ? output.text : undefined;
  };
}

function captureDshSummary({
  input, source, command, cwd, env, prompt, readConfig, writeConfig,
}: SummaryCaptureContext): RunSummary {
  const profile = commitDshDocument(readConfig(path.join(source.dsh.configDir, "active-profile.json")));
  if (!profile.ok) throw new Error("Invalid DSH summary configuration.");
  const models = parseDshConfigModels(profile.content);
  const selected = resolveDshConfigModel(models, input.model);
  const model = readDshModelWireForRun(models, selected);
  const patch = writeConfig(".dsh/summary-patch.yaml", serializeDshPatchYaml(profile.document));
  if (profile.document.apiKey) env.SINITEK_DSH_API_KEY = profile.document.apiKey;
  env.DSH_PERMISSION_MODE = "read-only";

  return async ({ ownRunner, acceptOutput }) => {
    const dsh = ownRunner(new DshInteractiveRunner({ command, agentArgs: ["--patch", patch], cwd,
      env: buildDshChildEnv(undefined, env), model, thinkingMode: input.thinkingMode, localSessionId: null }));
    const output = collectSummaryText(acceptOutput);
    await dsh.start();
    const result = await dsh.prompt(prompt, { onAssistantDelta: output.append, onRequest: () => null });
    return isDshCompletedStopReason(result.stopReason) ? output.text : undefined;
  };
}

function captureKimiSummary({
  input, source, command, cwd, env, prompt, readConfig, writeConfig,
}: SummaryCaptureContext): RunSummary {
  const config = readConfig(source["kimi-code"].config);
  writeConfig(".kimi-code/config.toml", providerToml(config, ["models", "providers", "default_model", "thinking"]));
  const parsed = parseKimiCodeConfigModels(config);
  const model = input.model ?? parsed.defaultModel;
  const thinkingMode = resolveKimiThinkingValue(input.thinkingMode, parsed.thinkingEffort);
  const agentArgs = input.args ? readExplicitKimiAcpArgs(input.args) : [...getKimiAgentArgs()];

  return async ({ ownRunner, acceptOutput }) => {
    const kimi = ownRunner(new KimiInteractiveRunner({ command, agentArgs, cwd,
      env: buildKimiChildEnv(undefined, env), model, thinkingMode, modeId: "plan",
      denyToolPermissions: true, localSessionId: null }));
    const output = collectSummaryText(acceptOutput);
    await kimi.start();
    const result = await kimi.prompt(prompt, { onAssistantDelta: output.append, onRequest: () => null });
    return isKimiCompletedStopReason(result.stopReason) ? output.text : undefined;
  };
}

function captureZcodeSummary({
  input, sourceHome, parentEnv, command, cwd, env, prompt, readConfig, writeConfig,
}: SummaryCaptureContext): RunSummary {
  const config = readConfig(resolveZcodeProviderConfigPath(sourceHome, parentEnv));
  env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = writeConfig(".zcode/v2/provider_config.json", config);
  const model = input.model?.includes("$") ? input.model : resolveZcodeModelWireForRun(config, input.model);

  return async ({ ownRunner, acceptOutput }) => {
    const zcode = ownRunner(new ZcodeInteractiveRunner({ command, agentArgs: [], cwd,
      env: buildZcodeChildEnv(env), model, thinkingMode: resolveZcodeThinkingRequest(input.thinkingMode),
      modeId: ZCODE_PLAN_MODE, denyToolPermissions: true, localSessionId: null }));
    await zcode.start();
    const result = await zcode.prompt(prompt, { onAssistantDelta: (text) => { acceptOutput(text); } });
    return result.text;
  };
}

function captureOpenCodeSummary({
  input, source, command, cwd, env, prompt, readConfig, writeConfig,
}: SummaryCaptureContext): RunSummary {
  const { model } = input;
  const config = parseJsonObjectText(readConfig(source.opencode.config), { mode: "jsonc", rootErrorMessage: "Invalid summary config." });
  delete config.agent;
  delete config.command;
  config.plugin = [];
  config.mcp = {};
  config.instructions = [];
  config.permission = { "*": "deny" };
  const configContent = JSON.stringify(config);
  env.OPENCODE_CONFIG = writeConfig(".opencode/config.json", configContent);
  env.OPENCODE_CONFIG_CONTENT = configContent;
  const args = buildCliArgs("opencode", { baseArgs: ["run"], model,
    openCodeVariant: input.openCodeVariant, openCodeConfigContent: configContent }, prompt);

  return ({ startProcess, killProcess }) => new Promise<string>((resolve, reject) => {
    let stdout = "";
    startProcess("opencode", prompt, {
      onStdout: (text) => {
        if (stdout.length + text.length > 128 * 1024) {
          killProcess();
          reject(new Error("Summary stream limit."));
        } else {
          stdout += text;
        }
      },
      onStderr: () => undefined, onError: reject,
      onExit: (code) => {
        const result = parseOpenCodeRunOutput(stdout, "");
        if (code !== 0 || !result.hasStructuredFinalAnswer) reject(new Error("Summary failed."));
        else resolve(result.finalText ?? "");
      },
    }, { cwd, commandOverride: command, argsOverride: args, model,
      openCodeVariant: input.openCodeVariant, openCodeConfigContent: configContent, environment: env });
  });
}

export const conversationTaskSummaryStrategies: Readonly<Partial<Record<CliName, CaptureSummary>>> = {
  codex: captureCodexSummary,
  claude: captureClaudeSummary,
  grok: captureGrokSummary,
  dsh: captureDshSummary,
  "kimi-code": captureKimiSummary,
  zcode: captureZcodeSummary,
  opencode: captureOpenCodeSummary,
  // Pi already uses the OpenCode summary protocol with its own configured command.
  pi: captureOpenCodeSummary,
};

export function getConversationTaskSummaryCapability(cli: CliName): ConversationTaskSummaryCapability {
  const strategy = conversationTaskSummaryStrategies[cli];
  if (!strategy) {
    return { supported: false, cli, feature: "conversation-task-summary", reason: "strategy-unavailable" };
  }
  return { supported: true, cli, feature: "conversation-task-summary", strategy };
}
