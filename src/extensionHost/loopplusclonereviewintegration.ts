import { isDeepStrictEqual } from "node:util";
import type { BindingReporter } from "../interactive/codexReviewBindingTrace";
import type { CloneReviewDiagnostics, ReviewDiagnosticReason, ReviewDiagnosticSink } from "./loopplusclonereviewdiagnostics";
import {
  CLONE_REVIEW_EVENT_MAX, supportsLoopPlusCloneReview, freezeCloneReviewRequest, isCloneReviewId, type CloneReviewBindingDiagnosticReason,
  type CloneReviewReceipt, type CloneReviewRequest,
  type CloneReviewRoute, type FrozenCloneReviewRequest,
} from "../loopplusclonereview";
import { LoopPlusCloneReviewRunner, type VerifiedCloneReviewTransport } from "./loopplusclonereviewrunner";
import type { CloneReviewOwner, LoopPlusOrchestrationCloneReview } from "./loopPlusOrchestration";

export type LoopPlusCloneReviewGate = Readonly<{
  enabled: boolean;
  unavailable?: "unverified-cli" | "unverified-route";
  currentRoute?: CloneReviewRoute;
  verified?: Readonly<{ route: CloneReviewRoute; confinement: "frozen-input-only/no-writes" }>;
}>;

export type LoopPlusReviewBatchPlan =
  | Readonly<{ kind: "main"; maxItems: number }>
  | Readonly<{ kind: "clone"; maxItems: typeof CLONE_REVIEW_EVENT_MAX; route: CloneReviewRoute }>;

export type LoopPlusFrozenCloneReviewBatch = Pick<CloneReviewRequest, "parentTaskId" | "reviewRunId" | "events" | "acceptancePolicyVersion">;

type FrozenBatchReview<TBatch> = Readonly<{
  batch: TBatch;
  plan?: LoopPlusReviewBatchPlan;
  snapshot?: FrozenCloneReviewRequest["snapshot"];
  expiresAt: CloneReviewRequest["expiresAt"];
  signal: AbortSignal;
}>;

export type LoopPlusCloneReviewBatchResult<TBatch> =
  | Readonly<{ kind: "main"; batch: TBatch }>
  | Readonly<{ kind: "evidence"; batch: TBatch; evidence: readonly CloneReviewReceipt[] }>;

type ReportReason = (reason: ReviewDiagnosticReason) => void;

type IntegrationOptions = Readonly<{
  acquireSlot?: ConstructorParameters<typeof LoopPlusCloneReviewRunner>[0]["acquireSlot"];
  diagnostics?: CloneReviewDiagnostics;
  onFallback?: (reason: ReviewDiagnosticReason) => void;
  onReviewerStarted?: ConstructorParameters<typeof LoopPlusCloneReviewRunner>[0]["onReviewerStarted"];
  onStartupComplete?: () => void;
  onSlotFallback?: (eventIds: readonly string[], reason: ReviewDiagnosticReason) => void;
  beforeSend?: NonNullable<ConstructorParameters<typeof LoopPlusCloneReviewRunner>[0]["beforeSend"]>;
  readGate: (report?: ReportReason) => LoopPlusCloneReviewGate;
  isCurrent: (request: FrozenCloneReviewRequest) => boolean;
  mainBatchMaxItems: number;
  transport?: VerifiedCloneReviewTransport;
  timeoutMs?: number;
}>;

function sameRoute(left: CloneReviewRoute, right: CloneReviewRoute): boolean {
  return left.cli === right.cli && left.configId === right.configId && left.model === right.model
    && left.thinking === right.thinking && left.mainSessionId === right.mainSessionId;
}

export type LoopPlusEffectiveCloneReview = Readonly<{
  taskId: string;
  currentRoute: CloneReviewRoute;
  verified: NonNullable<LoopPlusCloneReviewGate["verified"]>;
  transport: VerifiedCloneReviewTransport;
  observeVersion?: NonNullable<LoopPlusOrchestrationCloneReview["observeVersion"]>;
  readApprovedMaterial?: (request: Omit<CloneReviewRequest, "snapshot">, owner: CloneReviewOwner, report?: ReportReason) => Readonly<{
    parentTaskId: string;
    route: CloneReviewRoute;
    snapshot: FrozenCloneReviewRequest["snapshot"];
  }> | undefined;
}>;

