"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EmployeeWalletsRepository = void 0;
const client_1 = require("@prisma/client");
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const albarqCompany_1 = require("../../lib/albarqCompany");
const transactions_responses_1 = require("../transactions/transactions.responses");
const employeeWallets_responses_1 = require("./employeeWallets.responses");
const reportBalances_1 = require("./reportBalances");
const walletTransactionSelect = {
    ...transactions_responses_1.transactionSelect,
    employeeWalletId: true,
    approved: true,
    // false = a top-up/reset entry that also moved money in the treasury
    forWallets: true,
    // set = a report transferred to this wallet
    reportId: true,
    // set = a loan paid to / an amount received from a client through this wallet
    clientLoan: { select: { id: true, kind: true, reportId: true, deleted: true } },
    branchLoan: { select: { id: true, kind: true, reportId: true, deleted: true } },
    // A report paid out / received for another amount: due − actual.
    reportBalance: { select: { amount: true } },
    companyLoan: {
        select: {
            id: true,
            kind: true,
            reportId: true,
            deleted: true,
            partnerCompany: { select: { id: true, name: true } },
        },
    },
    branchId: true,
    targetBranchId: true,
    targetClientId: true,
    targetBranch: { select: { id: true, name: true } },
    targetClient: { select: { id: true, user: { select: { name: true } } } },
};
/** A wallet's report movement, with what the wallet page shows about the report. */
const walletReportMovementSelect = {
    id: true,
    type: true,
    paidAmount: true,
    approved: true,
    createdAt: true,
    updatedAt: true,
    createdBy: { select: { id: true, name: true } },
    // Set when it was paid out / received for another amount than its due.
    reportBalance: { select: { amount: true, reportId: true } },
    report: {
        select: {
            id: true,
            type: true,
            status: true,
            createdAt: true,
            clientReport: {
                select: {
                    secondaryType: true,
                    client: { select: { user: { select: { name: true } } } },
                    store: { select: { name: true } },
                },
            },
            branchReport: { select: { type: true, branch: { select: { name: true } } } },
            companyReport: { select: { company: { select: { name: true } } } },
            deliveryAgentReport: { select: { deliveryAgent: { select: { user: { select: { name: true } } } } } },
            employeeReport: { select: { employee: { select: { user: { select: { name: true } } } } } },
        },
    },
};
const reformReportMovement = (row) => {
    const report = row.report;
    const kind = (() => {
        switch (report?.type) {
            case "CLIENT":
                return { label: "كشف عميل", name: report.clientReport?.client.user.name, extra: report.clientReport?.store?.name };
            case "BRANCH":
                return {
                    // «received» is البريد الصادر in the report screens.
                    label: report.branchReport?.type === "received" ? "كشف فرع صادر" : "كشف فرع وارد",
                    name: report.branchReport?.branch.name,
                };
            case "COMPANY":
                return { label: "كشف شركة", name: report.companyReport?.company.name };
            case "DELIVERY_AGENT":
                return { label: "كشف مندوب", name: report.deliveryAgentReport?.deliveryAgent.user.name };
            case "EMPLOYEE":
                return { label: "كشف نسب موظف", name: report.employeeReport?.employee?.user.name };
            default:
                return { label: "كشف", name: undefined };
        }
    })();
    return {
        transactionId: row.id,
        reportId: report?.id ?? null,
        reportType: report?.type ?? null,
        reportLabel: kind.label,
        entityName: kind.name ?? "-",
        store: "extra" in kind ? (kind.extra ?? null) : null,
        direction: row.type === "WITHDRAW" ? "PAY_OUT" : "RECEIVE",
        amount: row.paidAmount,
        /** What was actually paid out / received (settled only). */
        settledAmount: row.approved ? row.paidAmount - (row.reportBalance?.amount ?? 0) : null,
        /** Carried to the party's next report (negative: deducted from it); 0 when paid in full. */
        carried: row.reportBalance?.amount ?? 0,
        /** The next report that counted the carried balance. */
        carriedToReportId: row.reportBalance?.reportId ?? null,
        settled: row.approved,
        settledAt: row.approved ? row.updatedAt : null,
        createdAt: row.createdAt,
        createdBy: row.createdBy,
    };
};
class EmployeeWalletsRepository {
    scope(user, branchID) {
        if (!user.companyID ||
            ![client_1.EmployeeRole.COMPANY_MANAGER, client_1.EmployeeRole.BRANCH_MANAGER].some((role) => role === user.role) ||
            // Without showTreatury a company manager can't manage wallets, at Albarq only.
            (user.role === "COMPANY_MANAGER" &&
                !user.showTreatury &&
                (0, albarqCompany_1.isAlbarqCompany)(user.companyID))) {
            throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
        }
        if (user.role === client_1.EmployeeRole.BRANCH_MANAGER) {
            if (!user.branchId ||
                (branchID !== undefined && branchID !== user.branchId)) {
                throw new AppError_1.AppError("ليس مصرح لك بإدارة محافظ هذا الفرع", 403);
            }
            return { companyId: user.companyID, branchId: user.branchId };
        }
        return { companyId: user.companyID, branchId: branchID };
    }
    ownScope(user) {
        if (!user.companyID ||
            !Number.isInteger(user.id) ||
            user.id <= 0 ||
            ["ADMIN", "ADMIN_ASSISTANT", "CLIENT"].includes(user.role)) {
            throw new AppError_1.AppError("ليس مصرح لك بعرض هذه القاصة", 403);
        }
        return {
            companyId: user.companyID,
            employeeId: user.id,
            employee: { is: { id: user.id, companyId: user.companyID, deleted: false } },
        };
    }
    getOwnWallets = async (user) => db_1.prisma.employeeWallet.findMany({
        where: this.ownScope(user),
        select: employeeWallets_responses_1.employeeWalletSelect,
        orderBy: { id: "desc" },
    });
    getOwnWallet = async (user, walletID, findWallet = async (where) => db_1.prisma.employeeWallet.findFirst({ where, select: employeeWallets_responses_1.employeeWalletSelect })) => {
        const wallet = await findWallet({ id: walletID, ...this.ownScope(user) });
        if (!wallet)
            throw new AppError_1.AppError("القاصة غير موجودة أو غير مرتبطة بحسابك", 404);
        return wallet;
    };
    getOwnWalletFilters = async (user, walletID) => {
        const wallet = await this.getOwnWallet(user, walletID);
        const where = this.transactionWhere(wallet, {});
        const [branchRows, clientRows] = await Promise.all([
            db_1.prisma.transaction.findMany({
                where: { ...where, targetBranchId: { not: null } },
                distinct: ["targetBranchId"],
                select: { targetBranch: { select: { id: true, name: true } } },
            }),
            db_1.prisma.transaction.findMany({
                where: { ...where, targetClientId: { not: null } },
                distinct: ["targetClientId"],
                select: {
                    targetClient: { select: { id: true, user: { select: { name: true } } } },
                },
            }),
        ]);
        return {
            branches: branchRows.flatMap((row) => row.targetBranch ? [row.targetBranch] : []),
            clients: clientRows.flatMap((row) => row.targetClient
                ? [{ id: row.targetClient.id, name: row.targetClient.user.name }]
                : []),
        };
    };
    getOwnWalletTargets = async (user, walletID, filters) => {
        const wallet = await this.getOwnWallet(user, walletID);
        const { kind, search, page, size } = filters;
        if (kind === "branch") {
            const where = {
                companyId: wallet.companyId,
                name: search ? { contains: search, mode: "insensitive" } : undefined,
            };
            const [data, count] = await Promise.all([
                db_1.prisma.branch.findMany({
                    where,
                    select: { id: true, name: true },
                    orderBy: { id: "asc" },
                    skip: (page - 1) * size,
                    take: size,
                }),
                db_1.prisma.branch.count({ where }),
            ]);
            return { data, page, pagesCount: Math.ceil(count / size) };
        }
        const where = {
            companyId: wallet.companyId,
            deleted: false,
            user: search
                ? { name: { contains: search, mode: "insensitive" } }
                : undefined,
        };
        const [clients, count] = await Promise.all([
            db_1.prisma.client.findMany({
                where,
                select: { id: true, user: { select: { name: true } } },
                orderBy: { id: "asc" },
                skip: (page - 1) * size,
                take: size,
            }),
            db_1.prisma.client.count({ where }),
        ]);
        return {
            data: clients.map((client) => ({ id: client.id, name: client.user.name })),
            page,
            pagesCount: Math.ceil(count / size),
        };
    };
    createOwnTransaction = async (user, walletID, data) => {
        try {
            return await db_1.prisma.$transaction(async (tx) => {
                const wallet = await this.getOwnWallet(user, walletID, async (where) => tx.employeeWallet.findFirst({
                    where,
                    select: employeeWallets_responses_1.employeeWalletSelect,
                }));
                if (data.targetBranchId) {
                    const branch = await tx.branch.findFirst({
                        where: { id: data.targetBranchId, companyId: wallet.companyId },
                        select: { id: true },
                    });
                    if (!branch)
                        throw new AppError_1.AppError("الفرع المستهدف غير موجود في هذه الشركة", 400);
                }
                if (data.targetClientId) {
                    const client = await tx.client.findFirst({
                        where: {
                            id: data.targetClientId,
                            companyId: wallet.companyId,
                            deleted: false,
                        },
                        select: { id: true },
                    });
                    if (!client)
                        throw new AppError_1.AppError("العميل المستهدف غير موجود في هذه الشركة", 400);
                }
                // إيداع / سحب change the available balance at once (سحب also counts as spent).
                // approved marks an entry whose amount is in the balances.
                const deposit = data.type === "DEPOSIT";
                const withdraw = data.type === "WITHDRAW";
                if (withdraw && wallet.total < data.paidAmount) {
                    throw new AppError_1.AppError(`الرصيد المتاح (${wallet.total.toLocaleString("en-US")}) لا يكفي للسحب (${data.paidAmount.toLocaleString("en-US")}). اطلب شحن المحفظة أولاً`, 400);
                }
                const created = await tx.transaction.create({
                    data: {
                        type: data.type,
                        for: data.for,
                        paidAmount: data.paidAmount,
                        targetBranchId: data.targetBranchId,
                        targetClientId: data.targetClientId,
                        employeeWalletId: wallet.id,
                        companyId: wallet.companyId,
                        branchId: wallet.branchId,
                        employeeId: user.id,
                        createdById: user.id,
                        forWallets: true,
                        approved: deposit || withdraw,
                        approvedforMain: false,
                    },
                    select: walletTransactionSelect,
                });
                if (deposit || withdraw) {
                    await tx.employeeWallet.update({
                        where: { id: wallet.id },
                        data: deposit
                            ? { total: { increment: data.paidAmount } }
                            : {
                                total: { decrement: data.paidAmount },
                                paid: { increment: data.paidAmount },
                            },
                    });
                }
                return created;
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        }
        catch (error) {
            if (error instanceof client_1.Prisma.PrismaClientKnownRequestError &&
                error.code === "P2034") {
                throw new AppError_1.AppError("تم تغيير بيانات المحفظة، يرجى التحديث والمحاولة مرة أخرى", 409);
            }
            throw error;
        }
    };
    /**
     * The owner cancels a إيداع / سحب entry, reversing it on the balance. Entries recorded
     * before they changed the balance (approved false) are just removed.
     */
    cancelOwnTransaction = async (user, walletID, transactionID) => {
        try {
            return await db_1.prisma.$transaction(async (tx) => {
                const wallet = await this.getOwnWallet(user, walletID, async (where) => tx.employeeWallet.findFirst({ where, select: employeeWallets_responses_1.employeeWalletSelect }));
                const entry = await tx.transaction.findFirst({
                    where: {
                        id: transactionID,
                        employeeWalletId: wallet.id,
                        forWallets: true,
                        deleted: false,
                        reportId: null,
                        clientLoan: { is: null },
                        branchLoan: { is: null },
                        companyLoan: { is: null },
                        type: { in: ["DEPOSIT", "WITHDRAW"] },
                    },
                    select: { id: true, type: true, paidAmount: true, approved: true },
                });
                if (!entry) {
                    throw new AppError_1.AppError("الحركة غير موجودة، أو تُلغى من تبويبها (الكشوفات أو العملاء أو الفروع أو الشركات)", 404);
                }
                const deposit = entry.type === "DEPOSIT";
                if (entry.approved && deposit && wallet.total < entry.paidAmount) {
                    throw new AppError_1.AppError(`الرصيد المتاح (${wallet.total.toLocaleString("en-US")}) لا يكفي لإلغاء الإيداع (${entry.paidAmount.toLocaleString("en-US")})`, 400);
                }
                const removed = await tx.transaction.updateMany({
                    where: { id: entry.id, deleted: false },
                    data: { deleted: true },
                });
                if (removed.count !== 1)
                    throw new AppError_1.AppError("تم تغيير الحركة، يرجى التحديث", 409);
                const updated = entry.approved
                    ? await tx.employeeWallet.update({
                        where: { id: wallet.id },
                        data: deposit
                            ? { total: { decrement: entry.paidAmount } }
                            : {
                                total: { increment: entry.paidAmount },
                                paid: Math.max(0, wallet.paid - entry.paidAmount),
                            },
                        select: employeeWallets_responses_1.employeeWalletSelect,
                    })
                    : wallet;
                return { wallet: updated };
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        }
        catch (error) {
            this.rethrowConflict(error);
        }
    };
    /** Two managers changing the same wallet at once: one of them gets a clear retry message. */
    rethrowConflict(error) {
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError &&
            error.code === "P2034") {
            throw new AppError_1.AppError("تم تغيير بيانات المحفظة، يرجى التحديث والمحاولة مرة أخرى", 409);
        }
        throw error;
    }
    treasuryEntryText(action, wallet, note) {
        const who = wallet.employee?.user.name ?? "بدون موظف";
        return `${action} ${who} (قاصة #${wallet.id})${note ? ` - ${note}` : ""}`;
    }
    /**
     * Top up: the amount leaves the wallet's branch treasury (WITHDRAW) and is added
     * to the wallet's available balance, in one transaction.
     */
    topUpWallet = async (user, walletID, data) => {
        try {
            return await db_1.prisma.$transaction(async (tx) => {
                const wallet = await tx.employeeWallet.findFirst({
                    where: { id: walletID, ...this.scope(user) },
                    select: employeeWallets_responses_1.employeeWalletSelect,
                });
                if (!wallet)
                    throw new AppError_1.AppError("محفظة الموظف غير موجودة", 404);
                this.scope(user, wallet.branchId);
                const treasuryEntry = await tx.transaction.create({
                    data: {
                        type: "WITHDRAW",
                        for: this.treasuryEntryText("شحن محفظة", wallet, data.note),
                        paidAmount: data.amount,
                        companyId: wallet.companyId,
                        branchId: wallet.branchId,
                        employeeId: wallet.employeeId,
                        employeeWalletId: wallet.id,
                        createdById: user.id,
                        // A treasury movement, approved through the treasury like any other entry.
                        forWallets: false,
                        approved: false,
                        approvedforMain: false,
                    },
                    select: { id: true },
                });
                const updated = await tx.employeeWallet.update({
                    where: { id: wallet.id },
                    data: { total: { increment: data.amount } },
                    select: employeeWallets_responses_1.employeeWalletSelect,
                });
                return { wallet: updated, treasuryTransactionId: treasuryEntry.id };
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        }
        catch (error) {
            this.rethrowConflict(error);
        }
    };
    /**
     * Reset: the available balance goes back to the wallet's branch treasury (DEPOSIT),
     * and the available and spent balances start again from zero, in one transaction.
     */
    resetWallet = async (user, walletID, data) => {
        try {
            return await db_1.prisma.$transaction(async (tx) => {
                const wallet = await tx.employeeWallet.findFirst({
                    where: { id: walletID, ...this.scope(user) },
                    select: employeeWallets_responses_1.employeeWalletSelect,
                });
                if (!wallet)
                    throw new AppError_1.AppError("محفظة الموظف غير موجودة", 404);
                this.scope(user, wallet.branchId);
                if (wallet.total === 0 && wallet.paid === 0) {
                    throw new AppError_1.AppError("المحفظة مصفّرة بالفعل", 400);
                }
                let treasuryTransactionId = null;
                if (wallet.total > 0) {
                    const treasuryEntry = await tx.transaction.create({
                        data: {
                            type: "DEPOSIT",
                            for: this.treasuryEntryText("تصفير محفظة", wallet, data.note),
                            paidAmount: wallet.total,
                            companyId: wallet.companyId,
                            branchId: wallet.branchId,
                            employeeId: wallet.employeeId,
                            employeeWalletId: wallet.id,
                            createdById: user.id,
                            forWallets: false,
                            approved: false,
                            approvedforMain: false,
                        },
                        select: { id: true },
                    });
                    treasuryTransactionId = treasuryEntry.id;
                }
                const updated = await tx.employeeWallet.update({
                    where: { id: wallet.id },
                    data: { total: 0, paid: 0 },
                    select: employeeWallets_responses_1.employeeWalletSelect,
                });
                return {
                    wallet: updated,
                    movedToTreasury: Math.max(wallet.total, 0),
                    treasuryTransactionId,
                };
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        }
        catch (error) {
            this.rethrowConflict(error);
        }
    };
    async validateAssignment(companyId, branchId, employeeId) {
        const branch = await db_1.prisma.branch.findFirst({
            where: { id: branchId, companyId },
            select: { id: true },
        });
        if (!branch)
            throw new AppError_1.AppError("الفرع غير موجود في هذه الشركة", 400);
        if (employeeId !== undefined && employeeId !== null) {
            const employee = await db_1.prisma.employee.findFirst({
                where: { id: employeeId, companyId, branchId, deleted: false },
                select: { id: true },
            });
            if (!employee)
                throw new AppError_1.AppError("الموظف غير موجود في هذا الفرع", 400);
        }
    }
    createWallet = async (user, data) => {
        const branchId = user.branchId;
        const scope = this.scope(user, branchId);
        if (!branchId)
            throw new AppError_1.AppError("يجب تحديد الفرع", 400);
        await this.validateAssignment(scope.companyId, branchId, data.employeeID);
        return db_1.prisma.employeeWallet.create({
            data: {
                companyId: scope.companyId,
                branchId,
                employeeId: data.employeeID,
                createdById: user.id,
            },
            select: employeeWallets_responses_1.employeeWalletSelect,
        });
    };
    getWallets = async (user, filters) => {
        const { page, size, branch_id, employee_id } = filters;
        const where = {
            ...this.scope(user, branch_id),
            employeeId: employee_id,
        };
        const [data, count] = await Promise.all([
            db_1.prisma.employeeWallet.findMany({
                where,
                select: employeeWallets_responses_1.employeeWalletSelect,
                orderBy: { id: "desc" },
                skip: (page - 1) * size,
                take: size,
            }),
            db_1.prisma.employeeWallet.count({ where }),
        ]);
        return { data, count, page, pagesCount: Math.ceil(count / size) };
    };
    getWallet = async (user, walletID) => {
        const wallet = await db_1.prisma.employeeWallet.findFirst({
            where: { id: walletID, ...this.scope(user) },
            select: employeeWallets_responses_1.employeeWalletSelect,
        });
        if (!wallet)
            throw new AppError_1.AppError("محفظة الموظف غير موجودة", 404);
        return wallet;
    };
    updateWallet = async (user, walletID, data) => {
        const wallet = await this.getWallet(user, walletID);
        const branchId = wallet.branchId;
        const employeeId = data.employeeID === undefined ? wallet.employeeId : data.employeeID;
        const scope = this.scope(user, branchId);
        const reassigning = branchId !== wallet.branchId || employeeId !== wallet.employeeId;
        if (reassigning) {
            if (wallet._count.transactions > 0) {
                throw new AppError_1.AppError("لا يمكن تغيير فرع أو موظف محفظة مرتبطة بحركات مالية", 409);
            }
            await this.validateAssignment(scope.companyId, branchId, employeeId);
        }
        try {
            return await db_1.prisma.employeeWallet.update({
                where: {
                    id: walletID,
                    ...this.scope(user),
                    updatedAt: wallet.updatedAt,
                    ...(reassigning && { transactions: { none: {} } }),
                },
                data: {
                    branchId,
                    employeeId,
                },
                select: employeeWallets_responses_1.employeeWalletSelect,
            });
        }
        catch (error) {
            if (error instanceof client_1.Prisma.PrismaClientKnownRequestError &&
                error.code === "P2025") {
                throw new AppError_1.AppError("تم تغيير المحفظة، يرجى تحديث البيانات والمحاولة مرة أخرى", 409);
            }
            throw error;
        }
    };
    deleteWallet = async (user, walletID) => {
        const wallet = await this.getWallet(user, walletID);
        if (wallet._count.transactions > 0) {
            throw new AppError_1.AppError("لا يمكن حذف محفظة مرتبطة بحركات مالية", 409);
        }
        try {
            await db_1.prisma.employeeWallet.delete({
                where: {
                    id: walletID,
                    ...this.scope(user),
                    updatedAt: wallet.updatedAt,
                    transactions: { none: {} },
                },
            });
        }
        catch (error) {
            if (error instanceof client_1.Prisma.PrismaClientKnownRequestError &&
                ["P2003", "P2025"].includes(error.code)) {
                throw new AppError_1.AppError("تعذر حذف المحفظة بعد تغييرها أو ربطها بحركات مالية", 409);
            }
            throw error;
        }
    };
    transactionWhere(wallet, filters) {
        const { type, approved, start_date, end_date, target_branch_id, target_client_id, } = filters;
        // Calendar dates follow Baghdad time; include the entire selected end day.
        const from = start_date
            ? new Date(`${start_date}T00:00:00+03:00`)
            : undefined;
        const until = end_date ? new Date(`${end_date}T00:00:00+03:00`) : undefined;
        if (until)
            until.setUTCDate(until.getUTCDate() + 1);
        return {
            employeeWalletId: wallet.id,
            companyId: wallet.companyId,
            branchId: wallet.branchId,
            deleted: false,
            type,
            approved,
            targetBranchId: target_branch_id,
            targetClientId: target_client_id,
            createdAt: from || until ? { gte: from, lt: until } : undefined,
        };
    }
    getTransactionsExport = async (user, walletID, filters, personal = false) => {
        const wallet = personal
            ? await this.getOwnWallet(user, walletID)
            : await this.getWallet(user, walletID);
        const transactions = await db_1.prisma.transaction.findMany({
            where: this.transactionWhere(wallet, filters),
            select: walletTransactionSelect,
            orderBy: { id: "desc" },
        });
        return { wallet, transactions };
    };
    getTransactions = async (user, walletID, filters, personal = false) => {
        const wallet = personal
            ? await this.getOwnWallet(user, walletID)
            : await this.getWallet(user, walletID);
        const { page, size } = filters;
        const where = this.transactionWhere(wallet, filters);
        const [data, count] = await Promise.all([
            db_1.prisma.transaction.findMany({
                where,
                select: walletTransactionSelect,
                orderBy: { id: "desc" },
                skip: (page - 1) * size,
                take: size,
            }),
            db_1.prisma.transaction.count({ where }),
        ]);
        return { data, count, page, pagesCount: Math.ceil(count / size) };
    };
    // ---------------- Reports transferred to a wallet ----------------
    /** The wallet: its owner's (personal) or, for managers, one in their scope. */
    walletFor = async (user, walletID, personal) => personal ? this.getOwnWallet(user, walletID) : this.getWallet(user, walletID);
    reportMovementWhere = (walletID, status) => ({
        employeeWalletId: walletID,
        forWallets: true,
        reportId: { not: null },
        deleted: false,
        report: { is: { deleted: false } },
        ...(status === "pending" ? { approved: false } : status === "settled" ? { approved: true } : {}),
    });
    listReportMovements = async (user, walletID, filters, personal) => {
        const wallet = await this.walletFor(user, walletID, personal);
        const { page, size, status } = filters;
        const where = this.reportMovementWhere(wallet.id, status);
        const [rows, count, pendingTotals] = await Promise.all([
            db_1.prisma.transaction.findMany({
                where,
                orderBy: { id: "desc" },
                skip: (page - 1) * size,
                take: size,
                select: walletReportMovementSelect,
            }),
            db_1.prisma.transaction.count({ where }),
            db_1.prisma.transaction.groupBy({
                by: ["type"],
                where: this.reportMovementWhere(wallet.id, "pending"),
                _sum: { paidAmount: true },
                _count: { id: true },
            }),
        ]);
        return {
            data: rows.map(reformReportMovement),
            count,
            page,
            pagesCount: Math.ceil(count / size),
            pending: {
                toPayOut: pendingTotals.find((row) => row.type === "WITHDRAW")?._sum.paidAmount ?? 0,
                toReceive: pendingTotals.find((row) => row.type === "DEPOSIT")?._sum.paidAmount ?? 0,
                count: pendingTotals.reduce((sum, row) => sum + row._count.id, 0),
            },
        };
    };
    /**
     * The wallet's owner pays out (صرف) or receives (استلام) a report transferred to it.
     * Pay out: pending and available go down, spent goes up. Receive: pending down, available up.
     * `settledAmount` is what was actually paid / received (the report's due when not given); the
     * difference is carried to the party's next report of the same kind (ReportBalance).
     */
    settleReportMovement = async (user, walletID, transactionID, settledAmount) => {
        try {
            return await db_1.prisma.$transaction(async (tx) => {
                const wallet = await this.getOwnWallet(user, walletID, async (where) => tx.employeeWallet.findFirst({ where, select: employeeWallets_responses_1.employeeWalletSelect }));
                const movement = await tx.transaction.findFirst({
                    where: { id: transactionID, ...this.reportMovementWhere(wallet.id, "all") },
                    select: { id: true, type: true, paidAmount: true, approved: true, reportId: true },
                });
                if (!movement?.reportId)
                    throw new AppError_1.AppError("الكشف غير موجود في هذه القاصة", 404);
                if (movement.approved)
                    throw new AppError_1.AppError("تم صرف/استلام هذا الكشف بالفعل", 400);
                // The report's due stays on the movement; the wallet moves what was actually paid.
                const due = movement.paidAmount;
                const amount = settledAmount ?? due;
                const carried = due - amount;
                const payOut = movement.type === "WITHDRAW";
                if (payOut && wallet.total < amount) {
                    throw new AppError_1.AppError(`الرصيد المتاح (${wallet.total.toLocaleString("en-US")}) لا يكفي لصرف ${amount.toLocaleString("en-US")}. اطلب شحن المحفظة أولاً`, 400);
                }
                const party = carried !== 0
                    ? (0, reportBalances_1.partyFromReport)(await tx.report.findUnique({
                        where: { id: movement.reportId },
                        select: reportBalances_1.reportPartySelect,
                    }))
                    : null;
                if (carried !== 0 && !party) {
                    throw new AppError_1.AppError("هذا الكشف يُصرف أو يُستلم بمبلغه كاملاً فقط", 400);
                }
                // Only one settlement, even if the button is pressed twice.
                const done = await tx.transaction.updateMany({
                    where: { id: movement.id, approved: false, deleted: false },
                    data: { approved: true },
                });
                if (done.count !== 1)
                    throw new AppError_1.AppError("تم تغيير الكشف، يرجى التحديث", 409);
                // The whole due leaves «قيد التجهيز»; the balance moves by what was actually paid.
                const updated = await tx.employeeWallet.update({
                    where: { id: wallet.id },
                    data: payOut
                        ? { pending: { decrement: due }, total: { decrement: amount }, paid: { increment: amount } }
                        : { pending: { decrement: due }, total: { increment: amount } },
                    select: employeeWallets_responses_1.employeeWalletSelect,
                });
                await tx.report.update({ where: { id: movement.reportId }, data: { status: "PAID" } });
                if (carried !== 0 && party) {
                    await tx.reportBalance.create({
                        data: {
                            ...party,
                            companyId: wallet.companyId,
                            amount: carried,
                            sourceReportId: movement.reportId,
                            sourceTransactionId: movement.id,
                            createdById: user.id,
                        },
                    });
                }
                return {
                    wallet: updated,
                    transactionId: movement.id,
                    reportId: movement.reportId,
                    settledAmount: amount,
                    /** Carried to the party's next report (negative: deducted from it). */
                    carried,
                };
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        }
        catch (error) {
            this.rethrowConflict(error);
        }
    };
    /** A report transferred to the wallet, with what the receipt needs about its settlement. */
    getReportMovement = async (user, walletID, transactionID, personal) => {
        const wallet = await this.walletFor(user, walletID, personal);
        const movement = await db_1.prisma.transaction.findFirst({
            where: { id: transactionID, ...this.reportMovementWhere(wallet.id, "all") },
            select: {
                id: true,
                type: true,
                approved: true,
                reportId: true,
                updatedAt: true,
                paidAmount: true,
                reportBalance: { select: { amount: true } },
            },
        });
        if (!movement?.reportId)
            throw new AppError_1.AppError("الكشف غير موجود في هذه القاصة", 404);
        // The receipt confirms the payout/receipt, so it exists only after settlement.
        if (!movement.approved) {
            throw new AppError_1.AppError("يمكن طباعة الإيصال بعد صرف أو استلام الكشف فقط", 400);
        }
        return {
            reportId: movement.reportId,
            settlement: {
                walletID: wallet.id,
                employee: wallet.employee?.user.name ?? "-",
                direction: movement.type === "WITHDRAW" ? "PAY_OUT" : "RECEIVE",
                settledAt: movement.approved ? movement.updatedAt : null,
                settledAmount: movement.paidAmount - (movement.reportBalance?.amount ?? 0),
                carried: movement.reportBalance?.amount ?? 0,
            },
        };
    };
}
exports.EmployeeWalletsRepository = EmployeeWalletsRepository;
//# sourceMappingURL=employeeWallets.repository.js.map