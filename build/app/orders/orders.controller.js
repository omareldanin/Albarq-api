"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OrdersController = void 0;
const db_1 = require("../../database/db");
const catchAsync_1 = require("../../lib/catchAsync");
const orders_dto_1 = require("./orders.dto");
const orders_service_1 = require("./orders.service");
const employees_repository_1 = require("../employees/employees.repository");
const orders_responses_1 = require("./orders.responses");
const AppError_1 = require("../../lib/AppError");
const orders_repository_1 = require("./orders.repository");
const generateReceipts_1 = require("./helpers/generateReceipts");
const locations_repository_1 = require("../locations/locations.repository");
const generateOrdersReport_1 = require("./helpers/generateOrdersReport");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const csv_parser_1 = __importDefault(require("csv-parser"));
const ExcelJS = __importStar(require("exceljs"));
const receivingAgentManager_1 = require("./receivingAgentManager");
const returnsRepository_1 = require("./returnsRepository");
const XlsxPopulate = require("xlsx-populate");
const employeesRepository = new employees_repository_1.EmployeesRepository();
const ordersService = new orders_service_1.OrdersService();
const ordersRepository = new orders_repository_1.OrdersRepository();
/**
 * «إظهار المبالغ» of the client the user sees statistics for (clients and their
 * assistants). Staff always see amounts.
 */
const clientShowAmounts = async (user) => {
    const clientId = user.role === "CLIENT"
        ? user.id
        : user.role === "CLIENT_ASSISTANT"
            ? user.clientId
            : undefined;
    if (!clientId)
        return true;
    const client = await db_1.prisma.client.findUnique({
        where: { id: clientId },
        select: { showAmounts: true },
    });
    return client?.showAmounts ?? true;
};
/**
 * Orders list query params → filters. Shared by the list and its PDF export, so «تصدير كل
 * النتائج» exports exactly the orders the list shows.
 */
const ordersFiltersInput = (query) => ({
    clientID: query.client_id,
    deliveryAgentID: query.delivery_agent_id,
    receivingAgentID: query.receiving_agent_id,
    companyID: query.company_id,
    automaticUpdateID: query.automatic_update_id,
    search: query.search,
    sort: query.sort,
    page: query.page,
    size: query.size,
    confirmed: query.confirmed,
    startDate: query.start_date,
    endDate: query.end_date,
    startDeliveryDate: query.delivery_start_date,
    endDeliveryDate: query.delivery_end_date,
    deliveryDate: query.delivery_date,
    statusUpdatedFrom: query.status_updated_from,
    statusUpdatedTo: query.status_updated_to,
    governorate: query.governorate,
    statuses: query.statuses,
    status: query.status,
    reportSecondaryStatus: query.reportSecondaryStatus,
    deliveryType: query.delivery_type,
    storeID: query.store_id,
    repositoryID: query.repository_id,
    branchID: query.branch_id,
    productID: query.product_id,
    locationID: query.location_id,
    receiptNumber: query.receipt_number,
    receiptNumbers: query.receipt_numbers,
    recipientName: query.recipient_name,
    recipientPhone: query.recipient_phone,
    recipientAddress: query.recipient_address,
    clientReport: query.client_report,
    repositoryReport: query.repository_report,
    branchReport: query.branch_report,
    deliveryAgentReport: query.delivery_agent_report,
    governorateReport: query.governorate_report,
    companyReport: query.company_report,
    notes: query.notes,
    deleted: query.deleted,
    notForwared: query.notForwared,
    forwarededTo: query.forwarededTo,
    orderID: query.order_id,
    minified: query.minified,
    forChilds: query.forChilds,
    forMobile: query.for_mobile,
    forwarded: query.forwarded,
    forwardedByID: query.forwarded_by_id,
    forwardedFromID: query.forwarded_from_id,
    processed: query.processed,
    processingStatus: query.processingStatus,
    secondaryStatus: query.secondaryStatus,
    clientOrderReceiptId: query.clientOrderReceiptId,
    printed: query.printed,
    removeRepeated: query.removeRepeated,
    delivered: query.delivered,
    orderType: query.orderType,
    updateBy: query.updated_by,
    createdBy: query.created_by,
    forwarededForReport: query.forwarededForReport,
    limit: query.limit,
    branch_report_for_report: query.branch_report_for_report,
});
/**
 * Orders counted on the client-reports "stores" table (GET /orders/getByStore):
 * delivered / partially returned / replaced, confirmed, not deleted, not yet in
 * a delivered client report, and belonging to (or forwarded from) the company.
 * Shared with GET /orders/getByStore/orders so a store's order list always
 * matches its row on that table.
 */
