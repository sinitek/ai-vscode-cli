import {
  LOOP_PEER_MCP_NAME,
  LOOP_PEER_MCP_TOOL,
  LOOP_PEER_TOOL_DESCRIPTION,
  loopPeerFailure,
  type LoopPeerResponse,
} from "../loopPeerCommunication";

type ClaudePeerSdk = {
  createSdkMcpServer: (options: { name: string; version: string; tools: unknown[] }) => unknown;
  tool: (
    name: string,
    description: string,
    inputSchema: Record<string, unknown>,
    handler: (request: unknown) => Promise<{ content: { type: "text"; text: string }[] }>,
  ) => unknown;
};
type ClaudePeerZod = {
  enum: (values: readonly string[]) => unknown;
  string: () => { optional: () => unknown };
  array: (schema: unknown) => unknown;
  union: (schemas: unknown[]) => { optional: () => unknown };
};
type HookResult = { continue: true; hookSpecificOutput?: { hookEventName: string; additionalContext: string } };
type HookMatcher = { hooks: Array<() => Promise<HookResult>> };
type ClaudePeerHooks = {
  UserPromptSubmit: HookMatcher[];
  PreToolUse: HookMatcher[];
  PostToolUse: HookMatcher[];
};

export type ClaudeLoopPeerLaunch = Readonly<{
  execute: (request: unknown) => LoopPeerResponse;
  isCurrent: () => boolean;
  setAvailable: (available: boolean) => void;
  subscribeInboxWake: (notify: () => void) => () => void;
  markInboxWakeDelivered: () => void;
}>;

export type ClaudeLoopPeerSession = Readonly<{
  mcpServers: Record<string, unknown>;
  hooks: ClaudePeerHooks;
  waitUntilReady: () => Promise<boolean>;
  observeSystemMessage: (message: unknown) => void;
  dispose: () => void;
}>;

const REMINDER = "当前子任务收到新的成员通信。请使用当前回合的成员通信工具查收收件箱，继续本次任务。";
export const CLAUDE_LOOP_PEER_SDK_TOOL_NAME = `mcp__${LOOP_PEER_MCP_NAME}__${LOOP_PEER_MCP_TOOL}`;

export function createClaudeLoopPeerSession(sdk: ClaudePeerSdk, z: ClaudePeerZod, launch: ClaudeLoopPeerLaunch): ClaudeLoopPeerSession {
  let disposed = false;
  let reminderPending = false;
  let resolveReady: (ready: boolean) => void = () => {};
  let readySettled = false;
  const ready = new Promise<boolean>(resolve => { resolveReady = resolve; });
  const settleReady = (available: boolean): void => {
    if (readySettled) return;
    readySettled = true;
    resolveReady(available);
  };
  const stopListening = launch.subscribeInboxWake(() => {
    if (!disposed && launch.isCurrent()) reminderPending = true;
  });
  const takeReminder = (): string | undefined => {
    if (disposed || !reminderPending || !launch.isCurrent()) return undefined;
    reminderPending = false;
    launch.markInboxWakeDelivered();
    return REMINDER;
  };

  const inputSchema = {
    op: z.enum(["list", "inbox", "question", "reply", "notify", "ack", "progress"]),
    to: z.union([z.string(), z.array(z.string())]).optional(),
    requestId: z.string().optional(),
    text: z.string().optional(),
    questionId: z.string().optional(),
    throughMessageId: z.string().optional(),
  };
  const exchangeTool = sdk.tool(LOOP_PEER_MCP_TOOL, LOOP_PEER_TOOL_DESCRIPTION, inputSchema, async request => {
    const response = !disposed && launch.isCurrent()
      ? launch.execute(request)
      : loopPeerFailure("inactive-execution");
    return { content: [{ type: "text", text: JSON.stringify(response) }] };
  });
  const mcpServer = sdk.createSdkMcpServer({
    name: LOOP_PEER_MCP_NAME,
    version: "1.0.0",
    tools: [exchangeTool],
  });

  const hooks: ClaudePeerHooks = {
    UserPromptSubmit: [{ hooks: [async () => {
      const additionalContext = takeReminder();
      return additionalContext ? {
        continue: true,
        hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext },
      } : { continue: true };
    }] }],
    PreToolUse: [{ hooks: [async () => {
      const additionalContext = takeReminder();
      return additionalContext ? {
        continue: true,
        hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext },
      } : { continue: true };
    }] }],
    PostToolUse: [{ hooks: [async () => {
      const additionalContext = takeReminder();
      return additionalContext ? {
        continue: true,
        hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext },
      } : { continue: true };
    }] }],
  };

  return {
    mcpServers: { [LOOP_PEER_MCP_NAME]: mcpServer },
    hooks,
    waitUntilReady: () => ready,
    observeSystemMessage(message) {
      if (disposed) return;
      const init = message as { type?: unknown; subtype?: unknown; tools?: unknown; mcp_servers?: unknown };
      if (init?.type !== "system" || init.subtype !== "init") return;
      const hasTool = Array.isArray(init.tools) && init.tools.includes(CLAUDE_LOOP_PEER_SDK_TOOL_NAME);
      const server = Array.isArray(init.mcp_servers)
        ? init.mcp_servers.find((entry): entry is { name: string; status: string } => Boolean(entry)
          && typeof entry === "object" && "name" in entry && "status" in entry
          && typeof entry.name === "string" && typeof entry.status === "string"
          && entry.name === LOOP_PEER_MCP_NAME)
        : undefined;
      const available = launch.isCurrent() && hasTool && server?.status === "connected";
      launch.setAvailable(available);
      settleReady(available);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      settleReady(false);
      reminderPending = false;
      stopListening();
      launch.setAvailable(false);
    },
  };
}
