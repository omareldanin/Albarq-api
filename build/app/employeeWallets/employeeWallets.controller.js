"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EmployeeWalletsController = void 0;
const catchAsync_1 = require("../../lib/catchAsync");
const employeeWallets_dto_1 = require("./employeeWallets.dto");
const walletBranchLoans_1 = require("./walletBranchLoans");
const walletClientLoans_1 = require("./walletClientLoans");
const walletReports_1 = require("./walletReports");
const employeeWallets_repository_1 = require("./employeeWallets.repository");
const employeeWallets_pdf_1 = require("./employeeWallets.pdf");
const repository = new employeeWallets_repository_1.EmployeeWalletsRepository();
const clientLoans = new walletClientLoans_1.WalletClientLoansRepository();
const branchLoans = new walletBranchLoans_1.WalletBranchLoansRepository();
const sendReceipt = (res, pdf, reportId) => {
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="report-${reportId}-receipt.pdf"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
};
class EmployeeWalletsController {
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
    cancelOwnTransaction = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, transactionID } = employeeWallets_dto_1.WalletReportParamsSchema.parse(req.params);
        const data = await repository.cancelOwnTransaction(res.locals.user, walletID, transactionID);
        res.status(200).json({ status: "success", data });
    });
    settleOwnReport = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { walletID, transactionID } = employeeWallets_dto_1.WalletReportParamsSchema.parse(req.params);
        const data = await repository.settleReportMovement(res.locals.user, walletID, transactionID);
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