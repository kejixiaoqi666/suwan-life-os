import { createDefaultState } from "./default-state.js";
import { migrateIntegratedCapabilities } from "./capabilities.js";
import { shanghaiDateKey } from "./time.js";
import type { LifeState, Memory, Relationship } from "./types.js";

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const number = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

function migrateRelationship(
  value: unknown,
  fallback: Relationship,
): Relationship {
  const source = object(value);
  return {
    ...fallback,
    ...source,
    closeness: number(source.closeness, fallback.closeness),
    trust: number(source.trust, fallback.trust),
    familiarity: number(source.familiarity, fallback.familiarity),
    tension: number(source.tension, fallback.tension),
    interactionCount: number(
      source.interactionCount,
      fallback.interactionCount,
    ),
    sharedDays: number(source.sharedDays, fallback.sharedDays),
  } as Relationship;
}

function migrateMemory(value: unknown): Memory | undefined {
  const source = object(value);
  if (typeof source.id !== "string" || typeof source.content !== "string")
    return undefined;
  const layer =
    source.layer === "fact" || source.layer === "reflection"
      ? source.layer
      : "event";
  return {
    id: source.id,
    layer,
    content: source.content,
    importance: number(source.importance, 0.5),
    confidence: number(source.confidence, layer === "fact" ? 0.75 : 1),
    createdAt:
      typeof source.createdAt === "string"
        ? source.createdAt
        : new Date().toISOString(),
    tags: Array.isArray(source.tags)
      ? source.tags.filter((item): item is string => typeof item === "string")
      : [],
    source:
      source.source === "conversation" ||
      source.source === "life" ||
      source.source === "reflection"
        ? source.source
        : "system",
    sensitivity:
      source.sensitivity === "private" || source.sensitivity === "secret"
        ? source.sensitivity
        : "normal",
    status:
      source.status === "superseded" || source.status === "retracted"
        ? source.status
        : "active",
    factKey: typeof source.factKey === "string" ? source.factKey : undefined,
    supersedesId:
      typeof source.supersedesId === "string" ? source.supersedesId : undefined,
    lastAccessedAt:
      typeof source.lastAccessedAt === "string"
        ? source.lastAccessedAt
        : undefined,
    accessCount: number(source.accessCount, 0),
  };
}

export function migrateState(value: unknown): LifeState {
  const base = createDefaultState();
  const source = object(value);
  if (!Object.keys(source).length) throw new Error("状态文件不是有效对象");
  const simulatedAt =
    typeof source.simulatedAt === "string" &&
    !Number.isNaN(Date.parse(source.simulatedAt))
      ? source.simulatedAt
      : base.simulatedAt;
  const relationships = Array.isArray(source.relationships)
    ? source.relationships.map((item, index) =>
        migrateRelationship(
          item,
          base.relationships[index] ?? base.relationships[0],
        ),
      )
    : base.relationships;
  const memories = Array.isArray(source.memories)
    ? source.memories
        .map(migrateMemory)
        .filter((item): item is Memory => Boolean(item))
    : base.memories;
  const meta = object(source.lifeMeta);
  const capabilityTimestamp =
    typeof source.lastUpdatedAt === "string" &&
    !Number.isNaN(Date.parse(source.lastUpdatedAt))
      ? new Date(source.lastUpdatedAt)
      : new Date();

  return {
    ...base,
    ...source,
    version: 3,
    identity: { ...base.identity, ...object(source.identity) },
    personality: { ...base.personality, ...object(source.personality) },
    needs: { ...base.needs, ...object(source.needs) },
    economy: { ...base.economy, ...object(source.economy) },
    goals: { ...base.goals, ...object(source.goals) },
    relationships,
    memories: memories.slice(-200),
    lifeMeta: {
      currentDateKey:
        typeof meta.currentDateKey === "string"
          ? meta.currentDateKey
          : shanghaiDateKey(new Date(simulatedAt)),
      lastReflectionDate:
        typeof meta.lastReflectionDate === "string"
          ? meta.lastReflectionDate
          : undefined,
      lastRealTickAt:
        typeof meta.lastRealTickAt === "string" &&
        !Number.isNaN(Date.parse(meta.lastRealTickAt))
          ? meta.lastRealTickAt
          : typeof source.lastUpdatedAt === "string" &&
              !Number.isNaN(Date.parse(source.lastUpdatedAt))
            ? source.lastUpdatedAt
            : base.lifeMeta.lastRealTickAt,
      totalDaysLived: number(meta.totalDaysLived, 1),
      totalMemories: number(meta.totalMemories, memories.length),
      revision: number(meta.revision, 0),
    },
    capabilities: migrateIntegratedCapabilities(
      source.capabilities,
      capabilityTimestamp,
    ),
    approvals: Array.isArray(source.approvals)
      ? (source.approvals as LifeState["approvals"])
      : [],
    simulatedAt,
  } as LifeState;
}
