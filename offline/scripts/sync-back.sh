#!/usr/bin/env bash
# Internet is back: push every change made on this device to the cloud (one transaction).
#   sync-back.sh          stops if the cloud changed the same rows meanwhile
#   sync-back.sh force    pushes anyway (the device's version wins for those rows)
#   sync-back.sh discard  throws the device's changes away
source /offline/scripts/common.sh

if ! is_offline; then
  echo "The device is not in OFFLINE mode: nothing to push."
  exit 0
fi

MODE="${1:-}"
if [ "$MODE" = "discard" ]; then
  say "Discarding the changes made on this device"
  psql_local "$POSTGRES_DB" -c "SELECT offline.set_capture(false)" \
    -c "TRUNCATE offline.changes; DELETE FROM offline.state"
  echo "Discarded. Run 5-resync.bat to copy the cloud again."
  exit 0
fi

FORCE=false
[ "$MODE" = "force" ] && FORCE=true

say "Changes to push: $(q_local "$POSTGRES_DB" "SELECT count(*) FROM offline.changes WHERE NOT pushed")"
psql_local "$POSTGRES_DB" -c "CREATE EXTENSION IF NOT EXISTS dblink"
n="$(q_local "$POSTGRES_DB" "SELECT offline.push($(sql_literal "$(cloud_conninfo)"), $FORCE)")"
echo "Pushed $n changes to the cloud."

psql_local "$POSTGRES_DB" -c "SELECT offline.set_capture(false)" \
  -c "DELETE FROM offline.state WHERE key = 'offline_since'"
echo "OFFLINE mode off. Next: a fresh copy of the cloud (5-resync.bat)."
