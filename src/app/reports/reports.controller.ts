import type {Request} from "express";
import {catchAsync} from "../../lib/catchAsync";
import type {loggedInUserType} from "../../types/user";
import {
  ReportCreateOrdersFiltersSchema,
  ReportCreateSchema,
  type ReportCreateType,
  ReportDeliveryBodySchema,
  ReportParamsSchema,
  ReportReceiptParamsSchema,
  ReportUpdateSchema,
  ReportsFiltersSchema,
  ReportsMergedPDFSchema,
  ReportsReportPDFCreateSchema,
} from "./reports.dto";
import {ReportsService} from "./reports.service";
import {previewClientsBulk} from "./clientsBulk";
import {previewDeliveryAgentsBulk} from "./deliveryAgentsBulk";
import {getOpenCompanyLoans} from "../employeeWallets/walletCompanyLoans";
import {z} from "zod";

const reportsService = new ReportsService();

/** Orders filters of a report being created, from the request query (shared by the bulk preview). */
const reportOrdersFiltersInput = (
  query: Request["query"],
  type: ReportCreateType["type"],
) => ({
  type,
  clientID: query.client_id,
  deliveryAgentID: query.delivery_agent_id,
  companyID: query.company_id,
  sort: "branchId:asc",
  page: query.page,
  size: query.size,
  startDate: query.start_date,
  endDate: query.end_date,
  governorate: query.governorate,
  statuses: query.statuses,
  status: query.status,
  deliveryType: query.delivery_type,
  storeID: query.store_id,
  repositoryID: query.repository_id,
  branchID: query.branch_id,
  clientReport: query.client_report,
  repositoryReport: query.repository_report,
  branchReport: query.branch_report,
  branch_report_for_report: query.branch_report_for_report,
  deliveryAgentReport: query.delivery_agent_report,
  governorateReport: query.governorate_report,
  companyReport: query.company_report,
  minified: false,
  confirmed: query.confirmed,
  delivered: query.delivered,
  orderType: query.orderType,
  forChilds: query.forChilds,
  notForwared: query.notForwared,
  forwarededTo: query.forwarededTo,
  forwarededForReport: query.forwarededForReport,
});

