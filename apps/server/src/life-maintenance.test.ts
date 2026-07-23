import assert from "node:assert/strict";
import test from "node:test";
import { createDefaultState } from "./default-state.js";
import {
  applyConversationRelationship,
  applyDailyMaintenance,
} from "./life-maintenance.js";
import { shanghaiDateKey } from "./time.js";

test("daily reflection is deterministic and only runs once after a date rollover", () => {
  const state = createDefaultState();
  const previousDate = state.lifeMeta.currentDateKey;
  const initialDays = state.lifeMeta.totalDaysLived;
  state.simulatedAt = new Date(
    new Date(state.simulatedAt).getTime() + 86_400_000,
  ).toISOString();

  const first = applyDailyMaintenance(state);

  assert.equal(
    first.memory?.id,
    `daily:${state.identity.id}:${previousDate}:v1`,
  );
  assert.equal(first.memory?.layer, "reflection");
  assert.equal(first.event?.type, "reflection");
  assert.equal(
    state.lifeMeta.currentDateKey,
    shanghaiDateKey(new Date(state.simulatedAt)),
  );
  assert.equal(state.lifeMeta.lastReflectionDate, previousDate);
  assert.equal(state.lifeMeta.totalDaysLived, initialDays + 1);

  const second = applyDailyMaintenance(state);

  assert.deepEqual(second, {});
  assert.equal(state.lifeMeta.totalDaysLived, initialDays + 1);
});

test("repeated greetings increase familiarity but never manufacture trust", () => {
  const initial = createDefaultState().relationships[0];
  let relationship = initial;

  for (let index = 0; index < 500; index += 1) {
    relationship = applyConversationRelationship(
      relationship,
      "你好",
      new Date(createdAt(index)),
    );
  }

  assert.equal(relationship.trust, initial.trust);
  assert.equal(relationship.closeness, initial.closeness);
  assert.ok(relationship.familiarity > initial.familiarity);
  assert.equal(relationship.interactionCount, initial.interactionCount + 500);
});

test("a multi-day jump records the whole elapsed span instead of losing days", () => {
  const state = createDefaultState();
  const initialDays = state.lifeMeta.totalDaysLived;
  const initialSharedDays = state.relationships[0].sharedDays;
  state.simulatedAt = new Date(
    new Date(state.simulatedAt).getTime() + 3 * 86_400_000,
  ).toISOString();

  const result = applyDailyMaintenance(state);

  assert.match(result.memory?.content ?? "", / 至 /);
  assert.equal(state.lifeMeta.totalDaysLived, initialDays + 3);
  assert.equal(state.relationships[0].sharedDays, initialSharedDays + 3);
  assert.notEqual(
    state.lifeMeta.lastReflectionDate,
    state.lifeMeta.currentDateKey,
  );
});

test("supportive and hostile interaction signals move trust in opposite directions", () => {
  const initial = createDefaultState().relationships[0];
  const supportive = applyConversationRelationship(
    initial,
    "辛苦了，我理解你，也会陪你",
    new Date(createdAt(0)),
  );
  const hostile = applyConversationRelationship(
    initial,
    "闭嘴，滚开",
    new Date(createdAt(1)),
  );

  assert.ok(supportive.trust > initial.trust);
  assert.ok(supportive.tension < initial.tension);
  assert.ok(hostile.trust < initial.trust);
  assert.ok(hostile.tension > initial.tension);
});

function createdAt(index: number) {
  return new Date(Date.UTC(2026, 6, 23, 4, 0, index)).toISOString();
}
