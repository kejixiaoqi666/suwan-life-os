import { createHash, randomUUID } from "node:crypto";
import type {
  CapabilityId,
  CapabilityRuntime,
  IntegratedCapabilities,
  LifeEvent,
  LifeState,
  Memory,
  PlanItem,
  SocialStory,
} from "./types.js";

export interface CapabilityDefinition {
  id: CapabilityId;
  name: string;
  source: string;
  provides: string[];
  native: boolean;
  bridgeEnvironment?: string;
  license: string;
}

export const CAPABILITY_CATALOG: CapabilityDefinition[] = [
  {
    id: "neko",
    name: "N.E.K.O 主动陪伴",
    source: "Project-N-E-K-O/N.E.K.O",
    provides: ["主动问候", "情绪状态", "陪伴节奏"],
    native: true,
    bridgeEnvironment: "NEKO_BRIDGE_URL",
    license: "Apache-2.0",
  },
  {
    id: "airi",
    name: "AIRI 身体与语音",
    source: "moeru-ai/airi",
    provides: ["浏览器语音", "身体状态", "AIRI 插件桥接"],
    native: true,
    bridgeEnvironment: "AIRI_BRIDGE_URL",
    license: "MIT",
  },
  {
    id: "ai-town",
    name: "AI Town 生活世界",
    source: "a16z-infra/ai-town",
    provides: ["可交互地点", "移动", "附近人物"],
    native: true,
    bridgeEnvironment: "AI_TOWN_BRIDGE_URL",
    license: "MIT",
  },
  {
    id: "generative-agents",
    name: "Generative Agents 规划反思",
    source: "joonspk-research/generative_agents",
    provides: ["记忆检索", "日程规划", "跨日反思"],
    native: true,
    license: "Apache-2.0",
  },
  {
    id: "letta",
    name: "Letta 长期记忆",
    source: "letta-ai/characterai-memory",
    provides: ["长期事实", "记忆检索", "事实更正"],
    native: true,
    bridgeEnvironment: "LETTA_BRIDGE_URL",
    license: "MIT",
  },
  {
    id: "cyberverse",
    name: "CyberVerse 实时交流",
    source: "Lynpoint/CyberVerse",
    provides: ["浏览器麦克风", "语音对话", "隔离媒体桥接"],
    native: true,
    bridgeEnvironment: "CYBERVERSE_BRIDGE_URL",
    license: "GPL-3.0（仅进程边界）",
  },
  {
    id: "elophanto",
    name: "EloPhanto 自主心智",
    source: "elophanto/EloPhanto",
    provides: ["自主目标", "情绪惯性", "后台心智循环"],
    native: true,
    bridgeEnvironment: "ELOPHANTO_BRIDGE_URL",
    license: "未声明（仅协议边界）",
  },
  {
    id: "oasis",
    name: "OASIS 社会模拟",
    source: "camel-ai/oasis",
    provides: ["社会事件", "城市动态", "关系触发"],
    native: true,
    bridgeEnvironment: "OASIS_BRIDGE_URL",
    license: "Apache-2.0",
  },
];

const capabilityIds = CAPABILITY_CATALOG.map((item) => item.id);

export const capabilityBridgeConfigured = (id: CapabilityId) => {
  if (
    id === "letta" &&
    (process.env.LETTA_BASE_URL || process.env.LETTA_BRIDGE_URL)?.trim() &&
    process.env.LETTA_AGENT_ID?.trim()
  )
    return true;
  const definition = CAPABILITY_CATALOG.find((item) => item.id === id);
  return Boolean(
    definition?.bridgeEnvironment &&
    process.env[definition.bridgeEnvironment]?.trim(),
  );
};

const runtime = (id: CapabilityId): CapabilityRuntime => {
  const bridgeConfigured = capabilityBridgeConfigured(id);
  return {
    id,
    enabled: true,
    mode: bridgeConfigured ? "hybrid" : "native",
    status: "active",
    runCount: 0,
  };
};

