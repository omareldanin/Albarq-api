-- Orders page totals for a whole company (count and sums of every confirmed order, ~3M rows):
-- the table is ~7 GB, so summing it reads gigabytes each time. This narrow index holds just the
-- filter and the summed columns (~250 MB), so the totals are read from the index alone.
-- CONCURRENTLY so the table stays writable while this runs (a few minutes). It must be the only
-- statement in this migration (it can't run inside a transaction). IF NOT EXISTS makes it safe
-- to re-run.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Order_company_totals_idx" ON "Order" ("companyId", "deleted", "confirmed", "totalCost", "paidAmount", "clientNet", "deliveryAgentNet", "companyNet", "deliveryCost");
