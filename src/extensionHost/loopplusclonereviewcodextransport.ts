import { reviewWithEvidence, type BatchEvidenceReader, type EvidenceSlot } from "./loopPlusReviewEvidence";
import { readBounded, responseText, ReviewProviderReadError, exceptionDiagnostic, type ReportProviderDiagnostic, type ReviewProviderRequest,
  type SyntheticUpstream } from "./loopPlusReviewProvider";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { constants, type BigIntStats } from "node:fs";
import { mkdtemp, open, realpath, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { TextDecoder } from "node:util";
import { CLONE_REVIEW_READY_PROMPT, CLONE_REVIEW_READY_RESPONSE, CLONE_REVIEW_READY_TIMEOUT_MS, CLONE_REVIEW_TIME_MAX_MS,
  isCloneReviewId, type CloneReviewRoute } from "../loopplusclonereview";
import type { VerifiedCloneReviewSession, VerifiedCloneReviewTransport } from "./loopplusclonereviewrunner";
import type { ReviewDiagnosticReason, TransportStep } from "./loopplusclonereviewdiagnostics";
import type { ProviderResponseDiagnostic } from "../loopPlusReviewProviderReasons";
import type { BindingReporter } from "../interactive/codexReviewBindingTrace";

const RESPONSE_URL = "https://api.openai.com/v1/responses";
const PROMPT_LIMIT = 2 * 1024 * 1024;
const WIRE_LIMIT = 4 * 1024 * 1024;
const LOOPBACK = "127.0.0.1";
const BOOTSTRAP_PROMPT = "Initialize an empty Loop+ reviewer fork. Do not access files or tools; acknowledge with the fixed bootstrap response.";
const BOOTSTRAP_RESPONSE = "Empty reviewer fork seed initialized.";
const EFFORTS: Readonly<Partial<Record<CloneReviewRoute["thinking"], string>>> = {
  off: "none", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max", ultra: "ultra",
};

export function codexReviewNativeEffort(thinking: CloneReviewRoute["thinking"]): string | undefined {
  return EFFORTS[thinking];
}

export function codexReviewExecutableLaunch(executable: string, shebang: string,
  runtime: Readonly<{ executable: string; electron: boolean }> = {
  executable: process.execPath,
  electron: Boolean(process.versions.electron),
}): Readonly<{ command: string; argsPrefix: readonly string[]; environment?: Readonly<Record<string, string>> }> {
  if (/^#!\s*\/usr\/bin\/env\s+(?:-S\s+)?node(?:\s|$)/u.test(shebang)) {
    return Object.freeze({ command: runtime.executable, argsPrefix: Object.freeze([executable]),
      ...(runtime.electron ? { environment: Object.freeze({ ELECTRON_RUN_AS_NODE: "1" }) } : {}) });
  }
  return Object.freeze({ command: executable, argsPrefix: Object.freeze([]) });
}

/** Trusted snapshot of the *effective* main invocation. Other providers, auth and profiles have no adapter. */
export type CodexReviewBinding = Readonly<{
  provider: "openai-api-key";
  providerId: string;
  providerIdentity: string;
  responseUrl?: string;
  executable: string;
  executableIdentity: string;
  apiKey: string;
  project?: string;
  organization?: string;
  serviceTier?: "default" | "flex" | "priority";
  model: string;
  thinking: CloneReviewRoute["thinking"];
  mainSessionId: string;
  configurationId: string;
}>;

export function codexReviewExecutableIdentity(executable: string, details: BigIntStats): string {
  return JSON.stringify([executable, details.dev.toString(), details.ino.toString(), details.size.toString(),
    details.mtimeNs.toString(), details.ctimeNs.toString()]);
}

export async function readCodexReviewExecutableIdentity(executable: string): Promise<string | undefined> {
  try {
    const canonical = await realpath(executable);
    const details = await stat(canonical, { bigint: true });
    return details.isFile() && details.size > 0n ? codexReviewExecutableIdentity(canonical, details) : undefined;
  } catch {
    return undefined;
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) { throw new Error("Invalid Codex protocol object"); }
  return value as Record<string, unknown>;
}

function requireMatch(ok: unknown, reason = "Unverified Codex review protocol"): asserts ok {
  if (!ok) { throw new Error(reason); }
}

/** Notifications can precede the turn/start reply on stdio. Deliver output only after both agree. */
export async function readCodexReviewTurn(frames: AsyncIterator<Record<string, unknown>>, signal: AbortSignal,
  requestId: number, threadId: string, expected: { input?: string; output: () => string | undefined; onStarted?: () => void }) {
  let turnId: string | undefined;
  let acknowledged = false, completed = false, seedInputObserved = false;
  let final: string | undefined;
  function matchId(id: unknown) {
    requireMatch(isCloneReviewId(id) && (turnId === undefined || id === turnId), "Codex review turn identity mismatch");
    turnId = id;
  }
  while (!acknowledged || !completed) {
    const frame = (await frames.next()).value;
    requireMatch(frame && !signal.aborted);
    if (frame.id !== undefined) {
      requireMatch(frame.id === requestId && !acknowledged, "Unexpected Codex turn/start reply");
      matchId(record(record(frame.result).turn).id);
      acknowledged = true;
      expected.onStarted?.();
      continue;
    }
    if (frame.method !== "item/completed" && frame.method !== "turn/completed") continue;
    const params = record(frame.params);
    requireMatch(params.threadId === threadId && !completed, "Unexpected Codex review thread or completion");
    if (frame.method === "turn/completed") {
      const turn = record(params.turn);
      matchId(turn.id);
      requireMatch(turn.status === "completed" && (expected.input === undefined || seedInputObserved)
        && final !== undefined && final === expected.output(), "Codex turn did not complete with the relayed reviewer response");
      completed = true;
    } else {
      matchId(params.turnId);
      const item = record(params.item);
      if (item.type === "userMessage") {
        if (expected.input !== undefined) {
          const content = Array.isArray(item.content) ? item.content.map(record) : [];
          requireMatch(!seedInputObserved && content.length === 1 && content[0].type === "text" && content[0].text === expected.input);
          seedInputObserved = true;
        }
      } else {
        requireMatch(item.type === "agentMessage" && typeof item.text === "string" && final === undefined);
        final = item.text;
      }
    }
  }
  requireMatch(turnId !== undefined && final !== undefined);
  return { turnId, text: final };
}

function modelEvents(model: string, text: string): string {
  const item = { type: "message", id: `msg_${randomUUID()}`, status: "completed", role: "assistant",
    content: [{ type: "output_text", text, annotations: [] }] };
  const response = { id: `resp_${randomUUID()}`, object: "response", model, status: "completed", output: [item],
    usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };
  return [
    { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, status: "in_progress", content: [] } },
    { type: "response.output_text.delta", item_id: item.id, output_index: 0, content_index: 0, delta: text },
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response },
  ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

function verifyUserInput(payload: Record<string, unknown>, prompt: string, model: string, effort: string,
  phase: "seed" | "ready" | "review"): void {
  const reject = (field: string, expected: string, actual: string): never => {
    throw new CodexRelayInputError(Object.freeze({
      protocol: "codex-relay", phase: "relay", field, expected, actual,
    }));
  };
  if (payload.model !== model) reject("request.model", "matches verified model", "mismatch");
  if (!isRecord(payload.reasoning) || payload.reasoning.effort !== effort) {
    reject("request.reasoning.effort", "matches verified effort", "mismatch");
  }
  const input = Array.isArray(payload.input) ? payload.input : reject("request.input", "array of user messages", "missing or invalid");
  if (!input.every(isRecord)) reject("request.input[]", "message objects", "invalid item");
  const users = input.filter((item): item is Record<string, unknown> => isRecord(item) && item.role === "user");
  const content = users.flatMap(user => Array.isArray(user.content) ? user.content : []);
  if (!content.every(isRecord)) reject("request.input[role=user].content[]", "content objects", "invalid item");
  const texts = content as Record<string, unknown>[];
  const supplied = texts.filter(item => item.type === "input_text" && item.text === prompt);
  const hostContext = /^<environment_context>\s*<current_date>\d{4}-\d{2}-\d{2}<\/current_date>\s*<timezone>[^\s<]+<\/timezone>\s*<\/environment_context>$/u;
  const allowedText = (item: Record<string, unknown>) => item.type === "input_text"
    && (item.text === prompt || (phase !== "seed" && item.text === BOOTSTRAP_PROMPT)
      || (phase === "review" && item.text === CLONE_REVIEW_READY_PROMPT) || item.text === ""
      || (typeof item.text === "string" && hostContext.test(item.text)));
  if (!users.length || !users.every(user => Array.isArray(user.content))) {
    reject("request.input[role=user]", "at least one user message with content array", `${users.length} messages`);
  }
  if (supplied.length !== 1) reject("request.input[role=user].content", "exactly one frozen prompt", `${supplied.length} matches`);
  if (texts.filter(item => item.text === BOOTSTRAP_PROMPT).length !== 1
    || (phase === "review" && texts.filter(item => item.text === CLONE_REVIEW_READY_PROMPT).length !== 1)
    || !texts.every(allowedText)) {
    reject("request.input[role=user].content[].text", "frozen prompt and approved host context only", "unexpected content");
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function valueKind(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value === "object" ? "object" : typeof value;
}

class CodexRelayInputError extends Error {
  constructor(readonly providerDiagnostic: ProviderResponseDiagnostic) {
    super("Invalid Codex reviewer relay input");
  }
}

function within(signal: AbortSignal, milliseconds: number) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(stop, milliseconds);
  timer.unref();
  if (signal.aborted) { stop(); }
  return { controller, dispose() { clearTimeout(timer); signal.removeEventListener("abort", stop); } };
}

async function verifiedExecutable(binding: CodexReviewBinding, signal: AbortSignal): Promise<ReturnType<typeof codexReviewExecutableLaunch> | undefined> {
  if (!isAbsolute(binding.executable) || await realpath(binding.executable) !== binding.executable) return undefined;
  const handle = await open(binding.executable, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat({ bigint: true });
    requireMatch(before.isFile() && before.size > 0 && before.size <= 512 * 1024 * 1024);
    requireMatch(codexReviewExecutableIdentity(binding.executable, before) === binding.executableIdentity);
    const header = Buffer.alloc(256);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    signal.throwIfAborted();
    const after = await handle.stat({ bigint: true });
    requireMatch(before.dev === after.dev && before.ino === after.ino && before.size === after.size
      && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs);
    const shebang = header.subarray(0, bytesRead).toString("utf8").split(/\r?\n/u, 1)[0];
    return codexReviewExecutableLaunch(binding.executable, shebang);
  } finally {
    await handle.close();
  }
}

export function createCodexReviewTransport(input: CodexReviewBinding,
  options: Readonly<{ beforeFork: (signal: AbortSignal, reportDiagnostic?: BindingReporter) => Promise<boolean>; syntheticUpstream?: SyntheticUpstream;
    providerRequest?: ReviewProviderRequest; readEvidence?: BatchEvidenceReader; onProbeError?: (error: unknown) => void;
    onRelayError?: (error: unknown) => void }>): VerifiedCloneReviewTransport {
  const binding = Object.freeze({ ...input });
  return {
    async openVerifiedSession(route, signal, reportDiagnostic, verifyForkBinding) {
      const effort = EFFORTS[route.thinking];
      if (signal.aborted) return undefined;
      if (process.platform !== "darwin") { reportDiagnostic?.("unsupported-platform"); return undefined; }
      if (route.cli !== "codex" || binding.provider !== "openai-api-key"
        || !binding.apiKey || !effort || !isCloneReviewId(route.mainSessionId) || route.mainSessionId !== binding.mainSessionId
        || route.model !== binding.model || route.thinking !== binding.thinking
        || route.configId !== binding.configurationId) { reportDiagnostic?.("unverified-route"); return undefined; }
      const startup = within(signal, CLONE_REVIEW_READY_TIMEOUT_MS);
      const lifetime = new AbortController();
      let scratch: string | undefined;
      let child: ReturnType<typeof spawn> | undefined;
      const token = randomUUID();
      let prompt: string | undefined;
      let reportCount = 1;
      let evidenceSlot: EvidenceSlot | undefined;
      let answer: string | undefined;
      let relayPhase: "closed" | "seed" | "ready" | "review" = "closed";
      let stderr = "";
      let probeStage: TransportStep = "verify-executable";
      const closed = AbortSignal.any([signal, lifetime.signal]);
      const server = createServer((request, response) => {
        void (async () => {
          let relayFailure: ReviewDiagnosticReason = "relay-input-invalid";
          let relayDetail: ProviderResponseDiagnostic = {
            protocol: "codex-relay", phase: "relay", field: "request", expected: "verified reviewer request", actual: "unclassified input failure",
          };
          let providerCall = 0;
          try {
            if (closed.aborted) throw new Error("Codex relay was cancelled");
            if (relayPhase === "closed") {
              throw new CodexRelayInputError({ protocol: "codex-relay", phase: "relay", field: "relay.phase",
                expected: "one active request", actual: "closed" });
            }
            if (request.method !== "POST" || request.url !== "/v1/responses") {
              throw new CodexRelayInputError({ protocol: "codex-relay", phase: "relay", field: "request.method/path",
                expected: "POST /v1/responses", actual: "unexpected method or path" });
            }
            if (request.headers.authorization !== `Bearer ${token}`) {
              throw new CodexRelayInputError({ protocol: "codex-relay", phase: "relay", field: "request.authorization",
                expected: "active reviewer relay token", actual: "missing or mismatched" });
            }
            const phase = relayPhase;
            relayPhase = "closed";
            const input = phase === "seed" ? BOOTSTRAP_PROMPT
              : phase === "ready" ? CLONE_REVIEW_READY_PROMPT : prompt;
            if (input === undefined) {
              throw new CodexRelayInputError({ protocol: "codex-relay", phase: "relay", field: "review.prompt",
                expected: "frozen reviewer prompt", actual: "missing" });
            }
            let raw: string;
            try {
              raw = await readBounded(request, WIRE_LIMIT);
            } catch (error) {
              const reason = error instanceof ReviewProviderReadError ? error.failure : "read-failed";
              throw new CodexRelayInputError({ protocol: "codex-relay", phase: "relay", field: "request.body",
                expected: `at most ${WIRE_LIMIT} bytes of valid UTF-8`, actual: reason });
            }
            let payload: unknown;
            try {
              payload = JSON.parse(raw);
            } catch {
              throw new CodexRelayInputError({ protocol: "codex-relay", phase: "relay", field: "request.body",
                expected: "valid JSON object", actual: "invalid-json" });
            }
            if (!isRecord(payload)) {
              throw new CodexRelayInputError({ protocol: "codex-relay", phase: "relay", field: "request.body",
                expected: "JSON object", actual: valueKind(payload) });
            }
            verifyUserInput(payload, input, binding.model, phase === "seed" ? "none" : effort, phase);
            requireMatch(!closed.aborted);
            relayFailure = "provider-unexpected-error";
            relayDetail = { protocol: "codex-relay", phase: "relay", field: "review.response",
              expected: "completed reviewer response", actual: "unclassified internal failure" };
            const sendReview = async (text: string, count = reportCount) => {
              if (evidenceSlot && (!evidenceSlot.current() || evidenceSlot.request.signal.aborted)) throw new Error("本轮验收已失效");
              providerCall++;
              const reportProvider: ReportProviderDiagnostic = (reason, detail) => {
                relayFailure = reason;
                relayDetail = Object.freeze({ ...detail, providerCall });
                if (providerCall > 1 && !closed.aborted) reportDiagnostic?.(reason, undefined, relayDetail);
              };
              return responseText(binding, text, effort, closed, options.syntheticUpstream, reportProvider, count, options.providerRequest);
            };
            answer = phase === "seed" ? BOOTSTRAP_RESPONSE : phase === "ready"
              ? await sendReview(input, 1) : await reviewWithEvidence(input, sendReview, evidenceSlot, options.readEvidence);
            if (closed.aborted) { return; }
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.end(modelEvents(binding.model, answer));
          } catch (error) {
            if (error instanceof CodexRelayInputError) {
              relayFailure = "relay-input-invalid";
              relayDetail = error.providerDiagnostic;
            } else if (relayFailure === "provider-unexpected-error") {
              relayDetail = { ...relayDetail, ...exceptionDiagnostic(error), providerCall };
            }
            if (!closed.aborted && !signal.aborted) reportDiagnostic?.(relayFailure, undefined, relayDetail);
            options.onRelayError?.(error);
            response.writeHead(400).end();
          }
        })();
      });
      server.on("error", () => lifetime.abort());
      const removeScratch = () => scratch && void rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      closed.addEventListener("abort", () => {
        server.close();
        server.closeAllConnections();
        if (child) { child.stdin?.destroy(); child.kill("SIGKILL"); }
        else { removeScratch(); }
      }, { once: true });
      const failStartup = () => lifetime.abort();
      startup.controller.signal.addEventListener("abort", failStartup, { once: true });
      try {
        const executable = await verifiedExecutable(binding, closed);
        requireMatch(executable);
        probeStage = "prepare-scratch";
        scratch = await mkdtemp(join(await realpath(tmpdir()), "loopplus-codex-review-"));
        requireMatch(!closed.aborted);
        probeStage = "listen-relay";
        server.listen(0, LOOPBACK);
        await once(server, "listening", { signal: closed });
        const { port } = server.address() as AddressInfo;
        const provider = "loopplus_review_relay";
        const args = ["model_provider=" + JSON.stringify(provider), "web_search=\"disabled\"", "analytics.enabled=false",
          "features.shell_tool=false", "features.apps=false", "features.plugins=false", "features.hooks=false",
          "features.multi_agent=false", "features.memories=false", "features.skip_host_skill_discovery=true",
          `model_providers.${provider}={name="review-relay",base_url="http://${LOOPBACK}:${port}/v1",env_key="LOOPPLUS_RELAY_TOKEN",wire_api="responses",supports_websockets=false,stream_idle_timeout_ms=${CLONE_REVIEW_READY_TIMEOUT_MS + CLONE_REVIEW_TIME_MAX_MS}}`];
        probeStage = "launch-process";
        child = spawn(executable.command, [...executable.argsPrefix, "app-server", "--listen", "stdio://", "--strict-config",
          ...args.flatMap(arg => ["-c", arg])], {
          cwd: scratch, env: { ...executable.environment, HOME: scratch, CODEX_HOME: scratch, TMPDIR: scratch, PATH: "", LOOPPLUS_RELAY_TOKEN: token },
          stdio: ["pipe", "pipe", "pipe"],
        });
        child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString("utf8")).slice(-8_192); });
        child.on("error", failStartup);
        child.on("close", () => { failStartup(); removeScratch(); });
        const stdin = child.stdin!;
        const stdout = child.stdout!;
        stdin.on("error", failStartup);
        const send = (value: unknown) => stdin.write(`${JSON.stringify(value)}\n`);
        let pending = Buffer.alloc(0);
        let wireBytes = 0;
        const frames = (async function* () {
          for await (const chunk of stdout) {
            requireMatch(!closed.aborted && (wireBytes += chunk.length) <= WIRE_LIMIT);
            pending = Buffer.concat([pending, chunk]);
            let end: number;
            while ((end = pending.indexOf(10)) >= 0) {
              const line = pending.subarray(0, end);
              pending = pending.subarray(end + 1);
              const frame = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)));
              requireMatch(frame.id === undefined || frame.method === undefined);
              yield frame;
            }
          }
          throw new Error("Codex protocol closed");
        })();
        const reply = async (id: number) => {
          for (;;) {
            const frame = (await frames.next()).value;
            requireMatch(frame);
            if (frame.id !== undefined) {
              requireMatch(frame.id === id);
              if (frame.error) {
                const error = record(frame.error);
                throw new Error(`Codex startup RPC ${id}: ${String(error.code)} ${String(error.message).slice(0, 256)}`);
              }
              return record(frame.result);
            }
            requireMatch(frame.method !== "turn/completed" && frame.method !== "item/completed");
          }
        };
        probeStage = "initialize";
        send({ id: 1, method: "initialize", params: { clientInfo: { name: "loopplus-review", version: "1" },
          capabilities: { experimentalApi: true } } });
        await reply(1);
        send({ method: "initialized" });
        probeStage = "thread-seed-start";
        send({ id: 2, method: "thread/start", params: { cwd: scratch, runtimeWorkspaceRoots: [], environments: [], dynamicTools: [],
          model: binding.model, modelProvider: provider, serviceTier: binding.serviceTier, ephemeral: false,
          config: { model_reasoning_effort: "none" }, sandbox: "read-only", approvalPolicy: "never" } });
        const seedResult = await reply(2);
        probeStage = "thread-seed-validate";
        const seed = record(seedResult.thread);
        const seedPolicy = record(seedResult.sandbox);
        const seedId = seed.id;
        const seedPath = typeof seed.path === "string" ? relative(scratch, seed.path) : "";
        requireMatch(!closed.aborted && isCloneReviewId(seedId) && seedId !== route.mainSessionId
          && seedPath !== "" && seedPath !== ".." && !seedPath.startsWith(`..${sep}`) && !isAbsolute(seedPath)
          && seed.cwd === scratch && seedResult.cwd === scratch && Array.isArray(seed.turns) && seed.turns.length === 0
          && seedResult.approvalPolicy === "never" && seedPolicy.type === "readOnly" && seedPolicy.networkAccess === false
          && Array.isArray(seedResult.instructionSources) && seedResult.instructionSources.length === 0);
        probeStage = "thread-seed-turn";
        relayPhase = "seed";
        send({ id: 3, method: "turn/start", params: { threadId: seedId, input: [{ type: "text", text: BOOTSTRAP_PROMPT, text_elements: [] }],
          environments: [], approvalPolicy: "never", model: binding.model, effort: "none", serviceTier: binding.serviceTier } });
        const { turnId: seedTurnId } = await readCodexReviewTurn(frames, closed, 3, seedId,
          { input: BOOTSTRAP_PROMPT, output: () => BOOTSTRAP_RESPONSE });
        probeStage = "thread-seed-history";
        send({ id: 6, method: "thread/turns/list", params: { threadId: seedId, limit: 2, itemsView: "full" } });
        const history = await reply(6);
        const turns = Array.isArray(history.data) ? history.data.map(record) : [];
        const items = turns.length === 1 && Array.isArray(turns[0].items) ? turns[0].items.map(record) : [];
        const content = Array.isArray(items[0]?.content) ? items[0].content.map(record) : [];
        requireMatch(history.nextCursor === null && turns.length === 1 && turns[0].id === seedTurnId && turns[0].status === "completed"
          && items.length === 2 && items[0].type === "userMessage" && content.length === 1 && content[0].type === "text"
          && content[0].text === BOOTSTRAP_PROMPT && items[1].type === "agentMessage" && items[1].text === BOOTSTRAP_RESPONSE,
          `Unexpected seed history (turns=${turns.length}, items=${items.length})`);
        probeStage = "thread-fork-binding-check";
        const check = (report?: BindingReporter) => options.beforeFork(closed, report);
        requireMatch(!closed.aborted && (verifyForkBinding
          ? await verifyForkBinding(closed, check, reportDiagnostic) : await check(reportDiagnostic)), "Codex review binding changed before fork");
        requireMatch(!closed.aborted);
        probeStage = "thread-fork";
        send({ id: 4, method: "thread/fork", params: { threadId: seedId, lastTurnId: String(seedTurnId), excludeTurns: true, cwd: scratch,
          model: binding.model, modelProvider: provider,
          serviceTier: binding.serviceTier, approvalPolicy: "never", sandbox: "read-only", ephemeral: true,
          config: { model_reasoning_effort: effort } } });
        const forked = await reply(4);
        probeStage = "thread-fork-validate";
        const thread = record(forked.thread);
        const policy = record(forked.sandbox);
        const sessionId = thread.id;
        requireMatch(!closed.aborted && isCloneReviewId(sessionId) && sessionId !== route.mainSessionId && sessionId !== seedId
          && thread.forkedFromId === seedId && thread.ephemeral === true && thread.path === null && thread.cwd === scratch && forked.cwd === scratch
          && forked.approvalPolicy === "never" && policy.type === "readOnly" && policy.networkAccess === false
          && Array.isArray(forked.instructionSources) && forked.instructionSources.length === 0
          && forked.modelProvider === provider && forked.reasoningEffort === effort);
        probeStage = "ready-turn-start";
        prompt = CLONE_REVIEW_READY_PROMPT;
        reportCount = 1;
        evidenceSlot = undefined;
        relayPhase = "ready";
        answer = undefined;
        send({ id: 5, method: "turn/start", params: { threadId: sessionId, input: [{ type: "text", text: prompt, text_elements: [] }],
          environments: [], approvalPolicy: "never", model: binding.model, effort, serviceTier: binding.serviceTier } });
        probeStage = "ready-turn-response";
        const ready = await readCodexReviewTurn(frames, closed, 5, sessionId, { output: () => answer });
        requireMatch(ready.text.trim() === CLONE_REVIEW_READY_RESPONSE, "Codex reviewer did not confirm provider readiness");
        let used = false;
        return {
          sessionId, route: Object.freeze({ ...route }), confinement: "frozen-input-only/no-writes", lifecycle: "fresh-ephemeral",
          approvals: "never", dispose: failStartup,
          async *finalResponse(inputPrompt, reviewSignal, count = 1, slot) {
            let reviewStage: TransportStep = "review-turn-start";
            if (used || closed.aborted || reviewSignal.aborted || Buffer.byteLength(inputPrompt) > PROMPT_LIMIT) {
              if (!reviewSignal.aborted && !signal.aborted) reportDiagnostic?.(reviewStage);
              throw new Error("Invalid Codex review turn");
            }
            used = true;
            reviewSignal.addEventListener("abort", failStartup, { once: true });
            try {
              prompt = inputPrompt;
              reportCount = count;
              evidenceSlot = slot;
              relayPhase = "review";
              answer = undefined;
              send({ id: 6, method: "turn/start", params: { threadId: sessionId, input: [{ type: "text", text: prompt, text_elements: [] }],
                environments: [], approvalPolicy: "never", model: binding.model, effort, serviceTier: binding.serviceTier } });
              const final = await readCodexReviewTurn(frames, closed, 6, sessionId, {
                output: () => answer, onStarted: () => { reviewStage = "review-turn-response"; },
              });
              yield Buffer.from(final.text);
            } catch (error) {
              if (!reviewSignal.aborted && !signal.aborted) reportDiagnostic?.(reviewStage);
              throw error;
            } finally {
              reviewSignal.removeEventListener("abort", failStartup);
              failStartup();
            }
          },
        };
      } catch (error) {
        if (!signal.aborted) {
          reportDiagnostic?.(probeStage);
          if (startup.controller.signal.aborted) reportDiagnostic?.("timeout");
        }
        options.onProbeError?.({ error, stderr, stage: probeStage });
        failStartup();
        if (!child) { removeScratch(); }
        return undefined;
      } finally {
        startup.dispose();
      }
    },
  };
}
