-- CreateEnum
CREATE TYPE "ClientLoanKind" AS ENUM ('LOAN', 'CREDIT');

-- AlterTable
ALTER TABLE "ClientLoan" ADD COLUMN "kind" "ClientLoanKind" NOT NULL DEFAULT 'LOAN';

-- AlterTable
ALTER TABLE "Report" ADD COLUMN "clientCredits" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ClientReportRequest" ADD COLUMN "creditsTotal" DOUBLE PRECISION NOT NULL DEFAULT 0;
