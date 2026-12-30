"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ReportsRepository = void 0;
const client_1 = require("@prisma/client");
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const reports_responses_1 = require("./reports.responses");
const recomputeReportFlags_1 = require("../orders/helpers/recomputeReportFlags");
const reportReceiptScope_1 = require("./helpers/reportReceiptScope");
/** A report's money movement when it was transferred to an employee wallet (القاصة). */
const findWalletMovement = async (reportID) => {
    const movement = await db_1.prisma.transaction.findUnique({
        where: { reportId: reportID },
        select: { id: true, employeeWalletId: true, forWallets: true, approved: true, deleted: true, paidAmount: true },
    });
    return movement?.forWallets && movement.employeeWalletId
        ? { ...movement, employeeWalletId: movement.employeeWalletId }
        : null;
};
const assertNotSettledInWallet = (movement) => {
    if (movement?.approved) {
        throw new AppError_1.AppError("تم صرف/استلام هذا الكشف من قاصة الموظف، لذلك لا يمكن حذفه", 400);
    }
};
class ReportsRepository {
    async createReport(data) {
        const orders = {
            connect: data.reportData.ordersIDs.map((orderID) => {
                return {
                    id: orderID,
                };
            }),
        };
        const report = {
            create: {
                type: data.reportData.type,
                createdBy: {
                    connect: {
                        id: data.loggedInUser.id,
                    },
                },
                company: {
                    connect: {
                        // TODO: Is it always number ?
                        id: data.loggedInUser.companyID,
                    },
                },
                baghdadOrdersCount: data.reportMetaData.baghdadOrdersCount,
                governoratesOrdersCount: data.reportMetaData.governoratesOrdersCount,
                totalCost: data.reportMetaData.totalCost,
                paidAmount: data.reportMetaData.paidAmount,
                deliveryCost: data.reportMetaData.deliveryCost,
                clientNet: data.reportMetaData.clientNet,
                deliveryAgentNet: data.reportMetaData.deliveryAgentNet,
                companyNet: data.reportMetaData.companyNet,
                branchNet: data.reportMetaData.branchNet,
                activeProfit: true,
            },
        };
        if (data.reportData.type === client_1.ReportType.CLIENT) {
            const reportData = data.reportData;
            const ordersIDs = [...new Set(reportData.ordersIDs)];
            const companyId = data.loggedInUser.companyID;
            // Matches both ReportCreateSchema and ClientReport's database default.
            const secondaryType = reportData.secondaryType ?? "DELIVERED";
            if (ordersIDs.length === 0) {
                throw new AppError_1.AppError("لا يوجد طلبات لعمل الكشف", 400);
            }
            if (typeof companyId !== "number" ||
                !Number.isSafeInteger(companyId) ||
                companyId < 1) {
                throw new AppError_1.AppError("لم يتم تحديد الشركة", 400);
            }
            return db_1.prisma.$transaction(async (tx) => {
                // All CLIENT-report creation paths must acquire these locks first.
                // Fixed ordering reduces deadlocks when batches overlap.
                // text[] matches the Order ID cast already used by recomputeReportFlags.
                const lockedOrders = await tx.$queryRaw(client_1.Prisma.sql `
        SELECT o."id"
        FROM "Order" o
        WHERE o."id" = ANY(${ordersIDs}::text[])
        ORDER BY o."id"
        FOR UPDATE OF o
      `);
                if (lockedOrders.length !== ordersIDs.length) {
                    throw new AppError_1.AppError("بعض الطلبات غير موجودة أو لا تتبع الشركة", 400);
                }
                // Read again AFTER acquiring locks. Do not reuse the service's old orders.
                const existingReport = await tx.clientReport.findFirst({
                    where: {
                        secondaryType,
                        orders: { some: { id: { in: ordersIDs } } },
                        report: {
                            deleted: false,
                        },
                    },
                    select: {
                        id: true,
                        orders: {
                            where: { id: { in: ordersIDs } },
                            select: { receiptNumber: true },
                            take: 1,
                        },
                    },
                });
                if (existingReport) {
                    const receipt = existingReport.orders[0]?.receiptNumber ?? "";
                    const label = secondaryType === "RETURNED" ? "راجع" : "واصل";
                    throw new AppError_1.AppError(`الطلب ${receipt} يوجد في كشف عملاء ${label} آخر رقمه ${existingReport.id}`, 409);
                }
                const createdReport = await tx.clientReport.create({
                    data: {
                        secondaryType,
                        client: { connect: { id: reportData.clientID } },
                        store: { connect: { id: reportData.storeID } },
                        repository: reportData.repositoryID
                            ? { connect: { id: reportData.repositoryID } }
                            : undefined,
                        orders: { connect: ordersIDs.map((id) => ({ id })) },
                        baghdadDeliveryCost: reportData.baghdadDeliveryCost,
                        governoratesDeliveryCost: reportData.governoratesDeliveryCost,
                        agent: reportData.receivingAgentId
                            ? {
                                connect: { id: reportData.receivingAgentId },
                            }
                            : undefined,
                        report,
                    },
                });
                await (0, recomputeReportFlags_1.recomputeReportFlags)(client_1.Prisma.sql `o."id" = ANY(${ordersIDs}::text[])`, tx);
                return createdReport;
            }, {
                // The query after waiting for a row lock must see the latest commit.
                isolationLevel: client_1.Prisma.TransactionIsolationLevel.ReadCommitted,
                timeout: 30000,
            });
        }
        // ---------- REPOSITORY (no flags) ----------
        if (data.reportData.type === client_1.ReportType.REPOSITORY) {
            const createdReport = await db_1.prisma.repositoryReport.create({
                data: {
                    secondaryType: data.reportData.secondaryType,
                    targetRepositoryId: data.reportData.targetRepositoryId,
                    targetRepositoryName: data.reportData.repositoryName,
                    repository: {
                        connect: {
                            id: data.reportData.repositoryID,
                        },
                    },
                    orders: orders,
                    report: report,
                },
            });
            return createdReport;
        }
        // ---------- BRANCH (has flags) ----------
        if (data.reportData.type === client_1.ReportType.BRANCH) {
            const reportData = data.reportData;
            const ordersIDs = data.reportData.ordersIDs;
            const branchReportType = data.type;
            return db_1.prisma.$transaction(async (tx) => {
                const createdReport = await tx.branchReport.create({
                    data: {
                        branch: {
                            connect: {
                                id: reportData.branchID,
                            },
                        },
                        orders: orders,
                        baghdadDeliveryCost: reportData.baghdadDeliveryCost,
                        governoratesDeliveryCost: reportData.governoratesDeliveryCost,
                        report: report,
                        forChildBranches: reportData.forChilds,
                        type: branchReportType,
                    },
                });
                await (0, recomputeReportFlags_1.recomputeReportFlags)(client_1.Prisma.sql `o."id" = ANY(${ordersIDs}::text[])`, tx);
                return createdReport;
            }, { timeout: 30000 });
        }
        // ---------- DELIVERY_AGENT (no flags) ----------
        if (data.reportData.type === client_1.ReportType.DELIVERY_AGENT) {
            const createdReport = await db_1.prisma.deliveryAgentReport.create({
                data: {
                    deliveryAgent: {
                        connect: {
                            id: data.reportData.deliveryAgentID,
                        },
                    },
                    orders: orders,
                    deliveryAgentDeliveryCost: data.reportData.deliveryAgentDeliveryCost,
                    report: report,
                },
            });
            return createdReport;
        }
        // ---------- GOVERNORATE (no flags) ----------
        if (data.reportData.type === client_1.ReportType.GOVERNORATE) {
            const createdReport = await db_1.prisma.governorateReport.create({
                data: {
                    governorate: data.reportData.governorate,
                    orders: orders,
                    baghdadDeliveryCost: data.reportData.baghdadDeliveryCost,
                    governoratesDeliveryCost: data.reportData.governoratesDeliveryCost,
                    report: report,
                },
            });
            return createdReport;
        }
        // ---------- COMPANY (no flags) ----------
        if (data.reportData.type === client_1.ReportType.COMPANY) {
            const createdReport = await db_1.prisma.companyReport.create({
                data: {
                    secondaryType: data.reportData.secondaryType,
                    company: {
                        connect: {
                            id: data.reportData.companyID,
                        },
                    },
                    repository: data.reportData.repositoryID
                        ? {
                            connect: {
                                id: data.reportData.repositoryID,
                            },
                        }
                        : undefined,
                    orders: orders,
                    baghdadDeliveryCost: data.reportData.baghdadDeliveryCost,
                    governoratesDeliveryCost: data.reportData.governoratesDeliveryCost,
                    report: report,
                },
            });
            return createdReport;
        }
        throw new AppError_1.AppError("Invalid report type", 400);
    }
    async getReceivingAgentReportsPaginated(data) {
        const user = data.loggedInUser;
        if (user.role !== "RECEIVING_AGENT" ||
            !Number.isInteger(user.id) || user.id <= 0 ||
            !user.companyID || !Number.isInteger(user.companyID) || user.companyID <= 0) {
            throw new AppError_1.AppError("ليس مصرح لك بعرض هذه الكشوفات", 403);
        }
        const agent = await db_1.prisma.employee.findFirst({
            where: { id: user.id, companyId: user.companyID, role: "RECEIVING_AGENT", deleted: false },
            select: { id: true },
        });
        if (!agent)
            throw new AppError_1.AppError("ليس مصرح لك بعرض هذه الكشوفات", 403);
        const page = Number.isSafeInteger(data.filters.page) && data.filters.page > 0
            ? data.filters.page : 1;
        const size = Number.isSafeInteger(data.filters.size) && data.filters.size > 0
            ? Math.min(data.filters.size, 100) : 10;
        // Match the receiving-agent statistics; delivery and payment are separate.
        const where = {
            type: "CLIENT",
            companyId: user.companyID,
            deleted: false,
            confirmed: false,
            clientReport: {
                receivingAgentId: user.id,
                secondaryType: data.filters.secondaryType,
            },
        };
        const [paginated, totals] = await Promise.all([
            db_1.prisma.report.findManyPaginated({ where, orderBy: { id: "desc" }, select: reports_responses_1.AllreportSelect }, { page, size, withCount: true }),
            db_1.prisma.report.aggregate({
                where,
                _count: { id: true },
                _sum: {
                    totalCost: true,
                    paidAmount: true,
                    deliveryCost: true,
                    baghdadOrdersCount: true,
                    governoratesOrdersCount: true,
                    clientNet: true,
                    deliveryAgentNet: true,
                    companyNet: true,
                },
            }),
        ]);
        return {
            page,
            pagesCount: paginated.pagesCount,
            reports: paginated.data.map(reports_responses_1.AllreportReform),
            reportsMetaData: {
                reportsCount: totals._count.id,
                totalCost: totals._sum.totalCost ?? 0,
                paidAmount: totals._sum.paidAmount ?? 0,
                deliveryCost: totals._sum.deliveryCost ?? 0,
                baghdadOrdersCount: totals._sum.baghdadOrdersCount ?? 0,
                governoratesOrdersCount: totals._sum.governoratesOrdersCount ?? 0,
                clientNet: totals._sum.clientNet ?? 0,
                deliveryAgentNet: totals._sum.deliveryAgentNet ?? 0,
                companyNet: totals._sum.companyNet ?? 0,
            },
        };
    }
    async getAllReportsPaginated(data) {
        let startDate = new Date();
        let endDate = new Date();
        if (data.filters.startDate) {
            startDate = new Date(data.filters.startDate);
            startDate.setHours(0, 0, 0, 0);
        }
        if (data.filters.endDate) {
            endDate = new Date(data.filters.endDate);
            endDate.setHours(23, 59, 59, 59);
        }
        const where = {
            AND: [
                {
                    OR: [
                        {
                            deliveryAgentReport: data.filters.branch
                                ? {
                                    orders: {
                                        some: {
                                            branch: {
                                                id: data.filters.branch,
                                            },
                                        },
                                    },
                                }
                                : undefined,
                        },
                        {
                            clientReport: data.filters.branch
                                ? {
                                    secondaryType: data.filters.secondaryType,
                                    client: {
                                        branch: {
                                            id: data.filters.branch,
                                        },
                                    },
                                }
                                : undefined,
                        },
                        {
                            repositoryReport: data.filters.branch
                                ? {
                                    orders: {
                                        some: {
                                            branch: {
                                                id: data.filters.branch,
                                            },
                                        },
                                    },
                                }
                                : undefined,
                        },
                        // Branch reports: those the main branch made for this branch, and those of its
                        // child branches.
                        {
                            branchReport: data.filters.branch
                                ? {
                                    branchId: data.filters.branch,
                                }
                                : undefined,
                        },
                        {
                            branchReport: data.filters.branch
                                ? {
                                    branch: {
                                        parentBranchId: data.filters.branch,
                                    },
                                }
                                : undefined,
                        },
                        {
                            deliveryAgentReport: data.filters.branch
                                ? {
                                    deliveryAgent: {
                                        branch: {
                                            parentBranchId: data.filters.branch,
                                        },
                                    },
                                }
                                : undefined,
                        },
                        {
                            deliveryAgentReport: data.filters.branch
                                ? {
                                    deliveryAgent: {
                                        branch: {
                                            id: data.filters.branch,
                                        },
                                    },
                                }
                                : undefined,
                        },
                    ],
                },
                {
                    createdAt: data.filters.startDate
                        ? {
                            gt: startDate,
                        }
                        : undefined,
                },
                // Filter by endDate
                {
                    createdAt: data.filters.endDate
                        ? {
                            lte: endDate,
                        }
                        : undefined,
                },
                {
                    clientReport: {
                        clientId: data.filters.clientID,
                    },
                },
                {
                    clientReport: data.filters.forMainClients
                        ? {
                            client: {
                                branch: {
                                    repositories: {
                                        some: {
                                            mainRepository: true,
                                        },
                                    },
                                },
                            },
                        }
                        : undefined,
                },
                {
                    clientReport: data.filters.type === "CLIENT"
                        ? {
                            secondaryType: data.filters.secondaryType,
                        }
                        : undefined,
                },
                {
                    clientReport: {
                        storeId: data.filters.storeID,
                    },
                },
                {
                    repositoryReport: data.filters.type === "REPOSITORY"
                        ? {
                            secondaryType: data.filters.secondaryType,
                            orders: {
                                some: {},
                            },
                            repositoryId: data.filters.exported_repository_id,
                            targetRepositoryId: data.filters.target_repository_id,
                            OR: [
                                { repositoryId: data.filters.repositoryID },
                                { targetRepositoryId: data.filters.repositoryID },
                            ],
                        }
                        : undefined,
                },
                {
                    branchReport: {
                        branchId: data.filters.branchID,
                    },
                },
                {
                    deliveryAgentReport: data.filters.type !== "EMPLOYEE" && data.filters.deliveryAgentID
                        ? {
                            deliveryAgentId: data.filters.deliveryAgentID,
                        }
                        : undefined,
                },
                {
                    employeeReport: data.filters.type === "EMPLOYEE"
                        ? {
                            employeeId: data.filters.deliveryAgentID,
                        }
                        : undefined,
                },
                {
                    governorateReport: {
                        governorate: data.filters.governorate,
                    },
                },
                {
                    // TODO: fix this: Report type filter vs company filter
                    companyReport: data.filters.companyID
                        ? {
                            companyId: data.filters.companyID,
                        }
                        : undefined,
                },
                {
                    companyReport: {
                        secondaryType: data.filters.type === "COMPANY"
                            ? data.filters.secondaryType
                            : undefined,
                    },
                },
                {
                    status: data.filters.status,
                },
                {
                    type: data.filters.type,
                },
                {
                    type: { in: data.filters.types },
                },
                {
                    deleted: data.filters.deleted,
                },
                {
                    OR: [
                        {
                            company: {
                                id: data.filters.company,
                            },
                            clientReport: data.filters.type === "CLIENT"
                                ? {
                                    secondaryType: data.filters.secondaryType,
                                }
                                : undefined,
                        },
                        {
                            companyReport: {
                                companyId: data.filters.company,
                            },
                        },
                    ],
                },
                {
                    createdBy: {
                        id: data.filters.createdByID,
                    },
                },
            ],
        };
        if (data.filters.minified === true) {
            const paginatedReports = await db_1.prisma.report.findManyPaginated({
                where: where,
                select: {
                    id: true,
                },
            }, {
                page: data.filters.page,
                size: data.filters.size,
                withCount: true,
            });
            return {
                reports: {
                    reports: paginatedReports.data,
                    pagesCount: paginatedReports.pagesCount,
                },
            };
        }
        const paginatedReports = await db_1.prisma.report.findManyPaginated({
            where: where,
            orderBy: {
                [data.filters.sort.split(":")[0]]: data.filters.sort.split(":")[1] === "desc" ? "desc" : "asc",
            },
            select: reports_responses_1.AllreportSelect,
        }, {
            page: data.filters.page,
            withCount: true,
            size: data.filters.size,
        });
        const reportsReformed = paginatedReports.data.map((report) => (0, reports_responses_1.AllreportReform)(report));
        const reportsMetaData = await db_1.prisma.report.aggregate({
            where: {
                ...where,
                OR: data.filters.type === "CLIENT"
                    ? [
                        {
                            clientReport: {
                                secondaryType: "DELIVERED",
                            },
                        },
                    ]
                    : undefined,
            },
            _count: {
                id: true,
            },
            _sum: {
                totalCost: true,
                paidAmount: true,
                deliveryCost: true,
                baghdadOrdersCount: true,
                governoratesOrdersCount: true,
                clientNet: true,
                deliveryAgentNet: true,
                companyNet: true,
            },
        });
        const reportsMetaDataReformed = {
            reportsCount: reportsMetaData._count.id,
            totalCost: reportsMetaData._sum.totalCost,
            paidAmount: reportsMetaData._sum.paidAmount,
            deliveryCost: reportsMetaData._sum.deliveryCost,
            baghdadOrdersCount: reportsMetaData._sum.baghdadOrdersCount,
            governoratesOrdersCount: reportsMetaData._sum.governoratesOrdersCount,
            clientNet: reportsMetaData._sum.clientNet,
            deliveryAgentNet: reportsMetaData._sum.deliveryAgentNet,
            companyNet: reportsMetaData._sum.companyNet,
        };
        return {
            reports: reportsReformed,
            reportsMetaData: reportsMetaDataReformed,
            pagesCount: paginatedReports.pagesCount,
        };
        // return reports.map((report) => reportReform(report));
    }
    async getReportsByIDs(data) {
        const reports = await db_1.prisma.report.findMany({
            where: {
                id: {
                    in: data.reportsIDs,
                },
            },
            orderBy: {
                id: "asc",
            },
            select: reports_responses_1.reportSelect,
        });
        return reports.map(reports_responses_1.reportReform);
    }
    async getReportForReceipt(data) {
        const report = await db_1.prisma.report.findFirst({
            where: {
                id: data.reportID,
                deleted: false,
                AND: [(0, reportReceiptScope_1.reportReceiptScope)(data.loggedInUser)],
            },
            // Receipt summaries use saved totals and do not load individual orders.
            select: reports_responses_1.AllreportSelect,
        });
        if (!report)
            throw new AppError_1.AppError("الكشف المطلوب غير موجود", 404);
        return (0, reports_responses_1.AllreportReform)(report);
    }
    async getReport(data) {
        const report = await db_1.prisma.report.findUnique({
            where: {
                id: data.reportID,
            },
            select: reports_responses_1.reportSelect,
        });
        return (0, reports_responses_1.reportReform)(report);
    }
    async deliverReport(data) {
        const user = data.loggedInUser;
        if (user.role !== "RECEIVING_AGENT" ||
            !Number.isInteger(user.id) ||
            user.id <= 0 ||
            !user.companyID ||
            !Number.isInteger(user.companyID) ||
            user.companyID <= 0) {
            throw new AppError_1.AppError("ليس مصرح لك بتسليم هذا الكشف", 403);
        }
        const where = {
            id: data.reportID,
            companyId: user.companyID,
            type: "CLIENT",
            deleted: false,
        };
        return db_1.prisma.$transaction(async (tx) => {
            const agent = await tx.employee.findFirst({
                where: {
                    id: user.id,
                    companyId: user.companyID,
                    role: "RECEIVING_AGENT",
                    deleted: false,
                },
                select: { id: true },
            });
            if (!agent) {
                throw new AppError_1.AppError("ليس مصرح لك بتسليم هذا الكشف", 403);
            }
            const delivery = await tx.report.updateMany({
                where: { ...where, delivered: false },
                data: {
                    delivered: true,
                    deliveredAt: new Date(),
                },
            });
            // Only the first delivery records its agent. A retry must not replace it.
            if (delivery.count > 0) {
                await tx.clientReport.update({
                    where: { id: data.reportID },
                    data: { agent: { connect: { id: user.id } } },
                });
            }
            const report = await tx.report.findFirst({
                where,
                select: reports_responses_1.reportDeliverySelect,
            });
            if (!report) {
                throw new AppError_1.AppError("الكشف غير موجود أو غير متاح للتسليم", 404);
            }
            return (0, reports_responses_1.reportDeliveryReform)(report);
        });
    }
    async updateReport(data) {
        const report = await db_1.prisma.report.update({
            where: {
                id: data.reportID,
                AND: data.scope,
            },
            data: {
                status: data.reportData.status,
                confirmed: data.reportData.confirmed,
                repositoryReport: data.reportData.repositoryID
                    ? {
                        update: {
                            repositoryId: data.reportData.repositoryID,
                        },
                    }
                    : undefined,
            },
            select: reports_responses_1.reportSelect,
        });
        if (data.reportData.repositoryID) {
            const repository = await db_1.prisma.repository.findUnique({
                where: {
                    id: data.reportData.repositoryID,
                },
                select: {
                    branchId: true,
                },
            });
            const orders = await db_1.prisma.order.findMany({
                where: {
                    repositoryReport: {
                        some: {
                            id: data.reportID,
                        },
                    },
                },
                select: {
                    id: true,
                },
            });
            // One awaited query instead of one unawaited update per order (those grabbed every
            // pool connection at once, and a failure crashed the process as an unhandled rejection).
            await db_1.prisma.order.updateMany({
                where: { id: { in: orders.map((order) => order.id) } },
                data: {
                    repositoryId: data.reportData.repositoryID,
                    branchId: repository?.branchId,
                },
            });
        }
        if (report.clientReport &&
            report.clientReport.secondaryType === "RETURNED" &&
            data.reportData.confirmed) {
            await db_1.prisma.order.updateMany({
                where: {
                    clientReport: {
                        some: {
                            id: report.clientReport.id,
                        },
                    },
                    status: { in: ["PARTIALLY_RETURNED", "REPLACED", "RETURNED"] },
                },
                data: {
                    secondaryStatus: "WITH_CLIENT",
                },
            });
        }
        return (0, reports_responses_1.reportReform)(report);
    }
    async deleteReport(data) {
        const walletMovement = await findWalletMovement(data.reportID);
        assertNotSettledInWallet(walletMovement);
        const deletedReport = await db_1.prisma.$transaction(async (tx) => {
            // Pending in a wallet: give its amount back before the report goes.
            if (walletMovement && !walletMovement.deleted) {
                const released = await tx.transaction.updateMany({
                    where: { id: walletMovement.id, approved: false, deleted: false },
                    data: { deleted: true },
                });
                if (released.count !== 1) {
                    throw new AppError_1.AppError("تم تغيير الكشف في قاصة الموظف، يرجى التحديث", 409);
                }
                await tx.employeeWallet.update({
                    where: { id: walletMovement.employeeWalletId },
                    data: { pending: { decrement: walletMovement.paidAmount } },
                });
            }
            return tx.report.delete({
                where: {
                    id: data.reportID,
                },
                select: reports_responses_1.reportSelect,
            });
        });
        return (0, reports_responses_1.reportReform)(deletedReport);
    }
    async deactivateReport(data) {
        const report = await db_1.prisma.report.findUnique({
            where: { id: data.reportID },
            select: reports_responses_1.reportSelect,
        });
        if ((report?.type === "CLIENT" &&
            report.clientReport?.secondaryType === "RETURNED") ||
            (report?.type === "REPOSITORY" &&
                report.repositoryReport?.secondaryType === "RETURNED")) {
            if (report?.type === "REPOSITORY") {
                await db_1.prisma.order.updateMany({
                    where: {
                        repositoryReport: { some: { id: report.repositoryReport?.id } },
                    },
                    data: {
                        repositoryId: report.repositoryReport?.repository.id,
                        secondaryStatus: "IN_REPOSITORY",
                    },
                });
            }
            if (report?.type === "CLIENT" && report.confirmed === false) {
                await db_1.prisma.order.updateMany({
                    where: {
                        clientReport: { some: { id: report.clientReport?.id } },
                    },
                    data: {
                        repositoryId: report.clientReport?.repository?.id,
                        secondaryStatus: "IN_REPOSITORY",
                    },
                });
            }
        }
        const needsFlagSync = report?.type === "CLIENT" || report?.type === "BRANCH";
        // Transferred to an employee wallet: a settled report stays; a pending one gives its amount back.
        const walletMovement = await findWalletMovement(data.reportID);
        assertNotSettledInWallet(walletMovement);
        const deletedReport = await db_1.prisma.$transaction(async (tx) => {
            if (walletMovement && !walletMovement.deleted) {
                const released = await tx.transaction.updateMany({
                    where: { id: walletMovement.id, approved: false, deleted: false },
                    data: { deleted: true },
                });
                if (released.count !== 1) {
                    throw new AppError_1.AppError("تم تغيير الكشف في قاصة الموظف، يرجى التحديث", 409);
                }
                await tx.employeeWallet.update({
                    where: { id: walletMovement.employeeWalletId },
                    data: { pending: { decrement: walletMovement.paidAmount } },
                });
            }
            const updated = await tx.report.update({
                where: { id: data.reportID },
                data: {
                    deleted: true,
                    deletedById: data.deletedByID,
                    deletedAt: new Date(),
                },
                select: reports_responses_1.reportSelect,
            });
            await tx.transaction.updateMany({
                where: { reportId: updated.id },
                data: { deleted: true },
            });
            // Reopen the client loans this report deducted; restoring it takes them back.
            await tx.clientLoan.updateMany({
                where: { reportId: updated.id },
                data: {
                    reportId: null,
                    settledAt: null,
                    releasedReportId: updated.id,
                },
            });
            // Same for wallet payouts to / receipts from a branch deducted by a branch report.
            await tx.branchLoan.updateMany({
                where: { reportId: updated.id },
                data: {
                    reportId: null,
                    settledAt: null,
                    releasedReportId: updated.id,
                },
            });
            // And for payouts to / receipts from a partner company counted by its company report.
            await tx.companyLoan.updateMany({
                where: { reportId: updated.id },
                data: {
                    reportId: null,
                    settledAt: null,
                    releasedReportId: updated.id,
                },
            });
            // And for balances carried from the party's earlier reports.
            await tx.reportBalance.updateMany({
                where: { reportId: updated.id },
                data: {
                    reportId: null,
                    settledAt: null,
                    releasedReportId: updated.id,
                },
            });
            // recompute flags AFTER deleted=true so EXISTS sees the new state
            if (needsFlagSync) {
                const joinTable = report?.type === "CLIENT"
                    ? client_1.Prisma.sql `"_ClientReportToOrder"`
                    : client_1.Prisma.sql `"_BranchReportToOrder"`;
                await (0, recomputeReportFlags_1.recomputeReportFlags)(client_1.Prisma.sql `o."id" IN (
            SELECT "B" FROM ${joinTable} WHERE "A" = ${data.reportID}
          )`, tx);
            }
            return updated;
        }, { timeout: 30000 });
        return (0, reports_responses_1.reportReform)(deletedReport);
    }
    async reactivateReport(data) {
        const walletMovement = await findWalletMovement(data.reportID);
        const report = await db_1.prisma.report.findUnique({
            where: { id: data.reportID },
            select: { type: true },
        });
        const needsFlagSync = report?.type === "CLIENT" || report?.type === "BRANCH";
        const restoredReport = await db_1.prisma.$transaction(async (tx) => {
            // Take back the loans (and received amounts) this report counted before it was
            // deleted, unless another report counted them meanwhile or they were cancelled.
            const releasedLoans = await tx.clientLoan.findMany({
                where: { releasedReportId: data.reportID },
                select: {
                    reportId: true,
                    deleted: true,
                    transaction: { select: { deleted: true } },
                },
            });
            if (releasedLoans.some((loan) => loan.reportId !== null || loan.deleted || loan.transaction.deleted)) {
                throw new AppError_1.AppError("لا يمكن استعادة الكشف: سلف العميل أو المبالغ المستلمة منه التي حُسبت فيه حُسبت في كشف آخر أو أُلغيت", 400);
            }
            const releasedBranchEntries = await tx.branchLoan.findMany({
                where: { releasedReportId: data.reportID },
                select: {
                    reportId: true,
                    deleted: true,
                    transaction: { select: { deleted: true } },
                },
            });
            if (releasedBranchEntries.some((entry) => entry.reportId !== null ||
                entry.deleted ||
                entry.transaction.deleted)) {
                throw new AppError_1.AppError("لا يمكن استعادة الكشف: المبالغ المصروفة للفرع أو المستلمة منه التي خُصمت فيه خُصمت في كشف آخر أو أُلغيت", 400);
            }
            const releasedBalances = await tx.reportBalance.findMany({
                where: { releasedReportId: data.reportID },
                select: { reportId: true },
            });
            if (releasedBalances.some((balance) => balance.reportId !== null)) {
                throw new AppError_1.AppError("لا يمكن استعادة الكشف: الرصيد السابق الذي حُسب فيه حُسب في كشف آخر", 400);
            }
            if (releasedBalances.length > 0) {
                await tx.reportBalance.updateMany({
                    where: { releasedReportId: data.reportID },
                    data: {
                        reportId: data.reportID,
                        settledAt: new Date(),
                        releasedReportId: null,
                    },
                });
            }
            const releasedCompanyEntries = await tx.companyLoan.findMany({
                where: { releasedReportId: data.reportID },
                select: {
                    reportId: true,
                    deleted: true,
                    transaction: { select: { deleted: true } },
                },
            });
            if (releasedCompanyEntries.some((entry) => entry.reportId !== null ||
                entry.deleted ||
                entry.transaction.deleted)) {
                throw new AppError_1.AppError("لا يمكن استعادة الكشف: السلف المصروفة للشركة أو المبالغ المستلمة منها التي حُسبت فيه حُسبت في كشف آخر أو أُلغيت", 400);
            }
            if (releasedCompanyEntries.length > 0) {
                await tx.companyLoan.updateMany({
                    where: { releasedReportId: data.reportID },
                    data: {
                        reportId: data.reportID,
                        settledAt: new Date(),
                        releasedReportId: null,
                    },
                });
            }
            if (releasedBranchEntries.length > 0) {
                await tx.branchLoan.updateMany({
                    where: { releasedReportId: data.reportID },
                    data: {
                        reportId: data.reportID,
                        settledAt: new Date(),
                        releasedReportId: null,
                    },
                });
            }
            if (releasedLoans.length > 0) {
                await tx.clientLoan.updateMany({
                    where: { releasedReportId: data.reportID },
                    data: {
                        reportId: data.reportID,
                        settledAt: new Date(),
                        releasedReportId: null,
                    },
                });
            }
            const updated = await tx.report.update({
                where: { id: data.reportID },
                data: { deleted: false },
                select: reports_responses_1.reportSelect,
            });
            // Back in its wallet's "pending" if it was transferred to one and never settled.
            if (walletMovement && walletMovement.deleted && !walletMovement.approved) {
                await tx.employeeWallet.update({
                    where: { id: walletMovement.employeeWalletId },
                    data: { pending: { increment: walletMovement.paidAmount } },
                });
            }
            await tx.transaction.updateMany({
                where: { reportId: updated.id },
                data: { deleted: false },
            });
            if (needsFlagSync) {
                const joinTable = report?.type === "CLIENT"
                    ? client_1.Prisma.sql `"_ClientReportToOrder"`
                    : client_1.Prisma.sql `"_BranchReportToOrder"`;
                await (0, recomputeReportFlags_1.recomputeReportFlags)(client_1.Prisma.sql `o."id" IN (
            SELECT "B" FROM ${joinTable} WHERE "A" = ${data.reportID}
          )`, tx);
            }
            return updated;
        }, { timeout: 30000 });
        return (0, reports_responses_1.reportReform)(restoredReport);
    }
}
exports.ReportsRepository = ReportsRepository;
//# sourceMappingURL=reports.repository.js.map