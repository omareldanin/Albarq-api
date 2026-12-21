"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
// import { Role } from "@prisma/client";
// import { isAutherized } from "../../middlewares/isAutherized.middleware";
const client_1 = require("@prisma/client");
const isAutherized_1 = require("../../middlewares/isAutherized");
const isLoggedIn_1 = require("../../middlewares/isLoggedIn");
const isApiClient_1 = require("../../middlewares/isApiClient");
const clientApiReports_1 = require("./clientApiReports");
const reports_controller_1 = require("./reports.controller");
const clientReturnedOrders_1 = require("./clientReturnedOrders");
const router = (0, express_1.Router)();
const reportController = new reports_controller_1.ReportController();
const clientApiReports = new clientApiReports_1.ClientApiReportsController();
router
    .route("/reports")
    .post(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    client_1.EmployeeRole.COMPANY_MANAGER,
    client_1.EmployeeRole.REPOSITORIY_EMPLOYEE,
    client_1.EmployeeRole.ACCOUNTANT,
    client_1.EmployeeRole.BRANCH_MANAGER,
], [
    client_1.Permission.CREATE_BRANCH_REPORT,
    client_1.Permission.CREATE_REPOSITORY_REPORT,
    client_1.Permission.CREATE_COMPANY_REPORT,
    client_1.Permission.CREATE_DELIVERY_AGENT_REPORT,
    client_1.Permission.CREATE_CLIENT_REPORT,
    client_1.Permission.CREATE_GOVERNMENT_REPORT,
]), reportController.createReport);
// «سحب لجميع المناديب»: delivery agents of the branch with orders ready for a report.
router.get("/reports/delivery-agents/bulk-preview", isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    client_1.EmployeeRole.COMPANY_MANAGER,
    client_1.EmployeeRole.REPOSITORIY_EMPLOYEE,
    client_1.EmployeeRole.ACCOUNTANT,
    client_1.EmployeeRole.BRANCH_MANAGER,
], [client_1.Permission.CREATE_DELIVERY_AGENT_REPORT]), reportController.deliveryAgentsBulkPreview);
// «سحب لجميع العملاء»: stores of the branch's clients with orders ready for a client report.
// Before a delivered company report: open loans to / amounts received from the company.
router.get("/reports/company-loans-preview", isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    client_1.EmployeeRole.COMPANY_MANAGER,
    client_1.EmployeeRole.REPOSITORIY_EMPLOYEE,
    client_1.EmployeeRole.ACCOUNTANT,
    client_1.EmployeeRole.BRANCH_MANAGER,
], [client_1.Permission.CREATE_COMPANY_REPORT]), reportController.companyLoansPreview);
router.get("/reports/clients-bulk-preview", isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    client_1.EmployeeRole.COMPANY_MANAGER,
    client_1.EmployeeRole.REPOSITORIY_EMPLOYEE,
    client_1.EmployeeRole.ACCOUNTANT,
    client_1.EmployeeRole.BRANCH_MANAGER,
], [client_1.Permission.CREATE_CLIENT_REPORT]), reportController.clientsBulkPreview);
router.route("/reports").get(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    ...Object.values(client_1.AdminRole),
    ...Object.values(client_1.EmployeeRole),
    ...Object.values(client_1.ClientRole),
]), reportController.getAllReports);
router.route("/reports/:reportID").get(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    ...Object.values(client_1.AdminRole),
    ...Object.values(client_1.EmployeeRole),
    ...Object.values(client_1.ClientRole),
]), reportController.getReport);
router.route("/reports/:reportID/receipt/pdf").get(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    ...Object.values(client_1.AdminRole),
    ...Object.values(client_1.EmployeeRole),
    ...Object.values(client_1.ClientRole),
]), reportController.getReportReceiptPDF);
router.route("/reports/:reportID/pdf").get(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    ...Object.values(client_1.AdminRole),
    ...Object.values(client_1.EmployeeRole),
    ...Object.values(client_1.ClientRole),
]), reportController.getReportPDF);
router.route("/reports/clients/:reportID/pdf").get(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    ...Object.values(client_1.AdminRole),
    ...Object.values(client_1.EmployeeRole),
    ...Object.values(client_1.ClientRole),
]), reportController.getReportClientsPDF);
router.route("/reports/merged-pdf").post(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    ...Object.values(client_1.AdminRole),
    ...Object.values(client_1.EmployeeRole),
    ...Object.values(client_1.ClientRole),
]), reportController.getReportsMergedPDF);
router.route("/reports/pdf").post(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    ...Object.values(client_1.AdminRole),
    ...Object.values(client_1.EmployeeRole),
    ...Object.values(client_1.ClientRole),
]), reportController.getReportsReportPDF);
router.route("/reports/:reportID/deliver").patch(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([client_1.EmployeeRole.RECEIVING_AGENT]), reportController.deliverReport);
// Client receives a returned report's orders one by one or all at once
router.get("/reports/:reportID/returned-orders", isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT, client_1.EmployeeRole.CLIENT_ASSISTANT]), clientReturnedOrders_1.getReturnedReportOrders);
router.post("/reports/:reportID/returned-orders/confirm", isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT, client_1.EmployeeRole.CLIENT_ASSISTANT]), clientReturnedOrders_1.confirmReturnedReportOrders);
router.route("/reports/:reportID").patch(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    ...Object.values(client_1.AdminRole),
    ...Object.values(client_1.EmployeeRole),
    ...Object.values(client_1.ClientRole),
]), reportController.updateReport);
router.route("/reports/:reportID").delete(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([client_1.EmployeeRole.COMPANY_MANAGER, client_1.AdminRole.ADMIN, client_1.AdminRole.ADMIN_ASSISTANT], [client_1.Permission.DELETE_DELIVERY_AGENT_REPORT]), reportController.deleteReport);
router.route("/reports/:reportID/deactivate").patch(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([...Object.values(client_1.AdminRole), ...Object.values(client_1.EmployeeRole)]), reportController.deactivateReport);
router.route("/reports/:reportID/reactivate").patch(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([client_1.EmployeeRole.COMPANY_MANAGER, client_1.AdminRole.ADMIN, client_1.AdminRole.ADMIN_ASSISTANT], [client_1.Permission.REACTIVE_REPORT]), reportController.reactivateReport);
/* ------------------------------------------------------------------------------------ */
// Client developer API (x-api-key): the client's own reports.
router.get("/client/reports", isApiClient_1.isApiClient, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT]), clientApiReports.getReports);
router.get("/client/reports/:reportID", isApiClient_1.isApiClient, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT]), clientApiReports.getReport);
router.get("/client/reports/:reportID/pdf", isApiClient_1.isApiClient, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT]), clientApiReports.getReportPDF);
router.patch("/client/reports/:reportID/confirm", isApiClient_1.isApiClient, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT]), clientApiReports.confirmReport);
exports.default = router;
//# sourceMappingURL=reports.routes.js.map