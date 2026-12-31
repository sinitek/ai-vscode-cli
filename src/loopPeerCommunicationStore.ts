import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { writeFileAtomicallySync } from "./shared/atomicWrite";
import { withFileLockSync } from "./shared/fileLock";
import { isPlainObject } from "./shared/jsonObject";

export type LoopPeerScope = { workspaceKey: string; taskId: string };
export type LoopPeerIdentity = { subtaskId: string; attemptId: string; leaseId: string };
export type LoopPeerProgress = { subtaskId: string; attemptId: string; text: string; updatedAt: number };
export type StoredLoopPeerMessage = {
  id: string;
  kind: "question" | "reply" | "notify";
  sender: LoopPeerIdentity;
  recipients: LoopPeerIdentity[];
  text: string;
  questionId?: string;
  createdAt: number;
};

type Receipt = {
  leaseId: string;
  requestId: string;
  fingerprint: string;
  result: { messageId: string } | { updatedAt: number };
};
type Member = LoopPeerIdentity & { acknowledged: number; progress?: LoopPeerProgress };
type PeerState = LoopPeerScope & { version: 1; members: Member[]; messages: StoredLoopPeerMessage[]; receipts: Receipt[] };

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isLoopPeerMemberId(value: unknown): value is string {
  return nonempty(value) && value.length <= 512;
}

export function isLoopPeerMessageId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/u.test(value);
}

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isIdentity(value: unknown): value is LoopPeerIdentity {
  return isPlainObject(value) && isLoopPeerMemberId(value.subtaskId)
    && nonempty(value.attemptId) && isLoopPeerMessageId(value.leaseId);
}

function isMember(value: unknown, messageCount: number): value is Member {
  if (!isPlainObject(value) || !isIdentity(value)) return false;
  const { acknowledged, progress } = value as Record<string, unknown>;
  return nonnegative(acknowledged) && acknowledged <= messageCount && (progress === undefined
    || (isPlainObject(progress) && progress.subtaskId === value.subtaskId && nonempty(progress.attemptId)
      && nonempty(progress.text) && nonnegative(progress.updatedAt)));
}

function isMessage(value: unknown): value is StoredLoopPeerMessage {
  return isPlainObject(value) && isLoopPeerMessageId(value.id) && isIdentity(value.sender)
    && Array.isArray(value.recipients) && value.recipients.length > 0 && value.recipients.every(isIdentity)
    && nonempty(value.text) && nonnegative(value.createdAt)
    && (value.kind === "reply" ? isLoopPeerMessageId(value.questionId)
      : (value.kind === "question" || value.kind === "notify") && value.questionId === undefined);
}

function isReceipt(value: unknown): value is Receipt {
  return isPlainObject(value) && isLoopPeerMessageId(value.leaseId) && nonempty(value.requestId)
    && typeof value.fingerprint === "string" && /^[a-f\d]{64}$/u.test(value.fingerprint) && isPlainObject(value.result)
    && (isLoopPeerMessageId(value.result.messageId) ? value.result.updatedAt === undefined
      : value.result.messageId === undefined && nonnegative(value.result.updatedAt));
}

function isState(value: unknown): value is PeerState {
  if (!isPlainObject(value) || value.version !== 1 || !nonempty(value.workspaceKey) || !nonempty(value.taskId)
    || !Array.isArray(value.messages) || !Array.isArray(value.members) || !Array.isArray(value.receipts)) return false;
  const messageCount = value.messages.length;
  return value.members.every(item => isMember(item, messageCount))
    && value.messages.every(isMessage) && value.receipts.every(isReceipt);
}

export function createLoopPeerCommunicationStore(directory = path.join(os.homedir(), ".sinitek_cli", "loop-communications")) {
  function fileFor(scope: LoopPeerScope): string {
    // Existing Loop communication retention follows the enclosing task directory.
    if (!scope.workspaceKey.trim() || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,199}$/u.test(scope.taskId)
      || scope.taskId.endsWith(".") || /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/iu.test(scope.taskId)) {
      throw new Error("成员通信的工作区或任务身份无效。");
    }
    const identity = createHash("sha256").update(JSON.stringify([scope.workspaceKey, scope.taskId])).digest("hex");
    return path.join(directory, scope.taskId, "peer-communication", `${identity}.json`);
  }

  function read(file: string, scope: LoopPeerScope): PeerState {
    let raw: string;
    try {
      raw = fs.readFileSync(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { version: 1, workspaceKey: scope.workspaceKey, taskId: scope.taskId, members: [], messages: [], receipts: [] };
    }
    const state: unknown = JSON.parse(raw);
    if (!isState(state) || state.workspaceKey !== scope.workspaceKey || state.taskId !== scope.taskId) {
      throw new Error("成员通信记录无效或与当前任务身份不符。");
    }
    return state;
  }

  return {
    read<T>(scope: LoopPeerScope, select: (state: PeerState) => T): T {
      return select(read(fileFor(scope), scope));
    },
    transact<T>(scope: LoopPeerScope, apply: (state: PeerState) => { value: T; changed?: boolean }): T {
      const file = fileFor(scope);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      return withFileLockSync(`${file}.lock`, "成员通信锁已被替换。", () => {
        const state = read(file, scope);
        const result = apply(state);
        if (result.changed) writeFileAtomicallySync(file, JSON.stringify(state));
        return result.value;
      });
    },
  };
}
