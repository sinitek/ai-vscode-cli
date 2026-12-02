import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { constants } from "node:fs";
import { mkdtemp, open, realpath, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { TextDecoder } from "node:util";
import { CLONE_REVIEW_OUTPUT_MAX_BYTES, CLONE_REVIEW_TIME_MAX_MS, isCloneReviewId, type CloneReviewRoute } from "../loopplusclonereview";
import type { VerifiedCodexReviewSession, VerifiedCodexReviewTransport } from "./loopplusclonereviewrunner";
import type { ReviewDiagnosticReason, TransportStep } from "./loopplusclonereviewdiagnostics";

const RESPONSE_URL = "https://api.openai.com/v1/responses";
const PROMPT_LIMIT = 2 * 1024 * 1024;
const WIRE_LIMIT = 4 * 1024 * 1024;
const UPSTREAM_LIMIT = 128 * 1024;
const STARTUP_LIMIT_MS = 8_000;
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
  providerDigest: string;
  responseUrl?: string;
  executable: string;
  executableSha256: string;
  apiKey: string;
  project?: string;
  organization?: string;
  serviceTier?: "default" | "flex" | "priority";
  model: string;
  thinking: CloneReviewRoute["thinking"];
  mainSessionId: string;
}>;

export function codexReviewConfigDigest(binding: CodexReviewBinding): string {
  const keyDigest = createHash("sha256").update(binding.apiKey).digest("hex");
  return createHash("sha256").update(JSON.stringify([
    "loopplus-codex-review/v1", binding.provider, binding.providerId, binding.providerDigest,
    binding.responseUrl ?? RESPONSE_URL, binding.executable, binding.executableSha256, keyDigest,
    binding.project ?? "", binding.organization ?? "", binding.serviceTier ?? "", binding.model, binding.thinking,
  ])).digest("hex");
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) { throw new Error("Invalid Codex protocol object"); }
  return value as Record<string, unknown>;
}

function requireMatch(ok: unknown, reason = "Unverified Codex review protocol"): asserts ok {
  if (!ok) { throw new Error(reason); }
}

async function readBounded(stream: AsyncIterable<Uint8Array>, max: number): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stream) {
    length += chunk.byteLength;
    requireMatch(length <= max);
    chunks.push(Buffer.from(chunk));
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, length));
}

async function readCompletedResponseEvent(chunks: AsyncIterable<Uint8Array>): Promise<Record<string, unknown>> {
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
      const event = record(JSON.parse(data));
      requireMatch(event.type !== "error" && event.type !== "response.failed" && event.type !== "response.incomplete");
      if (event.type === "response.completed") return record(event.response);
    }
  }
  throw new Error("Provider stream closed before response.completed");
}

type SyntheticUpstream = (request: Readonly<{ model: string; effort: string; prompt: string; signal: AbortSignal }>) => Promise<Readonly<{ model: string; effort: string; text: string }>>;

async function responseText(binding: CodexReviewBinding, prompt: string, effort: string, signal: AbortSignal,
  syntheticUpstream?: SyntheticUpstream, reportDiagnostic?: (reason: ReviewDiagnosticReason) => void): Promise<string> {
  if (syntheticUpstream) {
    const response = await syntheticUpstream({ model: binding.model, effort, prompt, signal });
    if (response.model !== binding.model) reportDiagnostic?.("provider-model-mismatch");
    requireMatch(response.model === binding.model && response.effort === effort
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
      reasoning: { effort }, max_output_tokens: 8_192, ...(binding.serviceTier ? { service_tier: binding.serviceTier } : {}) }),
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
        const next = await reader.read();
        if (next.done) { return; }
        yield next.value;
      }
    } finally { await reader.cancel(); }
  }
  const mediaType = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  const result = mediaType === "text/event-stream" ? await readCompletedResponseEvent(chunks())
    : record(JSON.parse(await readBounded(chunks(), UPSTREAM_LIMIT)));
  if (result.model !== binding.model) reportDiagnostic?.("provider-model-mismatch");
  requireMatch(result.model === binding.model && result.status === "completed" && Array.isArray(result.output));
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

