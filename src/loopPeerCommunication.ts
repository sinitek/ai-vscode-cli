import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as http from "node:http";
import type { Readable } from "node:stream";
import {
  createLoopPeerCommunicationStore, isLoopPeerMemberId, isLoopPeerMessageId,
  type LoopPeerIdentity, type LoopPeerProgress, type LoopPeerScope, type StoredLoopPeerMessage,
} from "./loopPeerCommunicationStore";
import { isPlainObject } from "./shared/jsonObject";

export type { LoopPeerProgress, LoopPeerScope } from "./loopPeerCommunicationStore";

export const LOOP_PEER_CHANNEL_ENV = "SINITEK_LOOP_PEER_CHANNEL";
export const LOOP_PEER_HOST = "127.0.0.1";
export const LOOP_PEER_ROUTE = "/v1/peer";
export const LOOP_PEER_MCP_NAME = "sinitek_loop_peer";
export const LOOP_PEER_MCP_TOOL = "exchange";
const LOOP_PEER_MCP_ROUTE = "/v1/peer/mcp";
const MCP_VERSIONS = ["2025-06-18", "2025-03-26"];

export const LOOP_PEER_TOOL_DESCRIPTION = "在同一 Loop 父任务内收发成员消息或更新业务进度。";
export const LOOP_PEER_TOOL_SCHEMA = {
  type: "object",
  required: ["op"],
  additionalProperties: false,
  properties: {
    op: { enum: ["list", "inbox", "question", "reply", "notify", "ack", "progress"] },
    to: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
    requestId: { type: "string" },
    text: { type: "string" },
    questionId: { type: "string" },
    throughMessageId: { type: "string" },
  },
};
const peerTool = {
  name: LOOP_PEER_MCP_TOOL,
  description: LOOP_PEER_TOOL_DESCRIPTION,
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: LOOP_PEER_TOOL_SCHEMA,
};
export const LOOP_PEER_MAX_REQUEST_BYTES = 32 * 1024;
export const LOOP_PEER_MAX_RESPONSE_BYTES = 1024 * 1024;
const MESSAGE_PAGE_SIZE = 20;
const CHANNEL_TIMEOUT_MS = 10_000;

type SubmittedText = { requestId: string; text: string };
export type LoopPeerRequest =
  | { op: "list" }
  | { op: "inbox" }
  | { op: "ack"; throughMessageId: string }
  | ({ op: "question"; to: string } & SubmittedText)
  | ({ op: "reply"; questionId: string } & SubmittedText)
  | ({ op: "notify"; to: readonly string[] } & SubmittedText)
  | ({ op: "progress" } & SubmittedText);

function readRequest(raw: unknown): LoopPeerRequest | undefined {
  if (!isPlainObject(raw)) return undefined;
  const keys = Object.keys(raw).length;
  const { op, throughMessageId, requestId, to, questionId } = raw;
  if (op === "list" || op === "inbox") return keys === 1 ? { op } : undefined;
  if (op === "ack") return keys === 2 && isLoopPeerMessageId(throughMessageId) ? { op, throughMessageId } : undefined;
  if (typeof requestId !== "string" || !/^[a-zA-Z0-9_.:-]{1,128}$/u.test(requestId) || typeof raw.text !== "string") return undefined;
  const text = raw.text.trim();
  if (!text || Buffer.byteLength(text) > 4096) return undefined;
  if (op === "progress" && keys === 3 && Buffer.byteLength(text) <= 480 && !/[\r\n\u2028\u2029]/u.test(text)) {
    return { op, requestId, text };
  }
  if (keys !== 4) return undefined;
  if (op === "question" && isLoopPeerMemberId(to)) return { op, to, requestId, text };
  if (op === "reply" && isLoopPeerMessageId(questionId)) return { op, questionId, requestId, text };
  if (op === "notify" && Array.isArray(to) && to.length > 0 && to.length <= 30 && to.every(isLoopPeerMemberId)) {
    return { op, to: [...new Set(to)].sort(), requestId, text };
  }
  return undefined;
}