export type LoopPlusCloneReviewRuntimeInputs = Readonly<{
  openReviewerTab?: LoopPlusOrchestrationCloneReview["openReviewerTab"];
  observeVersion?: boolean;
  diagnosticSink?: ReviewDiagnosticSink;
  awaitRouteVerification?: LoopPlusOrchestrationCloneReview["awaitRouteVerification"];
  needsRecoveryBinding?: LoopPlusOrchestrationCloneReview["needsRecoveryBinding"];
  readEnabled: () => boolean;
  readEffective: (owner: CloneReviewOwner, report?: ReportReason) => LoopPlusEffectiveCloneReview | undefined;
  refreshRoute?: LoopPlusOrchestrationCloneReview["refreshRoute"];
}>;

export function bindLoopPlusCloneReviewRuntime(inputs: LoopPlusCloneReviewRuntimeInputs): LoopPlusOrchestrationCloneReview {
  function effective(owner: CloneReviewOwner, report?: ReportReason) {
    const evidence = inputs.readEffective(owner, report);
    if (evidence?.taskId === owner.taskId && evidence.currentRoute.cli === owner.target.cli
      && evidence.verified.confinement === "frozen-input-only/no-writes"
      && sameRoute(evidence.currentRoute, evidence.verified.route)) return evidence;
    return undefined;
  }

  function current(owner: CloneReviewOwner, report?: ReportReason) {
    try {
      if ((!owner.reviewEnabledAtTrigger && inputs.readEnabled() !== true) || !supportsLoopPlusCloneReview(owner.target.cli)) return undefined;
      return effective(owner, report);
    } catch {
      return undefined;
    }
  }

  function bound(owner: CloneReviewOwner, route: CloneReviewRoute, signal: AbortSignal, report?: ReportReason) {
    const evidence = !signal.aborted && current(owner, report);
    return evidence && sameRoute(evidence.currentRoute, route) ? evidence : undefined;
  }

  const readFrozenSnapshot: LoopPlusOrchestrationCloneReview["readFrozenSnapshot"] = (request, owner, report) => {
    const reject = (reason: ReviewDiagnosticReason) => { report?.(reason); return undefined; };
    if (request.signal.aborted) return reject("cancelled");
    if (request.parentTaskId !== owner.taskId) return reject("identity-mismatch");
    if (Date.now() >= (request.expiresAt ?? Infinity)) return reject("timeout");
    try {
      let detail: ReviewDiagnosticReason | undefined;
      const capture = (reason: ReviewDiagnosticReason) => { detail ??= reason; };
      const active = bound(owner, request.route, request.signal, capture);
      if (!active) return reject(detail ?? "unverified-route");
      const approval = active.readApprovedMaterial?.(request, owner, capture);
      if (!approval) return reject(detail ?? "material-missing");
      if (approval.parentTaskId !== request.parentTaskId || !sameRoute(approval.route, request.route)) return reject("identity-mismatch");
      const frozen = freezeCloneReviewRequest({ ...request, snapshot: approval.snapshot });
      if (!frozen || frozen.snapshot.materials.some(({ evidence }) => evidence.some(({ kind }) => kind === "source"))) return reject("invalid-request");
      if (Date.now() >= (request.expiresAt ?? Infinity)) return reject("timeout");
      if (!bound(owner, request.route, request.signal, capture)) return reject(detail ?? "route-changed");
      return frozen.snapshot;
    } catch {
      return reject("material-read-failed");
    }
  };

  return {
    openReviewerTab: inputs.openReviewerTab,
    observeVersion: inputs.observeVersion ? async (request, owner, reportDiagnostic, eventIds) => {
      const evidence = bound(owner, request.route, request.signal, reportDiagnostic);
      const version = evidence && await evidence.observeVersion?.(request, owner, reportDiagnostic, eventIds);
      return version && bound(owner, request.route, request.signal, reportDiagnostic) ? version : false;
    } : undefined,
    awaitRouteVerification: inputs.awaitRouteVerification,
    refreshRoute: async (owner: CloneReviewOwner, reportDiagnostic, signal, onVerified) => {
      try {
        return (owner.reviewEnabledAtTrigger || inputs.readEnabled() === true) && supportsLoopPlusCloneReview(owner.target.cli)
          && (!inputs.refreshRoute || await inputs.refreshRoute(owner, reportDiagnostic, signal, onVerified) === true);
      } catch {
        return false;
      }
    },
    needsRecoveryBinding: inputs.needsRecoveryBinding,
    diagnosticSink: inputs.diagnosticSink,
    readGate(owner, report) {
      try {
        if (!owner.reviewEnabledAtTrigger && inputs.readEnabled() !== true) return { enabled: false };
        if (!supportsLoopPlusCloneReview(owner.target.cli)) return { enabled: true, unavailable: "unverified-cli" };
        const evidence = effective(owner, report);
        if (evidence) return { enabled: true, currentRoute: evidence.currentRoute, verified: evidence.verified };
      } catch {}
      return { enabled: true, unavailable: "unverified-route" };
    },
    transport: {
      async openVerifiedSession(route, signal, owner, reportDiagnostic, verifyForkBinding) {
        if (!owner.reviewEnabledAtTrigger && inputs.readEnabled() !== true) { reportDiagnostic?.("disabled"); return undefined; }
        if (!supportsLoopPlusCloneReview(owner.target.cli)) { reportDiagnostic?.("unverified-cli"); return undefined; }
        if (signal.aborted) return undefined;
        // The Codex transport verifies the live main binding immediately before each native fork.
        if (!inputs.refreshRoute) { reportDiagnostic?.("route-refresh-failed"); return undefined; }
        if (owner.target.cli !== "codex") {
          const refresh = inputs.refreshRoute;
          const check = (report?: BindingReporter) => refresh(owner, report, signal);
          if (!(verifyForkBinding ? await verifyForkBinding(signal, check, reportDiagnostic) : await check(reportDiagnostic))) {
            reportDiagnostic?.("route-refresh-failed");
            return undefined;
          }
        }
        if (signal.aborted) return undefined;
        const evidence = bound(owner, route, signal, reportDiagnostic);
        if (!evidence) { reportDiagnostic?.("unverified-route"); return undefined; }
        const session = await evidence.transport.openVerifiedSession(route, signal, reportDiagnostic, verifyForkBinding);
        if (!bound(owner, route, signal, reportDiagnostic)) {
          reportDiagnostic?.("stale");
          session?.dispose();
          return undefined;
        }
        return session;
      },
    },
    readFrozenSnapshot,
    isCurrent: ({ snapshot, ...request }, owner, reportDiagnostic) => {
      const currentSnapshot = readFrozenSnapshot(request, owner, reportDiagnostic);
      if (isDeepStrictEqual(snapshot, currentSnapshot)) return true;
      if (currentSnapshot) reportDiagnostic?.("material-drift");
      return false;
    },
  };
}

