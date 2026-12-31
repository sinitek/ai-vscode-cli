import { createHash, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { TextDecoder } from "node:util";
import type { GrokReviewProvider } from "../interactive/grokReviewProvider";
import { CLONE_REVIEW_EVENTS_PER_SESSION, CLONE_REVIEW_OUTPUT_MAX_BYTES } from "../loopplusclonereview";
import { incompleteReasons, isReviewErrorOrigin, isReviewRequestId, providerErrorCodes, providerErrorParams, providerErrorTypes, providerNetworkCodes,
  type ProviderResponseDiagnostic, type ReviewProviderReason } from "../loopPlusReviewProviderReasons";

const RESPONSE_URL = "https://api.openai.com/v1/responses";
const WIRE_LIMIT = 4 * 1024 * 1024;
const UPSTREAM_LIMIT = 2 * CLONE_REVIEW_OUTPUT_MAX_BYTES + 32 * 1024;
const ERROR_BODY_LIMIT = 16 * 1024;
const ERROR_BODY_TIMEOUT_MS = 300;

export type ReviewProviderRequest = (url: string, init: Readonly<{ method: "POST"; signal: AbortSignal;
  headers: Readonly<Record<string, string>>; body: string }>) => Promise<Response>;

/** Provider requests use the review signal as their only duration limit. */
export const requestReviewProvider: ReviewProviderRequest = async (url, init) => {
  const target = new URL(url);
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return Promise.reject(new TypeError("Unsupported provider URL protocol"));
  }
  init.signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const request = (target.protocol === "https:" ? httpsRequest : httpRequest)(target, {
      method: init.method,
      headers: { ...init.headers, "Accept-Encoding": "identity" },
      signal: init.signal,
    });
    request.once("response", incoming => {
      try {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value === undefined) continue;
          for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
        }
        const status = incoming.statusCode ?? 502;
        const body = status === 204 || status === 205 || status === 304
          ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
        resolve(new Response(body, { status, statusText: incoming.statusMessage, headers }));
        if (body === null) incoming.resume();
      } catch (error) {
        incoming.destroy();
        reject(error);
      }
    });
    request.once("error", reject);
    request.end(init.body);
  });
};

export type ReportProviderDiagnostic = (reason: ReviewProviderReason, detail: ProviderResponseDiagnostic) => void;

function errorKind(error: unknown): NonNullable<ProviderResponseDiagnostic["errorType"]> {
  if (!(error instanceof Error)) return "unknown";
  if (error.name === "Error" || error.name === "TypeError" || error.name === "SyntaxError" || error.name === "RangeError"
    || error.name === "AbortError") return error.name;
  return "unknown";
}

function safeProviderErrorOrigin(error: unknown): string | undefined {
  if (!(error instanceof Error) || typeof error.stack !== "string") return undefined;
  for (const frame of error.stack.split("\n").slice(1, 16)) {
    if (!frame.trimStart().startsWith("at ")) continue;
    const origin = frame.match(/[/\\]([\w.]+:\d{1,7}):\d{1,7}\)?$/u)?.[1];
    if (isReviewErrorOrigin(origin)) return origin;
  }
  return undefined;
}

export function exceptionDiagnostic(error: unknown): Pick<ProviderResponseDiagnostic, "errorType" | "errorOrigin"> {
  const origin = safeProviderErrorOrigin(error);
  return { errorType: errorKind(error), ...(origin ? { errorOrigin: origin } : {}) };
}

export class ReviewProviderReadError extends Error {
  constructor(readonly failure: "body-limit" | "utf8-invalid") {
    super(failure);
    this.name = "ReviewProviderReadError";
  }
}

function reviewOutputTokens(reportCount: number): number {
  return 8_192 * Math.min(CLONE_REVIEW_EVENTS_PER_SESSION, Math.max(1, reportCount));
}

// Reviews pin a single observed model. A caller with a verified alias can also
// supply the exact provider name that the same request may report.
type ResponseModel = string | readonly string[];

type ResponsesReviewProvider = Readonly<{ model: string; responseModel?: ResponseModel; apiKey: string; responseUrl?: string;
  project?: string; organization?: string; serviceTier?: string }>;

