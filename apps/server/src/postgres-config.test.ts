import assert from "node:assert/strict";
import test from "node:test";
import { loadPostgresPoolConfig } from "./postgres-config.js";

const POSTGRES_ENV = [
  "DATABASE_URL",
  "DATABASE_URL_FILE",
  "DATABASE_SSL_MODE",
  "INSECURE_POSTGRES_ALLOWED_HOSTS",
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
  "PGPASSWORD_FILE",
  "PGSSLROOTCERT_FILE",
  "PGSSLCERT_FILE",
  "PGSSLKEY_FILE",
  "PGPOOL_MAX",
  "PG_CONNECT_TIMEOUT_MS",
  "PG_IDLE_TIMEOUT_MS",
  "PG_STATEMENT_TIMEOUT_MS",
] as const;

async function withPostgresEnv(
  values: Partial<Record<(typeof POSTGRES_ENV)[number], string>>,
  run: () => Promise<void>,
) {
  const previous = new Map(
    POSTGRES_ENV.map((name) => [name, process.env[name]] as const),
  );
  for (const name of POSTGRES_ENV) delete process.env[name];
  Object.assign(process.env, values);
  try {
    await run();
  } finally {
    for (const name of POSTGRES_ENV) {
      const value = previous.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test("connection strings cannot override the configured TLS policy", async () => {
  for (const query of ["sslmode=require", "sslnegotiation=direct"]) {
    await withPostgresEnv(
      {
        DATABASE_URL: `postgresql://suwan:secret@db.example/suwan?${query}`,
        DATABASE_SSL_MODE: "verify-full",
      },
      async () => {
        await assert.rejects(loadPostgresPoolConfig(), /不得内嵌 TLS 参数/);
      },
    );
  }
});

test("connection strings cannot override bounded pool or session settings", async () => {
  for (const query of [
    "statement_timeout=0",
    "options=-c%20statement_timeout%3D0",
    "application_name=evil",
    "connect_timeout=999",
  ]) {
    await withPostgresEnv(
      {
        DATABASE_URL: `postgresql://suwan:secret@localhost/suwan?${query}`,
        DATABASE_SSL_MODE: "disable",
      },
      async () => {
        await assert.rejects(
          loadPostgresPoolConfig(),
          /只允许单个 host 查询参数/,
        );
      },
    );
  }
});

test("connection strings reject ambiguous repeated host parameters", async () => {
  await withPostgresEnv(
    {
      DATABASE_URL:
        "postgresql:///suwan?host=%2Fvar%2Frun%2Fpostgresql&host=db.example",
      DATABASE_SSL_MODE: "disable",
    },
    async () => {
      await assert.rejects(loadPostgresPoolConfig(), /不允许重复 host 参数/);
    },
  );
});

test("connection strings reject differently-cased host parameters", async () => {
  await withPostgresEnv(
    {
      DATABASE_URL:
        "postgresql://suwan:secret@10.20.30.40/suwan?HOST=localhost",
      DATABASE_SSL_MODE: "disable",
    },
    async () => {
      await assert.rejects(
        loadPostgresPoolConfig(),
        /只允许单个 host 查询参数/,
      );
    },
  );
});

test("verify-full fails closed without a CA file", async () => {
  await withPostgresEnv(
    {
      DATABASE_URL: "postgresql://suwan:secret@db.example/suwan",
      DATABASE_SSL_MODE: "verify-full",
    },
    async () => {
      await assert.rejects(
        loadPostgresPoolConfig(),
        /必须设置 PGSSLROOTCERT_FILE/,
      );
    },
  );
});

test("remote PostgreSQL fails closed when TLS was not explicitly configured", async () => {
  await withPostgresEnv(
    {
      PGHOST: "10.20.30.40",
      PGDATABASE: "suwan",
      PGUSER: "suwan_app",
    },
    async () => {
      await assert.rejects(loadPostgresPoolConfig(), /禁止明文连接/);
    },
  );
});

test("invalid IPv4-like hostnames are not treated as loopback", async () => {
  await withPostgresEnv(
    {
      PGHOST: "127.999.999.999",
      PGDATABASE: "suwan",
      PGUSER: "suwan_app",
      DATABASE_SSL_MODE: "disable",
    },
    async () => {
      await assert.rejects(loadPostgresPoolConfig(), /禁止明文连接/);
    },
  );
});

test("an isolated plaintext exception is scoped to one exact host", async () => {
  await withPostgresEnv(
    {
      PGHOST: "postgres",
      PGDATABASE: "suwan",
      PGUSER: "suwan_app",
      INSECURE_POSTGRES_ALLOWED_HOSTS: "postgres",
    },
    async () => {
      const config = await loadPostgresPoolConfig();
      assert.equal(config.host, "postgres");
      assert.equal(config.ssl, false);
    },
  );
});

test("local PostgreSQL config keeps TLS disabled and bounds pool settings", async () => {
  await withPostgresEnv(
    {
      PGHOST: "127.0.0.1",
      PGPORT: "5433",
      PGDATABASE: "suwan",
      PGUSER: "suwan_app",
      PGPASSWORD: "local-test-only",
      PGPOOL_MAX: "999",
      DATABASE_SSL_MODE: "disable",
    },
    async () => {
      const config = await loadPostgresPoolConfig();
      assert.equal(config.host, "127.0.0.1");
      assert.equal(config.port, 5433);
      assert.equal(config.max, 8);
      assert.equal(config.ssl, false);
    },
  );
});
