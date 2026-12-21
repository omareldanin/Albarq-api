import {Router} from "express";

// import { Role } from "@prisma/client";
// import { isAutherized } from "../../middlewares/isAutherized.middleware";
import {AdminRole, ClientRole, EmployeeRole, Permission} from "@prisma/client";
import {isAutherized} from "../../middlewares/isAutherized";
import {isLoggedIn} from "../../middlewares/isLoggedIn";
import {isApiClient} from "../../middlewares/isApiClient";
import {ClientApiReportsController} from "./clientApiReports";
import {ReportController} from "./reports.controller";
import {
  confirmReturnedReportOrders,
  getReturnedReportOrders,
} from "./clientReturnedOrders";

const router = Router();
const reportController = new ReportController();
const clientApiReports = new ClientApiReportsController();

router
  .route("/reports")
  .post(
    isLoggedIn,
    isAutherized(
      [
        EmployeeRole.COMPANY_MANAGER,
        EmployeeRole.REPOSITORIY_EMPLOYEE,
        EmployeeRole.ACCOUNTANT,
        EmployeeRole.BRANCH_MANAGER,
      ],
      [
        Permission.CREATE_BRANCH_REPORT,
        Permission.CREATE_REPOSITORY_REPORT,
        Permission.CREATE_COMPANY_REPORT,
        Permission.CREATE_DELIVERY_AGENT_REPORT,
        Permission.CREATE_CLIENT_REPORT,
        Permission.CREATE_GOVERNMENT_REPORT,
      ],
    ),
    reportController.createReport,
  );

// «سحب لجميع المناديب»: delivery agents of the branch with orders ready for a report.
router.get(
  "/reports/delivery-agents/bulk-preview",
  isLoggedIn,
  isAutherized(
    [
      EmployeeRole.COMPANY_MANAGER,
      EmployeeRole.REPOSITORIY_EMPLOYEE,
      EmployeeRole.ACCOUNTANT,
      EmployeeRole.BRANCH_MANAGER,
    ],
    [Permission.CREATE_DELIVERY_AGENT_REPORT],
  ),
  reportController.deliveryAgentsBulkPreview,
  /*
        #swagger.tags = ['Reports Routes']
        #swagger.description = 'Delivery agents of the user branch (company managers and main-branch employees: branch_id, or their own) that have orders ready for a delivery agent report with these filters: per agent the orders count, total and paid amounts, and its delivery cost from the employees page. Reports are then created one by one with POST /reports.'
  */
);

// «سحب لجميع العملاء»: stores of the branch's clients with orders ready for a client report.
// Before a delivered company report: open loans to / amounts received from the company.
router.get(
  "/reports/company-loans-preview",
  isLoggedIn,
  isAutherized(
    [
      EmployeeRole.COMPANY_MANAGER,
      EmployeeRole.REPOSITORIY_EMPLOYEE,
      EmployeeRole.ACCOUNTANT,
      EmployeeRole.BRANCH_MANAGER,
    ],
    [Permission.CREATE_COMPANY_REPORT],
  ),
  reportController.companyLoansPreview,
  /*
    #swagger.tags = ['Reports']
    #swagger.description = 'Open loans to (loansTotal, deducted) and amounts received from (creditsTotal, added) the partner company, counted by its next delivered company report.'
    #swagger.parameters['company_id'] = {in: 'query', type: 'integer', required: true}
  */
);

router.get(
  "/reports/clients-bulk-preview",
  isLoggedIn,
  isAutherized(
    [
      EmployeeRole.COMPANY_MANAGER,
      EmployeeRole.REPOSITORIY_EMPLOYEE,
      EmployeeRole.ACCOUNTANT,
      EmployeeRole.BRANCH_MANAGER,
    ],
    [Permission.CREATE_CLIENT_REPORT],
  ),
  reportController.clientsBulkPreview,
  /*
        #swagger.tags = ['Reports Routes']
        #swagger.description = 'Stores of the clients of the user branch that have orders ready for a client report with these filters: per store the orders count, totals, the expected delivery cost from the clients / stores pages, the orders whose delivery cost would be 0 and the client open loans. Reports are then created one by one with POST /reports without delivery costs.'
  */
);

