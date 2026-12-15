-- Performance review (2026-12): drop duplicate index (the unique index on (messageId, userId) covers it)
-- CONCURRENTLY so the table stays writable while this runs. It must be the only statement
-- in this migration (it can't run inside a transaction). IF [NOT] EXISTS makes it safe to
-- re-run, and safe where the index was already created by hand (see scripts/db-performance).
DROP INDEX CONCURRENTLY IF EXISTS "idx_seenBy_message";
