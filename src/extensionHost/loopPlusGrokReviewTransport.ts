import { reviewWithEvidence, type BatchEvidenceReader, type EvidenceSlot } from "./loopPlusReviewEvidence";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapThinkingModeToGrokEffort } from "../cli/types";
import { serializeGrokToml } from "../config/grokToml";
import { readGrokReviewProvider, type GrokReviewIdentity } from "../interactive/grokReviewProvider";
import type { CloneReviewRoute } from "../loopplusclonereview";
import type { ReviewDiagnosticReason, TransportStep } from "./loopplusclonereviewdiagnostics";
import type { VerifiedCloneReviewTransport } from "./loopplusclonereviewrunner";
import { readBounded, grokResponseText, ReviewProviderReadError, exceptionDiagnostic, type ReportProviderDiagnostic,
  type ReviewProviderRequest } from "./loopPlusReviewProvider";
import type { ProviderResponseDiagnostic } from "../loopPlusReviewProviderReasons";
import { CLONE_REVIEW_READY_PROMPT, CLONE_REVIEW_READY_RESPONSE } from "../loopplusclonereview";

import { isolatedGrokEnvironment, nativeTurn, query, streamText, type GrokProcess } from "./isolatedGrokTurn";

const WIRE_LIMIT = 4 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function valueKind(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value === "object" ? "object" : typeof value;
}

export function grokReviewRoute(identity: GrokReviewIdentity, configId: string | null | undefined,
  thinking: CloneReviewRoute["thinking"]): CloneReviewRoute {
  return { cli: "grok", configId: configId || identity.mainSessionId || randomUUID(),
    mainSessionId: identity.mainSessionId, model: identity.model, thinking };
}

