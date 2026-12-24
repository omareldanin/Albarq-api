import {Prisma, ReportType} from "@prisma/client";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import {governorateArabicNames} from "../locations/locations.repository";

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

export const DELETED_REPORT_EXISTS = "DELETED_REPORT_EXISTS";

const reportTypeNames: Record<ReportType, string> = {
  CLIENT: "كشف عميل",
  BRANCH: "كشف فرع",
  COMPANY: "كشف شركة",
  DELIVERY_AGENT: "كشف مندوب",
  GOVERNORATE: "كشف محافظة",
  REPOSITORY: "كشف مخزن",
  EMPLOYEE: "كشف موظف",
};
const secondaryNames = {DELIVERED: "واصل", RETURNED: "راجع"} as const;

/** Most deleted reports listed in the warning (all of them are marked on the new report). */
const LISTED = 10;

const deletedReportSelect = {
  id: true,
  createdAt: true,
  deletedAt: true,
  baghdadOrdersCount: true,
  governoratesOrdersCount: true,
  deletedBy: {select: {name: true}},
  createdBy: {select: {user: {select: {name: true}}}},
  clientReport: {
    select: {
      secondaryType: true,
      client: {select: {user: {select: {name: true}}}},
      store: {select: {name: true}},
    },
  },
  branchReport: {select: {type: true, branch: {select: {name: true}}}},
  companyReport: {select: {secondaryType: true, company: {select: {name: true}}}},
  deliveryAgentReport: {
    select: {deliveryAgent: {select: {user: {select: {name: true}}}}},
  },
  governorateReport: {select: {governorate: true}},
  repositoryReport: {
    select: {secondaryType: true, repository: {select: {name: true}}},
  },
} satisfies Prisma.ReportSelect;

type DeletedReportRow = Prisma.ReportGetPayload<{select: typeof deletedReportSelect}>;

/** Who / what the deleted report was for, as the report screens name it. */
const labelOf = (report: DeletedReportRow) => {
  if (report.clientReport) {
    const {secondaryType, client, store} = report.clientReport;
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
    return governorateArabicNames[report.governorateReport.governorate] ?? report.governorateReport.governorate;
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
export const deletedBeforeScope = async (args: {
  type: ReportType;
  clientID?: number;
  deliveryAgentID?: number;
}): Promise<Prisma.ReportWhereInput | null> => {
  if (args.type === ReportType.CLIENT && args.clientID) {
    const client = await prisma.client.findUnique({
      where: {id: args.clientID},
      select: {branchId: true},
    });
    return {clientReport: {is: {client: {branchId: client?.branchId ?? null}}}};
  }
  if (args.type === ReportType.DELIVERY_AGENT && args.deliveryAgentID) {
    const agent = await prisma.employee.findUnique({
      where: {id: args.deliveryAgentID},
      select: {branchId: true},
    });
    return {
      deliveryAgentReport: {is: {deliveryAgent: {branchId: agent?.branchId ?? null}}},
    };
  }
  return null;
};

/** Reports of this type (in the scope) deleted since the last active one was created. */
export const findDeletedBefore = async (args: {
  companyId?: number | null;
  type: ReportType;
  scope?: Prisma.ReportWhereInput | null;
}) => {
  if (!args.companyId) return {ids: [] as number[], listed: [] as DeletedReportRow[]};
  const where: Prisma.ReportWhereInput = {
    companyId: args.companyId,
    type: args.type,
    ...(args.scope ?? {}),
  };
  const lastActive = await prisma.report.findFirst({
    where: {...where, deleted: false},
    orderBy: {id: "desc"},
    select: {createdAt: true},
  });
  const deletedWhere: Prisma.ReportWhereInput = {
    ...where,
    deleted: true,
    deletedAt: lastActive ? {gt: lastActive.createdAt} : {not: null},
  };
  const [ids, listed] = await Promise.all([
    prisma.report.findMany({
      where: deletedWhere,
      orderBy: {id: "desc"},
      select: {id: true},
      take: 200,
    }),
    prisma.report.findMany({
      where: deletedWhere,
      orderBy: {deletedAt: "desc"},
      select: deletedReportSelect,
      take: LISTED,
    }),
  ]);
  return {ids: ids.map((report) => report.id), listed};
};

/** The warning, when the dashboard asked for it and reports of the type were deleted. */
export const assertNoDeletedBefore = (args: {
  warn?: boolean;
  type: ReportType;
  deleted: Awaited<ReturnType<typeof findDeletedBefore>>;
}) => {
  if (!args.warn || args.deleted.ids.length === 0) return;
  const typeName = reportTypeNames[args.type];
  const count = args.deleted.ids.length;
  throw new AppError(
    `تم حذف ${count === 1 ? typeName : `${count} كشوفات من نوع ${typeName}`} بعد آخر ${typeName}`,
    409,
    DELETED_REPORT_EXISTS,
    {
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
    },
  );
};

/** Marks the new report as made right after those deletions. */
export const markDeletedBefore = async (reportId: number, ids: number[]) => {
  if (ids.length === 0) return;
  await prisma.report.update({
    where: {id: reportId},
    data: {deletedBeforeIds: ids},
  });
};
