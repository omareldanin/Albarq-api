-- Autovacuum settings for the busiest tables (no schema or data change).
--
-- By default a table is vacuumed after 20% of its rows change. For MessageSeen (43M rows) that is
-- ~8.6M dead rows, so it was never vacuumed: index-only scans then go back to the table for
-- every row (unread counts, chat lists). Vacuuming after ~2% keeps those scans index-only and the
-- planner statistics fresh. Changing these settings takes a light lock that does not block reads
-- or writes.

ALTER TABLE "MessageSeen" SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_insert_scale_factor = 0.02,
  autovacuum_analyze_scale_factor = 0.02
);

ALTER TABLE "Message" SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_insert_scale_factor = 0.02,
  autovacuum_analyze_scale_factor = 0.02
);

ALTER TABLE "Chat" SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_insert_scale_factor = 0.02,
  autovacuum_analyze_scale_factor = 0.02
);

ALTER TABLE "Notification" SET (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_insert_scale_factor = 0.02,
  autovacuum_analyze_scale_factor = 0.02
);

ALTER TABLE "Order" SET (
  autovacuum_vacuum_scale_factor = 0.03,
  autovacuum_vacuum_insert_scale_factor = 0.03,
  autovacuum_analyze_scale_factor = 0.02
);