function valueKind(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value === "object" ? "object" : typeof value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeReport(report: ReportProviderDiagnostic | undefined, reason: ReviewProviderReason,
  detail: ProviderResponseDiagnostic): void {
  try { report?.(reason, detail); } catch { /* Diagnostics cannot change the review result. */ }
}

function fail(reason: ReviewProviderReason, report: ReportProviderDiagnostic | undefined,
  detail: ProviderResponseDiagnostic): never {
  safeReport(report, reason, detail);
  throw new Error(reason);
}

function contentType(response: Response): "application/json" | "text/event-stream" | "text/html" | "text/plain" | "other" | "missing" {
  const header = response.headers.get("content-type");
  if (!header) return "missing";
  const mime = header.split(";", 1)[0].trim().toLowerCase();
  if (mime === "application/json" || mime === "text/event-stream" || mime === "text/html" || mime === "text/plain") return mime;
  return "other";
}

function statusFailure(status: number): ReviewProviderReason {
  if (status === 400 || status === 422) return "provider-bad-request";
  if (status === 401 || status === 403) return "provider-auth-rejected";
  if (status === 404) return "provider-endpoint-missing";
  if (status === 429) return "provider-rate-limited";
  if (status >= 500) return "provider-server-error";
  return "provider-request-failed";
}

type ErrorBody = Readonly<Pick<ProviderResponseDiagnostic, "errorBodyState" | "providerErrorType" | "providerErrorCode" | "providerErrorParam"
  | "providerMessageHint" | "providerErrorSignature">>;

function knownValue<T extends string>(value: unknown, allowed: readonly T[]): T | "other" | undefined {
  return typeof value === "string" ? allowed.find(item => item === value) ?? "other" : undefined;
}

// A provider's wording is evidence for investigation only. Never echo it or use it to settle the review.
const messageHints: ReadonlyArray<readonly [RegExp, NonNullable<ErrorBody["providerMessageHint"]>]> = [
  [/\b(?:timed? out|timeout|deadline exceeded)\b|超时/iu, "timeout"],
  [/\b(?:max_output_tokens|max_tokens|output token limit)\b/iu, "output-limit"],
  [/\b(?:context_length_exceeded|context length|context window)\b/iu, "context-limit"],
  [/\b(?:content_filter|content filter(?:ed|ing)?)\b/iu, "content-filter"],
  [/\b(?:rate.limit(?:ed|_exceeded)?|too many requests)\b|限流/iu, "rate-limit"],
  [/\b(?:insufficient_quota|quota exceeded|exceeded your current quota)\b|额度不足/iu, "quota"],
  [/\b(?:overloaded|over capacity)\b|过载/iu, "overloaded"],
  [/\b(?:stream disconnected|connection (?:reset|closed)|unexpected EOF|ECONNRESET)\b|连接中断/iu, "connection-interrupted"],
];

function providerErrorFields(error: unknown): ErrorBody {
  if (!isRecord(error)) return {};
  const type = knownValue(error.type, providerErrorTypes);
  const code = knownValue(error.code, providerErrorCodes);
  const message = typeof error.message === "string" ? error.message.slice(0, 4096) : "";
  const providerMessageHint = message ? messageHints.find(([pattern]) => pattern.test(message))?.[1] ?? "unrecognized" : undefined;
  const providerErrorSignature = type === "other" || code === "other"
    ? createHash("sha256").update(JSON.stringify([typeof error.type === "string" ? error.type : null,
      typeof error.code === "string" ? error.code : null])).digest("hex").slice(0, 16) : undefined;
  return { errorBodyState: "parsed", providerErrorType: type, providerErrorCode: code,
    providerErrorParam: knownValue(error.param, providerErrorParams), providerMessageHint, providerErrorSignature };
}

async function readHttpErrorBody(response: Response): Promise<ErrorBody> {
  if (!response.body) return { errorBodyState: "missing" };
  if (response.body.locked) return { errorBodyState: "unreadable" };
  const reader = response.body.getReader();
  const read = async (): Promise<Readonly<{ state: NonNullable<ProviderResponseDiagnostic["errorBodyState"]>; text?: string }>> => {
    const chunks: Buffer[] = [];
    let length = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        length += next.value.byteLength;
        if (length > ERROR_BODY_LIMIT) return { state: "too-large" };
        chunks.push(Buffer.from(next.value));
      }
    } catch { return { state: "unreadable" }; }
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length));
      return text ? { state: "parsed", text } : { state: "empty" };
    } catch { return { state: "invalid-utf8" }; }
  };
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<Readonly<{ state: "timeout" }>>(resolve => {
    timer = setTimeout(() => resolve({ state: "timeout" }), ERROR_BODY_TIMEOUT_MS);
  });
  let body: Awaited<ReturnType<typeof read>>;
  try {
    body = await Promise.race([read(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (body.state !== "parsed") {
    // Upstream cleanup may stall as well. The HTTP diagnosis already has its deadline.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
    return { errorBodyState: body.state };
  }
  reader.releaseLock();
  let parsed: unknown;
  try { parsed = JSON.parse(body.text!); } catch { return { errorBodyState: "invalid-json" }; }
  if (!isRecord(parsed)) return { errorBodyState: "parsed" };
  const error = isRecord(parsed.error) ? parsed.error : parsed;
  return providerErrorFields(error);
}

function providerErrorFailure(body: ErrorBody, fallback: ReviewProviderReason): ReviewProviderReason {
  if (body.providerErrorCode === "invalid_api_key" || body.providerErrorCode === "authentication_error" || body.providerErrorType === "authentication_error"
    || body.providerErrorType === "permission_error" || body.providerErrorCode === "permission_denied") return "provider-auth-rejected";
  if (body.providerErrorCode === "model_not_found" || body.providerErrorCode === "invalid_model"
    || body.providerErrorType === "model_error") return "provider-model-unavailable";
  if (body.providerErrorCode === "insufficient_quota" || body.providerErrorCode === "billing_hard_limit_reached"
    || body.providerErrorType === "insufficient_quota") return "provider-quota-exhausted";
  if (body.providerErrorCode === "rate_limit_exceeded" || body.providerErrorCode === "too_many_requests"
    || body.providerErrorType === "rate_limit_error") return "provider-rate-limited";
  if (body.providerErrorCode === "invalid_request_error" || body.providerErrorCode === "context_length_exceeded"
    || body.providerErrorCode === "unsupported_parameter" || body.providerErrorCode === "unsupported_value"
    || body.providerErrorCode === "invalid_json" || body.providerErrorCode === "invalid_type"
    || body.providerErrorCode === "missing_required_parameter") return "provider-bad-request";
  if (body.providerErrorType === "server_error" || body.providerErrorCode === "server_error"
    || body.providerErrorCode === "service_unavailable") return "provider-server-error";
  if (fallback === "provider-stream-failed" && body.providerErrorType === "invalid_request_error") return "provider-bad-request";
  return fallback;
}

function incompleteResponseFields(response: unknown): Pick<ProviderResponseDiagnostic, "incompleteReason"> {
  if (!isRecord(response) || !isRecord(response.incomplete_details)) return {};
  return { incompleteReason: knownValue(response.incomplete_details.reason, incompleteReasons) };
}

function networkErrorCode(error: unknown): NonNullable<ProviderResponseDiagnostic["networkErrorCode"]> {
  let current = error;
  for (let depth = 0; depth < 3 && current; depth++) {
    if (isRecord(current) && typeof current.code === "string") {
      const rawCode = current.code;
      const code = providerNetworkCodes.find(allowed => allowed === rawCode);
      if (code) return code;
    }
    current = isRecord(current) ? current.cause : undefined;
  }
  return "unknown";
}

async function reportHttpFailure(response: Response, protocol: ProviderResponseDiagnostic["protocol"],
  report: ReportProviderDiagnostic | undefined): Promise<never> {
  const body = await readHttpErrorBody(response);
  safeReport(report, providerErrorFailure(body, statusFailure(response.status)),
    responseDetail(protocol, "http", "response.status", "2xx", `HTTP ${response.status}`,
      { status: response.status, contentType: contentType(response), ...body }));
  throw new Error("Model response unavailable");
}

export async function readBounded(stream: AsyncIterable<Uint8Array>, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.byteLength;
    if (length > max) throw new ReviewProviderReadError("body-limit");
    chunks.push(Buffer.from(chunk));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length));
  } catch {
    throw new ReviewProviderReadError("utf8-invalid");
  }
}

