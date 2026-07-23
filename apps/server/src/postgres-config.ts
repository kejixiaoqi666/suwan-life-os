import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import type { PoolConfig } from "pg";

const CONNECTION_STRING_TLS_KEYS = new Set([
  "ssl",
  "sslmode",
  "sslcert",
  "sslkey",
  "sslnegotiation",
  "sslrootcert",
  "uselibpqcompat",
]);

const CONNECTION_STRING_ALLOWED_KEYS = new Set(["host"]);

const boundedInteger = (
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum
    ? parsed
    : fallback;
};

async function secretValue(
  directName: string,
  fileName: string,
): Promise<string | undefined> {
  const file = process.env[fileName]?.trim();
  if (file) return (await readFile(file, "utf8")).trim();
  const direct = process.env[directName]?.trim();
  return direct || undefined;
}

function parseSafeConnectionString(connectionString: string) {
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error("DATABASE_URL 必须是有效的 PostgreSQL URL");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:")
    throw new Error("DATABASE_URL 只允许 postgres:// 或 postgresql://");
  for (const key of parsed.searchParams.keys()) {
    const normalizedKey = key.toLowerCase();
    if (
      normalizedKey.startsWith("ssl") ||
      CONNECTION_STRING_TLS_KEYS.has(normalizedKey)
    )
      throw new Error(
        "DATABASE_URL 不得内嵌 TLS 参数；请统一使用 DATABASE_SSL_MODE 和 PGSSL*_FILE",
      );
    if (
      key !== normalizedKey ||
      !CONNECTION_STRING_ALLOWED_KEYS.has(normalizedKey)
    )
      throw new Error(
        "DATABASE_URL 只允许单个 host 查询参数；连接超时、会话选项和应用标识必须使用受控配置",
      );
  }
  const hostParameters = [...parsed.searchParams.entries()].filter(
    ([key]) => key === "host",
  );
  if (hostParameters.length > 1)
    throw new Error("DATABASE_URL 不允许重复 host 参数");
  return parsed;
}

function isLoopbackOrSocketHost(value: string | undefined) {
  if (!value) return true;
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (
    host.startsWith("/") ||
    host === "localhost" ||
    host === "::1" ||
    (isIP(host) === 4 && host.split(".")[0] === "127")
  );
}

function insecureAllowedHosts() {
  return new Set(
    (process.env.INSECURE_POSTGRES_ALLOWED_HOSTS || "")
      .split(",")
      .map((value) => value.trim().toLowerCase())
      .filter(Boolean),
  );
}

export async function loadPostgresPoolConfig(): Promise<PoolConfig> {
  const connectionString = await secretValue(
    "DATABASE_URL",
    "DATABASE_URL_FILE",
  );
  const password = await secretValue("PGPASSWORD", "PGPASSWORD_FILE");
  const parsedConnection = connectionString
    ? parseSafeConnectionString(connectionString)
    : undefined;
  const sslMode = (process.env.DATABASE_SSL_MODE || "disable").toLowerCase();
  if (sslMode !== "disable" && sslMode !== "verify-full")
    throw new Error(
      "DATABASE_SSL_MODE 只允许 disable 或 verify-full；禁止静默降级证书校验",
    );
  const databaseHost =
    [...(parsedConnection?.searchParams.entries() ?? [])].find(
      ([key]) => key === "host",
    )?.[1] ||
    parsedConnection?.hostname ||
    process.env.PGHOST;
  if (
    sslMode === "disable" &&
    !isLoopbackOrSocketHost(databaseHost) &&
    !insecureAllowedHosts().has(databaseHost?.trim().toLowerCase() ?? "")
  )
    throw new Error(
      "非回环 PostgreSQL 禁止明文连接；请使用 verify-full，或仅把受隔离网络的精确主机名加入 INSECURE_POSTGRES_ALLOWED_HOSTS",
    );

  let ssl: PoolConfig["ssl"] = false;
  if (sslMode === "verify-full") {
    const caFile = process.env.PGSSLROOTCERT_FILE?.trim();
    if (!caFile) throw new Error("verify-full 模式必须设置 PGSSLROOTCERT_FILE");
    ssl = {
      rejectUnauthorized: true,
      ca: await readFile(caFile, "utf8"),
      cert: process.env.PGSSLCERT_FILE
        ? await readFile(process.env.PGSSLCERT_FILE, "utf8")
        : undefined,
      key: process.env.PGSSLKEY_FILE
        ? await readFile(process.env.PGSSLKEY_FILE, "utf8")
        : undefined,
    };
  }

  if (!connectionString && !process.env.PGHOST)
    throw new Error(
      "PostgreSQL 驱动需要 DATABASE_URL_FILE/DATABASE_URL 或标准 PGHOST 配置",
    );

  return {
    connectionString,
    host: connectionString ? undefined : process.env.PGHOST,
    port: connectionString
      ? undefined
      : boundedInteger(process.env.PGPORT, 5432, 1, 65_535),
    database: connectionString ? undefined : process.env.PGDATABASE,
    user: connectionString ? undefined : process.env.PGUSER,
    password: connectionString ? undefined : password,
    ssl,
    max: boundedInteger(process.env.PGPOOL_MAX, 8, 2, 20),
    connectionTimeoutMillis: boundedInteger(
      process.env.PG_CONNECT_TIMEOUT_MS,
      5_000,
      500,
      60_000,
    ),
    idleTimeoutMillis: boundedInteger(
      process.env.PG_IDLE_TIMEOUT_MS,
      30_000,
      1_000,
      300_000,
    ),
    statement_timeout: boundedInteger(
      process.env.PG_STATEMENT_TIMEOUT_MS,
      10_000,
      500,
      120_000,
    ),
    application_name: "suwan-life-os",
  };
}
