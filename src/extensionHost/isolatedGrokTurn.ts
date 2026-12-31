import { spawn } from "cross-spawn";
import { createCliProcessPolicy } from "../cli/cliProcessPolicy";
import { requestChildShutdown } from "../interactive/codexRunnerProcess";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import type { GrokReviewIdentity } from "../interactive/grokReviewProvider";
import { readBounded } from "./loopPlusReviewProvider";

const WIRE_LIMIT = 4 * 1024 * 1024;

// The CLI also requests session titles and summaries. Answer those locally. Only an
// exact user turn in the expected seed/fork history may claim the single provider call.
export function query(prompt: string) { return `<user_query>\n${prompt}\n</user_query>`; }

export function streamText(model: string, answer: string) {
  const base = { id: randomUUID(), created: Math.floor(Date.now() / 1000), object: "chat.completion.chunk", model };
  const chunks = [{ delta: { role: "assistant", content: answer }, finish_reason: null }, { delta: {}, finish_reason: "stop" }];
  return chunks.map(choice => "data: " + JSON.stringify({ ...base, choices: [{ index: 0, ...choice }] }) + "\n\n").join("") + "data: [DONE]\n\n";
}

export function isolatedGrokEnvironment(root: string, cwd: string): NodeJS.ProcessEnv {
  const home = join(root, "home");
  const env: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home, GROK_HOME: join(home, ".grok"), PWD: cwd,
    XDG_CONFIG_HOME: home, XDG_CACHE_HOME: home, XDG_DATA_HOME: home, APPDATA: home, LOCALAPPDATA: home,
    TMPDIR: root, TEMP: root, TMP: root, NO_PROXY: "127.0.0.1" };
  for (const key of ["PATH", "SystemRoot", "ComSpec", "PATHEXT", "LANG"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export type GrokProcess = { identity: Pick<GrokReviewIdentity, "executable" | "model" | "wireModel" | "effort">; cwd: string; env: NodeJS.ProcessEnv; systemPrompt: string; signal: AbortSignal };

export async function nativeTurn(process: GrokProcess, args: string[], session: string, prompt: string): Promise<string> {
  const { identity: { executable, model, wireModel, effort }, cwd, env, systemPrompt, signal } = process;
  signal.throwIfAborted();
  const flags = ["--no-auto-update", "--no-memory", "--permission-mode", "dontAsk", "--deny", "*", "--no-subagents",
    "--disable-web-search", "--system-prompt-override", systemPrompt, "--model", model, "--reasoning-effort", effort, "--output-format", "stream-json", ...args, "-p"];
  const child = spawn(executable, flags, createCliProcessPolicy().spawnOptions(executable, { cwd, baseEnvironment: env }));
  const closed = once(child, "close");
  const stop = () => requestChildShutdown(child, "terminate");
  signal.addEventListener("abort", stop, { once: true });
  child.stderr?.resume();
  child.stdin!.on("error", stop);
  child.stdin!.end(prompt);
  try {
    const [stdout, [code]] = await Promise.all([readBounded(child.stdout!, WIRE_LIMIT), closed]);
    signal.throwIfAborted();
    const frames = stdout.trim().split(/\r?\n/u).map(line => JSON.parse(line));
    const init = frames[0];
    const result = frames[frames.length - 1];
    if (code !== 0 || frames.some(frame => frame.session_id !== session) || init?.type !== "system" || init.subtype !== "init"
      || init.cwd !== cwd || (init.model !== model && init.model !== wireModel) || result?.type !== "result"
      || result.subtype !== "success" || result.is_error !== false || typeof result.result !== "string") {
      throw new Error("Grok 未确认独立会话或回执。");
    }
    return result.result;
  } finally {
    signal.removeEventListener("abort", stop);
    if (child.exitCode === null && child.signalCode === null) stop();
    await closed.catch(() => undefined);
  }
}