const getStoresOrdersWhere = async (query, loggedInUser) => {
    const { receivingAgentId, clientId, storeId } = query;
    let inquiryClientsIDs = undefined;
    if (receivingAgentId) {
        const inquiryEmployeeStuff = await employeesRepository.getInquiryEmployeeStuff({
            employeeID: +receivingAgentId,
        });
        inquiryClientsIDs =
            inquiryEmployeeStuff.inquiryClients &&
                inquiryEmployeeStuff.inquiryClients.length > 0
                ? inquiryEmployeeStuff.inquiryClients
                : undefined;
    }
    return {
        AND: [
            { clientId: clientId ? +clientId : { in: inquiryClientsIDs } },
            { storeId: storeId ? +storeId : { in: inquiryClientsIDs } },
            { status: { in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"] } },
            {
                deleted: false,
            },
            {
                confirmed: true,
            },
            {
                OR: [
                    {
                        companyId: loggedInUser.companyID,
                    },
                    {
                        forwardedFromId: loggedInUser.companyID,
                    },
                ],
            },
            {
                hasDeliveredClientReport: false,
            },
        ],
    };
};
class OrdersController {
    /** Returns warehouse employee: agents or branches of a home card. */
    getReturnsRepositoryGroups = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const status = returnsRepository_1.returnsGroupStatusSchema.parse(req.query.status);
        const data = await (0, returnsRepository_1.getReturnsGroups)(res.locals.user, status);
        res.status(200).json({ status: "success", data });
    });
    /** Returns warehouse employee: the orders of a home card (or group). */
    getReturnsRepositoryOrders = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const query = returnsRepository_1.returnsOrdersQuerySchema.parse(req.query);
        const data = await (0, returnsRepository_1.getReturnsOrders)(res.locals.user, query);
        res.status(200).json({ status: "success", data });
    });
    getReceivingManagerAgents = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const status = receivingAgentManager_1.managerStatusSchema.parse(req.query.status);
        const data = await (0, receivingAgentManager_1.getReceivingManagerAgents)(res.locals.user, status);
        res.status(200).json({ status: "success", data });
    });
    getReceivingManagerClients = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const status = receivingAgentManager_1.managerGroupStatusSchema.parse(req.query.status);
        const agentId = orders_dto_1.ReceivingManagerAgentFilterSchema.parse(req.query.receiving_agent_id);
        const data = await (0, receivingAgentManager_1.getReceivingManagerClients)(res.locals.user, status, agentId);
        res.status(200).json({ status: "success", data });
    });
    createOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        let orderOrOrders;
        if (Array.isArray(req.body)) {
            orderOrOrders = req.body.map((order) => orders_dto_1.OrderCreateSchema.parse(order));
        }
        else {
            orderOrOrders = orders_dto_1.OrderCreateSchema.parse(req.body);
        }
        const createdOrderOrOrders = await ordersService.createOrder({
            loggedInUser: loggedInUser,
            orderOrOrdersData: orderOrOrders,
        });
        res.status(200).json({
            status: "success",
            data: createdOrderOrOrders,
        });
    });
    createPaperOrderOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const createdOrder = await ordersService.createPaperOrder({
            loggedInUser: loggedInUser,
            receiptNumber: req.body.receipt_number,
            storeId: req.body.storeId,
        });
        res.status(200).json({
            status: "success",
            data: createdOrder,
        });
    });
    getAllOrders = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const filters = orders_dto_1.OrdersFiltersSchema.parse(ordersFiltersInput(req.query));
        const { orders, ordersMetaData, page, pagesCount } = await ordersService.getAllOrders({
            loggedInUser: loggedInUser,
            filters: filters,
        });
        // The query filter (`where`) is not sent: it showed the server's internal scoping rules
        // and ids to every user, and no screen uses it.
        res.status(200).json({
            status: "success",
            page: page,
            pagesCount: pagesCount,
            data: {
                ordersMetaData: ordersMetaData,
                orders: orders,
            },
        });
    });
    getBranchsOrdersCount = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const filters = orders_dto_1.OrdersFiltersSchema.parse({
            clientID: req.query.client_id,
            deliveryAgentID: req.query.delivery_agent_id,
            companyID: req.query.company_id,
            automaticUpdateID: req.query.automatic_update_id,
            search: req.query.search,
            sort: req.query.sort,
            page: req.query.page,
            size: req.query.size,
            confirmed: req.query.confirmed,
            startDate: req.query.start_date,
            endDate: req.query.end_date,
            startDeliveryDate: req.query.delivery_start_date,
            endDeliveryDate: req.query.delivery_end_date,
            deliveryDate: req.query.delivery_date,
            statusUpdatedFrom: req.query.status_updated_from,
            statusUpdatedTo: req.query.status_updated_to,
            governorate: req.query.governorate,
            statuses: req.query.statuses,
            status: req.query.status,
            deliveryType: req.query.delivery_type,
            storeID: req.query.store_id,
            repositoryID: req.query.repository_id,
            branchID: req.query.branch_id,
            productID: req.query.product_id,
            locationID: req.query.location_id,
            receiptNumber: req.query.receipt_number,
            receiptNumbers: req.query.receipt_numbers,
            recipientName: req.query.recipient_name,
            recipientPhone: req.query.recipient_phone,
            recipientAddress: req.query.recipient_address,
            clientReport: req.query.client_report,
            repositoryReport: req.query.repository_report,
            branchReport: req.query.branch_report,
            deliveryAgentReport: req.query.delivery_agent_report,
            governorateReport: req.query.governorate_report,
            companyReport: req.query.company_report,
            notes: req.query.notes,
            deleted: req.query.deleted,
            notForwared: req.query.notForwared,
            forwarededTo: req.query.forwarededTo,
            orderID: req.query.order_id,
            minified: req.query.minified,
            forChilds: req.query.forChilds,
            forMobile: req.query.for_mobile,
            forwarded: req.query.forwarded,
            forwardedByID: req.query.forwarded_by_id,
            forwardedFromID: req.query.forwarded_from_id,
            processed: req.query.processed,
            processingStatus: req.query.processingStatus,
            secondaryStatus: req.query.secondaryStatus,
            clientOrderReceiptId: req.query.clientOrderReceiptId,
            printed: req.query.printed,
            removeRepeated: req.query.removeRepeated,
            delivered: req.query.delivered,
            orderType: req.query.orderType,
            updateBy: req.query.updated_by,
            createdBy: req.query.created_by,
            forwarededForReport: req.query.forwarededForReport,
        });
        const { results } = await ordersService.getBranchsOrdersCount({
            loggedInUser: loggedInUser,
            filters: filters,
        });
        res.status(200).json({
            status: "success",
            data: results,
        });
    });
    getAllOrdersApiKey = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const filters = orders_dto_1.OrdersFiltersSchema.parse({
            search: req.query.search,
            sort: req.query.sort,
            page: req.query.page,
            size: req.query.size,
            confirmed: req.query.confirmed,
            startDate: req.query.start_date,
            endDate: req.query.end_date,
            startDeliveryDate: req.query.delivery_start_date,
            endDeliveryDate: req.query.delivery_end_date,
            deliveryDate: req.query.delivery_date,
            statusUpdatedFrom: req.query.status_updated_from,
            statusUpdatedTo: req.query.status_updated_to,
            governorate: req.query.governorate,
            statuses: req.query.statuses,
            status: req.query.status,
            deliveryType: req.query.delivery_type,
            storeID: req.query.store_id,
            locationID: req.query.location_id,
            receiptNumber: req.query.receipt_number,
            receiptNumbers: req.query.receipt_numbers,
            recipientName: req.query.recipient_name,
            recipientPhone: req.query.recipient_phone,
            recipientAddress: req.query.recipient_address,
            clientReport: req.query.client_report,
            orderID: req.query.order_id,
            printed: req.query.printed,
        });
        const { orders, ordersMetaData, page, pagesCount } = await ordersService.getAllOrdersApiKey({
            loggedInUser: loggedInUser,
            filters: filters,
        });
        res.status(200).json({
            status: "success",
            page: page,
            pagesCount: pagesCount,
            data: {
                ordersMetaData: ordersMetaData,
                orders: orders,
            },
        });
    });
    getRepositoryOrders = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { client_id, size, page, store_id, repository_id, to_repository_id, governorate, secondaryStatus, status, getIncoming, getOutComing, branchId, forChilds, forwarded_from_id, forOutPut, } = req.query;
        const loggedInUser = res.locals.user;
        let forwardedBranchId = undefined;
        const user = await db_1.prisma.employee.findUnique({
            where: {
                id: loggedInUser.id,
            },
            select: {
                branch: {
                    select: {
                        id: true,
                        repositories: {
                            select: {
                                id: true,
                                type: true,
                                name: true,
                                mainRepository: true,
                            },
                        },
                    },
                },
            },
        });
        const exportRepo = user?.branch?.repositories.find((repo) => repo.type === "EXPORT");
        const returnRepo = user?.branch?.repositories.find((repo) => repo.type === "RETURN");
        if (!user) {
            throw new AppError_1.AppError("حسابك غير موجود", 404);
        }
        if (!exportRepo && status !== "RETURNED") {
            throw new AppError_1.AppError("لا يوجد مخزن وارد للفرع الخاص بك ", 404);
        }
        if (!returnRepo && status === "RETURNED") {
            throw new AppError_1.AppError("لا يوجد مخزن راوجع للفرع الخاص بك ", 404);
        }
        if (to_repository_id && forOutPut === "true") {
            const branch = await db_1.prisma.branch.findFirst({
                where: {
                    companyId: loggedInUser.companyID,
                    repositories: {
                        some: {
                            id: +to_repository_id,
                        },
                    },
                },
            });
            forwardedBranchId = branch?.id;
        }
        if (loggedInUser.role === "BRANCH_MANAGER" &&
            !repository_id &&
            getIncoming) {
            throw res.status(200).json({
                status: "success",
                data: {
                    count: 0,
                    pageCount: 0,
                    currentPage: 0,
                    orders: [],
                },
            });
        }
        const pageNumber = page ? +page : 1;
        const pageSize = size ? +size : 10;
        let resolvedRepositoryId = getOutComing && to_repository_id
            ? Number(to_repository_id)
            : getOutComing
                ? undefined
                : repository_id
                    ? Number(repository_id)
                    : secondaryStatus === "IN_CAR"
                        ? undefined
                        : status === "RETURNED"
                            ? returnRepo?.id
                            : exportRepo?.id;
        const resolvedForwardedRepo = getOutComing
            ? returnRepo?.id
            : getIncoming && to_repository_id
                ? Number(to_repository_id)
                : getIncoming
                    ? undefined
                    : secondaryStatus === "IN_CAR"
                        ? exportRepo?.id
                        : undefined;
        const resolvedBranchId = secondaryStatus === "IN_REPOSITORY"
            ? undefined
            : !getIncoming && branchId
                ? +branchId
                : undefined;
        const resolvedClient = secondaryStatus === "IN_REPOSITORY" && branchId
            ? { branchId: +branchId }
            : forwardedBranchId && loggedInUser.mainRepository
                ? { branchId: +forwardedBranchId }
                : undefined;
        const resolvedStatus = status === "RETURNED"
            ? { in: ["RETURNED", "PARTIALLY_RETURNED", "REPLACED"] }
            : status;
        if (forOutPut === "true" && secondaryStatus === "SEND_TO_COMPANY") {
            resolvedRepositoryId = undefined;
        }
        let where = {
            OR: forOutPut === "true" && secondaryStatus === "SEND_TO_COMPANY"
                ? [
                    {
                        forwardedFromId: loggedInUser.companyID,
                    },
                ]
                : forwarded_from_id
                    ? [
                        {
                            companyId: loggedInUser.companyID,
                            forwardedFromId: forwarded_from_id
                                ? +forwarded_from_id
                                : undefined,
                        },
                    ]
                    : [
                        {
                            companyId: loggedInUser.companyID,
                        },
                        {
                            forwardedFromId: loggedInUser.companyID,
                        },
                    ],
            deleted: false,
            repositoryId: resolvedRepositoryId,
            forwardedRepo: resolvedForwardedRepo,
            secondaryStatus: secondaryStatus,
            status: resolvedStatus,
            storeId: store_id ? Number(store_id) : undefined,
            clientId: client_id ? Number(client_id) : undefined,
            client: resolvedClient,
            governorate: governorate ? governorate : undefined,
            forwardedBranchId: getIncoming && branchId ? +branchId : undefined,
            branchId: resolvedBranchId,
            CustomerOutput: forOutPut === "true" && store_id
                ? {
                    none: {
                        repositoryId: resolvedRepositoryId,
                        storeId: store_id ? Number(store_id) : undefined,
                    },
                }
                : undefined,
            repository: forChilds === "true"
                ? {
                    branch: {
                        parentBranchId: loggedInUser.branchId,
                    },
                }
                : forChilds === "false"
                    ? {
                        branch: {
                            parentBranchId: { equals: null },
                        },
                    }
                    : undefined,
        };
        const results = await db_1.prisma.order.findManyPaginated({
            where,
            orderBy: {
                updatedAt: "desc",
            },
            select: orders_responses_1.orderSelect,
        }, {
            page: pageNumber,
            size: pageSize,
            withCount: true,
        });
        const newData = results.data.map((order) => (0, orders_responses_1.orderReform)(order));
        res.status(200).json({
            status: "success",
            pagesCount: results.pagesCount,
            data: {
                count: results.dataCount,
                pageCount: results.pagesCount,
                currentPage: results.currentPage,
                orders: newData,
            },
        });
    });
    getOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const order = await ordersService.getOrder({
            params: params,
            loggedInUser,
        });
        const orderTimeline = await ordersService.getOrderTimeline({
            params: { orderID: order?.id },
            filters: {},
            loggedInUser,
        });
        const orderInquiryEmployees = await ordersService.getOrderInquiryEmployees({
            params: { orderID: order?.id },
            loggedInUser,
        });
        res.status(200).json({
            status: "success",
            data: order,
            orderTimeline,
            orderInquiryEmployees,
        });
    });
    getOrderById = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const order = await ordersService.getOrderById({
            params: params,
        });
        const orderTimeline = await ordersService.getOrderTimeline({
            params: { orderID: params.orderID },
            filters: {},
            loggedInUser,
        });
        const orderInquiryEmployees = await ordersService.getOrderInquiryEmployees({
            params: params,
            loggedInUser,
        });
        res.status(200).json({
            status: "success",
            data: order,
            orderTimeline,
            orderInquiryEmployees,
        });
    });
    getOrderByIdApiKey = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const order = await ordersService.getOrderByIdApiKey({
            params: params,
            loggedInUser,
        });
        const orderTimeline = await ordersService.getOrderTimeline({
            params: { orderID: params.orderID },
            filters: {},
            loggedInUser,
        });
        res.status(200).json({
            status: "success",
            data: order,
            orderTimeline,
        });
    });
    updateOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const orderData = orders_dto_1.OrderUpdateSchema.parse(req.body);
        const order = await ordersService.updateOrder({
            params: params,
            orderData: orderData,
            loggedInUser: loggedInUser,
        });
        res.status(200).json({
            status: "success",
            data: order,
        });
    });
    updateOrderForCLient = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const orderData = orders_dto_1.OrderUpdateSchema.parse(req.body);
        const order = await ordersService.updateOrderForClient({
            params: params,
            orderData: orderData,
            loggedInUser: loggedInUser,
        });
        res.status(200).json({
            status: "success",
            data: order,
        });
    });
    changeOrderClient = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const orderData = orders_dto_1.OrderUpdateSchema.parse(req.body);
        const order = await ordersService.changeOrderClient({
            orderId: req.params.orderID,
            loggedInUser: loggedInUser,
            clientID: orderData.clientID,
            storeID: orderData.storeID,
        });
        res.status(200).json({
            status: "success",
            data: order,
        });
    });
    resendOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const order = await ordersService.resenOrderByClient({
            id: params.orderID,
            notes: req.body.notes,
            clientId: loggedInUser.id,
        });
        res.status(200).json({
            status: "success",
            data: order,
        });
    });
    sendOrdersToReceivingAgent = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const ordersIDs = orders_dto_1.OrdersReceiptsCreateSchema.parse(req.body);
        const loggedInUser = res.locals.user;
        if (loggedInUser.role === "CLIENT" && ordersIDs.selectedAll === true) {
            const count = await db_1.prisma.order.count({
                where: {
                    status: "REGISTERED",
                    deleted: false,
                    printed: false,
                    client: {
                        id: loggedInUser.id,
                    },
                },
            });
            if (count > 0) {
                throw new AppError_1.AppError("تأكد من طباعه جميع الوصلات", 404);
            }
            await db_1.prisma.order.updateMany({
                data: {
                    status: "READY_TO_SEND",
                },
                where: {
                    status: "REGISTERED",
                    deleted: false,
                    client: {
                        id: loggedInUser.id,
                    },
                },
            });
            res.status(200).json({
                status: "success",
            });
        }
        else {
            const count = await db_1.prisma.order.count({
                where: {
                    status: "REGISTERED",
                    deleted: false,
                    printed: false,
                    id: {
                        in: ordersIDs.ordersIDs,
                    },
                    clientId: loggedInUser.id,
                },
            });
            if (count > 0) {
                throw new AppError_1.AppError("تأكد من طباعه جميع الوصلات", 404);
            }
            await db_1.prisma.order.updateMany({
                data: {
                    status: "READY_TO_SEND",
                },
                where: {
                    status: "REGISTERED",
                    deleted: false,
                    clientId: loggedInUser.role === "CLIENT"
                        ? loggedInUser.id
                        : loggedInUser.clientId,
                    id: {
                        in: ordersIDs.ordersIDs,
                    },
                },
            });
            res.status(200).json({
                status: "success",
            });
        }
    });
    sendOrdersToReceivingAgentApiKey = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const ordersIDs = orders_dto_1.OrdersReceiptsCreateSchema.parse(req.body);
        const loggedInUser = res.locals.user;
        await db_1.prisma.order.updateMany({
            data: {
                status: "READY_TO_SEND",
            },
            where: {
                status: "REGISTERED",
                deleted: false,
                client: {
                    id: loggedInUser.id,
                },
                id: {
                    in: ordersIDs.ordersIDs,
                },
            },
        });
        res.status(200).json({
            status: "success",
        });
    });
    forwradOrderToCompany = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const receiptNumber = req.params.orderID;
        const companyId = +req.body.companyId;
        const loggedInUser = res.locals.user;
        const result = await ordersService.forwardOrderToCompany({
            loggedInUser: loggedInUser,
            receiptNumber: receiptNumber,
            companyId,
        });
        res.status(200).json({
            ...result,
        });
    });
    bulkForwardOrdersToCompany = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const ordersIDs = req.body.ordersIDs;
        const companyId = +req.body.companyId;
        const loggedInUser = res.locals.user;
        const result = await ordersService.bulkForwardOrdersToCompany({
            loggedInUser: loggedInUser,
            orderIds: ordersIDs,
            companyId,
        });
        res.status(200).json({
            ...result,
        });
    });
    addOrderToRepository = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderReceiptNumber: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const orderData = orders_dto_1.OrderUpdateSchema.parse(req.body);
        const user = await db_1.prisma.employee.findUnique({
            where: {
                id: loggedInUser.id,
            },
            select: {
                branch: {
                    select: {
                        id: true,
                        repositories: {
                            select: {
                                id: true,
                                type: true,
                                name: true,
                                mainRepository: true,
                            },
                        },
                    },
                },
            },
        });
        const exportRepo = user?.branch?.repositories.find((repo) => repo.type === "EXPORT");
        if (!user) {
            throw new AppError_1.AppError("حسابك غير موجود", 404);
        }
        if (!exportRepo) {
            throw new AppError_1.AppError("لا يوجد مخزن وارد لهذا الفرع!", 404);
        }
        // cheap: two indexed lookups, ids only — no OR scan, no relation assembly
        const [byId, byReceipt] = await Promise.all([
            db_1.prisma.order.findFirst({
                where: {
                    id: params.orderReceiptNumber,
                    status: {
                        notIn: ["RETURNED", "PARTIALLY_RETURNED", "REPLACED", "DELIVERED"],
                    },
                    OR: [
                        {
                            companyId: loggedInUser.companyID,
                        },
                        {
                            forwardedFromId: loggedInUser.companyID,
                        },
                    ],
                    deleted: false,
                },
                select: { id: true },
            }),
            db_1.prisma.order.findMany({
                where: {
                    receiptNumber: params.orderReceiptNumber,
                    status: {
                        notIn: ["RETURNED", "PARTIALLY_RETURNED", "REPLACED", "DELIVERED"],
                    },
                    OR: [
                        {
                            companyId: loggedInUser.companyID,
                        },
                        {
                            forwardedFromId: loggedInUser.companyID,
                        },
                    ],
                    deleted: false,
                },
                select: { id: true },
            }),
        ]);
        // dedupe (id and receiptNumber could match the same row)
        const matchedIds = [
            ...new Set([byId?.id, ...byReceipt.map((o) => o.id)].filter(Boolean)),
        ];
        if (matchedIds.length === 0) {
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        }
        // Stage 2 — full fetch ONLY for the matched rows, by primary key
        const checkOrders = await db_1.prisma.order.findMany({
            where: { id: { in: matchedIds } },
            select: orders_responses_1.orderSelect,
        });
        if (checkOrders.length > 1) {
            res.status(200).json({
                multi: true,
                data: checkOrders.map((order) => (0, orders_responses_1.orderReform)(order)),
            });
        }
        else {
            let oldOrder = checkOrders[0];
            if (orderData.secondaryStatus === "IN_CAR") {
                if (exportRepo?.mainRepository) {
                    const repository = await db_1.prisma.repository.findFirst({
                        where: {
                            id: orderData.repositoryID,
                        },
                        select: {
                            branchId: true,
                            branch: {
                                select: {
                                    governorate: true,
                                },
                            },
                        },
                    });
                    if (repository?.branch.governorate !== oldOrder?.governorate) {
                        throw new AppError_1.AppError("الطلب غير مرتبط بهذا الفرع", 400);
                    }
                    if (repository.branchId === oldOrder.client.branchId) {
                        orderData.forwardedBranchId = -1;
                    }
                    else {
                        orderData.receivedBranchId = repository?.branchId;
                    }
                    orderData.forwardedRepo = exportRepo?.id;
                    orderData.branchID = repository.branchId;
                    orderData.deliveryAgentID = null;
                    orderData.received = true;
                }
                else {
                    if (orderData.repositoryID) {
                        const repository = await db_1.prisma.repository.findFirst({
                            where: {
                                id: orderData.repositoryID,
                            },
                            select: {
                                branchId: true,
                                branch: {
                                    select: {
                                        governorate: true,
                                    },
                                },
                            },
                        });
                        orderData.branchID = repository?.branchId;
                        orderData.received = true;
                    }
                    else {
                        const mainRepository = await db_1.prisma.repository.findFirst({
                            where: {
                                mainRepository: loggedInUser.parentBranchId ? false : true,
                                branch: loggedInUser.parentBranchId
                                    ? {
                                        id: loggedInUser.parentBranchId,
                                    }
                                    : undefined,
                                company: loggedInUser.companyID
                                    ? {
                                        id: loggedInUser.companyID,
                                    }
                                    : undefined,
                                type: "EXPORT",
                            },
                            select: {
                                id: true,
                            },
                        });
                        orderData.repositoryID = mainRepository?.id;
                    }
                    orderData.forwardedRepo = exportRepo?.id;
                    orderData.forwardedBranchId = user.branch?.id;
                    orderData.deliveryAgentID = null;
                }
            }
            else {
                if (user.branch?.id !== oldOrder.client.branchId) {
                    orderData.forwardedBranchId = oldOrder.client.branchId || undefined;
                }
                if (oldOrder.receivedBranchId &&
                    oldOrder.receivedBranchId !== user.branch?.id) {
                    orderData.receivedBranchId = user.branch?.id;
                }
                orderData.repositoryID = exportRepo?.id;
                orderData.branchID = user.branch?.id;
                orderData.received = true;
                // orderData.deliveryAgentID = null;
            }
            if (oldOrder?.status === "RETURNED" ||
                oldOrder?.status === "REPLACED" ||
                oldOrder?.status === "PARTIALLY_RETURNED") {
                throw new AppError_1.AppError("هذا الطلب مرتجع!", 400);
            }
            orderData.confirmed = true;
            const order = await ordersService.updateOrder({
                params: {
                    orderID: oldOrder?.id,
                },
                orderData: orderData,
                loggedInUser: loggedInUser,
            });
            res.status(200).json({
                status: "success",
                data: order,
            });
        }
    });
    /**
     * Delivery agent «استلام طلبات من المخزن» (app): takes a scanned order for
     * delivery, the same way the dashboard's «توزيع الطلبات» assigns it to a
     * chosen agent (his branch's warehouse, daily limit…), with himself as the
     * agent. Needs TAKE_ORDERS_FROM_REPOSITORY, read from the database so a new
     * grant works without signing in again.
     */
    takeOrderFromRepository = (0, catchAsync_1.catchAsync)(async (req, res, next) => {
        const loggedInUser = res.locals.user;
        const employee = await db_1.prisma.employee.findUnique({
            where: { id: loggedInUser.id },
            select: { role: true, deleted: true, permissions: true },
        });
        if (!employee ||
            employee.deleted ||
            employee.role !== "DELIVERY_AGENT" ||
            !employee.permissions.includes("TAKE_ORDERS_FROM_REPOSITORY")) {
            throw new AppError_1.AppError("ليس لديك صلاحية استلام الطلبات من المخزن", 403);
        }
        const ref = String(req.params.orderID ?? "").trim();
        if (!ref)
            throw new AppError_1.AppError("رقم الوصل غير صالح", 400);
        // Unlike the dashboard (staff reassign on purpose), an agent can't take
        // an order that is out with another delivery agent.
        const matches = await db_1.prisma.order.findMany({
            where: {
                OR: [{ id: ref }, { receiptNumber: ref }],
                deleted: false,
                status: {
                    notIn: ["RETURNED", "PARTIALLY_RETURNED", "REPLACED", "DELIVERED"],
                },
                AND: [
                    {
                        OR: [
                            { companyId: loggedInUser.companyID },
                            { forwardedFromId: loggedInUser.companyID },
                        ],
                    },
                ],
            },
            select: { deliveryAgentId: true, secondaryStatus: true },
            take: 2,
        });
        const [only] = matches;
        if (matches.length === 1 &&
            only.secondaryStatus === "WITH_AGENT" &&
            only.deliveryAgentId &&
            only.deliveryAgentId !== loggedInUser.id) {
            throw new AppError_1.AppError("هذا الطلب مع مندوب آخر، لا يمكنك استلامه", 403);
        }
        req.body = {
            status: "WITH_DELIVERY_AGENT",
            secondaryStatus: "WITH_AGENT",
            deliveryAgentID: loggedInUser.id,
        };
        // Same lookup, branch / warehouse handling and update as the dashboard
        this.addOrderToRepository(req, res, next);
    });
    addReturnedOrderToRepository = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderReceiptNumber: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const orderData = orders_dto_1.OrderUpdateSchema.parse(req.body);
        const user = await db_1.prisma.employee.findUnique({
            where: {
                id: loggedInUser.id,
            },
            select: {
                branch: {
                    select: {
                        id: true,
                        repositories: {
                            select: {
                                id: true,
                                type: true,
                                name: true,
                                mainRepository: true,
                            },
                        },
                    },
                },
            },
        });
        const returnsRepo = user?.branch?.repositories.find((repo) => repo.type === "RETURN");
        if (!user) {
            throw new AppError_1.AppError("حسابك غير موجود", 404);
        }
        if (!returnsRepo) {
            throw new AppError_1.AppError("لا يوجد مخزن راوجع لهذا الفرع!", 404);
        }
        const [byId, byReceipt] = await Promise.all([
            db_1.prisma.order.findFirst({
                where: {
                    id: params.orderReceiptNumber,
                    status: {
                        in: ["RETURNED", "PARTIALLY_RETURNED", "REPLACED"],
                    },
                    OR: [
                        { companyId: loggedInUser.companyID },
                        { forwardedFromId: loggedInUser.companyID },
                    ],
                    deleted: false,
                },
                select: { id: true },
            }),
            db_1.prisma.order.findMany({
                where: {
                    receiptNumber: params.orderReceiptNumber,
                    status: {
                        in: ["RETURNED", "PARTIALLY_RETURNED", "REPLACED"],
                    },
                    OR: [
                        { companyId: loggedInUser.companyID },
                        { forwardedFromId: loggedInUser.companyID },
                    ],
                    deleted: false,
                },
                select: { id: true },
            }),
        ]);
        // dedupe (id and receiptNumber could match the same row)
        const matchedIds = [
            ...new Set([byId?.id, ...byReceipt.map((o) => o.id)].filter(Boolean)),
        ];
        if (matchedIds.length === 0) {
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        }
        // Stage 2 — full fetch ONLY for the matched rows, by primary key
        const checkOrders = await db_1.prisma.order.findMany({
            where: { id: { in: matchedIds } },
            select: orders_responses_1.orderSelect,
        });
        if (checkOrders.length > 1) {
            res.status(200).json({
                multi: true,
                data: checkOrders.map((order) => (0, orders_responses_1.orderReform)(order)),
            });
        }
        else {
            let oldOrder = checkOrders[0];
            if (!orderData.repositoryID) {
                orderData.repositoryID = returnsRepo?.id;
            }
            if (oldOrder?.status !== "RETURNED" &&
                oldOrder?.status !== "REPLACED" &&
                oldOrder?.status !== "PARTIALLY_RETURNED") {
                throw new AppError_1.AppError("هذا الطلب غير مرتجع!", 400);
            }
            if (oldOrder.secondaryStatus === "IN_REPOSITORY" &&
                oldOrder.repository?.id === returnsRepo?.id) {
                throw new AppError_1.AppError("هذا الطلب موجود في مخزن!", 400);
            }
            if (oldOrder.hasReturnedClientReport) {
                throw new AppError_1.AppError("هذا الطلب مغلق!", 400);
            }
            const returnedReport = oldOrder.repositoryReport.find((r) => r.secondaryType === "RETURNED");
            // Remove the order from the repository report
            if (returnedReport) {
                await ordersRepository.removeOrderFromRepositoryReport({
                    orderID: oldOrder.id,
                    repositoryReportID: returnedReport.id,
                    orderData: {
                        totalCost: oldOrder.totalCost,
                        paidAmount: oldOrder.paidAmount,
                        deliveryCost: oldOrder.deliveryCost,
                        clientNet: oldOrder.clientNet,
                        deliveryAgentNet: oldOrder.deliveryAgentNet,
                        companyNet: oldOrder.companyNet,
                        governorate: oldOrder.governorate,
                    },
                });
            }
            await db_1.prisma.customerOutput.deleteMany({
                where: {
                    orderId: oldOrder.id,
                    targetRepositoryId: returnedReport?.id,
                },
            });
            // await prisma.customerOutput.deleteMany({
            //   where: {
            //     orderId: oldOrder.id,
            //     clientId: oldOrder.client.user.id,
            //     storeId: oldOrder.store.id,
            //   },
            // });
            const order = await ordersService.updateOrder({
                params: {
                    orderID: oldOrder.id,
                },
                orderData: orderData,
                loggedInUser: loggedInUser,
            });
            res.status(200).json({
                status: "success",
                data: order,
            });
        }
    });
    repositoryConfirmOrderByReceiptNumber = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderReceiptNumber: req.params.orderReceiptNumber,
        };
        const loggedInUser = res.locals.user;
        const orderData = orders_dto_1.OrderRepositoryConfirmByReceiptNumberSchema.parse(req.body);
        const order = await ordersService.repositoryConfirmOrderByReceiptNumber({
            params: params,
            orderData: orderData,
            loggedInUser: loggedInUser,
        });
        res.status(200).json({
            status: "success",
            data: order,
        });
    });
    deleteOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        await ordersService.deleteOrder({
            params: params,
        });
        res.status(200).json({
            status: "success",
        });
    });
    createOrdersReceipts = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const ordersIDs = orders_dto_1.OrdersReceiptsCreateSchema.parse(req.body);
        const loggedInUser = res.locals.user;
        const pdf = await ordersService.createOrdersReceipts({
            ordersIDs,
            loggedInUser: loggedInUser,
        });
        const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
        // Set headers for a PDF response
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", "attachment; filename=generated.pdf");
        res.send(pdfBuffer);
    });
    getOrderPdf = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const pdfId = req.params.id;
        const orders = await db_1.prisma.order.findMany({
            where: {
                pdfId: +pdfId,
            },
            orderBy: {
                createdAt: "desc",
            },
            select: orders_responses_1.orderSelect,
        });
        const reformedOrders = orders.map(orders_responses_1.orderReform);
        const pdf = await (0, generateReceipts_1.generateReceipts)(reformedOrders);
        const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
        // Set headers for a PDF response
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", "attachment; filename=generated.pdf");
        res.send(pdfBuffer);
    });
    getPdfs = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { page, size } = req.query;
        const loggedInUser = res.locals.user;
        const pdfs = await db_1.prisma.savedPdf.findManyPaginated({
            where: {
                clientId: loggedInUser.role === "CLIENT"
                    ? loggedInUser.id
                    : loggedInUser.clientId,
            },
            select: {
                id: true,
                ordersCount: true,
                createdAt: true,
            },
            orderBy: {
                createdAt: "desc",
            },
        }, {
            page: page ? +page : 1,
            size: size ? +size : 2000,
        });
        res.status(200).json({
            status: "success",
            page: pdfs.currentPage,
            pagesCount: pdfs.pagesCount,
            data: {
                pdfs: pdfs,
            },
        });
    });
    getOrdersReportPDF = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const ordersData = orders_dto_1.OrdersReportPDFCreateSchema.parse(req.body);
        const loggedInUser = res.locals.user;
        // The same filters as the orders list (only the sort and the page differ).
        const filters = orders_dto_1.OrdersFiltersSchema.parse({
            ...ordersFiltersInput(req.query),
            page: 1,
            sort: "receiptNumber:asc",
            minified: false,
        });
        const pdf = await ordersService.getOrdersReportPDF({
            ordersData: ordersData,
            ordersFilters: { ...filters, size: 10000 },
            loggedInUser: loggedInUser,
        });
        const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
        // Set headers for a PDF response
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", "attachment; filename=generated.pdf");
        res.send(pdfBuffer);
    });
    getOrdersReportExcel = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const ordersData = req.body;
        const orders = await db_1.prisma.order.findMany({
            where: {
                id: { in: ordersData.ordersIDs || [] },
            },
            select: {
                id: true,
                totalCost: true,
                paidAmount: true,
                clientNet: true,
                receiptNumber: true,
                weight: true,
                recipientName: true,
                recipientPhones: true,
                recipientAddress: true,
                clientNotes: true,
                details: true,
                status: true,
                secondaryStatus: true,
                createdAt: true,
                client: {
                    select: {
                        branch: {
                            select: {
                                name: true,
                            },
                        },
                        user: {
                            select: {
                                id: true,
                                name: true,
                                phone: true,
                            },
                        },
                    },
                },
                governorate: true,
                location: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
                store: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
            },
        });
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet("Orders");
        // Header row
        sheet.addRow([
            "رقم الطلب",
            "رقم الوصل",
            "اسم الصفحه",
            "اسم العميل",
            "اسم المستلم",
            "هاتف المستلم",
            "عنوان المستلم",
            "المبلغ الاجمالي",
            "المبلغ المستلم",
            "صافي العميل",
            "حاله الطلب",
            "الوزن",
            "ملاحظات",
            "التاريخ",
        ]);
        orders.forEach((order) => {
            sheet.addRow([
                order.id,
                order.receiptNumber,
                order.store.name,
                order.client.user.name,
                order.recipientName,
                order.recipientPhones[0],
                locations_repository_1.governorateArabicNames[order.governorate] + " - " + order.location.name,
                order.totalCost,
                order.paidAmount,
                order.clientNet,
                orders_responses_1.orderStatusArabicNames[order.status],
                order.weight,
                order.clientNotes,
                new Date(order.createdAt).toLocaleString("ar-EG"),
            ]);
        });
        // Set headers for a PDF response
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        res.setHeader("Content-Disposition", "attachment; filename=orders.xlsx");
        await workbook.xlsx.write(res);
        res.end();
    });
    getOrdersWithoutCostReportExcel = (0, catchAsync_1.catchAsync)(async (_req, res) => {
        const orders = await db_1.prisma.order.findMany({
            where: {
                deleted: false,
                status: { in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"] },
                deliveryCost: { equals: 0 },
                client: {
                    branch: {
                        id: 114,
                    },
                },
                clientReport: {
                    some: {
                        secondaryType: "DELIVERED",
                        report: {
                            deleted: false,
                        },
                    },
                },
            },
            select: {
                id: true,
                totalCost: true,
                paidAmount: true,
                clientNet: true,
                receiptNumber: true,
                weight: true,
                recipientName: true,
                recipientPhones: true,
                recipientAddress: true,
                deliveryCost: true,
                clientNotes: true,
                details: true,
                status: true,
                secondaryStatus: true,
                createdAt: true,
                client: {
                    select: {
                        branch: {
                            select: {
                                name: true,
                            },
                        },
                        user: {
                            select: {
                                id: true,
                                name: true,
                                phone: true,
                            },
                        },
                    },
                },
                governorate: true,
                location: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
                store: {
                    select: {
                        id: true,
                        name: true,
                    },
                },
            },
        });
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet("Orders");
        // Header row
        sheet.addRow([
            "رقم الطلب",
            "رقم الوصل",
            "اسم الصفحه",
            "اسم العميل",
            "اسم المستلم",
            "هاتف المستلم",
            "عنوان المستلم",
            "المبلغ الاجمالي",
            "المبلغ المستلم",
            "تكلفة التوصيل",
            "صافي العميل",
            "حاله الطلب",
            "الوزن",
            "ملاحظات",
            "التاريخ",
        ]);
        orders.forEach((order) => {
            sheet.addRow([
                order.id,
                order.receiptNumber,
                order.store.name,
                order.client.user.name,
                order.recipientName,
                order.recipientPhones[0],
                locations_repository_1.governorateArabicNames[order.governorate] + " - " + order.location.name,
                order.totalCost,
                order.paidAmount,
                order.deliveryCost,
                order.clientNet,
                orders_responses_1.orderStatusArabicNames[order.status],
                order.weight,
                order.clientNotes,
                new Date(order.createdAt).toLocaleString("ar-EG"),
            ]);
        });
        // Set headers for a PDF response
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        res.setHeader("Content-Disposition", "attachment; filename=orders.xlsx");
        await workbook.xlsx.write(res);
        res.end();
    });
    getRepositoryOrdersPDF = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const ordersData = orders_dto_1.OrdersReportPDFCreateSchema.parse(req.body);
        const { client_id, store_id, repository_id, to_repository_id, governorate, secondaryStatus, status, getIncoming, getOutComing, branchId, } = req.query;
        const loggedInUser = res.locals.user;
        const user = await db_1.prisma.employee.findUnique({
            where: {
                id: loggedInUser.id,
            },
            select: {
                branch: {
                    select: {
                        id: true,
                        repositories: {
                            select: {
                                id: true,
                                type: true,
                                name: true,
                                mainRepository: true,
                            },
                        },
                    },
                },
            },
        });
        const exportRepo = user?.branch?.repositories.find((repo) => repo.type === "EXPORT");
        const returnRepo = user?.branch?.repositories.find((repo) => repo.type === "RETURN");
        if (!user) {
            throw new AppError_1.AppError("حسابك غير موجود", 404);
        }
        if (!exportRepo && status !== "RETURNED") {
            throw new AppError_1.AppError("لا يوجد مخزن وارد للفرع الخاص بك ", 404);
        }
        if (!returnRepo && status === "RETURNED") {
            throw new AppError_1.AppError("لا يوجد مخزن راوجع للفرع الخاص بك ", 404);
        }
        let orders;
        let ordersIDs = [];
        if (ordersData.ordersIDs === "*") {
            const results = await db_1.prisma.order.findMany({
                where: {
                    deleted: false,
                    repositoryId: getOutComing && to_repository_id
                        ? Number(to_repository_id)
                        : getOutComing
                            ? undefined
                            : repository_id
                                ? Number(repository_id)
                                : secondaryStatus === "IN_CAR"
                                    ? undefined
                                    : status === "RETURNED"
                                        ? returnRepo?.id
                                        : exportRepo?.id,
                    secondaryStatus: secondaryStatus,
                    status: status === "RETURNED"
                        ? { in: ["RETURNED", "PARTIALLY_RETURNED", "REPLACED"] }
                        : status,
                    storeId: store_id ? Number(store_id) : undefined,
                    clientId: client_id ? Number(client_id) : undefined,
                    client: secondaryStatus === "IN_REPOSITORY" && branchId
                        ? {
                            branchId: +branchId,
                        }
                        : undefined,
                    governorate: governorate ? governorate : undefined,
                    forwardedBranchId: getIncoming && branchId ? +branchId : undefined,
                    companyId: loggedInUser.companyID,
                    branchId: secondaryStatus === "IN_REPOSITORY"
                        ? undefined
                        : !getIncoming && branchId
                            ? +branchId
                            : undefined,
                    forwardedRepo: getOutComing
                        ? returnRepo?.id
                        : getIncoming && to_repository_id
                            ? Number(to_repository_id)
                            : getIncoming
                                ? undefined
                                : secondaryStatus === "IN_CAR"
                                    ? exportRepo?.id
                                    : undefined,
                },
                orderBy: {
                    updatedAt: "desc",
                },
                select: orders_responses_1.orderSelect,
            });
            orders = results.map((order) => (0, orders_responses_1.orderReform)(order));
            for (const order of orders) {
                if (order) {
                    ordersIDs.push(order.id);
                }
            }
        }
        else {
            orders = await ordersRepository.getOrdersByIDs({
                ordersIDs: ordersData.ordersIDs,
            });
            ordersIDs = ordersData.ordersIDs;
        }
        if (!orders || orders.length === 0) {
            throw new AppError_1.AppError("لا يوجد طلبات لعمل التقرير", 400);
        }
        let ordersMetaData;
        ordersMetaData = {
            date: new Date(),
            count: orders.length,
            baghdadCount: orders.filter((order) => order?.governorate === "BAGHDAD")
                .length,
            governoratesCount: orders.filter((order) => order?.governorate !== "BAGHDAD").length,
            company: orders[0]?.company,
        };
        const pdf = await (0, generateOrdersReport_1.generateOrdersReport)(ordersData.type, ordersMetaData, orders);
        const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf);
        // Set headers for a PDF response
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", "attachment; filename=generated.pdf");
        res.send(pdfBuffer);
    });
    getOrdersStatistics = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const filters = orders_dto_1.OrdersStatisticsFiltersSchema.parse({
            clientID: req.query.client_id,
            deliveryAgentID: req.query.delivery_agent_id,
            companyID: req.query.company_id,
            startDate: req.query.start_date,
            endDate: req.query.end_date,
            governorate: req.query.governorate,
            statuses: req.query.statuses,
            deliveryType: req.query.delivery_type,
            storeID: req.query.store_id,
            locationID: req.query.location_id,
            clientReport: req.query.client_report,
            repositoryReport: req.query.repository_report,
            branchReport: req.query.branch_report,
            deliveryAgentReport: req.query.delivery_agent_report,
            governorateReport: req.query.governorate_report,
            companyReport: req.query.company_report,
            orderType: req.query.orderType,
        });
        const [statistics, showAmounts] = await Promise.all([
            ordersService.getOrdersStatistic({
                loggedInUser: loggedInUser,
                filters: filters,
            }),
            clientShowAmounts(loggedInUser),
        ]);
        res.status(200).json({
            status: "success",
            data: { ...statistics, showAmounts },
        });
    });
    getOrdersStatisticsV2 = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const filters = orders_dto_1.OrdersStatisticsFiltersSchema.parse({
            clientID: req.query.client_id,
            deliveryAgentID: req.query.delivery_agent_id,
            companyID: req.query.company_id,
            startDate: req.query.start_date,
            endDate: req.query.end_date,
            governorate: req.query.governorate,
            statuses: req.query.statuses,
            deliveryType: req.query.delivery_type,
            storeID: req.query.store_id,
            locationID: req.query.location_id,
            clientReport: req.query.client_report,
            repositoryReport: req.query.repository_report,
            branchReport: req.query.branch_report,
            deliveryAgentReport: req.query.delivery_agent_report,
            governorateReport: req.query.governorate_report,
            companyReport: req.query.company_report,
            orderType: req.query.orderType,
        });
        const [statistics, showAmounts] = await Promise.all([
            ordersService.getOrdersStatisticV2({
                loggedInUser: loggedInUser,
                filters: filters,
            }),
            clientShowAmounts(loggedInUser),
        ]);
        res.status(200).json({
            status: "success",
            data: { ...statistics, showAmounts },
        });
    });
    getRepositorOrdersStatistics = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const type = req.query.type;
        const user = await db_1.prisma.employee.findUnique({
            where: {
                id: loggedInUser.id,
            },
            select: {
                branch: {
                    select: {
                        id: true,
                        repositories: {
                            select: {
                                id: true,
                                type: true,
                                name: true,
                                mainRepository: true,
                            },
                        },
                    },
                },
            },
        });
        const exportRepo = user?.branch?.repositories.find((repo) => repo.type === "EXPORT");
        const branchs = await db_1.prisma.branch.findMany({
            where: {
                companyId: loggedInUser.companyID,
            },
            select: {
                id: true,
                name: true,
                repositories: {
                    select: {
                        id: true,
                    },
                },
            },
        });
        const deliveries = await db_1.prisma.employee.findMany({
            where: {
                companyId: loggedInUser.companyID,
                branchId: loggedInUser.branchId,
            },
            select: {
                id: true,
                user: {
                    select: {
                        name: true,
                    },
                },
            },
        });
        if (type === "forwarded") {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["branchId"],
                _count: {
                    id: true,
                },
                where: {
                    deleted: false,
                    secondaryStatus: "IN_CAR",
                    forwardedRepo: exportRepo?.id,
                },
            });
            res.status(200).json({
                status: "success",
                data: ordersStatisticsByStatus.map((status) => {
                    return {
                        count: status._count.id,
                        branchId: status.branchId,
                        branchName: branchs.find((branch) => +branch.id === +status.branchId)?.name,
                    };
                }),
            });
        }
        else if (type === "WITH_RECEIVING_AGENT") {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["deliveryAgentId"],
                _count: {
                    id: true,
                },
                where: {
                    deleted: false,
                    status: "WITH_RECEIVING_AGENT",
                    deliveryAgent: {
                        branchId: loggedInUser.branchId,
                    },
                },
            });
            res.status(200).json({
                status: "success",
                data: ordersStatisticsByStatus.map((status) => {
                    return {
                        count: status._count.id,
                        deliveryAgentId: status.deliveryAgentId,
                        name: deliveries.find((branch) => +branch.id === +status.deliveryAgentId)?.user.name,
                    };
                }),
            });
        }
        else if (type === "inrepo") {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["governorate"],
                _count: {
                    id: true,
                },
                where: {
                    deleted: false,
                    secondaryStatus: "IN_REPOSITORY",
                    repositoryId: exportRepo?.id,
                },
            });
            res.status(200).json({
                status: "success",
                data: ordersStatisticsByStatus.map((status) => {
                    return {
                        count: status._count.id,
                        governorate: status.governorate,
                        governorateName: locations_repository_1.governorateArabicNames[status.governorate],
                    };
                }),
            });
        }
        else {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["forwardedBranchId"],
                _count: {
                    id: true,
                },
                where: {
                    deleted: false,
                    secondaryStatus: "IN_CAR",
                    repositoryId: exportRepo?.id,
                },
            });
            res.status(200).json({
                status: "success",
                data: ordersStatisticsByStatus.map((status) => {
                    return {
                        count: status._count.id,
                        branchId: status.forwardedBranchId,
                        branchName: branchs.find((branch) => +branch.id === +status.forwardedBranchId)?.name,
                    };
                }),
            });
        }
    });
    getReturnedRepositorOrdersStatistics = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const { repository_id, to_repository_id, governorate, secondaryStatus, status, getIncoming, getOutComing, branchId, type, } = req.query;
        const loggedInUser = res.locals.user;
        const user = await db_1.prisma.employee.findUnique({
            where: {
                id: loggedInUser.id,
            },
            select: {
                branch: {
                    select: {
                        id: true,
                        repositories: {
                            select: {
                                id: true,
                                type: true,
                                name: true,
                                mainRepository: true,
                            },
                        },
                    },
                },
            },
        });
        const exportRepo = user?.branch?.repositories.find((repo) => repo.type === "EXPORT");
        const returnRepo = user?.branch?.repositories.find((repo) => repo.type === "RETURN");
        if (loggedInUser.role === "BRANCH_MANAGER" &&
            !repository_id &&
            getIncoming) {
            throw res.status(200).json({
                status: "success",
                data: [],
            });
        }
        const where = {
            deleted: false,
            repositoryId: getOutComing && to_repository_id
                ? Number(to_repository_id)
                : getOutComing
                    ? undefined
                    : repository_id
                        ? Number(repository_id)
                        : secondaryStatus === "IN_CAR"
                            ? undefined
                            : status === "RETURNED"
                                ? returnRepo?.id
                                : exportRepo?.id,
            secondaryStatus: secondaryStatus,
            status: status === "RETURNED"
                ? { in: ["RETURNED", "PARTIALLY_RETURNED", "REPLACED"] }
                : status,
            client: secondaryStatus === "IN_REPOSITORY" && branchId
                ? {
                    branchId: +branchId,
                }
                : undefined,
            governorate: governorate ? governorate : undefined,
            forwardedBranchId: getIncoming && branchId ? +branchId : undefined,
            branchId: secondaryStatus === "IN_REPOSITORY"
                ? undefined
                : !getIncoming && branchId
                    ? +branchId
                    : undefined,
            forwardedRepo: getOutComing
                ? returnRepo?.id
                : getIncoming && to_repository_id
                    ? Number(to_repository_id)
                    : getIncoming
                        ? undefined
                        : secondaryStatus === "IN_CAR"
                            ? exportRepo?.id
                            : undefined,
        };
        const repositories = await db_1.prisma.repository.findMany({
            where: {
                companyId: loggedInUser.companyID,
            },
            select: {
                id: true,
                name: true,
            },
        });
        if (type === "forwarded") {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["repositoryId"],
                _count: {
                    id: true,
                },
                where: where,
            });
            res.status(200).json({
                status: "success",
                data: ordersStatisticsByStatus.map((status) => {
                    return {
                        count: status._count.id,
                        repositoryId: status.repositoryId,
                        repoName: repositories.find((repository) => +repository.id === +status.repositoryId)?.name,
                    };
                }),
            });
        }
        else {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["forwardedRepo"],
                _count: {
                    id: true,
                },
                where: where,
            });
            res.status(200).json({
                status: "success",
                data: ordersStatisticsByStatus.map((status) => {
                    return {
                        count: status._count.id,
                        repositoryId: status.forwardedRepo,
                        repoName: repositories.find((repository) => +repository.id === +status.forwardedRepo)?.name,
                    };
                }),
            });
        }
    });
    getCLientOrdersStatistics = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const status = req.query.status;
        let inquiryClientsIDs = undefined;
        const inquiryEmployeeStuff = await employeesRepository.getInquiryEmployeeStuff({
            employeeID: loggedInUser.id,
        });
        inquiryClientsIDs =
            inquiryEmployeeStuff.inquiryClients &&
                inquiryEmployeeStuff.inquiryClients.length > 0
                ? inquiryEmployeeStuff.inquiryClients
                : undefined;
        const clients = await db_1.prisma.client.findMany({
            where: {
                companyId: loggedInUser.companyID,
            },
            select: {
                id: true,
                user: {
                    select: {
                        name: true,
                    },
                },
            },
        });
        const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
            by: ["clientId"],
            _count: {
                id: true,
            },
            where: {
                deleted: false,
                status: loggedInUser.role === "RECEIVING_AGENT" && status === "REGISTERED"
                    ? "WITH_RECEIVING_AGENT"
                    : status === "RETURNED"
                        ? { in: ["RETURNED", "REPLACED", "PARTIALLY_RETURNED"] }
                        : status,
                clientReport: status === "RETURNED"
                    ? {
                        some: {
                            receivingAgentId: loggedInUser.id,
                            report: {
                                confirmed: false,
                                deleted: false,
                            },
                        },
                    }
                    : undefined,
                client: loggedInUser.role === "REPOSITORIY_EMPLOYEE"
                    ? {
                        branchId: loggedInUser.branchId,
                    }
                    : status === "RETURNED"
                        ? undefined
                        : loggedInUser.role === "RECEIVING_AGENT" &&
                            status === "REGISTERED"
                            ? {
                                branchId: loggedInUser.branchId,
                                ReceivingAgentClients: {
                                    none: {},
                                },
                            }
                            : {
                                id: {
                                    in: inquiryClientsIDs || [],
                                },
                            },
            },
        });
        res.status(200).json({
            status: "success",
            data: ordersStatisticsByStatus.map((status) => {
                return {
                    count: status._count.id,
                    clientId: status.clientId,
                    clientName: clients.find((client) => +client.id === +status.clientId)
                        ?.user.name,
                };
            }),
        });
    });
    getCLientOrdersStatisticsV2 = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const status = req.query.status;
        let inquiryClientsIDs = [];
        const inquiryEmployeeStuff = await employeesRepository.getInquiryEmployeeStuff({
            employeeID: loggedInUser.id,
        });
        inquiryClientsIDs =
            inquiryEmployeeStuff.inquiryClients &&
                inquiryEmployeeStuff.inquiryClients.length > 0
                ? inquiryEmployeeStuff.inquiryClients
                : [];
        const clients = await db_1.prisma.client.findMany({
            where: {
                companyId: loggedInUser.companyID,
            },
            select: {
                id: true,
                user: {
                    select: {
                        name: true,
                    },
                },
            },
        });
        const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
            by: ["clientId"],
            _count: {
                id: true,
            },
            where: {
                deleted: false,
                deliveryAgentId: loggedInUser.role === "RECEIVING_AGENT" &&
                    (status === "REGISTERED" || status === "WITH_RECEIVING_AGENT")
                    ? loggedInUser.id
                    : undefined,
                status: loggedInUser.role === "RECEIVING_AGENT" && status === "REGISTERED"
                    ? "WITH_RECEIVING_AGENT"
                    : status === "RETURNED"
                        ? { in: ["RETURNED", "REPLACED", "PARTIALLY_RETURNED"] }
                        : status,
                client: loggedInUser.role === "REPOSITORIY_EMPLOYEE"
                    ? {
                        branchId: loggedInUser.branchId,
                    }
                    : status === "REGISTERED"
                        ? {
                            id: {
                                notIn: inquiryClientsIDs,
                            },
                        }
                        : {
                            id: {
                                in: inquiryClientsIDs,
                            },
                        },
            },
        });
        res.status(200).json({
            status: "success",
            data: ordersStatisticsByStatus.map((status) => {
                return {
                    count: status._count.id,
                    clientId: status.clientId,
                    clientName: clients.find((client) => +client.id === +status.clientId)
                        ?.user.name,
                };
            }),
        });
    });
    getReceivingAgentStores = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const { receivingAgentId, clientId } = req.query;
        // aggregate orders for these clients
        const aggregatedOrders = await db_1.prisma.order.groupBy({
            by: ["storeId"],
            where: await getStoresOrdersWhere(req.query, loggedInUser),
            _count: { id: true },
            _sum: {
                totalCost: true,
                paidAmount: true,
                clientNet: true,
                deliveryAgentNet: true,
                companyNet: true,
                deliveryCost: true,
            },
        });
        const stores = await db_1.prisma.store.findMany({
            where: {
                id: receivingAgentId
                    ? { in: aggregatedOrders.map((o) => o.storeId) }
                    : undefined,
                clientId: clientId ? +clientId : undefined,
            },
            select: {
                id: true,
                name: true,
                client: {
                    select: {
                        user: {
                            select: {
                                id: true,
                                name: true,
                            },
                        },
                    },
                },
            },
        });
        // merge data
        const result = aggregatedOrders.map((o) => {
            const store = stores.find((s) => s.id === o.storeId);
            return {
                store: {
                    id: o.storeId,
                    name: store?.name || "",
                },
                client: {
                    id: store?.client.user.id,
                    name: store?.client.user.name,
                },
                count: o._count.id,
                totalCost: o._sum.totalCost || 0,
                paidAmount: o._sum.paidAmount || 0,
                clientNet: o._sum.clientNet || 0,
                deliveryAgentNet: o._sum.deliveryAgentNet || 0,
                companyNet: o._sum.companyNet || 0,
                deliveryCost: o._sum.deliveryCost || 0,
            };
        });
        res.status(200).json({
            status: "success",
            data: result,
        });
    });
    /** The orders behind one row of GET /orders/getByStore (same filter), paginated. */
    getReceivingAgentStoreOrders = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        if (!req.query.storeId || Number.isNaN(+req.query.storeId)) {
            throw new AppError_1.AppError("storeId مطلوب", 400);
        }
        const page = Math.max(1, Number(req.query.page) || 1);
        const size = Math.min(100, Math.max(1, Number(req.query.size) || 20));
        const where = await getStoresOrdersWhere(req.query, loggedInUser);
        const [orders, totals] = await Promise.all([
            db_1.prisma.order.findMany({
                where,
                orderBy: { createdAt: "desc" },
                skip: (page - 1) * size,
                take: size,
                select: {
                    id: true,
                    receiptNumber: true,
                    recipientName: true,
                    recipientPhones: true,
                    governorate: true,
                    status: true,
                    secondaryStatus: true,
                    totalCost: true,
                    paidAmount: true,
                    deliveryCost: true,
                    clientNet: true,
                    createdAt: true,
                    location: { select: { id: true, name: true } },
                },
            }),
            db_1.prisma.order.aggregate({
                where,
                _count: { id: true },
                _sum: {
                    totalCost: true,
                    paidAmount: true,
                    deliveryCost: true,
                    clientNet: true,
                },
            }),
        ]);
        const count = totals._count.id;
        res.status(200).json({
            status: "success",
            page,
            pagesCount: Math.max(1, Math.ceil(count / size)),
            data: {
                orders,
                ordersMetaData: {
                    count,
                    totalCost: totals._sum.totalCost || 0,
                    paidAmount: totals._sum.paidAmount || 0,
                    deliveryCost: totals._sum.deliveryCost || 0,
                    clientNet: totals._sum.clientNet || 0,
                },
            },
        });
    });
    getStatusOrdersStatistics = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const status = req.query.status;
        if (status === "REGISTERED") {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["status"],
                _count: {
                    id: true,
                },
                _sum: {
                    totalCost: true,
                },
                where: {
                    clientId: loggedInUser.id,
                    deleted: false,
                    status: { in: ["REGISTERED", "READY_TO_SEND"] },
                },
            });
            const statuses = ["REGISTERED", "READY_TO_SEND"];
            res.status(200).json({
                status: "success",
                data: statuses.map((status) => {
                    const statuscount = ordersStatisticsByStatus.find((s) => s.status === status);
                    return {
                        status: status,
                        count: statuscount?._count.id || 0,
                        totalCost: statuscount?._sum.totalCost || 0,
                        name: orders_responses_1.OrderStatusData[status].name,
                        icon: orders_responses_1.OrderStatusData[status].icon,
                    };
                }),
            });
        }
        else if (status === "WITH_RECEIVING_AGENT") {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["status"],
                _count: {
                    id: true,
                },
                _sum: {
                    totalCost: true,
                },
                where: {
                    clientId: loggedInUser.id,
                    deleted: false,
                    status: {
                        in: [
                            "WITH_RECEIVING_AGENT",
                            "IN_MAIN_REPOSITORY",
                            "IN_GOV_REPOSITORY",
                        ],
                    },
                },
            });
            const statuses = [
                "WITH_RECEIVING_AGENT",
                "IN_MAIN_REPOSITORY",
                "IN_GOV_REPOSITORY",
            ];
            res.status(200).json({
                status: "success",
                data: statuses.map((status) => {
                    const statuscount = ordersStatisticsByStatus.find((s) => s.status === status);
                    return {
                        status: status,
                        count: statuscount?._count.id || 0,
                        totalCost: statuscount?._sum.totalCost || 0,
                        name: orders_responses_1.OrderStatusData[status].name,
                        icon: orders_responses_1.OrderStatusData[status].icon,
                    };
                }),
            });
        }
        else if (status === "DELIVERED") {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["status"],
                _count: {
                    id: true,
                },
                _sum: {
                    totalCost: true,
                },
                where: {
                    clientId: loggedInUser.id,
                    deleted: false,
                    status: {
                        in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"],
                    },
                    OR: [
                        // 🟢 Normal orders → require DELIVERED report
                        {
                            status: {
                                notIn: ["RETURNED"],
                            },
                            clientReport: {
                                none: {
                                    secondaryType: "DELIVERED",
                                    report: {
                                        deleted: false,
                                    },
                                },
                            },
                        },
                        // 🔴 Returned / replaced orders → require RETURNED report
                        {
                            status: {
                                in: ["RETURNED", "REPLACED", "PARTIALLY_RETURNED"],
                            },
                            clientReport: {
                                none: {
                                    secondaryType: "RETURNED",
                                    report: {
                                        deleted: false,
                                    },
                                },
                            },
                        },
                    ],
                },
            });
            const statuses = [
                "DELIVERED",
                "PARTIALLY_RETURNED",
                "REPLACED",
            ];
            res.status(200).json({
                status: "success",
                data: statuses.map((status) => {
                    const statuscount = ordersStatisticsByStatus.find((s) => s.status === status);
                    return {
                        status: status,
                        count: statuscount?._count.id || 0,
                        totalCost: statuscount?._sum.totalCost || 0,
                        name: orders_responses_1.OrderStatusData[status].name,
                        icon: orders_responses_1.OrderStatusData[status].icon,
                    };
                }),
            });
        }
        db_1.prisma.customerOutput.findMany({
            where: {
                clientId: { not: null },
                order: {
                    hasReturnedClientReport: true,
                },
            },
            select: {
                id: true,
                clientId: true,
                companyId: true,
                order: {
                    select: {
                        receiptNumber: true,
                    },
                },
            },
        });
    });
    getStatusOrdersStatisticsV2 = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const status = req.query.status;
        if (status === "REGISTERED") {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["status"],
                _count: {
                    id: true,
                },
                _sum: {
                    totalCost: true,
                },
                where: {
                    clientId: loggedInUser.id,
                    deleted: false,
                    status: { in: ["REGISTERED", "READY_TO_SEND"] },
                },
            });
            const statuses = ["REGISTERED", "READY_TO_SEND"];
            res.status(200).json({
                status: "success",
                data: statuses.map((status) => {
                    const statuscount = ordersStatisticsByStatus.find((s) => s.status === status);
                    return {
                        status: status,
                        count: statuscount?._count.id || 0,
                        totalCost: statuscount?._sum.totalCost || 0,
                        name: orders_responses_1.OrderStatusData[status].name,
                        icon: (0, orders_responses_1.getStatusIcon)(loggedInUser.companyID, orders_responses_1.OrderStatusData[status].icon),
                    };
                }),
            });
        }
        else if (status === "WITH_RECEIVING_AGENT") {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["status"],
                _count: {
                    id: true,
                },
                _sum: {
                    totalCost: true,
                },
                where: {
                    clientId: loggedInUser.id,
                    deleted: false,
                    status: {
                        in: [
                            "WITH_RECEIVING_AGENT",
                            "IN_MAIN_REPOSITORY",
                            "IN_GOV_REPOSITORY",
                        ],
                    },
                },
            });
            const statuses = [
                "WITH_RECEIVING_AGENT",
                "IN_MAIN_REPOSITORY",
                "IN_GOV_REPOSITORY",
            ];
            res.status(200).json({
                status: "success",
                data: statuses.map((status) => {
                    const statuscount = ordersStatisticsByStatus.find((s) => s.status === status);
                    return {
                        status: status,
                        count: statuscount?._count.id || 0,
                        totalCost: statuscount?._sum.totalCost || 0,
                        name: orders_responses_1.OrderStatusData[status].name,
                        icon: (0, orders_responses_1.getStatusIcon)(loggedInUser.companyID, orders_responses_1.OrderStatusData[status].icon),
                    };
                }),
            });
        }
        else if (status === "DELIVERED") {
            const ordersStatisticsByStatus = await db_1.prisma.order.groupBy({
                by: ["status"],
                _count: {
                    id: true,
                },
                _sum: {
                    totalCost: true,
                },
                where: {
                    clientId: loggedInUser.id,
                    deleted: false,
                    status: {
                        in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"],
                    },
                    OR: [
                        {
                            clientReport: {
                                none: {
                                    secondaryType: "DELIVERED",
                                },
                            },
                            status: {
                                notIn: ["RETURNED"],
                            },
                        },
                        {
                            clientReport: {
                                none: {
                                    secondaryType: "RETURNED",
                                },
                            },
                            status: {
                                in: ["RETURNED", "REPLACED", "PARTIALLY_RETURNED"],
                            },
                        },
                    ],
                },
            });
            const statuses = [
                "DELIVERED",
                "PARTIALLY_RETURNED",
                "REPLACED",
            ];
            res.status(200).json({
                status: "success",
                data: statuses.map((status) => {
                    const statuscount = ordersStatisticsByStatus.find((s) => s.status === status);
                    return {
                        status: status,
                        count: statuscount?._count.id || 0,
                        totalCost: statuscount?._sum.totalCost || 0,
                        name: orders_responses_1.OrderStatusData[status].name,
                        icon: (0, orders_responses_1.getStatusIcon)(loggedInUser.companyID, orders_responses_1.OrderStatusData[status].icon),
                    };
                }),
            });
        }
    });
    getOrderTimeline = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const filters = orders_dto_1.OrderTimelineFiltersSchema.parse({
            type: req.query.type,
            types: req.query.types,
        });
        const orderTimeline = await ordersService.getOrderTimeline({
            params: params,
            filters: filters,
            loggedInUser,
        });
        res.status(200).json({
            status: "success",
            data: orderTimeline,
        });
    });
    getOrderTimelineApiKey = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const orderTimeline = await ordersService.getOrderTimelineApiKey({
            params: params,
            clientId: loggedInUser.id,
        });
        res.status(200).json({
            status: "success",
            data: orderTimeline,
        });
    });
    getOrderChatMembers = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const orderChatMembers = await ordersService.getOrderChatMembers({
            params: params,
        });
        res.status(200).json({
            status: "success",
            data: orderChatMembers,
        });
    });
    getOrderInquiryEmployees = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const orderInquiryEmployees = await ordersService.getOrderInquiryEmployees({
            params: params,
        });
        res.status(200).json({
            status: "success",
            data: orderInquiryEmployees,
        });
    });
    deactivateOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        await ordersService.deactivateOrder({
            params: params,
            loggedInUser: loggedInUser,
        });
        res.status(200).json({
            status: "success",
        });
    });
    reactivateOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        await ordersService.reactivateOrder({
            params: params,
        });
        res.status(200).json({
            status: "success",
        });
    });
    sendNotificationToOrderChatMembers = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const notificationData = orders_dto_1.OrderChatNotificationCreateSchema.parse(req.body);
        await ordersService.sendNotificationToOrderChatMembers({
            params: params,
            loggedInUser: loggedInUser,
            notificationData: notificationData,
        });
        res.status(200).json({
            status: "success",
        });
    });
    generateExcelSheet = (0, catchAsync_1.catchAsync)(async (_req, res) => {
        const loggedInUser = res.locals.user;
        // إنشاء ملف جديد
        const workbook = await XlsxPopulate.fromBlankAsync();
        const sheet = workbook.sheet(0).name("Template");
        const listSheet = workbook.addSheet("Lists");
        // جلب البيانات من DB
        const locations = await db_1.prisma.location.findMany({
            where: { companyId: loggedInUser.companyID },
            select: { id: true, name: true, governorateAr: true },
        });
        // استخراج المحافظات الفريدة
        const governorates = Array.from(new Set(locations.map((l) => l.governorateAr?.trim()).filter(Boolean)));
        // تجميع المناطق حسب المحافظة
        const grouped = {};
        governorates.forEach((gov) => {
            grouped[gov] = locations
                .filter((l) => l.governorateAr?.trim() === gov)
                .map((l) => l.name);
        });
        // إضافة المحافظات للـ Lists sheet
        governorates.forEach((gov, i) => {
            listSheet.cell(`A${i + 1}`).value(gov);
        });
        workbook.definedName("Governorates", `Lists!$A$1:$A$${governorates.length}`);
        // إضافة المناطق لكل محافظة
        let col = 2; // B, C, D...
        for (let gov of governorates) {
            const govSafe = gov.replace(/\s/g, "_");
            const locationList = grouped[gov] || [];
            locationList.forEach((loc, i) => {
                listSheet.cell(i + 1, col).value(loc);
            });
            const colLetter = String.fromCharCode(65 + col - 1);
            const endRow = locationList.length || 1;
            workbook.definedName(govSafe, `Lists!$${colLetter}$1:$${colLetter}$${endRow}`);
            col++;
        }
        listSheet.hidden(true);
        // إعداد الأعمدة
        sheet.cell("A1").value("رقم الهاتف");
        sheet.column("A").width(15);
        sheet.cell("B1").value("المحافظة");
        sheet.column("B").width(20);
        sheet.cell("C1").value("المنطقة");
        sheet.column("C").width(20);
        sheet.cell("D1").value("العنوان");
        sheet.column("D").width(30);
        sheet.cell("E1").value("المبلغ الكلي");
        sheet.column("E").width(15);
        sheet.cell("F1").value("الملاحظات");
        sheet.column("F").width(25);
        sheet.cell("G1").value("رقم الطلب");
        sheet.column("G").width(25);
        // Optional columns: leave empty for "غير معرف" and a quantity of 1.
        sheet.cell("H1").value("اسم الزبون");
        sheet.column("H").width(22);
        sheet.cell("I1").value("الكمية");
        sheet.column("I").width(10);
        // عمل Data Validation
        for (let row = 2; row <= 1000; row++) {
            // المحافظة
            sheet.cell(`B${row}`).dataValidation({
                type: "list",
                formula1: "=Governorates",
                allowBlank: true,
                showErrorMessage: true,
                showInputMessage: true,
                promptTitle: "اختر المحافظة",
                prompt: "اختر المحافظة من القائمة",
            });
            // // المنطقة (تتغير حسب المحافظة المختارة)
            // sheet.cell(`C${row}`).dataValidation({
            //   type: "list",
            //   formula1: `=INDIRECT(SUBSTITUTE(B${row}," ","_"))`,
            //   allowBlank: true,
            //   showErrorMessage: true,
            //   showInputMessage: true,
            //   promptTitle: "اختر المنطقة",
            //   prompt: "اختر المنطقة من القائمة",
            // });
            // صيغة رقم للمبلغ
            sheet.cell(`E${row}`).style("numberFormat", "#,##0");
            // اسم الزبون (اختياري)
            sheet.cell(`H${row}`).dataValidation({
                type: "textLength",
                operator: "lessThanOrEqual",
                formula1: "100",
                allowBlank: true,
                showInputMessage: true,
                promptTitle: "اسم الزبون (اختياري)",
                prompt: "اتركه فارغاً إذا كان غير معروف",
            });
            // الكمية (اختياري، الافتراضي 1)
            sheet.cell(`I${row}`).dataValidation({
                type: "whole",
                operator: "greaterThanOrEqual",
                formula1: "1",
                allowBlank: true,
                showInputMessage: true,
                promptTitle: "الكمية (اختياري)",
                prompt: "عدد صحيح، إذا تُرك فارغاً تكون الكمية 1",
                showErrorMessage: true,
                errorTitle: "كمية غير صحيحة",
                error: "أدخل عدداً صحيحاً 1 أو أكثر",
            });
        }
        // كتابة وإرسال الملف
        const buffer = await workbook.outputAsync();
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        res.setHeader("Content-Disposition", "attachment; filename=template.xlsx");
        res.send(Buffer.from(buffer));
    });
    updateOrderCsv = (0, catchAsync_1.catchAsync)(async (_req, res) => {
        const filePath = path_1.default.join(process.cwd(), "data", "orders.csv");
        const rows = [];
        // 1️⃣ Read CSV
        await new Promise((resolve, reject) => {
            fs_1.default.createReadStream(filePath)
                .pipe((0, csv_parser_1.default)())
                .on("data", (row) => rows.push(row))
                .on("end", resolve)
                .on("error", reject);
        });
        const updatedIds = [];
        const skippedIds = [];
        const cleanInt = (value) => !value || value === "NULL" ? null : Number(value);
        const cleanString = (value) => !value || value === "NULL" ? null : value;
        // 2️⃣ Run updates, 10 at a time (all at once took every database connection on big files)
        const runRow = async (row) => {
            if (!row.id || !row.status) {
                skippedIds.push(row.id);
                return;
            }
            const result = await db_1.prisma.order.updateMany({
                where: { id: row.id },
                data: {
                    status: row.status,
                    secondaryStatus: cleanString(row.secondaryStatus),
                    forwardedBranchId: cleanInt(row.forwardedBranchId),
                    receivedBranchId: cleanInt(row.receivedBranchId),
                    deliveryAgentId: cleanInt(row.deliveryAgentId),
                    branchId: cleanInt(row.branchId),
                },
            });
            if (result.count > 0) {
                updatedIds.push(row.id);
            }
            else {
                skippedIds.push(row.id);
            }
        };
        for (let i = 0; i < rows.length; i += 10) {
            await Promise.all(rows.slice(i, i + 10).map(runRow));
        }
        res.status(200).json({
            status: "success",
            totalRows: rows.length,
            updatedCount: updatedIds.length,
            skippedCount: skippedIds.length,
            updatedIds,
            skippedIds,
        });
    });
    getGeneralInfo = (0, catchAsync_1.catchAsync)(async (_req, res) => {
        res.status(200).json({
            login: "9647713642110",
            profile: "9647713642110",
        });
    });
}
exports.OrdersController = OrdersController;
//# sourceMappingURL=orders.controller.js.map