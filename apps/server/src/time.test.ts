import assert from "node:assert/strict";
import test from "node:test";
import { consumeRealTickSlice } from "./time.js";

test("long downtime advances only the consumed slice and leaves a backlog", () => {
  const previous = "2026-07-21T00:00:00.000Z";
  const now = Date.parse("2026-07-23T00:00:00.000Z");
  const slice = consumeRealTickSlice(previous, now);

  assert.equal(slice.consumedMs, 60 * 60 * 1_000);
  assert.equal(slice.remainingMs, 47 * 60 * 60 * 1_000);
  assert.equal(slice.checkpoint, "2026-07-21T01:00:00.000Z");
  assert.equal(slice.checkpointReset, false);
});

test("a future or corrupt checkpoint resets without simulating negative time", () => {
  const now = Date.parse("2026-07-23T00:00:00.000Z");
  for (const previous of ["invalid", "2026-07-24T00:00:00.000Z"]) {
    const slice = consumeRealTickSlice(previous, now);
    assert.equal(slice.consumedMs, 0);
    assert.equal(slice.remainingMs, 0);
    assert.equal(slice.checkpoint, "2026-07-23T00:00:00.000Z");
    assert.equal(slice.checkpointReset, true);
  }
});
