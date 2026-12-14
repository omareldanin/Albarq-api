"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const client_1 = require("@prisma/client");
const isAutherized_1 = require("../../middlewares/isAutherized");
const isLoggedIn_1 = require("../../middlewares/isLoggedIn");
const isApiClient_1 = require("../../middlewares/isApiClient");
const clientApiChats_1 = require("./clientApiChats");
const messages_controller_1 = require("./messages.controller");
const chatSecurity_1 = require("../../lib/chatSecurity");
const router = (0, express_1.Router)();
const messageController = new messages_controller_1.MessagesController();
router
    .route("/send-message")
    .post(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    client_1.EmployeeRole.COMPANY_MANAGER,
    client_1.EmployeeRole.BRANCH_MANAGER,
    client_1.EmployeeRole.ACCOUNT_MANAGER,
    client_1.EmployeeRole.DATA_ENTRY,
    client_1.EmployeeRole.INQUIRY_EMPLOYEE,
    client_1.EmployeeRole.DELIVERY_AGENT,
    client_1.EmployeeRole.CLIENT_ASSISTANT,
    client_1.EmployeeRole.EMPLOYEE_CLIENT_ASSISTANT,
    client_1.ClientRole.CLIENT,
]), chatSecurity_1.chatImageUpload, messageController.sendMessage);
router
    .route("/chats")
    .get(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    client_1.EmployeeRole.COMPANY_MANAGER,
    client_1.EmployeeRole.BRANCH_MANAGER,
    client_1.EmployeeRole.ACCOUNT_MANAGER,
    client_1.EmployeeRole.DATA_ENTRY,
    client_1.EmployeeRole.INQUIRY_EMPLOYEE,
    client_1.EmployeeRole.REPOSITORIY_EMPLOYEE,
    client_1.EmployeeRole.DELIVERY_AGENT,
    client_1.EmployeeRole.CLIENT_ASSISTANT,
    client_1.EmployeeRole.EMPLOYEE_CLIENT_ASSISTANT,
    client_1.ClientRole.CLIENT,
]), messageController.getUserChatStatics);
router
    .route("/chats/messages")
    .get(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    client_1.EmployeeRole.COMPANY_MANAGER,
    client_1.EmployeeRole.BRANCH_MANAGER,
    client_1.EmployeeRole.ACCOUNT_MANAGER,
    client_1.EmployeeRole.DATA_ENTRY,
    client_1.EmployeeRole.INQUIRY_EMPLOYEE,
    client_1.EmployeeRole.DELIVERY_AGENT,
    client_1.EmployeeRole.CLIENT_ASSISTANT,
    client_1.EmployeeRole.EMPLOYEE_CLIENT_ASSISTANT,
    client_1.ClientRole.CLIENT,
]), messageController.getUserChatMessages);
router
    .route("/chats/markAllSeen")
    .patch(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    client_1.EmployeeRole.COMPANY_MANAGER,
    client_1.EmployeeRole.BRANCH_MANAGER,
    client_1.EmployeeRole.ACCOUNT_MANAGER,
    client_1.EmployeeRole.DATA_ENTRY,
    client_1.EmployeeRole.INQUIRY_EMPLOYEE,
    client_1.EmployeeRole.DELIVERY_AGENT,
    client_1.EmployeeRole.CLIENT_ASSISTANT,
    client_1.EmployeeRole.EMPLOYEE_CLIENT_ASSISTANT,
    client_1.ClientRole.CLIENT,
]), messageController.markAllSeen);
router
    .route("/chats/deleteAll")
    .post(isLoggedIn_1.isLoggedIn, (0, isAutherized_1.isAutherized)([
    client_1.EmployeeRole.COMPANY_MANAGER,
    client_1.EmployeeRole.BRANCH_MANAGER,
    client_1.EmployeeRole.ACCOUNT_MANAGER,
    client_1.EmployeeRole.DATA_ENTRY,
    client_1.EmployeeRole.INQUIRY_EMPLOYEE,
    client_1.EmployeeRole.DELIVERY_AGENT,
    client_1.EmployeeRole.CLIENT_ASSISTANT,
    client_1.EmployeeRole.EMPLOYEE_CLIENT_ASSISTANT,
    client_1.ClientRole.CLIENT,
]), messageController.deleteMessages);
/* ------------------------------------------------------------------------------------ */
// Client developer API (x-api-key): chats of the client's orders. New messages also arrive
// live on the socket.io namespace /client-api.
const clientApiChats = new clientApiChats_1.ClientApiChatsController();
router.get("/client/chats", isApiClient_1.isApiClient, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT]), clientApiChats.getChats);
router.get("/client/chats/:orderID/messages", isApiClient_1.isApiClient, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT]), clientApiChats.getMessages);
router.post("/client/chats/:orderID/messages", isApiClient_1.isApiClient, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT]), chatSecurity_1.chatImageUpload, clientApiChats.sendMessage);
router.patch("/client/chats/:orderID/seen", isApiClient_1.isApiClient, (0, isAutherized_1.isAutherized)([client_1.ClientRole.CLIENT]), clientApiChats.markSeen);
exports.default = router;
//# sourceMappingURL=messages.routes.js.map