import type {Governorate, Prisma} from "@prisma/client";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import type {loggedInUserType} from "../../types/user";
import {
  branchCostValuesSelect,
  resolveBranchCost,
  totalBranchCost,
} from "../clientDeliveryCost/branchCostResolver";
import {activeLoan} from "../clientLoans/clientLoans.repository";
import type {OrdersFiltersType} from "../orders/orders.dto";
import {OrdersRepository} from "../orders/orders.repository";
import type {ReportCreateOrdersFiltersType} from "./reports.dto";

/**
 * «سحب لجميع العملاء»: the stores of the branch's clients that have orders ready for a client
 * report, one report per store. Delivery costs are not entered: a report created without them
 * takes the costs set on the clients / stores pages, resolved here the same way
 * (updateOrdersCosts2): the store's or client's branch costs when active profit is on,
 * otherwise the client's cost for the order's governorate. Stores where that gives 0 for some
 * orders are listed apart, to be skipped or to cancel.
 */

const ordersRepository = new OrdersRepository();

type GovernorateCost = {governorate: Governorate; cost: number};

export const previewClientsBulk = async (
  user: loggedInUserType,
  filters: ReportCreateOrdersFiltersType,
) => {
  if (!user.companyID) throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
  // Always the clients of the user's own branch.
  const branchId = user.branchId;
  if (!branchId) {
    throw new AppError("حسابك غير مرتبط بفرع لسحب كشوفات عملائه", 400);
  }
  const branch = await prisma.branch.findFirst({
    where: {id: branchId, companyId: user.companyID},
    select: {id: true, name: true},
  });
  if (!branch) throw new AppError("الفرع غير موجود", 404);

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
  } as unknown as OrdersFiltersType;
  const result = await ordersRepository.getAllOrdersPaginated({
    filters: listFilters,
    loggedInUser: user,
    additionalWhere: {client: {branchId: branch.id}},
  });
  const where = "where" in result ? (result.where as Prisma.OrderWhereInput) : undefined;
  if (!where) throw new AppError("تعذر حساب طلبات العملاء", 500);

  const groups = await prisma.order.groupBy({
    by: ["storeId", "governorate", "branchId"],
    where,
    _count: {id: true},
    _sum: {totalCost: true, paidAmount: true, deliveryCost: true},
  });
  if (groups.length === 0) return {branch, stores: []};

  const storeIds = [...new Set(groups.map((group) => group.storeId))];
  const orderBranchIds = [
    ...new Set(
      groups
        .map((group) => group.branchId)
        .filter((id): id is number => id != null),
    ),
  ];
  const [stores, orderBranches] = await Promise.all([
    prisma.store.findMany({
      where: {id: {in: storeIds}},
      select: {
        id: true,
        name: true,
        activeProfit: true,
        branchCosts: {select: branchCostValuesSelect},
        client: {
          select: {
            id: true,
            activeProfit: true,
            governoratesDeliveryCosts: true,
            branchCosts: {select: branchCostValuesSelect},
            user: {select: {name: true, phone: true}},
          },
        },
      },
    }),
    prisma.branch.findMany({
      where: {id: {in: orderBranchIds}},
      select: {id: true, isChild: true, parentBranchId: true},
    }),
  ]);

  const clientIds = [...new Set(stores.map((store) => store.client.id))];
  const loans = await prisma.clientLoan.groupBy({
    by: ["clientId", "kind"],
    where: {...activeLoan, clientId: {in: clientIds}, reportId: null},
    _sum: {amount: true},
  });
  const openLoans = (clientId: number, kind: "LOAN" | "CREDIT") =>
    loans.find((row) => row.clientId === clientId && row.kind === kind)?._sum
      .amount ?? 0;

  // Branch whose costs apply to an order (a child branch uses its parent's).
  const costBranchId = (orderBranchId: number | null) => {
    const orderBranch = orderBranches.find((row) => row.id === orderBranchId);
    if (!orderBranch) return orderBranchId;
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
        const zeroCostGovernorates = new Set<Governorate>();

        for (const group of groups.filter((row) => row.storeId === store.id)) {
          const count = group._count.id;
          ordersCount += count;
          totalCost += group._sum.totalCost ?? 0;
          paidAmount += group._sum.paidAmount ?? 0;

          const {activeProfit, cost} = resolveBranchCost({
            store,
            client: store.client,
            branchId: costBranchId(group.branchId),
          });
          let groupCost: number;
          if (activeProfit && cost) {
            groupCost = totalBranchCost(cost) * count;
          } else if (Array.isArray(store.client.governoratesDeliveryCosts)) {
            const costs = store.client
              .governoratesDeliveryCosts as unknown as GovernorateCost[];
            const perOrder =
              Number(
                costs.find((row) => row?.governorate === group.governorate)
                  ?.cost,
              ) || 0;
            groupCost = perOrder * count;
          } else {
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
      .sort(
        (a, b) =>
          a.clientName.localeCompare(b.clientName, "ar") ||
          a.storeName.localeCompare(b.storeName, "ar"),
      ),
  };
};
