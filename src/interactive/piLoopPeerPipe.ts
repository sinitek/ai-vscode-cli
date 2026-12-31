import type { Duplex } from "node:stream";
import {
  LOOP_PEER_MAX_REQUEST_BYTES, LOOP_PEER_MAX_RESPONSE_BYTES, loopPeerFailure, type LoopPeerPiLaunch,
} from "../loopPeerCommunication";
import { isPlainObject } from "../shared/jsonObject";

export const PI_LOOP_PEER_FD = 3;
export const PI_LOOP_PEER_TOOL = "sinitek_loop_peer_exchange";

/** This pipe is inherited by the dedicated Pi child. Nothing is sent over Pi RPC or placed in its environment. */
export function receivePiLoopPeerFrames(
  pipe: Duplex, maxBytes: number, onFrame: (frame: Record<string, unknown>) => void, onClose: () => void,
): void {
  let buffered: Buffer = Buffer.alloc(0);
  pipe.once("error", () => pipe.destroy());
  pipe.once("end", () => pipe.destroy());
  pipe.once("close", onClose);
  pipe.on("data", (chunk: Buffer) => {
    let start = 0;
    while (start < chunk.length && !pipe.destroyed) {
      const end = chunk.indexOf(10, start);
      const segment = chunk.subarray(start, end < 0 ? chunk.length : end);
      if (buffered.length + segment.length > maxBytes) {
        pipe.destroy();
        return;
      }
      buffered = buffered.length ? Buffer.concat([buffered, segment]) : segment;
      if (end < 0) return;
      try {
        const frame: unknown = JSON.parse(buffered.toString("utf8"));
        if (!isPlainObject(frame)) throw new Error();
        onFrame(frame);
      } catch {
        pipe.destroy();
        return;
      }
      buffered = Buffer.alloc(0);
      start = end + 1;
    }
  });
}

export function connectPiLoopPeerHost(pipe: Duplex, launch: LoopPeerPiLaunch) {
  const peer = launch.connect();
  let discoveredSession: string | undefined;
  let turn: { sessionId: string; isCurrent: () => boolean } | undefined;
  let available = false;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    turn = undefined;
    available = false;
    peer.setAvailable(false);
    pipe.destroy();
  };
  receivePiLoopPeerFrames(pipe, LOOP_PEER_MAX_REQUEST_BYTES, ({ id, method, sessionId, active, request }) => {
    if (typeof id !== "number" || !Number.isSafeInteger(id) || typeof sessionId !== "string") {
      pipe.destroy();
      return;
    }
    const isCurrent = () => turn?.sessionId === sessionId && turn.isCurrent();
    let result: unknown;
    switch (method) {
      case "discover":
        if (discoveredSession !== undefined) {
          pipe.destroy();
          return;
        }
        if (active === true) discoveredSession = sessionId;
        result = active === true;
        break;
      case "availability":
        if (discoveredSession !== sessionId) {
          result = false;
        } else {
          available = peer.setAvailable(active === true && isCurrent());
          result = available;
        }
        break;
      case "exchange":
        result = available && isCurrent() ? peer.execute(request) : loopPeerFailure("inactive-execution");
        break;
      default:
        pipe.destroy();
        return;
    }
    const frame = JSON.stringify({ id, result }) + "\n";
    if (Buffer.byteLength(frame) > LOOP_PEER_MAX_RESPONSE_BYTES || pipe.writableLength > LOOP_PEER_MAX_RESPONSE_BYTES) {
      pipe.destroy();
      return;
    }
    pipe.write(frame);
  }, close);
  return {
    begin(sessionId: string, isCurrent: () => boolean): boolean {
      if (pipe.destroyed || sessionId !== discoveredSession || !isCurrent()) return false;
      turn = { sessionId, isCurrent };
      return true;
    },
    close,
  };
}
