"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WalletBranchLoansRepository = exports.settleBranchDeductions = exports.assertBranchDeductionCovered = exports.getOpenBranchDeductions = exports.isMainBranch = void 0;
const promises_1 = __importDefault(require("node:fs/promises"));
const node_path_1 = __importDefault(require("node:path"));
const client_1 = require("@prisma/client");
const handlebars_1 = __importDefault(require("handlebars"));
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const generatePDF_1 = require("../../lib/generatePDF");
const employeeWallets_repository_1 = require("./employeeWallets.repository");
const employeeWallets_responses_1 = require("./employeeWallets.responses");
/**
 * Payouts to (إلى فرع) and receipts from (من فرع) another branch through an employee wallet.
 *
 * Both happen at once: the wallet balance changes immediately. Wallets of the main branch deal
 * with every branch of the company, and their entries are deducted from the branch's next
 * report drawn by the main branch:
 *   - FROM_BRANCH (the branch remits money before the report) from its صادر report
 *     (البريد الصادر, orderType "received"): the main branch receives less then;
 *   - TO_BRANCH (money paid to the branch before the report) from its وارد report
 *     (البريد الوارد, orderType "forwarded"): the main branch pays less then.
 * Wallets of other branches deal with their child branches (parentBranchId); their entries are
 * recorded only.
 */
const walletsRepository = new employeeWallets_repository_1.EmployeeWalletsRepository();
const formatAmount = (value) => new Intl.NumberFormat("en-US").format(value);
const dates = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Baghdad",
});
/** The main branch is the one holding the company's main repository. */
const isMainBranch = async (branchId) => {
    if (!branchId)
        return false;
    const repository = await db_1.prisma.repository.findFirst({
        where: { branchId, mainRepository: true },
        select: { id: true },
    });
    return Boolean(repository);
};
exports.isMainBranch = isMainBranch;
/** Branches a wallet may deal with: all others for the main branch, otherwise its children. */
const counterpartWhere = (wallet, main) => main
    ? { companyId: wallet.companyId, id: { not: wallet.branchId } }
    : { companyId: wallet.companyId, parentBranchId: wallet.branchId };
const branchLoanSelect = {
    id: true,
    kind: true,
    amount: true,
    note: true,
    deductible: true,
    createdAt: true,
    settledAt: true,
    reportId: true,
    branch: { select: { id: true, name: true } },
    createdBy: { select: { id: true, name: true } },
    transaction: { select: { id: true } },
};
const reformBranchLoan = (entry) => ({
    id: entry.id,
    kind: entry.kind,
    amount: entry.amount,
    note: entry.note,
    /** Deducted from the branch's next report (main-branch wallets only). */
    deductible: entry.deductible,
    createdAt: entry.createdAt,
    reportId: entry.reportId,
    settledAt: entry.settledAt,
    status: entry.reportId ? "settled" : "open",
    branch: entry.branch,
    createdBy: entry.createdBy,
    transactionId: entry.transaction.id,
});
const walletBranchLoanWhere = (walletID) => ({
    deleted: false,
    transaction: { employeeWalletId: walletID, deleted: false },
});
const rethrowConflict = (error) => {
    if (error instanceof client_1.Prisma.PrismaClientKnownRequestError &&
        error.code === "P2034") {
        throw new AppError_1.AppError("تم تغيير بيانات المحفظة، يرجى التحديث والمحاولة مرة أخرى", 409);
    }
    throw error;
};
// ---------------- Branch reports ----------------
/**
 * The open main-branch entries the new branch report deducts: receipts for a صادر report,
 * payouts for a وارد report. Only reports drawn by the main branch deduct them.
 */
