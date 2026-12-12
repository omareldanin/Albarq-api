"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ClientProcessingRepository = exports.PHONE_CHANGE_REQUEST = void 0;
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const logger_1 = require("../../lib/logger");
const server_1 = require("../../server");
const messages_controller_1 = require("../messages/messages.controller");
const sendNotification_1 = require("../notifications/helpers/sendNotification");
const orders_repository_1 = require("../orders/orders.repository");
const clientProcessing_dto_1 = require("./clientProcessing.dto");
const ordersRepository = new orders_repository_1.OrdersRepository();
const messagesController = new messages_controller_1.MessagesController();
const processingOrderSelect = {
    id: true,
    receiptNumber: true,
    recipientName: true,
    recipientPhones: true,
    recipientAddress: true,
    governorate: true,
    totalCost: true,
    notes: true,
    clientNotes: true,
    processingStatus: true,
    pendingPhone: true,
    updatedAt: true,
    location: { select: { name: true } },
    store: { select: { name: true } },
};
/** Notification kind: an approver must accept or refuse a client's new number. */
exports.PHONE_CHANGE_REQUEST = "PHONE_CHANGE_REQUEST";
/** Shown in the order notes while the new number waits for approval. */
const PHONE_PENDING_TEXT = "بانتظار موافقة خدمة العملاء على الرقم الجديد";
/** Besides the order's inquiry employees, these roles can approve / refuse. */
const PHONE_REVIEW_MANAGERS = ["COMPANY_MANAGER", "BRANCH_MANAGER"];
const toEnglishDigits = (value) => value
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
const parseEntry = (value) => {
    try {
        // Timeline JSON is stored as a string, like the rest of the order timeline.
        const parsed = typeof value === "string" ? JSON.parse(value) : value;
        return parsed &&
            typeof parsed === "object" &&
            parsed.source === "CLIENT"
            ? parsed
            : null;
    }
    catch {
        return null;
    }
};
class ClientProcessingRepository {
    clientID(user) {
        if (user.role !== "CLIENT" || !Number.isInteger(user.id) || user.id <= 0) {
            throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
        }
        return user.id;
    }
    /** The client's orders in PROCESSING, split into not processed yet / processed. */
    getOrders = async (user, filters) => {
        const clientId = this.clientID(user);
        const base = {
            clientId,
            deleted: false,
            status: "PROCESSING",
        };
        const pendingWhere = {
            ...base,
            processingStatus: "not_processed",
        };
        const processedWhere = {
            ...base,
            processingStatus: { in: ["processed", "confirmed"] },
        };
        const where = filters.state === "pending" ? pendingWhere : processedWhere;
        const [orders, pending, processed] = await Promise.all([
            db_1.prisma.order.findMany({
                where,
                orderBy: { updatedAt: "desc" },
                skip: (filters.page - 1) * filters.size,
                take: filters.size,
                select: processingOrderSelect,
            }),
            db_1.prisma.order.count({ where: pendingWhere }),
            db_1.prisma.order.count({ where: processedWhere }),
        ]);
        // Latest client processing of each processed order, from the order timeline.
        const latest = new Map();
        if (filters.state === "processed" && orders.length > 0) {
            const entries = await db_1.prisma.orderTimeline.findMany({
                where: {
                    orderId: { in: orders.map((order) => order.id) },
                    type: "ORDER_PROCESS",
                },
                orderBy: { createdAt: "desc" },
                select: { orderId: true, new: true, createdAt: true },
            });
            for (const item of entries) {
                const entry = parseEntry(item.new);
                if (entry && !latest.has(item.orderId))
                    latest.set(item.orderId, { entry, date: item.createdAt });
            }
        }
        const total = filters.state === "pending" ? pending : processed;
        return {
            page: filters.page,
            pagesCount: Math.max(1, Math.ceil(total / filters.size)),
            data: {
                counts: { pending, processed },
                orders: orders.map((order) => ({
                    ...order,
                    location: order.location?.name ?? null,
                    store: order.store?.name ?? null,
                    clientProcessing: latest.get(order.id)
                        ? { ...latest.get(order.id)?.entry, date: latest.get(order.id)?.date }
                        : null,
                })),
            },
        };
    };
    /**
     * Records how the client handled an order in PROCESSING: marks it processed, saves the
     * note (and a new primary phone), and logs it on the order timeline. It only touches these
     * fields, so the shared order update and its side effects are not involved.
     */
    processOrder = async (user, orderID, data) => {
        const clientId = this.clientID(user);
        const order = await db_1.prisma.order.findFirst({
            where: { id: orderID, clientId, deleted: false },
            select: {
                id: true,
                receiptNumber: true,
                status: true,
                recipientPhones: true,
                deliveryAgentId: true,
                companyId: true,
                branchId: true,
            },
        });
        if (!order)
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        if (order.status !== "PROCESSING") {
            throw new AppError_1.AppError("يمكن معالجة الطلبات قيد المعالجة فقط", 400);
        }
        let phone = null;
        if (data.action === "CHANGE_PHONE") {
            phone = toEnglishDigits(data.phone ?? "").replace(/[^0-9]/g, "");
            if (!/^07\d{9}$/.test(phone))
                throw new AppError_1.AppError("رقم الهاتف غير صحيح، يجب أن يبدأ بـ 07 ويتكون من 11 رقم", 400);
        }
        const note = data.note || null;
        const label = clientProcessing_dto_1.clientProcessingActions[data.action];
        const message = [
            data.action === "OTHER" ? note : label,
            data.action !== "OTHER" ? note : null,
            // The number appears in the notes once approved
            phone ? PHONE_PENDING_TEXT : null,
        ]
            .filter(Boolean)
            .join(" - ");
        const entry = {
            source: "CLIENT",
            action: data.action,
            label,
            note,
            phone,
        };
        const date = new Date();
        await db_1.prisma.$transaction(async (tx) => {
            const updated = await tx.order.updateMany({
                where: { id: order.id, clientId, deleted: false, status: "PROCESSING" },
                data: {
                    processingStatus: "processed",
                    clientNotes: message,
                    // The order keeps its numbers until the new one is approved. Any
                    // other processing replaces a request still waiting.
                    pendingPhone: phone,
                    pendingPhoneAt: phone ? date : null,
                },
            });
            if (updated.count === 0) {
                throw new AppError_1.AppError("تغيرت حالة الطلب، حدّث الصفحة وأعد المحاولة", 409);
            }
            await tx.orderTimeline.create({
                data: {
                    orderId: order.id,
                    type: "ORDER_PROCESS",
                    by: { id: user.id, name: user.name, role: user.role },
                    old: phone
                        ? JSON.stringify({ phone: order.recipientPhones[0] ?? null })
                        : undefined,
                    new: JSON.stringify(entry),
                    message: `معالجة من العميل: ${message}`,
                    createdAt: date,
                },
            });
        });
        if (phone)
            void this.notifyPhoneRequest(order, phone);
        else
            void this.notify(order, message);
        return {
            orderID: order.id,
            processingStatus: "processed",
            clientNotes: message,
            recipientPhones: order.recipientPhones,
            pendingPhone: phone,
            clientProcessing: { ...entry, date },
        };
    };
    /**
     * An inquiry employee of the order, or a company / branch manager, approves
     * the client's new number (it becomes the first phone) or refuses it (the
     * order goes back to the client's processing list).
     */
    reviewPhoneChange = async (user, orderID, data) => {
        if (user.role !== "INQUIRY_EMPLOYEE" &&
            !PHONE_REVIEW_MANAGERS.includes(user.role)) {
            throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
        }
        const order = await db_1.prisma.order.findFirst({
            where: { id: orderID, companyId: user.companyID ?? -1, deleted: false },
            select: {
                id: true,
                receiptNumber: true,
                companyId: true,
                branchId: true,
                clientId: true,
                deliveryAgentId: true,
                recipientPhones: true,
                pendingPhone: true,
                clientNotes: true,
                client: { select: { branchId: true } },
            },
        });
        if (!order)
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        if (!order.pendingPhone) {
            throw new AppError_1.AppError("لا يوجد طلب تغيير رقم بانتظار الموافقة", 409);
        }
        if (user.role === "INQUIRY_EMPLOYEE") {
            const reviewers = await this.orderInquiryEmployeeIDs(order.id, order.companyId);
            if (!reviewers.includes(user.id)) {
                throw new AppError_1.AppError("هذا الطلب ليس ضمن طلبات خدمة العملاء الخاصة بك", 403);
            }
        }
        else if (user.role === "BRANCH_MANAGER" &&
            user.branchId !== order.branchId &&
            user.branchId !== order.client?.branchId) {
            throw new AppError_1.AppError("هذا الطلب ليس ضمن فرعك", 403);
        }
        const phone = order.pendingPhone;
        const approved = data.decision === "approve";
        const reason = data.reason || null;
        const outcome = approved
            ? `الرقم الجديد: ${phone}`
            : ["تم رفض الرقم الجديد", reason].filter(Boolean).join(": ");
        // Replace the "waiting" part of the client's notes with the outcome
        const clientNotes = order.clientNotes.includes(PHONE_PENDING_TEXT)
            ? order.clientNotes.replace(PHONE_PENDING_TEXT, outcome)
            : `${clientProcessing_dto_1.clientProcessingActions.CHANGE_PHONE} - ${outcome}`;
        const date = new Date();
        await db_1.prisma.$transaction(async (tx) => {
            const updated = await tx.order.updateMany({
                // Only the request that was reviewed (not one replaced meanwhile)
                where: { id: order.id, deleted: false, pendingPhone: phone },
                data: approved
                    ? {
                        // The new number becomes the first phone; the others stay after it
                        recipientPhones: [
                            phone,
                            ...order.recipientPhones
                                .slice(1)
                                .filter((item) => item !== phone),
                        ],
                        pendingPhone: null,
                        pendingPhoneAt: null,
                        clientNotes,
                    }
                    : {
                        pendingPhone: null,
                        pendingPhoneAt: null,
                        // The client handles the order again
                        processingStatus: "not_processed",
                        clientNotes,
                    },
            });
            if (updated.count === 0) {
                throw new AppError_1.AppError("تم البت في هذا الطلب مسبقاً، حدّث الصفحة", 409);
            }
            await tx.orderTimeline.create({
                data: {
                    orderId: order.id,
                    type: "ORDER_PROCESS",
                    by: { id: user.id, name: user.name, role: user.role },
                    old: JSON.stringify({ phone: order.recipientPhones[0] ?? null }),
                    new: JSON.stringify({
                        source: "PHONE_REVIEW",
                        decision: approved ? "APPROVED" : "REJECTED",
                        phone,
                        reason,
                    }),
                    message: approved
                        ? `تمت الموافقة على تغيير رقم الهاتف إلى ${phone}`
                        : `تم رفض تغيير رقم الهاتف إلى ${phone}${reason ? ` - ${reason}` : ""}`,
                    createdAt: date,
                },
            });
        });
        void this.notifyPhoneReview(order, phone, approved, reason);
        return {
            orderID: order.id,
            decision: data.decision,
            recipientPhones: approved
                ? [
                    phone,
                    ...order.recipientPhones.slice(1).filter((item) => item !== phone),
                ]
                : order.recipientPhones,
            pendingPhone: null,
            clientNotes,
        };
    };
    /**
     * The order's inquiry employees in its company. (The shared lookup is meant
     * for notifications and can also match employees of other companies.)
     */
    orderInquiryEmployeeIDs = async (orderID, companyId) => {
        const employees = await ordersRepository.getOrderInquiryEmployeesForNotifications({
            orderID,
        });
        const ids = employees
            .map((employee) => employee.id)
            .filter((id) => typeof id === "number");
        if (ids.length === 0)
            return [];
        const sameCompany = await db_1.prisma.employee.findMany({
            where: { id: { in: ids }, companyId, deleted: false },
            select: { id: true },
        });
        return sameCompany.map((employee) => employee.id);
    };
    /**
     * Who is asked to review: the order's inquiry employees; with none, the
     * order branch's managers; with none, the company managers.
     */
    phoneChangeReviewers = async (order) => {
        const inquiry = await this.orderInquiryEmployeeIDs(order.id, order.companyId);
        if (inquiry.length > 0)
            return inquiry;
        const managers = await db_1.prisma.employee.findMany({
            where: {
                companyId: order.companyId,
                deleted: false,
                OR: [
                    ...(order.branchId
                        ? [{ role: "BRANCH_MANAGER", branchId: order.branchId }]
                        : []),
                    { role: "COMPANY_MANAGER" },
                ],
            },
            select: { id: true, role: true },
        });
        const branchManagers = managers.filter((item) => item.role === "BRANCH_MANAGER");
        return (branchManagers.length ? branchManagers : managers).map((item) => item.id);
    };
    /** Best effort: ask the reviewers to approve or refuse the new number. */
    notifyPhoneRequest = async (order, phone) => {
        try {
            const reviewers = await this.phoneChangeReviewers(order);
            await Promise.all(reviewers.map((userID) => (0, sendNotification_1.sendNotification)({
                orderId: order.id,
                userID,
                title: `طلب تغيير رقم هاتف - الطلب ${order.receiptNumber}`,
                content: `العميل يطلب تغيير رقم المستلم إلى ${phone}، يرجى الموافقة أو الرفض`,
                type: "PROCESSING",
                kind: exports.PHONE_CHANGE_REQUEST,
            })));
            await this.refreshOpenScreens(order.id);
        }
        catch (error) {
            logger_1.Logger.error(error);
        }
    };
    /** Best effort: tell the client (and, once approved, the delivery agent). */
    notifyPhoneReview = async (order, phone, approved, reason) => {
        try {
            const sends = [
                (0, sendNotification_1.sendNotification)({
                    orderId: order.id,
                    userID: order.clientId,
                    title: approved
                        ? `تمت الموافقة على تغيير رقم هاتف الطلب ${order.receiptNumber}`
                        : `تم رفض تغيير رقم هاتف الطلب ${order.receiptNumber}`,
                    content: approved
                        ? `الرقم الجديد: ${phone}`
                        : reason
                            ? `السبب: ${reason}. يرجى معالجة الطلب مرة أخرى`
                            : "يرجى معالجة الطلب مرة أخرى",
                    type: "PROCESSING",
                }),
            ];
            if (approved && order.deliveryAgentId) {
                sends.push((0, sendNotification_1.sendNotification)({
                    orderId: order.id,
                    userID: order.deliveryAgentId,
                    title: `تم تغيير رقم هاتف الطلب ${order.receiptNumber}`,
                    content: `الرقم الجديد: ${phone}`,
                    type: "PROCESSING",
                }));
            }
            await Promise.all(sends);
            await this.refreshOpenScreens(order.id);
        }
        catch (error) {
            logger_1.Logger.error(error);
        }
    };
    /** Open chat / order screens reload the order. */
    refreshOpenScreens = async (orderID) => {
        const members = await messagesController.getOrderChatMembers(orderID);
        for (const member of members)
            server_1.io.to(`${member}`).emit("newUpdate", { id: orderID });
    };
    /** Best effort: tell the delivery agent and inquiry employees, and refresh open screens. */
    notify = async (order, message) => {
        try {
            const title = `تمت معالجة الطلب رقم ${order.receiptNumber} من قبل العميل - ${message}`;
            const employees = await ordersRepository.getOrderInquiryEmployeesForNotifications({
                orderID: order.id,
            });
            const recipients = new Set(employees
                .map((employee) => employee.id)
                .filter((id) => typeof id === "number"));
            if (order.deliveryAgentId)
                recipients.add(order.deliveryAgentId);
            await Promise.all([...recipients].map((userID) => (0, sendNotification_1.sendNotification)({
                orderId: order.id,
                userID,
                title,
                content: "",
                type: "PROCESSING",
            })));
            const members = await messagesController.getOrderChatMembers(order.id);
            for (const member of members)
                server_1.io.to(`${member}`).emit("newUpdate", { id: order.id });
        }
        catch (error) {
            logger_1.Logger.error(error);
        }
    };
}
exports.ClientProcessingRepository = ClientProcessingRepository;
//# sourceMappingURL=clientProcessing.repository.js.map