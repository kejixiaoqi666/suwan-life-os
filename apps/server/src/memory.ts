import { randomUUID } from "node:crypto";
import type { Memory } from "./types.js";

const secretPatterns = [
  /\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\b\d{8,12}:AA[A-Za-z0-9_-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/gi,
  /(?:\b(?:authorization|api[_ -]?key|access[_ -]?key|token|password|passwd|passphrase|secret|secret[_ -]?key|client[_ -]?secret|app[_ -]?secret|private[_ -]?key)\b|密码|口令)\s*[:=：]\s*[^,，;；\r\n]{1,2048}/gi,
];

export function redactSecrets(text: string): {
  text: string;
  redacted: boolean;
} {
  let redacted = false;
  let result = text;
  for (const pattern of secretPatterns) {
    result = result.replace(pattern, () => {
      redacted = true;
      return "[已隐藏敏感信息]";
    });
  }
  return { text: result, redacted };
}

export function tokenize(text: string): Set<string> {
  const normalized = text.toLowerCase().normalize("NFKC");
  const tokens = new Set<string>();
  for (const word of normalized.match(/[a-z0-9_]{2,}/g) ?? []) tokens.add(word);
  const chinese = normalized.replace(/[^\p{Script=Han}]/gu, "");
  if (chinese.length === 1) tokens.add(chinese);
  else
    for (let index = 0; index + 1 < chinese.length; index += 1)
      tokens.add(chinese.slice(index, index + 2));
  return tokens;
}

const overlap = (left: Set<string>, right: Set<string>) => {
  if (!left.size || !right.size) return 0;
  let matches = 0;
  for (const token of left) if (right.has(token)) matches += 1;
  return matches / Math.sqrt(left.size * right.size);
};

export interface RetrievedMemory {
  memory: Memory;
  score: number;
  signals?: {
    lexical: number;
    importance: number;
    confidence: number;
    recency: number;
  };
}

export interface MemoryRetrievalHint {
  lexical?: number;
}

export function retrieveMemories(
  query: string,
  memories: Memory[],
  now = new Date(),
  limit = 8,
  hints: ReadonlyMap<string, MemoryRetrievalHint> = new Map(),
): RetrievedMemory[] {
  const queryTokens = tokenize(query);
  return memories
    .filter(
      (memory) => memory.status === "active" && memory.sensitivity !== "secret",
    )
    .map((memory) => {
      const contentTokens = tokenize(
        `${memory.content} ${memory.tags.join(" ")}`,
      );
      const tokenRelevance = overlap(queryTokens, contentTokens);
      const hintedRelevance = Math.max(
        0,
        Math.min(1, hints.get(memory.id)?.lexical ?? 0),
      );
      const relevance = Math.max(tokenRelevance, hintedRelevance);
      const ageDays = Math.max(
        0,
        (now.getTime() - new Date(memory.createdAt).getTime()) / 86_400_000,
      );
      const recency =
        memory.layer === "fact"
          ? Math.max(0.45, Math.exp(-ageDays / 90))
          : Math.exp(-ageDays / 30);
      const layerBonus =
        memory.layer === "fact"
          ? 0.08
          : memory.layer === "reflection"
            ? 0.05
            : 0;
      const score =
        relevance * 0.38 +
        memory.importance * 0.27 +
        memory.confidence * 0.15 +
        recency * 0.2 +
        layerBonus;
      return {
        memory,
        score,
        relevance,
        signals: {
          lexical: relevance,
          importance: memory.importance,
          confidence: memory.confidence,
          recency,
        },
      };
    })
    .filter((item) => item.relevance > 0 && item.score >= 0.24)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.memory.createdAt.localeCompare(a.memory.createdAt),
    )
    .slice(0, Math.min(Math.max(limit, 1), 12))
    .map(({ memory, score, signals }) => ({ memory, score, signals }));
}

export function memoryContext(
  items: RetrievedMemory[],
  maxCharacters = 1800,
): string {
  const quotas = { fact: 3, event: 3, reflection: 2 };
  const selected: string[] = [];
  let used = 0;
  for (const { memory } of items) {
    if (quotas[memory.layer] <= 0) continue;
    const line = `- [${memory.layer}/${memory.id}] ${memory.content.replace(/\s+/g, " ").trim()}`;
    if (used + line.length > maxCharacters) continue;
    selected.push(line);
    used += line.length;
    quotas[memory.layer] -= 1;
  }
  return selected.join("\n");
}