export type LoopPeerAddress = Readonly<LoopPeerScope & LoopPeerIdentity>;
export type LoopPeerMember = { subtaskId: string; title: string };
export type LoopPeerMessage = Pick<StoredLoopPeerMessage, "id" | "kind" | "text" | "questionId" | "createdAt"> & {
  from: string;
};
export type LoopPeerMessageEvent = { message: LoopPeerMessage; recipients: readonly LoopPeerAddress[] };
export type LoopPeerConversation = LoopPeerScope & {
  progress: LoopPeerProgress[];
  messages: (Omit<LoopPeerMessage, "from"> & { fromSubtaskId: string; toSubtaskIds: string[] })[];
};

export type LoopPeerResult =
  | { op: "list"; peers: LoopPeerMember[] }
  | { op: "inbox"; messages: LoopPeerMessage[]; more: boolean }
  | { op: "ack"; throughMessageId: string }
  | { op: "question" | "reply" | "notify"; messageId: string; duplicate: boolean }
  | { op: "progress"; updatedAt: number; duplicate: boolean };

const errors = {
  "invalid-request": "成员通信请求无效，请核对操作和字段。",
  "inactive-execution": "当前子任务执行已失效或尚未就绪。",
  "peer-unavailable": "目标成员未在同一工作区和父任务下有效运行。",
  "question-unavailable": "该问题不属于当前执行，或提问执行已结束。",
  "message-unavailable": "该消息不属于当前执行的收件箱。",
  "request-conflict": "此 requestId 已用于另一条操作，请使用新的 requestId。",
  "storage-unavailable": "成员通信记录暂不可用，请稍后重试。",
  "channel-unavailable": "成员通信通道暂不可用。",
} as const;

export type LoopPeerError = keyof typeof errors;
export type LoopPeerResponse = { ok: true; result: LoopPeerResult } | { ok: false; code: LoopPeerError; message: string };
export function loopPeerFailure(code: LoopPeerError): LoopPeerResponse {
  return { ok: false, code, message: errors[code] };
}

export type LoopPeerExecution = LoopPeerScope & {
  subtaskId: string;
  attemptId: string;
  title?: string;
  signal?: AbortSignal;
  isCurrent: () => boolean;
  isReady?: () => boolean;
};

/** Only accessed by the dedicated Codex runner over its private app-server stdin. */
export type LoopPeerMcpLaunch = Readonly<{
  configure: () => Record<string, unknown>;
  isDiscovered: () => boolean;
  setAvailable: (available: boolean) => void;
  markReady?: () => void;
}>;

/** Host-only operations backed by one execution, without an HTTP credential. */
export type LoopPeerPiConnection = Readonly<{
  execute: (request: unknown) => LoopPeerResponse;
  setAvailable: (available: boolean) => boolean;
}>;
export type LoopPeerPiLaunch = Readonly<{ connect: () => LoopPeerPiConnection }>;

/** A CLI-native tool surface that invokes the shared lease without exposing MCP credentials. */
export type LoopPeerToolLaunch = Readonly<{
  execute: (request: unknown) => LoopPeerResponse;
  isCurrent: () => boolean;
  setAvailable: (available: boolean) => void;
  subscribeInboxWake: (notify: () => void) => () => void;
  markInboxWakeDelivered: () => void;
}>;

export type LoopPeerBinding = {
  readonly address: LoopPeerAddress;
  readonly channel: string;
  readonly mcp: Omit<LoopPeerMcpLaunch, "setAvailable" | "markReady">;
  execute: (request: unknown) => LoopPeerResponse;
  dispose: () => void;
};

type Registration = {
  address: LoopPeerAddress;
  title: string;
  current: () => boolean;
  ready: () => boolean;
  mcpDiscovered: boolean;
  dispose: () => void;
};

