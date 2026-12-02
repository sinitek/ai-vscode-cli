import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CloneReviewDiagnostics, ReviewDiagnosticReason, ReviewDiagnosticSink } from "./loopplusclonereviewdiagnostics";
import {
  CLONE_REVIEW_EVENT_MAX, freezeCloneReviewRequest, isCloneReviewId, type CloneReviewBindingDiagnosticReason,
  type CloneReviewReceipt, type CloneReviewRequest,
  type CloneReviewRoute, type FrozenCloneReviewRequest,
} from "../loopplusclonereview";
import { LoopPlusCloneReviewRunner, type VerifiedCodexReviewTransport } from "./loopplusclonereviewrunner";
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

export type LoopPlusFrozenCloneReviewBatch = Pick<CloneReviewRequest, "parentTaskId" | "reviewRunId" | "events">;

type FrozenBatchReview<TBatch> = Readonly<{
  batch: TBatch;
  plan?: LoopPlusReviewBatchPlan;
  snapshot?: FrozenCloneReviewRequest["snapshot"];
  expiresAt: number;
  signal: AbortSignal;
}>;

export type LoopPlusCloneReviewBatchResult<TBatch> =
  | Readonly<{ kind: "main"; batch: TBatch }>
  | Readonly<{ kind: "evidence"; batch: TBatch; evidence: readonly CloneReviewReceipt[] }>;

type IntegrationOptions = Readonly<{
  diagnostics?: CloneReviewDiagnostics;
  onFallback?: (reason: ReviewDiagnosticReason) => void;
  onReviewerStarted?: () => void;
  beforeSend?: NonNullable<ConstructorParameters<typeof LoopPlusCloneReviewRunner>[0]["beforeSend"]>;
  readGate: () => LoopPlusCloneReviewGate;
  isCurrent: (request: FrozenCloneReviewRequest) => boolean;
  mainBatchMaxItems: number;
  codex?: VerifiedCodexReviewTransport;
  timeoutMs?: number;
}>;

function sameRoute(left: CloneReviewRoute, right: CloneReviewRoute): boolean {
  return left.cli === right.cli && left.configDigest === right.configDigest && left.model === right.model
    && left.thinking === right.thinking && left.mainSessionId === right.mainSessionId;
}

export type LoopPlusEffectiveCloneReview = Readonly<{
  taskId: string;
  currentRoute: CloneReviewRoute;
  verified: NonNullable<LoopPlusCloneReviewGate["verified"]>;
  codex: VerifiedCodexReviewTransport;
  observeVersion?: NonNullable<LoopPlusOrchestrationCloneReview["observeVersion"]>;
  readApprovedMaterial?: (request: Omit<CloneReviewRequest, "snapshot">, owner: CloneReviewOwner) => Readonly<{
    parentTaskId: string;
    route: CloneReviewRoute;
    codeStateDigest: string;
    snapshot: FrozenCloneReviewRequest["snapshot"];
  }> | undefined;
}>;

export type LoopPlusCloneReviewRuntimeInputs = Readonly<{
  observeVersion?: boolean;
  diagnosticSink?: ReviewDiagnosticSink;
  awaitRouteVerification?: LoopPlusOrchestrationCloneReview["awaitRouteVerification"];
  needsRecoveryBinding?: LoopPlusOrchestrationCloneReview["needsRecoveryBinding"];
  readEnabled: () => boolean;
  readEffective: (owner: CloneReviewOwner) => LoopPlusEffectiveCloneReview | undefined;
  refreshRoute?: LoopPlusOrchestrationCloneReview["refreshRoute"];
}>;

export function supportsLoopPlusCloneReview(cli: CloneReviewOwner["target"]["cli"]): boolean {
  return cli === "codex";
}

