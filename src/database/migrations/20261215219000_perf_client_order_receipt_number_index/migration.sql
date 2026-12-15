-- Performance review (2026-12): add index for paper receipt lookup on order creation
-- CONCURRENTLY so the table stays writable while this runs. It must be the only statement
-- in this migration (it can't run inside a transaction). IF NOT EXISTS makes it safe to re-run.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ClientOrderReceipt_receiptNumber_idx" ON "ClientOrderReceipt" ("receiptNumber");
