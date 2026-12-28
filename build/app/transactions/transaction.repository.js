"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TransactionsRepository = exports.albarqFeeOf = exports.ALBARQ_DEFAULT_FEES = exports.ALBARQ_COMPANY_ID = void 0;
const client_1 = require("@prisma/client");
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const transactionSelect = {
    id: true,
    type: true,
    for: true,
    paidAmount: true,
    totalPaidAmount: true,
    branchNet: true,
    clientNet: true,
    deliveryAgentNet: true,
    forwardedBranchNet: true,
    receivingBranchNet: true,
    insideBranchNet: true,
    approved: true,
    deleted: true,
    createdAt: true,
    updatedAt: true,
    branch: { select: { id: true, name: true } },
    company: { select: { id: true, name: true } },
    employee: { select: { id: true, user: { select: { name: true } } } },
    createdBy: { select: { id: true, name: true } },
    report: { select: { id: true, type: true } },
};
const DELIVERED_STATUSES = [
    "DELIVERED",
    "PARTIALLY_RETURNED",
    "REPLACED",
];
/** فلوس مع المناديب: delivered orders of the branch that no agent report collected. */
const notReceivedOrdersWhere = (filters) => ({
    companyId: filters.companyId,
    deleted: false,
    confirmed: true,
    status: { in: [...DELIVERED_STATUSES] },
    branchId: filters.myBranchId,
    deliveryAgentId: filters.deliveryAgentId,
    deliveryAgent: {
        branchId: filters.myBranchId,
    },
    ...(filters.createdAt && { createdAt: filters.createdAt }),
    OR: [
        { deliveryAgentReport: { is: null } },
        { deliveryAgentReport: { report: { deleted: true } } },
    ],
});
/** مبالغ مستحقة لعملاء: delivered orders of the branch's clients without a delivered client report. */
const forClientsOrdersWhere = (filters) => ({
    // companyId: filters.companyId,
    deleted: false,
    confirmed: true,
    status: { in: [...DELIVERED_STATUSES] },
    clientId: filters.clientId,
    client: { branchId: filters.myBranchId, companyId: filters.companyId },
    hasDeliveredClientReport: false,
});
/** Al Barq: the partner company our orders are forwarded to. */
exports.ALBARQ_COMPANY_ID = 16;
/**
 * المبلغ المستحق عند البرق: our delivered orders (delivered / partially returned / replaced)
 * forwarded to Al Barq — from the forwarding page (forwardOrderToCompany) or the orders page
 * (bulkForwardOrdersToCompany); both set companyId, forwardedFromId and forwarded — that no
 * delivered company report (كشف شركة واصل) settled yet.
 */
const atAlbarqOrdersWhere = (filters) => ({
    companyId: exports.ALBARQ_COMPANY_ID,
    forwarded: true,
    forwardedFromId: filters.senderCompanyId,
    deleted: false,
    status: { in: [...DELIVERED_STATUSES] },
    ...(filters.clientBranchId && { client: { branchId: filters.clientBranchId } }),
    companyReport: {
        none: { secondaryType: "DELIVERED", report: { deleted: false } },
    },
});
/** Al Barq's default delivery fee, used when an order has none recorded (forwardedBranchNet 0). */
exports.ALBARQ_DEFAULT_FEES = { baghdad: 3000, governorates: 3500 };
const albarqDefaultFee = (governorate) => governorate === "BAGHDAD"
    ? exports.ALBARQ_DEFAULT_FEES.baghdad
    : exports.ALBARQ_DEFAULT_FEES.governorates;
/**
 * Al Barq's fee for one forwarded order: the recorded one (forwardedBranchNet, from the
 * sender's governoratesDeliveryCosts, see OrdersRepository.getProfits), else the default.
 */
const albarqFeeOf = (order) => (order.forwardedBranchNet ?? 0) > 0
    ? order.forwardedBranchNet
    : albarqDefaultFee(order.governorate);