export function bindLoopPlusCloneReviewRuntime(inputs: LoopPlusCloneReviewRuntimeInputs): LoopPlusOrchestrationCloneReview {
  function effective(owner: CloneReviewOwner) {
    const evidence = inputs.readEffective(owner);
    if (evidence?.taskId === owner.taskId && evidence.currentRoute.cli === owner.target.cli
      && evidence.verified.confinement === "frozen-input-only/no-writes"
      && sameRoute(evidence.currentRoute, evidence.verified.route)) return evidence;
    return undefined;
  }

  function current(owner: CloneReviewOwner) {
    try {
      if (inputs.readEnabled() !== true || !supportsLoopPlusCloneReview(owner.target.cli)) return undefined;
      return effective(owner);
    } catch {
      return undefined;
    }
  }

  function bound(owner: CloneReviewOwner, route: CloneReviewRoute, signal: AbortSignal) {
    const evidence = !signal.aborted && current(owner);
    return evidence && sameRoute(evidence.currentRoute, route) ? evidence : undefined;
  }

  const readFrozenSnapshot: LoopPlusOrchestrationCloneReview["readFrozenSnapshot"] = (request, owner) => {
    if (request.parentTaskId !== owner.taskId || Date.now() >= request.expiresAt) return undefined;
    try {
      const approval = bound(owner, request.route, request.signal)?.readApprovedMaterial?.(request, owner);
      if (!approval || approval.parentTaskId !== request.parentTaskId || !sameRoute(approval.route, request.route)
        || !/^[0-9a-f]{64}$/u.test(approval.codeStateDigest)) return undefined;
      const frozen = freezeCloneReviewRequest({ ...request, snapshot: approval.snapshot });
      if (!frozen || frozen.snapshot.materials.some(({ evidence }) => evidence.some(({ kind }) => kind === "source"))
        || Date.now() >= request.expiresAt || !bound(owner, request.route, request.signal)) return undefined;
      const id = createHash("sha256").update(JSON.stringify([
        frozen.parentTaskId, frozen.reviewRunId, frozen.route, approval.codeStateDigest, frozen.snapshot,
      ])).digest("hex");
      return Object.freeze({ id, materials: frozen.snapshot.materials });
    } catch {
      return undefined;
    }
  };

  return {
    observeVersion: inputs.observeVersion ? async (request, owner, reportDiagnostic) => {
      const evidence = bound(owner, request.route, request.signal);
      return !!evidence && await evidence.observeVersion?.(request, owner, reportDiagnostic) === true
        && !!bound(owner, request.route, request.signal);
    } : undefined,
    awaitRouteVerification: inputs.awaitRouteVerification,
    refreshRoute: async (owner: CloneReviewOwner, reportDiagnostic, signal) => {
      try {
        return inputs.readEnabled() === true && supportsLoopPlusCloneReview(owner.target.cli)
          && (!inputs.refreshRoute || await inputs.refreshRoute(owner, reportDiagnostic, signal) === true);
      } catch {
        return false;
      }
    },
    needsRecoveryBinding: inputs.needsRecoveryBinding,
    diagnosticSink: inputs.diagnosticSink,
    readGate(owner) {
      try {
        if (inputs.readEnabled() !== true) return { enabled: false };
        if (!supportsLoopPlusCloneReview(owner.target.cli)) return { enabled: true, unavailable: "unverified-cli" };
        const evidence = effective(owner);
        if (evidence) return { enabled: true, currentRoute: evidence.currentRoute, verified: evidence.verified };
      } catch {}
      return { enabled: true, unavailable: "unverified-route" };
    },
    codex: {
      async openVerifiedSession(route, signal, owner, reportDiagnostic) {
        if (inputs.readEnabled() !== true) { reportDiagnostic?.("disabled"); return undefined; }
        if (!supportsLoopPlusCloneReview(owner.target.cli)) { reportDiagnostic?.("unverified-cli"); return undefined; }
        if (signal.aborted) return undefined;
        if (!inputs.refreshRoute || await inputs.refreshRoute(owner, reportDiagnostic, signal) !== true) {
          reportDiagnostic?.("route-refresh-failed");
          return undefined;
        }
        if (signal.aborted) return undefined;
        const evidence = bound(owner, route, signal);
        if (!evidence) { reportDiagnostic?.("unverified-route"); return undefined; }
        const session = await evidence.codex.openVerifiedSession(route, signal, reportDiagnostic);
        if (!bound(owner, route, signal)) {
          reportDiagnostic?.("stale");
          session?.dispose();
          return undefined;
        }
        return session;
      },
    },
    readFrozenSnapshot,
    isCurrent: ({ snapshot, ...request }, owner, reportDiagnostic) => {
      const currentSnapshot = readFrozenSnapshot(request, owner);
      if (isDeepStrictEqual(snapshot, currentSnapshot)) return true;
      if (!request.signal.aborted && Date.now() < request.expiresAt) {
        reportDiagnostic?.(currentSnapshot ? "material-drift" : "missing-snapshot");
      }
      return false;
    },
  };
}

