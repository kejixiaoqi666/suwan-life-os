import assert from "node:assert/strict";
import test from "node:test";
import type { Pool } from "pg";
import { createDefaultState } from "./default-state.js";
import { PostgresLifeStore } from "./postgres-store.js";
import { IdempotencyConflictError } from "./storage.js";
import type { LifeState } from "./types.js";

interface QueryCall {
  sql: string;
  normalizedSql: string;
  parameters?: unknown[];
}

interface OperationReceipt {
  request_hash: string;
  result: unknown;
  state_revision: number;
}

interface ClaimedOutboxRow {
  outbox_id: string;
  operation_id: string;
  ordinal: number;
  topic: "state.changed" | "event.created";
  payload: Record<string, unknown>;
  attempts: number;
  available_at: string;
  lease_owner: string;
  lease_until: string;
}

class RecordingPoolClient {
  readonly calls: QueryCall[] = [];
  readonly operationReceipts: OperationReceipt[][] = [];
  claimedOutboxRows: ClaimedOutboxRow[] = [];
  acknowledgedOperationRows: Array<{ operation_id: string }> = [];
  releaseCount = 0;
  readonly releaseArguments: Array<unknown> = [];
  failRollback = false;

  constructor(
    readonly state: LifeState,
    readonly revision: number,
  ) {}

  async query<Row = Record<string, unknown>>(
    sql: string,
    parameters?: unknown[],
  ): Promise<{ rows: Row[] }> {
    const normalizedSql = sql.replace(/\s+/g, " ").trim();
    this.calls.push({ sql, normalizedSql, parameters });
    if (normalizedSql === "ROLLBACK" && this.failRollback)
      throw new Error("connection lost during rollback");

    if (
      normalizedSql.startsWith(
        "SELECT request_hash, result, state_revision FROM life_operations",
      )
    ) {
      return {
        rows: (this.operationReceipts.shift() ?? []) as Row[],
      };
    }
    if (normalizedSql.startsWith("SELECT state, revision FROM life_state")) {
      return {
        rows: [
          {
            state: structuredClone(this.state),
            revision: this.revision,
          },
        ] as Row[],
      };
    }
    if (normalizedSql.startsWith("WITH candidates AS")) {
      return { rows: this.claimedOutboxRows as Row[] };
    }
    if (normalizedSql.startsWith("DELETE FROM life_outbox")) {
      return { rows: this.acknowledgedOperationRows as Row[] };
    }
    return { rows: [] };
  }

  release(error?: unknown) {
    this.releaseCount += 1;
    this.releaseArguments.push(error);
  }
}

class RecordingPool {
  connectCount = 0;

  constructor(readonly client: RecordingPoolClient) {}

  async connect() {
    this.connectCount += 1;
    return this.client;
  }
}

const requestHashA = "a".repeat(64);
const requestHashB = "b".repeat(64);
const fixedNow = new Date("2026-07-23T12:00:00.000Z");

function fixture(revision = 7) {
  const state = createDefaultState();
  state.lifeMeta.revision = revision;
  const client = new RecordingPoolClient(state, revision);
  const pool = new RecordingPool(client);
  const store = new PostgresLifeStore(pool as unknown as Pool, {
    lifeId: "suwan",
    now: () => fixedNow,
  });
  return { state, client, pool, store };
}

