"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.setAgentsDailyLimit = exports.getAgentDailyOrders = void 0;
const client_1 = require("@prisma/client");
const zod_1 = require("zod");
const db_1 = require("../../database/db");
const AppError_1 = require("../../lib/AppError");
const catchAsync_1 = require("../../lib/catchAsync");
const redis_1 = require("../../lib/redis");
const agentDailyLimit_1 = require("../orders/helpers/agentDailyLimit");
const BulkLimitSchema = zod_1.z
    .object({
    limit: zod_1.z.coerce.number().int().min(0).max(10000),
    /** Only this branch's delivery agents; none = all of the company. */
    branchID: zod_1.z.coerce.number().int().positive().nullish(),
})
    .strict();
/** A delivery agent's daily limit and how many orders he was assigned today. */
exports.getAgentDailyOrders = (0, catchAsync_1.catchAsync)(async (req, res) => {
    const user = res.locals.user;
    const agentId = zod_1.z.coerce
        .number()
        .int()
        .positive()
        .parse(req.params.employeeID);
    const usage = await (0, agentDailyLimit_1.getAgentDailyUsage)(agentId);
    if (!usage || (user.companyID && usage.companyId !== user.companyID)) {
        throw new AppError_1.AppError("المندوب غير موجود", 404);
    }
    const { companyId: _companyId, ...data } = usage;
    res.status(200).json({ status: "success", data });
});
/** Company manager: one daily limit for all delivery agents (or one branch's). */
exports.setAgentsDailyLimit = (0, catchAsync_1.catchAsync)(async (req, res) => {
    const user = res.locals.user;
    if (!user.companyID) {
        throw new AppError_1.AppError("ليس مصرح لك القيام بهذا الفعل", 403);
    }
    const { limit, branchID } = BulkLimitSchema.parse(req.body);
    const updated = await db_1.prisma.employee.updateMany({
        where: {
            companyId: user.companyID,
            role: client_1.EmployeeRole.DELIVERY_AGENT,
            deleted: false,
            ...(branchID ? { branchId: branchID } : {}),
        },
        data: { dailyOrdersLimit: limit },
    });
    // Employees lists are cached
    const keys = await redis_1.redis.keys("employees:*");
    if (keys.length)
        await redis_1.redis.del(keys);
    res.status(200).json({ status: "success", data: { count: updated.count, limit } });
});
//# sourceMappingURL=agentDailyLimit.js.map