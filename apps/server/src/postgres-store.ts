import type { Pool, PoolClient, QueryResultRow } from "pg";
import { createDefaultState as buildDefaultState } from "./default-state.js";
import { migrateState } from "./migration.js";
import { retrieveMemories, type RetrievedMemory } from "./memory.js";
import { verifyPostgresMigrations } from "./postgres-migrations.js";
import {
  assertOperationId,
  assertRequestHash,
  IdempotencyConflictError,
  sanitizeOutboxError,
  type CommitResult,
  type LifeOperation,
  type LifeStorage,
  type MemoryListOptions,
  type OutboxDraft,
  type OutboxItem,
} from "./storage.js";
import type { LifeEvent, LifeState, Memory } from "./types.js";

const WORKING_MEMORY_LIMIT = 200;
const FACT_MEMORY_SEARCH_LIMIT = 1_000;
const EPISODIC_MEMORY_SEARCH_LIMIT = 1_000;
const MAX_TRANSACTION_RECORDS = 32_000;
const MAX_OUTBOX_CLAIM = 100;
const MAX_LEASE_MS = 24 * 60 * 60 * 1_000;

export interface PostgresLifeStoreOptions {
  lifeId?: string;
  createDefaultState?: () => LifeState;
  now?: () => Date;
}

interface SchemaRow extends QueryResultRow {
  life_state: string | null;
  life_operations: string | null;
  life_events: string | null;
  life_memories: string | null;
  life_outbox: string | null;
}

interface StateRow extends QueryResultRow {
  state: unknown;
  revision: string | number | bigint;
}

interface OperationRow extends QueryResultRow {
  request_hash: string;
  result: unknown;
  state_revision: string | number | bigint;
}

interface EventRow extends QueryResultRow {
  event_id: string;
  type: LifeEvent["type"];
  summary: string;
  at: Date | string;
  simulated_at: Date | string;
}

interface MemoryRow extends QueryResultRow {
  memory_id: string;
  layer: Memory["layer"];
  content: string;
  importance: number | string;
  confidence: number | string;
  tags: string[];
  source: Memory["source"];
  sensitivity: Memory["sensitivity"];
  status: Memory["status"];
  fact_key: string | null;
  supersedes_id: string | null;
  last_accessed_at: Date | string | null;
  access_count: string | number | bigint;
  created_at: Date | string;
  lexical_score?: number | string;
}

interface CountRow extends QueryResultRow {
  count: string | number | bigint;
}

interface OutboxRow extends QueryResultRow {
  outbox_id: string | number | bigint;
  operation_id: string;
  ordinal: string | number;
  topic: OutboxItem["topic"];
  payload: unknown;
  attempts: string | number;
  available_at: Date | string;
  lease_owner: string | null;
  lease_until: Date | string | null;
}

interface EncodedResult {
  format: "suwan.operation-result.v1";
  hasValue: boolean;
  value?: unknown;
}

const memoryColumns = `
  memory_id,
  layer,
  content,
  importance,
  confidence,
  tags,
  source,
  sensitivity,
  status,
  fact_key,
  supersedes_id,
  last_accessed_at,
  access_count,
  created_at
`;

const memoryCandidateColumns = `
  memory_id,
  layer,
  left(content, 4096) AS content,
  importance,
  confidence,
  tags,
  source,
  sensitivity,
  status,
  fact_key,
  supersedes_id,
  last_accessed_at,
  access_count,
  created_at
`;

const outboxColumns = `
  item.outbox_id,
  item.operation_id,
  item.ordinal,
  item.topic,
  item.payload,
  item.attempts,
  item.available_at,
  item.lease_owner,
  item.lease_until
`;

const storageError = (action: string, cause?: unknown) => {
  const source = cause as
    | (Error & { code?: string; constraint?: string; routine?: string })
    | undefined;
  console.error("postgres storage operation failed", {
    action,
    name: source?.name ?? "UnknownError",
    code: source?.code,
    constraint: source?.constraint,
    routine: source?.routine,
  });
  return new Error(`PostgreSQL 存储${action}失败，请检查服务日志`);
};

const rollbackQuietly = async (client: PoolClient) => {
  try {
    await client.query("ROLLBACK");
    return false;
  } catch {
    try {
      client.release(true);
    } catch {}
    return true;
  }
};

