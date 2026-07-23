import assert from "node:assert/strict";
import test from "node:test";
import {
  loadPostgresMigrationSql,
  normalizeMigrationSql,
  POSTGRES_MIGRATIONS,
  postgresMigrationChecksum,
  runPostgresMigrations,
  verifyPostgresMigrations,
  type AppliedPostgresMigration,
  type PostgresMigration,
  type PostgresMigrationConnection,
  type PostgresQueryResult,
} from "./postgres-migrations.js";

interface QueryCall {
  sql: string;
  parameters?: unknown[];
}

class RecordingConnection implements PostgresMigrationConnection {
  readonly calls: QueryCall[] = [];
  applied: AppliedPostgresMigration[] = [];
  failOnSql?: string;

  async query<Row = Record<string, unknown>>(
    sql: string,
    parameters?: unknown[],
  ): Promise<PostgresQueryResult<Row>> {
    this.calls.push({ sql, parameters });
    if (this.failOnSql && sql.includes(this.failOnSql))
      throw new Error("injected migration failure");
    if (sql.startsWith("SELECT version, name, checksum"))
      return { rows: this.applied as Row[] };
    return { rows: [] };
  }
}

const migration: PostgresMigration = {
  version: 1,
  name: "unit-core",
  filename: "0001_unit_core.sql",
};
const migrationSql = "CREATE TABLE unit_core (id bigint PRIMARY KEY);";
const loadUnitSql = async () => migrationSql;

test("migration runner applies pending SQL and records its checksum atomically", async () => {
  const connection = new RecordingConnection();
  const result = await runPostgresMigrations(connection, {
    migrations: [migration],
    loadSql: loadUnitSql,
    lockKey: "unit-lock",
  });

  assert.deepEqual(result, { applied: [1], skipped: [] });
  assert.equal(connection.calls[0]?.sql, "BEGIN");
  assert.deepEqual(connection.calls[1]?.parameters, ["unit-lock"]);
  assert.ok(
    connection.calls.some(
      (call) => call.sql === normalizeMigrationSql(migrationSql),
    ),
  );
  const insert = connection.calls.find((call) =>
    call.sql.startsWith("INSERT INTO life_schema_migrations"),
  );
  assert.deepEqual(insert?.parameters, [
    1,
    "unit-core",
    postgresMigrationChecksum(migrationSql),
  ]);
  assert.equal(connection.calls.at(-1)?.sql, "COMMIT");
  assert.equal(
    connection.calls.some((call) => call.sql === "ROLLBACK"),
    false,
  );
});

test("migration runner skips an already applied matching migration", async () => {
  const connection = new RecordingConnection();
  connection.applied = [
    {
      version: 1,
      name: "unit-core",
      checksum: postgresMigrationChecksum(migrationSql),
    },
  ];

  const result = await runPostgresMigrations(connection, {
    migrations: [migration],
    loadSql: loadUnitSql,
  });

  assert.deepEqual(result, { applied: [], skipped: [1] });
  assert.equal(
    connection.calls.some(
      (call) => call.sql === normalizeMigrationSql(migrationSql),
    ),
    false,
  );
  assert.equal(
    connection.calls.some((call) =>
      call.sql.startsWith("INSERT INTO life_schema_migrations"),
    ),
    false,
  );
  assert.equal(connection.calls.at(-1)?.sql, "COMMIT");
});