function typeBucket(value: unknown, kinds: readonly string[]): string {
  if (!isRecord(value)) return valueKind(value);
  if (typeof value.type !== "string") return "type-missing";
  return kinds.includes(value.type) ? value.type : "other";
}

function typeCounts(values: readonly unknown[], kinds: readonly string[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const value of values) {
    const kind = typeBucket(value, kinds);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts].sort(([left], [right]) => left.localeCompare(right)).map(([kind, count]) => `${kind}:${count}`);
}

function responseDetail(protocol: ProviderResponseDiagnostic["protocol"], phase: ProviderResponseDiagnostic["phase"],
  field: string, expected: string, actual: string, extra: Partial<ProviderResponseDiagnostic> = {}): ProviderResponseDiagnostic {
  return Object.freeze({ protocol, phase, field, expected, actual, ...extra });
}

function withResponseMetadata(response: Response, report?: ReportProviderDiagnostic): ReportProviderDiagnostic | undefined {
  if (!report) return;
  const providerRequestId = [response.headers.get("x-request-id"), response.headers.get("request-id")].find(isReviewRequestId);
  const metadata = { status: response.status, contentType: contentType(response), ...(providerRequestId ? { providerRequestId } : {}) };
  return (reason, detail) => report(reason, { ...metadata, ...detail });
}

async function readProviderBody(response: Response, protocol: ProviderResponseDiagnostic["protocol"],
  report: ReportProviderDiagnostic | undefined, signal?: AbortSignal): Promise<string> {
  if (!response.body) {
    return fail("provider-body-missing", report,
      responseDetail(protocol, "http", "response.body", "readable response body", "missing", { status: response.status }));
  }
  try {
    return await readBounded(response.body, UPSTREAM_LIMIT);
  } catch (error) {
    if (error instanceof ReviewProviderReadError && error.failure === "body-limit") {
      return fail("provider-body-limit", report,
        responseDetail(protocol, "body", "response.body", `at most ${UPSTREAM_LIMIT} bytes`, "limit-exceeded", { status: response.status }));
    }
    if (error instanceof ReviewProviderReadError && error.failure === "utf8-invalid") {
      return fail("provider-utf8-invalid", report,
        responseDetail(protocol, "body", "response.body", "valid UTF-8", "invalid-utf8", { status: response.status }));
    }
    if (!signal?.aborted) {
      return fail("provider-stream-interrupted", report,
        responseDetail(protocol, "body", "response.body", "complete response body", "read-failed",
          { status: response.status, ...exceptionDiagnostic(error), networkErrorCode: networkErrorCode(error) }));
    }
    throw error;
  }
}

