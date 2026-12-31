import { Socket } from "node:net";
import { relative } from "node:path";
import {
  LOOP_PEER_MAX_REQUEST_BYTES, LOOP_PEER_MAX_RESPONSE_BYTES, LOOP_PEER_TOOL_DESCRIPTION, LOOP_PEER_TOOL_SCHEMA,
  loopPeerFailure,
} from "../loopPeerCommunication";
import { appendLoopPeerCapabilityPrompt } from "../loopPromptBuilders";
import { PI_LOOP_PEER_FD, PI_LOOP_PEER_TOOL, receivePiLoopPeerFrames } from "./piLoopPeerPipe";

type Context = { sessionManager: { getSessionId: () => string } };
type PiExtensionApi = {
  registerTool(definition: {
    name: string; label: string; description: string; parameters: typeof LOOP_PEER_TOOL_SCHEMA;
    execute: (_id: string, params: unknown, signal?: AbortSignal) => Promise<{
      content: { type: "text"; text: string }[]; details: Record<string, never>;
    }>;
  }): void;
  getActiveTools(): string[];
  getAllTools(): { name: string; sourceInfo?: { path?: string } }[];
  on(event: "session_start" | "context" | "session_shutdown", listener: (_event: unknown, ctx: Context) => void | Promise<void>): void;
  on(event: "before_agent_start", listener: (event: { systemPrompt: string }, ctx: Context) => Promise<{ systemPrompt: string } | undefined>): void;
};

export default function registerPiLoopPeerTool(pi: PiExtensionApi): void {
  let pipe: Socket;
  try {
    pipe = new Socket({ fd: PI_LOOP_PEER_FD, readable: true, writable: true });
  } catch {
    return;
  }
  pipe.unref();
  let sequence = 0;
  let available = false;
  let sessionId: string | undefined;
  let boundTurn = false;
  const pending = new Map<number, (result: unknown) => void>();
  receivePiLoopPeerFrames(pipe, LOOP_PEER_MAX_RESPONSE_BYTES, ({ id, result }) => {
    if (typeof id === "number") pending.get(id)?.(result);
  }, () => {
    available = false;
    for (const finish of pending.values()) finish(undefined);
  });
  function exchange(method: string, fields: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (pipe.destroyed || signal?.aborted || !sessionId) return Promise.resolve(undefined);
    const id = ++sequence;
    const frame = JSON.stringify({ id, method, sessionId, ...fields }) + "\n";
    if (Buffer.byteLength(frame) > LOOP_PEER_MAX_REQUEST_BYTES || pipe.writableLength > LOOP_PEER_MAX_REQUEST_BYTES) {
      return Promise.resolve(undefined);
    }
    return new Promise(resolve => {
      const finish = (result: unknown) => {
        pending.delete(id);
        clearTimeout(timeout);
        signal?.removeEventListener("abort", cancel);
        resolve(result);
      };
      const cancel = () => finish(undefined);
      const timeout = setTimeout(() => pipe.destroy(), 2000);
      pending.set(id, finish);
      signal?.addEventListener("abort", cancel, { once: true });
      pipe.write(frame);
    });
  }
  const isActive = () => {
    const source = pi.getAllTools().find(tool => tool.name === PI_LOOP_PEER_TOOL)?.sourceInfo?.path;
    return Boolean(source && relative(source, __filename) === "" && pi.getActiveTools().includes(PI_LOOP_PEER_TOOL));
  };
  const update = async (context: Context) => {
    const active = context.sessionManager.getSessionId() === sessionId && isActive();
    available = await exchange("availability", { active }) === true;
  };
  pi.registerTool({
    name: PI_LOOP_PEER_TOOL,
    label: "成员通信",
    description: LOOP_PEER_TOOL_DESCRIPTION,
    parameters: LOOP_PEER_TOOL_SCHEMA,
    async execute(_id, request, signal) {
      const result = (available && isActive() ? await exchange("exchange", { request }, signal) : undefined)
        ?? loopPeerFailure("channel-unavailable");
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: {} };
    },
  });
  pi.on("session_start", async (_event, context) => {
    sessionId = context.sessionManager.getSessionId();
    await exchange("discover", { active: isActive() });
  });
  pi.on("before_agent_start", async ({ systemPrompt }, context) => {
    boundTurn = true;
    await update(context);
    return available ? { systemPrompt: appendLoopPeerCapabilityPrompt(systemPrompt, PI_LOOP_PEER_TOOL) } : undefined;
  });
  pi.on("context", async (_event, context) => {
    if (boundTurn && available !== isActive()) await update(context);
  });
  pi.on("session_shutdown", () => { pipe.destroy(); });
}
