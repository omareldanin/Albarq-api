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
/**
 * Only wallets of the branch of the employee creating the report. A company manager's reports go
 * through the main treasury, so they choose among the main branch's wallets (their own branch
 * when the company has no main repository). Company managers often have no branch of their own,
 * which used to leave them with no wallet to choose.
 */
const walletChoiceScope = async (user) => {
    if (!user.companyID ||
        ["ADMIN", "ADMIN_ASSISTANT", "CLIENT", "CLIENT_ASSISTANT"].includes(user.role)) {
        throw new AppError_1.AppError("ليس مصرح لك باختيار قاصة", 403);
    }
    let branchId = user.branchId ?? null;
    if (user.role === "COMPANY_MANAGER") {
        const mainRepository = await db_1.prisma.repository.findFirst({
            where: { companyId: user.companyID, mainRepository: true },
            select: { branchId: true },
        });
        branchId = mainRepository?.branchId ?? branchId;
    }
    if (!branchId)
        throw new AppError_1.AppError("ليس مصرح لك باختيار قاصة", 403);
    return {
        companyId: user.companyID,
        branchId,
        // Only wallets with an owner can be paid out from.
        employee: { is: { deleted: false } },
    };
};
/** Wallets the user may choose when creating a report (no balances: those stay private). */
const listSelectableWallets = async (user) => {
    console.log(await walletChoiceScope(user));
    const wallets = await db_1.prisma.employeeWallet.findMany({
        where: await walletChoiceScope(user),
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
        where: { id: walletID, ...(await walletChoiceScope(user)) },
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