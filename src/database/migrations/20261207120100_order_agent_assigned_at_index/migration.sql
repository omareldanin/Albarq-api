-- CreateIndex
-- CONCURRENTLY so adding the index doesn't block order writes while it builds.
-- It must be the only statement in this migration (it can't run in a transaction).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Order_deliveryAgentId_deliveryAgentAssignedAt_idx" ON "Order"("deliveryAgentId", "deliveryAgentAssignedAt");