const getOpenBranchDeductions = async (args) => {
    const kind = args.orderType === "received" ? "FROM_BRANCH" : "TO_BRANCH";
    if (!(await (0, exports.isMainBranch)(args.creatorBranchId))) {
        return { ids: [], total: 0, kind };
    }
    const entries = await db_1.prisma.branchLoan.findMany({
        where: {
            branchId: args.branchId,
            kind,
            deductible: true,
            reportId: null,
            deleted: false,
            transaction: { deleted: false },
        },
        select: { id: true, amount: true },
    });
    return {
        ids: entries.map((entry) => entry.id),
        total: entries.reduce((sum, entry) => sum + entry.amount, 0),
        kind,
    };
};
exports.getOpenBranchDeductions = getOpenBranchDeductions;
/** Blocks a branch report whose net cannot cover what is deducted from it. */
const assertBranchDeductionCovered = (open, branchNet) => {
    if (open.total > 0 && open.total > branchNet) {
        throw new AppError_1.AppError(`لا يمكن عمل الكشف: ${open.kind === "FROM_BRANCH" ? "المبالغ المستلمة من الفرع" : "المبالغ المصروفة للفرع"} (${formatAmount(open.total)}) أكبر من صافي الكشف (${formatAmount(branchNet)})`, 400);
    }
};
exports.assertBranchDeductionCovered = assertBranchDeductionCovered;
/** Takes the entries into the report (only those still open) and records the total on it. */
const settleBranchDeductions = async (ids, reportId) => {
    if (ids.length === 0)
        return 0;
    return db_1.prisma.$transaction(async (tx) => {
        await tx.branchLoan.updateMany({
            where: { id: { in: ids }, reportId: null },
            data: { reportId, settledAt: new Date(), releasedReportId: null },
        });
        const settled = await tx.branchLoan.aggregate({
            where: { reportId },
            _sum: { amount: true },
        });
        const total = settled._sum.amount ?? 0;
        await tx.report.update({
            where: { id: reportId },
            data: { branchDeduction: total },
        });
        return total;
    });
};
exports.settleBranchDeductions = settleBranchDeductions;
// ---------------- Wallet side ----------------
class WalletBranchLoansRepository {
    /** Branches the wallet may pay or receive from, and whether its entries are deducted. */
    searchBranches = async (user, walletID, filters) => {
        const wallet = await walletsRepository.getOwnWallet(user, walletID);
        const main = await (0, exports.isMainBranch)(wallet.branchId);
        const { search, page, size } = filters;
        const where = {
            ...counterpartWhere(wallet, main),
            ...(search && { name: { contains: search, mode: "insensitive" } }),
        };
        const [branches, count] = await Promise.all([
            db_1.prisma.branch.findMany({
                where,
                select: { id: true, name: true },
                orderBy: { id: "asc" },
                skip: (page - 1) * size,
                take: size,
            }),
            db_1.prisma.branch.count({ where }),
        ]);
        return {
            data: branches,
            page,
            pagesCount: Math.max(1, Math.ceil(count / size)),
            deductible: main,
        };
    };
    /** What the branch's next reports will deduct (main-branch wallets only). */
    branchBalance = async (user, walletID, branchID) => {
        const wallet = await walletsRepository.getOwnWallet(user, walletID);
        const main = await (0, exports.isMainBranch)(wallet.branchId);
        const branch = await db_1.prisma.branch.findFirst({
            // AND, not a spread: the main-branch filter has its own «id» and would replace this one.
            where: { AND: [{ id: branchID }, counterpartWhere(wallet, main)] },
            select: { id: true },
        });
        if (!branch)
            throw new AppError_1.AppError("الفرع غير متاح لهذه القاصة", 404);
        if (!main)
            return { deductible: false, receivedTotal: 0, paidTotal: 0 };
        const open = await db_1.prisma.branchLoan.groupBy({
            by: ["kind"],
            where: {
                branchId: branch.id,
                deductible: true,
                reportId: null,
                deleted: false,
                transaction: { deleted: false },
            },
            _sum: { amount: true },
        });
        return {
            deductible: true,
            // Deducted from its next صادر report.
            receivedTotal: open.find((row) => row.kind === "FROM_BRANCH")?._sum.amount ?? 0,
            // Deducted from its next وارد report.
            paidTotal: open.find((row) => row.kind === "TO_BRANCH")?._sum.amount ?? 0,
        };
    };
    /** إلى فرع / من فرع: the movement, the entry and the wallet balance, together. */
    create = async (user, walletID, data) => {
        try {
            return await db_1.prisma.$transaction(async (tx) => {
                const wallet = await walletsRepository.getOwnWallet(user, walletID, async (where) => tx.employeeWallet.findFirst({
                    where,
                    select: employeeWallets_responses_1.employeeWalletSelect,
                }));
                const mainRepository = await tx.repository.findFirst({
                    where: { branchId: wallet.branchId, mainRepository: true },
                    select: { id: true },
                });
                const main = Boolean(mainRepository);
                const branch = await tx.branch.findFirst({
                    where: { AND: [{ id: data.branchID }, counterpartWhere(wallet, main)] },
                    select: { id: true, name: true },
                });
                if (!branch) {
                    throw new AppError_1.AppError(main
                        ? "الفرع غير موجود في هذه الشركة"
                        : "يمكن الصرف والاستلام مع الفروع التابعة لفرع هذه القاصة فقط", 404);
                }
                const payOut = data.kind === "TO_BRANCH";
                if (payOut && wallet.total < data.amount) {
                    throw new AppError_1.AppError(`الرصيد المتاح (${formatAmount(wallet.total)}) لا يكفي للصرف (${formatAmount(data.amount)}). اطلب شحن المحفظة أولاً`, 400);
                }
                const note = data.note ?? "";
                const movement = await tx.transaction.create({
                    data: {
                        type: data.kind,
                        for: `${payOut ? "صرف إلى الفرع" : "استلام من الفرع"} ${branch.name}${note ? ` - ${note}` : ""}`,
                        paidAmount: data.amount,
                        totalPaidAmount: data.amount,
                        targetBranchId: branch.id,
                        employeeWalletId: wallet.id,
                        companyId: wallet.companyId,
                        branchId: wallet.branchId,
                        employeeId: wallet.employeeId,
                        createdById: user.id,
                        forWallets: true,
                        approved: true,
                        approvedforMain: false,
                    },
                    select: { id: true },
                });
                const entry = await tx.branchLoan.create({
                    data: {
                        companyId: wallet.companyId,
                        branchId: branch.id,
                        kind: data.kind,
                        amount: data.amount,
                        note,
                        deductible: main,
                        transactionId: movement.id,
                        createdById: user.id,
                    },
                    select: branchLoanSelect,
                });
                const updated = await tx.employeeWallet.update({
                    where: { id: wallet.id },
                    data: payOut
                        ? {
                            total: { decrement: data.amount },
                            paid: { increment: data.amount },
                        }
                        : { total: { increment: data.amount } },
                    select: employeeWallets_responses_1.employeeWalletSelect,
                });
                return { entry: reformBranchLoan(entry), wallet: updated };
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        }
        catch (error) {
            return rethrowConflict(error);
        }
    };
    /** Cancels an entry no report deducted yet, reversing the wallet balance. */
    cancel = async (user, walletID, entryID) => {
        try {
            return await db_1.prisma.$transaction(async (tx) => {
                const wallet = await walletsRepository.getOwnWallet(user, walletID, async (where) => tx.employeeWallet.findFirst({
                    where,
                    select: employeeWallets_responses_1.employeeWalletSelect,
                }));
                const entry = await tx.branchLoan.findFirst({
                    where: { id: entryID, ...walletBranchLoanWhere(wallet.id) },
                    select: {
                        id: true,
                        kind: true,
                        amount: true,
                        reportId: true,
                        transactionId: true,
                    },
                });
                if (!entry)
                    throw new AppError_1.AppError("العملية غير موجودة في هذه القاصة", 404);
                const payOut = entry.kind === "TO_BRANCH";
                if (entry.reportId) {
                    throw new AppError_1.AppError(`لا يمكن الإلغاء: المبلغ خُصم من كشف رقم ${entry.reportId}، احذف الكشف أولاً`, 400);
                }
                if (!payOut && wallet.total < entry.amount) {
                    throw new AppError_1.AppError(`الرصيد المتاح (${formatAmount(wallet.total)}) لا يكفي لإرجاع المبلغ (${formatAmount(entry.amount)}) للفرع`, 400);
                }
                const cancelled = await tx.branchLoan.updateMany({
                    where: { id: entry.id, reportId: null, deleted: false },
                    data: { deleted: true, deletedAt: new Date(), deletedById: user.id },
                });
                if (cancelled.count !== 1)
                    throw new AppError_1.AppError("تم تغيير العملية، يرجى التحديث", 409);
                await tx.transaction.update({
                    where: { id: entry.transactionId },
                    data: { deleted: true },
                });
                const updated = await tx.employeeWallet.update({
                    where: { id: wallet.id },
                    data: payOut
                        ? {
                            total: { increment: entry.amount },
                            paid: Math.max(0, wallet.paid - entry.amount),
                        }
                        : { total: { decrement: entry.amount } },
                    select: employeeWallets_responses_1.employeeWalletSelect,
                });
                return { wallet: updated };
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        }
        catch (error) {
            return rethrowConflict(error);
        }
    };
    list = async (user, walletID, filters, personal) => {
        const wallet = await walletsRepository.walletFor(user, walletID, personal);
        const { page, size, status, kind } = filters;
        const base = walletBranchLoanWhere(wallet.id);
        const where = {
            ...base,
            kind,
            ...(status === "open" && { reportId: null }),
            ...(status === "settled" && { reportId: { not: null } }),
        };
        const [rows, count, open, main] = await Promise.all([
            db_1.prisma.branchLoan.findMany({
                where,
                orderBy: { id: "desc" },
                skip: (page - 1) * size,
                take: size,
                select: branchLoanSelect,
            }),
            db_1.prisma.branchLoan.count({ where }),
            db_1.prisma.branchLoan.groupBy({
                by: ["kind"],
                where: { ...base, reportId: null },
                _sum: { amount: true },
                _count: { id: true },
            }),
            (0, exports.isMainBranch)(wallet.branchId),
        ]);
        const openOf = (value) => open.find((row) => row.kind === value);
        return {
            data: rows.map(reformBranchLoan),
            count,
            page,
            pagesCount: Math.max(1, Math.ceil(count / size)),
            /** Main-branch wallet: its entries are deducted from the branches' reports. */
            deductible: main,
            open: {
                paid: openOf("TO_BRANCH")?._sum.amount ?? 0,
                paidCount: openOf("TO_BRANCH")?._count.id ?? 0,
                received: openOf("FROM_BRANCH")?._sum.amount ?? 0,
                receivedCount: openOf("FROM_BRANCH")?._count.id ?? 0,
            },
        };
    };
    receiptPDF = async (user, walletID, entryID, personal) => {
        const wallet = await walletsRepository.walletFor(user, walletID, personal);
        const entry = await db_1.prisma.branchLoan.findFirst({
            where: { id: entryID, ...walletBranchLoanWhere(wallet.id) },
            select: {
                ...branchLoanSelect,
                company: { select: { name: true, logo: true } },
            },
        });
        if (!entry)
            throw new AppError_1.AppError("العملية غير موجودة في هذه القاصة", 404);
        return renderBranchLoanReceipt(entry, {
            id: wallet.id,
            employee: wallet.employee?.user.name ?? "-",
            branch: wallet.branch?.name ?? "-",
        });
    };
    // ---------------- Treasury (managers) ----------------
    /**
     * All wallets' payouts to / receipts from branches, for the treasury page. Branch managers see
     * the entries with their branch and those made from their branch's wallets.
     */
    listForTreasury = async (user, filters) => {
        const scope = treasuryScope(user);
        const { page, size, status, kind, branch_id } = filters;
        const filtersWhere = [
            scope,
            { deleted: false, transaction: { deleted: false } },
            ...(branch_id ? [{ branchId: branch_id }] : []),
            ...(kind ? [{ kind }] : []),
        ];
        const where = {
            AND: [
                ...filtersWhere,
                ...(status === "open" ? [{ deductible: true, reportId: null }] : []),
                ...(status === "settled" ? [{ reportId: { not: null } }] : []),
            ],
        };
        const [rows, count, open] = await Promise.all([
            db_1.prisma.branchLoan.findMany({
                where,
                orderBy: { id: "desc" },
                skip: (page - 1) * size,
                take: size,
                select: treasuryBranchLoanSelect,
            }),
            db_1.prisma.branchLoan.count({ where }),
            // What the next branch reports will deduct.
            db_1.prisma.branchLoan.groupBy({
                by: ["kind"],
                where: { AND: [...filtersWhere, { deductible: true, reportId: null }] },
                _sum: { amount: true },
                _count: { id: true },
            }),
        ]);
        const openOf = (value) => open.find((row) => row.kind === value);
        return {
            data: rows.map(reformTreasuryBranchLoan),
            count,
            page,
            pagesCount: Math.max(1, Math.ceil(count / size)),
            open: {
                paid: openOf("TO_BRANCH")?._sum.amount ?? 0,
                paidCount: openOf("TO_BRANCH")?._count.id ?? 0,
                received: openOf("FROM_BRANCH")?._sum.amount ?? 0,
                receivedCount: openOf("FROM_BRANCH")?._count.id ?? 0,
            },
        };
    };
    receiptForTreasury = async (user, entryID) => {
        const entry = await db_1.prisma.branchLoan.findFirst({
            where: {
                AND: [
                    { id: entryID, deleted: false, transaction: { deleted: false } },
                    treasuryScope(user),
                ],
            },
            select: {
                ...treasuryBranchLoanSelect,
                company: { select: { name: true, logo: true } },
            },
        });
        if (!entry)
            throw new AppError_1.AppError("العملية غير موجودة", 404);
        const wallet = entry.transaction.employeeWallet;
        return renderBranchLoanReceipt(entry, wallet
            ? {
                id: wallet.id,
                employee: wallet.employee?.user.name ?? "-",
                branch: wallet.branch?.name ?? "-",
            }
            : null);
    };
    /** Branches the manager may pay or receive from through the treasury. */
    treasuryBranches = async (user, search) => {
        const { companyId, branchId, main } = await treasurySide(user);
        return db_1.prisma.branch.findMany({
            where: {
                AND: [
                    counterpartWhere({ companyId, branchId }, main),
                    search ? { name: { contains: search, mode: "insensitive" } } : {},
                ],
            },
            select: { id: true, name: true },
            orderBy: { id: "asc" },
        });
    };
    /**
     * صرف لفرع / استلام من فرع through the treasury (company or branch manager): a treasury
     * withdrawal / deposit and the entry, together. From the main branch's treasury it is
     * deducted from the branch's next report like a wallet's.
     */
    createForTreasury = async (user, data) => {
        const { companyId, branchId, main } = await treasurySide(user);
        const branch = await db_1.prisma.branch.findFirst({
            where: {
                AND: [{ id: data.branchID }, counterpartWhere({ companyId, branchId }, main)],
            },
            select: { id: true, name: true },
        });
        if (!branch) {
            throw new AppError_1.AppError(main
                ? "الفرع غير موجود في هذه الشركة"
                : "يمكن الصرف والاستلام مع الفروع التابعة لفرعك فقط", 404);
        }
        const payOut = data.kind === "TO_BRANCH";
        const note = data.note ?? "";
        const entry = await db_1.prisma.$transaction(async (tx) => {
            const movement = await tx.transaction.create({
                data: {
                    type: payOut ? "WITHDRAW" : "DEPOSIT",
                    for: `${payOut ? "صرف إلى الفرع" : "استلام من الفرع"} ${branch.name}${note ? ` - ${note}` : ""}`,
                    paidAmount: data.amount,
                    totalPaidAmount: data.amount,
                    targetBranchId: branch.id,
                    companyId,
                    branchId,
                    createdById: user.id,
                    // The main treasury, like client loans paid from the treasury page.
                    forWallets: false,
                    approved: true,
                    approvedforMain: true,
                },
                select: { id: true },
            });
            return tx.branchLoan.create({
                data: {
                    companyId,
                    branchId: branch.id,
                    kind: data.kind,
                    amount: data.amount,
                    note,
                    deductible: main,
                    transactionId: movement.id,
                    createdById: user.id,
                },
                select: treasuryBranchLoanSelect,
            });
        });
        return reformTreasuryBranchLoan(entry);
    };
    /** Cancels a treasury entry no report deducted yet; its treasury movement is deleted too. */
    cancelForTreasury = async (user, entryID) => {
        const entry = await db_1.prisma.branchLoan.findFirst({
            where: {
                AND: [
                    { id: entryID, deleted: false, transaction: { deleted: false } },
                    treasuryScope(user),
                ],
            },
            select: {
                id: true,
                reportId: true,
                transactionId: true,
                transaction: { select: { employeeWalletId: true } },
            },
        });
        if (!entry)
            throw new AppError_1.AppError("العملية غير موجودة", 404);
        if (entry.transaction.employeeWalletId) {
            throw new AppError_1.AppError(`هذه العملية من قاصة #${entry.transaction.employeeWalletId}، يلغيها صاحب القاصة من صفحة محفظتي`, 400);
        }
        if (entry.reportId) {
            throw new AppError_1.AppError(`لا يمكن الإلغاء: المبلغ خُصم من كشف رقم ${entry.reportId}، احذف الكشف أولاً`, 400);
        }
        await db_1.prisma.$transaction(async (tx) => {
            const cancelled = await tx.branchLoan.updateMany({
                where: { id: entry.id, reportId: null, deleted: false },
                data: { deleted: true, deletedAt: new Date(), deletedById: user.id },
            });
            if (cancelled.count !== 1)
                throw new AppError_1.AppError("تم تغيير العملية، يرجى التحديث", 409);
            await tx.transaction.update({
                where: { id: entry.transactionId },
                data: { deleted: true },
            });
        });
    };
}
exports.WalletBranchLoansRepository = WalletBranchLoansRepository;
/**
 * The treasury a manager's branch entries go through: the company's main treasury for company
 * managers, the manager's branch for branch managers.
 */
const treasurySide = async (user) => {
    treasuryScope(user);
    const companyId = user.companyID;
    let branchId = user.branchId ?? null;
    if (user.role === "COMPANY_MANAGER") {
        const mainRepository = await db_1.prisma.repository.findFirst({
            where: { companyId, mainRepository: true },
            select: { branchId: true },
        });
        branchId = mainRepository?.branchId ?? branchId;
    }
    if (!branchId)
        throw new AppError_1.AppError("لا يوجد فرع للخزنة", 400);
    return { companyId, branchId, main: await (0, exports.isMainBranch)(branchId) };
};
const treasuryScope = (user) => {
    if (!user.companyID ||
        (user.role !== "COMPANY_MANAGER" && user.role !== "BRANCH_MANAGER")) {
        throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
    }
    if (user.role === "BRANCH_MANAGER") {
        if (!user.branchId)
            throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
        return {
            companyId: user.companyID,
            // With their branch, or from their branch's wallets.
            OR: [
                { branchId: user.branchId },
                { transaction: { branchId: user.branchId } },
            ],
        };
    }
    return { companyId: user.companyID };
};
const treasuryBranchLoanSelect = {
    ...branchLoanSelect,
    transaction: {
        select: {
            id: true,
            employeeWallet: {
                select: {
                    id: true,
                    branch: { select: { id: true, name: true } },
                    employee: { select: { user: { select: { name: true } } } },
                },
            },
        },
    },
};
const reformTreasuryBranchLoan = (entry) => {
    const wallet = entry.transaction.employeeWallet;
    return {
        ...reformBranchLoan(entry),
        wallet: wallet
            ? {
                id: wallet.id,
                employeeName: wallet.employee?.user.name ?? "",
                branch: wallet.branch,
            }
            : null,
    };
};
/** The A5 receipt of a payout to / receipt from a branch. */
const renderBranchLoanReceipt = async (entry, 
/** null: paid / received through the treasury. */
wallet) => {
    const payOut = entry.kind === "TO_BRANCH";
    const staticDir = node_path_1.default.resolve(__dirname, "../../static");
    const [template, font] = await Promise.all([
        promises_1.default.readFile(node_path_1.default.join(staticDir, "templates/clientLoanReceipt.hbs"), "utf8"),
        promises_1.default.readFile(node_path_1.default.join(staticDir, "fonts/Cairo-VariableFont_slntwght.ttf")),
    ]);
    const html = handlebars_1.default.compile(template, { strict: true })({
        font: font.toString("base64"),
        company: entry.company.name,
        companyLogo: entry.company.logo?.trim() || "",
        title: payOut ? "إيصال صرف إلى فرع" : "إيصال استلام من فرع",
        receiptID: entry.id,
        date: dates.format(entry.createdAt),
        partyLabel: "الفرع",
        partyName: entry.branch.name,
        partyPhone: "",
        walletID: wallet?.id ?? 0,
        walletEmployee: wallet?.employee ?? "",
        source: "الخزنة",
        branch: wallet?.branch ?? "-",
        createdBy: entry.createdBy?.name ?? "-",
        note: entry.note,
        status: !entry.deductible
            ? "مسجّل، ولا يُخصم من الكشوفات"
            : entry.reportId
                ? `خُصم من كشف الفرع رقم ${entry.reportId}`
                : payOut
                    ? "يُخصم من كشف الوارد القادم للفرع"
                    : "يُخصم من كشف الصادر القادم للفرع",
        amountLabel: payOut ? "المبلغ المصروف" : "المبلغ المستلم",
        amount: entry.amount.toLocaleString("en-GB"),
        partySignature: payOut ? "توقيع مستلم الفرع" : "توقيع مسلِّم الفرع",
        employeeSignature: payOut ? "توقيع الموظف (الصارف)" : "توقيع الموظف (المستلم)",
    });
    return (0, generatePDF_1.generatePDF)(html, undefined, {
        landscape: false,
        format: "A5",
        waitUntil: "load",
    });
};
//# sourceMappingURL=walletBranchLoans.js.map