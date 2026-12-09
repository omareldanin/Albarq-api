"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.walletReportReceiptPDF = exports.recordReportMovement = exports.resolveReportWallet = exports.listSelectableWallets = void 0;
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const transaction_repository_1 = require("../transactions/transaction.repository");
const reports_responses_1 = require("../reports/reports.responses");
const generateReportReceipt_1 = require("../reports/helpers/generateReportReceipt");
/**
 * Reports paid out from / received into an employee's wallet (القاصة).
 *
 * Creating a report records one money movement linked to it. Without a wallet that movement
 * goes to the treasury, as before. With a wallet it goes to the wallet instead, "pending"
 * (قيد التجهيز), until the wallet's owner pays it out or receives it. It never goes to both,
 * so the money isn't counted twice (the wallet itself was funded from the treasury).
 *
 * Direction comes from the movement: WITHDRAW = صرف (client, incoming branch, company,
 * employee commission), DEPOSIT = استلام (delivery agent, outgoing branch).
 */
const transactionsRepository = new transaction_repository_1.TransactionsRepository();
/** Only wallets of the branch of the employee creating the report. */
const walletChoiceScope = (user) => {
    if (!user.companyID ||
        !user.branchId ||
        ["ADMIN", "ADMIN_ASSISTANT", "CLIENT", "CLIENT_ASSISTANT"].includes(user.role)) {
        throw new AppError_1.AppError("ليس مصرح لك باختيار قاصة", 403);
    }
    return {
        companyId: user.companyID,
        branchId: user.branchId,
        // Only wallets with an owner can be paid out from.
        employee: { is: { deleted: false } },
    };
};
/** Wallets the user may choose when creating a report (no balances: those stay private). */
const listSelectableWallets = async (user) => {
    const wallets = await db_1.prisma.employeeWallet.findMany({
        where: walletChoiceScope(user),
        orderBy: { id: "desc" },
        select: {
            id: true,
            employee: { select: { user: { select: { name: true } } } },
        },
    });
    return wallets.map((wallet) => ({
        id: wallet.id,
        employeeName: wallet.employee?.user.name ?? "",
    }));
};
exports.listSelectableWallets = listSelectableWallets;
/** Checks the (optional) wallet chosen for a new report, before the report is created. */
const resolveReportWallet = async (user, walletID) => {
    if (!walletID)
        return null;
    const wallet = await db_1.prisma.employeeWallet.findFirst({
        where: { id: walletID, ...walletChoiceScope(user) },
        select: { id: true, companyId: true, branchId: true, employeeId: true },
    });
    if (!wallet)
        throw new AppError_1.AppError("القاصة المختارة غير موجودة أو غير متاحة لك", 400);
    return wallet;
};
exports.resolveReportWallet = resolveReportWallet;
/**
 * Records a new report's money movement: in the treasury (no wallet), or pending in the
 * chosen wallet, raising its "قيد التجهيز" balance.
 */
const recordReportMovement = async (wallet, args) => {
    if (!wallet)
        return transactionsRepository.createTransaction(args);
    const { employeeID: _employee, reportID, branchID: _branch, approved: _approved, ...amounts } = args.data;
    return db_1.prisma.$transaction(async (tx) => {
        const movement = await tx.transaction.create({
            data: {
                ...amounts,
                companyId: args.companyID,
                createdById: args.createdByID,
                reportId: reportID,
                // The money moves through this wallet's cash box.
                branchId: wallet.branchId,
                employeeId: wallet.employeeId,
                employeeWalletId: wallet.id,
                forWallets: true,
                approved: false,
                approvedforMain: false,
            },
            select: { id: true },
        });
        await tx.employeeWallet.update({
            where: { id: wallet.id },
            data: { pending: { increment: amounts.paidAmount ?? 0 } },
        });
        return movement;
    });
};
exports.recordReportMovement = recordReportMovement;
/** Receipt of a report transferred to a wallet, with the wallet's settlement on it. */
const walletReportReceiptPDF = async (reportId, settlement) => {
    const report = await db_1.prisma.report.findFirst({
        where: { id: reportId, deleted: false },
        select: reports_responses_1.AllreportSelect,
    });
    if (!report)
        throw new AppError_1.AppError("الكشف المطلوب غير موجود", 404);
    return (0, generateReportReceipt_1.generateReportReceiptPDF)((0, reports_responses_1.AllreportReform)(report), settlement);
};
exports.walletReportReceiptPDF = walletReportReceiptPDF;
//# sourceMappingURL=walletReports.js.map