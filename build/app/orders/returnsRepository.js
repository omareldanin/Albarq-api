"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.returnsOrdersQuerySchema = exports.returnsGroupStatusSchema = exports.returnsStatusSchema = void 0;
exports.getReturnsContext = getReturnsContext;
exports.getReturnsRepositoryStatistics = getReturnsRepositoryStatistics;
exports.getReturnsGroups = getReturnsGroups;
exports.getReturnsOrders = getReturnsOrders;
const zod_1 = require("zod");
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const orders_responses_1 = require("./orders.responses");
/**
 * Returns-warehouse employee («موظف مخزن الراجع») home lists:
 * - IN_REPOSITORY: returned orders in the employee's warehouse
 * - SENT: sent from it to another returns warehouse, not received there yet
 *   (branch: «المرسله إلي الرئيسي», main: «المرسله إلي الافرع»)
 * - INCOMING: sent to it from another warehouse, not received yet
 *   (branch: «المرسله من الرئيسي», main: «المرسله من الافرع»)
 * - WITH_AGENT: returned orders still with the branch's delivery agents
 */
exports.returnsStatusSchema = zod_1.z.enum([
    "IN_REPOSITORY",
    "SENT",
    "INCOMING",
    "WITH_AGENT",
]);
/** Statuses listed by group first: agents, or branches (main warehouse). */
exports.returnsGroupStatusSchema = zod_1.z.enum([
    "SENT",
    "INCOMING",
    "WITH_AGENT",
]);
exports.returnsOrdersQuerySchema = zod_1.z.object({
    status: exports.returnsStatusSchema,
    /** Agent id (WITH_AGENT) or branch id (SENT / INCOMING); 0 = unknown branch */
    group_id: zod_1.z.coerce.number().int().min(0).optional(),
    page: zod_1.z.coerce.number().int().min(1).optional().default(1),
    size: zod_1.z.coerce.number().int().min(1).max(50).optional().default(20),
});
const RETURN_STATUSES = ["RETURNED", "PARTIALLY_RETURNED", "REPLACED"];
/** Group of orders whose source warehouse is not known (or was removed). */
const UNKNOWN_BRANCH = 0;
/**
 * The employee's returns warehouse («مخزن الموظف»): the one the account is
 * linked to (also what the token's type / mainRepository come from). Null
 * when that warehouse is not a returns warehouse (export warehouse employees
 * keep their cards).
 */
