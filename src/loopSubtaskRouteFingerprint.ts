/** Stable, platform-independent capability fields used for subtask route comparison. */
export type LoopSubtaskRouteFingerprintInput = {
  cli?: unknown;
  runner?: unknown;
  runnerType?: unknown;
  cliRunner?: unknown;
  runnerProtocolVersion?: unknown;
  protocolAdapterVersion?: unknown;
  adapterVersion?: unknown;
  cliProtocolVersion?: unknown;
  runnerVersion?: unknown;
  provider?: unknown;
  providerType?: unknown;
  configId?: unknown;
  profileId?: unknown;
  profile?: unknown;
  providerProfile?: unknown;
  providerProfileId?: unknown;
  model?: unknown;
  apiProtocol?: unknown;
  apiProtocolFamily?: unknown;
  protocolFamily?: unknown;
  protocol?: unknown;
  compatibilityMode?: unknown;
  compatMode?: unknown;
  compatibility?: unknown;
  [key: string]: unknown;
};

type CanonicalField = {
  name: string;
  aliases: readonly string[];
  lowerCase: boolean;
};

const CANONICAL_FIELDS: readonly CanonicalField[] = [
  { name: "cli", aliases: ["cli"], lowerCase: true },
  { name: "runner", aliases: ["runner", "runnerType", "cliRunner"], lowerCase: true },
  {
    name: "runnerProtocolVersion",
    aliases: [
      "runnerProtocolVersion",
      "protocolAdapterVersion",
      "adapterVersion",
      "cliProtocolVersion",
      "cliRunnerProtocolVersion",
      "runnerProtocol",
      "protocolAdapter",
      "protocolVersion",
      "runnerVersion",
    ],
    lowerCase: false,
  },
  { name: "provider", aliases: ["provider", "providerType", "providerKind"], lowerCase: true },
  {
    name: "providerProfile",
    aliases: ["providerProfileId", "providerProfile", "profileId", "profile", "configId"],
    lowerCase: false,
  },
  { name: "model", aliases: ["model"], lowerCase: false },
  {
    name: "apiProtocol",
    aliases: ["apiProtocol", "apiProtocolFamily", "protocolFamily", "protocol"],
    lowerCase: true,
  },
  {
    name: "compatibilityMode",
    aliases: ["compatibilityMode", "compatMode", "compatibility"],
    lowerCase: true,
  },
];

const SENSITIVE_VALUE = /(?:bearer\s+|\b(?:sk|rk|pk)-[a-z0-9_-]{8,}\b|(?:api[_-]?key|token|secret|password|credential)\s*[:=])/i;
const URL_VALUE = /^[a-z][a-z\d+.-]*:\/\//i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeValue(value: unknown, lowerCase: boolean): { value?: string; invalid: boolean } {
  if (value === undefined || value === null) return { invalid: false };
  if (typeof value !== "string") return { invalid: true };
  const normalized = value.trim();
  if (!normalized) return { invalid: false };
  if (SENSITIVE_VALUE.test(normalized) || URL_VALUE.test(normalized)) return { invalid: true };
  return { value: lowerCase ? normalized.toLowerCase() : normalized, invalid: false };
}

function readCanonicalField(
  input: Record<string, unknown>,
  field: CanonicalField,
): { value?: string; invalid: boolean } {
  let result: string | undefined;
  let present = false;
  for (const alias of field.aliases) {
    if (!Object.prototype.hasOwnProperty.call(input, alias)) continue;
    const normalized = normalizeValue(input[alias], field.lowerCase);
    if (normalized.invalid) return { invalid: true };
    if (normalized.value === undefined) continue;
    present = true;
    if (result !== undefined && result !== normalized.value) return { invalid: true };
    result = normalized.value;
  }
  return { value: present ? result : undefined, invalid: false };
}

function fnv1a64(value: string): string {
  let hash = 14695981039346656037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 1099511628211n);
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * Builds a fingerprint from the effective protocol-capability route tuple.
 * Unknown fields, credentials, endpoints, full config objects and revisions are ignored.
 */
export function buildLoopSubtaskRouteFingerprint(
  input: unknown,
): string | undefined {
  if (!isRecord(input)) return undefined;
  const canonical: Record<string, string> = {};
  for (const field of CANONICAL_FIELDS) {
    const result = readCanonicalField(input, field);
    if (result.invalid) return undefined;
    if (result.value !== undefined) canonical[field.name] = result.value;
  }
  if (Object.keys(canonical).length === 0) return undefined;
  const payload = JSON.stringify(canonical);
  return `loop-route-v1-${fnv1a64(payload)}`;
}

export const createLoopSubtaskRouteFingerprint = buildLoopSubtaskRouteFingerprint;
export const computeLoopSubtaskRouteFingerprint = buildLoopSubtaskRouteFingerprint;
