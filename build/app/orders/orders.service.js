"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OrdersService = void 0;
const client_1 = require("@prisma/client");
const config_1 = require("../../config");
const AppError_1 = require("../../lib/AppError");
const localize_1 = require("../../lib/localize");
const logger_1 = require("../../lib/logger");
// import { generateReceipts } from "./helpers/generateReceipts";
const branches_repository_1 = require("../branches/branches.repository");
const clients_repository_1 = require("../clients/clients.repository");
const employees_repository_1 = require("../employees/employees.repository");
const sendNotification_1 = require("../notifications/helpers/sendNotification");
const generateOrdersReport_1 = require("./helpers/generateOrdersReport");
const generateReceipts_1 = require("./helpers/generateReceipts");
const orders_repository_1 = require("./orders.repository");
const orders_responses_1 = require("./orders.responses");
const db_1 = require("../../database/db");
const locations_repository_1 = require("../locations/locations.repository");
const axios_1 = __importDefault(require("axios"));
const updateGeniStatus_1 = require("../../lib/updateGeniStatus");
const clientWebhook_1 = require("../../lib/clientWebhook");
const agentDailyLimit_1 = require("./helpers/agentDailyLimit");
const receivingAgentManager_1 = require("./receivingAgentManager");
const returnsRepository_1 = require("./returnsRepository");
const ordersRepository = new orders_repository_1.OrdersRepository();
const employeesRepository = new employees_repository_1.EmployeesRepository();
const clientsRepository = new clients_repository_1.ClientsRepository();
const branchesRepository = new branches_repository_1.BranchesRepository();
class OrdersService {
    createOrder = async (data) => {
        let confirmed;
        let status;
        if (data.loggedInUser.role === "CLIENT" ||
            data.loggedInUser.role === "CLIENT_ASSISTANT") {
            confirmed = false;
            status = client_1.OrderStatus.REGISTERED;
        }
        else {
            confirmed = true;
            status = client_1.OrderStatus.WITH_DELIVERY_AGENT;
        }
        if (Array.isArray(data.orderOrOrdersData)) {
            const createdOrders = [];
            for (const order of data.orderOrOrdersData) {
                let locationID = order.locationID;
                const clientID = await clientsRepository.getClientIDByStoreID({
                    storeID: order.storeID,
                });
                if (!clientID) {
                    throw new AppError_1.AppError("حصل حطأ في ايجاد صاحب المتجر", 500);
                }
                if (data.loggedInUser.role !== "COMPANY_MANAGER" &&
                    !data.loggedInUser.mainRepository &&
                    order.totalCost < 0) {
                    throw new AppError_1.AppError("غير مصرح لك إضافه طلبات بالسالب", 400);
                }
                let branchID = undefined;
                if (!locationID) {
                    const locations = await db_1.prisma.location.findMany({
                        where: {
                            governorate: order.governorate,
                            companyId: data.loggedInUser.companyID,
                        },
                    });
                    locationID =
                        locations.find((l) => (0, locations_repository_1.isGovernorateNamedLocation)(l.name, order.governorate))?.id ?? locations[0].id;
                }
                const branch = await branchesRepository.getBranchByLocation({
                    locationID: locationID,
                });
                if (!branch) {
                    throw new AppError_1.AppError("لا يوجد فرع مرتبط بالموقع", 500);
                }
                branchID = branch.id;
                const createdOrder = await ordersRepository.createOrder({
                    companyID: data.loggedInUser.companyID,
                    clientID,
                    loggedInUser: data.loggedInUser,
                    orderData: { ...order, confirmed, status, branchID, locationID },
                });
                if (!createdOrder) {
                    throw new AppError_1.AppError("Failed to create order", 500);
                }
                // @ts-expect-error Fix later
                createdOrders.push(createdOrder);
                // Update Order Timeline
                try {
                    // order created
                    if (createdOrder) {
                        await ordersRepository.updateOrderTimeline({
                            orderID: createdOrder.id,
                            data: {
                                type: "ORDER_CREATION",
                                date: createdOrder.createdAt,
                                old: null,
                                new: null,
                                by: {
                                    id: data.loggedInUser.id,
                                    name: data.loggedInUser.name,
                                },
                                message: `تم إنشاء الطلب من قبل ${data.loggedInUser.role === "CLIENT" ? "العميل" : "الموظف"} ${data.loggedInUser.name}`,
                            },
                        });
                    }
                }
                catch (error) {
                    logger_1.Logger.error(error);
                }
            }
            return createdOrders;
        }
        if (data.loggedInUser.role !== "COMPANY_MANAGER" &&
            !data.loggedInUser.mainRepository &&
            data.orderOrOrdersData.totalCost < 0) {
            throw new AppError_1.AppError("غير مصرح لك إضافه طلبات بالسالب", 400);
        }
        const clientID = await clientsRepository.getClientIDByStoreID({
            storeID: data.orderOrOrdersData.storeID,
        });
        if (!clientID) {
            throw new AppError_1.AppError("حصل خطأ في ايجاد صاحب المتجر", 500);
        }
        if (data.orderOrOrdersData.clientOrderReceiptId) {
            const clientReceipt = await db_1.prisma.clientOrderReceipt.findFirst({
                where: {
                    receiptNumber: data.orderOrOrdersData.clientOrderReceiptId,
                },
                select: {
                    id: true,
                    receiptNumber: true,
                    storeId: true,
                    branchId: true,
                    notes: true,
                    store: {
                        select: {
                            clientId: true,
                        },
                    },
                    order: {
                        select: {
                            id: true,
                        },
                    },
                },
            });
            if (clientReceipt?.order) {
                throw new AppError_1.AppError("تم اضافه الوصل مسبق", 500);
            }
            if (!clientReceipt?.store &&
                data.loggedInUser.branchId !== clientReceipt?.branchId) {
                throw new AppError_1.AppError("رقم الوصل غير صالح", 500);
            }
            if (clientReceipt?.store && clientID !== clientReceipt?.store?.clientId) {
                throw new AppError_1.AppError("رقم الوصل غير صالح", 500);
            }
            data.orderOrOrdersData.receiptNumber = clientReceipt?.receiptNumber;
            data.orderOrOrdersData.notes = clientReceipt?.notes || "";
            data.orderOrOrdersData.clientOrderReceiptId = clientReceipt?.id + "";
        }
        let branchID = undefined;
        let locationID = data.orderOrOrdersData.locationID;
        if (!locationID) {
            const g = data.orderOrOrdersData.governorate;
            const locations = await db_1.prisma.location.findMany({
                where: {
                    governorate: data.orderOrOrdersData.governorate,
                    companyId: data.loggedInUser.companyID,
                },
            });
            locationID =
                locations.find((l) => (0, locations_repository_1.isGovernorateNamedLocation)(l.name, g))?.id ?? locations[0].id;
        }
        const branch = await branchesRepository.getBranchByLocation({
            locationID: locationID,
        });
        if (!branch) {
            throw new AppError_1.AppError("لا يوجد فرع مرتبط بالموقع", 500);
        }
        branchID = branch.id;
        const createdOrder = await ordersRepository.createOrder({
            companyID: data.loggedInUser.companyID,
            clientID,
            loggedInUser: data.loggedInUser,
            orderData: {
                ...data.orderOrOrdersData,
                confirmed,
                status,
                branchID,
                locationID,
            },
        });
        // Update Order Timeline
        try {
            // order created
            if (createdOrder) {
                await ordersRepository.updateOrderTimeline({
                    orderID: createdOrder.id,
                    data: {
                        type: "ORDER_CREATION",
                        date: createdOrder.createdAt,
                        old: null,
                        new: null,
                        by: {
                            id: data.loggedInUser.id,
                            name: data.loggedInUser.name,
                        },
                        message: `تم إنشاء الطلب من قبل ${data.loggedInUser.role === "CLIENT" ? "العميل" : "الموظف"} ${data.loggedInUser.name}`,
                    },
                });
            }
        }
        catch (error) {
            logger_1.Logger.error(error);
        }
        return createdOrder;
    };
    createPaperOrder = async (data) => {
        const client = await db_1.prisma.client.findUnique({
            where: {
                id: data.loggedInUser.id,
            },
            select: {
                id: true,
                branch: {
                    select: {
                        id: true,
                        governorate: true,
                    },
                },
            },
        });
        const location = await db_1.prisma.location.findFirst({
            where: {
                governorateAr: locations_repository_1.governorateArabicNames[client?.branch?.governorate || "BAGHDAD"],
            },
            select: {
                id: true,
            },
        });
        const checkOrders = await db_1.prisma.order.findMany({
            where: {
                receiptNumber: data.receiptNumber,
                storeId: data.storeId,
                status: "READY_TO_SEND",
            },
        });
        if (checkOrders.length > 0) {
            throw new AppError_1.AppError("تم اضافة الطلب مسبقا", 404);
        }
        if (!client) {
            throw new AppError_1.AppError("خطأ في ايجاد العميل", 404);
        }
        const createdOrder = await ordersRepository.createPaperOrder({
            companyID: data.loggedInUser.companyID,
            clientID: client?.id,
            loggedInUser: data.loggedInUser,
            orderData: {
                storeID: data.storeId,
                branchID: client.branch?.id,
                receiptNumber: data.receiptNumber,
                governorate: client.branch?.governorate || "BAGHDAD",
                locationID: location?.id,
            },
        });
        return createdOrder;
    };
    getAllOrders = async (data) => {
        if (data.filters.receivingAgentID !== undefined) {
            const status = receivingAgentManager_1.managerOrderStatusSchema.parse(data.filters.status);
            const scope = (0, receivingAgentManager_1.receivingManagerOrderWhere)(data.loggedInUser, status, data.filters.receivingAgentID);
            const page = Number.isSafeInteger(data.filters.page) && data.filters.page > 0
                ? data.filters.page
                : 1;
            const size = Number.isSafeInteger(data.filters.size) && data.filters.size > 0
                ? Math.min(data.filters.size, 100)
                : 20;
            const result = await ordersRepository.getAllOrdersPaginated({
                loggedInUser: data.loggedInUser,
                // Receiving scope is based on the agent/client's branch, not the order's destination branch.
                filters: {
                    ...data.filters,
                    page,
                    size,
                    status,
                    branchID: undefined,
                    companyID: data.loggedInUser.companyID,
                    deliveryAgentID: undefined,
                    deleted: false,
                },
                additionalWhere: scope,
            });
            return { ...result, page, where: scope };
        }
        const clientID = data.loggedInUser.role === "CLIENT"
            ? data.loggedInUser.id
            : data.loggedInUser.role === "CLIENT_ASSISTANT"
                ? data.loggedInUser.clientId
                : data.filters.clientID;
        const deliveryAgentID = data.loggedInUser.role === client_1.EmployeeRole.DELIVERY_AGENT
            ? data.loggedInUser.id
            : data.filters.deliveryAgentID;
        const companyID = data.filters.companyID
            ? data.filters.companyID
            : data.loggedInUser.companyID || undefined;
        // Show only orders of the same governorate as the branch to the branch manager
        let governorate = data.filters.governorate;
        let branchID = data.filters.branchID;
        if (data.loggedInUser.role !== client_1.EmployeeRole.COMPANY_MANAGER &&
            data.loggedInUser.role !== client_1.AdminRole.ADMIN &&
            data.loggedInUser.role !== client_1.AdminRole.ADMIN_ASSISTANT &&
            data.loggedInUser.role !== client_1.ClientRole.CLIENT &&
            data.loggedInUser.role !== client_1.EmployeeRole.CLIENT_ASSISTANT &&
            data.loggedInUser.role !== client_1.EmployeeRole.ACCOUNTANT &&
            data.loggedInUser.role !== client_1.EmployeeRole.RECEIVING_AGENT &&
            data.loggedInUser.role !== client_1.EmployeeRole.ACCOUNT_MANAGER &&
            // A delivery agent's pickups («استلام شحنات») are his own orders but may
            // belong to other branches: like receiving agents, no branch filter there.
            !(data.loggedInUser.role === client_1.EmployeeRole.DELIVERY_AGENT &&
                data.filters.status === "WITH_RECEIVING_AGENT") &&
            !data.filters.orderType &&
            !data.loggedInUser.mainRepository) {
            if (!data.loggedInUser.branchId) {
                throw new AppError_1.AppError("انت غير مرتبط بفرع", 500);
            }
            // TODO: Every branch should have a governorate
            // governorate = data.filters.orderType ? undefined : branch.governorate;
            branchID = data.loggedInUser.branchId;
        }
        // show orders/statistics without client reports to the client unless he searches for them
        let clientReport = data.filters.clientReport;
        let deliveryAgentReport = data.filters.deliveryAgentReport;
        // Inquiry Employee Filters
        let inquiryStatuses = undefined;
        let inquiryGovernorates = undefined;
        let inquiryLocationsIDs = undefined;
        let inquiryBranchesIDs = undefined;
        let inquiryStoresIDs = undefined;
        let inquiryCompaniesIDs = undefined;
        let inquiryClientsIDs = undefined;
        let inquiryDeliveryAgentIDs = undefined;
        let orderType = data.filters.orderType;
        if (data.loggedInUser.role === "RECEIVING_AGENT") {
            const inquiryEmployeeStuff = await employeesRepository.getInquiryEmployeeStuff({
                employeeID: data.loggedInUser.id,
            });
            inquiryClientsIDs =
                inquiryEmployeeStuff.inquiryClients &&
                    inquiryEmployeeStuff.inquiryClients.length > 0
                    ? inquiryEmployeeStuff.inquiryClients
                    : undefined;
        }
        if (data.loggedInUser.role === "INQUIRY_EMPLOYEE") {
            const inquiryEmployeeStuff = await employeesRepository.getInquiryEmployeeStuff({
                employeeID: data.loggedInUser.id,
            });
            if (inquiryEmployeeStuff) {
                // if all filters are empty, that means he shouldnt see any orders
                if (inquiryEmployeeStuff.inquiryBranches?.length === 0 &&
                    inquiryEmployeeStuff.inquiryLocations?.length === 0 &&
                    inquiryEmployeeStuff.inquiryCompanies?.length === 0 &&
                    inquiryEmployeeStuff.inquiryStores?.length === 0 &&
                    inquiryEmployeeStuff.inquiryGovernorates?.length === 0 &&
                    inquiryEmployeeStuff.inquiryDeliveryAgents?.length === 0 &&
                    inquiryEmployeeStuff.inquiryStatuses?.length === 0) {
                    // TODO: Improve this
                    return {
                        page: data.filters.page,
                        pagesCount: 0,
                        orders: [],
                        ordersMetaData: {
                            totalCost: 0,
                            totalPaidAmount: 0,
                            totalUnpaidAmount: 0,
                            totalOrdersCount: 0,
                            totalDeliveredOrdersCount: 0,
                            totalReturnedOrdersCount: 0,
                            totalReplacedOrdersCount: 0,
                            totalUnDeliveredOrdersCount: 0,
                            totalUnReturnedOrdersCount: 0,
                            totalUnReplacedOrdersCount: 0,
                        },
                    };
                }
                orderType = inquiryEmployeeStuff.orderType || data.filters.orderType;
                inquiryStatuses =
                    inquiryEmployeeStuff.inquiryStatuses &&
                        inquiryEmployeeStuff.inquiryStatuses.length > 0
                        ? inquiryEmployeeStuff.inquiryStatuses
                        : undefined;
                inquiryGovernorates =
                    inquiryEmployeeStuff.inquiryGovernorates &&
                        inquiryEmployeeStuff.inquiryGovernorates.length > 0
                        ? inquiryEmployeeStuff.inquiryGovernorates
                        : undefined;
                inquiryLocationsIDs =
                    inquiryEmployeeStuff.inquiryLocations &&
                        inquiryEmployeeStuff.inquiryLocations.length > 0
                        ? inquiryEmployeeStuff.inquiryLocations
                        : undefined;
                inquiryBranchesIDs =
                    inquiryEmployeeStuff.inquiryBranches &&
                        inquiryEmployeeStuff.inquiryBranches.length > 0
                        ? inquiryEmployeeStuff.inquiryBranches
                        : undefined;
                inquiryStoresIDs =
                    inquiryEmployeeStuff.inquiryStores &&
                        inquiryEmployeeStuff.inquiryStores.length > 0
                        ? inquiryEmployeeStuff.inquiryStores
                        : undefined;
                inquiryDeliveryAgentIDs =
                    inquiryEmployeeStuff.inquiryDeliveryAgents &&
                        inquiryEmployeeStuff.inquiryDeliveryAgents.length > 0
                        ? inquiryEmployeeStuff.inquiryDeliveryAgents
                        : undefined;
                inquiryCompaniesIDs =
                    inquiryEmployeeStuff.inquiryCompanies &&
                        inquiryEmployeeStuff.inquiryCompanies.length > 0
                        ? inquiryEmployeeStuff.inquiryCompanies
                        : undefined;
            }
        }
        if (data.loggedInUser.role === "CLIENT_ASSISTANT") {
            const employee = await db_1.prisma.employee.findUnique({
                where: {
                    id: data.loggedInUser.id,
                },
                select: {
                    inquiryStores: true,
                },
            });
            inquiryStoresIDs = employee?.inquiryStores.map((s) => s.storeId);
        }
        if (data.loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT") {
            const employee = await db_1.prisma.employee.findUnique({
                where: {
                    id: data.loggedInUser.id,
                },
                select: {
                    inquiryStores: true,
                },
            });
            inquiryStoresIDs = employee?.inquiryStores.map((s) => s.storeId);
        }
        let size = data.filters.size || 500;
        const { orders, ordersMetaData, pagesCount, where } = await ordersRepository.getAllOrdersPaginated({
            filters: {
                ...data.filters,
                clientID,
                deliveryAgentID,
                companyID,
                governorate,
                branchID,
                clientReport,
                deliveryAgentReport,
                size,
                inquiryStatuses,
                inquiryGovernorates,
                inquiryLocationsIDs,
                inquiryBranchesIDs,
                inquiryStoresIDs,
                inquiryCompaniesIDs,
                inquiryClientsIDs,
                inquiryDeliveryAgentsIDs: inquiryDeliveryAgentIDs,
                orderType,
            },
            loggedInUser: data.loggedInUser,
        });
        return {
            where,
            page: data.filters.page,
            pagesCount: pagesCount,
            orders: orders,
            ordersMetaData: ordersMetaData,
        };
    };
    getBranchsOrdersCount = async (data) => {
        const companyID = data.filters.companyID
            ? data.filters.companyID
            : data.loggedInUser.companyID || undefined;
        let governorate = data.filters.governorate;
        const results = await ordersRepository.getBranchsOrdersCount({
            filters: {
                ...data.filters,
                companyID,
                governorate,
            },
            loggedInUser: data.loggedInUser,
        });
        return { results };
    };
    getAllOrdersApiKey = async (data) => {
        const clientID = data.loggedInUser.clientId;
        // Show only orders of the same governorate as the branch to the branch manager
        let governorate = data.filters.governorate;
        // show orders/statistics without client reports to the client unless he searches for them
        let clientReport = data.filters.clientReport;
        let size = data.filters.size || 200;
        if (data.filters.size > 200) {
            size = 200;
        }
        const { orders, ordersMetaData, pagesCount } = await ordersRepository.getAllOrdersPaginatedApiKey({
            filters: {
                ...data.filters,
                clientID,
                governorate,
                clientReport,
                size,
            },
            loggedInUser: data.loggedInUser,
        });
        return {
            page: data.filters.page,
            pagesCount: pagesCount,
            orders: orders,
            ordersMetaData: ordersMetaData,
        };
    };
    getOrder = async (data) => {
        const order = await ordersRepository.getOrder({
            orderID: data.params.orderID,
            loggedInUser: data.loggedInUser,
        });
        return order;
    };
    getOrderById = async (data) => {
        const order = await ordersRepository.getOrderById({
            orderID: data.params.orderID,
        });
        return order;
    };
    getOrderByIdApiKey = async (data) => {
        const order = await ordersRepository.getOrderByIdApiKey({
            orderID: data.params.orderID,
            clientId: data.loggedInUser.id,
        });
        if (!order) {
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        }
        return order;
    };
    updateOrder = async (data) => {
        if (data.loggedInUser.role !== "COMPANY_MANAGER" &&
            data.loggedInUser.role !== "BRANCH_MANAGER" &&
            data.loggedInUser.permissions?.includes("CHANGE_ORDER_DATA") !== true &&
            data.loggedInUser.role !== "CLIENT") {
            throw new AppError_1.AppError("ليس لديك صلاحية تعديل الطلب", 403);
        }
        if (!data.loggedInUser.permissions?.includes("CHANGE_ORDER_PAID_AMOUNT") &&
            data.orderData.paidAmount &&
            data.loggedInUser.role !== "COMPANY_MANAGER") {
            throw new AppError_1.AppError("ليس لديك صلاحية تعديل المبلغ المدفوع", 403);
        }
        if (data.loggedInUser.role !== "COMPANY_MANAGER" &&
            !data.loggedInUser.mainRepository &&
            ((data.orderData.totalCost && data.orderData.totalCost < 0) ||
                (data.orderData.paidAmount && data.orderData.paidAmount < 0))) {
            throw new AppError_1.AppError("غير مصرح لك تعديل طلبات بالسالب", 400);
        }
        let oldOrderData = await ordersRepository.getOrderById({
            orderID: data.params.orderID,
        });
        if (!oldOrderData) {
            oldOrderData = await ordersRepository.getOrderByReceiptNumber({
                orderReceiptNumber: data.params.orderID,
            });
            if (!oldOrderData) {
                throw new AppError_1.AppError("الطلب غير موجود", 404);
            }
        }
        // update order paid amount if new status is delivered or partially returned or replaced
        if (oldOrderData?.status !== data.orderData.status &&
            !data.orderData.paidAmount &&
            data.orderData.paidAmount !== 0 &&
            (data.orderData.status === client_1.OrderStatus.DELIVERED ||
                data.orderData.status === client_1.OrderStatus.PARTIALLY_RETURNED ||
                data.orderData.status === client_1.OrderStatus.REPLACED) &&
            oldOrderData.paidAmount === 0) {
            data.orderData.paidAmount = oldOrderData?.totalCost;
        }
        // update order total amount and paid amount if new status is returned
        if ((oldOrderData?.status !== data.orderData.status &&
            data.orderData.status === client_1.OrderStatus.RETURNED) ||
            (data.orderData.paidAmount &&
                data.orderData.status &&
                data.orderData.status !== client_1.OrderStatus.PARTIALLY_RETURNED &&
                data.orderData.status !== client_1.OrderStatus.REPLACED &&
                data.orderData.status !== client_1.OrderStatus.DELIVERED)) {
            // data.orderData.totalCost = 0;
            data.orderData.paidAmount = 0;
        }
        if (data.orderData.status &&
            oldOrderData?.status !== data.orderData.status) {
            // data.orderData.totalCost = 0;
            data.orderData.processed = false;
            data.orderData.processingStatus = "not_processed";
        }
        // if secondary status is changed to in_reposiroty, unlink the delivery agent
        if (oldOrderData?.secondaryStatus !== data.orderData.secondaryStatus &&
            data.orderData.secondaryStatus === "IN_REPOSITORY" &&
            (data.orderData.status === "IN_GOV_REPOSITORY" ||
                data.orderData.status === "IN_MAIN_REPOSITORY")) {
            data.orderData.deliveryAgentID = null;
            data.orderData.oldDeliveryAgentId = oldOrderData?.deliveryAgent?.id;
        }
        if (oldOrderData?.status === "RETURNED" &&
            data.orderData.secondaryStatus === "IN_REPOSITORY") {
            data.orderData.oldDeliveryAgentId = oldOrderData?.deliveryAgent?.id;
        }
        if (data.orderData.secondaryStatus === oldOrderData.secondaryStatus &&
            data.orderData.status === oldOrderData.status &&
            data.orderData.repositoryID === oldOrderData.repository?.id &&
            !data.orderData.deliveryAgentID &&
            !data.orderData.recipientName &&
            !data.orderData.recipientPhones &&
            !data.orderData.recipientAddress) {
            throw new AppError_1.AppError("لقد تم اضافه هذا الطلب مسبقا", 403);
        }
        if (data.orderData.status === oldOrderData.status &&
            data.orderData.deliveryAgentID === oldOrderData.deliveryAgent?.id &&
            !data.orderData.recipientName &&
            !data.orderData.recipientPhones &&
            !data.orderData.recipientAddress) {
            throw new AppError_1.AppError("لقد تم اضافه هذا الطلب مسبقا", 403);
        }
        // Picking an order up from the client: receiving agents, and delivery
        // agents who also collect orders (same «استلام شحنات» scan in the app).
        const receivesFromClient = data.orderData.status === "WITH_RECEIVING_AGENT" &&
            (data.loggedInUser.role === "RECEIVING_AGENT" ||
                data.loggedInUser.role === "DELIVERY_AGENT");
        if (data.orderData.status === oldOrderData.status &&
            (data.loggedInUser.role === "RECEIVING_AGENT" || receivesFromClient)) {
            throw new AppError_1.AppError("لقد تم اضافه هذا الطلب مسبقا", 403);
        }
        if (oldOrderData.status !== "READY_TO_SEND" &&
            oldOrderData.status !== "REGISTERED" &&
            data.loggedInUser.role === "DELIVERY_AGENT" &&
            data.orderData.status === "WITH_RECEIVING_AGENT") {
            throw new AppError_1.AppError("ليس مصرح لك استلام هذا الطلب", 403);
        }
        if (data.orderData.totalCost &&
            !data.loggedInUser.mainRepository &&
            oldOrderData.status !== "READY_TO_SEND" &&
            oldOrderData.status !== "REGISTERED") {
            throw new AppError_1.AppError("ليس لديك صلاحية تغيير مبلغ الوصل", 403);
        }
        // The order is assigned to whoever scanned it (receiving agent as before;
        // a delivery agent too, even when the client has its own receiving agent).
        if (receivesFromClient) {
            data.orderData.deliveryAgentID = data.loggedInUser.id;
            data.orderData.secondaryStatus = "WITH_AGENT";
        }
        if (data.orderData.governorate &&
            data.orderData.locationID &&
            (oldOrderData.status === "REGISTERED" ||
                oldOrderData.status === "READY_TO_SEND")) {
            const branch = await branchesRepository.getBranchByLocation({
                locationID: data.orderData.locationID,
            });
            if (!branch) {
                throw new AppError_1.AppError("لا يوجد فرع مرتبط بالموقع", 500);
            }
            data.orderData.branchID = branch.id;
        }
        if (data.orderData.status &&
            (oldOrderData.status === "DELIVERED" ||
                oldOrderData.hasReturnedClientReport) &&
            !data.loggedInUser.permissions.includes("CHANGE_CLOSED_ORDER_STATUS") &&
            !(oldOrderData.status === "DELIVERED" &&
                data.orderData.status === "PARTIALLY_RETURNED" &&
                data.loggedInUser.permissions.includes("UPADE_DELIVERED_TO_PARTIAL"))) {
            throw new AppError_1.AppError("لا يمكنك تغيير حالة طلبية مغلقة", 403);
        }
        if (data.orderData.branchID) {
            if (oldOrderData.client.branchId !== data.orderData.branchID) {
                data.orderData.forwardedBranchId = oldOrderData.client.branchId;
                data.orderData.receivedBranchId = data.orderData.branchID;
            }
            else if (oldOrderData.client.branchId === data.orderData.branchID) {
                data.orderData.forwardedBranchId = -1;
                data.orderData.receivedBranchId = -1;
            }
        }
        if (oldOrderData.deliveryAgent && data.orderData.deliveryAgentID) {
            // data.orderData.status = undefined;
            data.orderData.secondaryStatus = "WITH_AGENT";
        }
        if (data.loggedInUser.companyID !== oldOrderData.company.id &&
            oldOrderData.forwarded &&
            ((data.orderData.status &&
                data.orderData.status !== oldOrderData.status) ||
                data.orderData.paidAmount ||
                data.orderData.totalCost)) {
            throw new AppError_1.AppError("الطلب محال إلي شركة اخري", 403);
        }
        if (typeof data.orderData.paidAmount === "number" &&
            !data.loggedInUser.permissions?.includes("CHANGE_CLOSED_ORDER_PAID") &&
            data.orderData.paidAmount !== oldOrderData.paidAmount &&
            (oldOrderData.hasDeliveredClientReport ||
                oldOrderData.hasMainForwardedReport ||
                oldOrderData.companyReport.some((r) => (r.secondaryType === "RETURNED" ||
                    r.secondaryType === "DELIVERED") &&
                    r.deleted === false) ||
                oldOrderData.hasMainReceivedReport)) {
            throw new AppError_1.AppError("ليس مصرح لك تغيير المبلغ المدفوع", 400);
        }
        const saveOrder = () => ordersRepository.updateOrder({
            orderID: oldOrderData.id,
            loggedInUser: data.loggedInUser,
            orderData: data.orderData,
        }, oldOrderData);
        // Delivery agents' daily limit: a new delivery assignment (not a pickup)
        // is checked and saved one at a time per agent.
        const newAgentID = typeof data.orderData.deliveryAgentID === "number" &&
            data.orderData.deliveryAgentID !== oldOrderData.deliveryAgent?.id &&
            data.orderData.status !== "WITH_RECEIVING_AGENT"
            ? data.orderData.deliveryAgentID
            : undefined;
        const newOrder = newAgentID
            ? await (0, agentDailyLimit_1.withAgentLock)(newAgentID, async () => {
                await (0, agentDailyLimit_1.assertAgentCanTakeOrder)(newAgentID);
                return saveOrder();
            })
            : await saveOrder();
        if (!newOrder) {
            throw new AppError_1.AppError("فشل تحديث الطلب", 500);
        }
        // Update Order Timeline
        try {
            // The client's webhook is called when the status changes, and also when the paid
            // amount changes in any status (then the body carries the new paidAmount).
            const paidAmountChanged = newOrder.paidAmount !== oldOrderData.paidAmount;
            if ((data.orderData.status && oldOrderData.status !== newOrder.status) ||
                paidAmountChanged) {
                (0, clientWebhook_1.notifyClientWebhook)({
                    clientId: newOrder.client.id,
                    orderId: newOrder.id,
                    receiptNumber: newOrder.receiptNumber,
                    status: newOrder.status,
                    paidAmount: newOrder.paidAmount,
                    paidAmountChanged,
                    note: data.orderData.notes,
                }).catch((err) => {
                    console.error("[webhook] unhandled:", err);
                });
            }
            if ((data.orderData.status && oldOrderData.status !== newOrder.status) ||
                (data.orderData.notes && data.orderData.notes !== oldOrderData.notes)) {
                // send notification to client
                if (data.loggedInUser.role !== "DELIVERY_AGENT" &&
                    data.loggedInUser.role !== "RECEIVING_AGENT" &&
                    newOrder.deliveryAgent) {
                    await (0, sendNotification_1.sendNotification)({
                        orderId: newOrder.id,
                        userID: newOrder.deliveryAgent?.id,
                        title: `تم تغيير حالة الطلب رقم ${newOrder.receiptNumber} إلى ${(0, localize_1.localizeOrderStatus)(newOrder.status)} ${newOrder.notes ? `(${newOrder.notes})` : ""}`,
                        content: `تم تغيير حالة الطلب رقم ${newOrder.receiptNumber} إلى ${(0, localize_1.localizeOrderStatus)(newOrder.status)} ${newOrder.notes ? `(${newOrder.notes})` : ""}`,
                    });
                }
                if (data.orderData.status === "DELIVERED" ||
                    data.orderData.status === "PARTIALLY_RETURNED" ||
                    data.orderData.status === "REPLACED" ||
                    data.orderData.status === "RETURNED" ||
                    data.orderData.status === "RESEND" ||
                    data.orderData.status === "POSTPONED" ||
                    data.orderData.status === "PROCESSING") {
                    const orderInquiryEmployees = await ordersRepository.getOrderInquiryEmployeesForNotifications({
                        orderID: oldOrderData.id,
                    });
                    const clientAssitants = await db_1.prisma.employee.findMany({
                        where: {
                            AND: [
                                {
                                    role: {
                                        in: ["CLIENT_ASSISTANT", "EMPLOYEE_CLIENT_ASSISTANT"],
                                    },
                                },
                                {
                                    OR: [
                                        {
                                            clientId: oldOrderData.client.id,
                                        },
                                        {
                                            inquiryStores: {
                                                some: {
                                                    storeId: oldOrderData.store.id,
                                                },
                                            },
                                        },
                                    ],
                                },
                            ],
                        },
                        select: {
                            id: true,
                            orderStatus: true,
                        },
                    });
                    clientAssitants.forEach(async (e) => {
                        if (data.orderData.status &&
                            e.orderStatus.includes(data.orderData.status)) {
                            await (0, sendNotification_1.sendNotification)({
                                orderId: newOrder.id,
                                userID: e.id,
                                title: `تم تغيير حالة الطلب رقم ${newOrder.receiptNumber} إلى ${(0, localize_1.localizeOrderStatus)(newOrder.status)} ${newOrder.notes ? `(${newOrder.notes})` : ""}`,
                                content: `تم تغيير حالة الطلب رقم ${newOrder.receiptNumber} إلى ${(0, localize_1.localizeOrderStatus)(newOrder.status)} ${newOrder.notes ? `(${newOrder.notes})` : ""}`,
                            });
                        }
                    });
                    orderInquiryEmployees.forEach(async (e) => {
                        await (0, sendNotification_1.sendNotification)({
                            orderId: newOrder.id,
                            userID: e.id,
                            title: `تم تغيير حالة الطلب رقم ${newOrder.receiptNumber} إلى ${(0, localize_1.localizeOrderStatus)(newOrder.status)} ${newOrder.notes ? `(${newOrder.notes})` : ""}`,
                            content: `تم تغيير حالة الطلب رقم ${newOrder.receiptNumber} إلى ${(0, localize_1.localizeOrderStatus)(newOrder.status)} ${newOrder.notes ? `(${newOrder.notes})` : ""}`,
                        });
                    });
                    if (data.orderData.status !== "POSTPONED") {
                        await (0, sendNotification_1.sendNotification)({
                            orderId: newOrder.id,
                            userID: newOrder.client.id,
                            title: `تم تغيير حالة الطلب رقم ${newOrder.receiptNumber} إلى ${(0, localize_1.localizeOrderStatus)(newOrder.status)} ${newOrder.notes ? `(${newOrder.notes})` : ""}`,
                            content: `تم تغيير حالة الطلب رقم ${newOrder.receiptNumber} إلى ${(0, localize_1.localizeOrderStatus)(newOrder.status)} ${newOrder.notes ? `(${newOrder.notes})` : ""}`,
                        });
                    }
                }
                if (newOrder.status !== "IN_GOV_REPOSITORY" &&
                    newOrder.status !== "IN_MAIN_REPOSITORY") {
                    let message = "";
                    if (newOrder.status === "WITH_RECEIVING_AGENT") {
                        message =
                            data.loggedInUser.role === "DELIVERY_AGENT"
                                ? "تم استلام الطلب من العميل بواسطه مندوب التوصيل"
                                : "تم استلام الطلب من العميل بواسطه مندوب الاستلام";
                    }
                    else if (data.orderData.status !== oldOrderData.status) {
                        message = `تم تغيير حالة الطلب من ${(0, localize_1.localizeOrderStatus)(oldOrderData.status)} إلى ${(0, localize_1.localizeOrderStatus)(newOrder.status)} ${newOrder.status === "PROCESSING" ||
                            newOrder.status === "POSTPONED" ||
                            newOrder.status === "RETURNED"
                            ? newOrder.notes
                                ? `(${newOrder.notes})`
                                : ""
                            : ""}`;
                    }
                    else {
                        message = `تم تغيير نوع الحاله من ${oldOrderData.notes} الي ${newOrder.notes}`;
                    }
                    await ordersRepository.updateOrderTimeline({
                        orderID: oldOrderData.id,
                        data: {
                            type: "STATUS_CHANGE",
                            date: newOrder.updatedAt,
                            old: { value: oldOrderData.status },
                            new: { value: newOrder.status },
                            by: { id: data.loggedInUser.id, name: data.loggedInUser.name },
                            message: message,
                        },
                    });
                }
            }
            // Update delivery agent
            if (data.orderData.deliveryAgentID &&
                oldOrderData.deliveryAgent?.id !== newOrder.deliveryAgent?.id &&
                newOrder.status !== "WITH_RECEIVING_AGENT") {
                await ordersRepository.updateOrderTimeline({
                    orderID: oldOrderData.id,
                    data: {
                        type: "DELIVERY_AGENT_CHANGE",
                        date: newOrder.updatedAt,
                        old: oldOrderData.deliveryAgent && {
                            id: oldOrderData.deliveryAgent.id,
                            name: oldOrderData.deliveryAgent.name,
                        },
                        new: newOrder.deliveryAgent && {
                            id: newOrder.deliveryAgent.id,
                            name: newOrder.deliveryAgent.name,
                        },
                        by: {
                            id: data.loggedInUser.id,
                            name: data.loggedInUser.name,
                        },
                        message: `تم تعيين مندوب التوصيل ${newOrder.deliveryAgent?.name} بواسطة ${data.loggedInUser.name}`,
                    },
                });
            }
            // Update CLIENT
            if (data.orderData.clientID &&
                oldOrderData.client?.id !== newOrder.client.id) {
                await ordersRepository.updateOrderTimeline({
                    orderID: oldOrderData.id,
                    data: {
                        type: "CLIENT_CHANGE",
                        date: newOrder.updatedAt,
                        old: {
                            id: oldOrderData.client.id,
                            name: oldOrderData.client.name,
                        },
                        new: {
                            id: newOrder.client.id,
                            name: newOrder.client.name,
                        },
                        by: {
                            id: data.loggedInUser.id,
                            name: data.loggedInUser.name,
                        },
                        message: `تم تغيير العميل من ${oldOrderData.client?.name} إلى ${newOrder.client.name}`,
                    },
                });
            }
            // Update Repository
            if ((data.orderData.repositoryID &&
                oldOrderData?.repository?.id !== newOrder.repository?.id) ||
                (data.orderData.secondaryStatus !== oldOrderData.secondaryStatus &&
                    data.orderData.repositoryID)) {
                await ordersRepository.updateOrderTimeline({
                    orderID: oldOrderData.id,
                    data: {
                        type: "REPOSITORY_CHANGE",
                        date: newOrder.updatedAt,
                        old: oldOrderData.repository && {
                            id: oldOrderData.repository.id,
                            name: oldOrderData.repository.name,
                        },
                        new: newOrder.repository && {
                            id: newOrder.repository.id,
                            name: newOrder.repository.name,
                        },
                        by: {
                            id: data.loggedInUser.id,
                            name: data.loggedInUser.name,
                        },
                        message: newOrder.secondaryStatus === "IN_REPOSITORY"
                            ? `تم ادخال الطلب الي مخزن ${newOrder.repository?.name}`
                            : `تم ارسال الطلب الي مخزن ${newOrder.repository?.name}`,
                    },
                });
            }
            // Update Branch
            if (data.orderData.branchID &&
                oldOrderData?.branch?.id !== newOrder.branch?.id &&
                !data.orderData.repositoryID) {
                await ordersRepository.updateOrderTimeline({
                    orderID: oldOrderData.id,
                    data: {
                        type: "BRANCH_CHANGE",
                        date: newOrder.updatedAt,
                        old: oldOrderData.branch && {
                            id: oldOrderData.branch.id,
                            name: oldOrderData.branch.name,
                        },
                        new: newOrder.branch && {
                            id: newOrder.branch.id,
                            name: newOrder.branch.name,
                        },
                        by: {
                            id: data.loggedInUser.id,
                            name: data.loggedInUser.name,
                        },
                        message: oldOrderData.branch && newOrder.branch
                            ? `تم تغيير الفرع من ${oldOrderData.branch.name} إلى ${newOrder.branch.name}`
                            : oldOrderData.branch && !newOrder.branch
                                ? `تم إلغاء الفرع ${oldOrderData.branch.name}`
                                : !oldOrderData.branch && newOrder.branch
                                    ? `تم تعيين الفرع ${newOrder.branch.name}`
                                    : "",
                    },
                });
            }
            // Update paid amount
            if ((data.orderData.paidAmount || data.orderData.paidAmount === 0) &&
                +oldOrderData.paidAmount !== +newOrder.paidAmount) {
                await ordersRepository.updateOrderTimeline({
                    orderID: oldOrderData.id,
                    data: {
                        type: "PAID_AMOUNT_CHANGE",
                        date: newOrder.updatedAt,
                        old: {
                            value: oldOrderData.paidAmount,
                        },
                        new: {
                            value: newOrder.paidAmount,
                        },
                        by: {
                            id: data.loggedInUser.id,
                            name: data.loggedInUser.name,
                        },
                        message: `تم تغيير المبلغ المدفوع من ${oldOrderData.paidAmount} إلى ${newOrder.paidAmount}`,
                    },
                });
            }
            if (data.orderData.receiptNumber &&
                oldOrderData.receiptNumber !== newOrder.receiptNumber) {
                await ordersRepository.updateOrderTimeline({
                    orderID: oldOrderData.id,
                    data: {
                        type: "OTHER",
                        date: newOrder.updatedAt,
                        old: null,
                        new: null,
                        by: {
                            id: data.loggedInUser.id,
                            name: data.loggedInUser.name,
                        },
                        message: `تم تغيير رقم الوصل من ${oldOrderData.receiptNumber} إلى ${newOrder.receiptNumber} بواسطة ${data.loggedInUser.name}`,
                    },
                });
            }
            // Update total costr
            if ((data.orderData.totalCost || data.orderData.totalCost === 0) &&
                +oldOrderData.totalCost !== +newOrder.totalCost) {
                await ordersRepository.updateOrderTimeline({
                    orderID: oldOrderData.id,
                    data: {
                        type: "PAID_AMOUNT_CHANGE",
                        date: newOrder.updatedAt,
                        old: {
                            value: oldOrderData.totalCost,
                        },
                        new: {
                            value: newOrder.totalCost,
                        },
                        by: {
                            id: data.loggedInUser.id,
                            name: data.loggedInUser.name,
                        },
                        message: `تم تغيير المبلغ الكلي من ${oldOrderData.totalCost} إلى ${newOrder.totalCost}`,
                    },
                });
            }
            // Update status (partner systems; not from the offline device)
            if (!config_1.isOfflineMode &&
                (oldOrderData.status !== newOrder.status ||
                    newOrder.paidAmount !== oldOrderData.paidAmount) &&
                oldOrderData.forwarded &&
                oldOrderData.forwardedFromId !== oldOrderData.company.id) {
                const companyId = oldOrderData.company.id;
                const webhookUrl = oldOrderData.forwardedFrom?.webhookUrl;
                const token = oldOrderData.forwardedFrom?.password;
                if ((oldOrderData.forwardedFromId === 84 ||
                    oldOrderData.forwardedFromId === 89 ||
                    oldOrderData.forwardedFromId === 91 ||
                    oldOrderData.forwardedFromId === 100 ||
                    oldOrderData.forwardedFromId === 87) &&
                    (newOrder.status === "DELIVERED" ||
                        newOrder.status === "REPLACED" ||
                        newOrder.status === "RETURNED" ||
                        newOrder.status === "PROCESSING" ||
                        newOrder.status === "POSTPONED" ||
                        newOrder.status === "WITH_DELIVERY_AGENT" ||
                        newOrder.status === "RESEND" ||
                        newOrder.status === "PARTIALLY_RETURNED")) {
                    await (0, updateGeniStatus_1.updateExternalOrderStatus)(oldOrderData.shipment_number, webhookUrl, oldOrderData.forwardedFrom?.username || "", oldOrderData.forwardedFrom?.password || "", oldOrderData.forwardedFrom?.registrationText || "", data.orderData.status ? data.orderData.status : newOrder.status, {
                        return_reason: data.orderData.status === "RETURNED"
                            ? data.orderData.notes
                            : undefined,
                        postponed_reason: data.orderData.status === "POSTPONED"
                            ? data.orderData.notes
                            : undefined,
                        new_amount_iqd: data.orderData.paidAmount
                            ? data.orderData.paidAmount + ""
                            : undefined,
                        treated_message: data.orderData.status === "PROCESSING"
                            ? data.orderData.notes
                            : undefined,
                        postponed_date_id: data.orderData.status === "POSTPONED"
                            ? (0, updateGeniStatus_1.toPostponedDateId)(data.orderData.notes)
                            : undefined,
                    });
                }
                else if (webhookUrl) {
                    const payload = {
                        id: newOrder.id,
                        receiptNumber: newOrder.receiptNumber,
                        notes: newOrder.notes,
                        status: newOrder.status,
                    };
                    if (newOrder.status === "DELIVERED" ||
                        newOrder.status === "PARTIALLY_RETURNED" ||
                        newOrder.status === "REPLACED") {
                        payload.paidAmount = newOrder.paidAmount;
                    }
                    try {
                        await axios_1.default.post(webhookUrl, payload, {
                            headers: {
                                "Content-Type": "application/json",
                                ...(token && { Authorization: `Bearer ${token}` }),
                            },
                            timeout: 10000,
                        });
                    }
                    catch (error) {
                        console.error(`Webhook failed for company ${companyId}`, error);
                    }
                }
            }
        }
        catch (error) {
            logger_1.Logger.error(error);
        }
        return newOrder;
    };
    updateOrderForClient = async (data) => {
        if (data.loggedInUser.role !== "CLIENT") {
            throw new AppError_1.AppError("ليس لديك صلاحية تعديل الطلب", 403);
        }
        if (data.orderData.totalCost && data.orderData.totalCost < 0) {
            throw new AppError_1.AppError("غير مصرح لك تعديل طلبات بالسالب", 400);
        }
        let oldOrderData = await ordersRepository.getOrderById({
            orderID: data.params.orderID,
        });
        if (!oldOrderData) {
            oldOrderData = await ordersRepository.getOrderByReceiptNumber({
                orderReceiptNumber: data.params.orderID,
            });
            if (!oldOrderData) {
                throw new AppError_1.AppError("الطلب غير موجود", 404);
            }
        }
        // A client may only edit their own orders.
        if (oldOrderData.client?.id !== data.loggedInUser.id) {
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        }
        if (oldOrderData.status !== "REGISTERED" &&
            oldOrderData.status !== "READY_TO_SEND") {
            throw new AppError_1.AppError("لا يمكن تغيير حالة الطلب بعد الاستلام", 400);
        }
        if (data.orderData.governorate && data.orderData.locationID) {
            const branch = await branchesRepository.getBranchByLocation({
                locationID: data.orderData.locationID,
            });
            if (!branch) {
                throw new AppError_1.AppError("لا يوجد فرع مرتبط بالموقع", 500);
            }
            data.orderData.branchID = branch.id;
        }
        const newOrder = await ordersRepository.updateOrderForClient({
            orderID: oldOrderData.id,
            loggedInUser: data.loggedInUser,
            orderData: data.orderData,
        }, oldOrderData);
        if (!newOrder) {
            throw new AppError_1.AppError("فشل تحديث الطلب", 500);
        }
        return newOrder;
    };
    resenOrderByClient = async (data) => {
        const order = await db_1.prisma.order.findFirst({
            where: {
                id: data.id,
                clientId: data.clientId,
            },
        });
        if (!order) {
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        }
        const updated = await db_1.prisma.order.update({
            where: {
                id: order.id,
            },
            data: {
                clientNotes: data.notes,
                status: "RESEND",
            },
        });
        try {
            const orderInquiryEmployees = await ordersRepository.getOrderInquiryEmployeesForNotifications({
                orderID: order.id,
            });
            orderInquiryEmployees.forEach(async (e) => {
                await (0, sendNotification_1.sendNotification)({
                    orderId: order.id,
                    userID: e.id,
                    title: `تم اعاده ارسال الطلب رقم ${order.receiptNumber} من قبل العميل -
           الملاحظه - ${data.notes}`,
                    content: ``,
                    type: "RESEND",
                });
            });
            if (order.deliveryAgentId) {
                await (0, sendNotification_1.sendNotification)({
                    orderId: order.id,
                    userID: order.deliveryAgentId,
                    title: `تم اعاده ارسال الطلب رقم ${order.receiptNumber} من قبل العميل -
           الملاحظه - ${data.notes}`,
                    content: ``,
                    type: "RESEND",
                });
            }
        }
        catch (error) {
            logger_1.Logger.error(error);
        }
        return { order: updated };
    };
    forwardOrderToCompany = async (data) => {
        const checkOrders = await db_1.prisma.order.findMany({
            where: {
                OR: [
                    {
                        receiptNumber: data.receiptNumber,
                    },
                    {
                        id: data.receiptNumber,
                    },
                ],
                status: {
                    notIn: ["RETURNED", "PARTIALLY_RETURNED", "REPLACED", "DELIVERED"],
                },
                companyId: data.loggedInUser.companyID,
                deleted: false,
            },
            select: orders_responses_1.orderSelect,
        });
        if (checkOrders.length === 0) {
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        }
        if (checkOrders.length > 1) {
            return {
                multi: true,
                data: checkOrders.map((order) => (0, orders_responses_1.orderReform)(order)),
            };
        }
        else {
            let oldOrder = checkOrders[0];
            if (oldOrder.forwarded && oldOrder.company.id === data.companyId) {
                throw new AppError_1.AppError("تم احالة الطلب مسبقا", 400);
            }
            const updatedOrder = await db_1.prisma.order.update({
                where: {
                    id: oldOrder.id,
                },
                data: {
                    companyId: data.companyId,
                    forwardedFromId: oldOrder.company.id,
                    forwarded: true,
                    forwardedById: data.loggedInUser.id,
                    secondaryStatus: "SEND_TO_COMPANY",
                    forwardedAt: new Date(),
                },
                select: {
                    id: true,
                    updatedAt: true,
                    company: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                    forwardedFrom: {
                        select: {
                            id: true,
                            name: true,
                        },
                    },
                },
            });
            await ordersRepository.updateOrderTimeline({
                orderID: updatedOrder.id,
                data: {
                    type: "COMPANY_CHANGE",
                    date: updatedOrder.updatedAt,
                    old: {
                        id: updatedOrder.forwardedFrom?.id,
                        name: updatedOrder.forwardedFrom?.name,
                    },
                    new: {
                        id: updatedOrder.company?.id,
                        name: updatedOrder.company?.name,
                    },
                    by: { id: data.loggedInUser.id, name: data.loggedInUser.name },
                    message: `تم احاله الطلب من  ${updatedOrder.forwardedFrom?.name} إلي ${updatedOrder.company.name}`,
                },
            });
            return updatedOrder;
        }
    };
    bulkForwardOrdersToCompany = async (data) => {
        const updatedOrders = await db_1.prisma.order.updateMany({
            where: {
                id: { in: data.orderIds },
                forwarded: false,
            },
            data: {
                companyId: data.companyId,
                forwardedFromId: data.loggedInUser.companyID,
                forwarded: true,
                forwardedById: data.loggedInUser.id,
                secondaryStatus: "SEND_TO_COMPANY",
                forwardedAt: new Date(),
            },
        });
        const newCompany = await db_1.prisma.company.findUnique({
            where: {
                id: data.companyId,
            },
        });
        const oldCompany = await db_1.prisma.company.findUnique({
            where: {
                id: data.loggedInUser.companyID,
            },
        });
        await ordersRepository.updateManyOrderTimeline({
            orderIDs: data.orderIds,
            data: {
                type: "COMPANY_CHANGE",
                date: new Date(),
                old: {
                    id: oldCompany?.id,
                    name: oldCompany?.name,
                },
                new: {
                    id: newCompany?.id,
                    name: newCompany?.name,
                },
                by: { id: data.loggedInUser.id, name: data.loggedInUser.name },
                message: `تم احاله الطلب من  ${oldCompany?.name} إلي ${newCompany?.name}`,
            },
        });
        return updatedOrders;
    };
    changeOrderClient = async (data) => {
        const order = await db_1.prisma.order.findUnique({
            where: {
                id: data.orderId,
            },
            select: {
                id: true,
                client: {
                    select: {
                        id: true,
                        branchId: true,
                        user: {
                            select: {
                                name: true,
                            },
                        },
                    },
                },
            },
        });
        if (!order) {
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        }
        if (data.loggedInUser.role !== "COMPANY_MANAGER" &&
            !data.loggedInUser.mainRepository &&
            order?.client.branchId !== data.loggedInUser.branchId) {
            throw new AppError_1.AppError("الطلب غير تابع إلي الفرع الخاص بك", 500);
        }
        const updatedOrder = await db_1.prisma.order.update({
            where: {
                id: data.orderId,
            },
            data: {
                clientId: data.clientID,
                storeId: data.storeID,
            },
            select: {
                id: true,
                clientId: true,
                updatedAt: true,
                client: {
                    select: {
                        id: true,
                        branchId: true,
                        user: {
                            select: {
                                name: true,
                            },
                        },
                    },
                },
            },
        });
        await ordersRepository.updateOrderTimeline({
            orderID: updatedOrder.id,
            data: {
                type: "CLIENT_CHANGE",
                date: updatedOrder.updatedAt,
                old: {
                    id: order.client.id,
                    name: order.client.user.name,
                },
                new: {
                    id: updatedOrder.clientId,
                    name: updatedOrder.client.user.name,
                },
                by: {
                    id: data.loggedInUser.id,
                    name: data.loggedInUser.name,
                },
                message: `لقد تم تغيير العميل من ${order.client.user.name} إلي ${updatedOrder.client.user.name}`,
            },
        });
        return updatedOrder;
    };
    repositoryConfirmOrderByReceiptNumber = async (data) => {
        const oldOrderData = await ordersRepository.getOrderByReceiptNumber({
            orderReceiptNumber: data.params.orderReceiptNumber,
        });
        if (!oldOrderData) {
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        }
        if (oldOrderData.status !== client_1.OrderStatus.RETURNED &&
            oldOrderData.status !== client_1.OrderStatus.REPLACED &&
            oldOrderData.status !== client_1.OrderStatus.PARTIALLY_RETURNED) {
            throw new AppError_1.AppError("لا يمكن تأكيد الطلب لأن حالته ليست راجع كلي او جزئي او استبدال", 400);
        }
        const repositoryReport = oldOrderData.repositoryReport.find((r) => r.secondaryType === "RETURNED");
        // Remove the order from the repository report
        if (repositoryReport) {
            await ordersRepository.removeOrderFromRepositoryReport({
                orderID: oldOrderData.id,
                repositoryReportID: repositoryReport.id,
                orderData: {
                    totalCost: oldOrderData.totalCost,
                    paidAmount: oldOrderData.paidAmount,
                    deliveryCost: oldOrderData.deliveryCost,
                    clientNet: oldOrderData.clientNet,
                    deliveryAgentNet: oldOrderData.deliveryAgentNet,
                    companyNet: oldOrderData.companyNet,
                    governorate: oldOrderData.governorate,
                },
            });
        }
        // Update the order repository
        const newOrder = await this.updateOrder({
            params: {
                orderID: oldOrderData.id,
            },
            loggedInUser: data.loggedInUser,
            orderData: data.orderData,
        });
        return newOrder;
    };
    deleteOrder = async (data) => {
        await ordersRepository.deleteOrder({
            orderID: data.params.orderID,
        });
    };
    createOrdersReceipts = async (data) => {
        if (data.loggedInUser.role === "CLIENT" &&
            data.ordersIDs.selectedAll === true) {
            const orders = await db_1.prisma.order.findMany({
                where: {
                    status: "REGISTERED",
                    deleted: false,
                    client: {
                        id: data.loggedInUser.id,
                    },
                },
                orderBy: {
                    createdAt: "desc",
                },
                select: orders_responses_1.orderSelect,
            });
            await db_1.prisma.order.updateMany({
                where: {
                    status: "REGISTERED",
                    deleted: false,
                    client: {
                        id: data.loggedInUser.id,
                    },
                },
                data: {
                    printed: true,
                },
            });
            const reformedOrders = orders.map(orders_responses_1.orderReform);
            const pdf = await (0, generateReceipts_1.generateReceipts)(reformedOrders);
            return pdf;
        }
        else {
            let orders = await ordersRepository.getOrdersByIDs(data.ordersIDs);
            if (data.loggedInUser.role === "CLIENT" ||
                data.loggedInUser.role === "CLIENT_ASSISTANT") {
                const ownerId = data.loggedInUser.role === "CLIENT"
                    ? data.loggedInUser.id
                    : data.loggedInUser.clientId;
                // Ignore IDs that belong to other clients.
                orders = orders.filter((order) => order?.client?.id === ownerId);
                if (orders.length === 0) {
                    throw new AppError_1.AppError("الطلبات غير موجودة", 404);
                }
                const ownOrderIDs = orders.map((order) => order?.id);
                const createdPdf = await db_1.prisma.savedPdf.create({
                    data: {
                        ordersCount: ownOrderIDs.length,
                        clientId: data.loggedInUser.role === "CLIENT"
                            ? data.loggedInUser.id
                            : data.loggedInUser.clientId,
                    },
                });
                await db_1.prisma.order.updateMany({
                    where: {
                        id: {
                            in: ownOrderIDs,
                        },
                    },
                    data: {
                        printed: true,
                        pdfId: createdPdf.id,
                    },
                });
            }
            const pdf = await (0, generateReceipts_1.generateReceipts)(orders);
            return pdf;
        }
    };
    getOrdersReportPDF = async (data) => {
        let orders;
        let ordersIDs = [];
        if (data.ordersData.ordersIDs === "*") {
            orders = (await this.getAllOrders({
                filters: { ...data.ordersFilters, size: 5000 },
                loggedInUser: data.loggedInUser,
            })).orders;
            for (const order of orders) {
                if (order) {
                    ordersIDs.push(order.id);
                }
            }
        }
        else {
            orders = await ordersRepository.getOrdersByIDs({
                ordersIDs: data.ordersData.ordersIDs,
            });
            ordersIDs = data.ordersData.ordersIDs;
        }
        if (!orders || orders.length === 0) {
            throw new AppError_1.AppError("لا يوجد طلبات لعمل التقرير", 400);
        }
        let ordersData;
        if (data.ordersData.type === "DELIVERY_AGENT_MANIFEST") {
            if (!data.ordersFilters.deliveryAgentID) {
                throw new AppError_1.AppError("يجب تحديد مندوب التوصيل لعمل التقرير", 400);
            }
            ordersData = {
                deliveryAgent: orders[0]?.deliveryAgent,
                date: new Date(),
                count: orders.length,
                baghdadCount: orders.filter((order) => order?.governorate === "BAGHDAD")
                    .length,
                governoratesCount: orders.filter((order) => order?.governorate !== "BAGHDAD").length,
                company: orders[0]?.company,
            };
        }
        else {
            ordersData = {
                date: new Date(),
                count: orders.length,
                baghdadCount: orders.filter((order) => order?.governorate === "BAGHDAD")
                    .length,
                governoratesCount: orders.filter((order) => order?.governorate !== "BAGHDAD").length,
                company: orders[0]?.company,
            };
        }
        const pdf = await (0, generateOrdersReport_1.generateOrdersReport)(data.ordersData.type, ordersData, orders);
        return pdf;
    };
    getRepositoryOrderCount = async (filters) => {
        const user = await db_1.prisma.employee.findUnique({
            where: {
                id: filters.loggedInUser.id,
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
        const results = await db_1.prisma.order.count({
            where: {
                deleted: false,
                repositoryId: filters.getOutComing
                    ? undefined
                    : filters.repository_id
                        ? Number(filters.repository_id)
                        : filters.secondaryStatus === "IN_CAR"
                            ? undefined
                            : filters.status === "RETURNED"
                                ? returnRepo?.id
                                : exportRepo?.id,
                secondaryStatus: filters.secondaryStatus,
                status: filters.status === "RETURNED"
                    ? { in: ["RETURNED", "PARTIALLY_RETURNED", "REPLACED"] }
                    : filters.status,
                storeId: filters.store_id ? Number(filters.store_id) : undefined,
                clientId: filters.client_id ? Number(filters.client_id) : undefined,
                governorate: filters.governorate
                    ? filters.governorate
                    : undefined,
                forwardedRepo: filters.getOutComing
                    ? returnRepo?.id
                    : filters.getIncoming
                        ? undefined
                        : filters.secondaryStatus === "IN_CAR"
                            ? exportRepo?.id
                            : undefined,
            },
        });
        return results;
    };
    getOrdersStatisticV2 = async (data) => {
        const clientID = data.loggedInUser.role === "CLIENT"
            ? data.loggedInUser.id
            : data.loggedInUser.role === "CLIENT_ASSISTANT"
                ? data.loggedInUser.clientId
                : data.filters.clientID;
        const deliveryAgentID = data.loggedInUser.role === client_1.EmployeeRole.DELIVERY_AGENT
            ? data.loggedInUser.id
            : data.filters.deliveryAgentID;
        const companyID = data.filters.companyID
            ? data.filters.companyID
            : data.loggedInUser.companyID || undefined;
        // Inquiry Employee Filters
        let inquiryStatuses = undefined;
        let inquiryGovernorates = undefined;
        let inquiryLocationsIDs = undefined;
        let inquiryBranchesIDs = undefined;
        let inquiryStoresIDs = undefined;
        let inquiryCompaniesIDs = undefined;
        let inquiryClientsIDs = undefined;
        let inquiryDeliveryAgentsIDs = undefined;
        let orderType = data.filters.orderType;
        if (data.loggedInUser.role === "INQUIRY_EMPLOYEE") {
            const inquiryEmployeeStuff = await employeesRepository.getInquiryEmployeeStuff({
                employeeID: data.loggedInUser.id,
            });
            if (inquiryEmployeeStuff) {
                orderType = inquiryEmployeeStuff.orderType || data.filters.orderType;
                inquiryStatuses =
                    inquiryEmployeeStuff.inquiryStatuses &&
                        inquiryEmployeeStuff.inquiryStatuses.length > 0
                        ? inquiryEmployeeStuff.inquiryStatuses
                        : undefined;
                inquiryGovernorates =
                    inquiryEmployeeStuff.inquiryGovernorates &&
                        inquiryEmployeeStuff.inquiryGovernorates.length > 0
                        ? inquiryEmployeeStuff.inquiryGovernorates
                        : undefined;
                inquiryLocationsIDs =
                    inquiryEmployeeStuff.inquiryLocations &&
                        inquiryEmployeeStuff.inquiryLocations.length > 0
                        ? inquiryEmployeeStuff.inquiryLocations
                        : undefined;
                inquiryBranchesIDs =
                    inquiryEmployeeStuff.inquiryBranches &&
                        inquiryEmployeeStuff.inquiryBranches.length > 0
                        ? inquiryEmployeeStuff.inquiryBranches
                        : undefined;
                inquiryStoresIDs =
                    inquiryEmployeeStuff.inquiryStores &&
                        inquiryEmployeeStuff.inquiryStores.length > 0
                        ? inquiryEmployeeStuff.inquiryStores
                        : undefined;
                inquiryCompaniesIDs =
                    inquiryEmployeeStuff.inquiryCompanies &&
                        inquiryEmployeeStuff.inquiryCompanies.length > 0
                        ? inquiryEmployeeStuff.inquiryCompanies
                        : undefined;
                inquiryDeliveryAgentsIDs =
                    inquiryEmployeeStuff.inquiryDeliveryAgents &&
                        inquiryEmployeeStuff.inquiryDeliveryAgents.length > 0
                        ? inquiryEmployeeStuff.inquiryDeliveryAgents
                        : undefined;
            }
        }
        if (data.loggedInUser.role === "RECEIVING_AGENT") {
            const inquiryEmployeeStuff = await employeesRepository.getInquiryEmployeeStuff({
                employeeID: data.loggedInUser.id,
            });
            inquiryClientsIDs =
                inquiryEmployeeStuff.inquiryClients &&
                    inquiryEmployeeStuff.inquiryClients.length > 0
                    ? inquiryEmployeeStuff.inquiryClients
                    : undefined;
        }
        if (data.loggedInUser.role === "CLIENT_ASSISTANT") {
            const employee = await db_1.prisma.employee.findUnique({
                where: {
                    id: data.loggedInUser.id,
                },
                select: {
                    inquiryStores: true,
                },
            });
            inquiryStoresIDs = employee?.inquiryStores.map((s) => s.storeId);
        }
        if (data.loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT") {
            const employee = await db_1.prisma.employee.findUnique({
                where: {
                    id: data.loggedInUser.id,
                },
                select: {
                    inquiryStores: true,
                },
            });
            inquiryStoresIDs = employee?.inquiryStores.map((s) => s.storeId);
        }
        // show orders/statistics without client reports to the client unless he searches for them
        let clientReport = data.filters.clientReport;
        if (data.loggedInUser.role === "CLIENT" &&
            data.filters.clientReport !== true) {
            clientReport = false;
        }
        if (data.loggedInUser.role === "RECEIVING_AGENT") {
            const returnedCount = await db_1.prisma.report.aggregate({
                _sum: {
                    baghdadOrdersCount: true,
                    governoratesOrdersCount: true,
                },
                _count: {
                    id: true,
                },
                where: {
                    deleted: false,
                    confirmed: false,
                    clientReport: {
                        secondaryType: "RETURNED",
                        receivingAgentId: data.loggedInUser.id,
                    },
                },
            });
            const deliveredCount = await db_1.prisma.report.aggregate({
                _sum: {
                    baghdadOrdersCount: true,
                    governoratesOrdersCount: true,
                },
                _count: {
                    id: true,
                },
                where: {
                    deleted: false,
                    confirmed: false,
                    clientReport: {
                        secondaryType: "DELIVERED",
                        receivingAgentId: data.loggedInUser.id,
                    },
                },
            });
            const readyToSend = await db_1.prisma.order.count({
                where: {
                    deleted: false,
                    status: "READY_TO_SEND",
                    companyId: data.loggedInUser.companyID,
                    clientId: { in: inquiryClientsIDs || [] },
                },
            });
            const withReceingAgentClients = await db_1.prisma.order.count({
                where: {
                    deleted: false,
                    status: "WITH_RECEIVING_AGENT",
                    deliveryAgentId: data.loggedInUser.id,
                    companyId: data.loggedInUser.companyID,
                    clientId: { in: inquiryClientsIDs || [] },
                },
            });
            const withReceingAgentNotClients = await db_1.prisma.order.count({
                where: {
                    deleted: false,
                    status: "WITH_RECEIVING_AGENT",
                    deliveryAgentId: data.loggedInUser.id,
                    companyId: data.loggedInUser.companyID,
                    clientId: inquiryClientsIDs && inquiryClientsIDs?.length > 0
                        ? { notIn: inquiryClientsIDs }
                        : undefined,
                },
            });
            let total = 0;
            let rCount = (returnedCount._sum.baghdadOrdersCount ?? 0) +
                (returnedCount._sum.governoratesOrdersCount ?? 0);
            let dCount = (deliveredCount._sum.baghdadOrdersCount ?? 0) +
                (deliveredCount._sum.governoratesOrdersCount ?? 0);
            return {
                ordersStatisticsByStatus: [
                    {
                        status: "WITH_RECEIVING_AGENT",
                        totalCost: total,
                        count: withReceingAgentClients,
                        name: "مع مندوب الاستلام",
                        icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["WITH_RECEIVING_AGENT"].icon),
                    },
                    {
                        status: "READY_TO_SEND",
                        totalCost: total,
                        count: readyToSend,
                        name: "جاهز للشحن",
                        icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["READY_TO_SEND"].icon),
                    },
                    {
                        status: "REGISTERED",
                        totalCost: total,
                        count: withReceingAgentNotClients,
                        name: "عملاء غير محالين",
                        icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["WITH_RECEIVING_AGENT"].icon),
                    },
                    {
                        status: "RETURNED",
                        totalCost: total,
                        count: rCount,
                        name: "كشوفات الراجع",
                        icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["RETURNED"].icon),
                    },
                    {
                        status: "DELIVERED",
                        totalCost: total,
                        count: dCount,
                        name: "كشوفات الواصل",
                        icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["DELIVERED"].icon),
                    },
                ],
            };
        }
        let statistics = await ordersRepository.getOrdersStatisticsV2({
            filters: {
                ...data.filters,
                clientID,
                deliveryAgentID,
                companyID,
                clientReport,
                inquiryStatuses,
                inquiryGovernorates,
                inquiryLocationsIDs,
                inquiryBranchesIDs,
                inquiryStoresIDs,
                inquiryCompaniesIDs,
                inquiryClientsIDs,
                inquiryDeliveryAgentsIDs,
                orderType,
            },
            loggedInUser: data.loggedInUser,
        });
        if (data.loggedInUser.role === "INQUIRY_EMPLOYEE") {
            const employee = await db_1.prisma.employee.findUnique({
                where: {
                    id: data.loggedInUser.id,
                },
                select: {
                    inquiryStatuses: true,
                },
            });
            const newStatistics = statistics.ordersStatisticsByStatus.filter((status) => employee?.inquiryStatuses.includes(status.status));
            return {
                ...statistics,
                ordersStatisticsByStatus: employee?.inquiryStatuses?.length
                    ? newStatistics
                    : [],
            };
        }
        if (data.loggedInUser.role === "CLIENT_ASSISTANT" ||
            data.loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT") {
            const employee = await db_1.prisma.employee.findUnique({
                where: {
                    id: data.loggedInUser.id,
                },
                select: {
                    orderStatus: true,
                },
            });
            const newStatistics = statistics.ordersStatisticsByStatus.filter((status) => employee?.orderStatus.includes(status.status));
            return {
                ...statistics,
                ordersStatisticsByStatus: employee?.orderStatus ? newStatistics : [],
            };
        }
        if (data.loggedInUser.role === "DELIVERY_AGENT") {
            const ordersStatisticsByStatus = statistics.ordersStatisticsByStatus.filter((status) => status.status !== "REGISTERED" &&
                status.status !== "IN_GOV_REPOSITORY" &&
                status.status !== "IN_MAIN_REPOSITORY" &&
                status.status !== "READY_TO_SEND");
            // From the database: the app shows «استلام طلبات من المخزن» as soon as
            // the permission is granted, without signing in again
            const agent = await db_1.prisma.employee.findUnique({
                where: { id: data.loggedInUser.id },
                select: { permissions: true },
            });
            return {
                ...statistics,
                ordersStatisticsByStatus: ordersStatisticsByStatus,
                allOrdersStatisticsWithoutClientReport: statistics.allOrdersStatisticsWithoutDeliveryReport,
                canTakeFromRepository: agent?.permissions.includes("TAKE_ORDERS_FROM_REPOSITORY") ?? false,
            };
        }
        if (data.loggedInUser.role === "BRANCH_MANAGER") {
            const ordersStatisticsByStatus = statistics.ordersStatisticsByStatus.filter((status) => status.status !== "REGISTERED" && status.status !== "READY_TO_SEND");
            return {
                ...statistics,
                ordersStatisticsByStatus: ordersStatisticsByStatus,
                allOrdersStatisticsWithoutClientReport: statistics.allOrdersStatisticsWithoutDeliveryReport,
            };
        }
        if (data.loggedInUser.role === "REPOSITORIY_EMPLOYEE") {
            const withReceingAgent = statistics.ordersStatisticsByStatus.find((s) => s.status === "WITH_RECEIVING_AGENT");
            const READY_TO_SEND = statistics.ordersStatisticsByStatus.find((s) => s.status === "READY_TO_SEND");
            const inRepo = await this.getRepositoryOrderCount({
                loggedInUser: data.loggedInUser,
                secondaryStatus: "IN_REPOSITORY",
            });
            const forwarded = await this.getRepositoryOrderCount({
                loggedInUser: data.loggedInUser,
                secondaryStatus: "IN_CAR",
            });
            const incomming = await this.getRepositoryOrderCount({
                loggedInUser: data.loggedInUser,
                repository_id: data.loggedInUser.repositoryId + "",
                secondaryStatus: "IN_CAR",
                getIncoming: "true",
            });
            return {
                ...statistics,
                ordersStatisticsByStatus: [
                    withReceingAgent,
                    READY_TO_SEND,
                    {
                        status: "inrepo",
                        totalCost: 0,
                        count: inRepo,
                        name: "في المخزن",
                        icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["DELIVERED"].icon),
                        inside: false,
                    },
                    {
                        status: "forwarded",
                        totalCost: 0,
                        count: forwarded,
                        name: data.loggedInUser.mainRepository
                            ? "المرسله إلي الافرع"
                            : "المرسله إلي الرئيسي",
                        icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["WITH_RECEIVING_AGENT"].icon),
                        inside: false,
                    },
                    {
                        status: "incomming",
                        totalCost: 0,
                        count: incomming,
                        name: data.loggedInUser.mainRepository
                            ? "المرسله من الافرع"
                            : "المرسله من الرئيسي",
                        icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["WITH_RECEIVING_AGENT"].icon),
                        inside: false,
                    },
                ],
            };
        }
        if (data.loggedInUser.role === "CLIENT") {
            let newStatusStatistics = statistics.ordersStatisticsByStatus;
            let deliveredOrders = {
                status: "DELIVERED",
                count: 0,
                totalCost: 0,
                name: "تم التوصيل",
                icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["DELIVERED"].icon),
                inside: true,
            };
            const pReturedOrders = newStatusStatistics.find((status) => status.status === "PARTIALLY_RETURNED");
            const deOrders = newStatusStatistics.find((status) => status.status === "DELIVERED");
            const replacedOrders = newStatusStatistics.find((status) => status.status === "REPLACED");
            deliveredOrders.count += pReturedOrders?.count
                ? pReturedOrders?.count
                : 0;
            deliveredOrders.totalCost += pReturedOrders?.totalCost
                ? pReturedOrders?.totalCost
                : 0;
            deliveredOrders.count += replacedOrders?.count
                ? replacedOrders?.count
                : 0;
            deliveredOrders.totalCost += replacedOrders?.totalCost
                ? replacedOrders?.totalCost
                : 0;
            deliveredOrders.count += deOrders?.count ? deOrders?.count : 0;
            deliveredOrders.totalCost += deOrders?.totalCost
                ? deOrders?.totalCost
                : 0;
            let reg = newStatusStatistics.find((status) => status.status === "REGISTERED");
            let ready = newStatusStatistics.find((status) => status.status === "READY_TO_SEND");
            let withR = newStatusStatistics.find((status) => status.status === "WITH_RECEIVING_AGENT");
            let inGov = newStatusStatistics.find((status) => status.status === "IN_GOV_REPOSITORY");
            let inMain = newStatusStatistics.find((status) => status.status === "IN_MAIN_REPOSITORY");
            let rCount = 0, rTotal = 0, dCount = 0, dtotal = 0;
            rCount += reg?.count ? reg.count : 0;
            rCount += ready?.count ? ready.count : 0;
            rTotal += reg?.totalCost ? reg.totalCost : 0;
            rTotal += ready?.totalCost ? ready.totalCost : 0;
            dCount += withR?.count ? withR.count : 0;
            dCount += inGov?.count ? inGov.count : 0;
            dCount += inMain?.count ? inMain.count : 0;
            dtotal += withR?.totalCost ? withR.totalCost : 0;
            dtotal += inGov?.totalCost ? inGov.totalCost : 0;
            dtotal += inMain?.totalCost ? inMain.totalCost : 0;
            let updatedStatusStatistics = newStatusStatistics.filter((status) => status.status !== "REGISTERED" &&
                status.status !== "READY_TO_SEND" &&
                status.status !== "WITH_RECEIVING_AGENT" &&
                status.status !== "DELIVERED" &&
                status.status !== "PARTIALLY_RETURNED" &&
                status.status !== "REPLACED" &&
                status.status !== "IN_GOV_REPOSITORY" &&
                status.status !== "IN_MAIN_REPOSITORY");
            updatedStatusStatistics.unshift(deliveredOrders);
            updatedStatusStatistics.unshift({
                name: "قيد التوصيل",
                status: "WITH_RECEIVING_AGENT",
                icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["WITH_RECEIVING_AGENT"].icon),
                count: dCount,
                totalCost: dtotal,
                inside: true,
            });
            updatedStatusStatistics.unshift({
                name: "قيد الارسال",
                status: "REGISTERED",
                icon: (0, orders_responses_1.getStatusIcon)(data.loggedInUser.companyID, orders_responses_1.OrderStatusData["REGISTERED"].icon),
                count: rCount,
                totalCost: rTotal,
                inside: true,
            });
            return {
                ...statistics,
                ordersStatisticsByStatus: updatedStatusStatistics,
            };
        }
        return statistics;
    };
    getOrdersStatistic = async (data) => {
        const clientID = data.loggedInUser.role === "CLIENT"
            ? data.loggedInUser.id
            : data.loggedInUser.role === "CLIENT_ASSISTANT"
                ? data.loggedInUser.clientId
                : data.filters.clientID;
        const deliveryAgentID = data.loggedInUser.role === client_1.EmployeeRole.DELIVERY_AGENT
            ? data.loggedInUser.id
            : data.filters.deliveryAgentID;
        const companyID = data.filters.companyID
            ? data.filters.companyID
            : data.loggedInUser.companyID || undefined;
        // Inquiry Employee Filters
        let inquiryStatuses = undefined;
        let inquiryGovernorates = undefined;
        let inquiryLocationsIDs = undefined;
        let inquiryBranchesIDs = undefined;
        let inquiryStoresIDs = undefined;
        let inquiryCompaniesIDs = undefined;
        let inquiryClientsIDs = undefined;
        let inquiryDeliveryAgentsIDs = undefined;
        let orderType = data.filters.orderType;
        if (data.loggedInUser.role === "INQUIRY_EMPLOYEE") {
            const inquiryEmployeeStuff = await employeesRepository.getInquiryEmployeeStuff({
                employeeID: data.loggedInUser.id,
            });
            if (inquiryEmployeeStuff) {
                orderType = inquiryEmployeeStuff.orderType || data.filters.orderType;
                inquiryStatuses =
                    inquiryEmployeeStuff.inquiryStatuses &&
                        inquiryEmployeeStuff.inquiryStatuses.length > 0
                        ? inquiryEmployeeStuff.inquiryStatuses
                        : undefined;
                inquiryGovernorates =
                    inquiryEmployeeStuff.inquiryGovernorates &&
                        inquiryEmployeeStuff.inquiryGovernorates.length > 0
                        ? inquiryEmployeeStuff.inquiryGovernorates
                        : undefined;
                inquiryLocationsIDs =
                    inquiryEmployeeStuff.inquiryLocations &&
                        inquiryEmployeeStuff.inquiryLocations.length > 0
                        ? inquiryEmployeeStuff.inquiryLocations
                        : undefined;
                inquiryBranchesIDs =
                    inquiryEmployeeStuff.inquiryBranches &&
                        inquiryEmployeeStuff.inquiryBranches.length > 0
                        ? inquiryEmployeeStuff.inquiryBranches
                        : undefined;
                inquiryStoresIDs =
                    inquiryEmployeeStuff.inquiryStores &&
                        inquiryEmployeeStuff.inquiryStores.length > 0
                        ? inquiryEmployeeStuff.inquiryStores
                        : undefined;
                inquiryCompaniesIDs =
                    inquiryEmployeeStuff.inquiryCompanies &&
                        inquiryEmployeeStuff.inquiryCompanies.length > 0
                        ? inquiryEmployeeStuff.inquiryCompanies
                        : undefined;
                inquiryDeliveryAgentsIDs =
                    inquiryEmployeeStuff.inquiryDeliveryAgents &&
                        inquiryEmployeeStuff.inquiryDeliveryAgents.length > 0
                        ? inquiryEmployeeStuff.inquiryDeliveryAgents
                        : undefined;
            }
        }
        if (data.loggedInUser.role === "RECEIVING_AGENT") {
            const inquiryEmployeeStuff = await employeesRepository.getInquiryEmployeeStuff({
                employeeID: data.loggedInUser.id,
            });
            inquiryClientsIDs =
                inquiryEmployeeStuff.inquiryClients &&
                    inquiryEmployeeStuff.inquiryClients.length > 0
                    ? inquiryEmployeeStuff.inquiryClients
                    : undefined;
        }
        if (data.loggedInUser.role === "CLIENT_ASSISTANT") {
            const employee = await db_1.prisma.employee.findUnique({
                where: {
                    id: data.loggedInUser.id,
                },
                select: {
                    inquiryStores: true,
                },
            });
            inquiryStoresIDs = employee?.inquiryStores.map((s) => s.storeId);
        }
        if (data.loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT") {
            const employee = await db_1.prisma.employee.findUnique({
                where: {
                    id: data.loggedInUser.id,
                },
                select: {
                    inquiryStores: true,
                },
            });
            inquiryStoresIDs = employee?.inquiryStores.map((s) => s.storeId);
        }
        // show orders/statistics without client reports to the client unless he searches for them
        let clientReport = data.filters.clientReport;
        if (data.loggedInUser.role === "CLIENT" &&
            data.filters.clientReport !== true) {
            clientReport = false;
        }
        if (data.loggedInUser.role === "RECEIVING_AGENT") {
            const returnedCount = await db_1.prisma.report.aggregate({
                _sum: {
                    baghdadOrdersCount: true,
                    governoratesOrdersCount: true,
                },
                _count: {
                    id: true,
                },
                where: {
                    deleted: false,
                    confirmed: false,
                    clientReport: {
                        secondaryType: "RETURNED",
                        receivingAgentId: data.loggedInUser.id,
                    },
                },
            });
            const deliveredCount = await db_1.prisma.report.aggregate({
                _sum: {
                    baghdadOrdersCount: true,
                    governoratesOrdersCount: true,
                },
                _count: {
                    id: true,
                },
                where: {
                    deleted: false,
                    confirmed: false,
                    clientReport: {
                        secondaryType: "DELIVERED",
                        receivingAgentId: data.loggedInUser.id,
                    },
                },
            });
            const readyToSend = await db_1.prisma.order.count({
                where: {
                    deleted: false,
                    status: "READY_TO_SEND",
                    companyId: data.loggedInUser.companyID,
                    clientId: { in: inquiryClientsIDs || [] },
                },
            });
            const withReceingAgentClients = await db_1.prisma.order.count({
                where: {
                    deleted: false,
                    status: "WITH_RECEIVING_AGENT",
                    deliveryAgentId: data.loggedInUser.id,
                    companyId: data.loggedInUser.companyID,
                    clientId: { in: inquiryClientsIDs || [] },
                },
            });
            const withReceingAgentNotClients = await db_1.prisma.order.count({
                where: {
                    deleted: false,
                    status: "WITH_RECEIVING_AGENT",
                    deliveryAgentId: data.loggedInUser.id,
                    companyId: data.loggedInUser.companyID,
                    clientId: inquiryClientsIDs && inquiryClientsIDs?.length > 0
                        ? { notIn: inquiryClientsIDs }
                        : undefined,
                },
            });
            let total = 0;
            let rCount = (returnedCount._sum.baghdadOrdersCount ?? 0) +
                (returnedCount._sum.governoratesOrdersCount ?? 0);
            let dCount = (deliveredCount._sum.baghdadOrdersCount ?? 0) +
                (deliveredCount._sum.governoratesOrdersCount ?? 0);
            return {
                ordersStatisticsByStatus: [
                    {
                        status: "WITH_RECEIVING_AGENT",
                        totalCost: total,
                        count: withReceingAgentClients,
                        name: "مع مندوب الاستلام",
                    },
                    {
                        status: "READY_TO_SEND",
                        totalCost: total,
                        count: readyToSend,
                        name: "جاهز للشحن",
                    },
                    {
                        status: "REGISTERED",
                        totalCost: total,
                        count: withReceingAgentNotClients,
                        name: "عملاء غير محالين",
                    },
                    {
                        status: "RETURNED",
                        totalCost: total,
                        count: rCount,
                        name: "كشوفات الراجع",
                    },
                    {
                        status: "DELIVERED",
                        totalCost: total,
                        count: dCount,
                        name: "كشوفات الواصل",
                    },
                ],
            };
        }
        if (data.loggedInUser.role === "RECEIVING_AGENTS_MANAGER") {
            return (0, receivingAgentManager_1.getReceivingManagerStatistics)(data.loggedInUser);
        }
        let statistics = await ordersRepository.getOrdersStatisticsV2({
            filters: {
                ...data.filters,
                clientID,
                deliveryAgentID,
                companyID,
                clientReport,
                inquiryStatuses,
                inquiryGovernorates,
                inquiryLocationsIDs,
                inquiryBranchesIDs,
                inquiryStoresIDs,
                inquiryCompaniesIDs,
                inquiryClientsIDs,
                inquiryDeliveryAgentsIDs,
                orderType,
            },
            loggedInUser: data.loggedInUser,
        });
        if (data.loggedInUser.role === "INQUIRY_EMPLOYEE") {
            const employee = await db_1.prisma.employee.findUnique({
                where: {
                    id: data.loggedInUser.id,
                },
                select: {
                    inquiryStatuses: true,
                },
            });
            const newStatistics = statistics.ordersStatisticsByStatus.filter((status) => employee?.inquiryStatuses.includes(status.status));
            return {
                ...statistics,
                ordersStatisticsByStatus: employee?.inquiryStatuses?.length
                    ? newStatistics
                    : [],
            };
        }
        if (data.loggedInUser.role === "CLIENT_ASSISTANT" ||
            data.loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT") {
            const employee = await db_1.prisma.employee.findUnique({
                where: {
                    id: data.loggedInUser.id,
                },
                select: {
                    orderStatus: true,
                    inquiryStores: true,
                },
            });
            const readyToPrint = await db_1.prisma.order.count({
                where: {
                    storeId: { in: employee?.inquiryStores.map((s) => s.storeId) },
                    status: "REGISTERED",
                    printed: false,
                    deleted: false,
                },
            });
            const readyToShip = await db_1.prisma.order.count({
                where: {
                    storeId: { in: employee?.inquiryStores.map((s) => s.storeId) },
                    status: "REGISTERED",
                    printed: true,
                    deleted: false,
                },
            });
            const newStatistics = statistics.ordersStatisticsByStatus.filter((status) => employee?.orderStatus.includes(status.status));
            return {
                ...statistics,
                ordersStatisticsByStatus: employee?.orderStatus ? newStatistics : [],
                readyToPrint,
                readyToShip,
            };
        }
        if (data.loggedInUser.role === "DELIVERY_AGENT") {
            const ordersStatisticsByStatus = statistics.ordersStatisticsByStatus.filter((status) => status.status !== "REGISTERED" &&
                status.status !== "IN_GOV_REPOSITORY" &&
                status.status !== "IN_MAIN_REPOSITORY" &&
                status.status !== "READY_TO_SEND");
            // From the database: the app shows «استلام طلبات من المخزن» as soon as
            // the permission is granted, without signing in again
            const agent = await db_1.prisma.employee.findUnique({
                where: { id: data.loggedInUser.id },
                select: { permissions: true },
            });
            return {
                ...statistics,
                ordersStatisticsByStatus: ordersStatisticsByStatus,
                allOrdersStatisticsWithoutClientReport: statistics.allOrdersStatisticsWithoutDeliveryReport,
                canTakeFromRepository: agent?.permissions.includes("TAKE_ORDERS_FROM_REPOSITORY") ?? false,
            };
        }
        if (data.loggedInUser.role === "BRANCH_MANAGER") {
            const ordersStatisticsByStatus = statistics.ordersStatisticsByStatus.filter((status) => status.status !== "REGISTERED" && status.status !== "READY_TO_SEND");
            return {
                ...statistics,
                ordersStatisticsByStatus: ordersStatisticsByStatus,
                allOrdersStatisticsWithoutClientReport: statistics.allOrdersStatisticsWithoutDeliveryReport,
            };
        }
        if (data.loggedInUser.role === "REPOSITORIY_EMPLOYEE") {
            const withReceingAgent = statistics.ordersStatisticsByStatus.find((s) => s.status === "WITH_RECEIVING_AGENT");
            const READY_TO_SEND = statistics.ordersStatisticsByStatus.find((s) => s.status === "READY_TO_SEND");
            // Returns warehouse employees: their own cards (the app reads
            // returnsRepository); the old fields carry the same counts for older builds
            const returnsRepository = await (0, returnsRepository_1.getReturnsRepositoryStatistics)(data.loggedInUser);
            const returnsCount = (status) => returnsRepository?.statuses.find((s) => s.status === status)?.count ?? 0;
            const inRepo = returnsRepository
                ? returnsCount("IN_REPOSITORY")
                : await this.getRepositoryOrderCount({
                    loggedInUser: data.loggedInUser,
                    secondaryStatus: "IN_REPOSITORY",
                });
            const forwarded = returnsRepository
                ? returnsCount("SENT")
                : await this.getRepositoryOrderCount({
                    loggedInUser: data.loggedInUser,
                    secondaryStatus: "IN_CAR",
                });
            const incomming = returnsRepository
                ? returnsCount("INCOMING")
                : await this.getRepositoryOrderCount({
                    loggedInUser: data.loggedInUser,
                    repository_id: data.loggedInUser.repositoryId + "",
                    secondaryStatus: "IN_CAR",
                    getIncoming: "true",
                });
            return {
                ...statistics,
                ...(returnsRepository ? { returnsRepository } : {}),
                ordersStatisticsByStatus: [
                    withReceingAgent,
                    READY_TO_SEND,
                    {
                        status: "inrepo",
                        totalCost: 0,
                        count: inRepo,
                        name: "في المخزن",
                        inside: false,
                    },
                    {
                        status: "forwarded",
                        totalCost: 0,
                        count: forwarded,
                        name: data.loggedInUser.mainRepository
                            ? "المرسله إلي الافرع"
                            : "المرسله إلي الرئيسي",
                        inside: false,
                    },
                    {
                        status: "incomming",
                        totalCost: 0,
                        count: incomming,
                        name: data.loggedInUser.mainRepository
                            ? "المرسله من الافرع"
                            : "المرسله من الرئيسي",
                        inside: false,
                    },
                ],
            };
        }
        if (data.loggedInUser.role === "CLIENT") {
            const readyToPrint = await db_1.prisma.order.count({
                where: {
                    clientId: data.loggedInUser.id,
                    status: "REGISTERED",
                    printed: false,
                    deleted: false,
                },
            });
            const readyToShip = await db_1.prisma.order.count({
                where: {
                    clientId: data.loggedInUser.id,
                    status: "REGISTERED",
                    printed: true,
                    deleted: false,
                },
            });
            return { ...statistics, readyToPrint, readyToShip };
        }
        return statistics;
    };
    getOrderTimeline = async (data) => {
        const orderTimeline = await ordersRepository.getOrderTimeline({
            params: data.params,
            filters: data.filters,
            loggedInUser: data.loggedInUser,
        });
        return orderTimeline;
    };
    getOrderTimelineApiKey = async (data) => {
        const orderTimeline = await ordersRepository.getOrderTimelineApiKey({
            clientId: data.clientId,
            params: data.params,
        });
        return orderTimeline;
    };
    getOrderChatMembers = async (data) => {
        const orderChatMembers = await ordersRepository.getOrderChatMembers({
            orderID: data.params.orderID,
        });
        return orderChatMembers;
    };
    getOrderInquiryEmployees = async (data) => {
        const orderInquiryEmployees = await ordersRepository.getOrderInquiryEmployees({
            orderID: data.params.orderID,
            loggedInUser: data.loggedInUser,
        });
        return orderInquiryEmployees;
    };
    deactivateOrder = async (data) => {
        const order = await ordersRepository.getOrderById({
            orderID: data.params.orderID,
        });
        if ((data.loggedInUser.role === "CLIENT" ||
            data.loggedInUser.role === "CLIENT_ASSISTANT") &&
            order?.client?.id !==
                (data.loggedInUser.role === "CLIENT"
                    ? data.loggedInUser.id
                    : data.loggedInUser.clientId)) {
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        }
        if (order?.hasDeliveredClientReport) {
            throw new AppError_1.AppError("لا يمكن حذف الطلب بعد إنشاء كشف عميل", 403);
        }
        if (order?.forwarded &&
            order.secondaryStatus !== "SEND_TO_COMPANY" &&
            order.company.id !== order.client.id &&
            !data.loggedInUser.permissions.includes("GENERAL_DELETE_ORDER")) {
            throw new AppError_1.AppError("لا يمكن حذف الطلب بعد تأكيده", 403);
        }
        if (data.loggedInUser.role === "CLIENT" ||
            data.loggedInUser.role === "CLIENT_ASSISTANT") {
            if (order?.status !== client_1.OrderStatus.REGISTERED &&
                order?.status !== client_1.OrderStatus.READY_TO_SEND) {
                throw new AppError_1.AppError("لا يمكن حذف الطلب", 403);
            }
        }
        await ordersRepository.deactivateOrder({
            orderID: data.params.orderID,
            deletedByID: data.loggedInUser.id,
        });
    };
    reactivateOrder = async (data) => {
        await ordersRepository.reactivateOrder({
            orderID: data.params.orderID,
        });
    };
    sendNotificationToOrderChatMembers = async (data) => {
        const orderChatMembers = await ordersRepository.getOrderChatMembers({
            orderID: data.params.orderID,
        });
        const notificationPromises = orderChatMembers.map((member) => {
            if (!member) {
                return Promise.resolve();
            }
            if (member.id === data.loggedInUser.id) {
                return Promise.resolve();
            }
            return (0, sendNotification_1.sendNotification)({
                userID: member.id,
                title: data.notificationData.title,
                content: data.notificationData.content ||
                    `تم إرسال رسالة جديدة في الطلب رقم ${data.params.orderID} من قبل ${data.loggedInUser.name}`,
            });
        });
        await Promise.all(notificationPromises);
    };
}
exports.OrdersService = OrdersService;
//# sourceMappingURL=orders.service.js.map