async function getReturnsContext(user) {
    if (user.role !== "REPOSITORIY_EMPLOYEE" || !user.companyID)
        return null;
    const employee = await db_1.prisma.employee.findUnique({
        where: { id: user.id },
        select: {
            branchId: true,
            repository: {
                select: {
                    id: true,
                    name: true,
                    type: true,
                    mainRepository: true,
                    branchId: true,
                    companyId: true,
                },
            },
        },
    });
    const repository = employee?.repository;
    if (repository?.type !== "RETURN" || repository.companyId !== user.companyID)
        return null;
    return {
        companyId: user.companyID,
        // «مع المندوب»: the employee's branch agents (else the warehouse's branch)
        branchId: employee?.branchId ?? repository.branchId,
        repositoryId: repository.id,
        repositoryName: repository.name,
        mainRepository: repository.mainRepository,
    };
}
async function requireReturnsContext(user) {
    const context = await getReturnsContext(user);
    if (!context)
        throw new AppError_1.AppError("هذه القائمة لموظفي مخزن الراجع فقط", 403);
    return context;
}
/** The company's other returns warehouses (targets of SENT). */
async function otherReturnRepositories(context, branchId) {
    const repositories = await db_1.prisma.repository.findMany({
        where: {
            companyId: context.companyId,
            type: "RETURN",
            id: { not: context.repositoryId },
            branchId,
        },
        select: { id: true },
    });
    return repositories.map((repository) => repository.id);
}
async function returnsOrderWhere(context, status, groupId) {
    const base = {
        deleted: false,
        status: { in: [...RETURN_STATUSES] },
    };
    switch (status) {
        case "IN_REPOSITORY":
            return {
                ...base,
                repositoryId: context.repositoryId,
                secondaryStatus: "IN_REPOSITORY",
            };
        case "SENT":
            return {
                ...base,
                secondaryStatus: "IN_CAR",
                forwardedRepo: context.repositoryId,
                // By the target warehouses (uses the repository index)
                repositoryId: {
                    in: await otherReturnRepositories(context, groupId === undefined || groupId === UNKNOWN_BRANCH
                        ? undefined
                        : groupId),
                },
            };
        case "INCOMING": {
            const where = {
                ...base,
                repositoryId: context.repositoryId,
                secondaryStatus: "IN_CAR",
            };
            if (groupId === undefined)
                return where;
            if (groupId === UNKNOWN_BRANCH) {
                const known = await db_1.prisma.repository.findMany({
                    where: { companyId: context.companyId },
                    select: { id: true },
                });
                return {
                    ...where,
                    OR: [
                        { forwardedRepo: null },
                        { forwardedRepo: { notIn: known.map((repository) => repository.id) } },
                    ],
                };
            }
            const sources = await db_1.prisma.repository.findMany({
                where: { companyId: context.companyId, branchId: groupId },
                select: { id: true },
            });
            return {
                ...where,
                forwardedRepo: { in: sources.map((repository) => repository.id) },
            };
        }
        case "WITH_AGENT":
            return {
                ...base,
                secondaryStatus: "WITH_AGENT",
                companyId: context.companyId,
                deliveryAgentId: groupId,
                deliveryAgent: {
                    companyId: context.companyId,
                    branchId: context.branchId,
                },
            };
    }
}
const STATUS_NAMES = {
    IN_REPOSITORY: ["في المخزن", "في المخزن"],
    SENT: ["المرسله إلي الرئيسي", "المرسله إلي الافرع"],
    INCOMING: ["المرسله من الرئيسي", "المرسله من الافرع"],
    WITH_AGENT: ["مع المندوب", "مع المندوب"],
};
const statusName = (context, status) => STATUS_NAMES[status][context.mainRepository ? 1 : 0];
/** Home cards. Null for employees of an export warehouse. */
async function getReturnsRepositoryStatistics(user) {
    const context = await getReturnsContext(user);
    if (!context)
        return null;
    // Branch: what goes to / comes from the main warehouse; main: the reverse
    const order = context.mainRepository
        ? ["IN_REPOSITORY", "INCOMING", "SENT", "WITH_AGENT"]
        : ["IN_REPOSITORY", "SENT", "INCOMING", "WITH_AGENT"];
    const counts = await Promise.all(order.map(async (status) => db_1.prisma.order.count({ where: await returnsOrderWhere(context, status) })));
    return {
        repositoryName: context.repositoryName,
        mainRepository: context.mainRepository,
        statuses: order.map((status, index) => ({
            status,
            name: statusName(context, status),
            count: counts[index] ?? 0,
            // Agents, or (main warehouse) branches, before the orders
            grouped: status === "WITH_AGENT" ||
                (context.mainRepository &&
                    (status === "SENT" || status === "INCOMING")),
        })),
    };
}
const sortGroups = (groups) => groups.sort((a, b) => b.count - a.count || a.id - b.id);
/** Agents (WITH_AGENT) or branches (SENT / INCOMING) with their counts. */
async function getReturnsGroups(user, status) {
    const context = await requireReturnsContext(user);
    const where = await returnsOrderWhere(context, status);
    if (status === "WITH_AGENT") {
        const counts = await db_1.prisma.order.groupBy({
            by: ["deliveryAgentId"],
            where,
            _count: { id: true },
        });
        const ids = counts
            .map((row) => row.deliveryAgentId)
            .filter((id) => id !== null);
        const agents = await db_1.prisma.employee.findMany({
            where: { id: { in: ids } },
            select: { id: true, user: { select: { name: true } } },
        });
        const names = new Map(agents.map((agent) => [agent.id, agent.user.name]));
        const groups = counts
            .filter((row) => row.deliveryAgentId !== null)
            .map((row) => ({
            id: row.deliveryAgentId,
            name: names.get(row.deliveryAgentId) ?? "مندوب",
            count: row._count.id,
        }));
        return {
            name: statusName(context, status),
            total: groups.reduce((sum, group) => sum + group.count, 0),
            groups: sortGroups(groups),
        };
    }
    // By the branch of the other warehouse: the target (SENT) or source (INCOMING)
    const counts = status === "SENT"
        ? (await db_1.prisma.order.groupBy({
            by: ["repositoryId"],
            where,
            _count: { id: true },
        })).map((row) => ({ repositoryId: row.repositoryId, count: row._count.id }))
        : (await db_1.prisma.order.groupBy({
            by: ["forwardedRepo"],
            where,
            _count: { id: true },
        })).map((row) => ({
            repositoryId: row.forwardedRepo,
            count: row._count.id,
        }));
    const ids = counts
        .map((row) => row.repositoryId)
        .filter((id) => id !== null);
    const repositories = await db_1.prisma.repository.findMany({
        where: { id: { in: ids }, companyId: context.companyId },
        select: { id: true, branchId: true, branch: { select: { name: true } } },
    });
    const branchOf = new Map(repositories.map((repository) => [
        repository.id,
        { id: repository.branchId, name: repository.branch.name },
    ]));
    const groups = new Map();
    for (const row of counts) {
        const branch = (row.repositoryId !== null &&
            branchOf.get(row.repositoryId)) || {
            id: UNKNOWN_BRANCH,
            name: "مخزن غير معروف",
        };
        const group = groups.get(branch.id) ?? { ...branch, count: 0 };
        group.count += row.count;
        groups.set(branch.id, group);
    }
    const list = sortGroups([...groups.values()]);
    return {
        name: statusName(context, status),
        total: list.reduce((sum, group) => sum + group.count, 0),
        groups: list,
    };
}
/** The orders of a card (and of one agent or branch). */
async function getReturnsOrders(user, query) {
    const context = await requireReturnsContext(user);
    const where = await returnsOrderWhere(context, query.status, query.group_id);
    const results = await db_1.prisma.order.findManyPaginated({ where, orderBy: { updatedAt: "desc" }, select: orders_responses_1.orderSelect }, { page: query.page, size: query.size, withCount: true });
    return {
        name: statusName(context, query.status),
        count: results.dataCount,
        pageCount: results.pagesCount,
        currentPage: results.currentPage,
        orders: results.data.map((order) => (0, orders_responses_1.orderReform)(order)),
    };
}
//# sourceMappingURL=returnsRepository.js.map