export function createIntegratedCapabilities(
  now: Date,
): IntegratedCapabilities {
  const timestamp = now.toISOString();
  return {
    runtimes: Object.fromEntries(
      capabilityIds.map((id) => [id, runtime(id)]),
    ) as Record<CapabilityId, CapabilityRuntime>,
    affect: {
      valence: 0.32,
      arousal: 0.45,
      agency: 0.72,
      loneliness: 0.18,
    },
    world: {
      placeId: "wutong-apartment",
      district: "海风区",
      nearbyRelationshipIds: [],
      lastMovedAt: timestamp,
    },
    plans: [],
    socialFeed: [],
    body: {
      activeSurface: "pixel",
      voiceEnabled: false,
    },
  };
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const finite = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

const bounded = (value: unknown, fallback: number, min = 0, max = 1) =>
  Math.max(min, Math.min(max, finite(value, fallback)));

export function migrateIntegratedCapabilities(
  value: unknown,
  now: Date,
): IntegratedCapabilities {
  const base = createIntegratedCapabilities(now);
  const source = object(value);
  const sourceRuntimes = object(source.runtimes);
  const affect = object(source.affect);
  const world = object(source.world);
  const body = object(source.body);
  const runtimes = Object.fromEntries(
    capabilityIds.map((id) => {
      const current = object(sourceRuntimes[id]);
      const fallback = base.runtimes[id];
      return [
        id,
        {
          ...fallback,
          enabled:
            typeof current.enabled === "boolean"
              ? current.enabled
              : fallback.enabled,
          mode:
            current.mode === "bridge" || current.mode === "hybrid"
              ? current.mode
              : fallback.mode,
          status:
            current.status === "degraded" || current.status === "offline"
              ? current.status
              : "active",
          lastRunAt:
            typeof current.lastRunAt === "string"
              ? current.lastRunAt
              : undefined,
          runCount: Math.max(0, Math.floor(finite(current.runCount, 0))),
          lastError:
            typeof current.lastError === "string"
              ? current.lastError.slice(0, 240)
              : undefined,
        } satisfies CapabilityRuntime,
      ];
    }),
  ) as Record<CapabilityId, CapabilityRuntime>;
  const plans = Array.isArray(source.plans)
    ? (source.plans as PlanItem[]).filter(
        (item) =>
          item &&
          typeof item.id === "string" &&
          typeof item.title === "string" &&
          ["today", "week", "life"].includes(item.horizon) &&
          ["planned", "active", "done", "paused"].includes(item.status),
      )
    : base.plans;
  const socialFeed = Array.isArray(source.socialFeed)
    ? (source.socialFeed as SocialStory[]).filter(
        (item) =>
          item &&
          typeof item.id === "string" &&
          typeof item.content === "string" &&
          typeof item.createdAt === "string",
      )
    : base.socialFeed;
  return {
    runtimes,
    affect: {
      valence: bounded(affect.valence, base.affect.valence, -1, 1),
      arousal: bounded(affect.arousal, base.affect.arousal),
      agency: bounded(affect.agency, base.affect.agency),
      loneliness: bounded(affect.loneliness, base.affect.loneliness),
      lastProactiveAt:
        typeof affect.lastProactiveAt === "string"
          ? affect.lastProactiveAt
          : undefined,
    },
    world: {
      placeId:
        typeof world.placeId === "string"
          ? world.placeId.slice(0, 80)
          : base.world.placeId,
      district:
        typeof world.district === "string"
          ? world.district.slice(0, 80)
          : base.world.district,
      nearbyRelationshipIds: Array.isArray(world.nearbyRelationshipIds)
        ? world.nearbyRelationshipIds
            .filter((item): item is string => typeof item === "string")
            .slice(0, 20)
        : [],
      lastMovedAt:
        typeof world.lastMovedAt === "string"
          ? world.lastMovedAt
          : base.world.lastMovedAt,
    },
    plans: plans.slice(-80),
    socialFeed: socialFeed.slice(-100),
    body: {
      activeSurface:
        body.activeSurface === "browser-voice" ||
        body.activeSurface === "airi" ||
        body.activeSurface === "cyberverse"
          ? body.activeSurface
          : "pixel",
      voiceEnabled:
        typeof body.voiceEnabled === "boolean" ? body.voiceEnabled : false,
      lastSpokenAt:
        typeof body.lastSpokenAt === "string" ? body.lastSpokenAt : undefined,
    },
  };
}

const touch = (
  capabilities: IntegratedCapabilities,
  id: CapabilityId,
  now: Date,
) => {
  const current = capabilities.runtimes[id];
  current.lastRunAt = now.toISOString();
  current.runCount += 1;
  current.status = "active";
  delete current.lastError;
};

const hourBucket = (date: Date, hours: number) =>
  Math.floor(date.getTime() / (hours * 3_600_000));

const deterministicIndex = (seed: string, length: number) => {
  const digest = createHash("sha256").update(seed).digest();
  return digest.readUInt32BE(0) % length;
};

const worldPlaces = [
  { id: "wutong-apartment", district: "海风区", label: "梧桐公寓" },
  { id: "design-studio", district: "创意港", label: "白潮设计工作室" },
  { id: "seaside-walk", district: "滨海区", label: "海边步道" },
  { id: "community-cafe", district: "海风区", label: "社区咖啡馆" },
  { id: "city-library", district: "旧城区", label: "临海市图书馆" },
] as const;

export const availableWorldPlaces = () =>
  worldPlaces.map(({ id, district, label }) => ({ id, district, label }));

export function moveInWorld(
  state: LifeState,
  placeId: string,
  now = new Date(),
): LifeEvent | undefined {
  const place = worldPlaces.find((item) => item.id === placeId);
  if (!place || state.capabilities.world.placeId === place.id) return undefined;
  state.capabilities.world.placeId = place.id;
  state.capabilities.world.district = place.district;
  state.capabilities.world.lastMovedAt = now.toISOString();
  state.location = place.label;
  const nearby = state.relationships.filter((relation) => {
    const score = deterministicIndex(
      `${relation.id}:${place.id}:${hourBucket(new Date(state.simulatedAt), 3)}`,
      100,
    );
    return score < 35;
  });
  state.capabilities.world.nearbyRelationshipIds = nearby.map(
    (item) => item.id,
  );
  touch(state.capabilities, "ai-town", now);
  return {
    id: randomUUID(),
    type: "world",
    summary: `苏晚去了${place.label}${nearby.length ? `，在那里遇见了${nearby.map((item) => item.name).join("、")}` : ""}。`,
    at: now.toISOString(),
    simulatedAt: state.simulatedAt,
  };
}

const socialTemplates = [
  (name: string) => `${name}分享了一家刚开的小店，问苏晚周末要不要一起去。`,
  (name: string) => `${name}在动态里发了今天的工作碎片，苏晚认真看完后点了赞。`,
  (name: string) => `${name}发来一条语音，说最近有件事很想找苏晚聊聊。`,
  (name: string) => `城市设计周公布了新展览，${name}第一时间把链接转给了苏晚。`,
];

function generateSocialStory(state: LifeState, now: Date): SocialStory {
  const relationships = state.relationships.filter(
    (item) => item.id !== "user",
  );
  const relation =
    relationships[
      deterministicIndex(
        `${state.identity.id}:${hourBucket(new Date(state.simulatedAt), 6)}`,
        Math.max(1, relationships.length),
      )
    ] ?? state.relationships[0];
  const template =
    socialTemplates[
      deterministicIndex(
        `${relation.id}:${state.simulatedAt}`,
        socialTemplates.length,
      )
    ];
  return {
    id: randomUUID(),
    actorId: relation.id,
    actorName: relation.name,
    kind: "message",
    content: template(relation.name),
    createdAt: now.toISOString(),
    simulatedAt: state.simulatedAt,
    reactions: 0,
  };
}

const updateAffect = (state: LifeState) => {
  const affect = state.capabilities.affect;
  const targetValence = (state.needs.mood - 50) / 50;
  const targetArousal = Math.max(
    0,
    Math.min(1, (100 - state.needs.energy + state.needs.social) / 200),
  );
  affect.valence = affect.valence * 0.82 + targetValence * 0.18;
  affect.arousal = affect.arousal * 0.84 + targetArousal * 0.16;
  affect.loneliness = Math.max(
    0,
    Math.min(1, affect.loneliness * 0.88 + (100 - state.needs.social) / 800),
  );
  affect.agency = Math.max(
    0,
    Math.min(
      1,
      affect.agency * 0.94 +
        (state.paused ? -0.01 : state.needs.energy > 35 ? 0.012 : -0.008),
    ),
  );
};

const planItems = (state: LifeState, now: Date): PlanItem[] => {
  const existing = new Set(state.capabilities.plans.map((item) => item.title));
  const createdAt = now.toISOString();
  return [
    ...state.goals.today.map((title) => ({
      title,
      horizon: "today" as const,
    })),
    ...state.goals.week.map((title) => ({
      title,
      horizon: "week" as const,
    })),
    ...state.goals.life.map((title) => ({
      title,
      horizon: "life" as const,
    })),
  ]
    .filter((item) => !existing.has(item.title))
    .map((item) => ({
      id: randomUUID(),
      title: item.title,
      horizon: item.horizon,
      status: "planned" as const,
      reason:
        item.horizon === "today"
          ? "与今天的生活节奏直接相关"
          : item.horizon === "week"
            ? "需要在本周持续推进"
            : "属于长期人格与人生方向",
      createdAt,
    }));
};

export interface CapabilityCycleResult {
  events: LifeEvent[];
  memories: Memory[];
}

export function runCapabilityCycle(
  state: LifeState,
  now = new Date(),
): CapabilityCycleResult {
  const events: LifeEvent[] = [];
  const memories: Memory[] = [];
  updateAffect(state);
  touch(state.capabilities, "elophanto", now);

  const additions = planItems(state, now);
  if (additions.length) {
    state.capabilities.plans.push(...additions);
    state.capabilities.plans = state.capabilities.plans.slice(-80);
    touch(state.capabilities, "generative-agents", now);
  }

  const lastSocial = state.capabilities.socialFeed.at(-1);
  const simulatedNow = new Date(state.simulatedAt);
  if (
    !lastSocial ||
    simulatedNow.getTime() - Date.parse(lastSocial.simulatedAt) >= 6 * 3_600_000
  ) {
    const story = generateSocialStory(state, now);
    state.capabilities.socialFeed.push(story);
    state.capabilities.socialFeed = state.capabilities.socialFeed.slice(-100);
    touch(state.capabilities, "oasis", now);
    events.push({
      id: randomUUID(),
      type: "social",
      summary: story.content,
      at: now.toISOString(),
      simulatedAt: state.simulatedAt,
    });
  }

  const lastProactiveAt = state.capabilities.affect.lastProactiveAt
    ? Date.parse(state.capabilities.affect.lastProactiveAt)
    : 0;
  const quietFor = now.getTime() - lastProactiveAt;
  const shouldReachOut =
    quietFor >= 4 * 3_600_000 &&
    (state.capabilities.affect.loneliness >= 0.28 ||
      state.needs.social <= 45) &&
    state.activity !== "sleeping";
  if (shouldReachOut) {
    const summary =
      state.needs.social <= 30
        ? "苏晚主动留下了一句话：今天有点想和你说说话，但不急，你有空再来。"
        : "苏晚主动分享了此刻的生活：刚才路过一阵海风，她忽然想起了你。";
    state.capabilities.affect.lastProactiveAt = now.toISOString();
    touch(state.capabilities, "neko", now);
    events.push({
      id: randomUUID(),
      type: "proactive",
      summary,
      at: now.toISOString(),
      simulatedAt: state.simulatedAt,
    });
    memories.push({
      id: randomUUID(),
      layer: "event",
      content: summary,
      importance: 0.46,
      confidence: 1,
      createdAt: state.simulatedAt,
      tags: ["主动陪伴", "情绪"],
      source: "life",
      sensitivity: "private",
      status: "active",
      accessCount: 0,
    });
  }

  touch(state.capabilities, "ai-town", now);
  touch(state.capabilities, "letta", now);
  return { events, memories };
}

export function publicCapabilityStatus(state: LifeState) {
  return CAPABILITY_CATALOG.map((definition) => {
    const runtime = state.capabilities.runtimes[definition.id];
    return {
      id: definition.id,
      name: definition.name,
      source: definition.source,
      provides: definition.provides,
      license: definition.license,
      enabled: runtime.enabled,
      mode: runtime.mode,
      status: runtime.status,
      lastRunAt: runtime.lastRunAt ?? null,
      runCount: runtime.runCount,
      bridgeConfigured: capabilityBridgeConfigured(definition.id),
    };
  });
}

const bridgeUrl = (id: CapabilityId) => {
  const definition = CAPABILITY_CATALOG.find((item) => item.id === id);
  const configured =
    definition?.bridgeEnvironment &&
    process.env[definition.bridgeEnvironment]?.trim();
  return configured ? configured.replace(/\/$/, "") : undefined;
};

export async function syncCapabilityBridge(
  id: CapabilityId,
  state: LifeState,
): Promise<{ connected: boolean; status: number | null }> {
  const endpoint = bridgeUrl(id);
  if (!endpoint) return { connected: false, status: null };
  const response = await fetch(`${endpoint}/api/suwan/sync`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(process.env.CAPABILITY_BRIDGE_TOKEN
        ? {
            authorization: `Bearer ${process.env.CAPABILITY_BRIDGE_TOKEN}`,
          }
        : {}),
    },
    body: JSON.stringify({
      version: 1,
      capability: id,
      state: {
        identity: state.identity,
        simulatedAt: state.simulatedAt,
        activity: state.activity,
        location: state.location,
        needs: state.needs,
        affect: state.capabilities.affect,
        world: state.capabilities.world,
      },
    }),
    signal: AbortSignal.timeout(8_000),
  });
  return { connected: response.ok, status: response.status };
}