export function createConversationMemory(
  message: string,
  reply: string,
  createdAt = new Date(),
): Memory {
  const safeMessage = redactSecrets(message);
  const safeReply = redactSecrets(reply);
  return {
    id: randomUUID(),
    layer: "event",
    content: `你说：“${safeMessage.text.slice(0, 300)}” 苏晚回答：“${safeReply.text.slice(0, 500)}”`,
    importance: /请记住|重要|承诺|难过|开心|害怕/.test(message) ? 0.72 : 0.5,
    confidence: 1,
    createdAt: createdAt.toISOString(),
    tags: ["对话", "你"],
    source: "conversation",
    sensitivity: "private",
    status: "active",
    accessCount: 0,
  };
}

export function extractFacts(
  message: string,
  createdAt = new Date(),
): Memory[] {
  if (redactSecrets(message).redacted) return [];
  const candidates: Array<{
    key: string;
    value?: string;
    describe?: (value: string) => string;
    multiValue?: boolean;
  }> = [
    {
      key: "user.name",
      value: message.match(/(?:我叫|我的名字是)\s*([^，。！？!?]{1,20})/)?.[1],
    },
    {
      key: "user.preference.like",
      value: message.match(/我(?:很|最)?喜欢\s*([^，。！？!?]{1,40})/)?.[1],
      describe: (value) => `用户喜欢${value}`,
      multiValue: true,
    },
    {
      key: "user.preference.dislike",
      value: message.match(/我(?:很|最)?不喜欢\s*([^，。！？!?]{1,40})/)?.[1],
      describe: (value) => `用户不喜欢${value}`,
      multiValue: true,
    },
    {
      key: "user.home",
      value: message.match(/我住在\s*([^，。！？!?]{1,40})/)?.[1],
    },
    {
      key: "user.birthday",
      value: message.match(/我的生日(?:是|在)\s*([^，。！？!?]{1,30})/)?.[1],
    },
    {
      key: "user.explicit",
      value: message.match(/请(?:你)?记住\s*([^。！？!?]{2,80})/)?.[1],
      multiValue: true,
    },
  ];
  return candidates.flatMap(
    ({ key, value, describe = (content) => content, multiValue }) => {
      const normalized = value?.trim();
      if (!normalized) return [];
      const entity = normalized
        .normalize("NFKC")
        .toLowerCase()
        .replace(/\s+/g, " ");
      const factKey = multiValue
        ? key.startsWith("user.preference")
          ? `user.preference:${entity}`
          : `${key}:${entity}`
        : key;
      return [
        {
          id: randomUUID(),
          layer: "fact" as const,
          content: describe(normalized),
          factKey,
          importance: key === "user.explicit" ? 0.84 : 0.74,
          confidence: 0.82,
          createdAt: createdAt.toISOString(),
          tags: ["你", "事实", key, normalized],
          source: "conversation" as const,
          sensitivity: "private" as const,
          status: "active" as const,
          accessCount: 0,
        },
      ];
    },
  );
}

export function mergeFacts(
  existing: Memory[],
  incoming: Memory[],
): { active: Memory[]; accepted: Memory[] } {
  const active = existing.map((memory) => ({ ...memory }));
  const accepted: Memory[] = [];
  for (const next of incoming) {
    if (!next.factKey) {
      accepted.push(next);
      continue;
    }
    const same = [...active, ...accepted].find(
      (memory) =>
        memory.status === "active" &&
        memory.factKey === next.factKey &&
        memory.content === next.content,
    );
    if (same) {
      same.confidence = Math.min(1, same.confidence + 0.08);
      continue;
    }
    const previous = [...active, ...accepted].find(
      (memory) => memory.status === "active" && memory.factKey === next.factKey,
    );
    if (previous) {
      previous.status = "superseded";
      next.supersedesId = previous.id;
    }
    accepted.push(next);
  }
  return { active, accepted };
}
