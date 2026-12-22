"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WalletCompanyLoansRepository = exports.settleCompanyLoans = exports.assertCompanyLoansCovered = exports.getOpenCompanyLoans = void 0;
const promises_1 = __importDefault(require("node:fs/promises"));
const node_path_1 = __importDefault(require("node:path"));
const client_1 = require("@prisma/client");
const handlebars_1 = __importDefault(require("handlebars"));
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const generatePDF_1 = require("../../lib/generatePDF");
const employeeWallets_repository_1 = require("./employeeWallets.repository");
const employeeWallets_responses_1 = require("./employeeWallets.responses");
const walletBranchLoans_1 = require("./walletBranchLoans");
/**
 * Payouts to (سلفة للشركة) and receipts from (استلام من الشركة) a partner company: the company
 * whose forwarded orders we deliver and pay in its delivered company report (كشف الواصل).
 *
 * Both happen at once through a main-branch wallet or the main branch's treasury (company
 * managers, or the main branch's manager), and the partner's next
 * delivered company report counts them: payouts are deducted from what we pay it, receipts are
 * added (like a client's loans and credits).
 */
const walletsRepository = new employeeWallets_repository_1.EmployeeWalletsRepository();
const formatAmount = (value) => new Intl.NumberFormat("en-US").format(value);
const dates = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Baghdad",
});
const MAIN_BRANCH_ONLY = "سلف واستلام الشركات من الفرع الرئيسي فقط";
/** New entries come only from the main branch (its wallets or its treasury). */
const assertMainBranch = async (branchId) => {
    if (!(await (0, walletBranchLoans_1.isMainBranch)(branchId)))
        throw new AppError_1.AppError(MAIN_BRANCH_ONLY, 403);
};
/** Every other company can be a partner (same list as the company reports screen). */
const partnerWhere = (companyId) => ({
    id: { not: companyId },
});
const companyLoanSelect = {
    id: true,
    kind: true,
    amount: true,
    note: true,
    createdAt: true,
    settledAt: true,
    reportId: true,
    partnerCompany: { select: { id: true, name: true } },
    createdBy: { select: { id: true, name: true } },
    transaction: { select: { id: true } },
};
const reformCompanyLoan = (entry) => ({
    id: entry.id,
    kind: entry.kind,
    amount: entry.amount,
    note: entry.note,
    createdAt: entry.createdAt,
    /** The delivered company report that counted it. */
    reportId: entry.reportId,
    settledAt: entry.settledAt,
    status: entry.reportId ? "settled" : "open",
    company: entry.partnerCompany,
    createdBy: entry.createdBy,
    transactionId: entry.transaction.id,
});
const walletCompanyLoanWhere = (walletID) => ({
    deleted: false,
    transaction: { employeeWalletId: walletID, deleted: false },
});
/** Not cancelled, and its movement not deleted. */
const activeEntry = {
    deleted: false,
    transaction: { deleted: false },
};
const rethrowConflict = (error) => {
    if (error instanceof client_1.Prisma.PrismaClientKnownRequestError &&
        error.code === "P2034") {
        throw new AppError_1.AppError("تم تغيير بيانات المحفظة، يرجى التحديث والمحاولة مرة أخرى", 409);
    }
    throw error;
};
const openTotals = async (where) => {
    const open = await db_1.prisma.companyLoan.groupBy({
        by: ["kind"],
        where: { AND: [where, activeEntry, { reportId: null }] },
        _sum: { amount: true },
        _count: { id: true },
    });
    const of = (kind) => open.find((row) => row.kind === kind);
    return {
        /** Deducted from the next delivered report. */
        paid: of("TO_COMPANY")?._sum.amount ?? 0,
        paidCount: of("TO_COMPANY")?._count.id ?? 0,
        /** Added to the next delivered report. */
        received: of("FROM_COMPANY")?._sum.amount ?? 0,
        receivedCount: of("FROM_COMPANY")?._count.id ?? 0,
    };
};
// ---------------- Delivered company reports ----------------
/** The partner's open entries that its new delivered company report counts. */
const getOpenCompanyLoans = async (args) => {
    if (!args.companyId) {
        return {
            ids: [],
            loansTotal: 0,
            creditsTotal: 0,
            loansCount: 0,
            creditsCount: 0,
        };
    }
    const entries = await db_1.prisma.companyLoan.findMany({
        where: {
            ...activeEntry,
            companyId: args.companyId,
            partnerCompanyId: args.partnerCompanyId,
            reportId: null,
        },
        select: { id: true, kind: true, amount: true },
    });
    const of = (kind) => entries.filter((entry) => entry.kind === kind);
    const sum = (kind) => of(kind).reduce((total, entry) => total + entry.amount, 0);
    return {
        ids: entries.map((entry) => entry.id),
        loansTotal: sum("TO_COMPANY"),
        creditsTotal: sum("FROM_COMPANY"),
        loansCount: of("TO_COMPANY").length,
        creditsCount: of("FROM_COMPANY").length,
    };
};
exports.getOpenCompanyLoans = getOpenCompanyLoans;
/** Blocks a delivered report whose net (plus the amounts received) cannot cover the payouts. */
const assertCompanyLoansCovered = (open, companyNet) => {
    if (open.loansTotal > 0 && open.loansTotal > companyNet + open.creditsTotal) {
        throw new AppError_1.AppError(`لا يمكن عمل كشف واصل لهذه الشركة: السلف المصروفة لها (${formatAmount(open.loansTotal)}) أكبر من صافي الكشف (${formatAmount(companyNet)})${open.creditsTotal
            ? ` مع المبالغ المستلمة منها (${formatAmount(open.creditsTotal)})`
            : ""}`, 400);
    }
};
exports.assertCompanyLoansCovered = assertCompanyLoansCovered;
/** Takes the entries (only those still open) into the report and records the totals on it. */
const settleCompanyLoans = async (ids, reportId) => {
    if (ids.length === 0)
        return { loans: 0, credits: 0 };
    return db_1.prisma.$transaction(async (tx) => {
        await tx.companyLoan.updateMany({
            where: { id: { in: ids }, reportId: null },
            data: { reportId, settledAt: new Date(), releasedReportId: null },
        });
        const settled = await tx.companyLoan.groupBy({
            by: ["kind"],
            where: { reportId },
            _sum: { amount: true },
        });
        const loans = settled.find((row) => row.kind === "TO_COMPANY")?._sum.amount ?? 0;
        const credits = settled.find((row) => row.kind === "FROM_COMPANY")?._sum.amount ?? 0;
        await tx.report.update({
            where: { id: reportId },
            data: { companyLoansDeduction: loans, companyCredits: credits },
        });
        return { loans, credits };
    });
};
exports.settleCompanyLoans = settleCompanyLoans;
// ---------------- Wallet side ----------------
class WalletCompanyLoansRepository {
    /** Partner companies the wallet may pay or receive from. */
    searchCompanies = async (user, walletID, filters) => {
        const wallet = await walletsRepository.getOwnWallet(user, walletID);
        await assertMainBranch(wallet.branchId);
        const { search, page, size } = filters;
        const where = {
            ...partnerWhere(wallet.companyId),
            ...(search && { name: { contains: search, mode: "insensitive" } }),
        };
        const [companies, count] = await Promise.all([
            db_1.prisma.company.findMany({
                where,
                select: { id: true, name: true },
                orderBy: { id: "asc" },
                skip: (page - 1) * size,
                take: size,
            }),
            db_1.prisma.company.count({ where }),
        ]);
        return {
            data: companies,
            page,
            pagesCount: Math.max(1, Math.ceil(count / size)),
        };
    };
    /** What the partner's next delivered report will deduct and add. */
    companyBalance = async (user, walletID, partnerID) => {
        const wallet = await walletsRepository.getOwnWallet(user, walletID);
        await assertMainBranch(wallet.branchId);
        return partnerBalance(wallet.companyId, partnerID);
    };
    /** سلفة للشركة / استلام من الشركة: the movement, the entry and the wallet balance, together. */
    create = async (user, walletID, data) => {
        try {
            return await db_1.prisma.$transaction(async (tx) => {
                const wallet = await walletsRepository.getOwnWallet(user, walletID, async (where) => tx.employeeWallet.findFirst({
                    where,
                    select: employeeWallets_responses_1.employeeWalletSelect,
                }));
                const mainRepository = wallet.branchId
                    ? await tx.repository.findFirst({
                        where: { branchId: wallet.branchId, mainRepository: true },
                        select: { id: true },
                    })
                    : null;
                if (!mainRepository)
                    throw new AppError_1.AppError(MAIN_BRANCH_ONLY, 403);
                const partner = await tx.company.findFirst({
                    where: { AND: [{ id: data.companyID }, partnerWhere(wallet.companyId)] },
                    select: { id: true, name: true },
                });
                if (!partner)
                    throw new AppError_1.AppError("الشركة غير موجودة", 404);
                const payOut = data.kind === "TO_COMPANY";
                if (payOut && wallet.total < data.amount) {
                    throw new AppError_1.AppError(`الرصيد المتاح (${formatAmount(wallet.total)}) لا يكفي للصرف (${formatAmount(data.amount)}). اطلب شحن المحفظة أولاً`, 400);
                }
                const note = data.note ?? "";
                const movement = await tx.transaction.create({
                    data: {
                        type: data.kind,
                        for: `${payOut ? "سلفة للشركة" : "استلام من الشركة"} ${partner.name}${note ? ` - ${note}` : ""}`,
                        paidAmount: data.amount,
                        totalPaidAmount: data.amount,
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
                const entry = await tx.companyLoan.create({
                    data: {
                        companyId: wallet.companyId,
                        partnerCompanyId: partner.id,
                        kind: data.kind,
                        amount: data.amount,
                        note,
                        transactionId: movement.id,
                        createdById: user.id,
                    },
                    select: companyLoanSelect,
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
                return { entry: reformCompanyLoan(entry), wallet: updated };
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        }
        catch (error) {
            return rethrowConflict(error);
        }
    };
    /** Cancels an entry no report counted yet, reversing the wallet balance. */
    cancel = async (user, walletID, entryID) => {
        try {
            return await db_1.prisma.$transaction(async (tx) => {
                const wallet = await walletsRepository.getOwnWallet(user, walletID, async (where) => tx.employeeWallet.findFirst({
                    where,
                    select: employeeWallets_responses_1.employeeWalletSelect,
                }));
                const entry = await tx.companyLoan.findFirst({
                    where: { id: entryID, ...walletCompanyLoanWhere(wallet.id) },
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
                const payOut = entry.kind === "TO_COMPANY";
                if (entry.reportId) {
                    throw new AppError_1.AppError(`لا يمكن الإلغاء: المبلغ حُسب في كشف الشركة رقم ${entry.reportId}، احذف الكشف أولاً`, 400);
                }
                if (!payOut && wallet.total < entry.amount) {
                    throw new AppError_1.AppError(`الرصيد المتاح (${formatAmount(wallet.total)}) لا يكفي لإرجاع المبلغ (${formatAmount(entry.amount)}) للشركة`, 400);
                }
                const cancelled = await tx.companyLoan.updateMany({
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
        const base = walletCompanyLoanWhere(wallet.id);
        const where = {
            ...base,
            kind,
            ...(status === "open" && { reportId: null }),
            ...(status === "settled" && { reportId: { not: null } }),
        };
        const [rows, count, open, main, anyEntry] = await Promise.all([
            db_1.prisma.companyLoan.findMany({
                where,
                orderBy: { id: "desc" },
                skip: (page - 1) * size,
                take: size,
                select: companyLoanSelect,
            }),
            db_1.prisma.companyLoan.count({ where }),
            openTotals(base),
            (0, walletBranchLoans_1.isMainBranch)(wallet.branchId),
            db_1.prisma.companyLoan.findFirst({ where: base, select: { id: true } }),
        ]);
        return {
            data: rows.map(reformCompanyLoan),
            count,
            page,
            pagesCount: Math.max(1, Math.ceil(count / size)),
            open,
            /** A main-branch wallet: the only wallets that may add entries. */
            main,
            /** The wallet has entries (any status), e.g. from before only main-branch wallets could. */
            hasEntries: Boolean(anyEntry),
        };
    };
    receiptPDF = async (user, walletID, entryID, personal) => {
        const wallet = await walletsRepository.walletFor(user, walletID, personal);
        const entry = await db_1.prisma.companyLoan.findFirst({
            where: { id: entryID, ...walletCompanyLoanWhere(wallet.id) },
            select: {
                ...companyLoanSelect,
                company: { select: { name: true, logo: true } },
            },
        });
        if (!entry)
            throw new AppError_1.AppError("العملية غير موجودة في هذه القاصة", 404);
        return renderCompanyLoanReceipt(entry, {
            id: wallet.id,
            employee: wallet.employee?.user.name ?? "-",
            branch: wallet.branch?.name ?? "-",
        });
    };
    // ---------------- Treasury (managers) ----------------
    /**
     * All payouts to / receipts from partner companies (wallets and treasury), for the treasury
     * page. Branch managers see those made from their branch (its treasury and wallets).
     */
    listForTreasury = async (user, filters) => {
        const scope = treasuryScope(user);
        const { page, size, status, kind, company_id } = filters;
        const filtersWhere = [
            scope,
            activeEntry,
            ...(company_id ? [{ partnerCompanyId: company_id }] : []),
            ...(kind ? [{ kind }] : []),
        ];
        const where = {
            AND: [
                ...filtersWhere,
                ...(status === "open" ? [{ reportId: null }] : []),
                ...(status === "settled" ? [{ reportId: { not: null } }] : []),
            ],
        };
        const [rows, count, open] = await Promise.all([
            db_1.prisma.companyLoan.findMany({
                where,
                orderBy: { id: "desc" },
                skip: (page - 1) * size,
                take: size,
                select: treasuryCompanyLoanSelect,
            }),
            db_1.prisma.companyLoan.count({ where }),
            openTotals({ AND: filtersWhere }),
        ]);
        return {
            data: rows.map(reformTreasuryCompanyLoan),
            count,
            page,
            pagesCount: Math.max(1, Math.ceil(count / size)),
            open,
        };
    };
    receiptForTreasury = async (user, entryID) => {
        const entry = await db_1.prisma.companyLoan.findFirst({
            where: { AND: [{ id: entryID }, activeEntry, treasuryScope(user)] },
            select: {
                ...treasuryCompanyLoanSelect,
                company: { select: { name: true, logo: true } },
            },
        });
        if (!entry)
            throw new AppError_1.AppError("العملية غير موجودة", 404);
        const wallet = entry.transaction.employeeWallet;
        return renderCompanyLoanReceipt(entry, wallet
            ? {
                id: wallet.id,
                employee: wallet.employee?.user.name ?? "-",
                branch: wallet.branch?.name ?? "-",
            }
            : null);
    };
    /** Partner companies the manager may pay or receive from through the treasury. */
    treasuryCompanies = async (user, search) => {
        treasuryScope(user);
        return db_1.prisma.company.findMany({
            where: {
                AND: [
                    partnerWhere(user.companyID),
                    search ? { name: { contains: search, mode: "insensitive" } } : {},
                ],
            },
            select: { id: true, name: true },
            orderBy: { id: "asc" },
            take: 100,
        });
    };
    /** Open totals of one partner, for the add form (treasury). */
    treasuryCompanyBalance = async (user, partnerID) => {
        const { companyId, branchId } = await treasurySide(user);
        await assertMainBranch(branchId);
        return partnerBalance(companyId, partnerID);
    };
    /**
     * سلفة للشركة / استلام من الشركة through the main branch's treasury (company managers, or the
     * main branch's manager): a treasury withdrawal / deposit and the entry, together. Counted in
     * the partner's next delivered report.
     */
    createForTreasury = async (user, data) => {
        const { companyId, branchId } = await treasurySide(user);
        await assertMainBranch(branchId);
        const partner = await db_1.prisma.company.findFirst({
            where: { AND: [{ id: data.companyID }, partnerWhere(companyId)] },
            select: { id: true, name: true },
        });
        if (!partner)
            throw new AppError_1.AppError("الشركة غير موجودة", 404);
        const payOut = data.kind === "TO_COMPANY";
        const note = data.note ?? "";
        const entry = await db_1.prisma.$transaction(async (tx) => {
            const movement = await tx.transaction.create({
                data: {
                    type: payOut ? "WITHDRAW" : "DEPOSIT",
                    for: `${payOut ? "سلفة للشركة" : "استلام من الشركة"} ${partner.name}${note ? ` - ${note}` : ""}`,
                    paidAmount: data.amount,
                    totalPaidAmount: data.amount,
                    companyId,
                    branchId,
                    createdById: user.id,
                    // The treasury, like branch entries paid from the treasury page.
                    forWallets: false,
                    approved: true,
                    approvedforMain: true,
                },
                select: { id: true },
            });
            return tx.companyLoan.create({
                data: {
                    companyId,
                    partnerCompanyId: partner.id,
                    kind: data.kind,
                    amount: data.amount,
                    note,
                    transactionId: movement.id,
                    createdById: user.id,
                },
                select: treasuryCompanyLoanSelect,
            });
        });
        return reformTreasuryCompanyLoan(entry);
    };
    /** Cancels a treasury entry no report counted yet; its treasury movement is deleted too. */
    cancelForTreasury = async (user, entryID) => {
        const entry = await db_1.prisma.companyLoan.findFirst({
            where: { AND: [{ id: entryID }, activeEntry, treasuryScope(user)] },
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
            throw new AppError_1.AppError(`لا يمكن الإلغاء: المبلغ حُسب في كشف الشركة رقم ${entry.reportId}، احذف الكشف أولاً`, 400);
        }
        await db_1.prisma.$transaction(async (tx) => {
            const cancelled = await tx.companyLoan.updateMany({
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
exports.WalletCompanyLoansRepository = WalletCompanyLoansRepository;
/** Open totals for a partner company, for the add form. */
const partnerBalance = async (companyId, partnerID) => {
    const partner = await db_1.prisma.company.findFirst({
        where: { AND: [{ id: partnerID }, partnerWhere(companyId)] },
        select: { id: true },
    });
    if (!partner)
        throw new AppError_1.AppError("الشركة غير موجودة", 404);
    const open = await openTotals({ companyId, partnerCompanyId: partner.id });
    return {
        // Deducted from its next delivered report.
        paidTotal: open.paid,
        // Added to its next delivered report.
        receivedTotal: open.received,
    };
};
/**
 * The treasury a manager's entries go through: the company's main treasury for company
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
    return { companyId, branchId };
};
const treasuryScope = (user) => {
    if (!user.companyID ||
        (user.role !== "COMPANY_MANAGER" && user.role !== "BRANCH_MANAGER")) {
        throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
    }
    if (user.role === "BRANCH_MANAGER") {
        if (!user.branchId)
            throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
        // Made from their branch: its treasury or its wallets.
        return { companyId: user.companyID, transaction: { branchId: user.branchId } };
    }
    return { companyId: user.companyID };
};
const treasuryCompanyLoanSelect = {
    ...companyLoanSelect,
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
const reformTreasuryCompanyLoan = (entry) => {
    const wallet = entry.transaction.employeeWallet;
    return {
        ...reformCompanyLoan(entry),
        wallet: wallet
            ? {
                id: wallet.id,
                employeeName: wallet.employee?.user.name ?? "",
                branch: wallet.branch,
            }
            : null,
    };
};
/** The A5 receipt of a payout to / receipt from a partner company. */
const renderCompanyLoanReceipt = async (entry, 
/** null: paid / received through the treasury. */
wallet) => {
    const payOut = entry.kind === "TO_COMPANY";
    const staticDir = node_path_1.default.resolve(__dirname, "../../static");
    const [template, font] = await Promise.all([
        promises_1.default.readFile(node_path_1.default.join(staticDir, "templates/clientLoanReceipt.hbs"), "utf8"),
        promises_1.default.readFile(node_path_1.default.join(staticDir, "fonts/Cairo-VariableFont_slntwght.ttf")),
    ]);
    const html = handlebars_1.default.compile(template, { strict: true })({
        font: font.toString("base64"),
        company: entry.company.name,
        companyLogo: entry.company.logo?.trim() || "",
        title: payOut ? "إيصال سلفة لشركة" : "إيصال استلام من شركة",
        receiptID: entry.id,
        date: dates.format(entry.createdAt),
        partyLabel: "الشركة",
        partyName: entry.partnerCompany.name,
        partyPhone: "",
        walletID: wallet?.id ?? 0,
        walletEmployee: wallet?.employee ?? "",
        source: "الخزنة",
        branch: wallet?.branch ?? "-",
        createdBy: entry.createdBy?.name ?? "-",
        note: entry.note,
        status: entry.reportId
            ? `حُسب في كشف الشركة رقم ${entry.reportId}`
            : payOut
                ? "يُخصم من كشف الواصل القادم للشركة"
                : "يُضاف إلى كشف الواصل القادم للشركة",
        amountLabel: payOut ? "المبلغ المصروف" : "المبلغ المستلم",
        amount: entry.amount.toLocaleString("en-GB"),
        partySignature: payOut ? "توقيع مستلم الشركة" : "توقيع مسلِّم الشركة",
        employeeSignature: payOut ? "توقيع الموظف (الصارف)" : "توقيع الموظف (المستلم)",
    });
    return (0, generatePDF_1.generatePDF)(html, undefined, {
        landscape: false,
        format: "A5",
        waitUntil: "load",
    });
};
//# sourceMappingURL=walletCompanyLoans.js.map