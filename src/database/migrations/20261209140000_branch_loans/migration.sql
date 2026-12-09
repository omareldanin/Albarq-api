-- CreateEnum
CREATE TYPE "BranchLoanKind" AS ENUM ('TO_BRANCH', 'FROM_BRANCH');

-- AlterTable
ALTER TABLE "Report" ADD COLUMN "branchDeduction" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "BranchLoan" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "branchId" INTEGER NOT NULL,
    "kind" "BranchLoanKind" NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "deductible" BOOLEAN NOT NULL DEFAULT false,
    "transactionId" INTEGER NOT NULL,
    "reportId" INTEGER,
    "releasedReportId" INTEGER,
    "settledAt" TIMESTAMP(3),
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "deletedById" INTEGER,

    CONSTRAINT "BranchLoan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BranchLoan_transactionId_key" ON "BranchLoan"("transactionId");

-- CreateIndex
CREATE INDEX "BranchLoan_companyId_branchId_kind_reportId_idx" ON "BranchLoan"("companyId", "branchId", "kind", "reportId");

-- CreateIndex
CREATE INDEX "BranchLoan_reportId_idx" ON "BranchLoan"("reportId");

-- CreateIndex
CREATE INDEX "BranchLoan_releasedReportId_idx" ON "BranchLoan"("releasedReportId");

-- AddForeignKey
ALTER TABLE "BranchLoan" ADD CONSTRAINT "BranchLoan_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchLoan" ADD CONSTRAINT "BranchLoan_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchLoan" ADD CONSTRAINT "BranchLoan_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchLoan" ADD CONSTRAINT "BranchLoan_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchLoan" ADD CONSTRAINT "BranchLoan_releasedReportId_fkey" FOREIGN KEY ("releasedReportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchLoan" ADD CONSTRAINT "BranchLoan_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BranchLoan" ADD CONSTRAINT "BranchLoan_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