const boundedInteger = (
  value: number,
  fallback: number,
  minimum: number,
  maximum: number,
) => {
  const candidate = Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(Math.max(candidate, minimum), maximum);
};

const requiredIdentifier = (value: string, label: string, maximum = 128) => {
  const normalized = value.trim();
  if (
    !normalized ||
    normalized.length > maximum ||
    /[\u0000-\u001f]/.test(normalized)
  )
    throw new Error(`${label}格式无效`);
  return normalized;
};

const outboxId = (value: string) => {
  const normalized = value.trim();
  if (!/^[1-9]\d*$/.test(normalized)) throw new Error("消息编号格式无效");
  return normalized;
};

const asInteger = (value: string | number | bigint, label: string) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error(`${label}不是安全整数`);
  return parsed;
};

const asNumber = (value: string | number, label: string) => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`${label}不是有效数字`);
  return parsed;
};

const asIso = (value: Date | string, label: string) => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error(`${label}不是有效时间`);
  return date.toISOString();
};

const parseObject = (
  value: unknown,
  label: string,
): Record<string, unknown> => {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      throw new Error(`${label}不是有效 JSON`);
    }
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error(`${label}必须是对象`);
  return parsed as Record<string, unknown>;
};

const jsonObject = (value: Record<string, unknown>, label: string) => {
  const serialized = JSON.stringify(value);
  if (!serialized) throw new Error(`${label}无法序列化`);
  return serialized;
};

const encodeResult = (value: unknown) => {
  const envelope: EncodedResult = {
    format: "suwan.operation-result.v1",
    hasValue: value !== undefined,
    ...(value === undefined ? {} : { value }),
  };
  const serialized = JSON.stringify(envelope);
  if (!serialized) throw new Error("操作结果无法序列化");
  return serialized;
};

const decodeResult = <T>(value: unknown): T => {
  const parsed = parseObject(value, "操作结果");
  if (parsed.format === "suwan.operation-result.v1")
    return (parsed.hasValue ? parsed.value : undefined) as T;
  return parsed as T;
};

const stateFromRow = (row: StateRow) => {
  const state = migrateState(parseObject(row.state, "生命状态"));
  const revision = asInteger(row.revision, "状态版本");
  state.lifeMeta.revision = revision;
  return { state, revision };
};

const memoryFromRow = (row: MemoryRow): Memory => ({
  id: row.memory_id,
  layer: row.layer,
  content: row.content,
  importance: asNumber(row.importance, "记忆重要度"),
  confidence: asNumber(row.confidence, "记忆可信度"),
  createdAt: asIso(row.created_at, "记忆创建时间"),
  tags: Array.isArray(row.tags) ? row.tags : [],
  source: row.source,
  sensitivity: row.sensitivity,
  status: row.status,
  ...(row.fact_key ? { factKey: row.fact_key } : {}),
  ...(row.supersedes_id ? { supersedesId: row.supersedes_id } : {}),
  ...(row.last_accessed_at
    ? { lastAccessedAt: asIso(row.last_accessed_at, "记忆访问时间") }
    : {}),
  accessCount: asInteger(row.access_count, "记忆访问次数"),
});

const eventFromRow = (row: EventRow): LifeEvent => ({
  id: row.event_id,
  type: row.type,
  summary: row.summary,
  at: asIso(row.at, "事件时间"),
  simulatedAt: asIso(row.simulated_at, "事件模拟时间"),
});

const outboxFromRow = (row: OutboxRow): OutboxItem => ({
  id: String(row.outbox_id),
  operationId: row.operation_id,
  ordinal: asInteger(row.ordinal, "消息序号"),
  topic: row.topic,
  payload: parseObject(row.payload, "消息负载"),
  attempts: asInteger(row.attempts, "消息尝试次数"),
  availableAt: asIso(row.available_at, "消息可用时间"),
  ...(row.lease_owner ? { leaseOwner: row.lease_owner } : {}),
  ...(row.lease_until
    ? { leaseUntil: asIso(row.lease_until, "消息租约时间") }
    : {}),
});

/**
 * PostgreSQL implementation of the life storage contract.
 *
 * The pool is owned by this store and is ended by close(). Every mutating
 * method checks out exactly one client for its complete transaction.
 */
export class PostgresLifeStore implements LifeStorage {
  private readonly lifeId: string;
  private readonly defaultStateFactory: () => LifeState;
  private readonly now: () => Date;

