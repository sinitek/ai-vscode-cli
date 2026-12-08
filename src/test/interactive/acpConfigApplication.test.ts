import assert = require("node:assert/strict");
import test = require("node:test");
import { applyAcpConfigOption } from "../../interactive/acpConfigApplication";

for (const failure of ["throw", "reject"] as const) {
  test(`ACP config application wraps only request failures (${failure})`, async () => {
    const requestError = new Error("request failed");
    const providerError = new Error("provider request diagnostic");
    await assert.rejects(applyAcpConfigOption({
      requestedValue: "high",
      request: () => {
        if (failure === "throw") throw requestError;
        return Promise.reject(requestError);
      },
      applyResponse: () => assert.fail("failed requests must not apply a snapshot"),
      readConfirmedValue: () => assert.fail("failed requests must not read confirmation"),
      formatRequestError: (error) => { assert.equal(error, requestError); return providerError; },
      createUnconfirmedError: () => assert.fail("failed requests must not check confirmation"),
    }), (error: unknown) => error === providerError);
  });
}

for (const failure of ["projection", "read"] as const) {
  test(`ACP config application preserves ${failure} errors without request wrapping`, async () => {
    const snapshot = { currentValue: "high" };
    const projectionError = new Error("provider snapshot failed");
    await assert.rejects(applyAcpConfigOption({
      requestedValue: "high",
      request: async () => snapshot,
      applyResponse: (response) => {
        assert.equal(response, snapshot);
        if (failure === "projection") throw projectionError;
      },
      readConfirmedValue: () => { throw projectionError; },
      formatRequestError: () => assert.fail("snapshot failures are not request failures"),
      createUnconfirmedError: () => assert.fail("no confirmation is available"),
    }), (error: unknown) => error === projectionError);
  });
}

test("ACP config application retains an unconfirmed server snapshot and its provider error", async () => {
  let confirmed: string | null = "high";
  const confirmationError = new Error("provider did not confirm requested value");
  await assert.rejects(applyAcpConfigOption({
    requestedValue: "max",
    request: async () => ({ currentValue: null }),
    applyResponse: () => { confirmed = null; },
    readConfirmedValue: () => confirmed,
    formatRequestError: () => assert.fail("confirmation failures are not request failures"),
    createUnconfirmedError: (value) => { assert.equal(value, null); return confirmationError; },
  }), (error: unknown) => error === confirmationError);
  assert.equal(confirmed, null);
});