export class LoopPlusCloneReviewIntegration {
  private readonly runner: LoopPlusCloneReviewRunner;

  public constructor(private readonly options: IntegrationOptions) {
    this.runner = new LoopPlusCloneReviewRunner({
      codex: options.codex, diagnostics: options.diagnostics, timeoutMs: options.timeoutMs, isCurrent: (request) => this.isCurrent(request),
      onReviewerStarted: options.onReviewerStarted, beforeSend: options.beforeSend,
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
      route: plan.route, snapshot, expiresAt, signal,
    } satisfies FrozenCloneReviewRequest;
    try {
      const result = await this.runner.run(request);
      if (result.kind !== "reviewed") {
        return fallback(result.reason === "unverified-route" && this.options.codex ? "startup-failed" : result.reason);
      }
      const rejected = result.findings.find((finding) => finding.reason)?.reason;
      if (rejected) {
        return fallback(rejected === "unverified-session" ? "startup-failed" : rejected);
      }
      if (!this.isCurrent(request)) return fallback("stale");
      if (result.findings.length !== batch.events.length) return fallback("invalid-receipt");

      const byEvent = new Map<string, CloneReviewReceipt>();
      // The runner claims each session once per assignment, then verifies all receipts for that assignment.
      for (const { sessionId, reason, ...receipt } of result.findings) {
        if (byEvent.has(receipt.eventId)) return fallback("duplicate");
        if (reason !== undefined || !sessionId || receipt.parentTaskId !== request.parentTaskId
          || receipt.reviewRunId !== request.reviewRunId || receipt.snapshotId !== snapshot.id) return fallback("invalid-receipt");
        byEvent.set(receipt.eventId, Object.freeze(receipt));
      }
      const evidence: CloneReviewReceipt[] = [];
      for (const event of batch.events) {
        const receipt = byEvent.get(event.eventId);
        if (!receipt || receipt.subtaskId !== event.subtaskId || receipt.attemptId !== event.attemptId) return fallback("invalid-receipt");
        evidence.push(receipt);
      }
      return { kind: "evidence", batch, evidence: Object.freeze(evidence) };
    } catch {
      return fallback("failed");
    }
  }

  private verifiedRoute(onDenied?: (reason: ReviewDiagnosticReason) => void): CloneReviewRoute | undefined {
    try {
      const { enabled, currentRoute, verified, unavailable } = this.options.readGate();
      if (enabled === true && this.options.codex && currentRoute?.cli === "codex"
        && isCloneReviewId(currentRoute.model) && isCloneReviewId(currentRoute.mainSessionId)
        && /^[0-9a-f]{64}$/u.test(currentRoute.configDigest)
        && verified?.confinement === "frozen-input-only/no-writes" && sameRoute(currentRoute, verified.route)) {
        return currentRoute;
      }
      onDenied?.(!enabled ? "disabled" : unavailable === "unverified-cli" || (currentRoute && currentRoute.cli !== "codex")
        ? "unverified-cli" : "unverified-route");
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
      && !request.signal.aborted && request.expiresAt > Date.now();
  }
}
