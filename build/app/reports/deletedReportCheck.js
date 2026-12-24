"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.markDeletedBefore = exports.assertNoDeletedBefore = exports.findDeletedBefore = exports.deletedBeforeScope = exports.DELETED_REPORT_EXISTS = void 0;
const client_1 = require("@prisma/client");
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const locations_repository_1 = require("../locations/locations.repository");
/**
 * Reports of a type deleted since the last report of that type was created, for any client,
 * branch, agent... in the same scope: client reports and delivery-agent reports of the same
 * branch (the client's / the agent's branch), the other types in the whole company. The next
 * report of that type in that scope:
 *   - warns first, when the dashboard asks for it (warnDeletedReport): DELETED_REPORT_EXISTS
 *     (409) with the deleted reports; the user cancels or sends it again without the check;
 *   - is marked with their ids (deletedBeforeIds) however it is created, so the reports tables
 *     show which report came right after a deletion.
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
/** Most deleted reports listed in the warning (all of them are marked on the new report). */
const LISTED = 10;
const deletedReportSelect = {
    id: true,
    createdAt: true,
    deletedAt: true,
    baghdadOrdersCount: true,
    governoratesOrdersCount: true,
    deletedBy: { select: { name: true } },
    createdBy: { select: { user: { select: { name: true } } } },
    clientReport: {
        select: {
            secondaryType: true,
            client: { select: { user: { select: { name: true } } } },
            store: { select: { name: true } },
        },
    },
    branchReport: { select: { type: true, branch: { select: { name: true } } } },
    companyReport: { select: { secondaryType: true, company: { select: { name: true } } } },
    deliveryAgentReport: {
        select: { deliveryAgent: { select: { user: { select: { name: true } } } } },
    },
    governorateReport: { select: { governorate: true } },
    repositoryReport: {
        select: { secondaryType: true, repository: { select: { name: true } } },
    },
};
/** Who / what the deleted report was for, as the report screens name it. */
const labelOf = (report) => {
    if (report.clientReport) {
        const { secondaryType, client, store } = report.clientReport;
        return `${secondaryNames[secondaryType]} · ${client.user.name}${store ? ` · ${store.name}` : ""}`;
    }
    if (report.branchReport) {
        // «received» is البريد الصادر in the report screens.
        return `${report.branchReport.type === "received" ? "صادر" : "وارد"} · ${report.branchReport.branch.name}`;
    }
    if (report.companyReport) {
        return `${secondaryNames[report.companyReport.secondaryType]} · ${report.companyReport.company.name}`;
    }
    if (report.deliveryAgentReport) {
        return report.deliveryAgentReport.deliveryAgent.user.name;
    }
    if (report.governorateReport) {
        return locations_repository_1.governorateArabicNames[report.governorateReport.governorate] ?? report.governorateReport.governorate;
    }
    if (report.repositoryReport) {
        return `${secondaryNames[report.repositoryReport.secondaryType]} · ${report.repositoryReport.repository.name}`;
    }
    return "";
};
/**
 * Client reports: the branch of the new report's client; delivery-agent reports: the branch of
 * its agent. Other types: the whole company (null).
 */
const deletedBeforeScope = async (args) => {
    if (args.type === client_1.ReportType.CLIENT && args.clientID) {
        const client = await db_1.prisma.client.findUnique({
            where: { id: args.clientID },
            select: { branchId: true },
        });
        return { clientReport: { is: { client: { branchId: client?.branchId ?? null } } } };
    }
    if (args.type === client_1.ReportType.DELIVERY_AGENT && args.deliveryAgentID) {
        const agent = await db_1.prisma.employee.findUnique({
            where: { id: args.deliveryAgentID },
            select: { branchId: true },
        });
        return {
            deliveryAgentReport: { is: { deliveryAgent: { branchId: agent?.branchId ?? null } } },
        };
    }
    return null;
};
exports.deletedBeforeScope = deletedBeforeScope;
/** Reports of this type (in the scope) deleted since the last active one was created. */
const findDeletedBefore = async (args) => {
    if (!args.companyId)
        return { ids: [], listed: [] };
    const where = {
        companyId: args.companyId,
        type: args.type,
        ...(args.scope ?? {}),
    };
    const lastActive = await db_1.prisma.report.findFirst({
        where: { ...where, deleted: false },
        orderBy: { id: "desc" },
        select: { createdAt: true },
    });
    const deletedWhere = {
        ...where,
        deleted: true,
        deletedAt: lastActive ? { gt: lastActive.createdAt } : { not: null },
    };
    const [ids, listed] = await Promise.all([
        db_1.prisma.report.findMany({
            where: deletedWhere,
            orderBy: { id: "desc" },
            select: { id: true },
            take: 200,
        }),
        db_1.prisma.report.findMany({
            where: deletedWhere,
            orderBy: { deletedAt: "desc" },
            select: deletedReportSelect,
            take: LISTED,
        }),
    ]);
    return { ids: ids.map((report) => report.id), listed };
};
exports.findDeletedBefore = findDeletedBefore;
/** The warning, when the dashboard asked for it and reports of the type were deleted. */
const assertNoDeletedBefore = (args) => {
    if (!args.warn || args.deleted.ids.length === 0)
        return;
    const typeName = reportTypeNames[args.type];
    const count = args.deleted.ids.length;
    throw new AppError_1.AppError(`تم حذف ${count === 1 ? typeName : `${count} كشوفات من نوع ${typeName}`} بعد آخر ${typeName}`, 409, exports.DELETED_REPORT_EXISTS, {
        type: args.type,
        typeName,
        count,
        reports: args.deleted.listed.map((report) => ({
            id: report.id,
            label: labelOf(report),
            createdAt: report.createdAt,
            deletedAt: report.deletedAt,
            createdBy: report.createdBy?.user.name ?? null,
            deletedBy: report.deletedBy?.name ?? null,
            ordersCount: report.baghdadOrdersCount + report.governoratesOrdersCount,
        })),
    });
};
exports.assertNoDeletedBefore = assertNoDeletedBefore;
/** Marks the new report as made right after those deletions. */
const markDeletedBefore = async (reportId, ids) => {
    if (ids.length === 0)
        return;
    await db_1.prisma.report.update({
        where: { id: reportId },
        data: { deletedBeforeIds: ids },
    });
};
exports.markDeletedBefore = markDeletedBefore;
//# sourceMappingURL=deletedReportCheck.js.map