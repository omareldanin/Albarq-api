"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.assertNoDeletedSameReport = exports.DELETED_REPORT_EXISTS = void 0;
const client_1 = require("@prisma/client");
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const locations_repository_1 = require("../locations/locations.repository");
/**
 * Before a report is created: was a report for exactly the same data (same client and store,
 * same branch and صادر/وارد, same delivery agent, ...) deleted since the last report that is
 * still active? Then the user is warned first, so the same orders aren't drawn again by mistake.
 * Only when the client asks for it (warnDeletedReport), so other dashboards, the apps and API
 * clients create reports as before; after the warning it sends the request again without it.
 */
exports.DELETED_REPORT_EXISTS = "DELETED_REPORT_EXISTS";
const reportTypeNames = {
    CLIENT: "كشف عميل",
    BRANCH: "كشف فرع",
    COMPANY: "كشف شركة",
    DELIVERY_AGENT: "كشف مندوب",
    GOVERNORATE: "كشف محافظة",
    REPOSITORY: "كشف مخزن",
    EMPLOYEE: "كشف موظف",
};
const secondaryNames = { DELIVERED: "واصل", RETURNED: "راجع" };
const dates = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "Asia/Baghdad",
});
/** The report's own data as stored, and how to name it to the user. */
const sameDataOf = async (args) => {
    const { reportData } = args;
    switch (reportData.type) {
        case client_1.ReportType.CLIENT: {
            if (!args.clientID)
                return null;
            const secondaryType = reportData.secondaryType ?? "DELIVERED";
            return {
                where: {
                    clientReport: {
                        is: { clientId: args.clientID, storeId: reportData.storeID, secondaryType },
                    },
                },
                label: async () => {
                    const [client, store] = await Promise.all([
                        db_1.prisma.client.findUnique({
                            where: { id: args.clientID },
                            select: { user: { select: { name: true } } },
                        }),
                        db_1.prisma.store.findUnique({
                            where: { id: reportData.storeID },
                            select: { name: true },
                        }),
                    ]);
                    return `${secondaryNames[secondaryType]} · العميل ${client?.user.name ?? ""}${store ? ` · المتجر ${store.name}` : ""}`;
                },
            };
        }
        case client_1.ReportType.BRANCH: {
            // Same as the report's own fields when it is created.
            const branchType = args.orderType || "forwarded";
            const forChildBranches = reportData.forChilds ?? false;
            return {
                where: {
                    branchReport: {
                        is: { branchId: reportData.branchID, type: branchType, forChildBranches },
                    },
                },
                label: async () => {
                    const branch = await db_1.prisma.branch.findUnique({
                        where: { id: reportData.branchID },
                        select: { name: true },
                    });
                    // «received» is البريد الصادر in the report screens.
                    return `${branchType === "received" ? "صادر" : "وارد"} · الفرع ${branch?.name ?? ""}`;
                },
            };
        }
        case client_1.ReportType.DELIVERY_AGENT:
            return {
                where: {
                    deliveryAgentReport: { is: { deliveryAgentId: reportData.deliveryAgentID } },
                },
                label: async () => {
                    const agent = await db_1.prisma.employee.findUnique({
                        where: { id: reportData.deliveryAgentID },
                        select: { user: { select: { name: true } } },
                    });
                    return `المندوب ${agent?.user.name ?? ""}`;
                },
            };
        case client_1.ReportType.COMPANY: {
            const secondaryType = reportData.secondaryType ?? "DELIVERED";
            return {
                where: {
                    companyReport: { is: { companyId: reportData.companyID, secondaryType } },
                },
                label: async () => {
                    const company = await db_1.prisma.company.findUnique({
                        where: { id: reportData.companyID },
                        select: { name: true },
                    });
                    return `${secondaryNames[secondaryType]} · الشركة ${company?.name ?? ""}`;
                },
            };
        }
        case client_1.ReportType.GOVERNORATE:
            return {
                where: { governorateReport: { is: { governorate: reportData.governorate } } },
                label: async () => `المحافظة ${locations_repository_1.governorateArabicNames[reportData.governorate] ?? reportData.governorate}`,
            };
        case client_1.ReportType.REPOSITORY: {
            if (!reportData.repositoryID)
                return null;
            const secondaryType = reportData.secondaryType ?? "DELIVERED";
            return {
                where: {
                    repositoryReport: {
                        is: {
                            repositoryId: reportData.repositoryID,
                            secondaryType,
                            targetRepositoryId: reportData.targetRepositoryId,
                        },
                    },
                },
                label: async () => {
                    const repository = await db_1.prisma.repository.findUnique({
                        where: { id: reportData.repositoryID },
                        select: { name: true },
                    });
                    return `${secondaryNames[secondaryType]} · المخزن ${repository?.name ?? ""}${reportData.repositoryName ? ` إلى ${reportData.repositoryName}` : ""}`;
                },
            };
        }
        default:
            return null;
    }
};
/**
 * Throws DELETED_REPORT_EXISTS (409) when reports for the same data were deleted after the last
 * one that is still active (or there is none). Nothing has been changed yet at this point.
 */
const assertNoDeletedSameReport = async (args) => {
    if (!args.companyId || !args.reportData.warnDeletedReport)
        return;
    const same = await sameDataOf(args);
    if (!same)
        return;
    const where = {
        companyId: args.companyId,
        type: args.reportData.type,
        ...same.where,
    };
    const lastActive = await db_1.prisma.report.findFirst({
        where: { ...where, deleted: false },
        orderBy: { id: "desc" },
        select: { id: true },
    });
    const deleted = await db_1.prisma.report.findMany({
        where: {
            ...where,
            deleted: true,
            ...(lastActive && { id: { gt: lastActive.id } }),
        },
        orderBy: { id: "desc" },
        take: 5,
        select: {
            id: true,
            createdAt: true,
            deletedAt: true,
            baghdadOrdersCount: true,
            governoratesOrdersCount: true,
            deletedBy: { select: { name: true } },
            createdBy: { select: { user: { select: { name: true } } } },
        },
    });
    if (deleted.length === 0)
        return;
    const label = await same.label();
    const typeName = reportTypeNames[args.reportData.type];
    const latest = deleted[0];
    throw new AppError_1.AppError(`يوجد ${typeName} محذوف لنفس البيانات (${label}): كشف رقم ${latest.id}${latest.deletedAt ? ` حُذف بتاريخ ${dates.format(latest.deletedAt)}` : ""}`, 409, exports.DELETED_REPORT_EXISTS, {
        type: args.reportData.type,
        typeName,
        label,
        reports: deleted.map((report) => ({
            id: report.id,
            createdAt: report.createdAt,
            deletedAt: report.deletedAt,
            createdBy: report.createdBy?.user.name ?? null,
            deletedBy: report.deletedBy?.name ?? null,
            ordersCount: report.baghdadOrdersCount + report.governoratesOrdersCount,
        })),
    });
};
exports.assertNoDeletedSameReport = assertNoDeletedSameReport;
//# sourceMappingURL=deletedReportCheck.js.map