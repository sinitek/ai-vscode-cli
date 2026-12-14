import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ThinkingMode } from "../cli/types";
import type { BindingReporter } from "../interactive/codexReviewBindingTrace";
import { isPiThinkingLevel, type PiThinkingLevel } from "../config/piConfig";
import { validatePiNativeDocument, type PiJsonObject } from "../config/piNativeDocument";
import { PiInteractiveRunner, type PiModel, type PiRunnerOptions, type PiState } from "../interactive/piRunner";
import type { PiRpcRecord } from "../interactive/piRpcClient";
import {
  CLONE_REVIEW_OUTPUT_MAX_BYTES, CLONE_REVIEW_READY_PROMPT, CLONE_REVIEW_READY_RESPONSE,
  isCloneReviewId, type CloneReviewRoute,
} from "../loopplusclonereview";
import { reviewWithEvidence, type BatchEvidenceReader } from "./loopPlusReviewEvidence";
import type { TransportStep, ReviewDiagnosticReason } from "./loopplusclonereviewdiagnostics";
import type { VerifiedCloneReviewTransport } from "./loopplusclonereviewrunner";

export type PiReviewLaunch = Readonly<{
  command: string;
  agentDir: string;
  cwd: string;
  configId: string | null;
  selectedModel: string | null;
  thinkingMode: ThinkingMode;
}>;

export type PiReviewBinding = Readonly<{
  launch: PiReviewLaunch;
  route: CloneReviewRoute;
  model: PiModel;
  thinking: PiThinkingLevel;
  uiSessionId: string;
  sessionFile: string;
  profileFingerprint: string;
}>;

const bindings = new WeakMap<PiInteractiveRunner, PiReviewBinding>();

