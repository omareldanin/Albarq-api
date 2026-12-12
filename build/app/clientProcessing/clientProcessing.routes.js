"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const client_1 = require("@prisma/client");
const express_1 = require("express");
const isAutherized_1 = require("../../middlewares/isAutherized");
const isLoggedIn_1 = require("../../middlewares/isLoggedIn");
const clientProcessing_controller_1 = require("./clientProcessing.controller");
const router = (0, express_1.Router)();
const controller = new clientProcessing_controller_1.ClientProcessingController();
// Separate from PATCH /orders/:id so client processing never runs the shared order update.
router.get("/client-processing/orders", isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT]), controller.getOrders
/*
  #swagger.tags = ['Client Processing']
  #swagger.description = 'The client\'s orders with status PROCESSING. state=pending lists not processed orders, state=processed lists processed or confirmed ones (with the latest client processing). counts has both totals.'
  #swagger.parameters['state'] = {in: 'query', type: 'string', enum: ['pending', 'processed'], default: 'pending'}
  #swagger.parameters['page'] = {in: 'query', type: 'integer', default: 1}
  #swagger.parameters['size'] = {in: 'query', type: 'integer', default: 10, maximum: 50}
*/
);
router.patch("/client-processing/orders/:orderID", isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT]), controller.processOrder
/*
  #swagger.tags = ['Client Processing']
  #swagger.description = 'Client processes an order in PROCESSING: sets processingStatus=processed and clientNotes, then adds an ORDER_PROCESS timeline entry and notifies the delivery agent and inquiry employees. CHANGE_PHONE does not change the numbers: it saves pendingPhone and asks the order\'s inquiry employees (or else its branch / company managers) to approve it. The order status is not changed.'
  #swagger.requestBody = {required: true, content: {"application/json": {schema: {type: 'object', required: ['action'], properties: {action: {type: 'string', enum: ['CONTACTED_REDELIVER', 'CONTACT_WHATSAPP', 'SEND_SMS', 'CHANGE_PHONE', 'OTHER']}, note: {type: 'string', maxLength: 300, description: 'Required for OTHER'}, phone: {type: 'string', description: 'Required for CHANGE_PHONE, 07XXXXXXXXX'}}}}}}
  #swagger.responses[400] = {description: 'Order is not in PROCESSING, or invalid phone'}
  #swagger.responses[409] = {description: 'Order status changed meanwhile'}
*/
);
router.patch("/client-processing/orders/:orderID/phone-change", isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([client_1.EmployeeRole.INQUIRY_EMPLOYEE, client_1.EmployeeRole.COMPANY_MANAGER, client_1.EmployeeRole.BRANCH_MANAGER]), controller.reviewPhoneChange
/*
  #swagger.tags = ['Client Processing']
  #swagger.description = 'Approve or refuse the new phone number a client asked for (pendingPhone). Allowed for the order\'s inquiry employees, company managers and the branch manager of the order or client branch. Approve: the number becomes the first phone and the delivery agent and client are notified. Refuse: the order goes back to processingStatus=not_processed and the client is notified.'
  #swagger.requestBody = {required: true, content: {"application/json": {schema: {type: 'object', required: ['decision'], properties: {decision: {type: 'string', enum: ['approve', 'reject']}, reason: {type: 'string', maxLength: 200}}}}}}
  #swagger.responses[403] = {description: 'Not one of the order\'s reviewers'}
  #swagger.responses[409] = {description: 'No pending phone change (already reviewed or replaced)'}
*/
);
exports.default = router;
//# sourceMappingURL=clientProcessing.routes.js.map