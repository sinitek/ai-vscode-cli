import type { EvidenceSlot } from "./loopPlusReviewEvidence";
import { parseCloneReviewReceipts } from "./loopPlusReviewReceipts";
import { buildCloneReviewPrompt } from "./loopPlusReviewPrompt";
import { performance } from "node:perf_hooks";
import { TextDecoder } from "node:util";
import type { CloneReviewDiagnostics, ReviewDiagnosticReason } from "./loopplusclonereviewdiagnostics";
import type { BindingReporter } from "../interactive/codexReviewBindingTrace";
import {
  supportsLoopPlusCloneReview, assignCloneReviewMaterials, CLONE_REVIEW_OUTPUT_MAX_BYTES, CLONE_REVIEW_READY_TIMEOUT_MS,
  CLONE_REVIEW_TIME_MAX_MS, freezeCloneReviewRequest,
  isCloneReviewId, receiptValidationReasons, type ReceiptValidationReason, type CloneReviewEvent, type CloneReviewMaterial, type CloneReviewMaterialVersion, type CloneReviewReceipt,
  type CloneReviewRequest, type CloneReviewRoute, type FrozenCloneReviewRequest,
} from "../loopplusclonereview";

type InconclusiveReason = "timeout" | "cancelled" | "stale" | "duplicate" | "failed" | "invalid-receipt" | "output-limit"
  | "unverified-session" | "material-drift" | "receipt-repair-exhausted" | ReceiptValidationReason;

type ReviewFinding = CloneReviewReceipt & Readonly<{ sessionId?: string; reason?: InconclusiveReason }>;

export type CloneReviewResult =
  | Readonly<{ kind: "unsupported"; cli: CloneReviewRoute["cli"]; reason: "unverified-cli" | "unverified-route" }>
  | Readonly<{ kind: "fallback"; reason: "missing-snapshot" | "invalid-request" | "stale" | "cancelled" | "duplicate" | "capacity" }>
  | Readonly<{ kind: "reviewed"; findings: readonly ReviewFinding[] }>;

export interface VerifiedCloneReviewSession {
  readonly sessionId: string;
  readonly route: CloneReviewRoute;
  readonly confinement: "frozen-input-only/no-writes";
  readonly lifecycle: "fresh-ephemeral";
  readonly approvals: "never";
  finalResponse(prompt: string, signal: AbortSignal, reportCount?: number, slot?: EvidenceSlot): AsyncIterable<Uint8Array>;
  dispose(): void;
}

/** Verify the binding before opening a fork, using the frozen batch's remaining retries. */
export type VerifyForkBinding = (signal: AbortSignal, check: (report: BindingReporter) => Promise<boolean>,
  report?: BindingReporter) => Promise<boolean>;

export interface VerifiedCloneReviewTransport {
  /** Returns only after the isolated reviewer confirms readiness through its provider. */
  openVerifiedSession(route: CloneReviewRoute, signal: AbortSignal,
    reportDiagnostic?: BindingReporter<ReviewDiagnosticReason>, verifyForkBinding?: VerifyForkBinding): Promise<VerifiedCloneReviewSession | undefined>;
}

export type CloneReviewTabRun = Readonly<{
  taskId: string;
  route: CloneReviewRoute;
  sessionId: string;
  events: readonly CloneReviewEvent[];
  stop: () => void;
}>;

export type CloneReviewTab = {
  checkingReceipt: (event: CloneReviewEvent) => void;
  close: (status: "end" | "error" | "stopped") => void;
};

type RunOptions = Readonly<{
  onStartupComplete?: () => void;
  acquireSlot?: (signal: AbortSignal) => Promise<(() => void) | undefined>;
  diagnostics?: CloneReviewDiagnostics;
  onReviewerStarted?: (review: CloneReviewTabRun) => CloneReviewTab | void;
  onSlotFallback?: (eventIds: readonly string[], reason: ReviewDiagnosticReason) => void;
  beforeSend?: (request: FrozenCloneReviewRequest, report: (reason: ReviewDiagnosticReason) => void,
    eventIds: readonly string[]) => Promise<CloneReviewMaterialVersion>;
  isCurrent: (request: FrozenCloneReviewRequest) => boolean;
  transport?: VerifiedCloneReviewTransport;
  timeoutMs?: number;
  startupTimeoutMs?: number;
}>;

type ReviewRun = {
  expiresAt: number;
  duplicate: boolean;
  abort: AbortController;
  sessionIds: Set<string>;
  collisions: Set<string>;
};

