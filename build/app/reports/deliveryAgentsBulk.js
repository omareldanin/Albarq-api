"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.previewDeliveryAgentsBulk = void 0;
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const orders_repository_1 = require("../orders/orders.repository");
/**
 * «سحب لجميع المناديب»: the delivery agents of a branch that have orders ready for a delivery
 * agent report, with what the report would take. The page then creates one report per agent
 * through the regular report endpoint, using each agent's delivery cost from the employees page
 * (agents whose cost is 0 are listed apart, to be skipped or to cancel).
 */
const ordersRepository = new orders_repository_1.OrdersRepository();
/** The user's own branch; a company manager or main-branch employee may pick another one. */
const agentsBranchId = (user, filters) => {
    const canChoose = user.role === "COMPANY_MANAGER" || user.mainRepository;
    const branchId = canChoose
        ? (filters.branchID ?? user.branchId)
        : user.branchId;
    if (!branchId) {
        throw new AppError_1.AppError("اختر الفرع لسحب كشوفات جميع المناديب", 400);
    }
    return branchId;
};
const previewDeliveryAgentsBulk = async (user, filters) => {
    if (!user.companyID)
        throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
    const branchId = agentsBranchId(user, filters);
    const [branch, agents] = await Promise.all([
        db_1.prisma.branch.findFirst({
            where: { id: branchId, companyId: user.companyID },
            select: { id: true, name: true },
        }),
        db_1.prisma.employee.findMany({
            where: {
                role: "DELIVERY_AGENT",
                deleted: false,
                companyId: user.companyID,
                branchId,
            },
            select: {
                id: true,
                deliveryCost: true,
                user: { select: { name: true, phone: true } },
            },
        }),
    ]);
    if (!branch)
        throw new AppError_1.AppError("الفرع غير موجود", 404);
    if (agents.length === 0)
        return { branch, agents: [] };
    // The same orders the delivery agent report would take (same filters, any agent of the
    // branch), counted per agent.
    const listFilters = {
        ...filters,
        deliveryAgentID: undefined,
        page: 1,
        size: 1,
        minified: false,
    };
    const result = await ordersRepository.getAllOrdersPaginated({
        filters: listFilters,
        loggedInUser: user,
        additionalWhere: { deliveryAgentId: { in: agents.map((agent) => agent.id) } },
    });
    const where = "where" in result ? result.where : undefined;
    if (!where)
        throw new AppError_1.AppError("تعذر حساب طلبات المناديب", 500);
    const groups = await db_1.prisma.order.groupBy({
        by: ["deliveryAgentId"],
        where,
        _count: { id: true },
        _sum: { totalCost: true, paidAmount: true },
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
exports.previewDeliveryAgentsBulk = previewDeliveryAgentsBulk;
//# sourceMappingURL=deliveryAgentsBulk.js.map