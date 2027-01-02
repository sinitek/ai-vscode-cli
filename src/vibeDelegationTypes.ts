import type { CliName } from "./cli/types";

export type VibeCliAvailability = "ready" | "unavailable" | "pending_verification";
export type VibeDelegationNativeCli = Extract<CliName, "kimi-code" | "zcode" | "pi">;
export type VibeNativeThinkingStatus = "unknown" | "ready" | "unsupported";

/** Host-only evidence from the adapter that is about to send the prompt. */
export type VibeDelegationNativeEvidence = {
  cli: VibeDelegationNativeCli;
  workspaceKey: string;
  configId: string;
  profileRevision: string;
  tabId: string;
  sessionId: string;
  freshSession: true;
  model: string | null;
  thinkingMode: string | null;
  thinkingLevels: readonly string[];
  thinkingStatus: VibeNativeThinkingStatus;
  modeId: string | null;
};

export type VibeCliCapability = {
  cli: CliName;
  displayName: string;
  enabled: boolean;
  installed: boolean | null;
  active: boolean;
  availability: VibeCliAvailability;
  reason?: string;
};

export type VibeDelegationOption = {
  value: string;
  label: string;
  enabled: boolean;
  reason?: string;
};

export type VibeDelegationSelection = {
  selected: string | null;
  editable: boolean;
  options: VibeDelegationOption[];
  defaultValue?: string | null;
  reason?: string;
  status?: VibeNativeThinkingStatus;
};

export type VibeDelegationTaskControlAction = "reprompt" | "stop" | "close";

export type VibeDelegationTaskControlRequest = {
  taskId: string;
  action: string;
  prompt?: string;
};

export type VibeDelegationTaskControlResult =
  | { ok: true; taskId: string; action: string; status: "accepted" | "already_applied" }
  | { ok: false; taskId: string; action: string; code: "TASK_NOT_FOUND" | "CONTROL_UNAVAILABLE" | "INVALID_CONTROL" };

export type VibeDelegationOptionsInput = { cli: CliName; model?: string };

export type VibeDelegationOptions = VibeCliCapability & {
  revision: string;
  source: "profile" | "session" | "none";
  model: VibeDelegationSelection;
  thinkingMode: VibeDelegationSelection;
  error?: "INVALID_OPTION";
};

export type VibeDelegationRunSelection = VibeDelegationOptionsInput & {
  revision: string;
  thinkingMode?: string;
};

export type VibeDelegationRunValidation =
  | {
      ok: true;
      workspaceKey: string;
      configId: string;
      profileRevision?: string | null;
      model: string | null;
      thinkingMode: string | null;
      requiresSessionVerification: boolean;
      options: VibeDelegationOptions;
    }
  | {
      ok: false;
      code: "STALE_OPTIONS" | "INVALID_OPTION" | "TARGET_UNAVAILABLE";
      reason: string;
      options: VibeDelegationOptions;
    }
  | {
      ok: false;
      code: "UNSUPPORTED_CAPABILITY";
      capability: "thinkingMode";
      reason: string;
      options: VibeDelegationOptions;
    };

export type VibeDelegationCapabilityService = {
  listClis(): Promise<VibeCliCapability[]>;
  getOptions(input: VibeDelegationOptionsInput): Promise<VibeDelegationOptions>;
  validateRun(input: VibeDelegationRunSelection): Promise<VibeDelegationRunValidation>;
};
