"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.previewClientsBulk = void 0;
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const branchCostResolver_1 = require("../clientDeliveryCost/branchCostResolver");
const clientLoans_repository_1 = require("../clientLoans/clientLoans.repository");
const orders_repository_1 = require("../orders/orders.repository");
/**
 * «سحب لجميع العملاء»: the stores of the branch's clients that have orders ready for a client
 * report, one report per store. Delivery costs are not entered: a report created without them
 * takes the costs set on the clients / stores pages, resolved here the same way
 * (updateOrdersCosts2): the store's or client's branch costs when active profit is on,
 * otherwise the client's cost for the order's governorate. Stores where that gives 0 for some
 * orders are listed apart, to be skipped or to cancel.
 */
const ordersRepository = new orders_repository_1.OrdersRepository();
const previewClientsBulk = async (user, filters) => {
    if (!user.companyID)
        throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
    // Always the clients of the user's own branch.
    const branchId = user.branchId;
    if (!branchId) {
        throw new AppError_1.AppError("حسابك غير مرتبط بفرع لسحب كشوفات عملائه", 400);
    }
    const branch = await db_1.prisma.branch.findFirst({
        where: { id: branchId, companyId: user.companyID },
        select: { id: true, name: true },
    });
    if (!branch)
        throw new AppError_1.AppError("الفرع غير موجود", 404);
    // The same orders each store's report would take (same filters, without the store), for
    // the clients of this branch.
    const listFilters = {
        ...filters,
        storeID: undefined,
        clientID: undefined,
        branchID: undefined,
        page: 1,
        size: 1,
        minified: false,
    };
    const result = await ordersRepository.getAllOrdersPaginated({
        filters: listFilters,
        loggedInUser: user,
        additionalWhere: { client: { branchId: branch.id } },
    });
    const where = "where" in result ? result.where : undefined;
    if (!where)
        throw new AppError_1.AppError("تعذر حساب طلبات العملاء", 500);
    const groups = await db_1.prisma.order.groupBy({
        by: ["storeId", "governorate", "branchId"],
        where,
        _count: { id: true },
        _sum: { totalCost: true, paidAmount: true, deliveryCost: true },
    });
    if (groups.length === 0)
        return { branch, stores: [] };
    const storeIds = [...new Set(groups.map((group) => group.storeId))];
    const orderBranchIds = [
        ...new Set(groups
            .map((group) => group.branchId)
            .filter((id) => id != null)),
    ];
    const [stores, orderBranches] = await Promise.all([
        db_1.prisma.store.findMany({
            where: { id: { in: storeIds } },
            select: {
                id: true,
                name: true,
                activeProfit: true,
                branchCosts: { select: branchCostResolver_1.branchCostValuesSelect },
                client: {
                    select: {
                        id: true,
                        activeProfit: true,
                        governoratesDeliveryCosts: true,
                        branchCosts: { select: branchCostResolver_1.branchCostValuesSelect },
                        user: { select: { name: true, phone: true } },
                    },
                },
            },
        }),
        db_1.prisma.branch.findMany({
            where: { id: { in: orderBranchIds } },
            select: { id: true, isChild: true, parentBranchId: true },
        }),
    ]);
    const clientIds = [...new Set(stores.map((store) => store.client.id))];
    const loans = await db_1.prisma.clientLoan.groupBy({
        by: ["clientId", "kind"],
        where: { ...clientLoans_repository_1.activeLoan, clientId: { in: clientIds }, reportId: null },
        _sum: { amount: true },
    });
    const openLoans = (clientId, kind) => loans.find((row) => row.clientId === clientId && row.kind === kind)?._sum
        .amount ?? 0;
    // Branch whose costs apply to an order (a child branch uses its parent's).
    const costBranchId = (orderBranchId) => {
        const orderBranch = orderBranches.find((row) => row.id === orderBranchId);
        if (!orderBranch)
            return orderBranchId;
        return orderBranch.isChild ? orderBranch.parentBranchId : orderBranch.id;
    };
    return {
        branch,
        stores: stores
            .map((store) => {
            let ordersCount = 0;
            let totalCost = 0;
            let paidAmount = 0;
            let deliveryCost = 0;
            let zeroCostOrders = 0;
            const zeroCostGovernorates = new Set();
            for (const group of groups.filter((row) => row.storeId === store.id)) {
                const count = group._count.id;
                ordersCount += count;
                totalCost += group._sum.totalCost ?? 0;
                paidAmount += group._sum.paidAmount ?? 0;
                const { activeProfit, cost } = (0, branchCostResolver_1.resolveBranchCost)({
                    store,
                    client: store.client,
                    branchId: costBranchId(group.branchId),
                });
                let groupCost;
                if (activeProfit && cost) {
                    groupCost = (0, branchCostResolver_1.totalBranchCost)(cost) * count;
                }
                else if (Array.isArray(store.client.governoratesDeliveryCosts)) {
                    const costs = store.client
                        .governoratesDeliveryCosts;
                    const perOrder = Number(costs.find((row) => row?.governorate === group.governorate)
                        ?.cost) || 0;
                    groupCost = perOrder * count;
                }
                else {
                    // No governorate costs on the client: the orders keep their own delivery cost.
                    groupCost = group._sum.deliveryCost ?? 0;
                }
                deliveryCost += groupCost;
                if (groupCost <= 0) {
                    zeroCostOrders += count;
                    zeroCostGovernorates.add(group.governorate);
                }
            }
            return {
                storeId: store.id,
                storeName: store.name,
                clientId: store.client.id,
                clientName: store.client.user.name,
                clientPhone: store.client.user.phone,
                ordersCount,
                totalCost,
                paidAmount,
                /** Expected, from the clients / stores pages. */
                deliveryCost,
                clientNet: paidAmount - deliveryCost,
                /** Orders whose delivery cost would be 0. */
                zeroCostOrders,
                zeroCostGovernorates: [...zeroCostGovernorates],
                /** The client's open loans / credits, settled by its next delivered report. */
                openLoans: openLoans(store.client.id, "LOAN"),
                openCredits: openLoans(store.client.id, "CREDIT"),
            };
        })
            .filter((store) => store.ordersCount > 0)
            .sort((a, b) => a.clientName.localeCompare(b.clientName, "ar") ||
            a.storeName.localeCompare(b.storeName, "ar")),
    };
};
exports.previewClientsBulk = previewClientsBulk;
//# sourceMappingURL=clientsBulk.js.map