function parseJson(text: string, protocol: ProviderResponseDiagnostic["protocol"], report: ReportProviderDiagnostic | undefined,
  phase: "parse" | "stream", field: string, status?: number): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return fail("provider-json-invalid", report,
      responseDetail(protocol, phase, field, "valid JSON", text.length ? "invalid-json" : "empty", {
        ...(status === undefined ? {} : { status }), bodyBytes: Buffer.byteLength(text),
      }));
  }
}

async function* bodyChunks(response: Response, signal: AbortSignal, report: ReportProviderDiagnostic | undefined,
  protocol: ProviderResponseDiagnostic["protocol"]): AsyncIterable<Uint8Array> {
  const reader = response.body!.getReader();
  try {
    for (;;) {
      const next = await reader.read().catch(error => {
        if (!signal.aborted) {
          safeReport(report, "provider-stream-interrupted", responseDetail(protocol, "stream", "response.body",
            "stream remains readable", "read-failed", { ...exceptionDiagnostic(error), networkErrorCode: networkErrorCode(error) }));
        }
        throw error;
      });
      if (next.done) return;
      yield next.value;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function readCompletedResponseEvent(chunks: AsyncIterable<Uint8Array>, report: ReportProviderDiagnostic | undefined,
  protocol: ProviderResponseDiagnostic["protocol"]): Promise<Record<string, unknown>> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0;
  let pending = "";
  let endedWithCR = false;
  const detail = (field: string, expected: string, actual: string, extra: Partial<ProviderResponseDiagnostic> = {}) =>
    responseDetail(protocol, "stream", field, expected, actual, { wireBytes: length, ...extra });
  try {
    for await (const chunk of chunks) {
      length += chunk.byteLength;
      if (length > WIRE_LIMIT) {
        fail("provider-body-limit", report, detail("response.stream", `at most ${WIRE_LIMIT} bytes`, "limit-exceeded"));
      }
      let decoded: string;
      try {
        decoded = decoder.decode(chunk, { stream: true });
      } catch {
        fail("provider-utf8-invalid", report, detail("response.stream", "valid UTF-8", "invalid-utf8"));
      }
      if (!decoded) continue;
      const text = endedWithCR && decoded.startsWith("\n") ? decoded.slice(1) : decoded;
      endedWithCR = decoded.endsWith("\r");
      const frames = (pending + text.replace(/\r\n?/gu, "\n")).split("\n\n");
      pending = frames.pop()!;
      if (Buffer.byteLength(pending) > UPSTREAM_LIMIT) {
        fail("provider-body-limit", report, detail("response.event", `at most ${UPSTREAM_LIMIT} bytes`, "limit-exceeded"));
      }
      for (const frame of frames) {
        if (Buffer.byteLength(frame) > UPSTREAM_LIMIT) {
          fail("provider-body-limit", report, detail("response.event", `at most ${UPSTREAM_LIMIT} bytes`, "limit-exceeded"));
        }
        const data = frame.split("\n").filter(line => line.startsWith("data:"))
          .map(line => line.slice(5).replace(/^ /u, "")).join("\n");
        if (!data) continue;
        if (data.trim() === "[DONE]") {
          fail("provider-stream-ended", report, detail("response.stream", "response.completed event", "done-marker"));
        }
        const event = parseJson(data, protocol, report, "stream", "event.data");
        if (!isRecord(event)) {
          fail("provider-envelope-invalid", report, detail("event", "object with a recognized event type", valueKind(event)));
        }
        if (event.type === "error" || event.type === "response.failed" || event.type === "response.incomplete") {
          const incomplete = event.type === "response.incomplete";
          const response = isRecord(event.response) ? event.response : undefined;
          // A Responses error event carries code and param directly. Some relays nest the error.
          const error = providerErrorFields(event.error ?? response?.error
            ?? (event.type === "error" ? { code: event.code, param: event.param, message: event.message } : undefined));
          const reason = incomplete ? "provider-incomplete" : providerErrorFailure(error, "provider-stream-failed");
          fail(reason, report, detail("event.type", "response.completed", event.type, { ...error, ...incompleteResponseFields(response) }));
        }
        if (event.type === "response.completed") {
          if (!isRecord(event.response)) {
            fail("provider-envelope-invalid", report, detail("event.response", "response object", valueKind(event.response)));
          }
          return event.response;
        }
      }
    }
    try { decoder.decode(); } catch {
      fail("provider-utf8-invalid", report, detail("response.stream", "complete UTF-8 sequence", "truncated-utf8"));
    }
  } catch (error) {
    if (error instanceof ReviewProviderReadError && error.failure === "utf8-invalid") {
      fail("provider-utf8-invalid", report, detail("response.stream", "valid UTF-8", "invalid-utf8"));
    }
    throw error;
  }
  fail("provider-stream-ended", report, detail("response.stream", "response.completed event", "closed-without-completion"));
}

function validateModel(result: Record<string, unknown>, responseModel: ResponseModel | undefined,
  protocol: ProviderResponseDiagnostic["protocol"], report: ReportProviderDiagnostic | undefined): void {
  if (responseModel === undefined) return;
  const matches = typeof responseModel === "string" ? result.model === responseModel
    : typeof result.model === "string" && responseModel.includes(result.model);
  if (!matches) {
    fail("provider-model-mismatch", report,
      responseDetail(protocol, "validate", "response.model", "matches configured main-session model",
        `mismatch (${valueKind(result.model)})`, { modelMatched: false }));
  }
}

function completedResponseText(result: Record<string, unknown>, binding: ResponsesReviewProvider,
  protocol: ProviderResponseDiagnostic["protocol"], report: ReportProviderDiagnostic | undefined,
  status?: number, wireBytes?: number): string {
  const detail = (phase: ProviderResponseDiagnostic["phase"], field: string, expected: string, actual: string,
    extra: Partial<ProviderResponseDiagnostic> = {}) => responseDetail(protocol, phase, field, expected, actual,
      { ...(status === undefined ? {} : { status }), ...(wireBytes === undefined ? {} : { wireBytes }), ...extra });
  if (result.status === "incomplete" || result.status === "failed") {
    const fields = providerErrorFields(result.error);
    const reason = result.status === "incomplete" ? "provider-incomplete" : providerErrorFailure(fields, "provider-stream-failed");
    fail(reason, report, detail("validate", "response.status", "completed", result.status, { ...fields, ...incompleteResponseFields(result) }));
  }
  if (result.status === undefined && isRecord(result.error)) {
    const error = providerErrorFields(result.error);
    fail(providerErrorFailure(error, "provider-stream-failed"), report, detail("validate", "response.error", "absent", "present", error));
  }
  if (result.status !== "completed") {
    const status = knownValue(result.status, ["queued", "in_progress", "cancelled"]) ?? valueKind(result.status);
    fail("provider-status-invalid", report, detail("validate", "response.status", "completed", status));
  }
  validateModel(result, binding.responseModel, protocol, report);
  if (!Array.isArray(result.output)) {
    fail("provider-output-invalid", report, detail("validate", "response.output", "array", valueKind(result.output)));
  }
  if (binding.serviceTier && result.service_tier !== binding.serviceTier) {
    fail("provider-tier-mismatch", report, detail("validate", "response.service_tier", "matches requested service tier",
      valueKind(result.service_tier), { serviceTierMatched: false }));
  }
  const output = result.output;
  const outputTypes = typeCounts(output, ["reasoning", "message", "function_call", "web_search_call",
    "file_search_call", "code_interpreter_call", "computer_call"]);
  if (!output.every(item => isRecord(item) && (item.type === "reasoning" || item.type === "message"))) {
    fail("provider-output-item-invalid", report,
      detail("validate", "response.output[].type", "reasoning or message", "unsupported output type",
        { outputItemCount: output.length, outputItemTypes: outputTypes }));
  }
  const messages = output.filter((item): item is Record<string, unknown> => isRecord(item) && item.type === "message");
  const messagePhases = { commentary: 0, final_answer: 0, unmarked: 0, other: 0 };
  for (const { phase } of messages) {
    if (phase === "commentary" || phase === "final_answer") messagePhases[phase]++;
    else if (phase == null) messagePhases.unmarked++;
    else messagePhases.other++;
  }
  const shape = { outputItemCount: output.length, outputItemTypes: outputTypes, messageCount: messages.length, messagePhases };
  const last = messages.at(-1);
  // Some compatible providers omit the phase on progress messages. Only the unique,
  // explicitly final, last message supplies a multi-message verdict.
  const legacy = messages.length === 1 && last?.phase == null;
  if (!legacy && messagePhases.final_answer !== 1) {
    fail("provider-message-count", report,
      detail("validate", "response.output[type=message]", "exactly one final answer", "final answer count mismatch", shape));
  }
  if (!legacy && (last?.phase !== "final_answer" || messagePhases.other !== 0)) {
    fail("provider-message-phase-invalid", report,
      detail("validate", "response.output[type=message].phase", "final answer after progress messages", "invalid phase sequence", shape));
  }
  let finalText = "";
  for (const message of messages) {
    if (message.role !== "assistant") {
      const role = knownValue(message.role, ["user", "system", "developer", "tool"]) ?? valueKind(message.role);
      fail("provider-message-invalid", report, detail("validate", "response.output[type=message].role", "assistant", role, shape));
    }
    if (message.status !== "completed") {
      const status = knownValue(message.status, ["in_progress", "incomplete", "failed"]) ?? valueKind(message.status);
      fail("provider-message-invalid", report, detail("validate", "response.output[type=message].status", "completed", status, shape));
    }
    if (!Array.isArray(message.content)) {
      fail("provider-message-invalid", report, detail("validate", "response.output[type=message].content", "array", valueKind(message.content), shape));
    }
    const content = message.content;
    const contentPartTypes = typeCounts(content, ["output_text", "refusal", "annotations", "summary_text"]);
    if (content.some(item => isRecord(item) && item.type === "refusal") || typeof message.refusal === "string") {
      fail("provider-refusal", report,
        detail("validate", "response.output[type=message].content", "review text", "refusal",
          { ...shape, contentPartCount: content.length, contentPartTypes }));
    }
    for (const part of content) {
      if (!isRecord(part) || part.type !== "output_text") {
        fail("provider-content-invalid", report,
          detail("validate", "response.output[type=message].content[].type", "output_text with text", "unsupported content part",
            { ...shape, contentPartCount: content.length, contentPartTypes }));
      }
      if (typeof part.text !== "string") {
        fail("provider-content-invalid", report,
          detail("validate", "response.output[type=message].content[].text", "string", valueKind(part.text),
            { ...shape, contentPartCount: content.length, contentPartTypes }));
      }
    }
    const text = content.map(item => (item as { text: string }).text).join("");
    const textBytes = Buffer.byteLength(text);
    if (textBytes === 0) {
      fail("provider-text-empty", report, detail("validate", "response.output_text", "non-empty text", "empty",
        { ...shape, textBytes, contentPartCount: content.length, contentPartTypes }));
    }
    if (textBytes > CLONE_REVIEW_OUTPUT_MAX_BYTES) {
      fail("provider-text-limit", report,
        detail("validate", "response.output_text", `at most ${CLONE_REVIEW_OUTPUT_MAX_BYTES} bytes`, "limit-exceeded",
          { ...shape, textBytes, contentPartCount: content.length, contentPartTypes }));
    }
    if (message === last) finalText = text;
  }
  return finalText;
}

function jsonResponse(response: Response, binding: ResponsesReviewProvider, protocol: ProviderResponseDiagnostic["protocol"],
  report: ReportProviderDiagnostic | undefined, signal: AbortSignal): Promise<string> {
  return readProviderBody(response, protocol, report, signal).then(text => {
    const value = parseJson(text, protocol, report, "parse", "response.body", response.status);
    if (!isRecord(value)) {
      return fail("provider-envelope-invalid", report,
        responseDetail(protocol, "validate", "$", "response object", valueKind(value),
          { status: response.status, bodyBytes: Buffer.byteLength(text) }));
    }
    return completedResponseText(value, binding, protocol, report, response.status, Buffer.byteLength(text));
  });
}

export type SyntheticUpstream = (request: Readonly<{ model: string; effort: string; prompt: string; signal: AbortSignal }>) => Promise<Readonly<{ model: string; effort: string; text: string }>>;

export async function responseText(binding: ResponsesReviewProvider, prompt: string, effort: string, signal: AbortSignal,
  syntheticUpstream?: SyntheticUpstream, reportDiagnostic?: ReportProviderDiagnostic, reportCount = 1,
  providerRequest: ReviewProviderRequest = requestReviewProvider): Promise<string> {
  if (syntheticUpstream) {
    let response: Awaited<ReturnType<SyntheticUpstream>>;
    try {
      response = await syntheticUpstream({ model: binding.model, effort, prompt, signal });
    } catch (error) {
      if (!signal.aborted) safeReport(reportDiagnostic, "provider-network-failed",
        responseDetail("synthetic", "network", "upstream", "provider response",
        "request rejected", exceptionDiagnostic(error)));
      throw error;
    }
    if (response.model !== binding.model) {
      fail("provider-model-mismatch", reportDiagnostic,
        responseDetail("synthetic", "validate", "response.model", "matches requested model", "mismatch", { modelMatched: false }));
    }
    if (response.effort !== effort) {
      fail("provider-status-invalid", reportDiagnostic,
        responseDetail("synthetic", "validate", "response.effort", "matches requested effort", "mismatch"));
    }
    const textBytes = Buffer.byteLength(response.text);
    if (!textBytes) fail("provider-text-empty", reportDiagnostic,
      responseDetail("synthetic", "validate", "response.text", "non-empty text", "empty", { textBytes }));
    if (textBytes > CLONE_REVIEW_OUTPUT_MAX_BYTES) fail("provider-text-limit", reportDiagnostic,
      responseDetail("synthetic", "validate", "response.text", `at most ${CLONE_REVIEW_OUTPUT_MAX_BYTES} bytes`, "limit-exceeded", { textBytes }));
    return response.text;
  }

  const clientRequestId = randomUUID();
  const reportRequest: ReportProviderDiagnostic | undefined = reportDiagnostic
    ? (reason, detail) => reportDiagnostic(reason, { ...detail, clientRequestId }) : undefined;
  const response = await providerRequest(binding.responseUrl ?? RESPONSE_URL, {
    method: "POST", signal,
    headers: {
      Authorization: `Bearer ${binding.apiKey}`, "Content-Type": "application/json", "X-Client-Request-Id": clientRequestId,
      ...(binding.project ? { "OpenAI-Project": binding.project } : {}),
      ...(binding.organization ? { "OpenAI-Organization": binding.organization } : {}),
    },
    body: JSON.stringify({ model: binding.model,
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: prompt }] }],
      tools: [], tool_choice: "none", store: false, stream: true,
      reasoning: { effort }, max_output_tokens: reviewOutputTokens(reportCount), ...(binding.serviceTier ? { service_tier: binding.serviceTier } : {}) }),
  }).catch(error => {
    if (!signal.aborted) safeReport(reportRequest, "provider-network-failed",
      responseDetail("responses", "network", "fetch", "provider response",
        "request rejected", { ...exceptionDiagnostic(error), networkErrorCode: networkErrorCode(error) }));
    throw error;
  });
  const reportResponse = withResponseMetadata(response, reportRequest);
  if (!response.ok) {
    return reportHttpFailure(response, "responses", reportResponse);
  }
  if (!response.body) {
    return fail("provider-body-missing", reportResponse,
      responseDetail("responses", "http", "response.body", "readable response body", "missing",
        { status: response.status, contentType: contentType(response) }));
  }
  const media = contentType(response);
  if (media === "text/event-stream") {
    const result = await readCompletedResponseEvent(bodyChunks(response, signal, reportResponse, "responses-sse"),
      reportResponse, "responses-sse");
    return completedResponseText(result, binding, "responses-sse", reportResponse, response.status);
  }
  return jsonResponse(response, binding, "responses", reportResponse, signal);
}