export function createGrokReviewTransport(identity: GrokReviewIdentity, expected: CloneReviewRoute, readEvidence?: BatchEvidenceReader,
  providerRequest?: ReviewProviderRequest): VerifiedCloneReviewTransport {
  return {
    async openVerifiedSession(route, signal, report) {
      if (signal.aborted || route.cli !== "grok" || route.configId !== expected.configId || route.model !== identity.model
        || route.thinking !== expected.thinking || mapThinkingModeToGrokEffort(route.thinking) !== identity.effort
        || route.mainSessionId !== identity.mainSessionId) return undefined;
      const provider = await readGrokReviewProvider(route.model);
      if (!provider || provider.providerIdentity !== identity.providerIdentity || provider.apiKey !== identity.apiKey) {
        report?.("identity-changed");
        return undefined;
      }

      const root = await mkdtemp(join(await realpath(tmpdir()), "loopplus-grok-review-"));
      const cwd = join(root, "workspace");
      const env = isolatedGrokEnvironment(root, cwd);
      const seed = randomUUID();
      const sessionId = randomUUID();
      const seedPrompt = `Initialize empty Loop+ seed ${seed}.`;
      const forkPrompt = `Confirm independent Loop+ reviewer ${sessionId}.`;
      const token = randomUUID();
      const systemPrompt = `Review frozen Loop+ evidence in isolation. Reviewer ${sessionId}.`;
      const lifetime = new AbortController();
      const closed = lifetime.signal;
      const process: GrokProcess = { identity, cwd, env, systemPrompt, signal: closed };
      let turn: { prompt: string; history: string[]; phase: "local" | "ready" | "review"; reportCount: number; claimed: boolean;
        slot?: EvidenceSlot; answer?: string } | undefined;
      const server = createServer(async (request, response) => {
        let failure: ReviewDiagnosticReason = "relay-input-invalid";
        let failureDetail: ProviderResponseDiagnostic = {
          protocol: "grok-relay", phase: "relay", field: "request", expected: "verified reviewer request", actual: "unclassified input failure",
        };
        let providerCall = 0;
        try {
          if (closed.aborted) return;
          if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
            failureDetail = { ...failureDetail, field: "request.method/path", expected: "POST /v1/chat/completions", actual: "unexpected method or path" };
            response.writeHead(404).end();
            report?.(failure, undefined, failureDetail);
            return;
          }
          if (request.headers.authorization !== `Bearer ${token}`) {
            failureDetail = { ...failureDetail, field: "request.authorization", expected: "active reviewer relay token", actual: "missing or mismatched" };
            response.writeHead(403).end();
            report?.(failure, undefined, failureDetail);
            return;
          }
          let raw: string;
          try {
            raw = await readBounded(request, WIRE_LIMIT);
          } catch (error) {
            failureDetail = { ...failureDetail, field: "request.body",
              expected: `at most ${WIRE_LIMIT} bytes of valid UTF-8`,
              actual: error instanceof ReviewProviderReadError ? error.failure : "read-failed" };
            throw error;
          }
          let body: unknown;
          try {
            body = JSON.parse(raw);
          } catch {
            failureDetail = { ...failureDetail, field: "request.body", expected: "valid JSON object", actual: "invalid-json" };
            throw new Error("Invalid Grok relay JSON");
          }
          if (!isRecord(body)) {
            failureDetail = { ...failureDetail, field: "request.body", expected: "JSON object", actual: valueKind(body) };
            throw new Error("Invalid Grok relay object");
          }
          const active = turn;
          if (!Array.isArray(body.messages) || !body.messages.every(isRecord)) {
            failureDetail = { ...failureDetail, field: "request.messages", expected: "array of message objects", actual: valueKind(body.messages) };
            throw new Error("Invalid Grok relay messages");
          }
          const users = body.messages.filter((m): m is Record<string, unknown> => m.role === "user");
          let answer = "OK";
          const reviewSystem = Array.isArray(body.messages) && body.messages.some((m: { role?: string; content?: string }) =>
            m?.role === "system" && typeof m.content === "string" && m.content.includes(systemPrompt));
          // Grok may rebuild the system prompt when resuming a native fork. Its
          // inherited nonce is also an unambiguous discriminator from title requests.
          const hasHistory = active && active.history.length > 0
            && active.history.every(text => users.some(m => m.content === query(text)));
          if (active && (hasHistory || !active.history.length && reviewSystem) && users[users.length - 1]?.content === query(active.prompt)) {
            if (active.claimed || body.model !== provider.wireModel || body.reasoning_effort !== identity.effort) {
              if (active.claimed) failureDetail = { ...failureDetail, field: "request", expected: "one active request", actual: "already claimed" };
              else if (body.model !== provider.wireModel) failureDetail = { ...failureDetail, field: "request.model", expected: "matches verified model", actual: "mismatch" };
              else failureDetail = { ...failureDetail, field: "request.reasoning_effort", expected: "matches verified effort", actual: "mismatch" };
              throw new Error("Grok 验收分叉历史或模型绑定不匹配。");
            }
            active.claimed = true;
            if (active.phase !== "local") {
              failure = "provider-unexpected-error";
              failureDetail = { protocol: "grok-relay", phase: "relay", field: "review.response",
                expected: "completed reviewer response", actual: "unclassified internal failure" };
              const sendReview = async (prompt: string, count = active.reportCount) => {
                if (active.slot && (!active.slot.current() || active.slot.request.signal.aborted)) throw new Error("本轮验收已失效");
                providerCall++;
                const reportProvider: ReportProviderDiagnostic = (reason, detail) => {
                  failure = reason;
                  failureDetail = Object.freeze({ ...detail, providerCall });
                  if (providerCall > 1 && !closed.aborted) report?.(reason, undefined, failureDetail);
                };
                return grokResponseText(provider, identity.responseModel, prompt, identity.effort, closed, reportProvider, count,
                  providerRequest);
              };
              answer = active.phase === "ready" ? await sendReview(active.prompt, 1)
                : await reviewWithEvidence(active.prompt, sendReview, active.slot, readEvidence);
            }
            active.answer = answer;
          }
          response.writeHead(200, { "Content-Type": "text/event-stream" }).end(streamText(provider.wireModel, answer));
        } catch (error) {
          if (!closed.aborted) {
            if (failure === "provider-unexpected-error") {
              failureDetail = { ...failureDetail, ...exceptionDiagnostic(error), providerCall };
            }
            report?.(failure, undefined, failureDetail);
          }
          response.writeHead(400).end();
          lifetime.abort();
        }
      });
      server.on("error", () => lifetime.abort());
      const abort = () => lifetime.abort();
      signal.addEventListener("abort", abort, { once: true });
      let running: Promise<string> | undefined;
      let disposed = false;
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        signal.removeEventListener("abort", abort);
        lifetime.abort();
        server.close();
        server.closeAllConnections();
        void Promise.resolve(running).catch(() => undefined).then(() => rm(root, { recursive: true, force: true, maxRetries: 3 })).catch(() => report?.("failed"));
      };
      const run = async (args: string[], id: string, prompt: string, history: string[], phase: "local" | "ready" | "review", reportCount = 1,
        slot?: EvidenceSlot) => {
        turn = { prompt, history, phase, reportCount, claimed: false, slot };
        if (phase === "ready") stage = "ready-turn-response";
        running = nativeTurn(process, args, id, prompt);
        const result = await running;
        if (!turn.claimed || result !== turn.answer) throw new Error("Grok 验收回执与当前分叉不匹配。");
        turn = undefined;
        return result;
      };
      let stage: TransportStep = "prepare-scratch";
      try {
        if (signal.aborted) throw new Error("cancelled");
        await mkdir(cwd);
        await mkdir(env.GROK_HOME!, { recursive: true, mode: 0o700 });
        stage = "listen-relay";
        server.listen(0, "127.0.0.1");
        await once(server, "listening", { signal: closed });
        const port = (server.address() as AddressInfo).port;
        const config = serializeGrokToml({ models: { default: route.model }, model: { [route.model]: {
          model: provider.wireModel, api_backend: "chat_completions", api_key: token, base_url: `http://127.0.0.1:${port}/v1`,
          reasoning_efforts: [{ value: identity.effort, label: identity.effort }] } } });
        if (!config.ok) throw new Error("Grok 验收临时配置无效。");
        await writeFile(join(env.GROK_HOME!, "config.toml"), config.content, { mode: 0o600 });
        stage = "thread-seed-start";
        await run(["--session-id", seed], seed, seedPrompt, [], "local");
        stage = "thread-fork";
        await run(["--resume", seed, "--fork-session", "--session-id", sessionId], sessionId, forkPrompt, [seedPrompt], "local");
        stage = "ready-turn-start";
        const ready = await run(["--resume", sessionId], sessionId, CLONE_REVIEW_READY_PROMPT,
          [seedPrompt, forkPrompt], "ready");
        if (ready.trim() !== CLONE_REVIEW_READY_RESPONSE) throw new Error("Grok reviewer did not confirm provider readiness");
        let used = false;
        return { sessionId, route, lifecycle: "fresh-ephemeral", confinement: "frozen-input-only/no-writes", approvals: "never", dispose,
          async *finalResponse(prompt, turnSignal, reportCount, slot) {
            if (used || closed.aborted || turnSignal.aborted) throw new Error("Grok 验收会话已失效。");
            used = true;
            turnSignal.addEventListener("abort", abort, { once: true });
            try {
              const currentProvider = await readGrokReviewProvider(route.model);
              if (!currentProvider || currentProvider.providerIdentity !== identity.providerIdentity
                || currentProvider.apiKey !== identity.apiKey) {
                report?.("identity-changed");
                throw new Error("主任务的 Grok 验收配置已变化。");
              }
              yield Buffer.from(await run(["--resume", sessionId], sessionId, prompt, [seedPrompt, forkPrompt, CLONE_REVIEW_READY_PROMPT], "review", reportCount, slot));
            } finally {
              turnSignal.removeEventListener("abort", abort);
              dispose();
            }
          } };
      } catch {
        if (!closed.aborted) report?.(stage);
        dispose();
        return undefined;
      }
    },
  };
}