async function readOptionalConfig(agentDir: string, name: string) {
  try { return JSON.parse(await readFile(join(agentDir, name), "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function usesConfigCommand(value: unknown): boolean {
  if (typeof value === "string") return value.startsWith("!");
  return value !== null && typeof value === "object" && Object.values(value).some(usesConfigCommand);
}

async function readProfile(agentDir: string, provider: string) {
  const document = await readOptionalConfig(agentDir, "models.json");
  const providers = document === undefined ? undefined : validatePiNativeDocument("models", document).providers as PiJsonObject | undefined;
  const models = providers && Object.prototype.hasOwnProperty.call(providers, provider) ? { providers: { [provider]: providers[provider] } } : undefined;
  const credential = (await readOptionalConfig(agentDir, "auth.json"))?.[provider];
  // OAuth refreshes can rotate the main credential. Pi also supports !command
  // credentials and headers, which must never execute inside a reviewer.
  if (usesConfigCommand(models) || credential !== undefined &&
    (credential?.type !== "api_key" || typeof credential.key !== "string" || usesConfigCommand(credential))) {
    throw new Error("Pi 档案无法用于隔离验收。");
  }
  const auth = credential === undefined ? undefined : { [provider]: credential };
  const fingerprint = createHash("sha256").update(JSON.stringify([models, auth])).digest("hex");
  return { models, auth, fingerprint };
}

function isIdle(state: PiState): boolean {
  return !state.isStreaming && !state.isCompacting && state.pendingMessageCount === 0;
}

function matchesModel(state: PiState, binding: PiReviewBinding): boolean {
  return state.thinkingLevel === binding.thinking && isDeepStrictEqual(state.model, binding.model);
}

export function piCompletedAssistantText(message: PiRpcRecord | undefined): string {
  if (message?.role !== "assistant" || message.stopReason !== "stop" || !Array.isArray(message.content)
    || message.content.some(part => part?.type === "toolCall")) return "";
  return message.content.flatMap(part => part?.type === "text" && typeof part.text === "string" ? [part.text] : []).join("");
}

export async function recordPiReviewBinding(runner: PiInteractiveRunner, launch: PiReviewLaunch,
  session: { uiSessionId: string; nativeSessionId: string; sessionFile?: string | null }, isCurrent: () => boolean): Promise<void> {
  let next: PiReviewBinding | undefined;
  try {
    const state = await runner.getState();
    const { model, thinkingLevel, sessionFile } = state;
    if (state.sessionId === session.nativeSessionId && sessionFile && sessionFile === session.sessionFile
      && isAbsolute(sessionFile) && isIdle(state)
      && isCloneReviewId(model?.provider) && isCloneReviewId(model?.id) && isPiThinkingLevel(thinkingLevel)) {
      const modelRef = `${model.provider}/${model.id}`;
      if (launch.selectedModel && launch.selectedModel !== modelRef && launch.selectedModel !== model.id) {
        throw new Error("Pi 主任务的原生模型与所选模型不一致。");
      }
      const { fingerprint } = await readProfile(launch.agentDir, model.provider);
      next = {
        launch: { ...launch, cwd: await realpath(launch.cwd) }, uiSessionId: session.uiSessionId,
        route: { cli: "pi", configId: randomUUID(), mainSessionId: state.sessionId, model: modelRef, thinking: launch.thinkingMode },
        model, thinking: thinkingLevel, sessionFile, profileFingerprint: fingerprint,
      };
    }
  } catch { /* An unverifiable native configuration falls back to main review. */ }
  if (!isCurrent()) return;
  const previous = bindings.get(runner);
  if (!next) { bindings.delete(runner); return; }
  if (previous && isDeepStrictEqual(previous, { ...next, route: { ...next.route, configId: previous.route.configId } })) return;
  bindings.set(runner, next);
}

export function readPiReviewBinding(runner: PiInteractiveRunner | null): PiReviewBinding | undefined {
  return runner?.status.kind === "ready" ? bindings.get(runner) : undefined;
}

export async function verifyPiReviewBinding(runner: PiInteractiveRunner, binding: PiReviewBinding): Promise<boolean> {
  try {
    const state = await runner.getState();
    return matchesModel(state, binding) && state.sessionId === binding.route.mainSessionId && state.sessionFile === binding.sessionFile
      && (await readProfile(binding.launch.agentDir, binding.model.provider)).fingerprint === binding.profileFingerprint
      && readPiReviewBinding(runner) === binding;
  } catch { return false; }
}

function requireReviewState(condition: unknown): asserts condition {
  if (!condition) throw new Error("Pi 未确认隔离验收会话或回执。");
}

type PiReviewRunner = Pick<PiInteractiveRunner, "start" | "getState" | "dispose" | "cloneSession" | "onEvent" | "prompt"
  | "setAutoCompaction" | "setAutoRetry">;

export function createPiReviewTransport(binding: PiReviewBinding, options: {
  beforeFork: (signal: AbortSignal, report?: BindingReporter) => Promise<boolean>;
  readEvidence?: BatchEvidenceReader;
  createRunner?: (options: PiRunnerOptions) => PiReviewRunner;
}): VerifiedCloneReviewTransport {
  return {
    async openVerifiedSession(route, signal, report, verifyForkBinding) {
      if (signal.aborted || !isDeepStrictEqual(route, binding.route)) return;
      let stage: TransportStep = "prepare-scratch";
      let root: string | undefined;
      let runner: PiReviewRunner | undefined;
      let disposal: Promise<void> | undefined;
      const dispose = () => {
        signal.removeEventListener("abort", dispose);
        return disposal ??= (async () => {
          try { await runner?.dispose(); }
          finally { if (root) await rm(root, { recursive: true, force: true, maxRetries: 3 }); }
        })().catch(() => report?.("failed"));
      };
      try {
        const profile = await readProfile(binding.launch.agentDir, binding.model.provider);
        requireReviewState(profile.fingerprint === binding.profileFingerprint);
        root = await mkdtemp(join(await realpath(tmpdir()), "loopplus-pi-review-"));
        const cwd = join(root, "workspace");
        const agentDir = join(root, "agent");
        const sessions = join(root, "sessions");
        await Promise.all([mkdir(cwd), mkdir(agentDir, { mode: 0o700 }), mkdir(sessions)]);
        if (profile.models !== undefined) await writeFile(join(agentDir, "models.json"), JSON.stringify(profile.models), { mode: 0o600 });
        if (profile.auth !== undefined) await writeFile(join(agentDir, "auth.json"), JSON.stringify(profile.auth), { mode: 0o600 });
        signal.throwIfAborted();
        signal.addEventListener("abort", dispose, { once: true });
        const runnerOptions: PiRunnerOptions = {
          command: binding.launch.command, cwd,
          args: ["--agent-dir", agentDir, "--session-dir", sessions, "--no-approve", "--offline", "--no-tools", "--no-extensions",
            "--no-mcp", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-themes",
            "--system-prompt", "你是 Loop+ 只读验收员。仅根据本轮冻结材料和宿主按需返回的证据验收，按要求输出回执。",
            "--model", route.model, "--thinking", binding.thinking],
          env: { ...process.env, HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root, XDG_DATA_HOME: root, XDG_CACHE_HOME: root,
            APPDATA: root, LOCALAPPDATA: root, TMPDIR: root, TEMP: root, TMP: root },
        };
        const reviewer = runner = options.createRunner?.(runnerOptions) ?? new PiInteractiveRunner(runnerOptions);
        const validSession = (state: PiState) => {
          const path = state.sessionFile && isAbsolute(state.sessionFile) && relative(sessions, state.sessionFile);
          return isCloneReviewId(state.sessionId) && state.sessionId !== route.mainSessionId && !!path
            && path !== ".." && !path.startsWith("../") && !path.startsWith("..\\") && !isAbsolute(path)
            && isIdle(state) && matchesModel(state, binding);
        };
        const sameSession = (state: PiState, expected: PiState) => validSession(state)
          && state.sessionId === expected.sessionId && state.sessionFile === expected.sessionFile;
        const ask = async (prompt: string, expected: PiState) => {
          signal.throwIfAborted();
          requireReviewState(sameSession(await reviewer.getState(), expected));
          signal.throwIfAborted();
          let final = "";
          let invalid = false;
          const unsubscribe = reviewer.onEvent((event) => {
            if ((typeof event.type === "string" && event.type.startsWith("tool_execution_")) || event.type === "extension_ui_request") {
              invalid = true;
              void dispose();
            }
            if (event.type === "message_end" && (event.message as PiRpcRecord | undefined)?.role === "assistant") {
              final = piCompletedAssistantText(event.message as PiRpcRecord);
            }
          });
          try {
            const result = await reviewer.prompt(prompt);
            signal.throwIfAborted();
            requireReviewState(result.disposition === "started" && !invalid && final.trim() && Buffer.byteLength(final) <= CLONE_REVIEW_OUTPUT_MAX_BYTES);
            return final;
          } finally { unsubscribe(); }
        };
        stage = "thread-seed-start";
        const seed = await reviewer.start();
        requireReviewState(validSession(seed) && seed.messageCount === 0);
        await reviewer.setAutoCompaction(false);
        await reviewer.setAutoRetry(false);
        stage = "thread-seed-turn";
        requireReviewState((await ask(CLONE_REVIEW_READY_PROMPT, seed)).trim() === CLONE_REVIEW_READY_RESPONSE);
        const saved = await reviewer.getState();
        // Pi may record a system message alongside the single handshake turn.
        requireReviewState(sameSession(saved, seed) && (saved.messageCount === 2 || saved.messageCount === 3));
        stage = "thread-fork-binding-check";
        const check = (reporter?: BindingReporter) => options.beforeFork(signal, reporter);
        requireReviewState(verifyForkBinding ? await verifyForkBinding(signal, check, report) : await check(report));
        signal.throwIfAborted();
        stage = "thread-fork";
        await reviewer.cloneSession();
        stage = "thread-fork-validate";
        const fork = await reviewer.getState();
        requireReviewState(validSession(fork) && fork.sessionId !== seed.sessionId && fork.sessionFile !== seed.sessionFile
          && fork.messageCount === saved.messageCount);
        stage = "ready-turn-response";
        requireReviewState((await ask(CLONE_REVIEW_READY_PROMPT, fork)).trim() === CLONE_REVIEW_READY_RESPONSE);
        requireReviewState(sameSession(await reviewer.getState(), fork));
        let used = false;
        return { sessionId: fork.sessionId, route, lifecycle: "fresh-ephemeral", confinement: "frozen-input-only/no-writes", approvals: "never", dispose,
          async *finalResponse(prompt, turnSignal, _reportCount, slot) {
            requireReviewState(!used && !disposal && !signal.aborted && !turnSignal.aborted);
            used = true;
            turnSignal.addEventListener("abort", dispose, { once: true });
            try {
              const reply = await reviewWithEvidence(prompt, async (text) => {
                turnSignal.throwIfAborted();
                if (slot && (!slot.current() || slot.request.signal.aborted)) throw new Error("本轮验收已失效。");
                return ask(text, fork);
              }, slot, options.readEvidence);
              requireReviewState(sameSession(await reviewer.getState(), fork));
              turnSignal.throwIfAborted();
              yield Buffer.from(reply, "utf8");
            } finally {
              turnSignal.removeEventListener("abort", dispose);
              await dispose();
            }
          },
        };
      } catch {
        const reason: ReviewDiagnosticReason = signal.aborted ? "cancelled" : stage;
        report?.(reason);
        await dispose();
        return undefined;
      }
    },
  };
}