export class ReportController {
  /**
   * «سحب لجميع المناديب»: delivery agents of the branch with orders ready for a report
   * (same order filters as creating a delivery agent report, without the agent).
   */
  deliveryAgentsBulkPreview = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;
    const ordersFilters = ReportCreateOrdersFiltersSchema.parse({
      ...reportOrdersFiltersInput(req.query, "DELIVERY_AGENT"),
      // Required by the schema; not used (every agent of the branch is counted).
      deliveryAgentID: 0,
    });
    const data = await previewDeliveryAgentsBulk(loggedInUser, ordersFilters);
    res.status(200).json({status: "success", data});
  });

  /**
   * «سحب لجميع العملاء»: stores of the branch's clients with orders ready for a client report
   * (same order filters as creating a client report, without the store).
   */
  clientsBulkPreview = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;
    const ordersFilters = ReportCreateOrdersFiltersSchema.parse({
      ...reportOrdersFiltersInput(req.query, "CLIENT"),
      // Required by the schema; not used (every store of the branch's clients is counted).
      storeID: 0,
      // The clients are those of the user's branch; the branch doesn't filter the orders.
      branchID: undefined,
    });
    const data = await previewClientsBulk(loggedInUser, ordersFilters);
    res.status(200).json({status: "success", data});
  });

  /**
   * Before a delivered company report: the loans (سلف) paid to the partner company that it will
   * deduct and the amounts received from it that it will add.
   */
  companyLoansPreview = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;
    const {company_id} = z
      .object({company_id: z.coerce.number().int().positive().max(2147483647)})
      .parse(req.query);
    const {ids: _ids, ...data} = await getOpenCompanyLoans({
      companyId: loggedInUser.companyID,
      partnerCompanyId: company_id,
    });
    res.status(200).json({status: "success", data});
  });

  createReport = catchAsync(async (req, res) => {
    const reportData = ReportCreateSchema.parse(req.body);
    const loggedInUser = res.locals.user as loggedInUserType;

    const ordersFilters = ReportCreateOrdersFiltersSchema.parse(
      reportOrdersFiltersInput(req.query, reportData.type),
    );

    const {pdf, reportID} = await reportsService.createReport({
      loggedInUser,
      reportData,
      ordersFilters,
    });

    const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
    // Set headers for a PDF response
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=generated.pdf");
    res.setHeader("X-Report-ID", String(reportID));
    res.setHeader(
      "X-Report-Receipt-URL",
      `${req.baseUrl}/reports/${reportID}/receipt/pdf`,
    );
    res.setHeader(
      "Access-Control-Expose-Headers",
      "X-Report-ID, X-Report-Receipt-URL",
    );
    console.log("PDF size:", pdfBuffer.length);

    res.send(pdfBuffer);
  });

  getAllReports = catchAsync(async (req, res) => {
    const loggedInUser: loggedInUserType = res.locals.user;

    const filters = ReportsFiltersSchema.parse({
      page: req.query.page,
      size: req.query.size,
      company: req.query.company,
      branch: req.query.branch,
      sort: req.query.sort,
      startDate: req.query.start_date,
      endDate: req.query.end_date,
      governorate: req.query.governorate,
      status: req.query.status,
      type: req.query.type,
      types: req.query.types,
      storeID: req.query.store_id,
      repositoryID: req.query.repository_id,
      branchID: req.query.branch_id,
      deliveryAgentID: req.query.delivery_agent_id,
      receivingAgentID: req.query.receiving_agent_id,
      companyID: req.query.company_id,
      clientID: req.query.client_id,
      createdByID: req.query.created_by_id,
      deleted: req.query.deleted,
      minified: req.query.minified,
      forMainClients: req.query.forMainClients,
      secondaryType: req.query.secondaryReportType,
      exported_repository_id: req.query.exported_repository_id,
      target_repository_id: req.query.target_repository_id,
    });

    if (
      loggedInUser.role === "INQUIRY_EMPLOYEE" ||
      loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT" ||
      (loggedInUser.role === "CLIENT_ASSISTANT" &&
        !loggedInUser.permissions.includes("MANAGE_REPORTS"))
    ) {
      res.status(200).json({
        status: "success",
        page: 1,
        pagesCount: 1,
        data: {
          reports: [],
          reportsMetaData: {
            reportsCount: 0,
            totalCost: 0,
            paidAmount: 0,
            deliveryCost: 0,
            baghdadOrdersCount: 0,
            governoratesOrdersCount: 0,
            clientNet: 0,
            deliveryAgentNet: 0,
            companyNet: 0,
          },
        },
      });
      return;
    }

    const {page, pagesCount, reports, reportsMetaData} =
      await reportsService.getAllReports({
        loggedInUser: loggedInUser,
        filters: filters,
      });

    if (pagesCount === 0) {
      res.status(200).json({
        status: "success",
        page: 1,
        pagesCount: 1,
        data: {
          reports: [],
          reportsMetaData: {
            reportsCount: 0,
            totalCost: 0,
            paidAmount: 0,
            deliveryCost: 0,
            baghdadOrdersCount: 0,
            governoratesOrdersCount: 0,
            clientNet: 0,
            deliveryAgentNet: 0,
            companyNet: 0,
          },
        },
      });
      return;
    }

    res.status(200).json({
      status: "success",
      page: page,
      pagesCount: pagesCount,
      data: {
        reports: reports,
        reportsMetaData: reportsMetaData,
      },
    });
  });

  getReport = catchAsync(async (req, res) => {
    const params = {reportID: +req.params.reportID};

    const report = await reportsService.getReport({
      params: params,
    });

    res.status(200).json({
      status: "success",
      data: report,
    });
  });

  getReportReceiptPDF = catchAsync(async (req, res) => {
    const params = ReportReceiptParamsSchema.parse(req.params);
    const loggedInUser: loggedInUserType = res.locals.user;
    const pdf = await reportsService.getReportReceiptPDF({
      params,
      loggedInUser,
    });
    const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="report-${params.reportID}-receipt.pdf"`,
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.send(pdfBuffer);
  });

  getReportPDF = catchAsync(async (req, res) => {
    const params = {reportID: +req.params.reportID};
    const loggedInUser: loggedInUserType = res.locals.user;

    const pdf = await reportsService.getReportPDF({
      params: params,
      loggedInUser,
    });

    // Ensure PDF data is received as a Buffer or convert it
    const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
    // Set headers for a PDF response
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=generated.pdf");

    res.send(pdfBuffer);
  });

  /** The PDFs of several reports merged into one file, in the given order. */
  getReportsMergedPDF = catchAsync(async (req, res) => {
    const {reportsIDs} = ReportsMergedPDFSchema.parse(req.body);
    const loggedInUser: loggedInUserType = res.locals.user;
    const uniqueIDs = [...new Set(reportsIDs)];

    // Same access checks as a single report; stored PDFs are reused when available.
    const pdfs: Buffer[] = [];
    for (const reportID of uniqueIDs) {
      const pdf = await reportsService.getReportPDF({
        params: {reportID},
        loggedInUser,
      });
      pdfs.push(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
    }

    const {default: PDFMerger} = await import("pdf-merger-js");
    const merger = new PDFMerger();
    for (const pdf of pdfs) {
      await merger.add(pdf);
    }
    const merged = await merger.saveAsBuffer();

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=reports.pdf");
    res.send(Buffer.from(merged));
  });

  getReportClientsPDF = catchAsync(async (req, res) => {
    const params = {reportID: +req.params.reportID};
    const loggedInUser: loggedInUserType = res.locals.user;

    const pdf = await reportsService.getReportClientsPDF({
      params: params,
      loggedInUser,
    });

    // Ensure PDF data is received as a Buffer or convert it
    const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
    // Set headers for a PDF response
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=generated.pdf");

    res.send(pdfBuffer);
  });

  getReportsReportPDF = catchAsync(async (req, res) => {
    const reportsData = ReportsReportPDFCreateSchema.parse(req.body);
    const loggedInUser: loggedInUserType = res.locals.user;

    const filters = ReportsFiltersSchema.parse({
      page: req.query.page,
      size: req.query.size,
      company: req.query.company,
      branch: req.query.branch,
      sort: req.query.sort,
      startDate: req.query.start_date,
      endDate: req.query.end_date,
      governorate: req.query.governorate,
      status: req.query.status,
      type: req.query.type,
      types: req.query.types,
      storeID: req.query.store_id,
      repositoryID: req.query.repository_id,
      branchID: req.query.branch_id,
      deliveryAgentID: req.query.delivery_agent_id,
      companyID: req.query.company_id,
      clientID: req.query.client_id,
      createdByID: req.query.created_by_id,
      deleted: req.query.deleted,
      minified: req.query.minified,
      forMainClients: req.query.forMainClients,
      secondaryType: req.query.secondaryReportType,
      exported_repository_id: req.query.exported_repository_id,
      target_repository_id: req.query.target_repository_id,
    });

    const pdf = await reportsService.getReportsReportPDF({
      reportsData: reportsData,
      reportsFilters: filters,
      loggedInUser: loggedInUser,
    });

    const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
    // Set headers for a PDF response
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", "attachment; filename=generated.pdf");
    res.setHeader("Content-Length", pdfBuffer.length);
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Accept-Ranges", "none"); // prevents chunking on some setups
    res.removeHeader("ETag"); // VERY IMPORTANT
    res.end(pdfBuffer); // fastest
  });

  deliverReport = catchAsync(async (req, res) => {
    const params = ReportParamsSchema.parse(req.params);
    ReportDeliveryBodySchema.parse(req.body ?? {});
    const loggedInUser: loggedInUserType = res.locals.user;
    const report = await reportsService.deliverReport({params, loggedInUser});

    res.json({status: "success", data: report});
  });

  updateReport = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;
    const reportData = ReportUpdateSchema.parse(req.body);
    const params = ReportParamsSchema.parse(req.params);

    const report = await reportsService.updateReport({
      params: params,
      reportData: reportData,
      loggedInUser: loggedInUser,
    });

    res.status(200).json({
      status: "success",
      data: report,
    });
  });

  deleteReport = catchAsync(async (req, res) => {
    const params = {reportID: +req.params.reportID};

    await reportsService.deleteReport({params});

    res.status(200).json({
      status: "success",
    });
  });

  deactivateReport = catchAsync(async (req, res) => {
    const params = {reportID: +req.params.reportID};
    const loggedInUser = res.locals.user as loggedInUserType;

    await reportsService.deactivateReport({params: params, loggedInUser});

    res.status(200).json({
      status: "success",
    });
  });

  reactivateReport = catchAsync(async (req, res) => {
    const params = {reportID: +req.params.reportID};

    await reportsService.reactivateReport({params: params});

    res.status(200).json({
      status: "success",
    });
  });
}
