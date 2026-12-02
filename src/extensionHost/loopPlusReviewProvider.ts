import { TextDecoder } from "node:util";
import type { GrokReviewProvider } from "../interactive/grokReviewProvider";
import { CLONE_REVIEW_EVENTS_PER_SESSION, CLONE_REVIEW_OUTPUT_MAX_BYTES } from "../loopplusclonereview";
import type { ReviewDiagnosticReason } from "./loopplusclonereviewdiagnostics";

const RESPONSE_URL = "https://api.openai.com/v1/responses";
const WIRE_LIMIT = 4 * 1024 * 1024;
// Allow JSON escaping and response metadata around the bounded report text.
const UPSTREAM_LIMIT = 2 * CLONE_REVIEW_OUTPUT_MAX_BYTES + 32 * 1024;

function reviewOutputTokens(reportCount: number): number {
  return 8_192 * Math.min(CLONE_REVIEW_EVENTS_PER_SESSION, Math.max(1, reportCount));
}

type ResponsesReviewProvider = Readonly<{ model: string; responseModel?: string; apiKey: string; responseUrl?: string;
  project?: string; organization?: string; serviceTier?: string }>;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) { throw new Error("Invalid review protocol object"); }
  return value as Record<string, unknown>;
}

function requireMatch(ok: unknown, reason = "Unverified review protocol"): asserts ok {
  if (!ok) { throw new Error(reason); }
}

export async function readBounded(stream: AsyncIterable<Uint8Array>, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.byteLength;
    requireMatch(length <= max);
    chunks.push(Buffer.from(chunk));
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length));
}

type ReportProviderReason = (reason: ReviewDiagnosticReason) => void;

async function readCompletedResponseEvent(chunks: AsyncIterable<Uint8Array>, report?: ReportProviderReason): Promise<Record<string, unknown>> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let length = 0;
  let pending = "";
  let endedWithCR = false;
  for await (const chunk of chunks) {
    length += chunk.byteLength;
    requireMatch(length <= WIRE_LIMIT);
    const decoded = decoder.decode(chunk, { stream: true });
    if (!decoded) continue;
    const text = endedWithCR && decoded.startsWith("\n") ? decoded.slice(1) : decoded;
    endedWithCR = decoded.endsWith("\r");
    const frames = (pending + text.replace(/\r\n?/gu, "\n")).split("\n\n");
    pending = frames.pop()!;
    requireMatch(Buffer.byteLength(pending) <= UPSTREAM_LIMIT);
    for (const frame of frames) {
      requireMatch(Buffer.byteLength(frame) <= UPSTREAM_LIMIT);
      const data = frame.split("\n").filter(line => line.startsWith("data:"))
        .map(line => line.slice(5).replace(/^ /u, "")).join("\n");
      if (!data) continue;
      if (data.trim() === "[DONE]") {
        report?.("provider-stream-ended");
        throw new Error("Stream ended before response.completed");
      }
      const event = record(JSON.parse(data));
      if (event.type === "error" || event.type === "response.failed" || event.type === "response.incomplete") {
        report?.(event.type === "response.incomplete" ? "provider-incomplete" : "provider-stream-failed");
        throw new Error("Provider did not complete the review response");
      }
      if (event.type === "response.completed") return record(event.response);
    }
  }
  report?.("provider-stream-ended");
  throw new Error("Provider stream closed before response.completed");
}

export type SyntheticUpstream = (request: Readonly<{ model: string; effort: string; prompt: string; signal: AbortSignal }>) => Promise<Readonly<{ model: string; effort: string; text: string }>>;

