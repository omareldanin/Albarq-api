#!/usr/bin/env bash
# Shared helpers. Runs inside the "db" container (see docker-compose.yml).
set -euo pipefail

: "${POSTGRES_USER:?}" "${POSTGRES_DB:?}"
: "${CLOUD_DB_HOST:?Set CLOUD_DB_HOST in offline\\cloud.env}"
: "${CLOUD_DB_PASSWORD:?Set CLOUD_DB_PASSWORD in offline\\cloud.env}"
CLOUD_DB_PORT="${CLOUD_DB_PORT:-25060}"
CLOUD_DB_NAME="${CLOUD_DB_NAME:-defaultdb}"
CLOUD_DB_USER="${CLOUD_DB_USER:-doadmin}"

SQL_DIR=/offline/sql
PUB=albarq_offline          # publication on the cloud and subscription name here
NEXT_DB=albarq_next         # fresh copy being built by resync.sh

say() { printf '\n==> %s\n' "$*"; }

# psql on a local database (default: the app database).
psql_local() {
  local db="$1"; shift
  psql -X -v ON_ERROR_STOP=1 -q -U "$POSTGRES_USER" -d "$db" "$@"
}
q_local() { psql -X -tA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1" -c "$2"; }

# psql on the cloud database.
psql_cloud() {
  PGPASSWORD="$CLOUD_DB_PASSWORD" PGCONNECT_TIMEOUT=15 psql -X -v ON_ERROR_STOP=1 -q \
    "host=$CLOUD_DB_HOST port=$CLOUD_DB_PORT dbname=$CLOUD_DB_NAME user=$CLOUD_DB_USER sslmode=require" "$@"
}
q_cloud() { psql_cloud -tA -c "$1"; }

# Values inside a libpq connection string, and SQL string literals.
conn_value() { local v=${1//\\/\\\\}; v=${v//\'/\\\'}; printf "'%s'" "$v"; }
sql_literal() { local v=${1//\'/\'\'}; printf "'%s'" "$v"; }
cloud_conninfo() {
  printf 'host=%s port=%s dbname=%s user=%s password=%s sslmode=require' \
    "$(conn_value "$CLOUD_DB_HOST")" "$(conn_value "$CLOUD_DB_PORT")" \
    "$(conn_value "$CLOUD_DB_NAME")" "$(conn_value "$CLOUD_DB_USER")" \
    "$(conn_value "$CLOUD_DB_PASSWORD")"
}

db_exists() { [ "$(q_local postgres "SELECT count(*) FROM pg_database WHERE datname = '$1'")" = 1 ]; }

# The subscription of a local database, and its replication slot on the cloud.
sub_slot() {
  q_local postgres "SELECT coalesce(s.subslotname, '') FROM pg_subscription s
                    JOIN pg_database d ON d.oid = s.subdbid
                    WHERE d.datname = '$1' AND s.subname = '$PUB'"
}
has_sub() {
  [ "$(q_local postgres "SELECT count(*) FROM pg_subscription s JOIN pg_database d ON d.oid = s.subdbid
                         WHERE d.datname = '$1' AND s.subname = '$PUB'")" = 1 ]
}

# Removes a replication slot on the cloud (it must be removed, or the cloud keeps WAL for it).
drop_cloud_slot() {
  local slot="$1" i
  [ -n "$slot" ] || return 0
  for i in $(seq 1 15); do
    if [ "$(q_cloud "SELECT count(*) FROM pg_replication_slots WHERE slot_name = '$slot'")" = 0 ]; then
      return 0
    fi
    q_cloud "SELECT pg_drop_replication_slot(slot_name) FROM pg_replication_slots
             WHERE slot_name = '$slot' AND NOT active" >/dev/null || true
    sleep 2
  done
  echo "WARNING: could not remove replication slot $slot on the cloud. Remove it later:"
  echo "         SELECT pg_drop_replication_slot('$slot');"
}

# Removes a local database's subscription, and its slot on the cloud.
drop_sub() {
  local db="$1" slot
  has_sub "$db" || return 0
  slot="$(sub_slot "$db")"
  psql_local "$db" -c "ALTER SUBSCRIPTION $PUB DISABLE" \
                   -c "ALTER SUBSCRIPTION $PUB SET (slot_name = NONE)" \
                   -c "DROP SUBSCRIPTION $PUB"
  drop_cloud_slot "$slot" || echo "WARNING: the cloud is not reachable; remove slot $slot later."
}

is_offline() {
  [ "$(q_local "$POSTGRES_DB" "SELECT count(*) FROM pg_namespace WHERE nspname = 'offline'")" = 1 ] &&
  [ "$(q_local "$POSTGRES_DB" "SELECT count(*) FROM offline.state WHERE key = 'offline_since'")" = 1 ]
}