test("manifest drift fails closed and rolls the transaction back", async () => {
  const connection = new RecordingConnection();
  connection.applied = [
    {
      version: 1,
      name: "unit-core",
      checksum: "0".repeat(64),
    },
  ];

  await assert.rejects(
    runPostgresMigrations(connection, {
      migrations: [migration],
      loadSql: loadUnitSql,
    }),
    /checksum or name does not match/,
  );

  assert.equal(connection.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(
    connection.calls.some((call) => call.sql === "COMMIT"),
    false,
  );
});

test("a SQL failure rolls back without recording the migration", async () => {
  const connection = new RecordingConnection();
  connection.failOnSql = "CREATE TABLE unit_core";

  await assert.rejects(
    runPostgresMigrations(connection, {
      migrations: [migration],
      loadSql: loadUnitSql,
    }),
    /injected migration failure/,
  );

  assert.equal(connection.calls.at(-1)?.sql, "ROLLBACK");
  assert.equal(
    connection.calls.some((call) =>
      call.sql.startsWith("INSERT INTO life_schema_migrations"),
    ),
    false,
  );
});

test("invalid manifests are rejected before opening a transaction", async () => {
  const connection = new RecordingConnection();

  await assert.rejects(
    runPostgresMigrations(connection, {
      migrations: [
        { version: 2, name: "later", filename: "0002_later.sql" },
        { version: 1, name: "earlier", filename: "0001_earlier.sql" },
      ],
      loadSql: loadUnitSql,
    }),
    /strictly increasing/,
  );

  assert.deepEqual(connection.calls, []);
});

test("startup verification rejects missing or drifted migrations", async () => {
  const missing = new RecordingConnection();
  await assert.rejects(
    verifyPostgresMigrations(missing, {
      migrations: [migration],
      loadSql: loadUnitSql,
    }),
    /migrations are missing: 1/,
  );

  const drifted = new RecordingConnection();
  drifted.applied = [
    { version: 1, name: "unit-core", checksum: "0".repeat(64) },
  ];
  await assert.rejects(
    verifyPostgresMigrations(drifted, {
      migrations: [migration],
      loadSql: loadUnitSql,
    }),
    /checksum or name does not match/,
  );

  const current = new RecordingConnection();
  current.applied = [
    {
      version: 1,
      name: "unit-core",
      checksum: postgresMigrationChecksum(migrationSql),
    },
  ];
  await verifyPostgresMigrations(current, {
    migrations: [migration],
    loadSql: loadUnitSql,
  });
});

test("core migration source contains the required 0.3 transaction tables", async () => {
  const sql = await loadPostgresMigrationSql(POSTGRES_MIGRATIONS[0]);
  for (const table of [
    "life_state",
    "life_events",
    "life_memories",
    "life_operations",
    "life_outbox",
  ]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${table}\\b`));
  }
  assert.match(sql, /DEFERRABLE INITIALLY DEFERRED/);
  assert.match(sql, /last_real_tick_at timestamptz/);
  assert.match(sql, /event_id text PRIMARY KEY/);
  assert.match(sql, /memory_id text PRIMARY KEY/);
  assert.match(sql, /operation_id text PRIMARY KEY/);
  assert.match(sql, /request_hash char\(64\) NOT NULL/);
  assert.match(sql, /state_revision bigint NOT NULL/);
  assert.match(sql, /UNIQUE \(operation_id, ordinal\)/);
  assert.match(sql, /life_outbox_pending_idx/);
  assert.match(sql, /life_memories_one_active_fact_idx/);
  assert.match(sql, /suwan_set_updated_at/);
});

test("0.4 migration allows every capability operation and event type", async () => {
  const sql = await loadPostgresMigrationSql(POSTGRES_MIGRATIONS[1]);
  for (const kind of ["capability", "world"]) {
    assert.match(sql, new RegExp(`'${kind}'`));
  }
  for (const type of ["proactive", "social", "world", "capability"]) {
    assert.match(sql, new RegExp(`'${type}'`));
  }
  assert.match(sql, /life_operations_kind_allowed/);
  assert.match(sql, /life_events_type_allowed/);
});

test("0.5 migration adds indexed memory search and memory operations", async () => {
  const sql = await loadPostgresMigrationSql(POSTGRES_MIGRATIONS[2]);
  assert.match(sql, /CREATE EXTENSION IF NOT EXISTS pg_trgm/);
  assert.match(sql, /search_document tsvector/);
  assert.match(sql, /suwan_refresh_memory_search/);
  assert.match(sql, /life_memories_search_document_idx/);
  assert.match(sql, /life_memories_content_trgm_idx/);
  assert.match(sql, /'memory'/);
});
