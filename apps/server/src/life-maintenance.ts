import { randomUUID } from "node:crypto";
import { shanghaiDateKey } from "./time.js";
import type { LifeEvent, LifeState, Memory, Relationship } from "./types.js";

const clamp = (value: number) =>
  Math.round(Math.max(0, Math.min(100, value)) * 100) / 100;

export interface MaintenanceResult {
  memory?: Memory;
  event?: LifeEvent;
}

export function applyDailyMaintenance(state: LifeState): MaintenanceResult {
  const current = shanghaiDateKey(new Date(state.simulatedAt));
  const previous = state.lifeMeta.currentDateKey;
  if (current === previous) return {};

  const elapsedDays = Math.round(
    (Date.parse(`${current}T00:00:00Z`) - Date.parse(`${previous}T00:00:00Z`)) /
      86_400_000,
  );
  if (elapsedDays <= 0) {
    state.lifeMeta.currentDateKey = current;
    return {};
  }
  const coveredThrough = new Date(
    Date.parse(`${current}T00:00:00Z`) - 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  const reflectedRange =
    elapsedDays === 1 ? previous : `${previous} 至 ${coveredThrough}`;

  const conversationCount = state.memories.filter((memory) => {
    const dateKey = shanghaiDateKey(new Date(memory.createdAt));
    return (
      memory.source === "conversation" &&
      dateKey >= previous &&
      dateKey < current
    );
  }).length;
  const strongestRelationship = [...state.relationships].sort(
    (a, b) => b.closeness - a.closeness,
  )[0];
  const content = `回看 ${reflectedRange}：我把生活维持在自己的节奏里，结束时精力 ${Math.round(state.needs.energy)}、心情 ${Math.round(state.needs.mood)}。${conversationCount ? `这段时间留下了 ${conversationCount} 段重要交谈。` : "这段时间比较安静，我也保留了独处的空间。"}${strongestRelationship ? `我仍然很珍惜和${strongestRelationship.name}的关系。` : ""}`;
  const memory: Memory = {
    id: `daily:${state.identity.id}:${previous}${elapsedDays > 1 ? `:through-${coveredThrough}` : ""}:v1`,
    layer: "reflection",
    content,
    importance: 0.7,
    confidence: 1,
    createdAt: state.simulatedAt,
    tags: ["每日反思", previous],
    source: "reflection",
    sensitivity: "private",
    status: "active",
    accessCount: 0,
  };

  for (const relationship of state.relationships) {
    relationship.tension = clamp(
      relationship.tension * Math.pow(0.5, elapsedDays / 7),
    );
    relationship.sharedDays += elapsedDays;
  }
  state.lifeMeta.currentDateKey = current;
  state.lifeMeta.lastReflectionDate = coveredThrough;
  state.lifeMeta.totalDaysLived += elapsedDays;

  return {
    memory,
    event: {
      id: randomUUID(),
      type: "reflection",
      summary: `苏晚完成了 ${reflectedRange} 的生活反思。`,
      at: new Date().toISOString(),
      simulatedAt: state.simulatedAt,
    },
  };
}

export function applyConversationRelationship(
  relationship: Relationship,
  message: string,
  now = new Date(),
): Relationship {
  const next = { ...relationship };
  next.lastInteraction = now.toISOString();
  next.interactionCount += 1;
  const familiarityGain = Math.max(0.015, 0.3 * (1 - next.familiarity / 100));
  next.familiarity = clamp(next.familiarity + familiarityGain);

  const personal = /请记住|我叫|我的|我喜欢|我不喜欢|我住在|我今天|我最近/.test(
    message,
  );
  const supportive = /谢谢|辛苦了|我会陪你|我答应|我理解|对不起/.test(message);
  const hostile = /闭嘴|废物|威胁|骗你|滚开/.test(message);
  if (personal)
    next.closeness = clamp(next.closeness + 0.08 * (1 - next.closeness / 100));
  if (supportive) {
    next.closeness = clamp(next.closeness + 0.12 * (1 - next.closeness / 100));
    next.trust = clamp(next.trust + 0.1 * (1 - next.trust / 100));
    next.tension = clamp(next.tension - 0.3);
  }
  if (hostile) {
    next.trust = clamp(next.trust - 0.8);
    next.tension = clamp(next.tension + 1.5);
  }
  return next;
}