type SessionResult = Readonly<{ diagnostic?: ReviewDiagnosticReason; sessionId?: string;
  findings?: readonly ReviewFinding[]; staleEventIds?: readonly string[]; reason?: InconclusiveReason }>;

function inconclusive(request: FrozenCloneReviewRequest, event: CloneReviewEvent, reason: InconclusiveReason): ReviewFinding {
  return Object.freeze({ ...event, parentTaskId: request.parentTaskId, reviewRunId: request.reviewRunId, snapshotId: request.snapshot.id,
    verdict: "inconclusive", checks: Object.freeze([]), reason });
}

function readReviewerFindings(request: FrozenCloneReviewRequest, materials: readonly CloneReviewMaterial[], output: string,
  onInvalid: (reason: ReviewDiagnosticReason) => void): readonly ReviewFinding[] | undefined {
  let decoded: unknown;
  try { decoded = JSON.parse(output); } catch { onInvalid("receipt-json"); return; }
  if (!Array.isArray(decoded)) { onInvalid("receipt-count"); return; }
  if (decoded.length !== materials.length) onInvalid("receipt-count");
  return materials.map(material => {
    const event = material.event;
    const matches = decoded.filter(row => row?.eventId === event.eventId && row.subtaskId === event.subtaskId
      && row.attemptId === event.attemptId && row.parentTaskId === request.parentTaskId
      && row.reviewRunId === request.reviewRunId && row.snapshotId === request.snapshot.id);
    if (matches.length > 1) return inconclusive(request, event, "duplicate");
    if (!matches.length) {
      if (decoded.length === materials.length) onInvalid("receipt-identity");
      return inconclusive(request, event, "invalid-receipt");
    }
    const [row] = matches;
    if (row.verdict === "inconclusive" && (row.reason === "receipt-repair-exhausted" || receiptValidationReasons.includes(row.reason))) {
      return inconclusive(request, event, row.reason);
    }
    return parseCloneReviewReceipts(request, [material], JSON.stringify([row]), undefined, onInvalid)?.[0]
      ?? inconclusive(request, event, "invalid-receipt");
  });
}

const RUN_RECORD_LIMIT = 256;

function isBoundSession(session: VerifiedCloneReviewSession, route: CloneReviewRoute): boolean {
  return isCloneReviewId(session.sessionId) && session.sessionId !== route.mainSessionId
    && session.confinement === "frozen-input-only/no-writes" && session.lifecycle === "fresh-ephemeral"
    && session.approvals === "never" && session.route.cli === route.cli && session.route.configId === route.configId
    && session.route.model === route.model && session.route.thinking === route.thinking
    && session.route.mainSessionId === route.mainSessionId;
}

export class LoopPlusCloneReviewRunner {
  private readonly runs = new Map<string, ReviewRun>();
  private readonly openReviewSession?: VerifiedCloneReviewTransport["openVerifiedSession"];
  private readonly isCurrent: RunOptions["isCurrent"];

  public constructor(private readonly options: RunOptions) {
    this.openReviewSession = options.transport?.openVerifiedSession.bind(options.transport);
    this.isCurrent = options.isCurrent;
  }

