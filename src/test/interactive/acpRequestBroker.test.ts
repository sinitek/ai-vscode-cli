import assert = require("node:assert/strict");
import test = require("node:test");
import { AcpRequestBroker } from "../../interactive/acpRequestBroker";

test("ACP request broker allocates IDs and correlates concurrent replies independently", async () => {
  const broker = new AcpRequestBroker();
  const written: number[] = [];
  const first = broker.request((id) => written.push(id));
  const second = broker.request((id) => written.push(id));

  assert.deepEqual(written, [1, 2]);
  assert.equal(broker.pendingCount, 2);
  assert.equal(broker.consumeResponse({ id: 999, result: "unknown" }, () => new Error("unused")), false);
  assert.equal(broker.consumeResponse({ id: written[1], result: "second" }, () => new Error("unused")), true);
  assert.equal(broker.consumeResponse({ id: written[1], result: "duplicate" }, () => new Error("unused")), false);
  assert.equal(broker.pendingCount, 1);
  assert.equal(broker.consumeResponse({ id: written[0], result: "first" }, () => new Error("unused")), true);

  assert.deepEqual(await Promise.all([first, second]), ["first", "second"]);
  assert.equal(broker.pendingCount, 0);
});

test("ACP request broker formats RPC errors and does not conflate string and numeric IDs", async () => {
  const broker = new AcpRequestBroker();
  const numeric = broker.request(() => undefined);
  const formatted = new Error("formatted RPC failure");

  assert.equal(broker.consumeResponse({ id: "1", error: { code: -1 } }, () => formatted), false);
  assert.equal(broker.consumeResponse({ id: 1, error: { code: -1 } }, () => formatted), true);
  await assert.rejects(numeric, (error: unknown) => error === formatted);
  assert.equal(broker.pendingCount, 0);
});

test("ACP request broker removes and rejects a waiter when writing throws synchronously", async () => {
  const broker = new AcpRequestBroker();
  const writeError = new Error("write failed");
  const pending = broker.request(() => { throw writeError; });

  await assert.rejects(pending, (error: unknown) => error === writeError);
  assert.equal(broker.pendingCount, 0);
});

test("ACP request broker rejects all pending requests with the same error and clears them", async () => {
  const broker = new AcpRequestBroker();
  const first = broker.request(() => undefined);
  const second = broker.request(() => undefined);
  const failure = new Error("runner failed");

  broker.rejectAll(failure);

  await Promise.all([
    assert.rejects(first, (error: unknown) => error === failure),
    assert.rejects(second, (error: unknown) => error === failure),
  ]);
  assert.equal(broker.pendingCount, 0);
  assert.equal(broker.consumeResponse({ id: 1, result: "late" }, () => new Error("unused")), false);
});
