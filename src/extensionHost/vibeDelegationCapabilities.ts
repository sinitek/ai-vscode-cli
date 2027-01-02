import { createHash } from "node:crypto";
import { CLI_LIST, type CliName, type ThinkingMode } from "../cli/types";
import { projectVibeModelSelection, projectVibeThinkingSelection } from "../webview/viewContentScript/cliModelStrategies";
import type {
  VibeCliCapability,
  VibeDelegationCapabilityService,
  VibeDelegationOptions,
  VibeDelegationOptionsInput,
  VibeDelegationRunValidation,
} from "../vibeDelegationTypes";
import type { VibeDelegationSelection } from "../vibeDelegationTypes";
import type { VibeResolvedRun } from "../vibeDelegationRuntime";
import {
  isVibeDelegationNativeCli,
  readVibeDelegationNativeOptions,
} from "./vibeDelegationNativeOptions";
import type { VibeDelegationNativeCli } from "../vibeDelegationTypes";

export type VibeDelegationCapabilityTarget = {
  workspaceKey: string;
  configId: string | null;
  profileRevision: string | null;
  capability: VibeCliCapability;
};

export type VibeDelegationCapabilityDeps = {
  readTarget(cli: CliName): Promise<VibeDelegationCapabilityTarget>;
  readOptions(
    target: VibeDelegationCapabilityTarget,
    input: VibeDelegationOptionsInput,
  ): Promise<Pick<VibeDelegationOptions, "source" | "model" | "thinkingMode" | "error"> & {
    reason?: string;
    // Option evidence may restrict target availability. It cannot certify execution.
    availability?: Exclude<VibeCliCapability["availability"], "ready">;
    sessionRevision?: string;
  }>;
};

/** Preserve the validated target identity when adapting capability output for the runtime. */
export function toVibeResolvedRun(
  result: Extract<VibeDelegationRunValidation, { ok: true }>,
  thinkingMode: ThinkingMode | null,
): VibeResolvedRun {
  return {
    workspaceKey: result.workspaceKey,
    configId: result.configId,
    profileRevision: result.profileRevision,
    model: result.model,
    thinkingMode,
    requiresSessionVerification: result.requiresSessionVerification,
  };
}

export function createVibeDelegationCapabilities(deps: VibeDelegationCapabilityDeps): VibeDelegationCapabilityService {
  async function read(input: VibeDelegationOptionsInput) {
    const target = await deps.readTarget(input.cli);
    const { sessionRevision, availability: restriction, reason: optionReason, ...projection } = await deps.readOptions(target, input);
    const capability = target.capability;
    const availability = capability.availability === "unavailable" ? "unavailable" : restriction ?? capability.availability;
    const reason = availability === capability.availability ? capability.reason ?? optionReason : optionReason;
    const invalidModel = input.model !== undefined
      && (!input.model.trim() || !projection.model.options.some((option) => option.enabled && option.value === input.model));
    const resolved = {
      ...capability,
      ...projection,
      availability,
      reason,
      ...(invalidModel ? { error: "INVALID_OPTION" as const } : {}),
    };
    const options: VibeDelegationOptions = {
      ...resolved,
      revision: createHash("sha256").update(JSON.stringify([
        target.workspaceKey, target.configId, target.profileRevision, sessionRevision, resolved,
      ])).digest("hex"),
    };
    return { target, options };
  }

  return {
    async listClis() {
      const rows = await Promise.all(CLI_LIST.map((cli) => read({ cli })));
      return rows.map(({ options: { cli, displayName, enabled, installed, active, availability, reason } }) => ({
        cli, displayName, enabled, installed, active, availability, reason,
      }));
    },
    async getOptions(input) {
      return (await read(input)).options;
    },
    async validateRun(input) {
      const { target, options } = await read({ cli: input.cli, model: input.model });
      const invalidThinkingMode = input.thinkingMode !== undefined && !options.thinkingMode.options.some(
        (option) => option.enabled && option.value === input.thinkingMode,
      );
      if (options.error || (invalidThinkingMode && options.thinkingMode.status !== "unsupported")) {
        return { ok: false, code: "INVALID_OPTION", reason: "显式参数不在当前可用选项中。", options };
      }
      if (options.revision !== input.revision) {
        return { ok: false, code: "STALE_OPTIONS", reason: "激活配置或选项已变化，请重新查询。", options };
      }
      if (invalidThinkingMode) {
        return {
          ok: false,
          code: "UNSUPPORTED_CAPABILITY",
          capability: "thinkingMode",
          reason: options.thinkingMode.reason ?? "当前原生模型不支持设置思考力度。",
          options,
        };
      }
      if (!target.configId || options.availability === "unavailable") {
        return { ok: false, code: "TARGET_UNAVAILABLE", reason: options.reason ?? "目标 CLI 暂不可用。", options };
      }
      const selectedThinkingMode = input.thinkingMode ?? options.thinkingMode.options.find(
        (option) => option.enabled && option.value === options.thinkingMode.selected,
      )?.value ?? null;
      return {
        ok: true,
        workspaceKey: target.workspaceKey,
        configId: target.configId,
        profileRevision: target.profileRevision,
        model: options.model.options.find((option) => option.enabled && option.value === options.model.selected)?.value || null,
        thinkingMode: selectedThinkingMode === "" ? null : selectedThinkingMode,
        // Execution availability includes permission checks. This flag concerns native model and thinking evidence.
        requiresSessionVerification: isVibeDelegationNativeCli(input.cli),
        options,
      };
    },
  };
}

