"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withAgentLock = exports.assertAgentCanTakeOrder = exports.getAgentDailyUsage = exports.countAssignedToday = exports.startOfBaghdadDay = void 0;
const client_1 = require("@prisma/client");
const db_1 = require("../../../database/db");
const AppError_1 = require("../../../lib/AppError");
/**
 * Daily limit of orders a delivery agent can be assigned (Employee.dailyOrdersLimit,
 * 0 = no limit). Counted from Order.deliveryAgentAssignedAt, so it resets at 12am
 * Baghdad time. Pickups from clients («مع مندوب الاستلام») don't count.
 */
// Iraq is UTC+3 all year (no daylight saving).
const BAGHDAD_OFFSET_MS = 3 * 60 * 60 * 1000;
/** 12am today in Baghdad, as a UTC Date. */
const startOfBaghdadDay = (now = new Date()) => {
    const local = new Date(now.getTime() + BAGHDAD_OFFSET_MS);
    local.setUTCHours(0, 0, 0, 0);
    return new Date(local.getTime() - BAGHDAD_OFFSET_MS);
};
exports.startOfBaghdadDay = startOfBaghdadDay;
/** Orders assigned to this agent today (and still his). */
const countAssignedToday = (agentId) => db_1.prisma.order.count({
    where: {
        deliveryAgentId: agentId,
        deleted: false,
        deliveryAgentAssignedAt: { gte: (0, exports.startOfBaghdadDay)() },
    },
});
exports.countAssignedToday = countAssignedToday;
/** The agent's limit and today's count; limit 0 means no limit. */
const getAgentDailyUsage = async (agentId) => {
    const agent = await db_1.prisma.employee.findUnique({
        where: { id: agentId },
        select: {
            role: true,
            dailyOrdersLimit: true,
            companyId: true,
            user: { select: { name: true } },
        },
    });
    if (!agent)
        return null;
    const limit = agent.role === client_1.EmployeeRole.DELIVERY_AGENT ? agent.dailyOrdersLimit : 0;
    const assignedToday = limit > 0 ? await (0, exports.countAssignedToday)(agentId) : 0;
    return {
        agentId,
        name: agent.user.name,
        companyId: agent.companyId,
        limit,
        assignedToday,
        remaining: limit > 0 ? Math.max(0, limit - assignedToday) : null,
    };
};
exports.getAgentDailyUsage = getAgentDailyUsage;
/** Throws when assigning one more order would pass the agent's limit today. */
const assertAgentCanTakeOrder = async (agentId) => {
    const usage = await (0, exports.getAgentDailyUsage)(agentId);
    if (!usage || usage.limit <= 0)
        return;
    if (usage.assignedToday >= usage.limit) {
        throw new AppError_1.AppError(`وصل المندوب ${usage.name} إلى الحد اليومي (${usage.limit} طلب)، يتجدد الساعة 12 ليلاً`, 400);
    }
};
exports.assertAgentCanTakeOrder = assertAgentCanTakeOrder;
// Assignments to the same agent run one after another, so parallel requests
// can't all pass the check together (the API runs as a single process).
const agentQueues = new Map();
const withAgentLock = async (agentId, task) => {
    const previous = agentQueues.get(agentId) ?? Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
        release = resolve;
    });
    const queued = previous.then(() => current);
    agentQueues.set(agentId, queued);
    await previous;
    try {
        return await task();
    }
    finally {
        release();
        if (agentQueues.get(agentId) === queued)
            agentQueues.delete(agentId);
    }
};
exports.withAgentLock = withAgentLock;
//# sourceMappingURL=agentDailyLimit.js.map