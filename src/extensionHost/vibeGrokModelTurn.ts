import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeGrokToml } from "../config/grokToml";
import { readGrokReviewProvider } from "../interactive/grokReviewProvider";
import { isolatedGrokEnvironment, nativeTurn, query, streamText } from "./isolatedGrokTurn";
import { grokResponseText, readBounded } from "./loopPlusReviewProvider";

// The local Chat Completions router advertises a -jw route but reports the
// underlying model on completion. Never rewrite the outbound selection.
export function vibeGrokResponseModels(provider: { url: string; backend: string; wireModel: string }): readonly string[] {
  const { wireModel } = provider;
  if (provider.backend === "chat_completions" && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(provider.url).hostname)
    && wireModel.length > 3 && wireModel.endsWith("-jw")) return [wireModel, wireModel.slice(0, -3)];
  return [wireModel];
}

type ModelTurn = {
  executable: string;
  model: string;
  effort: string;
  prompt: string;
  signal: AbortSignal;
  beforeSend(sessionId: string): Promise<void>;
};

/**
 * Establish a fresh native session on an empty local turn. Only the host owns
 * the provider credential and sends the approved text. The isolated CLI gets
 * nonce prompts and plain text replies, never a provider tool invocation.
 */
export async function runVibeGrokModelTurn(input: ModelTurn): Promise<string> {
  const { executable, model, effort, signal } = input;
  signal.throwIfAborted();
  const provider = await readGrokReviewProvider(model);
  if (!provider) throw Object.assign(new Error("Grok 当前模型没有可核验的服务配置。"), { code: "INVALID_OPTION" });
  const { wireModel } = provider;
  const session = randomUUID();
  const token = randomUUID();
  const seed = "Initialize isolated session " + session;
  const requestText = "Answer authorized request " + randomUUID();
  const systemPrompt = "Isolated model-only session " + session;
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  const closed = lifetime.signal;
  let phase: "init" | "answer" = "init";
  let claimed = false;
  let answer: string | undefined;
  let failure: unknown;
  const server = createServer(async (req, res) => {
    if (closed.aborted || req.method !== "POST" || req.url !== "/v1/chat/completions"
      || req.headers.authorization !== "Bearer " + token) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = JSON.parse(await readBounded(req, 4 * 1024 * 1024));
      const messages: { role: string; content: unknown }[] = body.messages;
      const users = messages.filter(m => m.role === "user");
      const expected = phase === "init" ? seed : requestText;
      let text = "OK"; // Grok's ancillary title and summary requests stay local.
      const sourceMatches = phase === "init"
        ? messages.some(m => m.role === "system" && typeof m.content === "string" && m.content.includes(systemPrompt))
        : users.some(m => m.content === query(seed));
      if (sourceMatches && users.at(-1)?.content === query(expected)) {
        if (claimed || body.model !== wireModel || body.reasoning_effort !== effort) {
          throw new Error("Grok 独立会话、模型或思考力度不匹配。");
        }
        claimed = true;
        if (phase === "answer") {
          const active = await readGrokReviewProvider(model);
          if (!active || active.providerIdentity !== provider.providerIdentity || active.apiKey !== provider.apiKey) {
            throw Object.assign(new Error("Grok 服务配置已变化。"), { code: "STALE_OPTIONS" });
          }
          closed.throwIfAborted();
          await input.beforeSend(session);
          closed.throwIfAborted();
          text = await grokResponseText(provider, vibeGrokResponseModels(provider), input.prompt, effort, closed);
          answer = text;
        }
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" }).end(streamText(wireModel, text));
    } catch (error) {
      failure ??= error;
      res.writeHead(400).end();
      stop();
    }
  });
  server.on("error", stop);
  const root = await mkdtemp(join(await realpath(tmpdir()), "vibe-grok-"));
  signal.addEventListener("abort", stop, { once: true });
  try {
    signal.throwIfAborted();
    const cwd = join(root, "workspace");
    const env = isolatedGrokEnvironment(root, cwd);
    await mkdir(cwd);
    await mkdir(env.GROK_HOME!, { recursive: true, mode: 0o700 });
    server.listen(0, "127.0.0.1");
    await once(server, "listening", { signal: closed });
    const { port } = server.address() as AddressInfo;
    const config = serializeGrokToml({ models: { default: model }, model: { [model]: {
      model: wireModel, api_backend: "chat_completions", api_key: token, base_url: "http://127.0.0.1:" + port + "/v1",
      reasoning_efforts: [{ value: effort, label: effort }],
    } } });
    if (!config.ok) throw new Error("无法生成 Grok 隔离配置。");
    await writeFile(join(env.GROK_HOME!, "config.toml"), config.content, { mode: 0o600 });
    const launch = { identity: { executable, model, wireModel, effort }, cwd, env, systemPrompt, signal: closed };
    if (await nativeTurn(launch, ["--session-id", session], session, seed) !== "OK" || !claimed) {
      throw new Error("Grok 未确认独立会话。");
    }
    phase = "answer";
    claimed = false;
    const result = await nativeTurn(launch, ["--resume", session], session, requestText);
    if (!claimed || !answer || result !== answer) throw new Error("Grok 独立会话与模型答复不匹配。");
    return result;
  } catch (error) {
    const reason = failure ?? error;
    if (reason instanceof Error && reason.message === "provider-model-mismatch") {
      throw Object.assign(new Error("Grok 服务回报的模型与所选模型不符，请核对模型映射。"), { code: "PROVIDER_MODEL_MISMATCH" });
    }
    throw reason;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
    server.close();
    server.closeAllConnections();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