exports.albarqFeeOf = albarqFeeOf;
/** Top-up/reset entries change a wallet's balance too; editing them here would split the two. */
const assertNotWalletEntry = async (transactionID) => {
    const entry = await db_1.prisma.transaction.findUnique({
        where: { id: transactionID },
        select: {
            employeeWalletId: true,
            forWallets: true,
            reportId: true,
            clientLoan: { select: { id: true } },
            branchLoan: { select: { id: true } },
            companyLoan: { select: { id: true } },
        },
    });
    // Every wallet entry changes its balance (top-up/reset, reports transferred to it, loans and
    // receipts with clients and branches, إيداع/سحب): only the wallet manages them.
    if (entry?.employeeWalletId) {
        throw new AppError_1.AppError("هذه الحركة مرتبطة بقاصة موظف وتؤثر على رصيدها، فلا يمكن تعديلها أو حذفها أو اعتمادها من هنا", 400);
    }
};
class TransactionsRepository {
    computeProfit = async (params) => {
        const { companyId, myBranchId, applyBranchScope, dateFilter } = params;
        // spread only when a range is given — omitted means "all time"
        const dateCondition = dateFilter ? { deliveriedAt: dateFilter } : {};
        let [insideBranchNet, receivedBranchNet, forwardedBranchNet] = await Promise.all([
            applyBranchScope
                ? Promise.resolve({
                    _sum: {
                        deliveryCost: 0,
                        forwardedBranchNet: 0,
                        receivingBranchNet: 0,
                        deliveryAgentNet: 0,
                        insideBranchNet: 0,
                    },
                    _count: { id: 0 },
                })
                : db_1.prisma.order.aggregate({
                    _sum: {
                        deliveryCost: true,
                        forwardedBranchNet: true,
                        receivingBranchNet: true,
                        deliveryAgentNet: true,
                        insideBranchNet: true,
                    },
                    _count: { id: true },
                    where: {
                        companyId,
                        deleted: false,
                        confirmed: true,
                        branchId: myBranchId,
                        status: { in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"] },
                        client: { branchId: myBranchId },
                        ...dateCondition,
                    },
                }),
            db_1.prisma.order.aggregate({
                _sum: { receivingBranchNet: true, deliveryAgentNet: true },
                _count: { id: true },
                where: {
                    companyId,
                    deleted: false,
                    confirmed: true,
                    branchId: myBranchId,
                    status: { in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"] },
                    client: { branchId: { not: myBranchId } },
                    ...dateCondition,
                },
            }),
            db_1.prisma.order.aggregate({
                _sum: {
                    forwardedBranchNet: true,
                    clientNet: true,
                    deliveryCost: true,
                    receivingBranchNet: true,
                    deliveryAgentNet: true,
                },
                _count: { id: true },
                where: {
                    companyId,
                    deleted: false,
                    confirmed: true,
                    status: { in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"] },
                    branchId: { not: myBranchId },
                    client: { branchId: myBranchId },
                    ...dateCondition,
                },
            }),
        ]);
        if (applyBranchScope) {
            const rows = await db_1.prisma.$queryRaw `
        SELECT
          SUM(o."deliveryCost")         AS "deliveryCost",
          SUM(o."forwardedBranchNet") AS "forwardedBranchNet",
          SUM(o."receivingBranchNet") AS "receivingBranchNet",
          SUM(o."deliveryAgentNet")   AS "deliveryAgentNet",
          SUM(o."insideBranchNet")    AS "insideBranchNet",
          COUNT(o."id")               AS "count"
        FROM "Order" o
        JOIN "Client" c ON c."id" = o."clientId"
        WHERE o."companyId" = ${companyId}
          AND o."deleted" = false
          AND o."confirmed" = true
          AND o."status" IN ('DELIVERED','PARTIALLY_RETURNED','REPLACED')
          AND c."branchId" <> ${myBranchId}
          AND o."branchId" IS DISTINCT FROM c."branchId"
          ${dateFilter ? client_1.Prisma.sql `AND o."deliveriedAt" >= ${dateFilter.gte} AND o."deliveriedAt" < ${dateFilter.lt}` : client_1.Prisma.empty};
      `;
            const result = rows[0];
            insideBranchNet = {
                _sum: {
                    deliveryCost: result.deliveryCost
                        ? Number(result.deliveryCost)
                        : null,
                    forwardedBranchNet: result.forwardedBranchNet
                        ? Number(result.forwardedBranchNet)
                        : null,
                    receivingBranchNet: result.receivingBranchNet
                        ? Number(result.receivingBranchNet)
                        : null,
                    deliveryAgentNet: result.deliveryAgentNet
                        ? Number(result.deliveryAgentNet)
                        : null,
                    insideBranchNet: result.insideBranchNet
                        ? Number(result.insideBranchNet)
                        : null,
                },
                _count: { id: Number(result.count) },
            };
        }
        const insideBranchProfit = applyBranchScope
            ? {
                total: (insideBranchNet._sum.forwardedBranchNet ?? 0) -
                    (insideBranchNet._sum.receivingBranchNet ?? 0),
                count: insideBranchNet._count.id,
            }
            : {
                total: insideBranchNet._sum.insideBranchNet ?? 0,
                count: insideBranchNet._count.id,
            };
        const receivedBranchProfit = {
            total: (receivedBranchNet._sum.receivingBranchNet ?? 0) -
                (receivedBranchNet._sum.deliveryAgentNet ?? 0),
            count: receivedBranchNet._count.id,
        };
        const forwardedBranchProfit = applyBranchScope
            ? {
                total: (forwardedBranchNet._sum.deliveryCost ?? 0) -
                    (forwardedBranchNet._sum.receivingBranchNet ?? 0),
                count: forwardedBranchNet._count.id,
            }
            : {
                total: (forwardedBranchNet._sum.deliveryCost ?? 0) -
                    (forwardedBranchNet._sum.forwardedBranchNet ?? 0),
                count: forwardedBranchNet._count.id,
            };
        return {
            total: {
                total: insideBranchProfit.total +
                    receivedBranchProfit.total +
                    forwardedBranchProfit.total,
                count: insideBranchProfit.count +
                    receivedBranchProfit.count +
                    forwardedBranchProfit.count,
            },
            insideBranchNet: insideBranchProfit,
            receivedBranchNet: receivedBranchProfit,
            forwardedBranchNet: forwardedBranchProfit,
        };
    };
    getBranchTotalsByType = async (params) => {
        const { companyId, myBranchId, type, createdAtFilter } = params;
        const dateSql = createdAtFilter
            ? client_1.Prisma.sql `AND o."createdAt" >= ${createdAtFilter.gt} AND o."createdAt" < ${createdAtFilter.lte}`
            : client_1.Prisma.empty;
        if (type === "forMainBranch") {
            return db_1.prisma.$queryRaw `
    SELECT
      COALESCE(ob."parentBranchId", o."branchId") AS "branchId",
      b."name"                                 AS "branchName",
      SUM(o."paidAmount")                       AS "paidAmount",
      SUM(o."receivingBranchNet")               AS "receivingBranchNet",
      SUM(o."forwardedBranchNet")               AS "forwardedBranchNet",
      COUNT(o."id")                             AS "count"

    FROM "Order" o
    JOIN "Client" c ON c."id" = o."clientId"

    LEFT JOIN "Branch" ob ON ob."id" = o."branchId"
    LEFT JOIN "Branch" cb ON cb."id" = c."branchId"

    LEFT JOIN "Branch" b
      ON b."id" = COALESCE(ob."parentBranchId", o."branchId")

    WHERE o."companyId" = ${companyId}
      AND o."deleted" = false
      AND o."confirmed" = true
      AND o."status" IN (
        'DELIVERED',
        'PARTIALLY_RETURNED',
        'REPLACED'
      )
      AND o."hasMainReceivedReport" = false

      -- The order must belong to a branch.
      AND o."branchId" IS NOT NULL

      -- Client is outside this branch family, or has no branch.
      AND COALESCE(cb."parentBranchId", c."branchId")
            IS DISTINCT FROM COALESCE(
              ob."parentBranchId",
              o."branchId"
            )

      ${dateSql}

    GROUP BY
      COALESCE(ob."parentBranchId", o."branchId"),
      b."name"

    ORDER BY "paidAmount" DESC NULLS LAST;
  `;
        }
        if (type === "forMyBranch") {
            return db_1.prisma.$queryRaw `
    SELECT
      COALESCE(cb."parentBranchId", c."branchId") AS "branchId",
      b."name"                                 AS "branchName",
      SUM(o."paidAmount")                       AS "paidAmount",
      SUM(o."receivingBranchNet")               AS "receivingBranchNet",
      SUM(o."forwardedBranchNet")               AS "forwardedBranchNet",
      COUNT(o."id")                             AS "count"

    FROM "Order" o
    JOIN "Client" c ON c."id" = o."clientId"

    LEFT JOIN "Branch" cb ON cb."id" = c."branchId"
    LEFT JOIN "Branch" ob ON ob."id" = o."branchId"

    LEFT JOIN "Branch" b
      ON b."id" = COALESCE(cb."parentBranchId", c."branchId")

    WHERE o."companyId" = ${companyId}
      AND o."deleted" = false
      AND o."confirmed" = true
      AND o."status" IN (
        'DELIVERED',
        'PARTIALLY_RETURNED',
        'REPLACED'
      )
      AND o."hasMainForwardedReport" = false
      AND o."hasDeliveredClientReport" = true
      AND c."companyId" = ${companyId}

      AND COALESCE(cb."parentBranchId", c."branchId")
            IS DISTINCT FROM ${myBranchId}

      AND COALESCE(ob."parentBranchId", o."branchId")
            IS DISTINCT FROM COALESCE(
              cb."parentBranchId",
              c."branchId"
            )

      ${dateSql}

    GROUP BY
      COALESCE(cb."parentBranchId", c."branchId"),
      b."name"

    ORDER BY "paidAmount" DESC NULLS LAST;
  `;
        }
        // allForMyBranch
        return db_1.prisma.$queryRaw `
    SELECT
      COALESCE(cb."parentBranchId", c."branchId") AS "branchId",
      b."name"                                 AS "branchName",
      SUM(o."paidAmount")                       AS "paidAmount",
      SUM(o."receivingBranchNet")               AS "receivingBranchNet",
      SUM(o."forwardedBranchNet")               AS "forwardedBranchNet",
      COUNT(o."id")                             AS "count"

    FROM "Order" o
    JOIN "Client" c ON c."id" = o."clientId"

    LEFT JOIN "Branch" cb ON cb."id" = c."branchId"
    LEFT JOIN "Branch" ob ON ob."id" = o."branchId"

    LEFT JOIN "Branch" b
      ON b."id" = COALESCE(cb."parentBranchId", c."branchId")

    WHERE o."companyId" = ${companyId}
      AND o."deleted" = false
      AND o."confirmed" = true
      AND o."status" IN (
        'DELIVERED',
        'PARTIALLY_RETURNED',
        'REPLACED'
      )
      AND o."hasMainForwardedReport" = false
      AND c."companyId" = ${companyId}

      AND COALESCE(cb."parentBranchId", c."branchId")
            IS DISTINCT FROM ${myBranchId}

      AND COALESCE(ob."parentBranchId", o."branchId")
            IS DISTINCT FROM COALESCE(
              cb."parentBranchId",
              c."branchId"
            )

      ${dateSql}

    GROUP BY
      COALESCE(cb."parentBranchId", c."branchId"),
      b."name"

    ORDER BY "paidAmount" DESC NULLS LAST;
  `;
    };
    getProfitOrders = async (params) => {
        const { companyId, myBranchId, bucket, applyBranchScope, startDay, endDay, page, size, clientId, storeId, deliveryAgentId, governorate, receivedBranch, forwardedBranch, receiptNumber, } = params;
        let startDate = new Date();
        let endDate = new Date();
        if (startDay) {
            startDate = new Date(startDay);
            startDate.setHours(0, 0, 0, 0);
        }
        else {
            if (applyBranchScope) {
                startDate = new Date("2026-08-09");
            }
            else {
                startDate = new Date("2026-08-07");
            }
            startDate.setHours(0, 0, 0, 0);
        }
        if (endDay) {
            endDate = new Date(endDay);
            endDate.setHours(23, 59, 59, 59);
        }
        // ---- the scoped "inside" bucket needs raw SQL ----
        if (bucket === "inside" && applyBranchScope) {
            const extraSql = client_1.Prisma.sql `
      ${endDay ? client_1.Prisma.sql `AND o."deliveriedAt" < ${endDate}` : client_1.Prisma.empty}
      ${clientId ? client_1.Prisma.sql `AND o."clientId" = ${clientId}` : client_1.Prisma.empty}
      ${storeId ? client_1.Prisma.sql `AND o."storeId" = ${storeId}` : client_1.Prisma.empty}
      ${deliveryAgentId ? client_1.Prisma.sql `AND o."deliveryAgentId" = ${deliveryAgentId}` : client_1.Prisma.empty}
      ${governorate ? client_1.Prisma.sql `AND o."governorate" = ${governorate}::"Governorate"` : client_1.Prisma.empty}
      ${receiptNumber ? client_1.Prisma.sql `AND o."receiptNumber" = ${receiptNumber}` : client_1.Prisma.empty}
      ${receivedBranch ? client_1.Prisma.sql `AND o."branchId" = ${receivedBranch}` : client_1.Prisma.empty}
      ${forwardedBranch ? client_1.Prisma.sql `AND c."branchId" = ${forwardedBranch}` : client_1.Prisma.empty}
    `;
            const whereSql = client_1.Prisma.sql `
      o."companyId" = ${companyId}
      AND o."deleted" = false
      AND o."confirmed" = true
      AND o."deliveriedAt" IS NOT NULL
      AND o."deliveriedAt" >= ${startDate}
      AND o."status" IN ('DELIVERED','PARTIALLY_RETURNED','REPLACED')
      AND c."branchId" <> ${myBranchId}
      AND o."branchId" IS DISTINCT FROM c."branchId"
      ${extraSql}
    `;
            const [orders, aggRows] = await Promise.all([
                db_1.prisma.$queryRaw `
        SELECT
          o."id",
          o."receiptNumber",
          o."governorate",
          o."status",
          o."deliveriedAt",
          o."deliveryCost",
          o."paidAmount",
          o."insideBranchNet",
          o."receivingBranchNet",
          o."forwardedBranchNet",
          o."deliveryAgentNet",
          o."branchId",
          ob."name" AS "orderBranchName",
          c."branchId" AS "clientBranchId",
          cb."name"   AS "clientBranchName",
          u."name"    AS "clientName",
          s."name"    AS "storeName",
          au."name"   AS "deliveryAgentName"
        FROM "Order" o
        JOIN "Client" c  ON c."id" = o."clientId"
        LEFT JOIN "User" u    ON u."id" = c."id"
        LEFT JOIN "Branch" ob ON ob."id" = o."branchId"
        LEFT JOIN "Branch" cb ON cb."id" = c."branchId"
        LEFT JOIN "Store" s   ON s."id" = o."storeId"
        LEFT JOIN "User" au   ON au."id" = o."deliveryAgentId"
        WHERE ${whereSql}
        ORDER BY o."deliveriedAt" DESC
        LIMIT ${size} OFFSET ${(page - 1) * size};
      `,
                db_1.prisma.$queryRaw `
      SELECT
        COUNT(*)                    AS count,
        SUM(o."forwardedBranchNet") AS "forwardedBranchNet",
        SUM(o."receivingBranchNet") AS "receivingBranchNet",
        SUM(o."deliveryAgentNet")   AS "deliveryAgentNet",
        SUM(o."insideBranchNet")    AS "insideBranchNet",
        SUM(o."deliveryCost")       AS "deliveryCost"
      FROM "Order" o
      JOIN "Client" c ON c."id" = o."clientId"
      WHERE ${whereSql};
    `,
            ]);
            const a = aggRows[0];
            const n = (v) => Number(v ?? 0);
            const total = n(a.forwardedBranchNet) - n(a.receivingBranchNet);
            return {
                orders,
                pagesCount: Math.ceil(Number(a.count) / size),
                totals: {
                    total,
                    count: Number(a.count),
                },
            };
        }
        // ---- everything else stays in Prisma ----
        const base = {
            companyId,
            deleted: false,
            confirmed: true,
            status: { in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"] },
            deliveriedAt: {
                not: null,
                gte: startDate,
                ...(endDay && { lt: endDate }),
            },
            ...(clientId !== undefined && { clientId }),
            ...(storeId !== undefined && { storeId }),
            ...(deliveryAgentId !== undefined && { deliveryAgentId }),
            ...(governorate !== undefined && { governorate }),
            ...(receiptNumber !== undefined && { receiptNumber }),
        };
        const where = bucket === "received"
            ? { ...base, branchId: myBranchId, client: { branchId: { not: myBranchId } } }
            : bucket === "forwarded"
                ? {
                    ...base,
                    branchId: receivedBranch ? receivedBranch : { not: myBranchId },
                    client: { branchId: myBranchId },
                }
                : { ...base, branchId: myBranchId, client: { branchId: myBranchId } };
        const [orders, agg] = await Promise.all([
            db_1.prisma.order.findMany({
                skip: (page - 1) * size,
                take: size,
                where,
                orderBy: { deliveriedAt: "desc" },
                select: {
                    id: true,
                    receiptNumber: true,
                    governorate: true,
                    status: true,
                    deliveriedAt: true,
                    deliveryCost: true,
                    paidAmount: true,
                    insideBranchNet: true,
                    receivingBranchNet: true,
                    forwardedBranchNet: true,
                    deliveryAgentNet: true,
                    branch: { select: { id: true, name: true } },
                    store: { select: { id: true, name: true } },
                    deliveryAgent: { select: { id: true, user: { select: { name: true } } } },
                    client: {
                        select: {
                            id: true,
                            branchId: true,
                            user: { select: { name: true } },
                            branch: { select: { name: true } },
                        },
                    },
                },
            }),
            db_1.prisma.order.aggregate({
                where,
                _count: { id: true },
                _sum: {
                    insideBranchNet: true,
                    receivingBranchNet: true,
                    forwardedBranchNet: true,
                    deliveryAgentNet: true,
                    deliveryCost: true,
                },
            }),
        ]);
        const n = (v) => v ?? 0;
        const s = agg._sum;
        let total;
        if (bucket === "received") {
            total = n(s.receivingBranchNet) - n(s.deliveryAgentNet);
        }
        else if (bucket === "forwarded") {
            total = applyBranchScope
                ? n(s.deliveryCost) - n(s.receivingBranchNet)
                : n(s.deliveryCost) - n(s.forwardedBranchNet);
        }
        else {
            // inside, non-scoped (the scoped case returned earlier)
            total = n(s.insideBranchNet);
        }
        return {
            orders,
            pagesCount: Math.ceil(agg._count.id / size),
            totals: {
                total,
                count: agg._count.id,
            },
        };
    };
    getOrdersByBranch = async (filters) => {
        const { companyId, branchId, type, clientId, startDate, endDate, page, limit, } = filters;
        let typeSql;
        let reportBranchSql;
        let crossBranchSql = client_1.Prisma.sql `
    o."branchId" IS DISTINCT FROM c."branchId"
  `;
        if (type === "forMainBranch") {
            // Received: order belongs to the selected parent or its children.
            reportBranchSql = client_1.Prisma.sql `
      COALESCE(ob."parentBranchId", o."branchId")
    `;
            // Client belongs outside that family, or has no branch.
            crossBranchSql = client_1.Prisma.sql `
      COALESCE(cb."parentBranchId", c."branchId")
        IS DISTINCT FROM COALESCE(
          ob."parentBranchId",
          o."branchId"
        )
    `;
            typeSql = client_1.Prisma.sql `
      AND o."hasMainReceivedReport" = false
      AND o."branchId" IS NOT NULL
    `;
        }
        else if (type === "forMyBranch" || type === "allForMyBranch") {
            const mainBranch = await db_1.prisma.repository.findFirst({
                where: {
                    companyId,
                    mainRepository: true,
                },
                select: {
                    branchId: true,
                },
            });
            if (mainBranch?.branchId == null) {
                throw new AppError_1.AppError("لم يتم تحديد الفرع الرئيسي لهذه الشركة", 400);
            }
            if (type === "forMyBranch") {
                // Forwarded: client belongs to the selected parent or its children.
                reportBranchSql = client_1.Prisma.sql `
        COALESCE(cb."parentBranchId", c."branchId")
      `;
                // Exclude deliveries within that same family.
                crossBranchSql = client_1.Prisma.sql `
        COALESCE(ob."parentBranchId", o."branchId")
          IS DISTINCT FROM COALESCE(
            cb."parentBranchId",
            c."branchId"
          )
      `;
            }
            else {
                // Preserve the existing allForMyBranch statistics rules.
                reportBranchSql = client_1.Prisma.sql `c."branchId"`;
            }
            typeSql = client_1.Prisma.sql `
      AND o."hasMainForwardedReport" = false
      AND ${reportBranchSql}
            IS DISTINCT FROM ${mainBranch.branchId}
      AND c."companyId" = ${companyId}
      ${type === "forMyBranch"
                ? client_1.Prisma.sql `AND o."hasDeliveredClientReport" = true`
                : client_1.Prisma.empty}
    `;
        }
        else {
            throw new AppError_1.AppError("النوع غير صحيح", 400);
        }
        // Shared by the orders query and the count query.
        const whereSql = client_1.Prisma.sql `
    WHERE o."companyId" = ${companyId}
      AND o."deleted" = false
      AND o."confirmed" = true
      AND o."status" IN (
        'DELIVERED',
        'PARTIALLY_RETURNED',
        'REPLACED'
      )
      AND ${crossBranchSql}
      ${typeSql}
      AND ${reportBranchSql} IS NOT DISTINCT FROM ${branchId}
      ${clientId !== undefined
            ? client_1.Prisma.sql `AND o."clientId" = ${clientId}`
            : client_1.Prisma.empty}
      ${startDate ? client_1.Prisma.sql `AND o."createdAt" >= ${startDate}` : client_1.Prisma.empty}
      ${endDate ? client_1.Prisma.sql `AND o."createdAt" < ${endDate}` : client_1.Prisma.empty}
  `;
        const offset = (page - 1) * limit;
        const [orders, countRows] = await db_1.prisma.$transaction([
            db_1.prisma.$queryRaw(client_1.Prisma.sql `
        SELECT
          o."id",
          o."receiptNumber",
          o."governorate",
          o."status",
          o."deliveriedAt",
          o."deliveryCost",
          o."paidAmount",
          o."insideBranchNet",
          o."receivingBranchNet",
          o."forwardedBranchNet",
          o."deliveryAgentNet",
          o."branchId",
          ob."name" AS "orderBranchName",
          c."branchId" AS "clientBranchId",
          cb."name" AS "clientBranchName",
          u."name" AS "clientName",
          s."name" AS "storeName",
          au."name" AS "deliveryAgentName"

        FROM "Order" o
        JOIN "Client" c ON c."id" = o."clientId"
        LEFT JOIN "User" u ON u."id" = c."id"
        LEFT JOIN "Branch" ob ON ob."id" = o."branchId"
        LEFT JOIN "Branch" cb ON cb."id" = c."branchId"
        LEFT JOIN "Store" s ON s."id" = o."storeId"
        LEFT JOIN "User" au ON au."id" = o."deliveryAgentId"

        ${whereSql}

        ORDER BY o."createdAt" DESC, o."id" DESC
        LIMIT ${limit} OFFSET ${offset}
      `),
            db_1.prisma.$queryRaw(client_1.Prisma.sql `
        SELECT COUNT(o."id") AS "count"

        FROM "Order" o
        JOIN "Client" c ON c."id" = o."clientId"
        LEFT JOIN "Branch" ob ON ob."id" = o."branchId"
        LEFT JOIN "Branch" cb ON cb."id" = c."branchId"

        ${whereSql}
      `),
        ], {
            isolationLevel: client_1.Prisma.TransactionIsolationLevel.RepeatableRead,
        });
        const total = Number(countRows[0]?.count ?? 0);
        return {
            results: orders,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit),
                hasNextPage: page < Math.ceil(total / limit),
                hasPreviousPage: page > 1 && total > 0,
            },
        };
    };
    createTransaction = async ({ companyID, createdByID, data, }) => {
        const { employeeID, reportID, branchID, ...rest } = data;
        return db_1.prisma.transaction.create({
            data: {
                ...rest,
                approvedforMain: data.approved,
                company: { connect: { id: companyID } },
                createdBy: { connect: { id: createdByID } },
                ...(employeeID && { employee: { connect: { id: employeeID } } }),
                ...(reportID && { report: { connect: { id: reportID } } }),
                ...(branchID && { branch: { connect: { id: branchID } } }),
            },
            select: transactionSelect,
        });
    };
    getAllTransactionsPaginated = async ({ page, size, companyID, employeeID, type, approved, deleted, startDate, endDate, targetBranch, }, loggedInUser) => {
        let applyBranchScope = loggedInUser?.role === "COMPANY_MANAGER" || loggedInUser?.mainRepository;
        let myBranchId = loggedInUser?.branchId;
        if (applyBranchScope &&
            !loggedInUser.showTreatury &&
            loggedInUser.companyID === 16) {
            throw new AppError_1.AppError("ليس مصرح لك الاطلاع علي الارباح", 401);
        }
        if (loggedInUser?.role === "COMPANY_MANAGER") {
            const mainBranch = await db_1.prisma.repository.findFirst({
                where: {
                    companyId: loggedInUser.companyID,
                    mainRepository: true,
                },
                select: {
                    branchId: true,
                },
            });
            myBranchId = mainBranch?.branchId || loggedInUser?.branchId;
        }
        if (loggedInUser?.role === "COMPANY_MANAGER" &&
            loggedInUser.mainRepository &&
            targetBranch) {
            myBranchId = targetBranch;
            applyBranchScope = false;
        }
        const where = {
            AND: [
                {
                    companyId: companyID,
                },
                { employeeId: employeeID },
                { type: type },
                { deleted: deleted ?? false },
                { forWallets: false },
                {
                    ...((startDate || endDate) && {
                        createdAt: {
                            ...(startDate && { gte: startDate }),
                            ...(endDate && { lte: endDate }),
                        },
                    }),
                },
                {
                    ...(applyBranchScope
                        ? {
                            approvedforMain: approved,
                            OR: [
                                { branchId: myBranchId },
                                {
                                    report: {
                                        type: "BRANCH",
                                        branchReport: { forChildBranches: false },
                                    },
                                },
                            ],
                        }
                        : {
                            approved,
                            branchId: myBranchId,
                        }),
                },
            ],
        };
        const [transactions, count] = await Promise.all([
            db_1.prisma.transaction.findMany({
                skip: (page - 1) * size,
                take: size,
                where,
                orderBy: { createdAt: "desc" },
                select: transactionSelect,
            }),
            db_1.prisma.transaction.count({ where }),
        ]);
        // When branch-scoped, flip DEPOSIT<->WITHDRAW for BRANCH-report transactions
        const reformedTransactions = applyBranchScope
            ? transactions.map((t) => {
                if (t.report?.type === "BRANCH") {
                    return {
                        ...t,
                        type: t.type === "DEPOSIT"
                            ? "WITHDRAW"
                            : t.type === "WITHDRAW"
                                ? "DEPOSIT"
                                : t.type,
                    };
                }
                return t;
            })
            : transactions;
        return {
            transactions: reformedTransactions,
            pagesCount: Math.ceil(count / size),
        };
    };
    getAllDailyProfits = async (params, loggedInUser) => {
        let applyBranchScope = loggedInUser?.role === "COMPANY_MANAGER" || loggedInUser?.mainRepository;
        if (applyBranchScope &&
            !loggedInUser.showTreatury &&
            loggedInUser?.companyID === 16) {
            throw new AppError_1.AppError("ليس مصرح لك الاطلاع علي الارباح", 401);
        }
        const { page, size, companyId, branchId, startDay, endDay } = params;
        const where = {
            companyId,
            ...(branchId !== undefined && { branchId }),
            ...((startDay || endDay) && {
                day: {
                    ...(startDay && { gte: startDay }),
                    ...(endDay && { lte: endDay }),
                },
            }),
        };
        const [dailyProfits, count, totals] = await Promise.all([
            db_1.prisma.dailyProfit.findMany({
                skip: (page - 1) * size,
                take: size,
                where,
                orderBy: [{ day: "desc" }, { branchId: "asc" }],
                select: {
                    id: true,
                    day: true,
                    totalProfit: true,
                    insideProfit: true,
                    receiviedProfit: true,
                    forwardedProfit: true,
                    insideCount: true,
                    receiviedCount: true,
                    forwardedCount: true,
                    branch: { select: { id: true, name: true } },
                },
            }),
            db_1.prisma.dailyProfit.count({ where }),
            // grand totals across the whole filtered range
            db_1.prisma.dailyProfit.aggregate({
                where,
                _sum: {
                    totalProfit: true,
                    insideProfit: true,
                    receiviedProfit: true,
                    forwardedProfit: true,
                    insideCount: true,
                    receiviedCount: true,
                    forwardedCount: true,
                },
            }),
        ]);
        return {
            dailyProfits,
            pagesCount: Math.ceil(count / size),
            totals: {
                totalProfit: totals._sum.totalProfit ?? 0,
                insideProfit: totals._sum.insideProfit ?? 0,
                receiviedProfit: totals._sum.receiviedProfit ?? 0,
                forwardedProfit: totals._sum.forwardedProfit ?? 0,
                insideCount: totals._sum.insideCount ?? 0,
                receiviedCount: totals._sum.receiviedCount ?? 0,
                forwardedCount: totals._sum.forwardedCount ?? 0,
            },
        };
    };
    getStatisticsByBranch = async (filters) => {
        let myBranchId = filters.loggedInUser?.branchId;
        const mainBranch = await db_1.prisma.repository.findFirst({
            where: {
                companyId: filters.loggedInUser?.companyID,
                mainRepository: true,
            },
            select: {
                branchId: true,
            },
        });
        myBranchId = mainBranch?.branchId;
        const rows = await this.getBranchTotalsByType({
            companyId: filters.loggedInUser?.companyID,
            myBranchId,
            type: filters.type,
        });
        const results = rows.map((r) => {
            const n = (v) => Number(v ?? 0);
            return {
                branchId: r.branchId,
                branchName: r.branchName ?? "غير محدد",
                count: Number(r.count),
                total: filters.type === "forMainBranch"
                    ? n(r.paidAmount) - n(r.receivingBranchNet)
                    : n(r.paidAmount) - n(r.forwardedBranchNet),
            };
        });
        return {
            results: await this.withBranchNet(results, filters.loggedInUser?.companyID, myBranchId, filters.type === "forMainBranch" ? "dueAt" : "dueTo"),
        };
    };
    /**
     * Each branch's net, after the other side and the main branch's payouts to it (سلف) / receipts
     * from it (استلام) not deducted by a report yet:
     *   «مبالغ مستحقه للأفرع» and its total (dueTo):
     *     net = due to the branch − due at the branch − payouts + receipts;
     *   «مبالغ مستحقه عند الافرع» (dueAt):
     *     net = due at the branch − due to the branch − receipts + payouts.
     * Branches are rolled up to their parent, like the totals. Only branches with an amount in the
     * list are shown, even if the other side has one; orders with no branch («غير محدد») are left
     * out.
     */
    withBranchNet = async (results, companyId, myBranchId, side) => {
        const [otherRows, loans, branches] = await Promise.all([
            this.getBranchTotalsByType({
                companyId,
                myBranchId: myBranchId ?? undefined,
                type: side === "dueTo" ? "forMainBranch" : "forMyBranch",
            }),
            // Only the main branch's entries are deducted from branch reports.
            db_1.prisma.branchLoan.groupBy({
                by: ["branchId", "kind"],
                where: {
                    companyId,
                    deductible: true,
                    reportId: null,
                    deleted: false,
                    transaction: { deleted: false },
                },
                _sum: { amount: true },
            }),
            db_1.prisma.branch.findMany({
                where: { companyId },
                select: { id: true, parentBranchId: true },
            }),
        ]);
        const byId = new Map(branches.map((branch) => [branch.id, branch]));
        const family = (id) => byId.get(id)?.parentBranchId ?? id;
        const n = (v) => Number(v ?? 0);
        // Same amounts as the other list: due at = paid − receiving net, due to = paid − forwarded net.
        const other = new Map();
        for (const row of otherRows) {
            if (row.branchId === null)
                continue;
            other.set(row.branchId, (other.get(row.branchId) ?? 0) +
                n(row.paidAmount) -
                (side === "dueTo"
                    ? n(row.receivingBranchNet)
                    : n(row.forwardedBranchNet)));
        }
        const paid = new Map();
        const received = new Map();
        for (const row of loans) {
            const target = row.kind === "TO_BRANCH" ? paid : received;
            const id = family(row.branchId);
            target.set(id, (target.get(id) ?? 0) + (row._sum.amount ?? 0));
        }
        return results
            .filter((row) => row.branchId !== null && row.total !== 0)
            .map((row) => {
            const id = row.branchId;
            const otherSide = other.get(id) ?? 0;
            const rowLoans = paid.get(id) ?? 0;
            const rowReceived = received.get(id) ?? 0;
            return side === "dueTo"
                ? {
                    ...row,
                    dueAtBranch: otherSide,
                    loans: rowLoans,
                    received: rowReceived,
                    net: row.total - otherSide - rowLoans + rowReceived,
                }
                : {
                    ...row,
                    dueToBranch: otherSide,
                    loans: rowLoans,
                    received: rowReceived,
                    net: row.total - otherSide - rowReceived + rowLoans,
                };
        });
    };
    /**
     * Branch the treasury statistics are for, and whether the main-branch view applies.
     * Shared by getStatistics and getStatisticsBreakdown so both count the same orders.
     */
    async statisticsScope(filters) {
        let applyBranchScope = filters.loggedInUser?.role === "COMPANY_MANAGER" ||
            filters.loggedInUser?.mainRepository;
        if (applyBranchScope &&
            !filters.loggedInUser?.showTreatury &&
            filters.loggedInUser?.companyID === 16) {
            throw new AppError_1.AppError("ليس مصرح لك الاطلاع علي الارباح", 401);
        }
        let myBranchId = filters.loggedInUser?.branchId;
        if (filters.loggedInUser?.role === "COMPANY_MANAGER") {
            const mainBranch = await db_1.prisma.repository.findFirst({
                where: {
                    companyId: filters.loggedInUser.companyID,
                    mainRepository: true,
                },
                select: {
                    branchId: true,
                },
            });
            myBranchId = mainBranch?.branchId;
        }
        if (filters.loggedInUser?.role === "COMPANY_MANAGER" &&
            filters.loggedInUser.mainRepository &&
            filters.targetBranch) {
            myBranchId = filters.targetBranch;
            applyBranchScope = false;
        }
        return { myBranchId, applyBranchScope };
    }
    /**
     * The treasury boxes "مبالغ مستحقة لعملاء" (per client) and "فلوس مع المناديب"
     * (per delivery agent), with the same orders and amounts as getStatistics.
     */
    async getStatisticsBreakdown(filters) {
        const { myBranchId } = await this.statisticsScope(filters);
        if (filters.type === "forClients") {
            const groups = await db_1.prisma.order.groupBy({
                by: ["clientId"],
                where: forClientsOrdersWhere({
                    companyId: filters.loggedInUser?.companyID || undefined,
                    myBranchId,
                }),
                _sum: { paidAmount: true, deliveryCost: true },
                _count: { id: true },
            });
            const breakdown = await this.breakdownRows(groups.map((group) => ({
                id: group.clientId,
                count: group._count.id,
                total: (group._sum.paidAmount ?? 0) - (group._sum.deliveryCost ?? 0),
            })));
            return this.withOpenClientLoans(breakdown, filters.loggedInUser?.companyID || undefined);
        }
        let createdAt;
        if (filters.start_date || filters.end_date) {
            createdAt = {};
            if (filters.start_date) {
                const startDate = new Date(filters.start_date);
                startDate.setHours(0, 0, 0, 0);
                createdAt.gt = startDate;
            }
            if (filters.end_date) {
                const endDate = new Date(filters.end_date);
                endDate.setHours(23, 59, 59, 59);
                createdAt.lte = endDate;
            }
        }
        const groups = await db_1.prisma.order.groupBy({
            by: ["deliveryAgentId"],
            where: notReceivedOrdersWhere({
                companyId: filters.companyId,
                myBranchId,
                createdAt,
            }),
            _sum: { paidAmount: true },
            _count: { id: true },
        });
        return this.breakdownRows(groups.map((group) => ({
            id: group.deliveryAgentId,
            count: group._count.id,
            total: group._sum.paidAmount ?? 0,
        })));
    }
    /**
     * Each client's open loans (سلف, deducted from its next delivered report) and amounts received
     * from it (added to that report), not counted by a report yet, and what it is due after them.
     * Only clients in the list; their loans are not part of the order amounts above.
     */
    async withOpenClientLoans(breakdown, companyId) {
        const { of } = await this.openClientLoansOf(breakdown.rows.map((row) => row.id), companyId);
        const rows = breakdown.rows.map((row) => {
            const loans = of(row.id, "LOAN");
            const credits = of(row.id, "CREDIT");
            return { ...row, loans, credits, net: row.total - loans + credits };
        });
        const loans = rows.reduce((sum, row) => sum + row.loans, 0);
        const credits = rows.reduce((sum, row) => sum + row.credits, 0);
        return {
            ...breakdown,
            rows,
            loans,
            credits,
            net: breakdown.total - loans + credits,
        };
    }
    /** Adds names and phones, biggest amount first, plus the grand totals. */
    async breakdownRows(groups) {
        const ids = groups
            .map((group) => group.id)
            .filter((id) => id !== null);
        const users = await db_1.prisma.user.findMany({
            where: { id: { in: ids } },
            select: { id: true, name: true, phone: true },
        });
        const byId = new Map(users.map((user) => [user.id, user]));
        const rows = groups
            .map((group) => ({
            id: group.id,
            name: (group.id !== null && byId.get(group.id)?.name) || "غير محدد",
            phone: (group.id !== null && byId.get(group.id)?.phone) || "",
            count: group.count,
            total: group.total,
        }))
            .sort((a, b) => b.total - a.total);
        return {
            rows,
            total: rows.reduce((sum, row) => sum + row.total, 0),
            count: rows.reduce((sum, row) => sum + row.count, 0),
        };
    }
    /**
     * Main-branch view of «مبالغ مستحقه عند الافرع», «مبالغ مستحقه للأفرع» and «اجمالي المبالغ
     * المستحقه للأفرع»: the three totals in one pass over the orders. Each FILTER is exactly the
     * WHERE of the query it replaces (same joins), so the amounts are unchanged.
     */
    mainBranchTotals = async (args) => {
        const { companyId, myBranchId, dateSql } = args;
        const rows = await db_1.prisma.$queryRaw `
      WITH scoped AS (
        SELECT
          o."id",
          o."paidAmount",
          o."receivingBranchNet",
          o."forwardedBranchNet",
          -- مبالغ مستحقه للفرع الرئيسي / مبالغ مستحقه عند الافرع
          (
            o."hasMainReceivedReport" = false
            AND o."branchId" IS NOT NULL
            -- Client is outside the order's family, or has no branch.
            AND COALESCE(cb."parentBranchId", c."branchId")
                  IS DISTINCT FROM COALESCE(ob."parentBranchId", o."branchId")
          ) AS "forMain",
          -- اجمالي المبالغ المستحقه للأفرع
          (
            o."hasMainForwardedReport" = false
            AND c."companyId" = ${companyId}
            -- Exclude clients in the main branch and its children.
            AND COALESCE(cb."parentBranchId", c."branchId")
                  IS DISTINCT FROM ${myBranchId}
            -- Exclude deliveries within the same branch family.
            AND COALESCE(ob."parentBranchId", o."branchId")
                  IS DISTINCT FROM COALESCE(cb."parentBranchId", c."branchId")
          ) AS "forAll",
          o."hasDeliveredClientReport"
        FROM "Order" o
        JOIN "Client" c ON c."id" = o."clientId"
        LEFT JOIN "Branch" cb ON cb."id" = c."branchId"
        LEFT JOIN "Branch" ob ON ob."id" = o."branchId"
        WHERE o."companyId" = ${companyId}
          AND o."deleted" = false
          AND o."confirmed" = true
          AND o."status" IN (
            'DELIVERED',
            'PARTIALLY_RETURNED',
            'REPLACED'
          )
          ${dateSql}
      )
      SELECT
        SUM("paidAmount")         FILTER (WHERE "forMain") AS "mainPaidAmount",
        SUM("receivingBranchNet") FILTER (WHERE "forMain") AS "mainReceivingBranchNet",
        SUM("forwardedBranchNet") FILTER (WHERE "forMain") AS "mainForwardedBranchNet",
        COUNT("id")               FILTER (WHERE "forMain") AS "mainCount",

        -- مبالغ مستحقه عند الفرع الرئيسي / مبالغ مستحقه للأفرع
        SUM("paidAmount")         FILTER (WHERE "forAll" AND "hasDeliveredClientReport" = true) AS "myPaidAmount",
        SUM("receivingBranchNet") FILTER (WHERE "forAll" AND "hasDeliveredClientReport" = true) AS "myReceivingBranchNet",
        SUM("forwardedBranchNet") FILTER (WHERE "forAll" AND "hasDeliveredClientReport" = true) AS "myForwardedBranchNet",
        COUNT("id")               FILTER (WHERE "forAll" AND "hasDeliveredClientReport" = true) AS "myCount",

        SUM("paidAmount")         FILTER (WHERE "forAll") AS "allPaidAmount",
        SUM("receivingBranchNet") FILTER (WHERE "forAll") AS "allReceivingBranchNet",
        SUM("forwardedBranchNet") FILTER (WHERE "forAll") AS "allForwardedBranchNet",
        COUNT("id")               FILTER (WHERE "forAll") AS "allCount"
      FROM scoped
      WHERE "forMain" OR "forAll"
    `;
        const row = rows[0];
        const total = (paidAmount, receivingBranchNet, forwardedBranchNet, count) => ({
            _sum: {
                paidAmount: paidAmount ? Number(paidAmount) : null,
                receivingBranchNet: receivingBranchNet
                    ? Number(receivingBranchNet)
                    : null,
                forwardedBranchNet: forwardedBranchNet
                    ? Number(forwardedBranchNet)
                    : null,
            },
            _count: { id: Number(count) },
        });
        return [
            total(row.mainPaidAmount, row.mainReceivingBranchNet, row.mainForwardedBranchNet, row.mainCount),
            total(row.myPaidAmount, row.myReceivingBranchNet, row.myForwardedBranchNet, row.myCount),
            total(row.allPaidAmount, row.allReceivingBranchNet, row.allForwardedBranchNet, row.allCount),
        ];
    };
    /** Branch view of the same three totals (unchanged queries, run together). */
    branchScopeTotals = async (args) => {
        const filters = { companyId: args.companyId };
        const { myBranchId, branchScope, createdAtFilter } = args;
        return Promise.all([
            // مبالغ مستحقه للفرع الرئيسي
            db_1.prisma.order.aggregate({
                _sum: {
                    paidAmount: true,
                    receivingBranchNet: true,
                    forwardedBranchNet: true,
                },
                _count: { id: true },
                where: {
                    companyId: filters.companyId,
                    deleted: false,
                    status: { in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"] },
                    OR: [
                        {
                            AND: [
                                {
                                    client: {
                                        branchId: { notIn: branchScope },
                                    },
                                },
                                {
                                    branchId: { in: branchScope },
                                },
                            ],
                        },
                        {
                            AND: [
                                {
                                    branch: {
                                        id: myBranchId,
                                        governorate: "BAGHDAD",
                                        parentBranchId: { equals: null },
                                    },
                                },
                                {
                                    client: {
                                        branchId: myBranchId,
                                    },
                                },
                            ],
                        },
                    ],
                    hasMainReceivedReport: false,
                },
            }),
            // مبالغ مستحقه عند الفرع الرئيسي
            db_1.prisma.order.aggregate({
                _sum: {
                    paidAmount: true,
                    forwardedBranchNet: true,
                    receivingBranchNet: true,
                },
                _count: { id: true },
                where: {
                    companyId: filters.companyId,
                    deleted: false,
                    confirmed: true,
                    status: { in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"] },
                    hasMainForwardedReport: false,
                    hasDeliveredClientReport: true,
                    OR: [
                        {
                            AND: [
                                { branchId: { notIn: branchScope } },
                                {
                                    client: {
                                        branchId: { in: branchScope },
                                    },
                                },
                            ],
                        },
                        {
                            AND: [
                                {
                                    branch: {
                                        id: myBranchId,
                                        governorate: "BAGHDAD",
                                        parentBranchId: { equals: null },
                                    },
                                },
                                {
                                    client: {
                                        branchId: myBranchId,
                                    },
                                },
                            ],
                        },
                    ],
                    ...(createdAtFilter && { createdAt: createdAtFilter }),
                },
            }),
            // اجمالي المبالغ المستحقه عند الفرع الرئيسي
            db_1.prisma.order.aggregate({
                _sum: {
                    paidAmount: true,
                    forwardedBranchNet: true,
                    receivingBranchNet: true,
                },
                _count: { id: true },
                where: {
                    companyId: filters.companyId,
                    deleted: false,
                    confirmed: true,
                    status: { in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"] },
                    hasMainForwardedReport: false,
                    OR: [
                        {
                            AND: [
                                { branchId: { notIn: branchScope } },
                                {
                                    client: {
                                        branchId: { in: branchScope },
                                    },
                                },
                            ],
                        },
                        {
                            AND: [
                                {
                                    branch: {
                                        id: myBranchId,
                                        governorate: "BAGHDAD",
                                        parentBranchId: { equals: null },
                                    },
                                },
                                {
                                    client: {
                                        branchId: myBranchId,
                                    },
                                },
                            ],
                        },
                    ],
                    ...(createdAtFilter && { createdAt: createdAtFilter }),
                },
            }),
        ]);
    };
    /** Open loans (LOAN) and amounts received (CREDIT) of these clients, not counted by a report yet. */
    openClientLoansOf = async (clientIds, companyId) => {
        const ids = clientIds.filter((id) => id !== null);
        const open = ids.length
            ? await db_1.prisma.clientLoan.groupBy({
                by: ["clientId", "kind"],
                where: {
                    deleted: false,
                    transaction: { deleted: false },
                    reportId: null,
                    clientId: { in: ids },
                    ...(companyId && { companyId }),
                },
                _sum: { amount: true },
            })
            : [];
        const of = (clientId, kind) => clientId === null
            ? 0
            : (open.find((row) => row.clientId === clientId && row.kind === kind)
                ?._sum.amount ?? 0);
        return {
            of,
            loans: open
                .filter((row) => row.kind === "LOAN")
                .reduce((sum, row) => sum + (row._sum.amount ?? 0), 0),
            credits: open
                .filter((row) => row.kind === "CREDIT")
                .reduce((sum, row) => sum + (row._sum.amount ?? 0), 0),
        };
    };
    /** Count, collected, Al Barq fees (recorded or default) and net of the given forwarded orders. */
    async atAlbarqTotals(where) {
        const [withFee, withoutFee] = await Promise.all([
            db_1.prisma.order.aggregate({
                where: { AND: [where, { forwardedBranchNet: { gt: 0 } }] },
                _sum: { paidAmount: true, forwardedBranchNet: true },
                _count: { id: true },
            }),
            // No fee recorded: the default fee per governorate.
            db_1.prisma.order.groupBy({
                by: ["governorate"],
                where: { AND: [where, { forwardedBranchNet: { lte: 0 } }] },
                _sum: { paidAmount: true },
                _count: { id: true },
            }),
        ]);
        const paidAmount = (withFee._sum.paidAmount ?? 0) +
            withoutFee.reduce((sum, group) => sum + (group._sum.paidAmount ?? 0), 0);
        const fees = (withFee._sum.forwardedBranchNet ?? 0) +
            withoutFee.reduce((sum, group) => sum + group._count.id * albarqDefaultFee(group.governorate), 0);
        const count = withFee._count.id +
            withoutFee.reduce((sum, group) => sum + group._count.id, 0);
        // Orders on the default fee, so the dashboard can show the amounts with other default
        // fees (view only — orders are not changed): total = paidAmount − recordedFees
        // − baghdad × its fee − governorates × theirs.
        const defaultFeeCounts = { baghdad: 0, governorates: 0 };
        for (const group of withoutFee) {
            if (group.governorate === "BAGHDAD") {
                defaultFeeCounts.baghdad += group._count.id;
            }
            else {
                defaultFeeCounts.governorates += group._count.id;
            }
        }
        return {
            total: paidAmount - fees,
            count,
            paidAmount,
            fees,
            recordedFees: withFee._sum.forwardedBranchNet ?? 0,
            defaultFeeCounts,
        };
    }
    /** The where of المبلغ المستحق عند البرق for this user / branch view, or null for Al Barq itself. */
    async atAlbarqWhere(filters) {
        const senderCompanyId = filters.companyId ?? filters.loggedInUser?.companyID ?? undefined;
        if (!senderCompanyId || senderCompanyId === exports.ALBARQ_COMPANY_ID)
            return null;
        const { myBranchId, applyBranchScope } = await this.statisticsScope(filters);
        return atAlbarqOrdersWhere({
            senderCompanyId,
            // main-branch view: the whole company; a branch view: that branch's clients
            clientBranchId: applyBranchScope ? undefined : myBranchId,
        });
    }
    /** The orders behind المبلغ المستحق عند البرق, paginated, with the same totals as the box. */
    async getAtAlbarqOrders(filters) {
        const baseWhere = await this.atAlbarqWhere(filters);
        if (!baseWhere) {
            return {
                orders: [],
                totals: {
                    total: 0,
                    count: 0,
                    paidAmount: 0,
                    fees: 0,
                    recordedFees: 0,
                    defaultFeeCounts: { baghdad: 0, governorates: 0 },
                },
                page: 1,
                pagesCount: 1,
                defaultFees: exports.ALBARQ_DEFAULT_FEES,
            };
        }
        const search = filters.search?.trim();
        const where = search
            ? {
                AND: [
                    baseWhere,
                    {
                        OR: [
                            { receiptNumber: { contains: search } },
                            { id: { contains: search } },
                            { recipientName: { contains: search, mode: "insensitive" } },
                            { recipientPhones: { has: search } },
                            { client: { user: { name: { contains: search, mode: "insensitive" } } } },
                            { store: { name: { contains: search, mode: "insensitive" } } },
                        ],
                    },
                ],
            }
            : baseWhere;
        const [orders, totals] = await Promise.all([
            db_1.prisma.order.findMany({
                where,
                orderBy: [{ forwardedAt: "desc" }, { id: "desc" }],
                skip: (filters.page - 1) * filters.size,
                take: filters.size,
                select: {
                    id: true,
                    receiptNumber: true,
                    recipientName: true,
                    recipientPhones: true,
                    governorate: true,
                    status: true,
                    paidAmount: true,
                    forwardedBranchNet: true,
                    forwardedAt: true,
                    deliveriedAt: true,
                    location: { select: { name: true } },
                    store: { select: { name: true } },
                    client: { select: { user: { select: { name: true } } } },
                },
            }),
            this.atAlbarqTotals(where),
        ]);
        return {
            orders: orders.map((order) => {
                const fee = (0, exports.albarqFeeOf)(order);
                return {
                    id: order.id,
                    receiptNumber: order.receiptNumber,
                    recipientName: order.recipientName,
                    recipientPhones: order.recipientPhones,
                    governorate: order.governorate,
                    location: order.location?.name ?? null,
                    status: order.status,
                    clientName: order.client?.user?.name ?? null,
                    storeName: order.store?.name ?? null,
                    paidAmount: order.paidAmount,
                    fee,
                    defaultFee: !((order.forwardedBranchNet ?? 0) > 0),
                    net: order.paidAmount - fee,
                    forwardedAt: order.forwardedAt,
                    deliveredAt: order.deliveriedAt,
                };
            }),
            totals,
            page: filters.page,
            pagesCount: Math.max(1, Math.ceil(totals.count / filters.size)),
            defaultFees: exports.ALBARQ_DEFAULT_FEES,
        };
    }
    async getStatistics(filters) {
        let childBranchs = [];
        const { myBranchId, applyBranchScope } = await this.statisticsScope(filters);
        const branchs = await db_1.prisma.branch.findMany({
            where: {
                parentBranchId: myBranchId,
            },
            select: {
                id: true,
            },
        });
        childBranchs = branchs.map((b) => b.id);
        const branchScope = [myBranchId, ...childBranchs].filter((id) => id != null);
        let startDate = new Date();
        let endDate = new Date();
        if (filters.start_date) {
            startDate = new Date(filters.start_date);
            startDate.setHours(0, 0, 0, 0);
        }
        if (filters.end_date) {
            endDate = new Date(filters.end_date);
            endDate.setHours(23, 59, 59, 59);
        }
        // built once, reused — identical semantics to the inline versions
        const createdAtFilter = filters.start_date || filters.end_date
            ? {
                ...(filters.start_date && { gt: startDate }),
                ...(filters.end_date && { lte: endDate }),
            }
            : undefined;
        const branchTotalsDateSql = createdAtFilter
            ? client_1.Prisma.sql `
      AND o."createdAt" >= ${createdAtFilter.gt}
      AND o."createdAt" < ${createdAtFilter.lte}
    `
            : client_1.Prisma.empty;
        const [totalDepoist, totalWithdraw, receivedFromAgents, notReceived, forClientsGroups, paidToClients, insideBranchNet, receivedBranchNet, forwardedBranchNet, [forMainBranch, forMyBranch, allForMyBranch], atAlbarq,] = await Promise.all([
            db_1.prisma.transaction.aggregate({
                _sum: { paidAmount: true },
                where: {
                    AND: [
                        { companyId: filters.companyId },
                        { deleted: false },
                        { forWallets: false },
                        {
                            ...(applyBranchScope
                                ? {
                                    approvedforMain: true,
                                    OR: [
                                        { branchId: myBranchId, type: "DEPOSIT" },
                                        {
                                            type: "WITHDRAW",
                                            report: {
                                                type: "BRANCH",
                                                branchReport: {
                                                    type: "received",
                                                    forChildBranches: false,
                                                },
                                            },
                                        },
                                    ],
                                }
                                : {
                                    approved: true,
                                    type: "DEPOSIT",
                                    branchId: myBranchId,
                                }),
                        },
                    ],
                },
            }),
            db_1.prisma.transaction.aggregate({
                _sum: { paidAmount: true },
                where: {
                    AND: [
                        { companyId: filters.companyId },
                        { deleted: false },
                        { forWallets: false },
                        {
                            ...(applyBranchScope
                                ? {
                                    approvedforMain: true,
                                    OR: [
                                        { branchId: myBranchId, type: "WITHDRAW" },
                                        {
                                            type: "DEPOSIT",
                                            report: {
                                                type: "BRANCH",
                                                branchReport: {
                                                    type: "forwarded",
                                                    forChildBranches: false,
                                                },
                                            },
                                        },
                                    ],
                                }
                                : {
                                    approved: true,
                                    type: "WITHDRAW",
                                    branchId: myBranchId,
                                }),
                        },
                    ],
                },
            }),
            db_1.prisma.order.aggregate({
                _sum: { paidAmount: true, deliveryAgentNet: true },
                _count: { id: true },
                where: {
                    companyId: filters.companyId,
                    deleted: false,
                    confirmed: true,
                    branchId: myBranchId,
                    deliveryAgentId: filters.deliveryAgentId,
                    ...(createdAtFilter && { createdAt: createdAtFilter }),
                    deliveryAgentReport: {
                        report: { deleted: false, activeProfit: true },
                    },
                },
            }),
            db_1.prisma.order.aggregate({
                _sum: { paidAmount: true },
                _count: { id: true },
                where: notReceivedOrdersWhere({
                    companyId: filters.companyId,
                    myBranchId,
                    createdAt: createdAtFilter,
                }),
            }),
            // Per client (same orders and sums as one aggregate), so the box can show the amount
            // after the clients' open loans without a second request.
            db_1.prisma.order.groupBy({
                by: ["clientId"],
                _sum: { paidAmount: true, deliveryCost: true },
                _count: { id: true },
                where: forClientsOrdersWhere({
                    companyId: filters.loggedInUser?.companyID || undefined,
                    myBranchId,
                    clientId: filters.clientId,
                }),
            }),
            db_1.prisma.report.aggregate({
                _sum: {
                    clientNet: true,
                    baghdadOrdersCount: true,
                    governoratesOrdersCount: true,
                },
                where: {
                    deleted: false,
                    ...(createdAtFilter && { createdAt: createdAtFilter }),
                    clientReport: {
                        clientId: filters.clientId,
                        client: { branchId: myBranchId, companyId: filters.companyId },
                        secondaryType: "DELIVERED",
                        report: {
                            deleted: false,
                            activeProfit: true,
                            transaction: applyBranchScope
                                ? {
                                    deleted: false,
                                    approvedforMain: true,
                                }
                                : {
                                    deleted: false,
                                    approved: true,
                                },
                        },
                    },
                },
            }),
            applyBranchScope
                ? db_1.prisma.order.aggregate({
                    _sum: {
                        paidAmount: true,
                        forwardedBranchNet: true,
                        receivingBranchNet: true,
                        deliveryAgentNet: true,
                        insideBranchNet: true,
                    },
                    _count: { id: true },
                    where: {
                        companyId: filters.companyId,
                        deleted: false,
                        confirmed: true,
                        client: {
                            branchId: { not: myBranchId },
                        },
                        ...(createdAtFilter && { createdAt: createdAtFilter }),
                        AND: [
                            {
                                branchReport: {
                                    some: {
                                        type: "received",
                                        report: {
                                            deleted: false,
                                            activeProfit: true,
                                            transaction: { deleted: false, approvedforMain: true },
                                        },
                                    },
                                },
                            },
                            {
                                branchReport: {
                                    some: {
                                        type: "forwarded",
                                        report: {
                                            deleted: false,
                                            activeProfit: true,
                                            transaction: { deleted: false, approvedforMain: true },
                                        },
                                    },
                                },
                            },
                        ],
                    },
                })
                : db_1.prisma.order.aggregate({
                    _sum: {
                        paidAmount: true,
                        forwardedBranchNet: true,
                        receivingBranchNet: true,
                        deliveryAgentNet: true,
                        insideBranchNet: true,
                    },
                    _count: { id: true },
                    where: {
                        companyId: filters.companyId,
                        deleted: false,
                        confirmed: true,
                        branchId: myBranchId,
                        client: {
                            branchId: myBranchId,
                        },
                        ...(createdAtFilter && { createdAt: createdAtFilter }),
                        clientReport: {
                            some: {
                                clientId: filters.clientId,
                                secondaryType: "DELIVERED",
                                report: {
                                    deleted: false,
                                    activeProfit: true,
                                    transaction: {
                                        deleted: false,
                                        approved: true,
                                    },
                                },
                            },
                        },
                    },
                }),
            db_1.prisma.order.aggregate({
                _sum: { receivingBranchNet: true, deliveryAgentNet: true },
                _count: { id: true },
                where: {
                    companyId: filters.companyId,
                    deleted: false,
                    confirmed: true,
                    ...(createdAtFilter && { createdAt: createdAtFilter }),
                    branchReport: {
                        some: {
                            branchId: myBranchId,
                            type: "received",
                            report: {
                                deleted: false,
                                activeProfit: true,
                                transaction: {
                                    deleted: false,
                                    approvedforMain: true,
                                },
                            },
                        },
                    },
                },
            }),
            db_1.prisma.order.aggregate({
                _sum: {
                    forwardedBranchNet: true,
                    clientNet: true,
                    deliveryCost: true,
                    receivingBranchNet: true,
                    deliveryAgentNet: true,
                },
                _count: { id: true },
                where: {
                    companyId: filters.companyId,
                    deleted: false,
                    confirmed: true,
                    ...(createdAtFilter && { createdAt: createdAtFilter }),
                    ...(applyBranchScope
                        ? {
                            client: {
                                branchId: myBranchId,
                            },
                            branchReport: {
                                some: {
                                    type: "received",
                                    report: {
                                        deleted: false,
                                        activeProfit: true,
                                        transaction: {
                                            deleted: false,
                                            approvedforMain: true,
                                        },
                                    },
                                },
                            },
                        }
                        : {
                            branchReport: {
                                some: {
                                    branchId: myBranchId,
                                    type: "forwarded",
                                    report: {
                                        deleted: false,
                                        activeProfit: true,
                                        transaction: {
                                            deleted: false,
                                            approved: true,
                                        },
                                    },
                                },
                            },
                        }),
                },
            }),
            applyBranchScope
                ? this.mainBranchTotals({
                    companyId: filters.companyId,
                    myBranchId,
                    dateSql: branchTotalsDateSql,
                })
                : this.branchScopeTotals({
                    companyId: filters.companyId,
                    myBranchId,
                    branchScope,
                    createdAtFilter,
                }),
            this.atAlbarqWhere(filters).then((where) => where ? this.atAlbarqTotals(where) : null),
        ]);
        const forClients = {
            _sum: {
                paidAmount: forClientsGroups.reduce((sum, group) => sum + (group._sum.paidAmount ?? 0), 0),
                deliveryCost: forClientsGroups.reduce((sum, group) => sum + (group._sum.deliveryCost ?? 0), 0),
            },
            _count: {
                id: forClientsGroups.reduce((sum, group) => sum + group._count.id, 0),
            },
        };
        const clientLoans = await this.openClientLoansOf(forClientsGroups.map((group) => group.clientId), filters.loggedInUser?.companyID || undefined);
        return {
            totalDepoist: totalDepoist._sum.paidAmount,
            totalWithdraw: totalWithdraw._sum.paidAmount,
            forMainBranch: {
                total: (forMainBranch._sum.paidAmount ?? 0) -
                    (forMainBranch._sum.receivingBranchNet ?? 0),
                count: forMainBranch._count.id,
            },
            forMyBranch: {
                total: (forMyBranch._sum.paidAmount ?? 0) -
                    (forMyBranch._sum.forwardedBranchNet ?? 0),
                count: forMyBranch._count.id,
            },
            allForMyBranch: {
                total: (allForMyBranch._sum.paidAmount ?? 0) -
                    (allForMyBranch._sum.forwardedBranchNet ?? 0),
                count: allForMyBranch._count.id,
            },
            total: (totalDepoist._sum.paidAmount ?? 0) -
                (totalWithdraw._sum.paidAmount ?? 0),
            receivedFromAgents: {
                total: (receivedFromAgents._sum.paidAmount ?? 0) -
                    (receivedFromAgents._sum.deliveryAgentNet ?? 0),
                count: receivedFromAgents._count.id,
            },
            agentProfit: {
                total: receivedFromAgents._sum.deliveryAgentNet,
                count: receivedFromAgents._count.id,
            },
            notReceived: {
                total: notReceived._sum.paidAmount,
                count: notReceived._count.id,
            },
            forClients: {
                total: (forClients._sum.paidAmount ?? 0) -
                    (forClients._sum.deliveryCost ?? 0),
                count: forClients._count.id,
                // Open loans of these clients (deducted from their next delivered report) and amounts
                // received from them (added to it), as in the per-client list.
                loans: clientLoans.loans,
                credits: clientLoans.credits,
            },
            // المبلغ المستحق عند البرق: what Al Barq collected minus its delivery fees.
            // Al Barq fees: recorded per order, else the default (3000 Baghdad / 3500 governorates).
            atAlbarq: atAlbarq ?? {
                total: 0,
                count: 0,
                paidAmount: 0,
                fees: 0,
                recordedFees: 0,
                defaultFeeCounts: { baghdad: 0, governorates: 0 },
            },
            paidToClients: {
                total: paidToClients._sum.clientNet,
                count: (paidToClients._sum.baghdadOrdersCount ?? 0) +
                    (paidToClients._sum.governoratesOrdersCount ?? 0),
            },
            insideBranchNet: applyBranchScope
                ? {
                    total: (insideBranchNet._sum.forwardedBranchNet ?? 0) -
                        (insideBranchNet._sum.receivingBranchNet ?? 0),
                    count: insideBranchNet._count.id,
                }
                : {
                    total: insideBranchNet._sum.insideBranchNet,
                    count: insideBranchNet._count.id,
                },
            receivedBranchNet: {
                total: (receivedBranchNet._sum.receivingBranchNet ?? 0) -
                    (receivedBranchNet._sum.deliveryAgentNet ?? 0),
                count: receivedBranchNet._count.id,
            },
            forwardedBranchNet: applyBranchScope
                ? {
                    total: (forwardedBranchNet._sum.deliveryCost ?? 0) -
                        (forwardedBranchNet._sum.receivingBranchNet ?? 0),
                    count: forwardedBranchNet._count.id,
                }
                : {
                    total: (forwardedBranchNet._sum.deliveryCost ?? 0) -
                        (forwardedBranchNet._sum.forwardedBranchNet ?? 0),
                    count: forwardedBranchNet._count.id,
                },
        };
    }
    async getDailyStatistics(filters) {
        let applyBranchScope = filters.loggedInUser?.role === "COMPANY_MANAGER" ||
            filters.loggedInUser?.mainRepository;
        if (applyBranchScope &&
            !filters.loggedInUser?.showTreatury &&
            filters.loggedInUser?.companyID === 16) {
            throw new AppError_1.AppError("ليس مصرح لك الاطلاع علي الارباح", 401);
        }
        let myBranchId = filters.loggedInUser?.branchId;
        if (filters.loggedInUser?.role === "COMPANY_MANAGER") {
            const mainBranch = await db_1.prisma.repository.findFirst({
                where: {
                    companyId: filters.loggedInUser.companyID,
                    mainRepository: true,
                },
                select: {
                    branchId: true,
                },
            });
            myBranchId = mainBranch?.branchId;
        }
        if (filters.loggedInUser?.role === "COMPANY_MANAGER" &&
            filters.loggedInUser.mainRepository &&
            filters.targetBranch) {
            myBranchId = filters.targetBranch;
            applyBranchScope = false;
        }
        let startDate = new Date();
        let endDate = new Date();
        startDate.setHours(0, 0, 0, 0);
        endDate.setHours(23, 59, 59, 59);
        // built once, reused — identical semantics to the inline versions
        const createdAtFilter = {
            gt: startDate,
            lte: endDate,
        };
        const [totalDepoist, totalWithdraw, receivedFromAgents, paidToClients, insideBranchNet, receivedBranchNet, forwardedBranchNet,] = await Promise.all([
            db_1.prisma.transaction.aggregate({
                _sum: { paidAmount: true },
                where: {
                    AND: [
                        { companyId: filters.companyId },
                        { deleted: false },
                        { forWallets: false },
                        {
                            ...(applyBranchScope
                                ? {
                                    approvedforMain: false,
                                    OR: [
                                        { branchId: myBranchId, type: "DEPOSIT" },
                                        {
                                            type: "WITHDRAW",
                                            report: {
                                                type: "BRANCH",
                                                branchReport: {
                                                    type: "received",
                                                    forChildBranches: false,
                                                },
                                            },
                                        },
                                    ],
                                }
                                : {
                                    approved: false,
                                    type: "DEPOSIT",
                                    branchId: myBranchId,
                                }),
                        },
                    ],
                },
            }),
            db_1.prisma.transaction.aggregate({
                _sum: { paidAmount: true },
                where: {
                    AND: [
                        { companyId: filters.companyId },
                        { deleted: false },
                        { forWallets: false },
                        {
                            ...(applyBranchScope
                                ? {
                                    approvedforMain: false,
                                    OR: [
                                        { branchId: myBranchId, type: "WITHDRAW" },
                                        {
                                            type: "DEPOSIT",
                                            report: {
                                                type: "BRANCH",
                                                branchReport: {
                                                    type: "forwarded",
                                                    forChildBranches: false,
                                                },
                                            },
                                        },
                                    ],
                                }
                                : {
                                    approved: false,
                                    type: "WITHDRAW",
                                    branchId: myBranchId,
                                }),
                        },
                    ],
                },
            }),
            db_1.prisma.report.aggregate({
                _sum: {
                    paidAmount: true,
                    deliveryAgentNet: true,
                    baghdadOrdersCount: true,
                    governoratesOrdersCount: true,
                },
                where: {
                    companyId: filters.companyId,
                    deleted: false,
                    activeProfit: true,
                    createdAt: createdAtFilter,
                    deliveryAgentReport: {
                        deliveryAgent: {
                            branchId: myBranchId,
                        },
                    },
                    transaction: applyBranchScope
                        ? {
                            deleted: false,
                            approvedforMain: false,
                        }
                        : {
                            deleted: false,
                            approved: false,
                        },
                },
            }),
            db_1.prisma.report.aggregate({
                _sum: {
                    clientNet: true,
                    baghdadOrdersCount: true,
                    governoratesOrdersCount: true,
                },
                where: {
                    companyId: filters.companyId,
                    deleted: false,
                    createdAt: createdAtFilter,
                    activeProfit: true,
                    clientReport: {
                        clientId: filters.clientId,
                        client: { branchId: myBranchId },
                        secondaryType: "DELIVERED",
                        report: { deleted: false, activeProfit: true },
                    },
                    transaction: applyBranchScope
                        ? {
                            deleted: false,
                            approvedforMain: false,
                        }
                        : {
                            deleted: false,
                            approved: false,
                        },
                },
            }),
            applyBranchScope
                ? db_1.prisma.order.aggregate({
                    _sum: {
                        paidAmount: true,
                        forwardedBranchNet: true,
                        receivingBranchNet: true,
                        deliveryAgentNet: true,
                        insideBranchNet: true,
                    },
                    _count: { id: true },
                    where: {
                        companyId: filters.companyId,
                        deleted: false,
                        confirmed: true,
                        client: {
                            branchId: { not: myBranchId },
                        },
                        AND: [
                            {
                                branchReport: {
                                    some: {
                                        type: "received",
                                        report: {
                                            deleted: false,
                                            activeProfit: true,
                                            transaction: { deleted: false, approvedforMain: false },
                                        },
                                    },
                                },
                            },
                            {
                                branchReport: {
                                    some: {
                                        type: "forwarded",
                                        report: {
                                            deleted: false,
                                            activeProfit: true,
                                            transaction: { deleted: false, approvedforMain: false },
                                        },
                                    },
                                },
                            },
                        ],
                    },
                })
                : db_1.prisma.order.aggregate({
                    _sum: {
                        paidAmount: true,
                        forwardedBranchNet: true,
                        receivingBranchNet: true,
                        deliveryAgentNet: true,
                        insideBranchNet: true,
                    },
                    _count: { id: true },
                    where: {
                        companyId: filters.companyId,
                        deleted: false,
                        confirmed: true,
                        branchId: myBranchId,
                        client: {
                            branchId: myBranchId,
                        },
                        clientReport: {
                            some: {
                                clientId: filters.clientId,
                                secondaryType: "DELIVERED",
                                report: {
                                    deleted: false,
                                    activeProfit: true,
                                    transaction: {
                                        deleted: false,
                                        approved: false,
                                    },
                                },
                            },
                        },
                    },
                }),
            db_1.prisma.order.aggregate({
                _sum: { receivingBranchNet: true, deliveryAgentNet: true },
                _count: { id: true },
                where: {
                    companyId: filters.companyId,
                    deleted: false,
                    confirmed: true,
                    branchReport: {
                        some: {
                            branchId: myBranchId,
                            type: "received",
                            report: {
                                deleted: false,
                                activeProfit: true,
                                transaction: {
                                    deleted: false,
                                    approvedforMain: false,
                                },
                            },
                        },
                    },
                },
            }),
            db_1.prisma.order.aggregate({
                _sum: {
                    forwardedBranchNet: true,
                    clientNet: true,
                    deliveryCost: true,
                    receivingBranchNet: true,
                    deliveryAgentNet: true,
                },
                _count: { id: true },
                where: {
                    companyId: filters.companyId,
                    deleted: false,
                    confirmed: true,
                    ...(applyBranchScope
                        ? {
                            client: {
                                branchId: myBranchId,
                            },
                            branchReport: {
                                some: {
                                    type: "received",
                                    report: {
                                        deleted: false,
                                        activeProfit: true,
                                        transaction: {
                                            deleted: false,
                                            approvedforMain: false,
                                        },
                                    },
                                },
                            },
                        }
                        : {
                            branchReport: {
                                some: {
                                    branchId: myBranchId,
                                    type: "forwarded",
                                    report: {
                                        deleted: false,
                                        activeProfit: true,
                                        transaction: {
                                            deleted: false,
                                            approved: false,
                                        },
                                    },
                                },
                            },
                        }),
                },
            }),
        ]);
        return {
            totalDepoist: totalDepoist._sum.paidAmount,
            totalWithdraw: totalWithdraw._sum.paidAmount,
            total: (totalDepoist._sum.paidAmount ?? 0) -
                (totalWithdraw._sum.paidAmount ?? 0),
            receivedFromAgents: {
                total: (receivedFromAgents._sum.paidAmount ?? 0) -
                    (receivedFromAgents._sum.deliveryAgentNet ?? 0),
                count: (receivedFromAgents._sum.baghdadOrdersCount ?? 0) +
                    (receivedFromAgents._sum.governoratesOrdersCount ?? 0),
            },
            agentProfit: {
                total: receivedFromAgents._sum.deliveryAgentNet,
                count: (receivedFromAgents._sum.baghdadOrdersCount ?? 0) +
                    (receivedFromAgents._sum.governoratesOrdersCount ?? 0),
            },
            notReceived: {
                total: 0,
                count: 0,
            },
            forClients: {
                total: 0,
                count: 0,
            },
            paidToClients: {
                total: paidToClients._sum.clientNet,
                count: (paidToClients._sum.baghdadOrdersCount ?? 0) +
                    (paidToClients._sum.governoratesOrdersCount ?? 0),
            },
            insideBranchNet: applyBranchScope
                ? {
                    total: (insideBranchNet._sum.forwardedBranchNet ?? 0) -
                        (insideBranchNet._sum.receivingBranchNet ?? 0),
                    count: insideBranchNet._count.id,
                }
                : {
                    total: insideBranchNet._sum.insideBranchNet,
                    count: insideBranchNet._count.id,
                },
            receivedBranchNet: {
                total: (receivedBranchNet._sum.receivingBranchNet ?? 0) -
                    (receivedBranchNet._sum.deliveryAgentNet ?? 0),
                count: receivedBranchNet._count.id,
            },
            forwardedBranchNet: applyBranchScope
                ? {
                    total: (forwardedBranchNet._sum.deliveryCost ?? 0) -
                        (forwardedBranchNet._sum.receivingBranchNet ?? 0),
                    count: forwardedBranchNet._count.id,
                }
                : {
                    total: (forwardedBranchNet._sum.deliveryCost ?? 0) -
                        (forwardedBranchNet._sum.forwardedBranchNet ?? 0),
                    count: forwardedBranchNet._count.id,
                },
        };
    }
    async getDailyProfit(filters) {
        let applyBranchScope = filters.loggedInUser?.role === "COMPANY_MANAGER" ||
            filters.loggedInUser?.mainRepository;
        let myBranchId = filters.loggedInUser?.branchId;
        if (applyBranchScope &&
            !filters.loggedInUser?.showTreatury &&
            filters.loggedInUser?.companyID === 16) {
            throw new AppError_1.AppError("ليس مصرح لك الاطلاع علي الارباح", 401);
        }
        if (filters.loggedInUser?.role === "COMPANY_MANAGER") {
            const mainBranch = await db_1.prisma.repository.findFirst({
                where: {
                    companyId: filters.loggedInUser.companyID,
                    mainRepository: true,
                },
                select: {
                    branchId: true,
                },
            });
            myBranchId = mainBranch?.branchId;
        }
        if (filters.loggedInUser?.role === "COMPANY_MANAGER" &&
            filters.loggedInUser.mainRepository &&
            filters.targetBranch) {
            myBranchId = filters.targetBranch;
            applyBranchScope = false;
        }
        let startDate = new Date();
        let endDate = new Date();
        startDate.setHours(0, 0, 0, 0);
        endDate.setHours(23, 59, 59, 59);
        const baseParams = {
            companyId: filters.companyId,
            myBranchId: myBranchId,
            applyBranchScope: applyBranchScope,
        };
        const [today] = await Promise.all([
            this.computeProfit({
                ...baseParams,
                dateFilter: { gte: startDate, lt: endDate },
            }),
        ]);
        return { today };
    }
    getTransaction = async ({ transactionID }) => {
        return db_1.prisma.transaction.findUnique({
            where: { id: transactionID },
            select: transactionSelect,
        });
    };
    approveAllBranchTransactions = async ({ branchID, companyID, loggedInUser, }) => {
        const applyBranchScope = loggedInUser?.role === "COMPANY_MANAGER" || loggedInUser?.mainRepository;
        if (applyBranchScope) {
            const result = await db_1.prisma.transaction.updateMany({
                where: {
                    companyId: companyID,
                    approvedforMain: false,
                    deleted: false,
                    forWallets: false,
                },
                data: { approvedforMain: true },
            });
            return { approvedCount: result.count };
        }
        const result = await db_1.prisma.transaction.updateMany({
            where: {
                branchId: branchID,
                companyId: companyID,
                approved: false,
                deleted: false,
                forWallets: false,
            },
            data: { approved: true },
        });
        return { approvedCount: result.count };
    };
    updateTransaction = async ({ transactionID, data, }) => {
        await assertNotWalletEntry(transactionID);
        const { employeeID, reportID, branchID, ...rest } = data;
        // A client loan's amount lives on the loan too; changing it here would split them.
        const loan = (await db_1.prisma.clientLoan.findUnique({
            where: { transactionId: transactionID },
            select: { amount: true },
        })) ??
            // Same for a payout to / receipt from a branch made through the treasury.
            (await db_1.prisma.branchLoan.findUnique({
                where: { transactionId: transactionID },
                select: { amount: true },
            })) ??
            // And for a loan to / receipt from a partner company made through the treasury.
            (await db_1.prisma.companyLoan.findUnique({
                where: { transactionId: transactionID },
                select: { amount: true },
            }));
        if (loan &&
            ((data.paidAmount !== undefined && data.paidAmount !== loan.amount) ||
                data.type !== undefined)) {
            throw new AppError_1.AppError("هذه العملية سلفة عميل أو صرف/استلام مع فرع أو شركة ولا يمكن تعديل مبلغها أو نوعها، احذفها وأضف عملية جديدة", 400);
        }
        return db_1.prisma.transaction.update({
            where: { id: transactionID },
            data: {
                ...rest,
                ...(employeeID && { employee: { connect: { id: employeeID } } }),
                ...(reportID && { report: { connect: { id: reportID } } }),
                ...(branchID && { branch: { connect: { id: branchID } } }),
            },
            select: transactionSelect,
        });
    };
    approveTransaction = async ({ transactionID }) => {
        await assertNotWalletEntry(transactionID);
        return db_1.prisma.transaction.update({
            where: { id: transactionID },
            data: { approved: true },
            select: transactionSelect,
        });
    };
    deleteTransaction = async ({ transactionID, deletedByID, }) => {
        await assertNotWalletEntry(transactionID);
        // Deleting an open loan's transaction deletes the loan; a deducted one must stay.
        const loan = await db_1.prisma.clientLoan.findUnique({
            where: { transactionId: transactionID },
            select: { id: true, reportId: true, deleted: true },
        });
        if (loan?.reportId) {
            throw new AppError_1.AppError(`لا يمكن حذف سلفة خُصمت من كشف رقم ${loan.reportId}، احذف الكشف أولاً`, 400);
        }
        // Same for a payout to / receipt from a branch made through the treasury.
        const branchEntry = await db_1.prisma.branchLoan.findUnique({
            where: { transactionId: transactionID },
            select: { id: true, reportId: true, deleted: true },
        });
        if (branchEntry?.reportId) {
            throw new AppError_1.AppError(`لا يمكن حذف مبلغ خُصم من كشف الفرع رقم ${branchEntry.reportId}، احذف الكشف أولاً`, 400);
        }
        // Same for a loan to / receipt from a partner company made through the treasury.
        const companyEntry = await db_1.prisma.companyLoan.findUnique({
            where: { transactionId: transactionID },
            select: { id: true, reportId: true, deleted: true },
        });
        if (companyEntry?.reportId) {
            throw new AppError_1.AppError(`لا يمكن حذف مبلغ حُسب في كشف الشركة رقم ${companyEntry.reportId}، احذف الكشف أولاً`, 400);
        }
        if (companyEntry && !companyEntry.deleted) {
            return db_1.prisma.$transaction(async (tx) => {
                await tx.companyLoan.update({
                    where: { id: companyEntry.id },
                    data: {
                        deleted: true,
                        deletedAt: new Date(),
                        deletedById: deletedByID ?? null,
                    },
                });
                return tx.transaction.update({
                    where: { id: transactionID },
                    data: { deleted: true },
                    select: { id: true },
                });
            });
        }
        if (branchEntry && !branchEntry.deleted) {
            return db_1.prisma.$transaction(async (tx) => {
                await tx.branchLoan.update({
                    where: { id: branchEntry.id },
                    data: {
                        deleted: true,
                        deletedAt: new Date(),
                        deletedById: deletedByID ?? null,
                    },
                });
                return tx.transaction.update({
                    where: { id: transactionID },
                    data: { deleted: true },
                    select: { id: true },
                });
            });
        }
        if (loan && !loan.deleted) {
            return db_1.prisma.$transaction(async (tx) => {
                await tx.clientLoan.update({
                    where: { id: loan.id },
                    data: {
                        deleted: true,
                        deletedAt: new Date(),
                        deletedById: deletedByID ?? null,
                    },
                });
                return tx.transaction.update({
                    where: { id: transactionID },
                    data: { deleted: true },
                    select: { id: true },
                });
            });
        }
        return db_1.prisma.transaction.update({
            where: { id: transactionID },
            data: { deleted: true },
            select: { id: true },
        });
    };
    approveAllPendingTransactions = async () => {
        const result = await db_1.prisma.transaction.updateMany({
            where: {
                approved: false,
                deleted: false,
                forWallets: false,
            },
            data: { approved: true },
        });
        await db_1.prisma.transaction.updateMany({
            where: {
                approvedforMain: false,
                deleted: false,
                forWallets: false,
            },
            data: { approvedforMain: true },
        });
        return { approvedCount: result.count };
    };
}
exports.TransactionsRepository = TransactionsRepository;
//# sourceMappingURL=transaction.repository.js.map