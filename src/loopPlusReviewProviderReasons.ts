/** Stable fallback codes are also read from older task records. */
export const reviewProviderReasonLabels = {
  "provider-response-invalid": "供应商响应无效",
  "provider-request-failed": "供应商请求失败",
  "provider-network-failed": "无法连接供应商",
  "provider-bad-request": "供应商拒绝请求参数",
  "provider-endpoint-missing": "找不到供应商接口",
  "provider-server-error": "供应商服务异常",
  "provider-auth-rejected": "供应商鉴权失败",
  "provider-rate-limited": "供应商限流",
  "provider-quota-exhausted": "供应商账户额度不足",
  "provider-model-unavailable": "请求的供应商模型不可用",
  "provider-body-missing": "供应商响应缺少正文",
  "provider-body-limit": "供应商响应超过读取上限",
  "provider-utf8-invalid": "供应商响应的 UTF-8 编码无效",
  "provider-json-invalid": "供应商响应的 JSON 格式无效",
  "provider-stream-ended": "供应商响应流提前结束",
  "provider-stream-interrupted": "读取供应商响应时连接中断",
  "provider-stream-failed": "供应商返回失败状态",
  "provider-incomplete": "供应商返回未完成状态",
  "provider-envelope-invalid": "供应商响应缺少有效的响应对象",
  "provider-status-invalid": "供应商响应状态不符合验收要求",
  "provider-model-mismatch": "供应商返回的模型与主会话不符",
  "provider-tier-mismatch": "供应商返回的服务档位与请求不符",
  "provider-output-invalid": "供应商返回的输出列表无效",
  "provider-output-item-invalid": "供应商返回了无法验收的输出项",
  "provider-message-count": "供应商返回的验收消息数量不符",
  "provider-message-phase-invalid": "供应商验收消息的阶段或顺序不符",
  "provider-message-invalid": "供应商验收消息的结构、角色或状态不符",
  "provider-content-invalid": "供应商验收消息的内容结构不符",
  "provider-refusal": "供应商返回拒答",
  "provider-text-empty": "供应商返回的验收文本为空",
  "provider-text-limit": "供应商返回的验收文本超过上限",
  "provider-unexpected-error": "处理供应商响应时发生内部异常",
} as const;

export type ReviewProviderReason = keyof typeof reviewProviderReasonLabels;

export const providerErrorTypes = ["invalid_request_error", "authentication_error", "permission_error", "rate_limit_error",
  "server_error", "not_found_error", "model_error", "insufficient_quota", "upstream_error", "api_error",
  "overloaded_error", "gateway_error", "timeout_error", "other"] as const;
export const providerErrorCodes = ["invalid_api_key", "model_not_found", "invalid_model", "unsupported_parameter", "unsupported_value",
  "rate_limit_exceeded", "insufficient_quota", "billing_hard_limit_reached", "context_length_exceeded", "invalid_request_error",
  "authentication_error", "permission_denied", "not_found", "server_error", "service_unavailable", "too_many_requests",
  "invalid_json", "invalid_type", "missing_required_parameter", "upstream_error", "stream_error", "internal_server_error",
  "upstream_timeout", "gateway_timeout", "request_timeout", "server_overloaded", "other"] as const;
export const providerErrorParams = ["model", "input", "reasoning.effort", "max_output_tokens", "service_tier", "stream",
  "messages", "reasoning_effort", "max_tokens", "max_completion_tokens", "thinking", "output_config.effort",
  "store", "temperature", "top_p", "tools", "tool_choice", "wire_api", "other"] as const;
export const incompleteReasons = ["max_output_tokens", "content_filter", "other"] as const;
export const providerMessageHints = ["timeout", "connection-interrupted", "overloaded", "rate-limit", "quota",
  "output-limit", "context-limit", "content-filter", "unrecognized"] as const;

/** Request IDs may come from an arbitrary relay. Accept only UUIDs and conventional hex identifiers. */
export function isReviewRequestId(value: unknown): value is string {
  return typeof value === "string" && /^(?:req[-_])?(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/iu.test(value);
}
export const providerNetworkCodes = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "ECONNRESET", "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET", "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "DEPTH_ZERO_SELF_SIGNED_CERT", "unknown"] as const;

export function isReviewErrorOrigin(value: unknown): value is string {
  return typeof value === "string" && /^(?:extension|loopTaskStore|codexRunnerCore|codexReviewProvider|loopPlusOrchestration|loopPlusRuntimeAdapter|loopPlusMainReviewBinding|loopPlusReviewPermit|loopPlusReviewProvider|loopPlusGrokReviewTransport|loopplusclonereviewcodextransport|loopPlusReviewEvidence|loopPlusReviewMaterials)\.(?:[cm]?js|ts):\d{1,7}$/u.test(value);
}

export type ProviderResponseDiagnostic = Readonly<{
  protocol: "responses" | "responses-sse" | "chat-completions" | "messages" | "synthetic" | "review-evidence" | "codex-relay" | "grok-relay";
  phase: "network" | "http" | "body" | "parse" | "stream" | "validate" | "evidence" | "relay";
  field: string;
  expected: string;
  actual: string;
  status?: number;
  contentType?: string;
  wireBytes?: number;
  bodyBytes?: number;
  textBytes?: number;
  outputItemCount?: number;
  outputItemTypes?: readonly string[];
  messageCount?: number;
  messagePhases?: Readonly<Record<"commentary" | "final_answer" | "unmarked" | "other", number>>;
  contentPartCount?: number;
  contentPartTypes?: readonly string[];
  evidenceRoot?: "workspace" | "communication";
  modelMatched?: boolean;
  serviceTierMatched?: boolean;
  finishReason?: "tool_calls" | "function_call" | "other";
  errorType?: "Error" | "TypeError" | "SyntaxError" | "RangeError" | "AbortError" | "unknown";
  errorOrigin?: string;
  networkErrorCode?: typeof providerNetworkCodes[number];
  errorBodyState?: "parsed" | "empty" | "invalid-json" | "invalid-utf8" | "too-large" | "unreadable" | "timeout" | "missing";
  providerErrorType?: typeof providerErrorTypes[number];
  providerErrorCode?: typeof providerErrorCodes[number];
  providerErrorParam?: typeof providerErrorParams[number];
  providerMessageHint?: typeof providerMessageHints[number];
  providerErrorSignature?: string;
  clientRequestId?: string;
  providerRequestId?: string;
  incompleteReason?: typeof incompleteReasons[number];
  providerCall?: number;
}>;
