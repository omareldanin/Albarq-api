-- Treasury statistics (2026-12): «مبالغ مستحقة لعملاء» and its per-client list read the delivered
-- orders without a delivered client report. That flag is false for only a small part of the
-- orders, so this index reads just those instead of every delivered order of the clients.
-- CONCURRENTLY so the table stays writable while this runs. It must be the only statement
-- in this migration (it can't run inside a transaction). IF NOT EXISTS makes it safe to re-run.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Order_open_client_report_idx" ON "Order" ("hasDeliveredClientReport", "status", "deleted", "confirmed", "clientId");