router.route("/reports").get(
  isLoggedIn,
  isAutherized([
    ...Object.values(AdminRole),
    ...Object.values(EmployeeRole),
    ...Object.values(ClientRole),
  ]),
  reportController.getAllReports,
  /*
        #swagger.tags = ['Reports Routes']
        #swagger.description = 'Receiving agents see only their assigned, unconfirmed, non-deleted client reports in their company. Their page size is capped at 100; totals use the same scope as the returned/ delivered report list.'

        #swagger.parameters['secondaryReportType'] = {
            in: 'query',
            description: 'Report subtype: DELIVERED (واصل) or RETURNED (راجع). For receiving agents this filters their assigned client reports.',
            required: false
        }

        #swagger.parameters['page'] = {
            in: 'query',
            description: 'Page Number',
            required: false
        }

        #swagger.parameters['size'] = {
            in: 'query',
            description: 'Page Size (Number of Items per Page) (Default: 10)',
            required: false
        }

        #swagger.parameters['sort'] = {
            in: 'query',
            description: 'Sort Query (Default: id:asc)',
            required: false
        }

        #swagger.parameters['start_date'] = {
            in: 'query',
            description: '',
            required: false
        }

        #swagger.parameters['end_date'] = {
            in: 'query',
            description: '',
            required: false
        }

        #swagger.parameters['client_id'] = {
            in: 'query',
            description: '',
            required: false
        }

        #swagger.parameters['store_id'] = {
            in: 'query',
            description: '',
            required: false
        }

        #swagger.parameters['repository_id'] = {
            in: 'query',
            description: '',
            required: false
        }

        #swagger.parameters['branch_id'] = {
            in: 'query',
            description: '',
            required: false
        }

        #swagger.parameters['delivery_agent_id'] = {
            in: 'query',
            description: '',
            required: false
        }

        #swagger.parameters['governorate'] = {
            in: 'query',
            description: '',
            required: false
        }

        #swagger.parameters['status'] = {
            in: 'query',
            description: '',
            required: false
        }

        #swagger.parameters['type'] = {
            in: 'query',
            description: '',
            required: false
        }type
    */
);

router.route("/reports/:reportID").get(
  isLoggedIn,
  isAutherized([
    ...Object.values(AdminRole),
    ...Object.values(EmployeeRole),
    ...Object.values(ClientRole),
  ]),
  reportController.getReport,
  /*
        #swagger.tags = ['Reports Routes']
    */
);

router.route("/reports/:reportID/receipt/pdf").get(
  isLoggedIn,
  isAutherized([
    ...Object.values(AdminRole),
    ...Object.values(EmployeeRole),
    ...Object.values(ClientRole),
  ]),
  reportController.getReportReceiptPDF,
  /*
        #swagger.tags = ['Reports Routes']
        #swagger.summary = 'Print an Arabic report receipt with a report-ID QR code'
        #swagger.parameters['reportID'] = { in: 'path', required: true, type: 'integer', minimum: 1 }
        #swagger.responses[200] = {
            description: 'A5 portrait receipt PDF. Supports CLIENT, BRANCH, DELIVERY_AGENT, COMPANY and REPOSITORY.',
            content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } }
        }
        #swagger.responses[400] = { description: 'Invalid report ID or unsupported report type' }
        #swagger.responses[401] = { description: 'Authentication required' }
        #swagger.responses[403] = { description: 'Report access is not permitted' }
        #swagger.responses[404] = { description: 'Report not found, deleted or outside the user scope' }
    */
);

router.route("/reports/:reportID/pdf").get(
  isLoggedIn,
  isAutherized([
    ...Object.values(AdminRole),
    ...Object.values(EmployeeRole),
    ...Object.values(ClientRole),
  ]),
  reportController.getReportPDF,
  /*
        #swagger.tags = ['Reports Routes']
    */
);

router.route("/reports/clients/:reportID/pdf").get(
  isLoggedIn,
  isAutherized([
    ...Object.values(AdminRole),
    ...Object.values(EmployeeRole),
    ...Object.values(ClientRole),
  ]),
  reportController.getReportClientsPDF,
  /*
        #swagger.tags = ['Reports Routes']
    */
);

router.route("/reports/merged-pdf").post(
  isLoggedIn,
  isAutherized([
    ...Object.values(AdminRole),
    ...Object.values(EmployeeRole),
    ...Object.values(ClientRole),
  ]),
  reportController.getReportsMergedPDF,
  /*
        #swagger.tags = ['Reports Routes']
        #swagger.description = 'Body {reportsIDs: number[]} (1–200). Returns the PDFs of these reports merged into one file, in the given order, with the same access checks as GET /reports/{reportID}/pdf.'
  */
);

router.route("/reports/pdf").post(
  isLoggedIn,
  isAutherized([
    ...Object.values(AdminRole),
    ...Object.values(EmployeeRole),
    ...Object.values(ClientRole),
  ]),
  reportController.getReportsReportPDF,
  /*
        #swagger.tags = ['Reports Routes']
    */
);

router.route("/reports/:reportID/deliver").patch(
  isLoggedIn,
  isAutherized([EmployeeRole.RECEIVING_AGENT]),
  reportController.deliverReport,
  /*
        #swagger.tags = ['Reports Routes']
        #swagger.summary = 'Record delivery and set the client report agent'
        #swagger.description = 'Requires an active RECEIVING_AGENT in the same company. The first delivery sets clientReport.agent to the authenticated employee; prior assignment is not required. No request body is required; only an empty object is accepted. Payment and confirmation are unchanged. Repeated calls preserve the first delivery time and agent.'
        #swagger.parameters['reportID'] = { in: 'path', required: true, type: 'integer', minimum: 1 }
        #swagger.responses[200] = {
            description: 'Delivery recorded, or the report was already delivered',
            schema: { status: 'success', data: { id: 123, status: 'UNPAID', confirmed: false, delivered: true, deliveredAt: '2026-11-04T12:00:00.000Z', clientReport: { receivingAgentId: 20, agent: { id: 20, name: 'مندوب الاستلام' } } } }
        }
        #swagger.responses[400] = { description: 'Invalid report ID or nonempty request body' }
        #swagger.responses[401] = { description: 'Authentication required' }
        #swagger.responses[403] = { description: 'Requires an active receiving agent with valid company context' }
        #swagger.responses[404] = { description: 'Report missing, deleted, not a client report, or outside the company' }
    */
);