test("transact keeps every SQL statement on one checked-out client through commit", async () => {
  const { client, pool, store } = fixture();
  let applyCount = 0;

  const committed = await store.transact({
    id: "control:test-0001",
    kind: "control",
    requestHash: requestHashA,
    apply(transaction) {
      applyCount += 1;
      transaction.state.paused = true;
      transaction.addEvents({
        id: "event-control-0001",
        type: "system",
        summary: "生活控制已暂停。",
        at: fixedNow.toISOString(),
        simulatedAt: transaction.state.simulatedAt,
      });
      transaction.enqueue({
        topic: "state.changed",
        payload: { lifeId: "suwan", revision: 8 },
      });
      return { ok: true };
    },
  });

  assert.equal(pool.connectCount, 1);
  assert.equal(client.releaseCount, 1);
  assert.equal(applyCount, 1);
  assert.equal(committed.duplicate, false);
  assert.equal(committed.revision, 8);
  assert.equal(committed.state.paused, true);
  assert.deepEqual(committed.result, { ok: true });

  const statements = client.calls.map((call) => call.normalizedSql);
  assert.equal(statements[0], "BEGIN");
  assert.match(statements[1], /^SELECT request_hash, result, state_revision/);
  assert.match(statements[2], /^SELECT state, revision FROM life_state/);
  assert.match(statements[2], /FOR UPDATE$/);
  assert.match(statements[3], /^SELECT request_hash, result, state_revision/);
  assert.match(statements[4], /^INSERT INTO life_events/);
  assert.match(statements[5], /^UPDATE life_state/);
  assert.match(statements[6], /^INSERT INTO life_operations/);
  assert.match(statements[7], /^INSERT INTO life_outbox/);
  assert.equal(statements[8], "COMMIT");
  assert.equal(statements.includes("ROLLBACK"), false);
});

test("same operation id and request hash returns the stored result without apply", async () => {
  const { client, pool, store } = fixture(12);
  client.operationReceipts.push([
    {
      request_hash: requestHashA,
      result: {
        format: "suwan.operation-result.v1",
        hasValue: true,
        value: { reply: "已经处理" },
      },
      state_revision: 9,
    },
  ]);
  let applyCount = 0;

  const duplicate = await store.transact({
    id: "chat:test-duplicate",
    kind: "chat",
    requestHash: requestHashA,
    apply() {
      applyCount += 1;
      return { reply: "不应执行" };
    },
  });

  assert.equal(pool.connectCount, 1);
  assert.equal(client.releaseCount, 1);
  assert.equal(applyCount, 0);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.revision, 9);
  assert.deepEqual(duplicate.result, { reply: "已经处理" });
  assert.equal(duplicate.state.lifeMeta.revision, 12);
  assert.equal(
    client.calls.some((call) => /FOR UPDATE/.test(call.normalizedSql)),
    false,
  );
  assert.equal(
    client.calls.some((call) =>
      /^(INSERT INTO|UPDATE) life_(events|operations|outbox|state)/.test(
        call.normalizedSql,
      ),
    ),
    false,
  );
  assert.equal(client.calls.at(-1)?.normalizedSql, "COMMIT");
});

test("findOperation preflights a committed result without opening a transaction", async () => {
  const { client, store } = fixture(12);
  client.operationReceipts.push([
    {
      request_hash: requestHashA,
      result: {
        format: "suwan.operation-result.v1",
        hasValue: true,
        value: { reply: "已经处理" },
      },
      state_revision: 9,
    },
  ]);

  const replay = await store.findOperation<{ reply: string }>(
    "chat:test-preflight",
    requestHashA,
  );

  assert.equal(replay?.duplicate, true);
  assert.deepEqual(replay?.result, { reply: "已经处理" });
  assert.equal(
    client.calls.some((call) => call.normalizedSql === "BEGIN"),
    false,
  );
  assert.equal(client.releaseCount, 1);
});

test("same operation id with a different request hash rolls back as a conflict", async () => {
  const { client, pool, store } = fixture();
  client.operationReceipts.push([
    {
      request_hash: requestHashA,
      result: {
        format: "suwan.operation-result.v1",
        hasValue: true,
        value: { ok: true },
      },
      state_revision: 7,
    },
  ]);
  let applyCount = 0;

  await assert.rejects(
    store.transact({
      id: "control:test-conflict",
      kind: "control",
      requestHash: requestHashB,
      apply() {
        applyCount += 1;
        return undefined;
      },
    }),
    (error: unknown) => error instanceof IdempotencyConflictError,
  );

  assert.equal(pool.connectCount, 1);
  assert.equal(client.releaseCount, 1);
  assert.equal(applyCount, 0);
  assert.equal(client.calls.at(-1)?.normalizedSql, "ROLLBACK");
  assert.equal(
    client.calls.some((call) => call.normalizedSql === "COMMIT"),
    false,
  );
});

