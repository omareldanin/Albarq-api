import {type Governorate, Prisma, ReportType} from "@prisma/client";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import {governorateArabicNames} from "../locations/locations.repository";
import type {ReportCreateType} from "./reports.dto";

/**
 * Before a report is created: was a report for exactly the same data (same client and store,
 * same branch and صادر/وارد, same delivery agent, ...) deleted since the last report that is
 * still active? Then the user is warned first, so the same orders aren't drawn again by mistake.
 * Only when the client asks for it (warnDeletedReport), so other dashboards, the apps and API
 * clients create reports as before; after the warning it sends the request again without it.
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

const dates = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Baghdad",
});

/** The report's own data as stored, and how to name it to the user. */
const sameDataOf = async (args: {
  reportData: ReportCreateType;
  orderType?: string | null;
  clientID?: number;
}): Promise<{where: Prisma.ReportWhereInput; label: () => Promise<string>} | null> => {
  const {reportData} = args;
  switch (reportData.type) {
    case ReportType.CLIENT: {
      if (!args.clientID) return null;
      const secondaryType = reportData.secondaryType ?? "DELIVERED";
      return {
        where: {
          clientReport: {
            is: {clientId: args.clientID, storeId: reportData.storeID, secondaryType},
          },
        },
        label: async () => {
          const [client, store] = await Promise.all([
            prisma.client.findUnique({
              where: {id: args.clientID},
              select: {user: {select: {name: true}}},
            }),
            prisma.store.findUnique({
              where: {id: reportData.storeID},
              select: {name: true},
            }),
          ]);
          return `${secondaryNames[secondaryType]} · العميل ${client?.user.name ?? ""}${store ? ` · المتجر ${store.name}` : ""}`;
        },
      };
    }
    case ReportType.BRANCH: {
      // Same as the report's own fields when it is created.
      const branchType = args.orderType || "forwarded";
      const forChildBranches = reportData.forChilds ?? false;
      return {
        where: {
          branchReport: {
            is: {branchId: reportData.branchID, type: branchType, forChildBranches},
          },
        },
        label: async () => {
          const branch = await prisma.branch.findUnique({
            where: {id: reportData.branchID},
            select: {name: true},
          });
          // «received» is البريد الصادر in the report screens.
          return `${branchType === "received" ? "صادر" : "وارد"} · الفرع ${branch?.name ?? ""}`;
        },
      };
    }
    case ReportType.DELIVERY_AGENT:
      return {
        where: {
          deliveryAgentReport: {is: {deliveryAgentId: reportData.deliveryAgentID}},
        },
        label: async () => {
          const agent = await prisma.employee.findUnique({
            where: {id: reportData.deliveryAgentID},
            select: {user: {select: {name: true}}},
          });
          return `المندوب ${agent?.user.name ?? ""}`;
        },
      };
    case ReportType.COMPANY: {
      const secondaryType = reportData.secondaryType ?? "DELIVERED";
      return {
        where: {
          companyReport: {is: {companyId: reportData.companyID, secondaryType}},
        },
        label: async () => {
          const company = await prisma.company.findUnique({
            where: {id: reportData.companyID},
            select: {name: true},
          });
          return `${secondaryNames[secondaryType]} · الشركة ${company?.name ?? ""}`;
        },
      };
    }
    case ReportType.GOVERNORATE:
      return {
        where: {governorateReport: {is: {governorate: reportData.governorate}}},
        label: async () =>
          `المحافظة ${governorateArabicNames[reportData.governorate as Governorate] ?? reportData.governorate}`,
      };
    case ReportType.REPOSITORY: {
      if (!reportData.repositoryID) return null;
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
          const repository = await prisma.repository.findUnique({
            where: {id: reportData.repositoryID},
            select: {name: true},
          });
          return `${secondaryNames[secondaryType]} · المخزن ${repository?.name ?? ""}${
            reportData.repositoryName ? ` إلى ${reportData.repositoryName}` : ""
          }`;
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
export const assertNoDeletedSameReport = async (args: {
  companyId?: number | null;
  reportData: ReportCreateType;
  orderType?: string | null;
  clientID?: number;
}) => {
  if (!args.companyId || !args.reportData.warnDeletedReport) return;
  const same = await sameDataOf(args);
  if (!same) return;

  const where: Prisma.ReportWhereInput = {
    companyId: args.companyId,
    type: args.reportData.type,
    ...same.where,
  };
  const lastActive = await prisma.report.findFirst({
    where: {...where, deleted: false},
    orderBy: {id: "desc"},
    select: {id: true},
  });
  const deleted = await prisma.report.findMany({
    where: {
      ...where,
      deleted: true,
      ...(lastActive && {id: {gt: lastActive.id}}),
    },
    orderBy: {id: "desc"},
    take: 5,
    select: {
      id: true,
      createdAt: true,
      deletedAt: true,
      baghdadOrdersCount: true,
      governoratesOrdersCount: true,
      deletedBy: {select: {name: true}},
      createdBy: {select: {user: {select: {name: true}}}},
    },
  });
  if (deleted.length === 0) return;

  const label = await same.label();
  const typeName = reportTypeNames[args.reportData.type];
  const latest = deleted[0];
  throw new AppError(
    `يوجد ${typeName} محذوف لنفس البيانات (${label}): كشف رقم ${latest.id}${
      latest.deletedAt ? ` حُذف بتاريخ ${dates.format(latest.deletedAt)}` : ""
    }`,
    409,
    DELETED_REPORT_EXISTS,
    {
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
    },
  );
};