type Options = {
  directory?: string;
  onMessage?: (event: LoopPeerMessageEvent) => void | Promise<void>;
  onProgress?: (scope: LoopPeerScope) => void | Promise<void>;
};

const addressKey = ({ workspaceKey, taskId, subtaskId }: LoopPeerScope & { subtaskId: string }) =>
  JSON.stringify([workspaceKey, taskId, subtaskId]);

function sameExecution(a: LoopPeerIdentity, b: LoopPeerIdentity): boolean {
  return a.subtaskId === b.subtaskId && a.attemptId === b.attemptId && a.leaseId === b.leaseId;
}

function executionIdentity({ subtaskId, attemptId, leaseId }: LoopPeerIdentity): LoopPeerIdentity {
  return { subtaskId, attemptId, leaseId };
}

function publicMessage({ id, kind, sender, text, questionId, createdAt }: StoredLoopPeerMessage): LoopPeerMessage {
  return { id, kind, from: sender.subtaskId, text, createdAt, ...(questionId ? { questionId } : {}) };
}

function listedProgress(members: readonly { progress?: LoopPeerProgress }[]): LoopPeerProgress[] {
  return members.flatMap(item => item.progress ? [item.progress] : []);
}

/** Read the latest persisted progress entries without starting the communication server. */
export function readLoopPeerProgress(scope: LoopPeerScope): LoopPeerProgress[] {
  const store = createLoopPeerCommunicationStore();
  return store.read(scope, state => listedProgress(state.members));
}

function signalAfterCommit<T>(listener: ((event: T) => void | Promise<void>) | undefined, event: T): void {
  try {
    void Promise.resolve(listener?.(event)).catch(() => undefined);
  } catch { /* The local commit is already durable. */ }
}

export async function readLoopPeerJson(stream: Readable, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;
    if (size > maxBytes) throw new Error("成员通信 JSON 超过大小上限。");
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}

export function parseLoopPeerChannel(channel: string | undefined): { port: number; token: string } | undefined {
  const match = /^(\d{1,5})\.([\w-]{43})$/u.exec(channel ?? "");
  if (!match) return undefined;
  const port = Number(match[1]);
  return port > 0 && port <= 65535 ? { port, token: match[2] } : undefined;
}