export class LoopPlusCloneReviewIntegration {
  private readonly runner: LoopPlusCloneReviewRunner;

  public constructor(private readonly options: IntegrationOptions) {
    this.runner = new LoopPlusCloneReviewRunner({
      transport: options.transport, diagnostics: options.diagnostics, timeoutMs: options.timeoutMs, isCurrent: (request) => this.isCurrent(request),
      onReviewerStarted: options.onReviewerStarted, onSlotFallback: options.onSlotFallback, beforeSend: options.beforeSend,
      acquireSlot: options.acquireSlot, onStartupComplete: options.onStartupComplete,
    });
  }

  public planNewBatch(onDenied?: (reason: ReviewDiagnosticReason) => void): LoopPlusReviewBatchPlan {
    const route = this.verifiedRoute(onDenied);
    return route
      ? Object.freeze({ kind: "clone", maxItems: CLONE_REVIEW_EVENT_MAX, route: Object.freeze({ ...route }) })
      : Object.freeze({ kind: "main", maxItems: this.options.mainBatchMaxItems });
  }

  public async reviewFrozenBatch<TBatch extends LoopPlusFrozenCloneReviewBatch>(
    { batch, plan, snapshot, expiresAt, signal }: FrozenBatchReview<TBatch>,
  ): Promise<LoopPlusCloneReviewBatchResult<TBatch>> {
    const fallback = (reason: ReviewDiagnosticReason) => {
      this.options.onFallback?.(reason);
      return { kind: "main", batch } as const;
    };
    if (plan?.kind !== "clone" || batch.events.length > CLONE_REVIEW_EVENT_MAX) return fallback("invalid-request");
    if (!snapshot) return fallback("missing-snapshot");

    const request = {
      parentTaskId: batch.parentTaskId, reviewRunId: batch.reviewRunId, events: batch.events,
      ...(batch.acceptancePolicyVersion === undefined ? {} : { acceptancePolicyVersion: batch.acceptancePolicyVersion }),
      route: plan.route, snapshot, expiresAt, signal,
    } satisfies FrozenCloneReviewRequest;
    try {
      const result = await this.runner.run(request);
      if (result.kind !== "reviewed") {
        return fallback(result.reason === "unverified-route" && this.options.transport ? "startup-failed" : result.reason);
      }
      if (!this.isCurrent(request)) return fallback("stale");
      if (result.findings.length !== batch.events.length) return fallback("invalid-receipt");

      const evidence: CloneReviewReceipt[] = [];
      let firstRejection: ReviewDiagnosticReason | undefined;
      for (const [index, finding] of result.findings.entries()) {
        const { sessionId, reason, ...receipt } = finding;
        const event = batch.events[index];
        if (receipt.eventId !== event.eventId || receipt.subtaskId !== event.subtaskId || receipt.attemptId !== event.attemptId
          || receipt.parentTaskId !== request.parentTaskId || receipt.reviewRunId !== request.reviewRunId
          || receipt.snapshotId !== snapshot.id) return fallback("invalid-receipt");
        if (reason) {
          firstRejection ??= reason === "unverified-session" ? "startup-failed" : reason;
          continue;
        }
        if (!sessionId) return fallback("invalid-receipt");
        evidence.push(Object.freeze(receipt));
      }
      if (!evidence.length) return fallback(firstRejection ?? "invalid-receipt");
      return { kind: "evidence", batch, evidence: Object.freeze(evidence) };
    } catch {
      return fallback("failed");
    }
  }

