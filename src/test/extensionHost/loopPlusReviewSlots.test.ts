import assert = require("node:assert/strict");
import test = require("node:test");
import { createLoopPlusReviewSlots } from "../../extensionHost/loopPlusReviewSlots";

test("two batches share three slots and release each slot once", async () => {
  const acquire = createLoopPlusReviewSlots();
  const signal = new AbortController().signal;
  const releases = await Promise.all([acquire(signal), acquire(signal), acquire(signal)]);
  let fourthStarted = false;
  const fourth = acquire(signal).then(release => { fourthStarted = true; return release; });
  await Promise.resolve();
  assert.equal(fourthStarted, false);
  releases[0]!();
  const releaseFourth = await fourth;
  releases[0]!();
  let fifthStarted = false;
  const fifth = acquire(signal).then(release => { fifthStarted = true; return release; });
  await Promise.resolve();
  assert.equal(fifthStarted, false);
  releases[1]!();
  const releaseFifth = await fifth;
  releases[2]!();
  releaseFourth!();
  releaseFifth!();
});

test("a cancelled waiter leaves the queue without occupying a slot", async () => {
  const acquire = createLoopPlusReviewSlots();
  const signal = new AbortController().signal;
  const releases = await Promise.all([acquire(signal), acquire(signal), acquire(signal)]);
  const cancelled = new AbortController();
  const pending = acquire(cancelled.signal);
  cancelled.abort();
  assert.equal(await pending, undefined);
  const next = acquire(signal);
  releases[0]!();
  const release = await next;
  releases[1]!();
  releases[2]!();
  release!();
  assert.equal(await acquire(cancelled.signal), undefined);
});
