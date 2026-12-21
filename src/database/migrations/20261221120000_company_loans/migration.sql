-- AlterEnum
ALTER TYPE "TransactionType" ADD VALUE 'FROM_COMPANY';
ALTER TYPE "TransactionType" ADD VALUE 'TO_COMPANY';

-- CreateEnum
CREATE TYPE "CompanyLoanKind" AS ENUM ('TO_COMPANY', 'FROM_COMPANY');

-- AlterTable
ALTER TABLE "Report" ADD COLUMN "companyLoansDeduction" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN "companyCredits" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "CompanyLoan" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "partnerCompanyId" INTEGER NOT NULL,
    "kind" "CompanyLoanKind" NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "transactionId" INTEGER NOT NULL,
    "reportId" INTEGER,
    "releasedReportId" INTEGER,
    "settledAt" TIMESTAMP(3),
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "deletedById" INTEGER,

    CONSTRAINT "CompanyLoan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompanyLoan_transactionId_key" ON "CompanyLoan"("transactionId");

-- CreateIndex
CREATE INDEX "CompanyLoan_companyId_partnerCompanyId_reportId_idx" ON "CompanyLoan"("companyId", "partnerCompanyId", "reportId");

-- CreateIndex
CREATE INDEX "CompanyLoan_partnerCompanyId_idx" ON "CompanyLoan"("partnerCompanyId");

-- CreateIndex
CREATE INDEX "CompanyLoan_reportId_idx" ON "CompanyLoan"("reportId");

-- CreateIndex
CREATE INDEX "CompanyLoan_releasedReportId_idx" ON "CompanyLoan"("releasedReportId");

-- AddForeignKey
ALTER TABLE "CompanyLoan" ADD CONSTRAINT "CompanyLoan_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyLoan" ADD CONSTRAINT "CompanyLoan_partnerCompanyId_fkey" FOREIGN KEY ("partnerCompanyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyLoan" ADD CONSTRAINT "CompanyLoan_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyLoan" ADD CONSTRAINT "CompanyLoan_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyLoan" ADD CONSTRAINT "CompanyLoan_releasedReportId_fkey" FOREIGN KEY ("releasedReportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyLoan" ADD CONSTRAINT "CompanyLoan_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyLoan" ADD CONSTRAINT "CompanyLoan_deletedById_fkey" FOREIGN KEY ("deletedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
