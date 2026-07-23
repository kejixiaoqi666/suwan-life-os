import type { PostgresMigrationConnection } from "./postgres-migrations.js";

interface SchemaNameRow {
  schema_name: string;
}

const quoteIdentifier = (value: string) => `"${value.replaceAll('"', '""')}"`;

export function assertPostgresRoleName(value: string): string {
  const normalized = value.trim();
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(normalized))
    throw new Error("POSTGRES_RUNTIME_ROLE 必须是安全的小写 PostgreSQL 角色名");
  return normalized;
}

export async function grantPostgresRuntimePrivileges(
  connection: PostgresMigrationConnection,
  roleValue: string,
): Promise<void> {
  const role = quoteIdentifier(assertPostgresRoleName(roleValue));
  const schemaResult = await connection.query<SchemaNameRow>(
    "SELECT current_schema() AS schema_name",
  );
  const schemaName = schemaResult.rows[0]?.schema_name;
  if (!schemaName) throw new Error("无法确定 PostgreSQL 当前 schema");
  const schema = quoteIdentifier(schemaName);
  const table = (name: string) => `${schema}.${quoteIdentifier(name)}`;

  await connection.query("BEGIN");
  try {
    await connection.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    await connection.query(
      `GRANT SELECT, INSERT, UPDATE ON ${table("life_state")} TO ${role}`,
    );
    await connection.query(
      `GRANT SELECT, INSERT, DELETE ON ${table("life_operations")} TO ${role}`,
    );
    await connection.query(
      `GRANT SELECT, INSERT ON ${table("life_events")} TO ${role}`,
    );
    await connection.query(
      `GRANT SELECT, INSERT, UPDATE ON ${table("life_memories")} TO ${role}`,
    );
    await connection.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ${table("life_outbox")} TO ${role}`,
    );
    await connection.query(
      `GRANT SELECT ON ${table("life_schema_migrations")} TO ${role}`,
    );
    await connection.query(
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}`,
    );
    await connection.query("COMMIT");
  } catch (error) {
    try {
      await connection.query("ROLLBACK");
    } catch {}
    throw error;
  }
}
