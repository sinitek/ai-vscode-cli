import { getLoopPlusDefaultAcceptanceCheckNames, LOOP_PLUS_ACCEPTANCE_PLAN_CHECK_KEYS } from "../loopPlusAcceptancePlan";
import { readLoopPlusProtocolDiagnostic } from "../loopPlusProtocolDiagnostics";
import type { LoopPlusDecisionFormatDiagnostic } from "../loopPlusJsonFormat";
import { randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { exceptionDiagnostic } from "./loopPlusReviewProvider";
import type { BindingTiming } from "../interactive/codexReviewBindingTrace";
import type { ReceiptFieldProblem } from "./loopPlusReviewReceiptFields";
import { incompleteReasons, isReviewErrorOrigin, isReviewRequestId, providerErrorCodes, providerErrorParams, providerErrorTypes, providerMessageHints, providerNetworkCodes,
  reviewProviderReasonLabels, type ProviderResponseDiagnostic, type ReviewProviderReason } from "../loopPlusReviewProviderReasons";
import { cloneReviewDefinitions, receiptValidationReasons, CLONE_REVIEW_EVENT_MAX, CLONE_REVIEW_EVENTS_PER_SESSION, CLONE_REVIEW_SESSION_MAX } from "../loopplusclonereview";

const stages = ["admission", "freeze", "binding", "permit", "transport", "start", "receipt", "late", "main", "panel"] as const;
const transportSteps = ["verify-executable", "prepare-scratch", "listen-relay", "launch-process", "initialize", "thread-seed-start", "thread-seed-validate",
  "thread-seed-turn", "thread-seed-history", "thread-fork-binding-check", "thread-fork", "thread-fork-validate",
  "ready-turn-start", "ready-turn-response", "review-turn-start", "review-turn-response"] as const;
export type TransportStep = typeof transportSteps[number];
const reasons = ["eligible", "frozen", "opening", "verified", "reports-read", "expired-before-start", "disabled", "unverified-cli",
  "unverified-route", "missing-snapshot", "material-missing", "binding-expired", "binding-refresh-failed",
  "binding-refreshed", "binding-refresh-timeout", "binding-refresh-cancelled",
  "identity-changed", "stale", "startup-failed", "timeout", "cancelled", "late", "duplicate", "invalid-receipt",
  "output-limit", "failed", "capacity", "invalid-request", "main-tab-busy", "runner-unavailable", "task-inactive",
  "task-read-unavailable", "identity-lock-present", "runner-replaced", "binding-context-missing", "thread-mismatch", "binding-recovery-requested", "binding-retry-requested",
  "identity-catalog-unavailable", "committed-move-target-unavailable", "task-not-found", "candidate-scan-unavailable", "store-read-rejected", "controlled-root",
  "identity-mismatch", "compaction-finished", "compaction-cancelled", "compaction-timeout", "launch-unverified", "provider-unavailable", "session-unavailable", "route-refresh-failed",
  "missing-readonly-delivery", "active-write-conflict", "reviewer-started", "attempt-not-completed", "batch-changed",
  "recovered-batch", "requires-main-review", "route-changed", "permit-missing", "permit-expired", "completion-unobserved", "unsupported-platform",
  "permit-issued", "permit-current", "permit-retry-requested", "permit-capacity", "permit-invalid-task",
  "permit-plan-changed", "permit-parent-changed", "permit-tab-changed", "permit-session-changed", "permit-workspace-changed", "permit-binding-changed",
  "permit-native-final-missing", "permit-native-run-missing", "permit-issue-failed", "permit-issue-requested", "host-deactivating",
  "relay-input-invalid", "review-evidence-read-failed", "reviewer-read-requested",
  ...Object.keys(reviewProviderReasonLabels) as ReviewProviderReason[], ...transportSteps,
  "activity-active", "activity-inactive", "material-drift", "material-limit", "material-probe-limit", "material-read-failed",
  "material-git-retry", "material-git-unavailable", "material-git-read-failed", "material-path-missing", "material-declaration-invalid",
  "receipt-repair-requested", "receipt-repair-succeeded", "receipt-repair-exhausted", ...receiptValidationReasons, "material-conflict"] as const;

export type ReviewDiagnosticReason = typeof reasons[number];
type Stage = typeof stages[number];
type PermitDiagnostic = Readonly<{ permitRef: string; permitAttempt: 0 | 1; permitStep: "binding" | "issue"; eventIds: readonly string[];
  error?: unknown }>;
type ProbeRetry = Readonly<{ probeRetry: number; phase: "admission" | "start" | "fork" | "confirm" }>;
type RecordFields = Readonly<{ batch: string; taskRef?: string; reason: ReviewDiagnosticReason; elapsedMs: number; count: number;
  slot: number; slotItems?: number; probeRetry?: number; phase?: ProbeRetry["phase"]; bindingTiming?: BindingTiming; providerDiagnostic?: ProviderResponseDiagnostic;
  permitRef?: string; permitAttempt?: 0 | 1; permitStep?: "binding" | "issue"; eventRefs?: readonly string[];
  permitError?: ReturnType<typeof exceptionDiagnostic>;
  eventRef?: string; receiptField?: string; receiptFieldProblem?: ReceiptFieldProblem; receiptEvidenceGaps?: readonly string[];
  receiptFormat?: LoopPlusDecisionFormatDiagnostic; repairAttempt?: 0 | 1 }>;
export type ReviewDiagnosticSink = (event: `loop-plus-clone-review-${Stage}`, fields: RecordFields) => void | Promise<void>;

const opaqueReferences = new Map<string, string>();
const OPAQUE_REFERENCE_LIMIT = 2048;

function opaqueReference(kind: string, value: string): string {
  const identity = `${kind}\0${value}`;
  const current = opaqueReferences.get(identity);
  if (current) return current;
  const reference = randomBytes(8).toString("hex");
  opaqueReferences.set(identity, reference);
  if (opaqueReferences.size > OPAQUE_REFERENCE_LIMIT) {
    const oldest = opaqueReferences.keys().next().value;
    if (oldest !== undefined) opaqueReferences.delete(oldest);
  }
  return reference;
}

export function loopPlusReviewTaskRef(taskId: string): string {
  return opaqueReference("id", taskId);
}

export function loopPlusReviewBatchRef(eventIds: readonly string[]): string | undefined {
  if (eventIds.length === 0) return undefined;
  return opaqueReference("batch", JSON.stringify(eventIds.slice(0, CLONE_REVIEW_EVENT_MAX)));
}

export class CloneReviewDiagnostics {
  private readonly batch = randomUUID();
  private readonly started = performance.now();
  private readonly seen = new Set<string>();

  constructor(private readonly sink?: ReviewDiagnosticSink, taskId?: string) {
    this.taskRef = taskId ? loopPlusReviewTaskRef(taskId) : undefined;
  }

  private readonly taskRef?: string;

  recordPermit(reason: ReviewDiagnosticReason, permitRef: string, permitAttempt: 0 | 1, eventIds: readonly string[],
    permitStep: PermitDiagnostic["permitStep"] = "issue", timing?: BindingTiming, error?: unknown): void {
    this.record("permit", reason, eventIds.length, 0, undefined, timing, { permitRef, permitAttempt, permitStep, eventIds, error });
  }

  record(stage: Stage, reason: ReviewDiagnosticReason, count: number, slot = 0, slotItems?: number, bindingTiming?: BindingTiming,
      providerDiagnostic?: ProviderResponseDiagnostic | PermitDiagnostic | ProbeRetry | Readonly<{ eventId: string; repairAttempt?: 0 | 1; field?: string; fieldProblem?: ReceiptFieldProblem;
        evidenceGaps?: readonly string[]; format?: LoopPlusDecisionFormatDiagnostic }>): void {
    if (!this.sink || !stages.includes(stage) || !reasons.includes(reason) || !Number.isInteger(count)
      || count < (stage === "permit" ? 0 : 1) || count > CLONE_REVIEW_EVENT_MAX || !Number.isInteger(slot) || slot < 0 || slot > CLONE_REVIEW_SESSION_MAX
      || (slotItems !== undefined && (!slot || !Number.isInteger(slotItems) || slotItems < 1 || slotItems > CLONE_REVIEW_EVENTS_PER_SESSION))) return;
    const providerCall = providerDiagnostic && "protocol" in providerDiagnostic ? providerDiagnostic.providerCall : undefined;
    const providerField = providerDiagnostic && "protocol" in providerDiagnostic ? providerDiagnostic.field : undefined;
    const receipt = providerDiagnostic && "eventId" in providerDiagnostic ? providerDiagnostic : undefined;
    const retry = providerDiagnostic && "probeRetry" in providerDiagnostic ? providerDiagnostic : undefined;
    const permit = providerDiagnostic && "permitRef" in providerDiagnostic ? providerDiagnostic : undefined;
    if (permit && !/^[0-9a-f]{16}$/u.test(permit.permitRef)) return;
    const format = receipt?.format && readLoopPlusProtocolDiagnostic("format." + receipt.format.code, undefined, receipt.format.position);
    const eventRef = receipt && loopPlusReviewTaskRef(receipt.eventId);
    const key = `${stage}:${slot}:${reason}:${providerCall ?? ""}:${providerField ?? ""}`
      + (receipt ? `:${eventRef}:${receipt.repairAttempt}` : "") + (retry ? `:${retry.probeRetry}` : "") + (permit ? `:${permit.permitRef}:${permit.permitAttempt}:${permit.permitStep}` : "");
    if (!bindingTiming && this.seen.has(key)) return;
    this.seen.add(key);
    const fields = Object.freeze({ batch: this.batch, ...(this.taskRef ? { taskRef: this.taskRef } : {}), reason, count, slot,
      ...(slotItems === undefined ? {} : { slotItems }),
      ...(bindingTiming ? { bindingTiming } : {}),
      ...(retry ? { probeRetry: retry.probeRetry, phase: retry.phase } : {}),
      ...(permit ? { permitRef: permit.permitRef, permitAttempt: permit.permitAttempt, permitStep: permit.permitStep,
        eventRefs: permit.eventIds.map(loopPlusReviewTaskRef),
        ...(reason === "permit-issue-failed" && permit.error !== undefined ? { permitError: exceptionDiagnostic(permit.error) } : {}) } : {}),
      ...(providerDiagnostic && "protocol" in providerDiagnostic ? { providerDiagnostic: sanitizeProviderDiagnostic(providerDiagnostic) } : {}),
      ...(receipt ? { eventRef, repairAttempt: receipt.repairAttempt,
        ...(format ? { receiptFormat: { code: format.reasonCode.slice("format.".length), position: format.position } } : {}),
        ...(receipt.fieldProblem && ["missing-field", "invalid-verdict", "missing-detail", "invalid-reference"].includes(receipt.fieldProblem) ? { receiptFieldProblem: receipt.fieldProblem } : {}),
        ...(receipt.evidenceGaps?.length ? { receiptEvidenceGaps: receipt.evidenceGaps.filter(id =>
          /^(?:reviewer-inconclusive|delivery-report(?:-content|-truncated)?-unavailable|material-budget-unavailable|reported-source-(?:limit|unavailable(?:-[1-8])?)|reference-scope-unavailable)$/u.test(id)) } : {}),
        ...(receipt.field && receiptFields.has(receipt.field) ? { receiptField: receipt.field } : {}) } : {}),
      elapsedMs: Math.min(2_147_483_647, Math.max(0, Math.round(performance.now() - this.started))) });
    void Promise.resolve().then(() => this.sink?.(`loop-plus-clone-review-${stage}`, fields)).catch(() => undefined);
  }
}

const receiptFields = new Set(["fields", "acceptance", "reason", "evidenceScope", "repairGuidance", "requirementGap", "failedApproach", "verification",
  "eventId", "subtaskId", "attemptId", "parentTaskId", "reviewRunId", "snapshotId", "reviewEventId"]);
for (const version of [2, 3, 4, 5, 6] as const) {
  const baseline = getLoopPlusDefaultAcceptanceCheckNames(version).map(name => name.replace(/ /gu, "-"));
  for (const group of [...baseline, ...LOOP_PLUS_ACCEPTANCE_PLAN_CHECK_KEYS]) {
    receiptFields.add(group);
    for (const { id } of cloneReviewDefinitions(group, version)) receiptFields.add(group + "/" + id);
  }
}

const diagnosticProtocols = ["responses", "responses-sse", "chat-completions", "messages", "synthetic", "review-evidence", "codex-relay", "grok-relay"] as const;
const diagnosticPhases = ["network", "http", "body", "parse", "stream", "validate", "evidence", "relay"] as const;
const diagnosticFields = new Set([
  "$", "fetch", "upstream", "readEvidence", "event", "event.data", "event.response", "event.type",
  "relay.phase", "request", "request.authorization", "request.body", "request.method/path", "request.model",
  "request.reasoning.effort", "request.reasoning_effort", "request.input", "request.input[]", "request.input[role=user]",
  "request.input[role=user].content", "request.input[role=user].content[]", "request.input[role=user].content[].text",
  "request.messages", "review.prompt", "review.response", "response.body", "response.status", "response.error", "response.effort",
  "response.model", "response.service_tier", "response.event", "response.stream", "response.output", "response.output[].type",
  "response.output[type=message]", "response.output[type=message].phase", "response.output[type=message].role",
  "response.output[type=message].status", "response.output[type=message].content", "response.output[type=message].content[].type",
  "response.output[type=message].content[].text",
  "response.output_text", "response.role", "response.stop_reason", "response.content", "response.content[].type",
  "response.content[type=text]", "response.choices", "response.choices[0]", "response.choices[0].finish_reason",
  "response.choices[0].message", "response.choices[0].message.role", "response.choices[0].message.content",
  "response.choices[0].message.refusal", "response.choices[0].message.tool_calls/function_call", "response.review_text", "response.text",
]);
const diagnosticExpectedValues = new Set([
  "2xx", "readable response body", "valid UTF-8", "complete response body", "valid JSON", "stream remains readable",
  "response.completed event", "object with a recognized event type", "response object", "matches configured main-session model",
  "completed", "array", "exactly one assistant message", "exactly one final answer", "commentary followed by final answer", "final answer after progress messages",
  "assistant message with completed status and content array", "JSON object", "array of message objects",
  "reasoning or message", "output_text with text", "matches requested model", "matches requested effort",
  "non-empty text", "matches main-session model", "assistant/end_turn/content array", "end_turn",
  "thinking, redacted_thinking or text", "exactly one choice", "choice object", "stop", "assistant message object",
  "absent", "string", "readable evidence response", "verified reviewer request", "one active request",
  "POST /v1/responses", "active reviewer relay token", "frozen reviewer prompt", "valid JSON object",
  "array of user messages", "matches verified model", "matches verified effort", "message objects", "content objects",
  "at least one user message with content array", "exactly one frozen prompt",
  "frozen prompt and approved host context only", "POST /v1/chat/completions",
  "completed reviewer response", "response.completed", "complete UTF-8 sequence", "matches requested service tier", "review text",
  "provider response", "assistant", "text",
]);
const diagnosticActualValues = new Set([
  "missing", "null", "array", "object", "string", "number", "boolean", "invalid-json", "empty", "invalid-utf8",
  "closed-without-completion", "done-marker", "incomplete", "failed", "unsupported output type", "refusal",
  "unsupported content part", "unsupported content type", "final answer count mismatch", "invalid phase sequence",
  "content_filter", "length", "max_tokens", "body-limit", "utf8-invalid", "present", "read-rejected", "request rejected",
  "already claimed", "read-failed", "truncated-utf8", "limit-exceeded",
  "unreadable", "timeout", "too-large", "parsed", "missing or invalid", "invalid item", "unexpected content",
  "unexpected method or path", "missing or mismatched", "unclassified input failure", "closed", "mismatch",
  "unclassified internal failure", "response.failed", "response.incomplete", "error", "queued", "in_progress", "cancelled",
  "user", "developer", "system", "tool", "tool_use", "pause_turn", "stop_sequence", "other",
]);

function safeDiagnosticExpected(value: string): string {
  return diagnosticExpectedValues.has(value) || /^at most \d+ bytes(?: of valid UTF-8)?$/u.test(value) ? value : "redacted";
}

function safeDiagnosticActual(value: string): string {
  return diagnosticActualValues.has(value) || /^HTTP \d{3}$/u.test(value) || /^\d+ (?:messages|matches|choices)$/u.test(value)
    || /^(?:reasoning|message|function_call|web_search_call|file_search_call|code_interpreter_call|computer_call|output_text|refusal|thinking|redacted_thinking|text|tool_use|server_tool_use|annotations|summary_text|other|type-missing|array|null|object|string|number|boolean):\d+$/u.test(value)
    || /^mismatch \((?:missing|null|array|object|string|number|boolean)\)$/u.test(value)
    || /^role=(?:assistant|missing|null|array|object|string|number|boolean),status=(?:missing|null|array|object|string|number|boolean),content=(?:missing|null|array|object|string|number|boolean)$/u.test(value)
    ? value : "redacted";
}

function sanitizeProviderDiagnostic(value: ProviderResponseDiagnostic): ProviderResponseDiagnostic {
  const safeCount = (candidate: number | undefined) => Number.isSafeInteger(candidate) && candidate! >= 0 && candidate! <= 16_777_216
    ? candidate : undefined;
  const safeTypes = (values: readonly string[] | undefined) => values?.slice(0, 12)
    .map(safeDiagnosticActual).filter(value => value !== "redacted");
  return Object.freeze({
    protocol: diagnosticProtocols.includes(value.protocol) ? value.protocol : "codex-relay",
    phase: diagnosticPhases.includes(value.phase) ? value.phase : "relay",
    field: diagnosticFields.has(value.field) ? value.field : "redacted", expected: safeDiagnosticExpected(value.expected), actual: safeDiagnosticActual(value.actual),
    ...(Number.isInteger(value.status) && value.status! >= 100 && value.status! <= 599 ? { status: value.status } : {}),
    ...(value.contentType === "application/json" || value.contentType === "text/event-stream" || value.contentType === "text/html" || value.contentType === "text/plain" || value.contentType === "other"
      || value.contentType === "missing" ? { contentType: value.contentType } : {}),
    ...(safeCount(value.wireBytes) === undefined ? {} : { wireBytes: safeCount(value.wireBytes) }),
    ...(safeCount(value.bodyBytes) === undefined ? {} : { bodyBytes: safeCount(value.bodyBytes) }),
    ...(safeCount(value.textBytes) === undefined ? {} : { textBytes: safeCount(value.textBytes) }),
    ...(safeCount(value.outputItemCount) === undefined ? {} : { outputItemCount: safeCount(value.outputItemCount) }),
    ...(safeTypes(value.outputItemTypes) ? { outputItemTypes: safeTypes(value.outputItemTypes) } : {}),
    ...(safeCount(value.messageCount) === undefined ? {} : { messageCount: safeCount(value.messageCount) }),
    ...(value.messagePhases ? { messagePhases: {
      commentary: safeCount(value.messagePhases.commentary) ?? 0,
      final_answer: safeCount(value.messagePhases.final_answer) ?? 0,
      unmarked: safeCount(value.messagePhases.unmarked) ?? 0,
      other: safeCount(value.messagePhases.other) ?? 0,
    } } : {}),
    ...(safeCount(value.contentPartCount) === undefined ? {} : { contentPartCount: safeCount(value.contentPartCount) }),
    ...(safeTypes(value.contentPartTypes) ? { contentPartTypes: safeTypes(value.contentPartTypes) } : {}),
    ...(value.evidenceRoot === "workspace" || value.evidenceRoot === "communication" ? { evidenceRoot: value.evidenceRoot } : {}),
    ...(typeof value.modelMatched === "boolean" ? { modelMatched: value.modelMatched } : {}),
    ...(typeof value.serviceTierMatched === "boolean" ? { serviceTierMatched: value.serviceTierMatched } : {}),
    ...(value.finishReason === "tool_calls" || value.finishReason === "function_call" || value.finishReason === "other"
      ? { finishReason: value.finishReason } : {}),
    ...(value.errorType === "Error" || value.errorType === "TypeError" || value.errorType === "SyntaxError" || value.errorType === "RangeError"
      || value.errorType === "AbortError" || value.errorType === "unknown" ? { errorType: value.errorType } : {}),
    ...(isReviewErrorOrigin(value.errorOrigin) ? { errorOrigin: value.errorOrigin } : {}),
    ...(value.networkErrorCode && providerNetworkCodes.includes(value.networkErrorCode) ? { networkErrorCode: value.networkErrorCode } : {}),
    ...(value.errorBodyState === "parsed" || value.errorBodyState === "empty" || value.errorBodyState === "invalid-json"
      || value.errorBodyState === "invalid-utf8" || value.errorBodyState === "too-large" || value.errorBodyState === "unreadable"
      || value.errorBodyState === "timeout" || value.errorBodyState === "missing" ? { errorBodyState: value.errorBodyState } : {}),
    ...(value.providerErrorType && providerErrorTypes.includes(value.providerErrorType) ? { providerErrorType: value.providerErrorType } : {}),
    ...(value.providerErrorCode && providerErrorCodes.includes(value.providerErrorCode) ? { providerErrorCode: value.providerErrorCode } : {}),
    ...(value.providerErrorParam && providerErrorParams.includes(value.providerErrorParam) ? { providerErrorParam: value.providerErrorParam } : {}),
    ...(value.providerMessageHint && providerMessageHints.includes(value.providerMessageHint) ? { providerMessageHint: value.providerMessageHint } : {}),
    ...(typeof value.providerErrorSignature === "string" && /^[a-f0-9]{16}$/u.test(value.providerErrorSignature)
      ? { providerErrorSignature: value.providerErrorSignature } : {}),
    ...(isReviewRequestId(value.clientRequestId) ? { clientRequestId: value.clientRequestId } : {}),
    ...(isReviewRequestId(value.providerRequestId) ? { providerRequestId: value.providerRequestId } : {}),
    ...(value.incompleteReason && incompleteReasons.includes(value.incompleteReason) ? { incompleteReason: value.incompleteReason } : {}),
    ...(safeCount(value.providerCall) === undefined ? {} : { providerCall: safeCount(value.providerCall) }),
  });
}