test("claimOutbox locks candidates with SKIP LOCKED and commits the lease", async () => {
  const { client, pool, store } = fixture();
  client.claimedOutboxRows = [
    {
      outbox_id: "41",
      operation_id: "tick:test-claim",
      ordinal: 0,
      topic: "event.created",
      payload: { eventId: "event-41" },
      attempts: 3,
      available_at: "2026-07-23T11:59:00.000Z",
      lease_owner: "worker-01",
      lease_until: "2026-07-23T12:01:00.000Z",
    },
  ];

  const claimed = await store.claimOutbox("worker-01", 5, 60_000);

  assert.equal(pool.connectCount, 1);
  assert.equal(client.releaseCount, 1);
  assert.equal(client.calls[0]?.normalizedSql, "BEGIN");
  assert.match(client.calls[1]?.normalizedSql ?? "", /FOR UPDATE SKIP LOCKED/);
  assert.match(client.calls[1]?.normalizedSql ?? "", /^WITH candidates AS/);
  assert.match(client.calls[1]?.normalizedSql ?? "", /SET lease_owner = \$3/);
  assert.deepEqual(client.calls[1]?.parameters, [
    "suwan",
    5,
    "worker-01",
    60_000,
  ]);
  assert.equal(client.calls[2]?.normalizedSql, "COMMIT");
  assert.deepEqual(claimed, [
    {
      id: "41",
      operationId: "tick:test-claim",
      ordinal: 0,
      topic: "event.created",
      payload: { eventId: "event-41" },
      attempts: 3,
      availableAt: "2026-07-23T11:59:00.000Z",
      leaseOwner: "worker-01",
      leaseUntil: "2026-07-23T12:01:00.000Z",
    },
  ]);
});

test("ackOutbox deletes delivered rows and prunes record-free tick receipts", async () => {
  const { client, store } = fixture();
  client.acknowledgedOperationRows = [
    { operation_id: "tick:test-41" },
    { operation_id: "tick:test-41" },
    { operation_id: "tick:test-42" },
  ];
  await store.ackOutbox("worker-01", ["41", "41", "42"]);

  assert.match(
    client.calls[1]?.normalizedSql ?? "",
    /^DELETE FROM life_outbox/,
  );
  assert.match(client.calls[1]?.normalizedSql ?? "", /RETURNING operation_id/);
  assert.match(
    client.calls[2]?.normalizedSql ?? "",
    /^DELETE FROM life_operations AS operation/,
  );
  assert.deepEqual(client.calls[1]?.parameters, [
    "suwan",
    ["41", "42"],
    "worker-01",
  ]);
  assert.deepEqual(client.calls[2]?.parameters, [
    "suwan",
    ["tick:test-41", "tick:test-42"],
  ]);
  assert.equal(client.calls.at(-1)?.normalizedSql, "COMMIT");
});

test("ackOutbox does not try to prune receipts when no leased row was deleted", async () => {
  const { client, store } = fixture();
  await store.ackOutbox("worker-01", ["41"]);

  assert.equal(client.calls[0]?.normalizedSql, "BEGIN");
  assert.match(
    client.calls[1]?.normalizedSql ?? "",
    /^DELETE FROM life_outbox/,
  );
  assert.equal(client.calls[2]?.normalizedSql, "COMMIT");
  assert.equal(client.calls.length, 3);
});

test("a connection that cannot roll back is destroyed and never released twice", async () => {
  const { client, store } = fixture();
  client.failRollback = true;
  const originalError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      store.transact({
        id: "control:test-rollback-failure",
        kind: "control",
        requestHash: requestHashA,
        apply() {
          throw new Error("injected apply failure");
        },
      }),
      /PostgreSQL 存储提交事务失败/,
    );
  } finally {
    console.error = originalError;
  }

  assert.equal(client.releaseCount, 1);
  assert.deepEqual(client.releaseArguments, [true]);
});