function verifyUserInput(payload: Record<string, unknown>, prompt: string, model: string, effort: string, seeded: boolean): void {
  requireMatch(payload.model === model && record(payload.reasoning).effort === effort && Array.isArray(payload.input),
    "Unexpected relay model, effort or input");
  const users = payload.input.map(record).filter(item => item.role === "user");
  const content = users.flatMap(user => Array.isArray(user.content) ? user.content : []);
  const texts = content.map(record);
  const supplied = texts.filter(item => item.type === "input_text" && item.text === prompt);
  const hostContext = /^<environment_context>\s*<current_date>\d{4}-\d{2}-\d{2}<\/current_date>\s*<timezone>[^\s<]+<\/timezone>\s*<\/environment_context>$/u;
  requireMatch(users.length > 0 && users.every(user => Array.isArray(user.content)) && supplied.length === 1
    && texts.filter(item => item.text === BOOTSTRAP_PROMPT).length === 1
    && texts.every(item => item.type === "input_text" && (item.text === prompt || (seeded && item.text === BOOTSTRAP_PROMPT) || item.text === "" || (typeof item.text === "string" && hostContext.test(item.text)))),
  "Unexpected non-frozen context in Codex relay request");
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
  if (!isAbsolute(binding.executable) || !/^[a-f0-9]{64}$/.test(binding.executableSha256)
    || await realpath(binding.executable) !== binding.executable
    || await hashCodexReviewExecutable(binding.executable, signal) !== binding.executableSha256) { return undefined; }
  const handle = await open(binding.executable, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const header = Buffer.alloc(256);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const shebang = header.subarray(0, bytesRead).toString("utf8").split(/\r?\n/u, 1)[0];
    return codexReviewExecutableLaunch(binding.executable, shebang);
  } finally {
    await handle.close();
  }
}