export function projectVibeDelegationNativeOptions(
  target: VibeDelegationCapabilityTarget,
  input: VibeDelegationOptionsInput & { cli: VibeDelegationNativeCli },
  profile: {
    models: readonly string[];
    labels: Readonly<Record<string, string>>;
    selected: string | null;
    defaultModel: string | null;
    thinkingPreference?: (model: string | null) => string | null;
  },
): Awaited<ReturnType<VibeDelegationCapabilityDeps["readOptions"]>> {
  const context = {
    cli: input.cli, workspaceKey: target.workspaceKey, configId: target.configId, profileRevision: target.profileRevision,
  };
  const current = target.configId ? readVibeDelegationNativeOptions(context, null) : null;
  const selected = input.model ?? current?.snapshot.model ?? profile.selected;
  const matching = current && current.snapshot.model === selected
    ? current : target.configId && selected !== null ? readVibeDelegationNativeOptions(context, selected) : null;
  const nativeModels = [...(current?.snapshot.modelOptions ?? []), ...(matching?.snapshot.modelOptions ?? [])];
  const values = [...new Set([...profile.models, ...nativeModels.map((option) => option.value)])];
  const labels = { ...Object.fromEntries(nativeModels.map((option) => [option.value, option.label])), ...profile.labels };
  const { snapshot, sessionRevision } = matching ?? {};
  const status = snapshot?.thinkingStatus ?? "unknown";
  const advertised = status === "unknown" ? undefined : status === "ready" ? snapshot?.thinkingLevels ?? [] : [];
  const preference = profile.thinkingPreference?.(selected) ?? null;
  const nativeThinking = snapshot?.thinkingMode;
  const thinking = projectVibeThinkingSelection(input.cli, nativeThinking ?? preference, advertised);
  const isOffered = (value: string | null | undefined) => thinking.options.some((option) => option.enabled && option.value === value);
  if (preference && isOffered(preference) && (input.cli === "zcode"
    || (input.cli === "kimi-code" && !isOffered(nativeThinking === "ultra" ? "max" : nativeThinking)))) {
    thinking.selected = preference;
  }
  const reason = status === "unsupported" ? "当前原生模型不支持设置思考力度。"
    : status === "ready" && !thinking.editable ? "当前原生会话没有普通 Vibe 可选的思考力度。"
    : thinking.reason;
  return {
    source: matching ? "session" : target.configId ? "profile" : "none",
    model: projectVibeModelSelection(input.cli, values, labels, selected, profile.defaultModel),
    thinkingMode: {
      ...thinking,
      status,
      ...(reason ? { reason } : {}),
    },
    ...(status === "unknown" ? { availability: "pending_verification" as const, reason } : {}),
    sessionRevision,
  };
}

export function createVibeSelection(
  values: readonly string[],
  selected: string | null,
  labels: Readonly<Record<string, string>> = {},
  defaultValue: string | null = null,
  editable = values.length > 0,
): VibeDelegationSelection {
  const options = values.map((value) => ({ value, label: labels[value]?.trim() || value, enabled: true }));
  const resolved = selected !== null && values.includes(selected) ? selected : null;
  return { options, selected: resolved, editable, defaultValue };
}
