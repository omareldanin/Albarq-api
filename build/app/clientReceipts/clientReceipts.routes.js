"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RECEIPTS_PERMISSION_COMPANY_ID = void 0;
const client_1 = require("@prisma/client");
const express_1 = require("express");
const AppError_1 = require("../../lib/AppError");
const isAutherized_1 = require("../../middlewares/isAutherized");
const isLoggedIn_1 = require("../../middlewares/isLoggedIn");
const clientReceipts_controller_1 = require("./clientReceipts.controller");
const router = (0, express_1.Router)();
const clientReceiptController = new clientReceipts_controller_1.ClientReceiptController();
/** Albarq: its employees need the CREATE_RECEIPTS permission (the company manager always can). */
exports.RECEIPTS_PERMISSION_COMPANY_ID = 16;
const canCreateReceiptsByRole = (0, isAutherized_1.isAutherized)([
    client_1.EmployeeRole.COMPANY_MANAGER,
    client_1.EmployeeRole.BRANCH_MANAGER,
    client_1.EmployeeRole.DATA_ENTRY,
    client_1.EmployeeRole.ACCOUNTANT,
    client_1.ClientRole.CLIENT,
    client_1.EmployeeRole.CLIENT_ASSISTANT,
]);
const canCreateReceipts = (req, res, next) => {
    const user = res.locals.user;
    // Clients and their assistants keep access in every company.
    const isClientSide = user.role === client_1.ClientRole.CLIENT || user.role === client_1.EmployeeRole.CLIENT_ASSISTANT;
    if (!isClientSide && Number(user.companyID) === exports.RECEIPTS_PERMISSION_COMPANY_ID) {
        if (user.role === client_1.EmployeeRole.COMPANY_MANAGER ||
            user.permissions?.includes(client_1.Permission.CREATE_RECEIPTS)) {
            return next();
        }
        return next(new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403));
    }
    return canCreateReceiptsByRole(req, res, next);
};
router
    .route("/generate-receipts")
    .post(isLoggedIn_1.isLoggedIn, canCreateReceipts, clientReceiptController.createReceipts);
exports.default = router;
//# sourceMappingURL=clientReceipts.routes.js.map