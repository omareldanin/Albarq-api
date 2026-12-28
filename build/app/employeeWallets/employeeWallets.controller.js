"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EmployeeWalletsController = void 0;
const catchAsync_1 = require("../../lib/catchAsync");
const employeeWallets_dto_1 = require("./employeeWallets.dto");
const walletCompanyLoans_1 = require("./walletCompanyLoans");
const reportBalances_1 = require("./reportBalances");
const db_1 = require("../../database/db");
const employeeWallets_listPdf_1 = require("./employeeWallets.listPdf");
const walletBranchLoans_1 = require("./walletBranchLoans");
const walletClientLoans_1 = require("./walletClientLoans");
const walletReports_1 = require("./walletReports");
const employeeWallets_repository_1 = require("./employeeWallets.repository");
const employeeWallets_pdf_1 = require("./employeeWallets.pdf");
const repository = new employeeWallets_repository_1.EmployeeWalletsRepository();
const clientLoans = new walletClientLoans_1.WalletClientLoansRepository();
const branchLoans = new walletBranchLoans_1.WalletBranchLoansRepository();
const companyLoans = new walletCompanyLoans_1.WalletCompanyLoansRepository();
const sendInlinePDF = (res, pdf, fileName) => {
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
};
const sendReceipt = (res, pdf, reportId) => {
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="report-${reportId}-receipt.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
};
class EmployeeWalletsController {
    // ---- Balances carried between reports (رصيد مرحّل) ----
    getReportBalances = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const filters = employeeWallets_dto_1.ReportBalancesListSchema.parse(req.query);
        const result = await (0, reportBalances_1.listReportBalances)(res.locals.user, filters);
        res.status(200).json({ status: "success", ...result });
    });
    /** App «المحاسبة»: a delivery agent's own balances, or a branch manager's branch's. */
    getMyReportBalances = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const filters = employeeWallets_dto_1.MyReportBalancesSchema.parse(req.query);
        const result = await (0, reportBalances_1.listMyReportBalances)(res.locals.user, filters);
        res.status(200).json({ status: "success", ...result });
    });
    /** The open balance the party's next report will add (report screens). */
    getReportBalancePreview = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const query = employeeWallets_dto_1.ReportBalancePreviewSchema.parse(req.query);
        let clientId = query.client_id;
        if (query.type === "CLIENT" && !clientId && query.store_id) {
            const store = await db_1.prisma.store.findUnique({
                where: { id: query.store_id },
                select: { clientId: true },
            });
            clientId = store?.clientId;
        }
        const party = {
            type: query.type,
            clientId,
            branchId: query.branch_id,
            branchReportType: query.order_type ?? "forwarded",
            forChildBranches: query.for_childs === "true",
            partnerCompanyId: query.company_id,
            deliveryAgentId: query.delivery_agent_id,
            employeeId: query.employee_id,
        };
        const hasParty = (query.type === "CLIENT" && clientId) ||
            (query.type === "BRANCH" && query.branch_id) ||
            (query.type === "COMPANY" && query.company_id) ||
            (query.type === "DELIVERY_AGENT" && query.delivery_agent_id) ||
            (query.type === "EMPLOYEE" && query.employee_id);
        const data = hasParty
            ? await (0, reportBalances_1.previewOpenBalance)(res.locals.user, party)
            : { total: 0, count: 0 };
        res.status(200).json({ status: "success", data });
    });
    // ---- Payouts to / receipts from partner companies (treasury page) ----
    getTreasuryCompanyLoans = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const filters = employeeWallets_dto_1.CompanyLoansTreasuryListSchema.parse(req.query);
        const result = await companyLoans.listForTreasury(res.locals.user, filters);
        res.status(200).json({ status: "success", ...result });
    });
    getTreasuryLoanCompanies = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { search } = employeeWallets_dto_1.WalletClientSearchSchema.parse(req.query);
        const data = await companyLoans.treasuryCompanies(res.locals.user, search);
        res.status(200).json({ status: "success", data });
    });
    getTreasuryCompanyBalance = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { companyID } = employeeWallets_dto_1.CompanyParamsSchema.parse(req.params);
        const data = await companyLoans.treasuryCompanyBalance(res.locals.user, companyID);
        res.status(200).json({ status: "success", data });
    });
    createTreasuryCompanyLoan = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const data = employeeWallets_dto_1.WalletCompanyLoanCreateSchema.parse(req.body);
        const entry = await companyLoans.createForTreasury(res.locals.user, data);
        res.status(201).json({ status: "success", data: entry });
    });
    cancelTreasuryCompanyLoan = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { entryID } = employeeWallets_dto_1.CompanyLoanParamsSchema.parse(req.params);
        await companyLoans.cancelForTreasury(res.locals.user, entryID);
        res.status(200).json({ status: "success" });
    });
    getTreasuryCompanyLoanReceipt = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { entryID } = employeeWallets_dto_1.CompanyLoanParamsSchema.parse(req.params);
        const pdf = await companyLoans.receiptForTreasury(res.locals.user, entryID);
        sendInlinePDF(res, pdf, `company-entry-${entryID}-receipt.pdf`);
    });
    // ---- Payouts to / receipts from partner companies through a wallet ----
    searchOwnWalletCompanies = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.WalletClientSearchSchema.parse(req.query);
        const result = await companyLoans.searchCompanies(res.locals.user, walletID, filters);
        res.status(200).json({ status: "success", ...result });
    });
    getOwnWalletCompanyBalance = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, companyID } = employeeWallets_dto_1.WalletCompanyParamsSchema.parse(req.params);
        const data = await companyLoans.companyBalance(res.locals.user, walletID, companyID);
        res.status(200).json({ status: "success", data });
    });
    createOwnCompanyLoan = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const data = employeeWallets_dto_1.WalletCompanyLoanCreateSchema.parse(req.body);
        const result = await companyLoans.create(res.locals.user, walletID, data);
        res.status(201).json({ status: "success", data: result });
    });
    cancelOwnCompanyLoan = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, entryID } = employeeWallets_dto_1.WalletCompanyLoanParamsSchema.parse(req.params);
        const result = await companyLoans.cancel(res.locals.user, walletID, entryID);
        res.status(200).json({ status: "success", data: result });
    });
    listCompanyLoans = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.WalletCompanyLoansListSchema.parse(req.query);
        const result = await companyLoans.list(res.locals.user, walletID, filters, personal);
        res.status(200).json({ status: "success", ...result });
    });
    getOwnCompanyLoans = this.listCompanyLoans(true);
    getCompanyLoans = this.listCompanyLoans(false);
    companyLoanReceipt = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, entryID } = employeeWallets_dto_1.WalletCompanyLoanParamsSchema.parse(req.params);
        const pdf = await companyLoans.receiptPDF(res.locals.user, walletID, entryID, personal);
        sendInlinePDF(res, pdf, `company-entry-${entryID}-receipt.pdf`);
    });
    getOwnCompanyLoanReceipt = this.companyLoanReceipt(true);
    getCompanyLoanReceipt = this.companyLoanReceipt(false);
    exportCompanyLoans = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.WalletCompanyLoansExportSchema.parse(req.query);
        const pdf = await (0, employeeWallets_listPdf_1.walletCompanyLoansPDF)(res.locals.user, walletID, filters, personal);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="wallet-${walletID}-company-loans.pdf"`);
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
    });
    exportOwnCompanyLoansPDF = this.exportCompanyLoans(true);
    exportCompanyLoansPDF = this.exportCompanyLoans(false);
    // ---- Treasury page: all wallets' payouts to / receipts from branches ----
    getTreasuryBranchLoans = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const filters = employeeWallets_dto_1.BranchLoansTreasuryListSchema.parse(req.query);
        const result = await branchLoans.listForTreasury(res.locals.user, filters);
        res.status(200).json({ status: "success", ...result });
    });
    getTreasuryLoanBranches = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { search } = employeeWallets_dto_1.WalletClientSearchSchema.parse(req.query);
        const data = await branchLoans.treasuryBranches(res.locals.user, search);
        res.status(200).json({ status: "success", data });
    });
    createTreasuryBranchLoan = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const data = employeeWallets_dto_1.WalletBranchLoanCreateSchema.parse(req.body);
        const entry = await branchLoans.createForTreasury(res.locals.user, data);
        res.status(201).json({ status: "success", data: entry });
    });
    cancelTreasuryBranchLoan = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { entryID } = employeeWallets_dto_1.BranchLoanParamsSchema.parse(req.params);
        await branchLoans.cancelForTreasury(res.locals.user, entryID);
        res.status(200).json({ status: "success" });
    });
    getTreasuryBranchLoanReceipt = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { entryID } = employeeWallets_dto_1.BranchLoanParamsSchema.parse(req.params);
        const pdf = await branchLoans.receiptForTreasury(res.locals.user, entryID);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `inline; filename="branch-entry-${entryID}-receipt.pdf"`);
        res.setHeader("Cache-Control", "private, no-store");
        res.send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
    });
    // ---- Payouts to / receipts from branches through a wallet ----
    searchOwnWalletBranches = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.WalletClientSearchSchema.parse(req.query);
        const result = await branchLoans.searchBranches(res.locals.user, walletID, filters);
        res.status(200).json({ status: "success", ...result });
    });
    getOwnWalletBranchBalance = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, branchID } = employeeWallets_dto_1.WalletBranchParamsSchema.parse(req.params);
        const data = await branchLoans.branchBalance(res.locals.user, walletID, branchID);
        res.status(200).json({ status: "success", data });
    });
    createOwnBranchLoan = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const data = employeeWallets_dto_1.WalletBranchLoanCreateSchema.parse(req.body);
        const result = await branchLoans.create(res.locals.user, walletID, data);
        res.status(201).json({ status: "success", data: result });
    });
    cancelOwnBranchLoan = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, entryID } = employeeWallets_dto_1.WalletBranchLoanParamsSchema.parse(req.params);
        const result = await branchLoans.cancel(res.locals.user, walletID, entryID);
        res.status(200).json({ status: "success", data: result });
    });
    listBranchLoans = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.WalletBranchLoansListSchema.parse(req.query);
        const result = await branchLoans.list(res.locals.user, walletID, filters, personal);
        res.status(200).json({ status: "success", ...result });
    });
    getOwnBranchLoans = this.listBranchLoans(true);
    getBranchLoans = this.listBranchLoans(false);
    branchLoanReceipt = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, entryID } = employeeWallets_dto_1.WalletBranchLoanParamsSchema.parse(req.params);
        const pdf = await branchLoans.receiptPDF(res.locals.user, walletID, entryID, personal);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `inline; filename="branch-entry-${entryID}-receipt.pdf"`);
        res.setHeader("Cache-Control", "private, no-store");
        res.send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
    });
    getOwnBranchLoanReceipt = this.branchLoanReceipt(true);
    getBranchLoanReceipt = this.branchLoanReceipt(false);
    // ---- Client loans / amounts received through a wallet ----
    searchOwnWalletClients = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.WalletClientSearchSchema.parse(req.query);
        const result = await clientLoans.searchClients(res.locals.user, walletID, filters);
        res.status(200).json({ status: "success", ...result });
    });
    getOwnWalletClientBalance = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, clientID } = employeeWallets_dto_1.WalletClientParamsSchema.parse(req.params);
        const data = await clientLoans.clientBalance(res.locals.user, walletID, clientID);
        res.status(200).json({ status: "success", data });
    });
    createOwnClientLoan = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const data = employeeWallets_dto_1.WalletClientLoanCreateSchema.parse(req.body);
        const result = await clientLoans.create(res.locals.user, walletID, data);
        res.status(201).json({ status: "success", data: result });
    });
    cancelOwnClientLoan = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, loanID } = employeeWallets_dto_1.WalletClientLoanParamsSchema.parse(req.params);
        const result = await clientLoans.cancel(res.locals.user, walletID, loanID);
        res.status(200).json({ status: "success", data: result });
    });
    listClientLoans = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.WalletClientLoansListSchema.parse(req.query);
        const result = await clientLoans.list(res.locals.user, walletID, filters, personal);
        res.status(200).json({ status: "success", ...result });
    });
    getOwnClientLoans = this.listClientLoans(true);
    getClientLoans = this.listClientLoans(false);
    clientLoanReceipt = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, loanID } = employeeWallets_dto_1.WalletClientLoanParamsSchema.parse(req.params);
        const pdf = await clientLoans.receiptPDF(res.locals.user, walletID, loanID, personal);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `inline; filename="client-loan-${loanID}-receipt.pdf"`);
        res.setHeader("Cache-Control", "private, no-store");
        res.send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
    });
    getOwnClientLoanReceipt = this.clientLoanReceipt(true);
    getClientLoanReceipt = this.clientLoanReceipt(false);
    // ---- Reports transferred to wallets ----
    getSelectableWallets = (0, catchAsync_1.catchAsync)(async (_req, res) => {
        const data = await (0, walletReports_1.listSelectableWallets)(res.locals.user);
        res.status(200).json({ status: "success", data });
    });
    listReports = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.WalletReportsListSchema.parse(req.query);
        const result = await repository.listReportMovements(res.locals.user, walletID, filters, personal);
        res.status(200).json({ status: "success", ...result });
    });
    getOwnReports = this.listReports(true);
    getReports = this.listReports(false);
    // ---- PDF of the other tabs (same status filter as the tab) ----
    sendListPDF = (res, pdf, walletID, name) => {
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="wallet-${walletID}-${name}.pdf"`);
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
    };
    exportReports = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const { status } = employeeWallets_dto_1.WalletReportsExportSchema.parse(req.query);
        const pdf = await (0, employeeWallets_listPdf_1.walletReportsPDF)(res.locals.user, walletID, status, personal);
        this.sendListPDF(res, pdf, walletID, "reports");
    });
    exportOwnReportsPDF = this.exportReports(true);
    exportReportsPDF = this.exportReports(false);
    exportClientLoans = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.WalletClientLoansExportSchema.parse(req.query);
        const pdf = await (0, employeeWallets_listPdf_1.walletClientLoansPDF)(res.locals.user, walletID, filters, personal);
        this.sendListPDF(res, pdf, walletID, "client-loans");
    });
    exportOwnClientLoansPDF = this.exportClientLoans(true);
    exportClientLoansPDF = this.exportClientLoans(false);
    exportBranchLoans = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.WalletBranchLoansExportSchema.parse(req.query);
        const pdf = await (0, employeeWallets_listPdf_1.walletBranchLoansPDF)(res.locals.user, walletID, filters, personal);
        this.sendListPDF(res, pdf, walletID, "branch-loans");
    });
    exportOwnBranchLoansPDF = this.exportBranchLoans(true);
    exportBranchLoansPDF = this.exportBranchLoans(false);
    cancelOwnTransaction = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, transactionID } = employeeWallets_dto_1.WalletReportParamsSchema.parse(req.params);
        const data = await repository.cancelOwnTransaction(res.locals.user, walletID, transactionID);
        res.status(200).json({ status: "success", data });
    });
    settleOwnReport = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, transactionID } = employeeWallets_dto_1.WalletReportParamsSchema.parse(req.params);
        const { amount } = employeeWallets_dto_1.WalletReportSettleSchema.parse(req.body ?? {});
        const data = await repository.settleReportMovement(res.locals.user, walletID, transactionID, amount);
        res.status(200).json({ status: "success", data });
    });
    reportReceipt = (personal) => (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, transactionID } = employeeWallets_dto_1.WalletReportParamsSchema.parse(req.params);
        const { reportId, settlement } = await repository.getReportMovement(res.locals.user, walletID, transactionID, personal);
        sendReceipt(res, await (0, walletReports_1.walletReportReceiptPDF)(reportId, settlement), reportId);
    });
    getOwnReportReceipt = this.reportReceipt(true);
    getReportReceipt = this.reportReceipt(false);
    topUpWallet = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const data = employeeWallets_dto_1.EmployeeWalletTopUpSchema.parse(req.body);
        const result = await repository.topUpWallet(res.locals.user, walletID, data);
        res.status(200).json({ status: "success", data: result });
    });
    resetWallet = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const data = employeeWallets_dto_1.EmployeeWalletResetSchema.parse(req.body ?? {});
        const result = await repository.resetWallet(res.locals.user, walletID, data);
        res.status(200).json({ status: "success", data: result });
    });
    getOwnWallets = (0, catchAsync_1.catchAsync)(async (_req, res) => {
        const wallets = await repository.getOwnWallets(res.locals.user);
        res.status(200).json({ status: "success", data: wallets });
    });
    getOwnWalletFilters = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const data = await repository.getOwnWalletFilters(res.locals.user, walletID);
        res.status(200).json({ status: "success", data });
    });
    getOwnWalletTargets = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.EmployeeWalletTargetsSchema.parse(req.query);
        const result = await repository.getOwnWalletTargets(res.locals.user, walletID, filters);
        res.status(200).json({ status: "success", ...result });
    });
    createOwnTransaction = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const data = employeeWallets_dto_1.EmployeeWalletTransactionCreateSchema.parse(req.body);
        // «إلى عميل» is a loan (سلفة) and «من عميل» an amount received from the client:
        // they change the balance and count in the client's next delivered report.
        // «إلى فرع» / «من فرع» likewise: a payout to / receipt from the branch.
        if ((data.type === "TO_BRANCH" || data.type === "FROM_BRANCH") &&
            data.targetBranchId) {
            const result = await branchLoans.create(res.locals.user, walletID, {
                kind: data.type,
                branchID: data.targetBranchId,
                amount: data.paidAmount,
                note: data.for,
            });
            res.status(201).json({ status: "success", data: result });
            return;
        }
        if ((data.type === "TO_CLIENT" || data.type === "FROM_CLIENT") &&
            data.targetClientId) {
            const result = await clientLoans.create(res.locals.user, walletID, {
                kind: data.type === "TO_CLIENT" ? "LOAN" : "CREDIT",
                clientID: data.targetClientId,
                amount: data.paidAmount,
                note: data.for,
            });
            res.status(201).json({ status: "success", data: result });
            return;
        }
        const transaction = await repository.createOwnTransaction(res.locals.user, walletID, data);
        res.status(201).json({ status: "success", data: transaction });
    });
    getOwnTransactions = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.EmployeeWalletTransactionsSchema.parse(req.query);
        const result = await repository.getTransactions(res.locals.user, walletID, filters, true);
        res.status(200).json({ status: "success", ...result });
    });
    exportOwnTransactionsPDF = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.EmployeeWalletTransactionsExportSchema.parse(req.query);
        const report = await repository.getTransactionsExport(res.locals.user, walletID, filters, true);
        const pdf = await (0, employeeWallets_pdf_1.generateWalletTransactionsPDF)(report, filters);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="wallet-${walletID}-transactions.pdf"`);
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).send(Buffer.from(pdf));
    });
    createWallet = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const data = employeeWallets_dto_1.EmployeeWalletCreateSchema.parse(req.body);
        const wallet = await repository.createWallet(res.locals.user, data);
        res.status(201).json({ status: "success", data: wallet });
    });
    getWallets = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const filters = employeeWallets_dto_1.EmployeeWalletListSchema.parse(req.query);
        const result = await repository.getWallets(res.locals.user, filters);
        res.status(200).json({ status: "success", ...result });
    });
    getWallet = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const wallet = await repository.getWallet(res.locals.user, walletID);
        res.status(200).json({ status: "success", data: wallet });
    });
    updateWallet = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const data = employeeWallets_dto_1.EmployeeWalletUpdateSchema.parse(req.body);
        const wallet = await repository.updateWallet(res.locals.user, walletID, data);
        res.status(200).json({ status: "success", data: wallet });
    });
    deleteWallet = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        await repository.deleteWallet(res.locals.user, walletID);
        res.status(204).send();
    });
    exportTransactionsPDF = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.EmployeeWalletTransactionsExportSchema.parse(req.query);
        const report = await repository.getTransactionsExport(res.locals.user, walletID, filters);
        const pdf = await (0, employeeWallets_pdf_1.generateWalletTransactionsPDF)(report, filters);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="wallet-${walletID}-transactions.pdf"`);
        res.setHeader("Cache-Control", "private, no-store");
        res.status(200).send(Buffer.from(pdf));
    });
    getTransactions = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID } = employeeWallets_dto_1.EmployeeWalletParamsSchema.parse(req.params);
        const filters = employeeWallets_dto_1.EmployeeWalletTransactionsSchema.parse(req.query);
        const result = await repository.getTransactions(res.locals.user, walletID, filters);
        res.status(200).json({ status: "success", ...result });
    });
}
exports.EmployeeWalletsController = EmployeeWalletsController;
//# sourceMappingURL=employeeWallets.controller.js.map