export async function hashCodexReviewExecutable(executable: string, signal?: AbortSignal): Promise<string> {
  const maxBytes = 512 * 1024 * 1024;
  signal?.throwIfAborted();
  const handle = await open(executable, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  const hash = createHash("sha256");
  try {
    const before = await handle.stat();
    requireMatch(before.isFile() && before.size > 0 && before.size <= maxBytes);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    for (let offset = 0; offset < before.size;) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      requireMatch(bytesRead > 0);
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    signal?.throwIfAborted();
    const after = await handle.stat();
    requireMatch(before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs);
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

export function createCodexReviewTransport(input: CodexReviewBinding,
  options: Readonly<{ beforeFork: (signal: AbortSignal, reportDiagnostic?: (reason: ReviewDiagnosticReason) => void) => Promise<boolean>; syntheticUpstream?: SyntheticUpstream;
    onProbeError?: (error: unknown) => void; onRelayError?: (error: unknown) => void }>): VerifiedCodexReviewTransport {
  const binding = Object.freeze({ ...input });
  return {
    async openVerifiedSession(route, signal, reportDiagnostic) {
      const effort = EFFORTS[route.thinking];
      if (signal.aborted) return undefined;
      if (process.platform !== "darwin") { reportDiagnostic?.("unsupported-platform"); return undefined; }
      if (route.cli !== "codex" || binding.provider !== "openai-api-key"
        || !binding.apiKey || !effort || !isCloneReviewId(route.mainSessionId) || route.mainSessionId !== binding.mainSessionId
        || route.model !== binding.model || route.thinking !== binding.thinking
        || route.configDigest !== codexReviewConfigDigest(binding)) { reportDiagnostic?.("unverified-route"); return undefined; }
      const startup = within(signal, STARTUP_LIMIT_MS);
      const lifetime = within(signal, CLONE_REVIEW_TIME_MAX_MS);
      let scratch: string | undefined;
      let child: ReturnType<typeof spawn> | undefined;
      const token = randomUUID();
      let prompt: string | undefined;
      let answer: string | undefined;
      let relayPhase: "closed" | "seed" | "review" = "closed";
      let stderr = "";
      let probeStage: TransportStep = "verify-executable";
      const closed = lifetime.controller.signal;
      const server = createServer((request, response) => {
        void (async () => {
          let relayFailure: ReviewDiagnosticReason = "relay-input-invalid";
          try {
            requireMatch(!closed.aborted && relayPhase !== "closed" && request.method === "POST"
              && request.url === "/v1/responses" && request.headers.authorization === `Bearer ${token}`);
            const seed = relayPhase === "seed";
            relayPhase = "closed";
            const input = seed ? BOOTSTRAP_PROMPT : prompt;
            requireMatch(input !== undefined);
            verifyUserInput(record(JSON.parse(await readBounded(request, WIRE_LIMIT))), input, binding.model, seed ? "none" : effort, !seed);
            requireMatch(!closed.aborted);
            relayFailure = "provider-response-invalid";
            answer = seed ? BOOTSTRAP_RESPONSE : await responseText(binding, input, effort, closed, options.syntheticUpstream,
              reason => { relayFailure = reason; });
            if (closed.aborted) { return; }
            response.writeHead(200, { "content-type": "text/event-stream" });
            response.end(modelEvents(binding.model, answer));
          } catch (error) {
            if (!closed.aborted && !signal.aborted) reportDiagnostic?.(relayFailure);
            options.onRelayError?.(error);
            response.writeHead(400).end();
          }
        })();
      });
      server.on("error", () => lifetime.controller.abort());
      const removeScratch = () => scratch && void rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      closed.addEventListener("abort", () => {
        lifetime.dispose();
        server.close();
        server.closeAllConnections();
        if (child) { child.stdin?.destroy(); child.kill("SIGKILL"); }
        else { removeScratch(); }
      }, { once: true });
      const failStartup = () => lifetime.controller.abort();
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
          `model_providers.${provider}={name="review-relay",base_url="http://${LOOPBACK}:${port}/v1",env_key="LOOPPLUS_RELAY_TOKEN",wire_api="responses",supports_websockets=false}`];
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
        let seedTurnId: unknown;
        let seedInputObserved = false;
        let seedOutputObserved = false;
        for (;;) {
          const frame = (await frames.next()).value;
          requireMatch(frame && !closed.aborted);
          if (frame.id !== undefined) {
            requireMatch(frame.id === 3 && seedTurnId === undefined);
            seedTurnId = record(record(frame.result).turn).id;
            requireMatch(isCloneReviewId(seedTurnId));
          } else if (frame.method === "item/completed" || frame.method === "turn/completed") {
            const params = record(frame.params);
            requireMatch(params.threadId === seedId);
            if (frame.method === "item/completed") {
              const item = record(params.item);
              if (item.type === "userMessage") {
                const content = Array.isArray(item.content) ? item.content.map(record) : [];
                seedInputObserved = content.length === 1 && content[0].type === "text" && content[0].text === BOOTSTRAP_PROMPT;
              } else {
                requireMatch(item.type === "agentMessage" && item.text === BOOTSTRAP_RESPONSE && !seedOutputObserved);
                seedOutputObserved = true;
              }
            } else {
              const turn = record(params.turn);
              const seedError = turn.error && typeof turn.error === "object" ? record(turn.error) : undefined;
              requireMatch(turn.id === seedTurnId && turn.status === "completed" && seedInputObserved && seedOutputObserved,
                `incomplete sanitized fork seed (${String(turn.status)}, ${seedInputObserved}, ${seedOutputObserved}, ${String(seedError?.code)})`);
              break;
            }
          }
        }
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
        requireMatch(!closed.aborted && await options.beforeFork(closed, reportDiagnostic), "Codex review binding changed before fork");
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
          && forked.model === binding.model && forked.modelProvider === provider && forked.reasoningEffort === effort);
        startup.dispose();
        let used = false;
        return {
          sessionId, route: Object.freeze({ ...route }), confinement: "frozen-input-only/no-writes", lifecycle: "fresh-ephemeral",
          approvals: "never", dispose: failStartup,
          async *finalResponse(inputPrompt, reviewSignal) {
            let reviewStage: TransportStep = "review-turn-start";
            if (used || closed.aborted || reviewSignal.aborted || Buffer.byteLength(inputPrompt) > PROMPT_LIMIT) {
              if (!reviewSignal.aborted && !signal.aborted) reportDiagnostic?.(reviewStage);
              throw new Error("Invalid Codex review turn");
            }
            used = true;
            reviewSignal.addEventListener("abort", failStartup, { once: true });
            try {
              prompt = inputPrompt;
              relayPhase = "review";
              answer = undefined;
              send({ id: 5, method: "turn/start", params: { threadId: sessionId, input: [{ type: "text", text: prompt, text_elements: [] }],
                environments: [], approvalPolicy: "never", model: binding.model, effort, serviceTier: binding.serviceTier } });
              let turnId: unknown;
              let final: string | undefined;
              for (;;) {
                const frame = (await frames.next()).value;
                requireMatch(frame && !closed.aborted);
                if (frame.id !== undefined) {
                  requireMatch(frame.id === 5 && turnId === undefined);
                  turnId = record(record(frame.result).turn).id;
                  requireMatch(isCloneReviewId(turnId));
                  reviewStage = "review-turn-response";
                } else if (frame.method === "item/completed" || frame.method === "turn/completed") {
                  const params = record(frame.params);
                  requireMatch(params.threadId === sessionId);
                  if (frame.method === "item/completed") {
                    const item = record(params.item);
                    requireMatch(params.turnId === turnId && typeof turnId === "string");
                    if (item.type === "userMessage") { continue; }
                    requireMatch(item.type === "agentMessage" && typeof item.text === "string" && final === undefined);
                    final = item.text;
                  } else {
                    const turn = record(params.turn);
                    requireMatch(turn.id === turnId && turn.status === "completed" && final !== undefined && final === answer,
                      "Codex turn did not complete with the relayed reviewer response");
                    yield Buffer.from(final);
                    return;
                  }
                }
              }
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