  private verifiedRoute(onDenied?: (reason: ReviewDiagnosticReason) => void): CloneReviewRoute | undefined {
    try {
      let cause: ReviewDiagnosticReason | undefined;
      const { enabled, currentRoute, verified, unavailable } = this.options.readGate(code => { cause ??= code; });
      if (enabled === true && this.options.transport && currentRoute && supportsLoopPlusCloneReview(currentRoute.cli)
        && isCloneReviewId(currentRoute.model) && isCloneReviewId(currentRoute.mainSessionId)
        && isCloneReviewId(currentRoute.configId)
        && verified?.confinement === "frozen-input-only/no-writes" && sameRoute(currentRoute, verified.route)) {
        return currentRoute;
      }
      onDenied?.(!enabled ? "disabled" : unavailable === "unverified-cli" || (currentRoute && !supportsLoopPlusCloneReview(currentRoute.cli))
        ? "unverified-cli" : cause ?? "unverified-route");
    } catch {
      onDenied?.("unverified-route");
      return undefined;
    }
    return undefined;
  }

  private isCurrent(request: FrozenCloneReviewRequest): boolean {
    const route = this.verifiedRoute(this.options.onFallback);
    if (!route) return false;
    if (!sameRoute(route, request.route)) {
      this.options.onFallback?.("route-changed");
      return false;
    }
    return this.options.isCurrent(request) === true
      && !request.signal.aborted && (request.expiresAt ?? Infinity) > Date.now();
  }
}
