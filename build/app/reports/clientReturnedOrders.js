"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.confirmReturnedReportOrders = exports.getReturnedReportOrders = void 0;
const zod_1 = require("zod");
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const catchAsync_1 = require("../../lib/catchAsync");
const reportReceiptScope_1 = require("./helpers/reportReceiptScope");
/**
 * A client receives the orders of a returned report back one by one (scan,
 * typed receipt number, selection) or all at once. A received order becomes
 * «مع العميل» (WITH_CLIENT); once every order is received the report is
 * confirmed, like the report-level «استلام».
 */
// The returned orders of a report (same as confirming the whole report)
const RETURNED_STATUSES = [
    "RETURNED",
    "PARTIALLY_RETURNED",
    "REPLACED",
];
const ParamsSchema = zod_1.z.object({
    reportID: zod_1.z.coerce.number().int().positive().safe(),
});
const ConfirmSchema = zod_1.z
    .object({
    /** Receipt numbers (or order ids) to receive */
    receipts: zod_1.z.array(zod_1.z.string().trim().min(1).max(64)).max(500).optional(),
    /** Receive every order of the report still not with the client */
    all: zod_1.z.boolean().optional(),
})
    .strict()
    .refine((data) => data.all === true || (data.receipts?.length ?? 0) > 0, {
    message: "اختر الطلبات أو امسح رقم الوصل",
});
const notWithClient = {
    OR: [{ secondaryStatus: null }, { secondaryStatus: { not: "WITH_CLIENT" } }],
};
/** The client's returned report, or 404. */
const findReturnedReport = async (user, reportID) => {
    if (user.role !== "CLIENT" && user.role !== "CLIENT_ASSISTANT") {
        throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
    }
    const report = await db_1.prisma.report.findFirst({
        where: { id: reportID, deleted: false, ...(0, reportReceiptScope_1.reportReceiptScope)(user) },
        select: {
            id: true,
            confirmed: true,
            clientReport: { select: { id: true, secondaryType: true } },
        },
    });
    if (!report?.clientReport) {
        throw new AppError_1.AppError("الكشف غير موجود أو لا يخص حسابك", 404);
    }
    if (report.clientReport.secondaryType !== "RETURNED") {
        throw new AppError_1.AppError("استلام الطلبات متاح لكشوفات الراجع فقط", 400);
    }
    return report;
};
const reportOrders = (reportID) => ({
    clientReport: { some: { id: reportID } },
    status: { in: RETURNED_STATUSES },
    deleted: false,
});
exports.getReturnedReportOrders = (0, catchAsync_1.catchAsync)(async (req, res) => {
    const user = res.locals.user;
    const { reportID } = ParamsSchema.parse(req.params);
    const report = await findReturnedReport(user, reportID);
    const orders = await db_1.prisma.order.findMany({
        where: reportOrders(report.id),
        orderBy: { createdAt: "asc" },
        select: {
            id: true,
            receiptNumber: true,
            recipientName: true,
            recipientPhones: true,
            status: true,
            secondaryStatus: true,
            totalCost: true,
            store: { select: { name: true } },
        },
    });
    res.status(200).json({
        status: "success",
        data: {
            report: { id: report.id, confirmed: report.confirmed },
            orders: orders.map(({ secondaryStatus, store, ...order }) => ({
                ...order,
                store: store?.name ?? null,
                received: secondaryStatus === "WITH_CLIENT",
            })),
        },
    });
});
exports.confirmReturnedReportOrders = (0, catchAsync_1.catchAsync)(async (req, res) => {
    const user = res.locals.user;
    const { reportID } = ParamsSchema.parse(req.params);
    const parsed = ConfirmSchema.safeParse(req.body);
    if (!parsed.success) {
        throw new AppError_1.AppError(parsed.error.issues[0]?.message ?? "بيانات غير صحيحة", 400);
    }
    const { receipts = [], all = false } = parsed.data;
    const report = await findReturnedReport(user, reportID);
    const wanted = [...new Set(receipts)];
    // What the request names, in this report (received or not)
    const named = all
        ? []
        : await db_1.prisma.order.findMany({
            where: {
                ...reportOrders(report.id),
                AND: [
                    { OR: [{ receiptNumber: { in: wanted } }, { id: { in: wanted } }] },
                ],
            },
            select: { id: true, receiptNumber: true, secondaryStatus: true },
        });
    const result = await db_1.prisma.$transaction(async (tx) => {
        const targets = await tx.order.findMany({
            where: all
                ? { ...reportOrders(report.id), AND: [notWithClient] }
                : {
                    id: {
                        in: named
                            .filter((order) => order.secondaryStatus !== "WITH_CLIENT")
                            .map((order) => order.id),
                    },
                    AND: [notWithClient],
                },
            select: { id: true, receiptNumber: true, secondaryStatus: true },
        });
        if (targets.length > 0) {
            await tx.order.updateMany({
                where: { id: { in: targets.map((order) => order.id) }, AND: [notWithClient] },
                data: { secondaryStatus: "WITH_CLIENT" },
            });
            await tx.orderTimeline.createMany({
                data: targets.map((order) => ({
                    orderId: order.id,
                    type: "OTHER",
                    by: { id: user.id, name: user.name, role: user.role },
                    old: JSON.stringify({ secondaryStatus: order.secondaryStatus }),
                    new: JSON.stringify({ secondaryStatus: "WITH_CLIENT" }),
                    message: `استلم العميل الطلب الراجع (كشف رقم ${report.id})`,
                })),
            });
        }
        // Every order received: the report counts as received too
        const remaining = await tx.order.count({
            where: { ...reportOrders(report.id), AND: [notWithClient] },
        });
        let reportConfirmed = report.confirmed;
        if (remaining === 0 && !report.confirmed) {
            await tx.report.update({
                where: { id: report.id },
                data: { confirmed: true },
            });
            reportConfirmed = true;
        }
        return { targets, remaining, reportConfirmed };
    });
    const confirmedIDs = new Set(result.targets.map((order) => order.id));
    const matched = new Set(named.flatMap((order) => [order.id, order.receiptNumber]));
    res.status(200).json({
        status: "success",
        data: {
            /** Receipt numbers received now */
            confirmed: result.targets.map((order) => order.receiptNumber),
            /** Named orders of this report that were already with the client */
            alreadyReceived: named
                .filter((order) => !confirmedIDs.has(order.id))
                .map((order) => order.receiptNumber),
            /** Named receipts that are not returned orders of this report */
            notInReport: wanted.filter((value) => !matched.has(value)),
            remaining: result.remaining,
            reportConfirmed: result.reportConfirmed,
        },
    });
});
//# sourceMappingURL=clientReturnedOrders.js.map