import {Governorate} from "@prisma/client";
import {catchAsync} from "../../lib/catchAsync";
import {loggedInUserType} from "../../types/user";
import {OrdersFiltersSchema} from "../orders/orders.dto";
import {
  OrderCreateSchema,
  OrderCreateType,
  OrderUpdateSchema,
  ShipmentSchema,
  ShipmentType,
} from "./orders.dto";
import {OrdersService} from "./orders.service";
import {prisma} from "../../database/db";
import z from "zod";
import {randomUUID} from "node:crypto";
import {Logger} from "../../lib/logger";
import {externalOrdersLog} from "../../lib/externalOrdersLogger";

const ordersService = new OrdersService();

export class OrdersController {
  createOrder = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;
    let orderOrOrders: OrderCreateType | OrderCreateType[];
    if (Array.isArray(req.body)) {
      orderOrOrders = req.body.map((order) => OrderCreateSchema.parse(order));
    } else {
      orderOrOrders = OrderCreateSchema.parse(req.body);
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

  updateOrder = catchAsync(async (req, res) => {
    const params = {
      orderID: req.params.orderID,
    };
    const loggedInUser = res.locals.user as loggedInUserType;
    const orderData = OrderUpdateSchema.parse(req.body);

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

  createOrderV2 = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;
    // Ties the log lines of this call together; also returned to the partner.
    const requestId = randomUUID();
    const startedAt = Date.now();
    const companyId = loggedInUser.id;
    const shipments: unknown = req.body?.shipments;

    externalOrdersLog.info("shipments.request", {
      request_id: requestId,
      company_id: companyId,
      count: Array.isArray(shipments) ? shipments.length : null,
      shipment_numbers: Array.isArray(shipments)
        ? shipments
            .slice(0, 100)
            .map(
              (shipment) =>
                (shipment as {shipment_number?: unknown} | null)
                  ?.shipment_number,
            )
        : undefined,
    });

    const parsed = z.array(ShipmentSchema).safeParse(shipments);
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 20).map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      }));
      externalOrdersLog.error("shipments.invalid", {
        request_id: requestId,
        company_id: companyId,
        issues,
        body: req.body,
      });
      Logger.error(
        `POST /shipments/create invalid body [request ${requestId}] [company ${companyId}]: ${issues
          .map((issue) => `${issue.path}: ${issue.message}`)
          .join(" | ")}`,
      );
      // Same response as before (the global handler turns it into a 400).
      throw parsed.error;
    }
    const orders: ShipmentType[] = parsed.data;

    let result: Awaited<ReturnType<typeof ordersService.createOrderV2>>;
    try {
      result = await ordersService.createOrderV2({
        loggedInUser: loggedInUser,
        orderOrOrdersData: orders,
        requestId,
      });
    } catch (error) {
      externalOrdersLog.error("shipments.failed", {
        request_id: requestId,
        company_id: companyId,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      throw error;
    }
    const {acceptedShipments, rejectedShipments} = result;

    externalOrdersLog.info("shipments.done", {
      request_id: requestId,
      company_id: companyId,
      accepted: acceptedShipments.length,
      rejected: rejectedShipments.length,
      ms: Date.now() - startedAt,
    });

    res.status(200).json({
      request_id: requestId,
      success: acceptedShipments.length > 0,
      message:
        acceptedShipments.length > 0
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

  getAllOrdersApiKey = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;

    const filters = OrdersFiltersSchema.parse({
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

    const {orders, page, pagesCount, count} = await ordersService.getAllOrders({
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

  getAllReportssApiKey = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;

    const filters = OrdersFiltersSchema.parse({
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

    const {reports, page, pagesCount, count} =
      await ordersService.getAllReports({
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

  getOrderByIdApiKey = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;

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

  publicGetAllLocations = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;

    const governorate = req.query.governorate?.toString().toUpperCase() as
      | Governorate
      | undefined;

    const locations = await prisma.location.findMany({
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

  deleteOrder = catchAsync(async (req, res) => {
    const loggedInUser = res.locals.user as loggedInUserType;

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

  getOrderStatues = catchAsync(async (_req, res) => {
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

  getOrderGovernments = catchAsync(async (_req, res) => {
    const governorates = [
      {name: "الأنبار", value: "AL_ANBAR", code: "ANB"},
      {name: "بابل", value: "BABIL", code: "BBL"},
      {name: "بغداد", value: "BAGHDAD", code: "BGD"},
      {name: "البصرة", value: "BASRA", code: "BSR"},
      {name: "ذي قار", value: "DHI_QAR", code: "DHQ"},
      {name: "القادسية", value: "AL_QADISIYYAH", code: "QAD"},
      {name: "ديالى", value: "DIYALA", code: "DYL"},
      {name: "دهوك", value: "DUHOK", code: "DHK"},
      {name: "أربيل", value: "ERBIL", code: "ERB"},
      {name: "كربلاء", value: "KARBALA", code: "KAR"},
      {name: "كركوك", value: "KIRKUK", code: "KIR"},
      {name: "ميسان", value: "MAYSAN", code: "MYS"},
      {name: "المثنى", value: "MUTHANNA", code: "MUT"},
      {name: "النجف", value: "NAJAF", code: "NJF"},
      {name: "نينوى", value: "NINAWA", code: "NIN"},
      {name: "صلاح الدين", value: "SALAH_AL_DIN", code: "SAL"},
      {name: "السليمانية", value: "SULAYMANIYAH", code: "SUL"},
      {name: "واسط", value: "WASIT", code: "WAS"},
      {name: "شركات بابل", value: "BABIL_COMPANIES", code: "BBC"},
    ];

    res.status(200).json(governorates);
  });
}
