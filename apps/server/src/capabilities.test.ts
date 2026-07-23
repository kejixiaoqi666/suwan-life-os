import assert from "node:assert/strict";
import test from "node:test";
import {
  CAPABILITY_CATALOG,
  createIntegratedCapabilities,
  migrateIntegratedCapabilities,
  moveInWorld,
  publicCapabilityStatus,
  runCapabilityCycle,
} from "./capabilities.js";
import { createDefaultState } from "./default-state.js";

test("all eight requested projects have executable capability definitions", () => {
  assert.deepEqual(
    CAPABILITY_CATALOG.map((item) => item.id),
    [
      "neko",
      "airi",
      "ai-town",
      "generative-agents",
      "letta",
      "cyberverse",
      "elophanto",
      "oasis",
    ],
  );
  assert.ok(CAPABILITY_CATALOG.every((item) => item.provides.length > 0));
});

test("old states gain all capability runtimes without losing safe defaults", () => {
  const migrated = migrateIntegratedCapabilities(
    {
      affect: { valence: 99, loneliness: -3 },
      runtimes: { neko: { runCount: 4, status: "degraded" } },
    },
    new Date("2026-07-23T00:00:00.000Z"),
  );
  assert.equal(Object.keys(migrated.runtimes).length, 8);
  assert.equal(migrated.runtimes.neko.runCount, 4);
  assert.equal(migrated.runtimes.neko.status, "degraded");
  assert.equal(migrated.affect.valence, 1);
  assert.equal(migrated.affect.loneliness, 0);
});

test("capability cycle creates plans and social activity deterministically", () => {
  const state = createDefaultState();
  state.simulatedAt = "2026-07-23T10:00:00.000Z";
  state.capabilities = createIntegratedCapabilities(
    new Date("2026-07-23T00:00:00.000Z"),
  );
  const result = runCapabilityCycle(
    state,
    new Date("2026-07-23T01:00:00.000Z"),
  );
  assert.equal(state.capabilities.plans.length, 9);
  assert.equal(state.capabilities.socialFeed.length, 1);
  assert.ok(result.events.some((event) => event.type === "social"));
  assert.equal(state.capabilities.runtimes.oasis.runCount, 1);
  assert.equal(state.capabilities.runtimes["generative-agents"].runCount, 1);
});

test("N.E.K.O-style proactive companionship emits a private memory when lonely", () => {
  const state = createDefaultState();
  state.activity = "working";
  state.needs.social = 20;
  state.capabilities.affect.loneliness = 0.5;
  const result = runCapabilityCycle(
    state,
    new Date("2026-07-23T08:00:00.000Z"),
  );
  assert.ok(result.events.some((event) => event.type === "proactive"));
  assert.equal(result.memories[0]?.sensitivity, "private");
  assert.equal(state.capabilities.runtimes.neko.runCount, 1);
});

test("AI Town-style movement updates the single shared life state", () => {
  const state = createDefaultState();
  const event = moveInWorld(
    state,
    "city-library",
    new Date("2026-07-23T03:00:00.000Z"),
  );
  assert.equal(state.location, "临海市图书馆");
  assert.equal(state.capabilities.world.placeId, "city-library");
  assert.equal(event?.type, "world");
  assert.equal(moveInWorld(state, "city-library"), undefined);
});

test("public status covers every capability without exposing bridge URLs", () => {
  const status = publicCapabilityStatus(createDefaultState());
  assert.equal(status.length, 8);
  assert.ok(status.every((item) => !("bridgeUrl" in item)));
});