  public async run(input: CloneReviewRequest): Promise<CloneReviewResult> {
    if (!supportsLoopPlusCloneReview(input.route.cli)) {
      return { kind: "unsupported", cli: input.route.cli, reason: "unverified-cli" };
    }
    if (!input.snapshot) {
      return { kind: "fallback", reason: "missing-snapshot" };
    }
    const request = freezeCloneReviewRequest(input);
    if (!request) {
      return { kind: "fallback", reason: "invalid-request" };
    }
    if (request.signal.aborted) {
      return { kind: "fallback", reason: "cancelled" };
    }
    if ((request.expiresAt ?? Infinity) <= Date.now() || !this.current(request)) {
      return { kind: "fallback", reason: "stale" };
    }
    const key = JSON.stringify([request.parentTaskId, request.reviewRunId]);
    const previous = this.runs.get(key);
    if (previous) {
      previous.duplicate = true;
      previous.abort.abort();
      return { kind: "fallback", reason: "duplicate" };
    }
    if (!this.openReviewSession) {
      return { kind: "unsupported", cli: request.route.cli, reason: "unverified-route" };
    }
    for (const [id, run] of this.runs) {
      if (run.expiresAt <= Date.now()) {
        run.abort.abort();
        this.runs.delete(id);
      }
    }
    if (this.runs.size >= RUN_RECORD_LIMIT) {
      return { kind: "fallback", reason: "capacity" };
    }
    const run: ReviewRun = {
      expiresAt: request.expiresAt ?? Infinity, abort: new AbortController(), duplicate: false,
      sessionIds: new Set(), collisions: new Set(),
    };
    this.runs.set(key, run);
    const remaining = (request.expiresAt ?? Infinity) - Date.now();
    const timer = Number.isFinite(remaining) ? setTimeout(() => run.abort.abort("clone-review-deadline"), remaining) : undefined;
    const cancel = () => run.abort.abort();
    request.signal.addEventListener("abort", cancel, { once: true });
    try {
      const assignments = assignCloneReviewMaterials(request.snapshot.materials);
      let pendingStartup = assignments.length;
      const outcomes = await Promise.all(assignments.map(async (materials, index) => {
        let startedOrFinished = false;
        const settleStartup = () => {
          if (startedOrFinished) return;
          startedOrFinished = true;
          if (--pendingStartup === 0) this.options.onStartupComplete?.();
        };
        try {
          return await this.reviewSession(request, run, materials, index + 1, settleStartup);
        } finally {
          settleStartup();
        }
      }));
      const batchReason = this.batchReason(request, run) ?? (run.abort.signal.aborted ? "timeout" : undefined);
      for (const [index, outcome] of outcomes.entries()) {
        const reason = batchReason ?? (outcome.sessionId && run.collisions.has(outcome.sessionId) ? "duplicate" : outcome.reason);
        const diagnostic = (!batchReason && outcome.diagnostic) || (reason === "unverified-session" ? "startup-failed" : reason);
        const eventIds = assignments[index].map(item => item.event.eventId);
        const stale = batchReason ? undefined : outcome.staleEventIds;
        if (stale?.length) {
          this.options.onSlotFallback?.(stale, "material-drift");
          this.options.diagnostics?.record("receipt", "material-drift", request.events.length, index + 1, stale.length);
        }
        const remaining = eventIds.filter(id => !stale?.includes(id));
        if (!remaining.length) continue;
        if (reason && diagnostic) {
          this.options.onSlotFallback?.(remaining, diagnostic);
          this.options.diagnostics?.record("receipt", diagnostic, request.events.length, index + 1, remaining.length);
          continue;
        }
        const findings = outcome.findings ?? [];
        const causes = new Map<ReviewDiagnosticReason, string[]>();
        for (const { eventId, reason: rejected } of findings) {
          if (!rejected) continue;
          const cause = rejected === "unverified-session" ? "startup-failed" : rejected;
          const ids = causes.get(cause) ?? [];
          ids.push(eventId);
          causes.set(cause, ids);
        }
        for (const [cause, ids] of causes) {
          this.options.onSlotFallback?.(ids, cause);
          this.options.diagnostics?.record("receipt", cause, request.events.length, index + 1, ids.length);
        }
        const verified = findings.filter(finding => !finding.reason).length;
        if (verified) this.options.diagnostics?.record("receipt", "verified", request.events.length, index + 1, verified);
      }
      if (batchReason === "stale") return { kind: "fallback", reason: batchReason };
      if (!batchReason && outcomes.every(({ reason }) => reason === "unverified-session")) {
        return { kind: "unsupported", cli: request.route.cli, reason: "unverified-route" };
      }
      const findings = assignments.flatMap((materials, index) => {
        const { sessionId, findings: outcomeFindings, reason } = outcomes[index];
        const rejection = batchReason ?? (sessionId && run.collisions.has(sessionId) ? "duplicate" : reason);
        return materials.map(({ event }) => {
          if (!batchReason && outcomes[index].staleEventIds?.includes(event.eventId)) return inconclusive(request, event, "material-drift");
          const finding = outcomeFindings?.find(item => item.eventId === event.eventId);
          if (!rejection && finding) return Object.freeze({ ...finding, sessionId });
          return inconclusive(request, event, rejection ?? "invalid-receipt");
        });
      });
      return { kind: "reviewed", findings: Object.freeze(findings) };
    } finally {
      // Retain completed IDs briefly for replay detection, even for an untimed active batch.
      if (request.expiresAt === null) run.expiresAt = Date.now() + CLONE_REVIEW_TIME_MAX_MS;
      clearTimeout(timer);
      request.signal.removeEventListener("abort", cancel);
    }
  }

  private current(request: FrozenCloneReviewRequest): boolean {
    try {
      return this.isCurrent(request) === true;
    } catch {
      return false;
    }
  }

