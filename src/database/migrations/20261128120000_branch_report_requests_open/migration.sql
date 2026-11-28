-- AlterTable
-- طلبات الحساب: each branch opens or closes client report requests.
-- Open by default so nothing changes until a manager closes a branch.
ALTER TABLE "Branch" ADD COLUMN     "reportRequestsOpen" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "reportRequestsUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "reportRequestsUpdatedById" INTEGER;

-- AddForeignKey
ALTER TABLE "Branch" ADD CONSTRAINT "Branch_reportRequestsUpdatedById_fkey" FOREIGN KEY ("reportRequestsUpdatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
