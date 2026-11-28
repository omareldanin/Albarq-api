"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ClientReportRequestsRepository = void 0;
const client_1 = require("@prisma/client");
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const logger_1 = require("../../lib/logger");
const clientLoans_repository_1 = require("../clientLoans/clientLoans.repository");
const sendNotification_1 = require("../notifications/helpers/sendNotification");
const orders_repository_1 = require("../orders/orders.repository");
const reports_dto_1 = require("../reports/reports.dto");
const reports_service_1 = require("../reports/reports.service");
const requestReportPdf_1 = require("./requestReportPdf");
const reportsService = new reports_service_1.ReportsService();
const ordersRepository = new orders_repository_1.OrdersRepository();
const clientLoansRepository = new clientLoans_repository_1.ClientLoansRepository();
// Same orders the dashboard puts in a delivered client report.
const REPORT_STATUSES = [
    "DELIVERED",
    "PARTIALLY_RETURNED",
    "REPLACED",
];
/** Pass storeId to limit to one store (undefined = all the client's stores). */
const eligibleOrders = (clientId, storeId) => ({
    clientId,
    storeId,
    deleted: false,
    confirmed: true,
    status: { in: [...REPORT_STATUSES] },
    hasDeliveredClientReport: false,
});
/**
 * The request's orders that can still go in its report. Requests sent before the
 * snapshot existed (no orderIds) fall back to all eligible orders of their store.
 */
const requestOrders = (request) => request.orderIds.length
    ? { id: { in: request.orderIds }, ...eligibleOrders(request.clientId) }
    : eligibleOrders(request.clientId, request.storeId ?? undefined);
