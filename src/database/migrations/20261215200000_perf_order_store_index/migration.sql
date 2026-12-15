-- Performance review (2026-12): add index for store filters on orders
-- CONCURRENTLY so the table stays writable while this runs. It must be the only statement
-- in this migration (it can't run inside a transaction). IF [NOT] EXISTS makes it safe to
-- re-run, and safe where the index was already created by hand (see scripts/db-performance).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Order_storeId_deleted_createdAt_idx" ON "Order" ("storeId", "deleted", "createdAt" DESC);