  private batchReason(request: FrozenCloneReviewRequest, run: ReviewRun): InconclusiveReason | undefined {
    if (request.signal.aborted) { return request.signal.reason === "clone-review-deadline" ? "timeout" : "cancelled"; }
    if (run.duplicate) { return "duplicate"; }
    if (run.abort.signal.reason === "stale") return "stale";
    if ((request.expiresAt ?? Infinity) <= Date.now()) { return "timeout"; }
    if (!this.current(request)) {
      run.abort.abort("stale");
      return "stale";
    }
    return undefined;
  }

  private claimSession(run: ReviewRun, sessionId: string): boolean {
    for (const other of this.runs.values()) {
      if (other.sessionIds.has(sessionId)) {
        other.collisions.add(sessionId);
        run.collisions.add(sessionId);
        return false;
      }
    }
    run.sessionIds.add(sessionId);
    return true;
  }

  private reviewSession(
    request: FrozenCloneReviewRequest, run: ReviewRun, materials: readonly CloneReviewMaterial[], slot: number,
    settleStartup: () => void,
  ): Promise<SessionResult> {
    if (!this.options.acquireSlot) return this.runReviewSession(request, run, materials, slot, settleStartup);
    return this.options.acquireSlot(run.abort.signal).then(async (release): Promise<SessionResult> => {
      if (!release) return { reason: "cancelled" };
      try {
        return await this.runReviewSession(request, run, materials, slot, settleStartup);
      } finally {
        release();
      }
    });
  }

