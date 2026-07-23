import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export interface PostgresQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
}

/**
 * A dedicated PostgreSQL connection, such as a checked-out pg PoolClient.
 * All calls made by runPostgresMigrations must use the same database session.
 */
export interface PostgresMigrationConnection {
  query<Row = Record<string, unknown>>(
    sql: string,
    parameters?: unknown[],
  ): Promise<PostgresQueryResult<Row>>;
}

export interface PostgresMigration {
  version: number;
  name: string;
  filename: string;
}

export interface AppliedPostgresMigration {
  version: number;
  name: string;
  checksum: string;
}

export interface PostgresMigrationResult {
  applied: number[];
  skipped: number[];
}

export type PostgresMigrationLoader = (
  migration: PostgresMigration,
) => Promise<string>;

export const POSTGRES_MIGRATION_LOCK_KEY =
  "suwan-life-os:postgres-schema-migrations";

export const POSTGRES_MIGRATIONS: readonly PostgresMigration[] = [
  {
    version: 1,
    name: "life-core-0.3",
    filename: "0001_life_core.sql",
  },
  {
    version: 2,
    name: "capability-events-0.4",
    filename: "0002_capability_events.sql",
  },
  {
    version: 3,
    name: "memory-search-0.5",
    filename: "0003_memory_search.sql",
  },
] as const;

export const POSTGRES_MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS life_schema_migrations (
  version integer PRIMARY KEY,
  name text NOT NULL,
  checksum char(64) NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT life_schema_migrations_version_positive CHECK (version >= 1),
  CONSTRAINT life_schema_migrations_name_not_blank CHECK (length(btrim(name)) >= 1),
  CONSTRAINT life_schema_migrations_checksum_sha256 CHECK (checksum ~ '^[0-9a-f]{64}$')
)
`.trim();

export function normalizeMigrationSql(sql: string): string {
  return `${sql.replace(/\r\n?/g, "\n").trim()}\n`;
}

export function postgresMigrationChecksum(sql: string): string {
  return createHash("sha256")
    .update(normalizeMigrationSql(sql), "utf8")
    .digest("hex");
}

export async function loadPostgresMigrationSql(
  migration: PostgresMigration,
): Promise<string> {
  const migrationUrl = new URL(
    `../migrations/${migration.filename}`,
    import.meta.url,
  );
  return readFile(migrationUrl, "utf8");
}

export async function runPostgresMigrations(
  connection: PostgresMigrationConnection,
  options: {
    migrations?: readonly PostgresMigration[];
    loadSql?: PostgresMigrationLoader;
    lockKey?: string;
  } = {},
): Promise<PostgresMigrationResult> {
  const migrations = options.migrations ?? POSTGRES_MIGRATIONS;
  const loadSql = options.loadSql ?? loadPostgresMigrationSql;
  const lockKey = options.lockKey ?? POSTGRES_MIGRATION_LOCK_KEY;
  validateMigrationManifest(migrations);

  const sources = await Promise.all(
    migrations.map(async (migration) => {
      const sql = normalizeMigrationSql(await loadSql(migration));
      if (!sql.trim())
        throw new Error(`PostgreSQL migration ${migration.version} is empty`);
      return {
        migration,
        sql,
        checksum: postgresMigrationChecksum(sql),
      };
    }),
  );

  let transactionStarted = false;
  try {
    await connection.query("BEGIN");
    transactionStarted = true;
    await connection.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      lockKey,
    ]);
    await connection.query(POSTGRES_MIGRATIONS_TABLE_SQL);
    const appliedResult = await connection.query<AppliedPostgresMigration>(
      "SELECT version, name, checksum FROM life_schema_migrations ORDER BY version",
    );
    const expectedByVersion = new Map(
      sources.map((source) => [source.migration.version, source]),
    );

    for (const applied of appliedResult.rows) {
      const expected = expectedByVersion.get(Number(applied.version));
      if (!expected)
        throw new Error(
          `Database has unknown PostgreSQL migration version ${applied.version}`,
        );
      if (
        applied.name !== expected.migration.name ||
        applied.checksum.trim() !== expected.checksum
      )
        throw new Error(
          `PostgreSQL migration ${applied.version} checksum or name does not match the application manifest`,
        );
    }

    const appliedVersions = new Set(
      appliedResult.rows.map((migration) => Number(migration.version)),
    );
    const result: PostgresMigrationResult = { applied: [], skipped: [] };
    for (const source of sources) {
      if (appliedVersions.has(source.migration.version)) {
        result.skipped.push(source.migration.version);
        continue;
      }
      await connection.query(source.sql);
      await connection.query(
        `INSERT INTO life_schema_migrations (version, name, checksum)
         VALUES ($1, $2, $3)`,
        [source.migration.version, source.migration.name, source.checksum],
      );
      result.applied.push(source.migration.version);
    }
    await connection.query("COMMIT");
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.query("ROLLBACK");
      } catch {}
    }
    throw error;
  }
}

export async function verifyPostgresMigrations(
  connection: PostgresMigrationConnection,
  options: {
    migrations?: readonly PostgresMigration[];
    loadSql?: PostgresMigrationLoader;
  } = {},
): Promise<void> {
  const migrations = options.migrations ?? POSTGRES_MIGRATIONS;
  const loadSql = options.loadSql ?? loadPostgresMigrationSql;
  validateMigrationManifest(migrations);
  const expected = await Promise.all(
    migrations.map(async (migration) => ({
      migration,
      checksum: postgresMigrationChecksum(await loadSql(migration)),
    })),
  );
  const applied = await connection.query<AppliedPostgresMigration>(
    "SELECT version, name, checksum FROM life_schema_migrations ORDER BY version",
  );
  const expectedByVersion = new Map(
    expected.map((item) => [item.migration.version, item]),
  );
  for (const row of applied.rows) {
    const item = expectedByVersion.get(Number(row.version));
    if (!item)
      throw new Error(
        `Database has unknown PostgreSQL migration version ${row.version}`,
      );
    if (
      row.name !== item.migration.name ||
      row.checksum.trim() !== item.checksum
    )
      throw new Error(
        `PostgreSQL migration ${row.version} checksum or name does not match the application manifest`,
      );
  }
  const appliedVersions = new Set(
    applied.rows.map((row) => Number(row.version)),
  );
  const missing = expected
    .map((item) => item.migration.version)
    .filter((version) => !appliedVersions.has(version));
  if (missing.length)
    throw new Error(
      `PostgreSQL migrations are missing: ${missing.join(", ")}; run the migration command before starting the application`,
    );
}

function validateMigrationManifest(
  migrations: readonly PostgresMigration[],
): void {
  let previousVersion = 0;
  const names = new Set<string>();
  const filenames = new Set<string>();
  for (const migration of migrations) {
    if (
      !Number.isSafeInteger(migration.version) ||
      migration.version <= previousVersion
    )
      throw new Error(
        "PostgreSQL migration versions must be positive and strictly increasing",
      );
    if (!migration.name.trim() || names.has(migration.name))
      throw new Error(
        "PostgreSQL migration names must be non-empty and unique",
      );
    if (
      !/^\d{4}_[a-z0-9_]+\.sql$/.test(migration.filename) ||
      filenames.has(migration.filename)
    )
      throw new Error(
        "PostgreSQL migration filenames must be safe, unique .sql names",
      );
    previousVersion = migration.version;
    names.add(migration.name);
    filenames.add(migration.filename);
  }
}
