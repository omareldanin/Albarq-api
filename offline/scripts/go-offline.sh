#!/usr/bin/env bash
# Emergency: stop following the cloud and allow work on this device. Every change made from
# now on is recorded, to be pushed to the cloud later (sync-back.sh).
source /offline/scripts/common.sh

if is_offline; then
  echo "Already in OFFLINE mode since $(q_local "$POSTGRES_DB" "SELECT value FROM offline.state WHERE key = 'offline_since'")."
  exit 0
fi

# Changes made on the cloud after this moment are checked against ours before pushing.
# The last data received, minus a margin (the internet may already be gone).
SINCE="$(q_local "$POSTGRES_DB" "SELECT coalesce(
    (SELECT max(latest_end_time) FROM pg_stat_subscription WHERE subname = '$PUB' AND relid IS NULL),
    (SELECT max(\"updatedAt\") AT TIME ZONE 'UTC' FROM public.\"Order\"),
    now()) - interval '10 minutes'")"

say "Stopping the copy from the cloud"
if has_sub "$POSTGRES_DB"; then
  psql_local "$POSTGRES_DB" -c "ALTER SUBSCRIPTION $PUB DISABLE"
fi

say "Recording changes from now on"
psql_local "$POSTGRES_DB" -f "$SQL_DIR/local-offline.sql" \
  -c "SELECT offline.bump_sequences(1000000) AS sequences_moved" \
  -c "SELECT offline.set_capture(true) AS tables_recorded" \
  -c "INSERT INTO offline.state VALUES ('offline_since', $(sql_literal "$SINCE"))
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
echo "OFFLINE mode on (data as of about $SINCE)."