const requestSelect = {
    id: true,
    status: true,
    receiveMethod: true,
    note: true,
    ordersCount: true,
    clientNet: true,
    loansTotal: true,
    reviewedAt: true,
    rejectReason: true,
    reportIds: true,
    createdAt: true,
    store: { select: { id: true, name: true } },
    client: {
        select: {
            id: true,
            user: { select: { name: true, phone: true } },
            branch: { select: { id: true, name: true } },
        },
    },
    reviewedBy: { select: { id: true, name: true } },
};
const requestReform = (request) => ({
    ...request,
    due: request.clientNet - request.loansTotal,
    client: {
        id: request.client.id,
        name: request.client.user.name,
        phone: request.client.user.phone,
        branch: request.client.branch,
    },
});
const REQUESTS_CLOSED_MESSAGE = "طلبات الحساب مغلقة حالياً في فرعك، يمكنك الطلب عند فتحها";
const branchSelect = {
    id: true,
    name: true,
    reportRequestsOpen: true,
    reportRequestsUpdatedAt: true,
    reportRequestsUpdatedBy: { select: { id: true, name: true } },
};
const formatAmount = (value) => new Intl.NumberFormat("en-US").format(value);
class ClientReportRequestsRepository {
    clientID(user) {
        if (user.role !== "CLIENT" ||
            !user.companyID ||
            !Number.isInteger(user.id) ||
            user.id <= 0) {
            throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
        }
        return user.id;
    }
    /** Which requests an employee may review: the company, or only their branch's clients. */
    reviewScope(user) {
        if (!user.companyID)
            throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
        if (user.role === client_1.EmployeeRole.COMPANY_MANAGER || user.mainRepository) {
            return { companyId: user.companyID };
        }
        if (!user.branchId)
            throw new AppError_1.AppError("انت غير مرتبط بفرع", 403);
        return { companyId: user.companyID, client: { branchId: user.branchId } };
    }
    /** Branches an employee sees in طلبات الحساب: the same scope as the requests. */
    branchScope(user) {
        if (!user.companyID)
            throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
        if (user.role === client_1.EmployeeRole.COMPANY_MANAGER || user.mainRepository) {
            return { companyId: user.companyID };
        }
        if (!user.branchId)
            throw new AppError_1.AppError("انت غير مرتبط بفرع", 403);
        return { companyId: user.companyID, id: user.branchId };
    }
    /** Company managers open or close any branch; branch managers only their own. */
    canToggleBranch(user, branchId) {
        return (user.role === client_1.EmployeeRole.COMPANY_MANAGER ||
            (user.role === client_1.EmployeeRole.BRANCH_MANAGER && user.branchId === branchId));
    }
    /**
     * What the client would get now, and anything that stops a request.
     * A client with more than one store asks per store: without storeID the figures
     * cover all stores and the request is blocked until a store is chosen.
     */
    getPreview = async (user, storeID) => {
        const clientId = this.clientID(user);
        const stores = await db_1.prisma.store.findMany({
            where: { clientId, deleted: false },
            select: { id: true, name: true },
            orderBy: { id: "asc" },
        });
        if (storeID !== undefined && !stores.some((store) => store.id === storeID)) {
            throw new AppError_1.AppError("المتجر غير موجود", 404);
        }
        const storeRequired = stores.length > 1;
        // One store: the request is always for it.
        const storeId = storeID ?? (stores.length === 1 ? stores[0].id : undefined);
        const [orders, perStore, loans, unconfirmedReports, pendings, clientBranch] = await Promise.all([
            db_1.prisma.order.aggregate({
                where: eligibleOrders(clientId, storeId),
                _count: { id: true },
                _sum: { clientNet: true, totalCost: true },
            }),
            db_1.prisma.order.groupBy({
                by: ["storeId"],
                where: eligibleOrders(clientId),
                _count: { id: true },
                _sum: { clientNet: true },
            }),
            clientLoansRepository.getOpenLoans(clientId),
            // Only delivered (واصل) reports must be confirmed first; returned ones don't block.
            db_1.prisma.report.count({
                where: {
                    type: "CLIENT",
                    deleted: false,
                    confirmed: false,
                    clientReport: { clientId, secondaryType: "DELIVERED" },
                },
            }),
            db_1.prisma.clientReportRequest.findMany({
                where: { clientId, status: "PENDING" },
                select: requestSelect,
                orderBy: { id: "desc" },
            }),
            db_1.prisma.client.findUnique({
                where: { id: clientId },
                select: { branch: { select: { reportRequestsOpen: true } } },
            }),
        ]);
        // Managers open the branch on the accounting day; clients without a branch can always ask.
        const requestsOpen = clientBranch?.branch?.reportRequestsOpen ?? true;
        const ordersCount = orders._count.id;
        const clientNet = orders._sum.clientNet ?? 0;
        const loansTotal = loans.total;
        // A request without a store (sent before stores were asked) covers all of them.
        const pendingFor = (id) => pendings.find((request) => !request.store || request.store.id === id);
        const pending = storeId !== undefined
            ? pendingFor(storeId)
            : storeRequired
                ? undefined
                : pendings[0];
        // The first reason that blocks a new request, if any.
        const blockReason = !requestsOpen
            ? REQUESTS_CLOSED_MESSAGE
            : storeRequired && storeId === undefined
                ? "اختر المتجر الذي تريد طلب حسابه"
                : pending
                    ? storeRequired
                        ? "لديك طلب حساب قيد المراجعة لهذا المتجر"
                        : "لديك طلب حساب قيد المراجعة"
                    : unconfirmedReports > 0
                        ? `يجب تأكيد استلام كشوفات الواصل السابقة أولاً (${unconfirmedReports})`
                        : ordersCount === 0
                            ? "لا توجد طلبات واصلة لعمل كشف حساب"
                            : loansTotal > clientNet
                                ? `سلفك المفتوحة (${formatAmount(loansTotal)}) أكبر من صافي حسابك (${formatAmount(clientNet)})`
                                : null;
        return {
            storeRequired,
            storeId: storeId ?? null,
            stores: stores.map((store) => {
                const row = perStore.find((item) => item.storeId === store.id);
                return {
                    id: store.id,
                    name: store.name,
                    ordersCount: row?._count.id ?? 0,
                    clientNet: row?._sum.clientNet ?? 0,
                    pendingRequestId: pendingFor(store.id)?.id ?? null,
                };
            }),
            ordersCount,
            totalCost: orders._sum.totalCost ?? 0,
            clientNet,
            loansTotal,
            due: clientNet - loansTotal,
            unconfirmedReports,
            pendingRequest: pending ? requestReform(pending) : null,
            pendingRequests: pendings.map(requestReform),
            requestsOpen,
            canRequest: blockReason === null,
            blockReason,
        };
    };
    createRequest = async (user, data) => {
        const clientId = this.clientID(user);
        const preview = await this.getPreview(user, data.storeID);
        if (!preview.canRequest)
            throw new AppError_1.AppError(preview.blockReason ?? "لا يمكن طلب حساب الآن", 400);
        const client = await db_1.prisma.client.findFirst({
            where: { id: clientId, deleted: false },
            select: { companyId: true, branchId: true, user: { select: { name: true } } },
        });
        if (!client)
            throw new AppError_1.AppError("العميل غير موجود", 404);
        // Keep the exact orders asked for: the PDF and the approved report use these.
        const storeId = preview.storeId ?? undefined;
        const orders = await db_1.prisma.order.findMany({
            where: eligibleOrders(clientId, storeId),
            select: { id: true, clientNet: true },
        });
        if (orders.length === 0)
            throw new AppError_1.AppError("لا توجد طلبات واصلة لعمل كشف حساب", 400);
        const clientNet = orders.reduce((sum, order) => sum + (order.clientNet || 0), 0);
        const request = await db_1.prisma.clientReportRequest.create({
            data: {
                companyId: client.companyId,
                clientId,
                storeId,
                receiveMethod: data.receiveMethod,
                note: data.note ?? "",
                ordersCount: orders.length,
                clientNet,
                loansTotal: preview.loansTotal,
                orderIds: orders.map((order) => order.id),
            },
            select: requestSelect,
        });
        void this.notifyReviewers(client, request.id, orders.length, request.store?.name);
        return requestReform(request);
    };
    getMyRequests = async (user) => {
        const clientId = this.clientID(user);
        const requests = await db_1.prisma.clientReportRequest.findMany({
            where: { clientId },
            orderBy: { id: "desc" },
            take: 20,
            select: requestSelect,
        });
        return requests.map(requestReform);
    };
    cancelRequest = async (user, requestID) => {
        const clientId = this.clientID(user);
        const updated = await db_1.prisma.clientReportRequest.updateMany({
            where: { id: requestID, clientId, status: "PENDING" },
            data: { status: "CANCELLED" },
        });
        if (updated.count === 0)
            throw new AppError_1.AppError("لا يمكن إلغاء هذا الطلب", 400);
    };
    getRequests = async (user, filters) => {
        const where = {
            AND: [
                this.reviewScope(user),
                {
                    status: filters.status,
                    clientId: filters.client_id,
                    ...(filters.branch_id ? { client: { branchId: filters.branch_id } } : {}),
                },
            ],
        };
        const [requests, count, pending] = await Promise.all([
            db_1.prisma.clientReportRequest.findMany({
                where,
                orderBy: { id: "desc" },
                skip: (filters.page - 1) * filters.size,
                take: filters.size,
                select: requestSelect,
            }),
            db_1.prisma.clientReportRequest.count({ where }),
            db_1.prisma.clientReportRequest.count({
                where: { ...this.reviewScope(user), status: "PENDING" },
            }),
        ]);
        return {
            page: filters.page,
            pagesCount: Math.max(1, Math.ceil(count / filters.size)),
            data: { requests: requests.map(requestReform), pendingCount: pending },
        };
    };
    /** Each branch in scope: open or closed, who changed it, and its pending requests. */
    getBranches = async (user) => {
        const [branches, pendings] = await Promise.all([
            db_1.prisma.branch.findMany({
                where: this.branchScope(user),
                select: branchSelect,
                orderBy: { id: "asc" },
            }),
            db_1.prisma.clientReportRequest.findMany({
                where: { ...this.reviewScope(user), status: "PENDING" },
                select: { client: { select: { branchId: true } } },
            }),
        ]);
        return branches.map((branch) => ({
            ...branch,
            pendingCount: pendings.filter((request) => request.client.branchId === branch.id).length,
            canToggle: this.canToggleBranch(user, branch.id),
        }));
    };
    /**
     * Opens or closes طلبات الحساب. Company managers pass branchIDs (none = every
     * branch of the company); branch managers can only change their own branch.
     */
    setBranchesOpen = async (user, data) => {
        if (!user.companyID)
            throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
        let branchIDs = data.branchIDs;
        if (user.role === client_1.EmployeeRole.BRANCH_MANAGER) {
            if (!user.branchId)
                throw new AppError_1.AppError("انت غير مرتبط بفرع", 403);
            if (branchIDs?.some((id) => id !== user.branchId)) {
                throw new AppError_1.AppError("يمكنك فتح أو إغلاق طلبات فرعك فقط", 403);
            }
            branchIDs = [user.branchId];
        }
        else if (user.role !== client_1.EmployeeRole.COMPANY_MANAGER) {
            throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
        }
        const updated = await db_1.prisma.branch.updateMany({
            where: {
                companyId: user.companyID,
                ...(branchIDs ? { id: { in: branchIDs } } : {}),
            },
            data: {
                reportRequestsOpen: data.open,
                reportRequestsUpdatedAt: new Date(),
                reportRequestsUpdatedById: user.id,
            },
        });
        if (updated.count === 0)
            throw new AppError_1.AppError("الفرع غير موجود", 404);
        return this.getBranches(user);
    };
    /**
     * The request as a delivered client report PDF, marked as a draft, so the reviewer
     * and the client can check its orders before approval.
     */
    getRequestPdf = async (user, requestID) => {
        const scope = user.role === "CLIENT"
            ? { clientId: this.clientID(user) }
            : this.reviewScope(user);
        const request = await db_1.prisma.clientReportRequest.findFirst({
            where: { id: requestID, ...scope },
            select: {
                id: true,
                status: true,
                receiveMethod: true,
                createdAt: true,
                reportIds: true,
                orderIds: true,
                clientId: true,
                storeId: true,
                company: { select: { name: true, logo: true } },
                client: { select: { branchId: true, user: { select: { name: true } } } },
            },
        });
        if (!request)
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        // Pending: what approval would put in the report. Reviewed: the orders asked for.
        const rows = await db_1.prisma.order.findMany({
            where: request.status === "PENDING"
                ? requestOrders(request)
                : { id: { in: request.orderIds }, deleted: false },
            select: { id: true, store: { select: { name: true } } },
        });
        if (rows.length === 0)
            throw new AppError_1.AppError("لا توجد طلبات في طلب الحساب هذا", 400);
        const [orders, loans] = await Promise.all([
            ordersRepository.getOrdersByIDForReports({
                ordersIDs: rows.map((row) => row.id),
            }),
            request.status === "PENDING"
                ? clientLoansRepository.getOpenLoans(request.clientId)
                : Promise.resolve({ total: 0 }),
        ]);
        return (0, requestReportPdf_1.generateRequestReportPdf)({
            request,
            company: request.company,
            client: {
                name: request.client.user.name,
                branchId: request.client.branchId,
            },
            storeNames: [...new Set(rows.map((row) => row.store.name))],
            orders: orders.filter((order) => Boolean(order)),
            loansTotal: loans.total,
        });
    };
    /**
     * Approves a request by making the client's delivered report now, one per store,
     * from the orders the client asked for, through the regular report service
     * (so loans, costs and treasury work as usual).
     */
    approveRequest = async (user, requestID) => {
        const request = await db_1.prisma.clientReportRequest.findFirst({
            where: { id: requestID, ...this.reviewScope(user) },
            select: {
                id: true,
                status: true,
                clientId: true,
                receiveMethod: true,
                orderIds: true,
                storeId: true,
            },
        });
        if (!request)
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        // Claim it so two reviewers cannot approve the same request.
        const claimed = await db_1.prisma.clientReportRequest.updateMany({
            where: { id: request.id, status: "PENDING" },
            data: { status: "APPROVED", reviewedById: user.id, reviewedAt: new Date() },
        });
        if (claimed.count === 0)
            throw new AppError_1.AppError("تمت مراجعة هذا الطلب مسبقاً", 409);
        const receivingAgentId = request.receiveMethod === "RECEIVING_AGENT"
            ? await this.receivingAgentOf(request.clientId)
            : undefined;
        const orders = await db_1.prisma.order.findMany({
            where: requestOrders(request),
            select: { id: true, storeId: true, clientNet: true },
        });
        // Orders asked for that were deleted, changed status or reported since.
        const skipped = request.orderIds.length
            ? request.orderIds.length - orders.length
            : 0;
        // One report per store; bigger stores first, so open loans are deducted from the report that can cover them.
        const byStore = new Map();
        for (const order of orders) {
            const store = byStore.get(order.storeId) ?? { ids: [], net: 0 };
            store.ids.push(order.id);
            store.net += order.clientNet || 0;
            byStore.set(order.storeId, store);
        }
        const stores = [...byStore.entries()].sort((a, b) => b[1].net - a[1].net);
        const reportIds = [];
        const failures = [];
        for (const [storeId, store] of stores) {
            try {
                const { reportID } = await reportsService.createReport({
                    loggedInUser: user,
                    reportData: {
                        type: "CLIENT",
                        secondaryType: "DELIVERED",
                        clientID: request.clientId,
                        storeID: storeId,
                        receivingAgentId,
                        ordersIDs: store.ids,
                    },
                    ordersFilters: reports_dto_1.ReportCreateOrdersFiltersSchema.parse({
                        type: "CLIENT",
                        clientID: request.clientId,
                        storeID: storeId,
                        statuses: REPORT_STATUSES.join(","),
                        clientReport: "false",
                        delivered: "true",
                        confirmed: "true",
                        sort: "branchId:asc",
                        minified: false,
                    }),
                });
                reportIds.push(reportID);
            }
            catch (error) {
                failures.push(error instanceof AppError_1.AppError ? error.message : "حدث خطأ اثناء عمل الكشف");
                if (!(error instanceof AppError_1.AppError))
                    logger_1.Logger.error(error);
            }
        }
        if (reportIds.length === 0) {
            // Nothing was made: put the request back for another try.
            await db_1.prisma.clientReportRequest.update({
                where: { id: request.id },
                data: { status: "PENDING", reviewedById: null, reviewedAt: null },
            });
            throw new AppError_1.AppError(failures[0] ??
                "لم تعد طلبات هذا الطلب متاحة لعمل كشف (حُذفت أو دخلت كشفاً آخر)، يمكنك رفضه", 400);
        }
        const approved = await db_1.prisma.clientReportRequest.update({
            where: { id: request.id },
            data: { reportIds },
            select: requestSelect,
        });
        void this.notifyClient(request.clientId, "تمت الموافقة على طلب الحساب", `تم إنشاء كشف الحساب رقم ${reportIds.join("، ")}`);
        return { request: requestReform(approved), failures, skipped };
    };
    rejectRequest = async (user, requestID, reason) => {
        const request = await db_1.prisma.clientReportRequest.findFirst({
            where: { id: requestID, ...this.reviewScope(user) },
            select: { id: true, clientId: true },
        });
        if (!request)
            throw new AppError_1.AppError("الطلب غير موجود", 404);
        const updated = await db_1.prisma.clientReportRequest.updateMany({
            where: { id: request.id, status: "PENDING" },
            data: {
                status: "REJECTED",
                rejectReason: reason,
                reviewedById: user.id,
                reviewedAt: new Date(),
            },
        });
        if (updated.count === 0)
            throw new AppError_1.AppError("تمت مراجعة هذا الطلب مسبقاً", 409);
        void this.notifyClient(request.clientId, "تم رفض طلب الحساب", reason);
    };
    /** The client's receiving agent, when exactly one is assigned. */
    async receivingAgentOf(clientId) {
        const agents = await db_1.prisma.receivingAgentClients.findMany({
            where: {
                clientId,
                receivingAgent: { role: "RECEIVING_AGENT", deleted: false },
            },
            select: { agentId: true },
            take: 2,
        });
        return agents.length === 1 ? agents[0].agentId : undefined;
    }
    async notifyReviewers(client, requestID, ordersCount, storeName) {
        try {
            const reviewers = await db_1.prisma.employee.findMany({
                where: {
                    companyId: client.companyId,
                    deleted: false,
                    OR: [
                        { role: "COMPANY_MANAGER" },
                        ...(client.branchId
                            ? [{ role: client_1.EmployeeRole.BRANCH_MANAGER, branchId: client.branchId }]
                            : []),
                    ],
                },
                select: { id: true },
            });
            await Promise.all(reviewers.map((reviewer) => (0, sendNotification_1.sendNotification)({
                userID: reviewer.id,
                title: "طلب حساب جديد",
                content: `طلب العميل ${client.user.name} كشف حساب${storeName ? ` لمتجر ${storeName}` : ""} (${ordersCount} طلب) - طلب رقم ${requestID}`,
            })));
        }
        catch (error) {
            logger_1.Logger.error(error);
        }
    }
    async notifyClient(clientId, title, content) {
        try {
            await (0, sendNotification_1.sendNotification)({ userID: clientId, title, content });
        }
        catch (error) {
            logger_1.Logger.error(error);
        }
    }
}
exports.ClientReportRequestsRepository = ClientReportRequestsRepository;
//# sourceMappingURL=clientReportRequests.repository.js.map