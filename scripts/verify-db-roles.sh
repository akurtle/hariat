#!/usr/bin/env bash
# Proves the least-privilege DB setup from db/init/01-roles.sh.
# Connects over TCP (so password auth is really used) and asserts what each role may do.
# Usage: docker compose up -d && bash scripts/verify-db-roles.sh
# Exit code 0 = all assertions passed.
set -uo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a

CONTAINER=hariat-db
M=hariat_migrator
A=hariat_app
pass=0; fail=0

run() { # role password sql
  docker exec -e PGPASSWORD="$2" "$CONTAINER" sh -c \
    "psql -h \$(hostname -i) -U $1 -d hariat -v ON_ERROR_STOP=1 -qtAc \"$3\"" 2>&1
}

expect() { # allow|deny role password sql
  local out rc verdict
  out=$(run "$2" "$3" "$4"); rc=$?
  if { [ "$1" = allow ] && [ $rc -eq 0 ]; } || { [ "$1" = deny ] && [ $rc -ne 0 ]; }; then
    verdict="PASS"; pass=$((pass + 1))
  else
    verdict="FAIL"; fail=$((fail + 1))
  fi
  printf '%s  expect=%-5s  %-16s %s' "$verdict" "$1" "$2" "$4"
  [ $rc -ne 0 ] && printf '  -> %s' "$(echo "$out" | grep -m1 -oE '(ERROR|FATAL):.*')"
  printf '\n'
}

expect allow $A "$HARIAT_APP_PASSWORD" "SELECT current_user"
expect deny  $A "not-the-password"     "SELECT 1"
expect deny  $A "$HARIAT_APP_PASSWORD" "CREATE TABLE x()"
expect deny  $A "$HARIAT_APP_PASSWORD" "CREATE TEMP TABLE t()"
expect allow $M "$HARIAT_MIGRATOR_PASSWORD" "CREATE TABLE _probe(id serial primary key, v text)"
expect allow $A "$HARIAT_APP_PASSWORD" "INSERT INTO _probe(v) VALUES ('a')"
expect allow $A "$HARIAT_APP_PASSWORD" "UPDATE _probe SET v='b'"
expect allow $A "$HARIAT_APP_PASSWORD" "SELECT v FROM _probe"
expect allow $A "$HARIAT_APP_PASSWORD" "DELETE FROM _probe"
expect deny  $A "$HARIAT_APP_PASSWORD" "TRUNCATE _probe"
expect deny  $A "$HARIAT_APP_PASSWORD" "ALTER TABLE _probe ADD COLUMN z int"
expect deny  $A "$HARIAT_APP_PASSWORD" "DROP TABLE _probe"
expect allow $M "$HARIAT_MIGRATOR_PASSWORD" "DROP TABLE _probe"

echo "---"
echo "passed=$pass failed=$fail"
[ $fail -eq 0 ]