export async function responseText(binding: ResponsesReviewProvider, prompt: string, effort: string, signal: AbortSignal,
  syntheticUpstream?: SyntheticUpstream, reportDiagnostic?: (reason: ReviewDiagnosticReason) => void, reportCount = 1): Promise<string> {
  if (syntheticUpstream) {
    const response = await syntheticUpstream({ model: binding.model, effort, prompt, signal });
    requireMatch(response.effort === effort
      && Buffer.byteLength(response.text) > 0 && Buffer.byteLength(response.text) <= CLONE_REVIEW_OUTPUT_MAX_BYTES);
    return response.text;
  }
  const response = await fetch(binding.responseUrl ?? RESPONSE_URL, {
    method: "POST", redirect: "error", signal,
    headers: {
      Authorization: `Bearer ${binding.apiKey}`, "Content-Type": "application/json",
      ...(binding.project ? { "OpenAI-Project": binding.project } : {}),
      ...(binding.organization ? { "OpenAI-Organization": binding.organization } : {}),
    },
    body: JSON.stringify({ model: binding.model,
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: prompt }] }],
      tools: [], tool_choice: "none", store: false, stream: true,
      reasoning: { effort }, max_output_tokens: reviewOutputTokens(reportCount), ...(binding.serviceTier ? { service_tier: binding.serviceTier } : {}) }),
  }).catch(error => {
    if (!signal.aborted) reportDiagnostic?.("provider-network-failed");
    throw error;
  });
  if (!response.ok || !response.body) {
    const httpReasons: Partial<Record<number, ReviewDiagnosticReason>> = {
      400: "provider-bad-request", 401: "provider-auth-rejected", 403: "provider-auth-rejected",
      404: "provider-endpoint-missing", 422: "provider-bad-request", 429: "provider-rate-limited",
    };
    reportDiagnostic?.(httpReasons[response.status] ?? (response.status >= 500 ? "provider-server-error" : "provider-request-failed"));
    await response.body?.cancel();
    throw new Error("Model response unavailable");
  }
  const reader = response.body.getReader();
  async function* chunks(): AsyncIterable<Uint8Array> {
    try {
      for (;;) {
        const next = await reader.read().catch(error => {
          if (!signal.aborted) reportDiagnostic?.("provider-stream-interrupted");
          throw error;
        });
        if (next.done) { return; }
        yield next.value;
      }
    } finally { await reader.cancel(); }
  }
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const result = mediaType === "text/event-stream" ? await readCompletedResponseEvent(chunks(), reportDiagnostic)
    : record(JSON.parse(await readBounded(chunks(), UPSTREAM_LIMIT)));
  if (binding.responseModel !== undefined && result.model !== binding.responseModel) {
    reportDiagnostic?.("provider-model-mismatch");
    throw new Error("Unexpected response model");
  }
  if (result.status === "incomplete" || result.status === "failed") {
    reportDiagnostic?.(result.status === "incomplete" ? "provider-incomplete" : "provider-stream-failed");
    throw new Error("Provider did not complete the review response");
  }
  requireMatch(result.status === "completed" && Array.isArray(result.output));
  requireMatch(!binding.serviceTier || result.service_tier === binding.serviceTier);
  const output = result.output.map(record);
  requireMatch(output.every(item => item.type === "reasoning" || item.type === "message"));
  const messages = output.filter(item => item.type === "message");
  requireMatch(messages.length === 1 && messages[0].role === "assistant" && messages[0].status === "completed"
    && Array.isArray(messages[0].content));
  const text = messages[0].content.map((part: unknown) => {
    const item = record(part);
    requireMatch(item.type === "output_text" && typeof item.text === "string");
    return item.text;
  }).join("");
  requireMatch(Buffer.byteLength(text) > 0 && Buffer.byteLength(text) <= CLONE_REVIEW_OUTPUT_MAX_BYTES);
  return text;
}

/** Only the host-built frozen prompt crosses the provider boundary. */
export async function grokResponseText(provider: GrokReviewProvider,
  responseModel: string, prompt: string, effort: string, signal: AbortSignal, report?: (reason: ReviewDiagnosticReason) => void, reportCount = 1): Promise<string> {
  if (provider.backend === "responses") {
    return responseText({ apiKey: provider.apiKey, model: provider.wireModel, responseModel, responseUrl: provider.url },
      prompt, effort, signal, undefined, report, reportCount);
  }
  const anthropic = provider.backend === "messages";
  const messages = [{ role: "user", content: prompt }];
  const body = anthropic
    ? { model: provider.wireModel, messages, max_tokens: reviewOutputTokens(reportCount), ...(effort === "none" ? { thinking: { type: "disabled" } } :
      { thinking: { type: "adaptive", display: "summarized" }, output_config: { effort } }) }
    : { model: provider.wireModel, messages, reasoning_effort: effort, stream: false };
  const headers: Record<string, string> = anthropic
    ? { "x-api-key": provider.apiKey, "anthropic-version": "2023-06-01" } : { Authorization: `Bearer ${provider.apiKey}` };
  const response = await fetch(provider.url, { method: "POST", signal, redirect: "error",
    headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    report?.("provider-request-failed");
    throw new Error("Model response unavailable");
  }
  const result = record(JSON.parse(await readBounded(response.body, UPSTREAM_LIMIT)));
  if (result.model !== responseModel) report?.("provider-model-mismatch");
  requireMatch(result.model === responseModel);
  let answer: unknown;
  if (anthropic) {
    requireMatch(result.role === "assistant" && result.stop_reason === "end_turn" && Array.isArray(result.content));
    const parts = result.content.map(record);
    requireMatch(parts.every(part => part.type === "thinking" || part.type === "redacted_thinking"
      || part.type === "text" && typeof part.text === "string"));
    answer = parts.filter(part => part.type === "text").map(part => part.text).join("");
  } else {
    requireMatch(Array.isArray(result.choices) && result.choices.length === 1);
    const choice = record(result.choices[0]);
    const message = record(choice.message);
    requireMatch(choice.finish_reason === "stop" && message.role === "assistant" && !message.tool_calls && !message.function_call);
    answer = message.content;
  }
  requireMatch(typeof answer === "string" && answer.length && Buffer.byteLength(answer) <= CLONE_REVIEW_OUTPUT_MAX_BYTES);
  return answer;
}
