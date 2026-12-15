-- Performance review (2026-12): add index for the reports pages (company + type, newest first)
-- CONCURRENTLY so the table stays writable while this runs. It must be the only statement
-- in this migration (it can't run inside a transaction). IF [NOT] EXISTS makes it safe to
-- re-run, and safe where the index was already created by hand (see scripts/db-performance).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Report_companyId_type_deleted_id_idx" ON "Report" ("companyId", "type", "deleted", "id" DESC);