// Client receives a returned report's orders one by one or all at once
router.get(
  "/reports/:reportID/returned-orders",
  isLoggedIn,
  isAutherized([ClientRole.CLIENT, EmployeeRole.CLIENT_ASSISTANT]),
  getReturnedReportOrders,
  /*
        #swagger.tags = ['Reports Routes']
        #swagger.description = 'The client\'s returned report: its returned orders with received=true once WITH_CLIENT.'
    */
);
router.post(
  "/reports/:reportID/returned-orders/confirm",
  isLoggedIn,
  isAutherized([ClientRole.CLIENT, EmployeeRole.CLIENT_ASSISTANT]),
  confirmReturnedReportOrders,
  /*
        #swagger.tags = ['Reports Routes']
        #swagger.description = 'Receive orders of a returned report: body {receipts: [receipt numbers or ids]} or {all: true}. They become WITH_CLIENT; when none is left the report is confirmed.'
        #swagger.requestBody = {required: true, content: {"application/json": {schema: {type: 'object', properties: {receipts: {type: 'array', items: {type: 'string'}}, all: {type: 'boolean'}}}}}}
    */
);

router.route("/reports/:reportID").patch(
  isLoggedIn,
  isAutherized([
    ...Object.values(AdminRole),
    ...Object.values(EmployeeRole),
    ...Object.values(ClientRole),
  ]),
  reportController.updateReport,
  /*
        #swagger.tags = ['Reports Routes']

        #swagger.requestBody = {
            required: true,
            content: {
                "application/json": {
                    "schema": { $ref: "#/components/schemas/ReportUpdateSchema" },
                    "examples": {
                        "ReportUpdateExample": { $ref: "#/components/examples/ReportUpdateExample" }
                    }
                }
            }
        }
    */
);

router.route("/reports/:reportID").delete(
  isLoggedIn,
  isAutherized(
    [EmployeeRole.COMPANY_MANAGER, AdminRole.ADMIN, AdminRole.ADMIN_ASSISTANT],
    [Permission.DELETE_DELIVERY_AGENT_REPORT],
  ),
  reportController.deleteReport,
  /*
        #swagger.tags = ['Reports Routes']
    */
);

router.route("/reports/:reportID/deactivate").patch(
  isLoggedIn,
  isAutherized([...Object.values(AdminRole), ...Object.values(EmployeeRole)]),
  reportController.deactivateReport,
  /*
        #swagger.tags = ['Reports Routes']
    */
);

router.route("/reports/:reportID/reactivate").patch(
  isLoggedIn,
  isAutherized(
    [EmployeeRole.COMPANY_MANAGER, AdminRole.ADMIN, AdminRole.ADMIN_ASSISTANT],
    [Permission.REACTIVE_REPORT],
  ),
  reportController.reactivateReport,
  /*
        #swagger.tags = ['Reports Routes']
    */
);

/* ------------------------------------------------------------------------------------ */
// Client developer API (x-api-key): the client's own reports.

router.get(
  "/client/reports",
  isApiClient,
  isAutherized([ClientRole.CLIENT]),
  clientApiReports.getReports,
  /*
        #swagger.tags = ['Client API']
        #swagger.description = 'The API key client reports, newest first. Query: page (1), size (20, max 100), secondary_type (DELIVERED | RETURNED), status (UNPAID | PAID), confirmed (true | false), store_id, start_date, end_date (YYYY-MM-DD, by creation date).'
  */
);

router.get(
  "/client/reports/:reportID",
  isApiClient,
  isAutherized([ClientRole.CLIENT]),
  clientApiReports.getReport,
  /*
        #swagger.tags = ['Client API']
        #swagger.description = 'One of the API key client reports with its amounts and url (public link to the PDF, null until stored).'
  */
);

router.get(
  "/client/reports/:reportID/pdf",
  isApiClient,
  isAutherized([ClientRole.CLIENT]),
  clientApiReports.getReportPDF,
  /*
        #swagger.tags = ['Client API']
        #swagger.description = 'The report PDF (application/pdf).'
  */
);

router.patch(
  "/client/reports/:reportID/confirm",
  isApiClient,
  isAutherized([ClientRole.CLIENT]),
  clientApiReports.confirmReport,
  /*
        #swagger.tags = ['Client API']
        #swagger.description = 'Confirms receipt of the report (confirmed: true). Cannot be undone; confirming again returns success with alreadyConfirmed: true.'
  */
);

export default router;
