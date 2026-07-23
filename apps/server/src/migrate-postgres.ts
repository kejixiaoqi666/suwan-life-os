import { Pool } from "pg";
import { loadPostgresPoolConfig } from "./postgres-config.js";
import { runPostgresMigrations } from "./postgres-migrations.js";
import { grantPostgresRuntimePrivileges } from "./postgres-privileges.js";

const pool = new Pool(await loadPostgresPoolConfig());
const client = await pool.connect();
try {
  const result = await runPostgresMigrations(client);
  const runtimeRole = process.env.POSTGRES_RUNTIME_ROLE?.trim();
  if (runtimeRole) await grantPostgresRuntimePrivileges(client, runtimeRole);
  console.log(
    `PostgreSQL 迁移完成：应用 ${result.applied.join(",") || "无"}，已存在 ${result.skipped.join(",") || "无"}`,
  );
  if (runtimeRole) console.log(`运行账号权限已同步：${runtimeRole}`);
} finally {
  client.release();
  await pool.end();
}
