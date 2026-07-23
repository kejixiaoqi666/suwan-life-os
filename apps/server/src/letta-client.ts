import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { RetrievedMemory } from "./memory.js";
import type { LifeState, Memory } from "./types.js";

type FetchLike = typeof fetch;

export interface LettaAdapterConfig {
  baseUrl: string;
  agentId: string;
  apiKey?: string;
  apiKeyFile?: string;
  queryEnabled?: boolean;
  syncPrivate?: boolean;
  timeoutMs?: number;
}

interface LettaPassage {
  id?: unknown;
  content?: unknown;
  text?: unknown;
  score?: unknown;
  created_at?: unknown;
  createdAt?: unknown;
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const boundedScore = (value: unknown, fallback = 0.65) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(1, number)) : fallback;
};

const safeIso = (value: unknown) => {
  if (typeof value !== "string") return new Date().toISOString();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime())
    ? new Date().toISOString()
    : parsed.toISOString();
};

const passagesFrom = (value: unknown): LettaPassage[] => {
  if (Array.isArray(value)) return value as LettaPassage[];
  const source = object(value);
  for (const key of ["items", "results", "passages"]) {
    if (Array.isArray(source[key])) return source[key] as LettaPassage[];
  }
  return [];
};

const memoryFromPassage = (
  passage: LettaPassage,
  index: number,
): RetrievedMemory | undefined => {
  const content =
    typeof passage.content === "string"
      ? passage.content
      : typeof passage.text === "string"
        ? passage.text
        : "";
  if (!content.trim()) return undefined;
  const externalId =
    typeof passage.id === "string"
      ? passage.id
      : createHash("sha256")
          .update(`${index}:${content}`, "utf8")
          .digest("hex")
          .slice(0, 24);
  const score = boundedScore(passage.score);
  const memory: Memory = {
    id: `letta:${externalId}`,
    layer: "event",
    content: content.trim().slice(0, 4_000),
    importance: score,
    confidence: 0.8,
    createdAt: safeIso(passage.created_at ?? passage.createdAt),
    tags: ["Letta", "外部归档记忆"],
    source: "system",
    sensitivity: "private",
    status: "active",
    accessCount: 0,
  };
  return {
    memory,
    score,
    signals: {
      lexical: score,
      importance: memory.importance,
      confidence: memory.confidence,
      recency: 0.7,
    },
  };
};

export class LettaAdapter {
  readonly configured: boolean;
  readonly queryEnabled: boolean;
  readonly syncPrivate: boolean;
  private readonly baseUrl: string;
  private readonly agentId: string;
  private readonly timeoutMs: number;

  constructor(
    private readonly config: LettaAdapterConfig,
    private readonly fetcher: FetchLike = fetch,
  ) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.agentId = config.agentId.trim();
    this.timeoutMs = Math.min(
      Math.max(config.timeoutMs ?? 8_000, 1_000),
      30_000,
    );
    this.configured = Boolean(this.baseUrl && this.agentId);
    this.queryEnabled = this.configured && config.queryEnabled === true;
    this.syncPrivate = config.syncPrivate === true;
  }

  private async apiKey() {
    if (this.config.apiKeyFile)
      return (await readFile(this.config.apiKeyFile, "utf8")).trim();
    return this.config.apiKey?.trim() ?? "";
  }

  private async request(path: string, init: RequestInit = {}) {
    if (!this.configured) throw new Error("Letta 尚未配置");
    const apiKey = await this.apiKey();
    return this.fetcher(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  async searchArchive(query: string, limit = 8): Promise<RetrievedMemory[]> {
    if (!this.queryEnabled || !query.trim()) return [];
    const search = new URLSearchParams({
      query: query.trim().slice(0, 500),
      limit: String(Math.min(Math.max(Math.floor(limit), 1), 20)),
    });
    const response = await this.request(
      `/v1/agents/${encodeURIComponent(this.agentId)}/archival-memory/search?${search}`,
    );
    if (!response.ok)
      throw new Error(`Letta 归档检索失败：HTTP ${response.status}`);
    const passages = passagesFrom(await response.json());
    return passages
      .map(memoryFromPassage)
      .filter((item): item is RetrievedMemory => Boolean(item))
      .slice(0, limit);
  }

  async pushArchive(memory: Memory): Promise<{ status: number }> {
    if (!this.syncPrivate && memory.sensitivity !== "normal")
      throw new Error("Letta 私密记忆同步未授权");
    const response = await this.request(
      `/v1/agents/${encodeURIComponent(this.agentId)}/archival-memory`,
      {
        method: "POST",
        body: JSON.stringify({
          content: `[suwan:${memory.id}] ${memory.content}`,
        }),
      },
    );
    if (!response.ok)
      throw new Error(`Letta 归档写入失败：HTTP ${response.status}`);
    return { status: response.status };
  }

  async syncCoreState(
    state: LifeState,
  ): Promise<{ connected: boolean; status: number | null }> {
    if (!this.configured) return { connected: false, status: null };
    const user = state.relationships.find((item) => item.id === "user");
    const personaValue = [
      `姓名：${state.identity.name}`,
      `年龄：${state.identity.age}`,
      `职业：${state.identity.occupation}`,
      `城市：${state.identity.city}`,
      `当前生活：${state.activity}，位于${state.location}`,
      `价值观：${state.personality.values.join("、")}`,
    ].join("\n");
    const privateFacts = this.syncPrivate
      ? state.memories
          .filter(
            (memory) =>
              memory.layer === "fact" &&
              memory.status === "active" &&
              memory.sensitivity !== "secret",
          )
          .slice(-20)
          .map((memory) => `- ${memory.content}`)
      : [];
    const humanValue = [
      "关系对象：所有者",
      user
        ? `熟悉度 ${Math.round(user.familiarity)}，亲密度 ${Math.round(user.closeness)}，信任 ${Math.round(user.trust)}`
        : "关系尚在建立",
      this.syncPrivate
        ? `已明确授权同步的事实：\n${privateFacts.join("\n") || "- 暂无"}`
        : "私密事实未授权发送到 Letta。",
    ].join("\n");
    const updates = [
      ["persona", personaValue],
      ["human", humanValue],
    ] as const;
    let lastStatus = 200;
    for (const [label, value] of updates) {
      const response = await this.request(
        `/v1/agents/${encodeURIComponent(this.agentId)}/core-memory/blocks/${label}`,
        {
          method: "PATCH",
          body: JSON.stringify({ value }),
        },
      );
      lastStatus = response.status;
      if (!response.ok) return { connected: false, status: response.status };
    }
    return { connected: true, status: lastStatus };
  }
}

export function createLettaAdapterFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  fetcher: FetchLike = fetch,
) {
  const baseUrl = (
    environment.LETTA_BASE_URL ||
    environment.LETTA_BRIDGE_URL ||
    ""
  ).trim();
  const agentId = (environment.LETTA_AGENT_ID || "").trim();
  return new LettaAdapter(
    {
      baseUrl,
      agentId,
      apiKey: environment.LETTA_API_KEY,
      apiKeyFile: environment.LETTA_API_KEY_FILE,
      queryEnabled: environment.LETTA_QUERY_ENABLED === "true",
      syncPrivate: environment.LETTA_SYNC_PRIVATE === "true",
    },
    fetcher,
  );
}