  constructor(
    private readonly pool: Pool,
    options: PostgresLifeStoreOptions = {},
  ) {
    this.lifeId = requiredIdentifier(options.lifeId ?? "suwan", "生命编号");
    this.defaultStateFactory = options.createDefaultState ?? buildDefaultState;
    this.now = options.now ?? (() => new Date());
  }

  async init(): Promise<void> {
    let client: PoolClient | undefined;
    let begun = false;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      begun = true;

      const schema = await client.query<SchemaRow>(`
        SELECT
          to_regclass('life_state')::text AS life_state,
          to_regclass('life_operations')::text AS life_operations,
          to_regclass('life_events')::text AS life_events,
          to_regclass('life_memories')::text AS life_memories,
          to_regclass('life_outbox')::text AS life_outbox
      `);
      const tables = schema.rows[0];
      if (
        !tables?.life_state ||
        !tables.life_operations ||
        !tables.life_events ||
        !tables.life_memories ||
        !tables.life_outbox
      )
        throw new Error("数据库结构尚未迁移");
      await verifyPostgresMigrations(client);

      const state = migrateState(structuredClone(this.defaultStateFactory()));
      state.lifeMeta.revision = 0;
      const inserted = await client.query<{ life_id: string }>(
        `
          INSERT INTO life_state (
            life_id, version, revision, state, last_real_tick_at
          )
          VALUES ($1, $2, 0, $3::jsonb, $4::timestamptz)
          ON CONFLICT (life_id) DO NOTHING
          RETURNING life_id
        `,
        [
          this.lifeId,
          state.version,
          jsonObject(state as unknown as Record<string, unknown>, "默认状态"),
          state.lifeMeta.lastRealTickAt,
        ],
      );

      if (inserted.rows.length > 0) {
        for (const memory of state.memories)
          await this.insertMemory(client, null, memory);
      }

      await client.query("COMMIT");
      begun = false;
    } catch (error) {
      if (client && begun && (await rollbackQuietly(client)))
        client = undefined;
      throw storageError("初始化", error);
    } finally {
      client?.release();
    }
  }

  async close(): Promise<void> {
    try {
      await this.pool.end();
    } catch (error) {
      throw storageError("关闭", error);
    }
  }

  async readState(): Promise<LifeState> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      const result = await client.query<StateRow>(
        "SELECT state, revision FROM life_state WHERE life_id = $1",
        [this.lifeId],
      );
      if (!result.rows[0]) throw new Error("状态不存在");
      return structuredClone(stateFromRow(result.rows[0]).state);
    } catch (error) {
      throw storageError("读取状态", error);
    } finally {
      client?.release();
    }
  }

  async searchMemories(query: string, limit = 8): Promise<RetrievedMemory[]> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      const boundedLimit = boundedInteger(limit, 8, 1, 32);
      const candidates = await client.query<MemoryRow>(
        `
          WITH search_query AS (
            SELECT websearch_to_tsquery('simple', $2) AS terms
          ),
          scored AS (
            SELECT
              ${memoryCandidateColumns},
              GREATEST(
                ts_rank_cd(memory.search_document, search_query.terms),
                similarity(memory.content, $2),
                similarity(array_to_string(memory.tags, ' '), $2)
              ) AS lexical_score
            FROM life_memories AS memory
            CROSS JOIN search_query
            WHERE memory.life_id = $1
              AND memory.status = 'active'
              AND memory.sensitivity <> 'secret'
          )
          SELECT *
          FROM scored
          ORDER BY
            lexical_score DESC,
            importance DESC,
            confidence DESC,
            created_at DESC,
            memory_id DESC
          LIMIT $3
        `,
        [
          this.lifeId,
          query.slice(0, 500),
          Math.min(
            FACT_MEMORY_SEARCH_LIMIT + EPISODIC_MEMORY_SEARCH_LIMIT,
            Math.max(200, boundedLimit * 40),
          ),
        ],
      );
      const hints = new Map(
        candidates.rows.map((row) => [
          row.memory_id,
          {
            lexical: Math.max(
              0,
              Math.min(1, asNumber(row.lexical_score ?? 0, "词法相关度")),
            ),
          },
        ]),
      );
      const ranked = retrieveMemories(
        query,
        candidates.rows.map(memoryFromRow).reverse(),
        this.now(),
        boundedLimit,
        hints,
      );
      if (!ranked.length) return [];
      const full = await client.query<MemoryRow>(
        `
          SELECT ${memoryColumns}
          FROM life_memories
          WHERE life_id = $1
            AND memory_id = ANY($2::text[])
            AND status = 'active'
            AND sensitivity <> 'secret'
        `,
        [this.lifeId, ranked.map((item) => item.memory.id)],
      );
      const fullById = new Map(
        full.rows.map(memoryFromRow).map((memory) => [memory.id, memory]),
      );
      return ranked
        .map((item) => {
          const memory = fullById.get(item.memory.id);
          return memory ? { ...item, memory } : undefined;
        })
        .filter((item): item is RetrievedMemory => Boolean(item));
    } catch (error) {
      throw storageError("检索记忆", error);
    } finally {
      client?.release();
    }
  }

  async listMemories(options: MemoryListOptions = {}): Promise<Memory[]> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      const result = await client.query<MemoryRow>(
        `
          SELECT ${memoryColumns}
          FROM life_memories
          WHERE life_id = $1
            AND ($2::text IS NULL OR layer = $2)
            AND ($3::text IS NULL OR status = $3)
            AND ($4::text IS NULL OR sensitivity = $4)
          ORDER BY created_at DESC, memory_id DESC
          LIMIT $5
        `,
        [
          this.lifeId,
          options.layer ?? null,
          options.status ?? null,
          options.sensitivity ?? null,
          boundedInteger(options.limit ?? 50, 50, 1, 200),
        ],
      );
      return result.rows.map(memoryFromRow);
    } catch (error) {
      throw storageError("列出记忆", error);
    } finally {
      client?.release();
    }
  }

  async getMemory(id: string): Promise<Memory | undefined> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      const result = await client.query<MemoryRow>(
        `
          SELECT ${memoryColumns}
          FROM life_memories
          WHERE life_id = $1 AND memory_id = $2
          LIMIT 1
        `,
        [this.lifeId, id],
      );
      return result.rows[0] ? memoryFromRow(result.rows[0]) : undefined;
    } catch (error) {
      throw storageError("读取记忆", error);
    } finally {
      client?.release();
    }
  }

  async recentEvents(limit = 30): Promise<LifeEvent[]> {
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      const bounded = boundedInteger(limit, 30, 1, 200);
      const result = await client.query<EventRow>(
        `
          SELECT event_id, type, summary, at, simulated_at
          FROM life_events
          WHERE life_id = $1
          ORDER BY simulated_at DESC, event_id DESC
          LIMIT $2
        `,
        [this.lifeId, bounded],
      );
      return result.rows.map(eventFromRow);
    } catch (error) {
      throw storageError("读取事件", error);
    } finally {
      client?.release();
    }
  }

  async findOperation<T>(
    id: string,
    requestHashValue: string,
  ): Promise<CommitResult<T> | undefined> {
    const operationId = assertOperationId(id);
    const requestHash = assertRequestHash(requestHashValue);
    let client: PoolClient | undefined;
    try {
      client = await this.pool.connect();
      const receipt = await this.findOperationReceipt(client, operationId);
      if (!receipt) return undefined;
      return this.duplicateResult<T>(client, receipt, requestHash);
    } catch (error) {
      if (error instanceof IdempotencyConflictError) throw error;
      throw storageError("读取操作回执", error);
    } finally {
      client?.release();
    }
  }

  async transact<T>(operation: LifeOperation<T>): Promise<CommitResult<T>> {
    const operationId = assertOperationId(operation.id);
    const requestHash = assertRequestHash(operation.requestHash);
    let client: PoolClient | undefined;
    let begun = false;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      begun = true;

      const firstReceipt = await this.findOperationReceipt(client, operationId);
      if (firstReceipt) {
        const duplicate = await this.duplicateResult<T>(
          client,
          firstReceipt,
          requestHash,
        );
        await client.query("COMMIT");
        begun = false;
        return duplicate;
      }

      const locked = await client.query<StateRow>(
        `
          SELECT state, revision
          FROM life_state
          WHERE life_id = $1
          FOR UPDATE
        `,
        [this.lifeId],
      );
      if (!locked.rows[0]) throw new Error("状态不存在");

      // A concurrent caller may have committed the same id while this
      // transaction waited for the life-state lock.
      const receiptAfterLock = await this.findOperationReceipt(
        client,
        operationId,
      );
      if (receiptAfterLock) {
        const duplicate = await this.duplicateResult<T>(
          client,
          receiptAfterLock,
          requestHash,
          locked.rows[0],
        );
        await client.query("COMMIT");
        begun = false;
        return duplicate;
      }

      const current = stateFromRow(locked.rows[0]);
      const draft = structuredClone(current.state);
      const events: LifeEvent[] = [];
      const proposedMemories: Memory[] = [];
      const messages: OutboxDraft[] = [];
      let noChange = false;
      const result = operation.apply({
        state: draft,
        addEvents: (...items) => events.push(...structuredClone(items)),
        mergeMemories: (...items) =>
          proposedMemories.push(...structuredClone(items)),
        enqueue: (...items) => messages.push(...structuredClone(items)),
        noChange: () => {
          noChange = true;
        },
      });

      if (
        events.length > MAX_TRANSACTION_RECORDS ||
        proposedMemories.length > MAX_TRANSACTION_RECORDS ||
        messages.length > MAX_TRANSACTION_RECORDS
      )
        throw new Error("单次操作记录过多");

      const merged = await this.mergeMemories(
        client,
        operationId,
        proposedMemories,
      );
      if (merged.records > 0) {
        const working = await client.query<MemoryRow>(
          `
            SELECT ${memoryColumns}
            FROM life_memories
            WHERE life_id = $1 AND status = 'active'
            ORDER BY created_at DESC, memory_id DESC
            LIMIT $2
          `,
          [this.lifeId, WORKING_MEMORY_LIMIT],
        );
        const total = await client.query<CountRow>(
          "SELECT count(*)::bigint AS count FROM life_memories WHERE life_id = $1",
          [this.lifeId],
        );
        draft.memories = working.rows.map(memoryFromRow).reverse();
        draft.lifeMeta.totalMemories = Math.max(
          draft.lifeMeta.totalMemories + merged.accepted.length,
          asInteger(total.rows[0]?.count ?? 0, "记忆总数"),
        );
      }

      for (let ordinal = 0; ordinal < events.length; ordinal += 1) {
        const event = events[ordinal];
        await client.query(
          `
            INSERT INTO life_events (
              event_id, life_id, operation_id, ordinal, type,
              summary, at, simulated_at, payload
            )
            VALUES (
              $1, $2, $3, $4, $5,
              $6, $7::timestamptz, $8::timestamptz, '{}'::jsonb
            )
          `,
          [
            event.id,
            this.lifeId,
            operationId,
            ordinal,
            event.type,
            event.summary,
            event.at,
            event.simulatedAt,
          ],
        );
      }

      const changed =
        !noChange ||
        events.length > 0 ||
        merged.records > 0 ||
        messages.length > 0;
      const revision = changed ? current.revision + 1 : current.revision;
      if (changed) {
        draft.version = 3;
        draft.lifeMeta.revision = revision;
        draft.lastUpdatedAt = this.now().toISOString();
        await client.query(
          `
            UPDATE life_state
            SET version = $2,
                revision = $3,
                state = $4::jsonb,
                last_real_tick_at = $5::timestamptz
            WHERE life_id = $1
          `,
          [
            this.lifeId,
            draft.version,
            revision,
            jsonObject(draft as unknown as Record<string, unknown>, "生命状态"),
            draft.lifeMeta.lastRealTickAt,
          ],
        );
      }

      await client.query(
        `
          INSERT INTO life_operations (
            operation_id, life_id, kind, request_hash, result, state_revision
          )
          VALUES ($1, $2, $3, $4, $5::jsonb, $6)
        `,
        [
          operationId,
          this.lifeId,
          operation.kind,
          requestHash,
          encodeResult(result),
          revision,
        ],
      );

      for (let ordinal = 0; ordinal < messages.length; ordinal += 1) {
        const message = messages[ordinal];
        await client.query(
          `
            INSERT INTO life_outbox (
              life_id, operation_id, ordinal, topic, payload
            )
            VALUES ($1, $2, $3, $4, $5::jsonb)
          `,
          [
            this.lifeId,
            operationId,
            ordinal,
            message.topic,
            jsonObject(message.payload, "消息负载"),
          ],
        );
      }

      await client.query("COMMIT");
      begun = false;
      return {
        result,
        state: structuredClone(changed ? draft : current.state),
        revision,
        duplicate: false,
        events: structuredClone(events),
        memories: structuredClone(merged.accepted),
      };
    } catch (error) {
      if (client && begun && (await rollbackQuietly(client)))
        client = undefined;
      if (error instanceof IdempotencyConflictError) throw error;
      throw storageError("提交事务", error);
    } finally {
      client?.release();
    }
  }

  async claimOutbox(
    workerId: string,
    limit: number,
    leaseMs: number,
  ): Promise<OutboxItem[]> {
    const owner = requiredIdentifier(workerId, "工作进程编号");
    const boundedLimit = boundedInteger(limit, 1, 1, MAX_OUTBOX_CLAIM);
    const boundedLease = boundedInteger(leaseMs, 30_000, 1_000, MAX_LEASE_MS);
    let client: PoolClient | undefined;
    let begun = false;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      begun = true;
      const result = await client.query<OutboxRow>(
        `
          WITH candidates AS (
            SELECT outbox_id
            FROM life_outbox
            WHERE life_id = $1
              AND delivered_at IS NULL
              AND available_at <= clock_timestamp()
              AND (lease_until IS NULL OR lease_until <= clock_timestamp())
            ORDER BY available_at, outbox_id
            LIMIT $2
            FOR UPDATE SKIP LOCKED
          )
          UPDATE life_outbox AS item
          SET lease_owner = $3,
              lease_until = clock_timestamp()
                + ($4::double precision * interval '1 millisecond'),
              attempts = item.attempts + 1
          FROM candidates
          WHERE item.outbox_id = candidates.outbox_id
          RETURNING ${outboxColumns}
        `,
        [this.lifeId, boundedLimit, owner, boundedLease],
      );
      await client.query("COMMIT");
      begun = false;
      return result.rows.map(outboxFromRow);
    } catch (error) {
      if (client && begun && (await rollbackQuietly(client)))
        client = undefined;
      throw storageError("领取消息", error);
    } finally {
      client?.release();
    }
  }

  async ackOutbox(workerId: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const owner = requiredIdentifier(workerId, "工作进程编号");
    const normalizedIds = [...new Set(ids.map(outboxId))];
    let client: PoolClient | undefined;
    let begun = false;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      begun = true;
      const delivered = await client.query<{ operation_id: string }>(
        `
          DELETE FROM life_outbox
          WHERE life_id = $1
            AND outbox_id = ANY($2::bigint[])
            AND lease_owner = $3
            AND delivered_at IS NULL
          RETURNING operation_id
        `,
        [this.lifeId, normalizedIds, owner],
      );
      const deliveredOperationIds = [
        ...new Set(delivered.rows.map((row) => row.operation_id)),
      ];
      if (deliveredOperationIds.length)
        await client.query(
          `
            DELETE FROM life_operations AS operation
            WHERE operation.life_id = $1
              AND operation.kind = 'tick'
              AND operation.operation_id = ANY($2::text[])
              AND NOT EXISTS (
                SELECT 1 FROM life_events AS event
                WHERE event.life_id = operation.life_id
                  AND event.operation_id = operation.operation_id
              )
              AND NOT EXISTS (
                SELECT 1 FROM life_memories AS memory
                WHERE memory.life_id = operation.life_id
                  AND memory.operation_id = operation.operation_id
              )
              AND NOT EXISTS (
                SELECT 1 FROM life_outbox AS pending
                WHERE pending.life_id = operation.life_id
                  AND pending.operation_id = operation.operation_id
              )
          `,
          [this.lifeId, deliveredOperationIds],
        );
      await client.query("COMMIT");
      begun = false;
    } catch (error) {
      if (client && begun && (await rollbackQuietly(client)))
        client = undefined;
      throw storageError("确认消息", error);
    } finally {
      client?.release();
    }
  }

  async retryOutbox(
    workerId: string,
    id: string,
    error: string,
    retryAt: Date,
  ): Promise<void> {
    const owner = requiredIdentifier(workerId, "工作进程编号");
    const normalizedId = outboxId(id);
    if (!(retryAt instanceof Date) || Number.isNaN(retryAt.getTime()))
      throw new Error("重试时间格式无效");
    const safeError = sanitizeOutboxError(error);
    let client: PoolClient | undefined;
    let begun = false;
    try {
      client = await this.pool.connect();
      await client.query("BEGIN");
      begun = true;
      await client.query(
        `
          UPDATE life_outbox
          SET available_at = $4::timestamptz,
              lease_owner = NULL,
              lease_until = NULL,
              last_error = $5
          WHERE life_id = $1
            AND outbox_id = $2::bigint
            AND lease_owner = $3
            AND delivered_at IS NULL
        `,
        [this.lifeId, normalizedId, owner, retryAt.toISOString(), safeError],
      );
      await client.query("COMMIT");
      begun = false;
    } catch (error) {
      if (client && begun && (await rollbackQuietly(client)))
        client = undefined;
      throw storageError("重试消息", error);
    } finally {
      client?.release();
    }
  }

  private async findOperationReceipt(
    client: PoolClient,
    operationId: string,
  ): Promise<OperationRow | undefined> {
    const found = await client.query<OperationRow>(
      `
        SELECT request_hash, result, state_revision
        FROM life_operations
        WHERE life_id = $1 AND operation_id = $2
      `,
      [this.lifeId, operationId],
    );
    return found.rows[0];
  }

  private async duplicateResult<T>(
    client: PoolClient,
    receipt: OperationRow,
    requestHash: string,
    knownState?: StateRow,
  ): Promise<CommitResult<T>> {
    if (receipt.request_hash.trim().toLowerCase() !== requestHash)
      throw new IdempotencyConflictError();
    let stateRow = knownState;
    if (!stateRow) {
      const current = await client.query<StateRow>(
        "SELECT state, revision FROM life_state WHERE life_id = $1",
        [this.lifeId],
      );
      stateRow = current.rows[0];
    }
    if (!stateRow) throw new Error("状态不存在");
    return {
      result: decodeResult<T>(receipt.result),
      state: structuredClone(stateFromRow(stateRow).state),
      revision: asInteger(receipt.state_revision, "提交版本"),
      duplicate: true,
      events: [],
      memories: [],
    };
  }

  private async mergeMemories(
    client: PoolClient,
    operationId: string,
    memories: Memory[],
  ): Promise<{ accepted: Memory[]; records: number }> {
    const accepted: Memory[] = [];
    let records = 0;
    for (const original of memories) {
      const memory = structuredClone(original);
      if (memory.factKey) {
        const previous = await client.query<MemoryRow>(
          `
            SELECT ${memoryColumns}
            FROM life_memories
            WHERE life_id = $1
              AND fact_key = $2
              AND status = 'active'
            FOR UPDATE
          `,
          [this.lifeId, memory.factKey],
        );
        const existing = previous.rows[0]
          ? memoryFromRow(previous.rows[0])
          : undefined;
        if (existing?.content === memory.content) {
          await client.query(
            `
              UPDATE life_memories
              SET confidence = LEAST(1, confidence + 0.08)
              WHERE life_id = $1 AND memory_id = $2
            `,
            [this.lifeId, existing.id],
          );
          records += 1;
          continue;
        }
        if (existing) {
          await client.query(
            `
              UPDATE life_memories
              SET status = 'superseded'
              WHERE life_id = $1 AND memory_id = $2
            `,
            [this.lifeId, existing.id],
          );
          memory.supersedesId = existing.id;
          records += 1;
        }
      }
      await this.insertMemory(client, operationId, memory);
      accepted.push(memory);
      records += 1;
    }
    return { accepted, records };
  }

  private async insertMemory(
    client: PoolClient,
    operationId: string | null,
    memory: Memory,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO life_memories (
          memory_id, life_id, operation_id, layer, content,
          importance, confidence, tags, source, sensitivity,
          status, fact_key, supersedes_id, last_accessed_at,
          access_count, metadata, created_at
        )
        VALUES (
          $1, $2, $3, $4, $5,
          $6, $7, $8::text[], $9, $10,
          $11, $12, $13, $14::timestamptz,
          $15, '{}'::jsonb, $16::timestamptz
        )
      `,
      [
        memory.id,
        this.lifeId,
        operationId,
        memory.layer,
        memory.content,
        memory.importance,
        memory.confidence,
        memory.tags,
        memory.source,
        memory.sensitivity,
        memory.status,
        memory.factKey ?? null,
        memory.supersedesId ?? null,
        memory.lastAccessedAt ?? null,
        memory.accessCount ?? 0,
        memory.createdAt,
      ],
    );
  }
}
