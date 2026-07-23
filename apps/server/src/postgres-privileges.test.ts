import assert from "node:assert/strict";
import test from "node:test";
import {
  assertPostgresRoleName,
  grantPostgresRuntimePrivileges,
} from "./postgres-privileges.js";
import type {
  PostgresMigrationConnection,
  PostgresQueryResult,
} from "./postgres-migrations.js";

class PrivilegeConnection implements PostgresMigrationConnection {
  readonly calls: string[] = [];
  failOn = "";

  async query<Row = Record<string, unknown>>(
    sql: string,
  ): Promise<PostgresQueryResult<Row>> {
    this.calls.push(sql);
    if (this.failOn && sql.includes(this.failOn))
      throw new Error("grant failed");
    if (sql.startsWith("SELECT current_schema"))
      return { rows: [{ schema_name: "suwan" }] as Row[] };
    return { rows: [] };
  }
}

test("runtime privilege grant is table-specific and transactional", async () => {
  const connection = new PrivilegeConnection();
  await grantPostgresRuntimePrivileges(connection, "suwan_app");

  assert.equal(connection.calls[1], "BEGIN");
  assert.equal(connection.calls.at(-1), "COMMIT");
  assert.ok(
    connection.calls.some((sql) =>
      sql.includes('GRANT SELECT, INSERT ON "suwan"."life_events"'),
    ),
  );
  assert.equal(
    connection.calls.some((sql) => /CREATE|DROP|TRUNCATE/.test(sql)),
    false,
  );
});

test("unsafe runtime role names are rejected before SQL", async () => {
  for (const value of ["suwan-app", "Admin", 'app"; DROP ROLE admin; --'])
    assert.throws(() => assertPostgresRoleName(value), /安全的小写/);
});

test("a grant failure rolls the privilege transaction back", async () => {
  const connection = new PrivilegeConnection();
  connection.failOn = "life_memories";
  await assert.rejects(
    grantPostgresRuntimePrivileges(connection, "suwan_app"),
    /grant failed/,
  );
  assert.equal(connection.calls.at(-1), "ROLLBACK");
});
