"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OrdersController = void 0;
const catchAsync_1 = require("../../lib/catchAsync");
const orders_dto_1 = require("../orders/orders.dto");
const orders_dto_2 = require("./orders.dto");
const orders_service_1 = require("./orders.service");
const db_1 = require("../../database/db");
const zod_1 = __importDefault(require("zod"));
const node_crypto_1 = require("node:crypto");
const logger_1 = require("../../lib/logger");
const externalOrdersLogger_1 = require("../../lib/externalOrdersLogger");
const ordersService = new orders_service_1.OrdersService();
class OrdersController {
    createOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        let orderOrOrders;
        if (Array.isArray(req.body)) {
            orderOrOrders = req.body.map((order) => orders_dto_2.OrderCreateSchema.parse(order));
        }
        else {
            orderOrOrders = orders_dto_2.OrderCreateSchema.parse(req.body);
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
    updateOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const params = {
            orderID: req.params.orderID,
        };
        const loggedInUser = res.locals.user;
        const orderData = orders_dto_2.OrderUpdateSchema.parse(req.body);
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
    createOrderV2 = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        // Ties the log lines of this call together; also returned to the partner.
        const requestId = (0, node_crypto_1.randomUUID)();
        const startedAt = Date.now();
        const companyId = loggedInUser.id;
        const shipments = req.body?.shipments;
        externalOrdersLogger_1.externalOrdersLog.info("shipments.request", {
            request_id: requestId,
            company_id: companyId,
            count: Array.isArray(shipments) ? shipments.length : null,
            shipment_numbers: Array.isArray(shipments)
                ? shipments
                    .slice(0, 100)
                    .map((shipment) => shipment
                    ?.shipment_number)
                : undefined,
        });
        const parsed = zod_1.default.array(orders_dto_2.ShipmentSchema).safeParse(shipments);
        if (!parsed.success) {
            const issues = parsed.error.issues.slice(0, 20).map((issue) => ({
                path: issue.path.join("."),
                message: issue.message,
            }));
            externalOrdersLogger_1.externalOrdersLog.error("shipments.invalid", {
                request_id: requestId,
                company_id: companyId,
                issues,
                body: req.body,
            });
            logger_1.Logger.error(`POST /shipments/create invalid body [request ${requestId}] [company ${companyId}]: ${issues
                .map((issue) => `${issue.path}: ${issue.message}`)
                .join(" | ")}`);
            // Same response as before (the global handler turns it into a 400).
            throw parsed.error;
        }
        const orders = parsed.data;
        let result;
        try {
            result = await ordersService.createOrderV2({
                loggedInUser: loggedInUser,
                orderOrOrdersData: orders,
                requestId,
            });
        }
        catch (error) {
            externalOrdersLogger_1.externalOrdersLog.error("shipments.failed", {
                request_id: requestId,
                company_id: companyId,
                error: error instanceof Error ? error.message : String(error),
                stack: error instanceof Error ? error.stack : undefined,
            });
            throw error;
        }
        const { acceptedShipments, rejectedShipments } = result;
        externalOrdersLogger_1.externalOrdersLog.info("shipments.done", {
            request_id: requestId,
            company_id: companyId,
            accepted: acceptedShipments.length,
            rejected: rejectedShipments.length,
            ms: Date.now() - startedAt,
        });
        res.status(200).json({
            request_id: requestId,
            success: acceptedShipments.length > 0,
            message: acceptedShipments.length > 0
                ? `${acceptedShipments.length} shipment(s) processed successfully`
                : "All shipments failed to process",
            timestamp: new Date().toISOString(),
            accepted_shipments: acceptedShipments,
            rejected_shipments: rejectedShipments,
            summary: {
                total_requested: orders.length,
                accepted_count: acceptedShipments.length,
                rejected_count: rejectedShipments.length,
            },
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
        const { orders, page, pagesCount, count } = await ordersService.getAllOrders({
            loggedInUser: loggedInUser,
            filters: filters,
        });
        res.status(200).json({
            status: "success",
            count,
            page: page,
            pagesCount: pagesCount,
            data: {
                orders: orders,
            },
        });
    });
    getAllReportssApiKey = (0, catchAsync_1.catchAsync)(async (req, res) => {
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
        const { reports, page, pagesCount, count } = await ordersService.getAllReports({
            loggedInUser: loggedInUser,
            filters: filters,
        });
        res.status(200).json({
            status: "success",
            count,
            page: page,
            pagesCount: pagesCount,
            data: {
                reports: reports,
            },
        });
    });
    getOrderByIdApiKey = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const order = await ordersService.getOrderByIdApiKey({
            params: {
                orderID: req.params.orderID,
                forwardedFrom: loggedInUser.id,
            },
        });
        res.status(200).json({
            status: "success",
            data: order,
        });
    });
    publicGetAllLocations = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const governorate = req.query.governorate?.toString().toUpperCase();
        const locations = await db_1.prisma.location.findMany({
            where: {
                governorate: governorate || undefined,
                companyId: loggedInUser.companyID,
            },
            select: {
                id: true,
                name: true,
            },
        });
        res.status(200).json(locations);
    });
    deleteOrder = (0, catchAsync_1.catchAsync)(async (req, res) => {
        const loggedInUser = res.locals.user;
        const params = {
            orderID: req.params.orderID,
            loggedInUser,
        };
        await ordersService.deleteOrder({
            params: params,
        });
        res.status(200).json({
            status: "success",
        });
    });
    getOrderStatues = (0, catchAsync_1.catchAsync)(async (_req, res) => {
        const statuses = [
            {
                value: "REGISTERED",
                name: "تم الطلب",
            },
            {
                value: "READY_TO_SEND",
                name: "جاهز للأرسال",
            },
            {
                value: "WITH_DELIVERY_AGENT",
                name: "بالطريق مع المندوب",
            },
            {
                value: "DELIVERED",
                name: "تم التوصيل",
            },
            {
                value: "REPLACED",
                name: "تم الاستبدال",
            },
            {
                value: "PARTIALLY_RETURNED",
                name: "مرتجع جزئي",
            },
            {
                value: "RETURNED",
                name: "راجع كلي",
            },
            {
                value: "POSTPONED",
                name: "مؤجل",
            },
            {
                value: "CHANGE_ADDRESS",
                name: "تغيير عنوان",
            },
            {
                value: "RESEND",
                name: "إعادة إرسال",
            },
            {
                value: "WITH_RECEIVING_AGENT",
                name: "مع مندوب الاستلام",
            },
            {
                value: "IN_MAIN_REPOSITORY",
                name: "مخزن الفرز الرئيسي",
            },
            {
                value: "IN_GOV_REPOSITORY",
                name: "مخزن فرز المحافظه",
            },
            {
                value: "PROCESSING",
                name: "قيد المعالجه",
            },
        ];
        res.status(200).json(statuses);
    });
    getOrderGovernments = (0, catchAsync_1.catchAsync)(async (_req, res) => {
        const governorates = [
            { name: "الأنبار", value: "AL_ANBAR", code: "ANB" },
            { name: "بابل", value: "BABIL", code: "BBL" },
            { name: "بغداد", value: "BAGHDAD", code: "BGD" },
            { name: "البصرة", value: "BASRA", code: "BSR" },
            { name: "ذي قار", value: "DHI_QAR", code: "DHQ" },
            { name: "القادسية", value: "AL_QADISIYYAH", code: "QAD" },
            { name: "ديالى", value: "DIYALA", code: "DYL" },
            { name: "دهوك", value: "DUHOK", code: "DHK" },
            { name: "أربيل", value: "ERBIL", code: "ERB" },
            { name: "كربلاء", value: "KARBALA", code: "KAR" },
            { name: "كركوك", value: "KIRKUK", code: "KIR" },
            { name: "ميسان", value: "MAYSAN", code: "MYS" },
            { name: "المثنى", value: "MUTHANNA", code: "MUT" },
            { name: "النجف", value: "NAJAF", code: "NJF" },
            { name: "نينوى", value: "NINAWA", code: "NIN" },
            { name: "صلاح الدين", value: "SALAH_AL_DIN", code: "SAL" },
            { name: "السليمانية", value: "SULAYMANIYAH", code: "SUL" },
            { name: "واسط", value: "WASIT", code: "WAS" },
            { name: "شركات بابل", value: "BABIL_COMPANIES", code: "BBC" },
        ];
        res.status(200).json(governorates);
    });
}
exports.OrdersController = OrdersController;
//# sourceMappingURL=orders.controller.js.map