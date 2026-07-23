#!/bin/sh
set -eu

psql \
  --set=ON_ERROR_STOP=1 \
  --set=database_name="${POSTGRES_DB}" \
  --username "${POSTGRES_USER}" \
  --dbname "${POSTGRES_DB}" <<'EOSQL'
\set app_password `cat /run/secrets/suwan_postgres_app_password`

SELECT format('CREATE ROLE suwan_app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'suwan_app')
\gexec

ALTER ROLE suwan_app WITH
  LOGIN
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOINHERIT
  NOREPLICATION
  NOBYPASSRLS
  CONNECTION LIMIT 20
  PASSWORD :'app_password';
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE :"database_name" TO suwan_app;
GRANT USAGE ON SCHEMA public TO suwan_app;
EOSQL
