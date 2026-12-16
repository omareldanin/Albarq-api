#!/usr/bin/env bash
# After an update: publish new tables on the cloud and start copying them here.
source /offline/scripts/common.sh

say "Publication on the cloud"
psql_cloud -f "$SQL_DIR/cloud-prepare.sql"

if is_offline; then
  echo "OFFLINE mode: the copy is stopped; new tables will be copied by the next resync."
  exit 0
fi
if has_sub "$POSTGRES_DB"; then
  say "Copying new tables"
  psql_local "$POSTGRES_DB" -c "ALTER SUBSCRIPTION $PUB REFRESH PUBLICATION WITH (copy_data = true)"
fi
echo "Done."
