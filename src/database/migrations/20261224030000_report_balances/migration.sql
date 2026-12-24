-- AlterTable
ALTER TABLE "Report" ADD COLUMN "carriedBalance" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "ReportBalance" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "type" "ReportType" NOT NULL,
    "branchReportType" TEXT,
    "forChildBranches" BOOLEAN NOT NULL DEFAULT false,
    "clientId" INTEGER,
    "branchId" INTEGER,
    "partnerCompanyId" INTEGER,
    "deliveryAgentId" INTEGER,
    "employeeId" INTEGER,
    "amount" DOUBLE PRECISION NOT NULL,
    "sourceReportId" INTEGER NOT NULL,
    "sourceTransactionId" INTEGER NOT NULL,
    "reportId" INTEGER,
    "releasedReportId" INTEGER,
    "settledAt" TIMESTAMP(3),
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportBalance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReportBalance_sourceTransactionId_key" ON "ReportBalance"("sourceTransactionId");

-- CreateIndex
CREATE INDEX "ReportBalance_companyId_type_reportId_idx" ON "ReportBalance"("companyId", "type", "reportId");

-- CreateIndex
CREATE INDEX "ReportBalance_clientId_reportId_idx" ON "ReportBalance"("clientId", "reportId");

-- CreateIndex
CREATE INDEX "ReportBalance_branchId_reportId_idx" ON "ReportBalance"("branchId", "reportId");

-- CreateIndex
CREATE INDEX "ReportBalance_partnerCompanyId_reportId_idx" ON "ReportBalance"("partnerCompanyId", "reportId");

-- CreateIndex
CREATE INDEX "ReportBalance_deliveryAgentId_reportId_idx" ON "ReportBalance"("deliveryAgentId", "reportId");

-- CreateIndex
CREATE INDEX "ReportBalance_employeeId_reportId_idx" ON "ReportBalance"("employeeId", "reportId");

-- CreateIndex
CREATE INDEX "ReportBalance_sourceReportId_idx" ON "ReportBalance"("sourceReportId");

-- CreateIndex
CREATE INDEX "ReportBalance_reportId_idx" ON "ReportBalance"("reportId");

-- CreateIndex
CREATE INDEX "ReportBalance_releasedReportId_idx" ON "ReportBalance"("releasedReportId");

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_partnerCompanyId_fkey" FOREIGN KEY ("partnerCompanyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_deliveryAgentId_fkey" FOREIGN KEY ("deliveryAgentId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_sourceReportId_fkey" FOREIGN KEY ("sourceReportId") REFERENCES "Report"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_sourceTransactionId_fkey" FOREIGN KEY ("sourceTransactionId") REFERENCES "Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_releasedReportId_fkey" FOREIGN KEY ("releasedReportId") REFERENCES "Report"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportBalance" ADD CONSTRAINT "ReportBalance_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
