import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultState } from "./default-state.js";
import { activityFor, evolveNeeds, simulateTick } from "./simulator.js";

test("schedule selects work during office hours", () => {
  const date = new Date("2026-07-23T10:00:00+08:00");
  assert.equal(activityFor(date).activity, "working");
});

test("sleep restores energy", () => {
  const before = { energy: 20, hunger: 80, mood: 50, social: 50, health: 70 };
  const after = evolveNeeds(before, "sleeping", 60);
  assert.ok(after.energy > before.energy);
});

test("paused life does not advance", () => {
  const state = createDefaultState();
  state.paused = true;
  const result = simulateTick(state, 15);
  assert.equal(result.state.simulatedAt, state.simulatedAt);
});

test("state remains inside physical bounds", () => {
  const state = createDefaultState();
  state.needs.energy = 0;
  const result = simulateTick(state, 3600);
  for (const value of Object.values(result.state.needs)) {
    assert.ok(value >= 0 && value <= 100);
  }
});
