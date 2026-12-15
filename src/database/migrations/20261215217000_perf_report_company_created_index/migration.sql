-- Performance review (2026-12): add index for treasury / profit totals by date
-- CONCURRENTLY so the table stays writable while this runs. It must be the only statement
-- in this migration (it can't run inside a transaction). IF NOT EXISTS makes it safe to re-run.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Report_companyId_deleted_createdAt_idx" ON "Report" ("companyId", "deleted", "createdAt");
