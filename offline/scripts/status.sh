#!/usr/bin/env bash
# State of the device: copy running? how fresh? offline changes waiting?
source /offline/scripts/common.sh

say "Mode"
if is_offline; then
  echo "OFFLINE since $(q_local "$POSTGRES_DB" "SELECT value FROM offline.state WHERE key = 'offline_since'")"
  echo "Changes waiting to be pushed: $(q_local "$POSTGRES_DB" "SELECT count(*) FROM offline.changes WHERE NOT pushed")"
else
  echo "Following the cloud"
fi

say "Copy from the cloud"
for db in "$POSTGRES_DB" "$NEXT_DB"; do
  db_exists "$db" && has_sub "$db" || continue
  echo "[$db]"
  q_local "$db" "SELECT 'enabled: ' || subenabled FROM pg_subscription WHERE subname = '$PUB'
                 AND subdbid = (SELECT oid FROM pg_database WHERE datname = current_database())"
  q_local "$db" "SELECT 'last data received: ' || coalesce(to_char(latest_end_time, 'YYYY-MM-DD HH24:MI:SS TZ'), '-')
                 || ' (' || coalesce(date_trunc('second', now() - latest_end_time)::text, 'not connected') || ' ago)'
                 FROM pg_stat_subscription WHERE subname = '$PUB' AND relid IS NULL"
  q_local "$db" "SELECT 'tables copied: ' || count(*) FILTER (WHERE srsubstate IN ('r','s')) || ' / ' || count(*)
                 FROM pg_subscription_rel"
  q_local "$db" "SELECT 'errors: ' || coalesce(sum(sync_error_count + apply_error_count), 0)
                 FROM pg_stat_subscription_stats WHERE subname = '$PUB'"
done

say "Cloud side"
q_cloud "SELECT slot_name || ': ' || CASE WHEN active THEN 'connected' ELSE 'NOT connected' END
         || ', kept for this device: ' || pg_size_pretty(pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn))
         FROM pg_replication_slots WHERE slot_name LIKE 'albarq_offline%'" 2>/dev/null \
  || echo "(cloud not reachable)"
