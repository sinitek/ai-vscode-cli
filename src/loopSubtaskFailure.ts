import type { LoopSubtaskRecord } from "./loopTaskStore";

const DIAGNOSTIC_LIMIT = 1200;
const SECRET_ENV_KEY = /(?:^|_)(?:API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)(?:_|$)/i;

export type LoopSubtaskFailureCategory =
  | "protocol_incompatible"
  | "configuration"
  | "permission"
  | "transient_transport"
  | "execution"
  | "cancelled"
  | "unknown";

export type LoopSubtaskRetryDisposition =
  | "same_route_allowed"
  | "route_change_required"
  | "manual_review"
  | "never";

export type LoopSubtaskFailure = {
  code: string;
  category: LoopSubtaskFailureCategory;
  retryDisposition: LoopSubtaskRetryDisposition;
  routeFingerprint?: string;
  providerEvent?: string;
  detail?: string;
};

type LoopSubtaskFailureMetadata = Pick<LoopSubtaskFailure, "routeFingerprint" | "providerEvent">;

const TRANSIENT_TRANSPORT_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

function classifyLoopSubtaskFailureCode(code: string): Pick<LoopSubtaskFailure, "category" | "retryDisposition"> {
  if (code === "GROK_RESPONSES_STREAM_INCOMPATIBLE") {
    return { category: "protocol_incompatible", retryDisposition: "route_change_required" };
  }
  if (code === "ABORT_ERR" || code === "ERR_CANCELED") {
    return { category: "cancelled", retryDisposition: "never" };
  }
  if (TRANSIENT_TRANSPORT_CODES.has(code)) {
    return { category: "transient_transport", retryDisposition: "same_route_allowed" };
  }
  if (code === "STALE_OPTIONS" || code === "INVALID_OPTION" || code === "PARENT_CONFIG_UNAVAILABLE") {
    return { category: "configuration", retryDisposition: "manual_review" };
  }
  if (code === "PERMISSION_UNAVAILABLE" || code === "EACCES" || code === "EPERM") {
    return { category: "permission", retryDisposition: "manual_review" };
  }
  if (code === "CHILD_RELEASE_FAILED") {
    return { category: "execution", retryDisposition: "manual_review" };
  }
  return { category: "unknown", retryDisposition: "manual_review" };
}

export function normalizeLoopSubtaskFailure(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const secrets = Object.entries(process.env)
    .filter(([key, secret]) => SECRET_ENV_KEY.test(key) && typeof secret === "string" && secret.length >= 8)
    .map(([, secret]) => secret!)
    .sort((left, right) => right.length - left.length);
  let detail = value;
  for (const secret of secrets) detail = detail.split(secret).join("[redacted]");
  detail = detail
    .replace(/\bBearer\s+[^\s,;"']+/gi, "Bearer [redacted]")
    .replace(/\b(?:sk|rk|pk)-[A-Za-z0-9_-]{8,}\b/gi, "[redacted]")
    .replace(/\b([\w-]*(?:api[_-]?key|token|secret|password|credential))(["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&"']+)/gi, "$1$2[redacted]")
    .replace(/\s+/g, " ").trim();
  return detail.length > DIAGNOSTIC_LIMIT ? `${detail.slice(0, DIAGNOSTIC_LIMIT)}…` : detail;
}

export function getLoopSubtaskFailureLines(subtasks: readonly LoopSubtaskRecord[]): string[] {
  return subtasks.flatMap(({ id, status, executionFailure }) => status === "blocked" && executionFailure
    ? [`- ${id}：${executionFailure}`]
    : []);
}

export function describeLoopSubtaskError(info: { code?: string; message: string }): string | undefined {
  const code = info.code && !info.message.includes(info.code) ? `${info.code}: ` : "";
  return normalizeLoopSubtaskFailure(`${code}${info.message}`);
}

export function createLoopSubtaskFailure(
  info: { code?: string; message: string },
  metadata: LoopSubtaskFailureMetadata = {},
): LoopSubtaskFailure {
  const code = info.code || "UNKNOWN";
  return {
    code,
    ...classifyLoopSubtaskFailureCode(code),
    ...metadata,
    detail: describeLoopSubtaskError(info),
  };
}

export function appendLoopSubtaskFailureEvidence(summary: string | undefined, failures: readonly string[]): string | undefined {
  if (failures.length === 0) return summary;
  return [summary, "未解决的子任务执行错误（宿主记录）：\n" + failures.join("\n")].filter(Boolean).join("\n\n");
}

export function normalizeStoredLoopSubtaskFailure(value: unknown): LoopSubtaskFailure | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.code !== "string" || !raw.code) return undefined;
  const classification = classifyLoopSubtaskFailureCode(raw.code);
  const detail = normalizeLoopSubtaskFailure(raw.detail);
  return {
    code: classification.category === "unknown" ? "UNKNOWN" : raw.code,
    ...classification,
    ...(detail ? { detail } : {}),
    ...(typeof raw.routeFingerprint === "string" && /^loop-route-v1-[a-f0-9]{16}$/u.test(raw.routeFingerprint)
      ? { routeFingerprint: raw.routeFingerprint } : {}),
    ...(typeof raw.providerEvent === "string" && raw.providerEvent.length <= 64
      && /^response(?:\.[a-z0-9_]+)+$/u.test(raw.providerEvent)
      ? { providerEvent: raw.providerEvent } : {}),
  };
}