export function createLoopPeerCommunication(options: Options = {}) {
  const store = createLoopPeerCommunicationStore(options.directory);
  const members = new Map<string, Registration>();
  const credentials = new Map<string, Registration>();
  let disposed = false;
  let port: number | undefined;
  let starting: Promise<number> | undefined;
  let closing: Promise<void> | undefined;

  function execute(registration: Registration, raw: unknown): LoopPeerResponse {
    if (!registration.ready()) return loopPeerFailure("inactive-execution");
    const request = readRequest(raw);
    if (!request) return loopPeerFailure("invalid-request");
    const actor = registration.address;
    const ok = (result: LoopPeerResult): LoopPeerResponse => ({ ok: true, result });
    let messageEvent: LoopPeerMessageEvent | undefined;
    let progressChanged = false;
    let response: LoopPeerResponse;
    try {
      response = store.transact(actor, state => {
        const member = state.members.find(item => sameExecution(item, actor));
        if (!member || !registration.ready()) return { value: loopPeerFailure("inactive-execution") };

        const findPeer = (subtaskId: string): Registration | undefined => {
          if (subtaskId === actor.subtaskId) return undefined;
          const peer = members.get(addressKey({ ...actor, subtaskId }));
          if (peer?.ready() && state.members.some(item => sameExecution(item, peer.address))) return peer;
          return undefined;
        };

        if (request.op === "list") {
          const peers = state.members.flatMap(item => {
            const peer = findPeer(item.subtaskId);
            return peer ? [{ subtaskId: peer.address.subtaskId, title: peer.title }] : [];
          });
          return { value: ok({ op: "list", peers }) };
        }
        if (request.op === "inbox") {
          const unread: LoopPeerMessage[] = [];
          for (let index = member.acknowledged; index < state.messages.length; index += 1) {
            const message = state.messages[index];
            if (!message.recipients.some(item => sameExecution(item, actor))) continue;
            if (unread.length === MESSAGE_PAGE_SIZE) return { value: ok({ op: "inbox", messages: unread, more: true }) };
            unread.push(publicMessage(message));
          }
          return { value: ok({ op: "inbox", messages: unread, more: false }) };
        }
        if (request.op === "ack") {
          const index = state.messages.findIndex(message => message.id === request.throughMessageId
            && message.recipients.some(item => sameExecution(item, actor)));
          if (index < 0) return { value: loopPeerFailure("message-unavailable") };
          const changed = index >= member.acknowledged;
          if (changed) member.acknowledged = index + 1;
          return { value: ok({ op: "ack", throughMessageId: request.throughMessageId }), changed };
        }

        const fingerprint = createHash("sha256").update(JSON.stringify(request)).digest("hex");
        const receipt = state.receipts.find(item => item.leaseId === actor.leaseId && item.requestId === request.requestId);
        if (receipt) {
          if (receipt.fingerprint !== fingerprint) return { value: loopPeerFailure("request-conflict") };
          if (request.op === "progress" && "updatedAt" in receipt.result) {
            return { value: ok({ op: request.op, updatedAt: receipt.result.updatedAt, duplicate: true }) };
          }
          if (request.op !== "progress" && "messageId" in receipt.result) {
            return { value: ok({ op: request.op, messageId: receipt.result.messageId, duplicate: true }) };
          }
          throw new Error("成员通信回执与操作不符。");
        }
        const record = (result: typeof state.receipts[number]["result"]) => {
          state.receipts.push({ leaseId: actor.leaseId, requestId: request.requestId, fingerprint, result });
        };

        if (request.op === "progress") {
          const updatedAt = Math.max(Date.now(), (member.progress?.updatedAt ?? 0) + 1);
          member.progress = { subtaskId: actor.subtaskId, attemptId: actor.attemptId, text: request.text, updatedAt };
          record({ updatedAt });
          progressChanged = true;
          return { value: ok({ op: "progress", updatedAt, duplicate: false }), changed: true };
        }

        const recipients: LoopPeerAddress[] = [];
        if (request.op === "reply") {
          const question = state.messages.find(item => item.id === request.questionId && item.kind === "question");
          const peer = question && findPeer(question.sender.subtaskId);
          if (!question || !peer || !sameExecution(question.sender, peer.address)
            || !question.recipients.some(item => sameExecution(item, actor))) {
            return { value: loopPeerFailure("question-unavailable") };
          }
          recipients.push(peer.address);
        } else {
          for (const id of request.op === "question" ? [request.to] : request.to) {
            const peer = findPeer(id);
            if (!peer) return { value: loopPeerFailure("peer-unavailable") };
            recipients.push(peer.address);
          }
        }

        const message: StoredLoopPeerMessage = {
          id: randomUUID(), kind: request.op, sender: executionIdentity(actor), recipients: recipients.map(executionIdentity),
          text: request.text, createdAt: Date.now(),
          ...(request.op === "reply" ? { questionId: request.questionId } : {}),
        };
        state.messages.push(message);
        record({ messageId: message.id });
        messageEvent = { message: publicMessage(message), recipients };
        return { value: ok({ op: request.op, messageId: message.id, duplicate: false }), changed: true };
      });
    } catch {
      return loopPeerFailure("storage-unavailable");
    }
    if (messageEvent) signalAfterCommit(options.onMessage, messageEvent);
    if (progressChanged) signalAfterCommit(options.onProgress, { workspaceKey: actor.workspaceKey, taskId: actor.taskId });
    return response;
  }

  /** Stateless Streamable HTTP, with authentication on discovery as well as tool calls. */
  async function processMcp(request: http.IncomingMessage, response: http.ServerResponse, registration: Registration): Promise<void> {
    let body: unknown;
    try {
      body = await readLoopPeerJson(request, LOOP_PEER_MAX_REQUEST_BYTES);
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (!registration.current()) {
      response.writeHead(403).end();
      return;
    }
    if (!isPlainObject(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
      response.writeHead(400).end();
      return;
    }
    if (body.id === undefined && body.method.startsWith("notifications/")) {
      response.writeHead(202).end();
      return;
    }
    if (typeof body.id !== "string" && typeof body.id !== "number") {
      response.writeHead(400).end();
      return;
    }
    const params = isPlainObject(body.params) ? body.params : {};
    const reply = (payload: object) => {
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...payload }));
    };
    switch (body.method) {
      case "initialize":
        reply({ result: {
          protocolVersion: typeof params.protocolVersion === "string" && MCP_VERSIONS.includes(params.protocolVersion)
            ? params.protocolVersion : MCP_VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: LOOP_PEER_MCP_NAME, version: "1" },
        } });
        break;
      case "ping":
        reply({ result: {} });
        break;
      case "tools/list":
        registration.mcpDiscovered = true;
        reply({ result: { tools: [peerTool] } });
        break;
      case "tools/call": {
        const result = params.name === LOOP_PEER_MCP_TOOL
          ? execute(registration, params.arguments) : loopPeerFailure("invalid-request");
        reply({ result: { content: [{ type: "text", text: JSON.stringify(result) }], isError: !result.ok } });
        break;
      }
      default:
        reply({ error: { code: -32601, message: "Method not found" } });
    }
  }

  function processRequest(request: http.IncomingMessage, response: http.ServerResponse): void {
    const send = (result: LoopPeerResponse) => {
      if (response.destroyed) return;
      response.writeHead(result.ok ? 200 : result.code === "inactive-execution" ? 403 : 400, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(result));
    };
    const mcp = request.url === LOOP_PEER_MCP_ROUTE;
    if (mcp && request.method !== "POST") {
      request.resume();
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    if (request.method !== "POST" || (!mcp && request.url !== LOOP_PEER_ROUTE) || request.headers.host !== `${LOOP_PEER_HOST}:${port}`
      || request.headers.origin !== undefined || request.headers["content-type"] !== "application/json") {
      request.resume();
      send(loopPeerFailure("invalid-request"));
      return;
    }
    const header = request.headers.authorization;
    const registration = header?.startsWith("Bearer ") ? credentials.get(header.slice(7)) : undefined;
    if (!registration || (mcp ? !registration.current() : !registration.ready())) {
      request.resume();
      if (mcp) response.writeHead(403).end();
      else send(loopPeerFailure("inactive-execution"));
      return;
    }
    if (Number(request.headers["content-length"]) > LOOP_PEER_MAX_REQUEST_BYTES) {
      request.resume();
      send(loopPeerFailure("invalid-request"));
      return;
    }
    if (mcp) {
      void processMcp(request, response, registration).catch(() => response.destroy());
      return;
    }
    void readLoopPeerJson(request, LOOP_PEER_MAX_REQUEST_BYTES).then(
      input => send(execute(registration, input)),
      () => send(loopPeerFailure("invalid-request")),
    );
  }

  const server = http.createServer({ requestTimeout: CHANNEL_TIMEOUT_MS, headersTimeout: CHANNEL_TIMEOUT_MS }, processRequest);
  server.setTimeout(CHANNEL_TIMEOUT_MS, socket => socket.destroy());

  function start(): Promise<number> {
    if (!starting) {
      starting = new Promise((resolve, reject) => {
        const rejectStart = () => reject(new Error(errors["channel-unavailable"]));
        server.once("error", rejectStart);
        server.listen(0, LOOP_PEER_HOST, () => {
          server.removeListener("error", rejectStart);
          const address = server.address();
          if (!address || typeof address === "string") return rejectStart();
          port = address.port;
          server.unref();
          resolve(port);
        });
      });
    }
    return starting;
  }

  async function registerExecution(execution: LoopPeerExecution): Promise<LoopPeerBinding> {
    const { workspaceKey, taskId, subtaskId, attemptId, title, signal, isCurrent, isReady } = execution;
    const checkCurrent = () => {
      try { return !disposed && !signal?.aborted && isCurrent() === true; } catch { return false; }
    };
    const checkReady = () => {
      try { return checkCurrent() && (!isReady || isReady() === true); } catch { return false; }
    };
    if (!checkCurrent() || !isLoopPeerMemberId(subtaskId) || !attemptId.trim()) {
      throw new Error(errors["inactive-execution"]);
    }
    const endpoint = await start();
    const address = Object.freeze({ workspaceKey, taskId, subtaskId, attemptId, leaseId: randomUUID() });
    const key = addressKey(address);
    const token = randomBytes(32).toString("base64url");
    store.transact(address, state => {
      if (!checkCurrent()) throw new Error(errors["inactive-execution"]);
      const previous = state.members.find(item => item.subtaskId === subtaskId);
      if (previous) {
        state.receipts = state.receipts.filter(item => item.leaseId !== previous.leaseId);
        previous.attemptId = attemptId;
        previous.leaseId = address.leaseId;
        previous.acknowledged = state.messages.length;
      } else {
        state.members.push({ subtaskId, attemptId, leaseId: address.leaseId, acknowledged: state.messages.length });
      }
      return { value: undefined, changed: true };
    });
    members.get(key)?.dispose();
    const dispose = () => {
      if (members.get(key) === registration) members.delete(key);
      credentials.delete(token);
      signal?.removeEventListener("abort", dispose);
    };
    const current = () => members.get(key) === registration && checkCurrent();
    const registration: Registration = {
      address, title: title?.trim().slice(0, 240) || subtaskId,
      current,
      ready: () => members.get(key) === registration && checkReady(),
      mcpDiscovered: false,
      dispose,
    };
    members.set(key, registration);
    credentials.set(token, registration);
    signal?.addEventListener("abort", dispose, { once: true });
    return {
      address,
      channel: `${endpoint}.${token}`,
      mcp: {
        configure: () => ({
          [`mcp_servers.${LOOP_PEER_MCP_NAME}`]: {
            url: `http://${LOOP_PEER_HOST}:${endpoint}${LOOP_PEER_MCP_ROUTE}`,
            http_headers: { Authorization: `Bearer ${token}` },
            enabled_tools: [LOOP_PEER_MCP_TOOL],
            tools: { [LOOP_PEER_MCP_TOOL]: { approval_mode: "approve" } },
          },
        }),
        isDiscovered: () => current() && registration.mcpDiscovered,
      },
      execute: input => execute(registration, input),
      dispose,
    };
  }

  function dispose(): Promise<void> {
    if (!closing) {
      disposed = true;
      for (const registration of members.values()) registration.dispose();
      closing = (async () => {
        if (!starting) return;
        try { await starting; } catch { return; }
        await new Promise<void>(resolve => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      })();
    }
    return closing;
  }

  return {
    registerExecution, dispose,
    readProgress: readLoopPeerProgress,
    readConversation(scope: LoopPeerScope): LoopPeerConversation {
      return store.read(scope, state => ({
        workspaceKey: scope.workspaceKey,
        taskId: scope.taskId,
        progress: listedProgress(state.members),
        messages: state.messages.map(item => {
          const { from, ...message } = publicMessage(item);
          return { ...message, fromSubtaskId: from, toSubtaskIds: item.recipients.map(peer => peer.subtaskId) };
        }),
      }));
    },
  };
}

export type LoopPeerCommunication = ReturnType<typeof createLoopPeerCommunication>;
