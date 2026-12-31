import * as http from "node:http";
import type { Readable, Writable } from "node:stream";
import {
  LOOP_PEER_CHANNEL_ENV, LOOP_PEER_HOST, LOOP_PEER_MAX_REQUEST_BYTES, LOOP_PEER_MAX_RESPONSE_BYTES, LOOP_PEER_ROUTE,
  loopPeerFailure, parseLoopPeerChannel, readLoopPeerJson, type LoopPeerResponse,
} from "./loopPeerCommunication";

type HelperIo = {
  argv?: readonly string[];
  env?: NodeJS.ProcessEnv;
  stdin?: Readable;
  stdout?: Writable;
};

function submit(channel: NonNullable<ReturnType<typeof parseLoopPeerChannel>>, input: unknown): Promise<LoopPeerResponse> {
  const body = JSON.stringify(input);
  if (Buffer.byteLength(body) > LOOP_PEER_MAX_REQUEST_BYTES) return Promise.resolve(loopPeerFailure("invalid-request"));
  return new Promise(resolve => {
    const failed = () => resolve(loopPeerFailure("channel-unavailable"));
    const request = http.request({
      host: LOOP_PEER_HOST,
      port: channel.port,
      path: LOOP_PEER_ROUTE,
      method: "POST",
      agent: false,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        Authorization: `Bearer ${channel.token}`,
      },
    }, response => {
      if (response.headers["content-type"] !== "application/json; charset=utf-8") {
        response.resume();
        failed();
        return;
      }
      void readLoopPeerJson(response, LOOP_PEER_MAX_RESPONSE_BYTES).then(raw => {
        if (!raw || typeof raw !== "object" || !("ok" in raw) || typeof raw.ok !== "boolean") return failed();
        if (raw.ok && response.statusCode === 200 && "result" in raw && raw.result && typeof raw.result === "object") {
          resolve(raw as LoopPeerResponse);
        } else if (!raw.ok && (response.statusCode === 400 || response.statusCode === 403)
          && "code" in raw && typeof raw.code === "string" && "message" in raw && typeof raw.message === "string") {
          resolve(raw as LoopPeerResponse);
        } else {
          failed();
        }
      }, failed);
    });
    const limit = setTimeout(() => request.destroy(), 10_000);
    request.on("close", () => clearTimeout(limit));
    request.on("error", failed);
    request.end(body);
  });
}

export async function runLoopPeerCommunicationHelper(io: HelperIo = {}): Promise<number> {
  const argv = io.argv ?? process.argv.slice(2);
  const stdout: Writable = io.stdout ?? process.stdout;
  const writeResult = (response: LoopPeerResponse, exitOnFailure = 1) => {
    stdout.write(`${JSON.stringify(response)}\n`);
    return response.ok ? 0 : exitOnFailure;
  };
  if (argv.length && (argv.length !== 2 || argv[0] !== "--channel")) {
    return writeResult(loopPeerFailure("invalid-request"), 2);
  }
  const channel = parseLoopPeerChannel(argv[1] ?? (io.env ?? process.env)[LOOP_PEER_CHANNEL_ENV]);
  if (!channel) return writeResult(loopPeerFailure("channel-unavailable"), 2);
  let input: unknown;
  try {
    input = await readLoopPeerJson(io.stdin ?? process.stdin, LOOP_PEER_MAX_REQUEST_BYTES);
  } catch {
    return writeResult(loopPeerFailure("invalid-request"), 2);
  }
  return writeResult(await submit(channel, input));
}

if (require.main === module) {
  void runLoopPeerCommunicationHelper().then(code => { process.exitCode = code; }).catch(() => {
    process.stdout.write(`${JSON.stringify(loopPeerFailure("channel-unavailable"))}\n`);
    process.exitCode = 1;
  });
}