  private runReviewSession(
    request: FrozenCloneReviewRequest, run: ReviewRun, materials: readonly CloneReviewMaterial[], slot: number,
    settleStartup: () => void,
  ): Promise<SessionResult> {
    const sessionAbort = new AbortController();
    const signal = sessionAbort.signal;
    const abortFromRun = () => sessionAbort.abort(run.abort.signal.reason);
    run.abort.signal.addEventListener("abort", abortFromRun, { once: true });
    if (run.abort.signal.aborted) abortFromRun();
    return new Promise((resolve) => {
      let settled = false;
      let transportFailure: ReviewDiagnosticReason | undefined;
      let staleEventIds: readonly string[] | undefined;
      let session: VerifiedCloneReviewSession | undefined;
      let tab: CloneReviewTab | void;
      let startupTimer: NodeJS.Timeout | undefined;
      let reviewTimer: NodeJS.Timeout | undefined;
      let deadline = Infinity;
      const reviewTimeoutMs = Number.isFinite(this.options.timeoutMs) && this.options.timeoutMs! > 0
        ? Math.min(this.options.timeoutMs!, CLONE_REVIEW_TIME_MAX_MS) : CLONE_REVIEW_TIME_MAX_MS;
      const startupTimeoutMs = Number.isFinite(this.options.startupTimeoutMs) && this.options.startupTimeoutMs! > 0
        ? Math.min(this.options.startupTimeoutMs!, CLONE_REVIEW_READY_TIMEOUT_MS) : CLONE_REVIEW_READY_TIMEOUT_MS;
      const localTimeout = () => sessionAbort.signal.reason === "clone-review-ready-timeout"
        || sessionAbort.signal.reason === "clone-review-review-timeout";
      const stop = (): boolean => {
        const active = session;
        session = undefined;
        try {
          active?.dispose();
          return true;
        } catch {
          return false;
        }
      };
      const finish = (result: SessionResult) => {
        if (settled) { return; }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        run.abort.signal.removeEventListener("abort", abortFromRun);
        clearTimeout(startupTimer);
        clearTimeout(reviewTimer);
        const outcome = stop() ? { ...result, staleEventIds, diagnostic: result.reason ? transportFailure : undefined } : { reason: "failed" as const };
        resolve(outcome);
        tab?.close(outcome.reason === "cancelled" ? "stopped" : outcome.reason ? "error" : "end");
      };
      const onAbort = () => finish({ reason: this.batchReason(request, run) ?? (localTimeout() ? "timeout" : "cancelled") });
      const cannotContinue = () => this.batchReason(request, run) ?? (signal.aborted || performance.now() >= deadline ? "timeout" : undefined);
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      startupTimer = setTimeout(() => sessionAbort.abort("clone-review-ready-timeout"), startupTimeoutMs);
      void (async () => {
        try {
          const admission = cannotContinue();
          if (admission) { return finish({ reason: admission }); }
          this.options.diagnostics?.record("start", "opening", request.events.length, slot);
          try {
            session = await this.openReviewSession!(request.route, signal,
              (reason, timing, providerDiagnostic) => {
                if (reason !== "binding-refreshed" && reason !== "compaction-finished") transportFailure ??= reason;
                this.options.diagnostics?.record("transport", reason, request.events.length, slot, materials.length,
                  timing && { ...timing, phase: "fork" }, providerDiagnostic);
                if (reason === "stale" && !settled) run.abort.abort("stale");
              });
          } catch {
            return finish({ reason: cannotContinue() ?? "unverified-session" });
          }
          if (settled) { stop(); return; }
          const afterOpen = cannotContinue();
          if (afterOpen) { return finish({ reason: afterOpen }); }
          if (!session || !isBoundSession(session, request.route)) { return finish({ reason: "unverified-session" }); }
          const sessionId = session.sessionId;
          if (!this.claimSession(run, sessionId)) { return finish({ sessionId, reason: "duplicate" }); }
          clearTimeout(startupTimer);
          startupTimer = undefined;
          deadline = performance.now() + reviewTimeoutMs;
          reviewTimer = setTimeout(() => sessionAbort.abort("clone-review-review-timeout"), reviewTimeoutMs);
          if (this.options.beforeSend) {
            const approved = await this.options.beforeSend(request, reason => {
              transportFailure ??= reason;
              this.options.diagnostics?.record("freeze", reason, request.events.length, slot, materials.length);
            }, materials.map(item => item.event.eventId));
            const invalid = cannotContinue();
            if (settled) return;
            if (invalid) return finish({ sessionId, reason: invalid });
            if (!approved) {
              run.abort.abort("stale");
              return;
            }
            if (approved !== true) {
              staleEventIds = approved.staleEventIds;
              materials = materials.filter(item => !approved.staleEventIds.includes(item.event.eventId));
              if (!materials.length) return finish({ sessionId, reason: "material-drift" });
            }
          }
          const chunks: Buffer[] = [];
          let length = 0;
          const events = materials.map(item => item.event);
          const initialPrompt = buildCloneReviewPrompt(request, materials);
          const response = session.finalResponse(initialPrompt, signal, materials.filter(item => item.reportPolicyVersion).length,
            { request, eventIds: events.map(event => event.eventId), current: () => !settled && !cannotContinue(),
              onEvidenceRequested: eventId => this.options.diagnostics?.record("transport", "reviewer-read-requested",
                request.events.length, slot, materials.length, undefined, { eventId }),
              onCheckingReceipt: event => { if (!settled) tab?.checkingReceipt(event); },
              onReceiptDiagnostic: (eventId, reason, repairAttempt, issue) => {
                this.options.diagnostics?.record("receipt", reason, request.events.length, slot, 1, undefined,
                  { eventId, repairAttempt, field: issue?.field, fieldProblem: issue?.fieldProblem, evidenceGaps: issue?.evidenceGaps, format: issue?.format });
              } });
          this.options.diagnostics?.record("start", "reviewer-started", request.events.length, slot, materials.length);
          tab = this.options.onReviewerStarted?.({ taskId: request.parentTaskId, route: request.route, sessionId, events,
            stop: () => finish({ sessionId, reason: "cancelled" }) });
          if (settled) { tab?.close("stopped"); return; }
          settleStartup();
          for await (const chunk of response) {
            if (settled) {
              this.options.diagnostics?.record("late", "late", request.events.length, slot);
              return;
            }
            const invalid = cannotContinue();
            if (invalid) {
              if (invalid === "timeout" || invalid === "cancelled") this.options.diagnostics?.record("late", "late", request.events.length, slot);
              finish({ sessionId, reason: invalid });
              return;
            }
            if (!(chunk instanceof Uint8Array)) { finish({ sessionId, reason: "invalid-receipt" }); return; }
            length += chunk.byteLength;
            if (length > CLONE_REVIEW_OUTPUT_MAX_BYTES * materials.length) { finish({ sessionId, reason: "output-limit" }); return; }
            if (chunk.byteLength) { chunks.push(Buffer.from(chunk)); }
          }
          const invalid = cannotContinue();
          if (invalid) { return finish({ sessionId, reason: invalid }); }
          try {
            const output = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length));
            const findings = readReviewerFindings(request, materials, output,
              reason => this.options.diagnostics?.record("receipt", reason, request.events.length, slot, 1));
            return finish(findings ? { sessionId, findings } : { sessionId, reason: "invalid-receipt" });
          } catch {
            return finish({ sessionId, reason: "invalid-receipt" });
          }
        } catch {
          return finish({ reason: cannotContinue() ?? "failed" });
        }
      })();
    });
  }
}
