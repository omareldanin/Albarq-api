#!/usr/bin/env bash
# Builds a fresh copy of the cloud database in "albarq_next" while the current copy stays
# usable, then swaps them. Used for the first install, after a sync-back, and whenever the
# copy stopped (e.g. the cloud removed the slot after a long outage).
source /offline/scripts/common.sh

if is_offline; then
  echo "The device is in OFFLINE mode with changes not pushed yet."
  echo "Run 4-sync-back.bat first (or 4-sync-back.bat discard to throw them away)."
  exit 1
fi

say "1/5 Publication on the cloud"
psql_cloud -f "$SQL_DIR/cloud-prepare.sql"

# A copy started earlier keeps running on its own (it runs inside PostgreSQL), even if this
# window was closed: continue with it unless "fresh" is asked.
if [ "${1:-}" != "fresh" ] && db_exists "$NEXT_DB" && has_sub "$NEXT_DB"; then
  say "2/5 Continuing the copy already in progress ($NEXT_DB)"
else
say "2/5 New empty copy ($NEXT_DB) with the same tables"
if db_exists "$NEXT_DB"; then
  drop_sub "$NEXT_DB"
  psql_local postgres -c "DROP DATABASE $NEXT_DB WITH (FORCE)"
fi
psql_local postgres -c "CREATE DATABASE $NEXT_DB"
pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --schema-only --no-owner --no-privileges \
  --no-subscriptions --no-publications | psql_local "$NEXT_DB" >/dev/null
pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --data-only -t '"_prisma_migrations"' \
  | psql_local "$NEXT_DB" >/dev/null
psql_local "$NEXT_DB" -f "$SQL_DIR/local-offline.sql" \
  -c "SELECT offline.set_capture(false)" \
  -c "TRUNCATE offline.changes; DELETE FROM offline.state"

SLOT="albarq_offline_$(date -u +%Y%m%d%H%M%S)"
say "3/5 Copying the data from the cloud (slot $SLOT). This can take a long time."
psql_local "$NEXT_DB" -c "CREATE SUBSCRIPTION $PUB CONNECTION $(sql_literal "$(cloud_conninfo)")
  PUBLICATION $PUB WITH (copy_data = true, slot_name = '$SLOT')"
fi

while true; do
  read -r total ready <<<"$(q_local "$NEXT_DB" "SELECT count(*), count(*) FILTER (WHERE srsubstate IN ('r','s')) FROM pg_subscription_rel" | tr '|' ' ')"
  errors="$(q_local "$NEXT_DB" "SELECT coalesce(sum(sync_error_count + apply_error_count), 0) FROM pg_stat_subscription_stats WHERE subname = '$PUB'")"
  printf '    %s / %s tables copied (errors so far: %s)   %s\n' "$ready" "$total" "$errors" "$(date '+%H:%M:%S')"
  if [ "$total" -gt 0 ] && [ "$ready" = "$total" ]; then break; fi
  sleep 30
done

say "4/5 Switching to the new copy"
drop_sub "$POSTGRES_DB"
psql_local "$NEXT_DB" -c "ALTER SUBSCRIPTION $PUB DISABLE"
psql_local postgres \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$POSTGRES_DB', '$NEXT_DB') AND pid <> pg_backend_pid()" \
  -c "DROP DATABASE IF EXISTS albarq_old WITH (FORCE)" \
  -c "ALTER DATABASE $POSTGRES_DB RENAME TO albarq_old" \
  -c "ALTER DATABASE $NEXT_DB RENAME TO $POSTGRES_DB"
psql_local "$POSTGRES_DB" -c "ALTER SUBSCRIPTION $PUB ENABLE"

say "5/5 Removing the old copy"
psql_local postgres -c "DROP DATABASE IF EXISTS albarq_old WITH (FORCE)"
echo "Done. The device now follows the cloud continuously."
