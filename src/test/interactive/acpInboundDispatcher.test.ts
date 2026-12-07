import assert = require("node:assert/strict");
import test = require("node:test");
import { AcpRequestBroker } from "../../interactive/acpRequestBroker";
import { dispatchAcpInbound } from "../../interactive/acpInboundDispatcher";
import { parseAcpJsonRpcLine } from "../../interactive/acpSessionProtocol";

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("ACP inbound dispatch does not block frames behind async server requests", async () => {
  const broker = new AcpRequestBroker();
  // Install a real broker waiter so the response's ID is correlated.
  const brokerPending = broker.request(() => undefined);
  const permission = deferred<void>();
  const seen: string[] = [];
  let parseCalls = 0;
  const lines = (async function* () {
    yield "";
    yield JSON.stringify({ jsonrpc: "2.0", id: 1, method: "session/request_permission", result: "response wins" });
    yield JSON.stringify({ jsonrpc: "2.0", id: 0, method: "session/request_permission", result: "orphan zero" });
    yield JSON.stringify({ jsonrpc: "2.0", id: 0, method: "session/request_permission", params: {} });
    yield JSON.stringify({ jsonrpc: "2.0", id: "orphan", method: "session/request_permission", result: null });
    yield JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {} });
  }());
  await dispatchAcpInbound({
    lines,
    parseLine: (line) => { parseCalls += 1; return parseAcpJsonRpcLine(line); },
    requestBroker: broker,
    formatRpcError: () => new Error("RPC error"),
    isClosed: () => false,
    onInvalidFrame: (error) => { throw new Error(error); },
    onReadError: (error) => { throw error; },
    onUnexpectedEof: () => { seen.push("eof"); },
    onServerRequest: async (message) => { seen.push(`request:${String(message.id)}`); await permission.promise; },
    onSessionUpdate: () => { seen.push("update"); },
  });
  assert.equal(parseCalls, 6);
  assert.deepEqual(seen, ["request:0", "update", "eof"]);
  assert.equal(await brokerPending, "response wins");
  permission.resolve();
});

test("ACP inbound dispatch ignores empty frames and stops after provider parse failure", async () => {
  const broker = new AcpRequestBroker();
  let closed = false;
  let parseCalls = 0;
  let invalid = "";
  const seen: string[] = [];
  const lines = (async function* () {
    yield "  ";
    yield "not json";
    yield JSON.stringify({ jsonrpc: "2.0", method: "session/update" });
  }());
  await dispatchAcpInbound({
    lines,
    parseLine: (line) => { parseCalls += 1; return parseAcpJsonRpcLine(line); },
    requestBroker: broker,
    formatRpcError: () => new Error("RPC error"),
    isClosed: () => closed,
    onInvalidFrame: (error) => { invalid = error; closed = true; },
    onReadError: (error) => { throw error; },
    onUnexpectedEof: () => { seen.push("eof"); },
    onServerRequest: () => { seen.push("request"); },
    onSessionUpdate: () => { seen.push("update"); },
  });
  assert.equal(invalid.length > 0, true);
  assert.equal(parseCalls, 2);
  assert.deepEqual(seen, []);
});

test("ACP inbound dispatch routes unexpected stream errors and suppresses close callbacks", async () => {
  const broker = new AcpRequestBroker();
  let closed = false;
  const failures: string[] = [];
  const failingLines = (async function* () { throw new Error("stream failed"); }());
  await dispatchAcpInbound({
    lines: failingLines,
    parseLine: parseAcpJsonRpcLine,
    requestBroker: broker,
    formatRpcError: () => new Error("RPC error"),
    isClosed: () => closed,
    onInvalidFrame: () => assert.fail("unexpected parse error"),
    onReadError: (error) => { failures.push(error.message); closed = true; },
    onUnexpectedEof: () => failures.push("eof"),
    onServerRequest: () => undefined,
    onSessionUpdate: () => undefined,
  });
  assert.deepEqual(failures, ["stream failed"]);

  closed = true;
  const endedLines = (async function* () {})();
  await dispatchAcpInbound({
    lines: endedLines,
    parseLine: parseAcpJsonRpcLine,
    requestBroker: broker,
    formatRpcError: () => new Error("RPC error"),
    isClosed: () => closed,
    onInvalidFrame: () => undefined,
    onReadError: () => undefined,
    onUnexpectedEof: () => failures.push("unexpected eof"),
    onServerRequest: () => undefined,
    onSessionUpdate: () => undefined,
  });
  assert.deepEqual(failures, ["stream failed"]);
});