/** Only the host-built frozen prompt crosses the provider boundary. */
export async function grokResponseText(provider: GrokReviewProvider,
  responseModel: ResponseModel, prompt: string, effort: string, signal: AbortSignal, reportDiagnostic?: ReportProviderDiagnostic, reportCount = 1,
  providerRequest: ReviewProviderRequest = requestReviewProvider): Promise<string> {
  if (provider.backend === "responses") {
    return responseText({ apiKey: provider.apiKey, model: provider.wireModel, responseModel, responseUrl: provider.url },
      prompt, effort, signal, undefined, reportDiagnostic, reportCount, providerRequest);
  }
  const anthropic = provider.backend === "messages";
  const protocol = anthropic ? "messages" as const : "chat-completions" as const;
  const messages = [{ role: "user", content: prompt }];
  const body = anthropic
    ? { model: provider.wireModel, messages, max_tokens: reviewOutputTokens(reportCount), ...(effort === "none" ? { thinking: { type: "disabled" } } :
      { thinking: { type: "adaptive", display: "summarized" }, output_config: { effort } }) }
    : { model: provider.wireModel, messages, reasoning_effort: effort, stream: false };
  const headers: Record<string, string> = anthropic
    ? { "x-api-key": provider.apiKey, "anthropic-version": "2023-06-01" } : { Authorization: "Bearer " + provider.apiKey };
  const response = await providerRequest(provider.url, { method: "POST", signal,
    headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(error => {
    if (!signal.aborted) safeReport(reportDiagnostic, "provider-network-failed",
      responseDetail(protocol, "network", "fetch", "provider response", "request rejected",
        { ...exceptionDiagnostic(error), networkErrorCode: networkErrorCode(error) }));
    throw error;
  });
  const report = withResponseMetadata(response, reportDiagnostic);
  if (!response.ok) {
    return reportHttpFailure(response, protocol, report);
  }
  const raw = await readProviderBody(response, protocol, report, signal);
  const result = parseJson(raw, protocol, report, "parse", "response.body", response.status);
  if (!isRecord(result)) {
    fail("provider-envelope-invalid", report,
      responseDetail(protocol, "validate", "$", "response object", valueKind(result),
        { status: response.status, bodyBytes: Buffer.byteLength(raw) }));
  }
  if (isRecord(result.error) && (anthropic ? !Array.isArray(result.content) : !Array.isArray(result.choices))) {
    const error = providerErrorFields(result.error);
    fail(providerErrorFailure(error, "provider-stream-failed"), report,
      responseDetail(protocol, "validate", "response.error", "absent", "present", error));
  }
  validateModel(result, responseModel, protocol, report);
  let answer: unknown;
  if (anthropic) {
    if (result.stop_reason === "refusal") {
      fail("provider-refusal", report, responseDetail(protocol, "validate", "response.stop_reason", "end_turn", "refusal"));
    }
    if (result.stop_reason === "max_tokens") {
      fail("provider-incomplete", report, responseDetail(protocol, "validate", "response.stop_reason", "end_turn", "max_tokens"));
    }
    if (result.role !== "assistant") {
      fail("provider-message-invalid", report, responseDetail(protocol, "validate", "response.role", "assistant", valueKind(result.role)));
    }
    if (result.stop_reason !== "end_turn") {
      const stop = knownValue(result.stop_reason, ["tool_use", "pause_turn", "stop_sequence"]) ?? valueKind(result.stop_reason);
      fail("provider-message-invalid", report, responseDetail(protocol, "validate", "response.stop_reason", "end_turn", stop));
    }
    if (!Array.isArray(result.content)) {
      fail("provider-message-invalid", report, responseDetail(protocol, "validate", "response.content", "array", valueKind(result.content)));
    }
    const parts = result.content;
    const contentPartTypes = typeCounts(parts, ["thinking", "redacted_thinking", "text", "tool_use", "server_tool_use"]);
    if (parts.some(part => isRecord(part) && part.type === "refusal")) {
      fail("provider-refusal", report,
        responseDetail(protocol, "validate", "response.content[].type", "text", "refusal",
          { contentPartCount: parts.length, contentPartTypes }));
    }
    if (!parts.every(part => isRecord(part) && (part.type === "thinking" || part.type === "redacted_thinking"
      || part.type === "text" && typeof part.text === "string"))) {
      fail("provider-output-item-invalid", report,
        responseDetail(protocol, "validate", "response.content[].type", "thinking, redacted_thinking or text",
          "unsupported content type", { contentPartCount: parts.length, contentPartTypes }));
    }
    answer = parts.filter((part): part is Record<string, unknown> => isRecord(part) && part.type === "text")
      .map(part => part.text).join("");
  } else {
    if (!Array.isArray(result.choices)) {
      fail("provider-output-invalid", report,
        responseDetail(protocol, "validate", "response.choices", "array", valueKind(result.choices)));
    }
    if (result.choices.length !== 1) {
      fail("provider-message-count", report,
        responseDetail(protocol, "validate", "response.choices", "exactly one choice", `${result.choices.length} choices`,
          { messageCount: result.choices.length }));
    }
    const choice = result.choices[0];
    if (!isRecord(choice)) {
      fail("provider-output-item-invalid", report,
        responseDetail(protocol, "validate", "response.choices[0]", "choice object", valueKind(choice)));
    }
    if (choice.finish_reason === "content_filter") {
      fail("provider-refusal", report,
        responseDetail(protocol, "validate", "response.choices[0].finish_reason", "stop", "content_filter"));
    }
    if (choice.finish_reason === "length") {
      fail("provider-incomplete", report,
        responseDetail(protocol, "validate", "response.choices[0].finish_reason", "stop", "length"));
    }
    if (choice.finish_reason !== "stop") {
      fail("provider-status-invalid", report,
        responseDetail(protocol, "validate", "response.choices[0].finish_reason", "stop", valueKind(choice.finish_reason),
          { finishReason: choice.finish_reason === "tool_calls" || choice.finish_reason === "function_call" ? choice.finish_reason : "other" }));
    }
    const message = choice.message;
    if (!isRecord(message)) {
      fail("provider-message-invalid", report,
        responseDetail(protocol, "validate", "response.choices[0].message", "assistant message object", valueKind(message)));
    }
    if (typeof message.refusal === "string" && message.refusal.length) {
      fail("provider-refusal", report, responseDetail(protocol, "validate", "response.choices[0].message.refusal", "absent", "present"));
    }
    if (message.tool_calls !== undefined || message.function_call !== undefined) {
      fail("provider-output-item-invalid", report,
        responseDetail(protocol, "validate", "response.choices[0].message.tool_calls/function_call", "absent", "present"));
    }
    if (message.role !== "assistant") {
      fail("provider-message-invalid", report,
        responseDetail(protocol, "validate", "response.choices[0].message.role", "assistant", valueKind(message.role)));
    }
    answer = message.content;
  }
  if (typeof answer !== "string") {
    fail("provider-content-invalid", report,
      responseDetail(protocol, "validate", anthropic ? "response.content[type=text]" : "response.choices[0].message.content",
        "string", valueKind(answer)));
  }
  const textBytes = Buffer.byteLength(answer);
  if (textBytes === 0) {
    fail("provider-text-empty", report,
      responseDetail(protocol, "validate", "response.review_text", "non-empty text", "empty", { textBytes }));
  }
  if (textBytes > CLONE_REVIEW_OUTPUT_MAX_BYTES) {
    fail("provider-text-limit", report,
      responseDetail(protocol, "validate", "response.review_text", `at most ${CLONE_REVIEW_OUTPUT_MAX_BYTES} bytes`,
        "limit-exceeded", { textBytes }));
  }
  return answer;
}
