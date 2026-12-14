import type {Prisma} from "@prisma/client";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import type {loggedInUserType} from "../../types/user";
import type {OrdersFiltersType} from "../orders/orders.dto";
import {OrdersRepository} from "../orders/orders.repository";
import type {ReportCreateOrdersFiltersType} from "./reports.dto";

/**
 * «سحب لجميع المناديب»: the delivery agents of a branch that have orders ready for a delivery
 * agent report, with what the report would take. The page then creates one report per agent
 * through the regular report endpoint, using each agent's delivery cost from the employees page
 * (agents whose cost is 0 are listed apart, to be skipped or to cancel).
 */

const ordersRepository = new OrdersRepository();

/** The user's own branch; a company manager or main-branch employee may pick another one. */
const agentsBranchId = (
  user: loggedInUserType,
  filters: ReportCreateOrdersFiltersType,
) => {
  const canChoose = user.role === "COMPANY_MANAGER" || user.mainRepository;
  const branchId = canChoose
    ? (filters.branchID ?? user.branchId)
    : user.branchId;
  if (!branchId) {
    throw new AppError("اختر الفرع لسحب كشوفات جميع المناديب", 400);
  }
  return branchId;
};

export const previewDeliveryAgentsBulk = async (
  user: loggedInUserType,
  filters: ReportCreateOrdersFiltersType,
) => {
  if (!user.companyID) throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
  const branchId = agentsBranchId(user, filters);
  const [branch, agents] = await Promise.all([
    prisma.branch.findFirst({
      where: {id: branchId, companyId: user.companyID},
      select: {id: true, name: true},
    }),
    prisma.employee.findMany({
      where: {
        role: "DELIVERY_AGENT",
        deleted: false,
        companyId: user.companyID,
        branchId,
      },
      select: {
        id: true,
        deliveryCost: true,
        user: {select: {name: true, phone: true}},
      },
    }),
  ]);
  if (!branch) throw new AppError("الفرع غير موجود", 404);
  if (agents.length === 0) return {branch, agents: []};

  // The same orders the delivery agent report would take (same filters, any agent of the
  // branch), counted per agent.
  const listFilters = {
    ...filters,
    deliveryAgentID: undefined,
    page: 1,
    size: 1,
    minified: false,
  } as unknown as OrdersFiltersType;
  const result = await ordersRepository.getAllOrdersPaginated({
    filters: listFilters,
    loggedInUser: user,
    additionalWhere: {deliveryAgentId: {in: agents.map((agent) => agent.id)}},
  });
  const where = "where" in result ? (result.where as Prisma.OrderWhereInput) : undefined;
  if (!where) throw new AppError("تعذر حساب طلبات المناديب", 500);

  const groups = await prisma.order.groupBy({
    by: ["deliveryAgentId"],
    where,
    _count: {id: true},
    _sum: {totalCost: true, paidAmount: true},
  });

  return {
    branch,
    agents: agents
      .map((agent) => {
        const group = groups.find((row) => row.deliveryAgentId === agent.id);
        return {
          id: agent.id,
          name: agent.user.name,
          phone: agent.user.phone,
          /** Per order, from the employees page. */
          deliveryCost: agent.deliveryCost,
          ordersCount: group?._count.id ?? 0,
          totalCost: group?._sum.totalCost ?? 0,
          paidAmount: group?._sum.paidAmount ?? 0,
        };
      })
      .filter((agent) => agent.ordersCount > 0)
      .sort((a, b) => b.ordersCount - a.ordersCount),
  };
};
