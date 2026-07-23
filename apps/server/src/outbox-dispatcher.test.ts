import assert from "node:assert/strict";
import test from "node:test";
import { startOutboxDispatcher } from "./outbox-dispatcher.js";
import { sanitizeOutboxError, type LifeStorage } from "./storage.js";

test("dispatcher contains storage failures and can still stop cleanly", async () => {
  let claimCalls = 0;
  let observedFailure!: () => void;
  const failureObserved = new Promise<void>((resolve) => {
    observedFailure = resolve;
  });
  const storage = {
    async claimOutbox() {
      claimCalls += 1;
      observedFailure();
      throw new Error("temporary database outage");
    },
  } as unknown as LifeStorage;
  const originalError = console.error;
  const errors: unknown[][] = [];
  console.error = (...values: unknown[]) => errors.push(values);

  try {
    const dispatcher = startOutboxDispatcher(storage, async () => {});
    await failureObserved;
    await dispatcher.stop();

    assert.equal(claimCalls, 1);
    assert.equal(errors.length, 1);
    assert.equal(errors[0]?.[0], "outbox drain failed");
  } finally {
    console.error = originalError;
  }
});

test("persisted outbox errors redact credentials and stay bounded", () => {
  const safe = sanitizeOutboxError(
    `delivery failed Authorization: Bearer secret-token password: hunter2 ${"x".repeat(800)}`,
  );

  assert.doesNotMatch(safe, /secret-token|hunter2/);
  assert.ok(safe.length <= 500);
});
