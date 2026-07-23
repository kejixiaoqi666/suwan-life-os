import type { RetrievedMemory } from "./memory.js";
import type { LifeEvent, LifeState, Memory } from "./types.js";

export type OperationKind =
  | "chat"
  | "control"
  | "tick"
  | "reflection"
  | "approval"
  | "memory"
  | "capability"
  | "world"
  | "system"
  | "migration";

export type OutboxTopic = "state.changed" | "event.created";

export interface OutboxDraft {
  topic: OutboxTopic;
  payload: Record<string, unknown>;
}

export interface OutboxItem extends OutboxDraft {
  id: string;
  operationId: string;
  ordinal: number;
  attempts: number;
  availableAt: string;
  leaseOwner?: string;
  leaseUntil?: string;
}

export interface LifeTransaction {
  readonly state: LifeState;
  addEvents(...events: LifeEvent[]): void;
  mergeMemories(...memories: Memory[]): void;
  enqueue(...messages: OutboxDraft[]): void;
  noChange(): void;
}

export interface LifeOperation<T> {
  id: string;
  kind: OperationKind;
  requestHash: string;
  apply(transaction: LifeTransaction): T;
}

export interface CommitResult<T> {
  result: T;
  state: LifeState;
  revision: number;
  duplicate: boolean;
  events: LifeEvent[];
  memories: Memory[];
}

export interface MemoryListOptions {
  limit?: number;
  layer?: Memory["layer"];
  status?: Memory["status"];
  sensitivity?: Memory["sensitivity"];
}

export interface LifeStorage {
  init(): Promise<void>;
  close(): Promise<void>;
  readState(): Promise<LifeState>;
  searchMemories(query: string, limit?: number): Promise<RetrievedMemory[]>;
  listMemories(options?: MemoryListOptions): Promise<Memory[]>;
  getMemory(id: string): Promise<Memory | undefined>;
  recentEvents(limit?: number): Promise<LifeEvent[]>;
  findOperation<T>(
    id: string,
    requestHash: string,
  ): Promise<CommitResult<T> | undefined>;
  transact<T>(operation: LifeOperation<T>): Promise<CommitResult<T>>;
  claimOutbox(
    workerId: string,
    limit: number,
    leaseMs: number,
  ): Promise<OutboxItem[]>;
  ackOutbox(workerId: string, ids: string[]): Promise<void>;
  retryOutbox(
    workerId: string,
    id: string,
    error: string,
    retryAt: Date,
  ): Promise<void>;
}

export const assertOperationId = (value: string) => {
  const normalized = value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(normalized))
    throw new Error("幂等键必须为 8-128 个安全字符");
  return normalized;
};

export const assertRequestHash = (value: string) => {
  const normalized = value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalized))
    throw new Error("命令请求哈希必须是 SHA-256");
  return normalized;
};

export class IdempotencyConflictError extends Error {
  constructor() {
    super("相同幂等键已经用于不同请求");
    this.name = "IdempotencyConflictError";
  }
}

export const sanitizeOutboxError = (value: string) =>
  value
    .replace(/\bBearer\s+\S+/gi, "Bearer [已隐藏]")
    .replace(/\b(?:sk|ghp|github_pat)-?[A-Za-z0-9_]{12,}\b/gi, "[已隐藏]")
    .replace(
      /(authorization|api[_ -]?key|token|password|密码|口令)\s*[:=：]\s*\S+/gi,
      "$1=[已隐藏]",
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500) || "投递失败";
