-- AlterTable
-- Daily limit of orders a delivery agent can be assigned (0 = no limit), and
-- when each order's current agent was assigned (used to count today's orders).
ALTER TABLE "Employee" ADD COLUMN     "dailyOrdersLimit" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "deliveryAgentAssignedAt" TIMESTAMP(3);
