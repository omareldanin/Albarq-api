import {
  type Prisma,
  ReportStatus,
  SecondaryReportType,
} from "@prisma/client";
import {z} from "zod";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import {catchAsync} from "../../lib/catchAsync";
import {calculatePagesCount} from "../../lib/pagination";
import type {loggedInUserType} from "../../types/user";
import {reportReceiptScope} from "./helpers/reportReceiptScope";
import {ReportsService} from "./reports.service";

/**
 * Client developer API (x-api-key): the client's own reports — list, details, PDF (as a link
 * or a file), and confirming receipt (same rule as the client confirming in the dashboard).
 * Every query is scoped to the key's client with reportReceiptScope.
 */

const reportsService = new ReportsService();

const booleanQuery = z.preprocess((value) => {
  if (value === "true" || value === true) return true;
  if (value === "false" || value === false) return false;
  return value;
}, z.boolean().optional());

const ClientApiReportsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
  secondary_type: z.nativeEnum(SecondaryReportType).optional(),
  status: z.nativeEnum(ReportStatus).optional(),
  confirmed: booleanQuery,
  store_id: z.coerce.number().int().positive().optional(),
  start_date: z.coerce.date().optional(),
  end_date: z.coerce.date().optional(),
});

const ClientApiReportParamsSchema = z.object({
  reportID: z.coerce.number().int().positive(),
});

const reportListSelect = {
  id: true,
  status: true,
  confirmed: true,
  delivered: true,
  deliveredAt: true,
  createdAt: true,
  baghdadOrdersCount: true,
  governoratesOrdersCount: true,
  totalCost: true,
  paidAmount: true,
  deliveryCost: true,
  clientNet: true,
  loansDeduction: true,
  clientCredits: true,
  url: true,
  clientReport: {
    select: {
      secondaryType: true,
      store: {select: {id: true, name: true}},
    },
  },
} satisfies Prisma.ReportSelect;

type ReportListRow = Prisma.ReportGetPayload<{select: typeof reportListSelect}>;

const reportReform = (report: ReportListRow) => ({
  id: report.id,
  /** DELIVERED (واصل) or RETURNED (راجع). */
  type: report.clientReport?.secondaryType ?? "DELIVERED",
  status: report.status,
  confirmed: report.confirmed,
  delivered: report.delivered,
  deliveredAt: report.deliveredAt,
  createdAt: report.createdAt,
  store: report.clientReport?.store ?? null,
  ordersCount: report.baghdadOrdersCount + report.governoratesOrdersCount,
  baghdadOrdersCount: report.baghdadOrdersCount,
  governoratesOrdersCount: report.governoratesOrdersCount,
  totalCost: report.totalCost,
  paidAmount: report.paidAmount,
  deliveryCost: report.deliveryCost,
  clientNet: report.clientNet,
  loansDeduction: report.loansDeduction,
  clientCredits: report.clientCredits,
  /** What the client receives: net − loans deducted + credits added. */
  clientDue: report.clientNet - report.loansDeduction + report.clientCredits,
  /** Public link to the report PDF; null until it is stored (use GET …/pdf then). */
  url: report.url ?? null,
});

/** Where for one of the key's client reports (other clients' reports never match). */
const ownReportWhere = (
  user: loggedInUserType,
  reportID: number,
): Prisma.ReportWhereInput => ({
  AND: [{id: reportID, deleted: false}, reportReceiptScope(user)],
});

const notFound = () => new AppError("الكشف غير موجود أو لا يخص حسابك", 404);

/** The key's client report, or 404. */
const findOwnReport = async (user: loggedInUserType, reportID: number) => {
  const report = await prisma.report.findFirst({
    where: ownReportWhere(user, reportID),
    select: {id: true, confirmed: true},
  });
  if (!report) throw notFound();
  return report;
};

export class ClientApiReportsController {
  /** GET /client/reports */
  getReports = catchAsync(async (req, res) => {
    const user = res.locals.user as loggedInUserType;
    const query = ClientApiReportsQuerySchema.parse(req.query);

    const endDate = query.end_date ? new Date(query.end_date) : undefined;
    // A date without a time covers the whole day.
    if (endDate && typeof req.query.end_date === "string" && !req.query.end_date.includes("T")) {
      endDate.setUTCHours(23, 59, 59, 999);
    }

    const where: Prisma.ReportWhereInput = {
      AND: [
        reportReceiptScope(user),
        {deleted: false},
        query.status ? {status: query.status} : {},
        query.confirmed !== undefined ? {confirmed: query.confirmed} : {},
        query.secondary_type || query.store_id
          ? {
              clientReport: {
                secondaryType: query.secondary_type,
                storeId: query.store_id,
              },
            }
          : {},
        query.start_date || endDate
          ? {createdAt: {gte: query.start_date, lte: endDate}}
          : {},
      ],
    };

    const [count, reports] = await Promise.all([
      prisma.report.count({where}),
      prisma.report.findMany({
        where,
        orderBy: {id: "desc"},
        skip: (query.page - 1) * query.size,
        take: query.size,
        select: reportListSelect,
      }),
    ]);

    res.status(200).json({
      status: "success",
      page: query.page,
      pagesCount: calculatePagesCount(count, query.size),
      count,
      data: reports.map(reportReform),
    });
  });

  /** GET /client/reports/:reportID */
  getReport = catchAsync(async (req, res) => {
    const user = res.locals.user as loggedInUserType;
    const {reportID} = ClientApiReportParamsSchema.parse(req.params);

    const report = await prisma.report.findFirst({
      where: ownReportWhere(user, reportID),
      select: reportListSelect,
    });
    if (!report) throw notFound();

    res.status(200).json({status: "success", data: reportReform(report)});
  });

  /** GET /client/reports/:reportID/pdf */
  getReportPDF = catchAsync(async (req, res) => {
    const user = res.locals.user as loggedInUserType;
    const {reportID} = ClientApiReportParamsSchema.parse(req.params);
    await findOwnReport(user, reportID);

    const pdf = await reportsService.getReportPDF({params: {reportID}, loggedInUser: user});
    const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename=report-${reportID}.pdf`);
    res.send(pdfBuffer);
  });

  /** PATCH /client/reports/:reportID/confirm — confirms receipt; can't be undone. */
  confirmReport = catchAsync(async (req, res) => {
    const user = res.locals.user as loggedInUserType;
    const {reportID} = ClientApiReportParamsSchema.parse(req.params);
    const report = await findOwnReport(user, reportID);

    if (!report.confirmed) {
      await reportsService.updateReport({
        params: {reportID},
        loggedInUser: user,
        reportData: {confirmed: true},
      });
    }

    res.status(200).json({
      status: "success",
      data: {id: reportID, confirmed: true, alreadyConfirmed: report.confirmed},
    });
  });
}
