#!/bin/bash
# Runs once, on first container start (empty data volume), as the postgres superuser.
# Creates two roles so the running API has least privilege:
#   hariat_migrator - owns the database and schema; runs DDL (migrations only)
#   hariat_app      - used by the API at runtime; DML only (no CREATE/ALTER/DROP, no TEMP)
# Passwords come from the environment (.env), never from this file.
set -euo pipefail

: "${HARIAT_MIGRATOR_PASSWORD:?HARIAT_MIGRATOR_PASSWORD must be set}"
: "${HARIAT_APP_PASSWORD:?HARIAT_APP_PASSWORD must be set}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v migrator_pw="$HARIAT_MIGRATOR_PASSWORD" \
  -v app_pw="$HARIAT_APP_PASSWORD" <<'EOSQL'
CREATE ROLE hariat_migrator LOGIN PASSWORD :'migrator_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE hariat_app LOGIN PASSWORD :'app_pw'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;

CREATE DATABASE hariat OWNER hariat_migrator;

-- Nobody gets implicit access (removes PUBLIC's default CONNECT and TEMP)
REVOKE ALL ON DATABASE hariat FROM PUBLIC;
GRANT CONNECT ON DATABASE hariat TO hariat_app;

\connect hariat

-- Schema: the migrator creates objects; the app may only use them
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO hariat_migrator;
GRANT USAGE ON SCHEMA public TO hariat_app;

-- Every table/sequence the migrator creates later is automatically DML-accessible to the app
ALTER DEFAULT PRIVILEGES FOR ROLE hariat_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO hariat_app;
ALTER DEFAULT PRIVILEGES FOR ROLE hariat_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO hariat_app;
EOSQL

echo "hariat roles created: hariat_migrator (DDL), hariat_app (DML only)"
