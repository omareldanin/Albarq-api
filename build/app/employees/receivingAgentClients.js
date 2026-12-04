"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setAgentClients = exports.getBranchAgentsClients = void 0;
const client_1 = require("@prisma/client");
const zod_1 = require("zod");
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const catchAsync_1 = require("../../lib/catchAsync");
const redis_1 = require("../../lib/redis");
const receivingAgentManager_1 = require("../orders/receivingAgentManager");
/**
 * A receiving agents manager links clients of his branch to the receiving agents of his branch.
 * Links to clients of other branches (made by the company) are shown as a count and never changed here.
 */
const AssignClientsSchema = zod_1.z.object({
    clientsIDs: zod_1.z.array(zod_1.z.coerce.number().int().positive()).max(5000),
});
const clearCaches = async () => {
    const keys = [...(await redis_1.redis.keys("employees:*")), ...(await redis_1.redis.keys("clients:*"))];
    if (keys.length)
        await redis_1.redis.del(keys);
};
const findAgent = async (scope, agentId) => {
    const agent = await db_1.prisma.employee.findFirst({
        where: { id: agentId, ...scope, role: client_1.EmployeeRole.RECEIVING_AGENT, deleted: false },
        select: { id: true },
    });
    if (!agent)
        throw new AppError_1.AppError("مندوب الاستلام غير موجود في فرعك", 404);
    return agent;
};
exports.getBranchAgentsClients = (0, catchAsync_1.catchAsync)(async (_req, res) => {
    const scope = (0, receivingAgentManager_1.receivingManagerScope)(res.locals.user);
    const [agents, clients] = await Promise.all([
        db_1.prisma.employee.findMany({
            where: { ...scope, role: client_1.EmployeeRole.RECEIVING_AGENT, deleted: false },
            orderBy: { id: "asc" },
            select: {
                id: true,
                user: { select: { name: true, phone: true } },
                inquiryClients: {
                    select: { client: { select: { id: true, branchId: true, deleted: true, user: { select: { name: true } } } } },
                },
            },
        }),
        db_1.prisma.client.findMany({
            where: { ...scope, deleted: false },
            orderBy: { id: "desc" },
            select: { id: true, user: { select: { name: true, phone: true } } },
        }),
    ]);
    res.status(200).json({
        status: "success",
        data: {
            agents: agents.map((agent) => {
                const linked = agent.inquiryClients.map((item) => item.client);
                const mine = linked.filter((client) => client.branchId === scope.branchId && !client.deleted);
                return {
                    id: agent.id,
                    name: agent.user.name,
                    phone: agent.user.phone,
                    clients: mine.map((client) => ({ id: client.id, name: client.user.name })),
                    otherBranchClientsCount: linked.filter((client) => client.branchId !== scope.branchId).length,
                };
            }),
            // Clients this manager can link (his branch only).
            clients: clients.map((client) => ({ id: client.id, name: client.user.name, phone: client.user.phone })),
        },
    });
});
exports.setAgentClients = (0, catchAsync_1.catchAsync)(async (req, res) => {
    const scope = (0, receivingAgentManager_1.receivingManagerScope)(res.locals.user);
    const agentId = zod_1.z.coerce.number().int().positive().parse(req.params.agentID);
    const clientsIDs = [...new Set(AssignClientsSchema.parse(req.body).clientsIDs)];
    await findAgent(scope, agentId);
    const allowed = await db_1.prisma.client.count({
        where: { id: { in: clientsIDs }, ...scope, deleted: false },
    });
    if (allowed !== clientsIDs.length) {
        throw new AppError_1.AppError("يمكنك ربط عملاء فرعك فقط", 400);
    }
    // Replace only this branch's links; links to other branches' clients stay as they are.
    await db_1.prisma.$transaction([
        db_1.prisma.receivingAgentClients.deleteMany({
            where: { agentId, client: scope, clientId: { notIn: clientsIDs } },
        }),
        db_1.prisma.receivingAgentClients.createMany({
            data: clientsIDs.map((clientId) => ({ agentId, clientId })),
            skipDuplicates: true,
        }),
    ]);
    await clearCaches();
    res.status(200).json({ status: "success", data: { agentId, clientsIDs } });
});
//# sourceMappingURL=receivingAgentClients.js.map