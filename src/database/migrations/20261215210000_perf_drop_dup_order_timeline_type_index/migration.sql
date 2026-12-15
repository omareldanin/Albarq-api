-- Performance review (2026-12): drop duplicate index (same as idx_order_timeline_order_type_created_desc)
-- CONCURRENTLY so the table stays writable while this runs. It must be the only statement
-- in this migration (it can't run inside a transaction). IF [NOT] EXISTS makes it safe to
-- re-run, and safe where the index was already created by hand (see scripts/db-performance).
DROP INDEX CONCURRENTLY IF EXISTS "OrderTimeline_orderId_type_createdAt_idx";
