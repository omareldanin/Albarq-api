-- Treasury statistics (2026-12): «فلوس مع المناديب» and its per-agent list read the branch's
-- delivered orders not in a delivery-agent report yet (deliveryAgentReportId IS NULL). This
-- index reads just those instead of every order of the branch.
-- CONCURRENTLY so the table stays writable while this runs. It must be the only statement
-- in this migration (it can't run inside a transaction). IF NOT EXISTS makes it safe to re-run.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Order_branch_agent_report_idx" ON "Order" ("branchId", "deliveryAgentReportId", "status", "deleted");
