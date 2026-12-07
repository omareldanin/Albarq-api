import {EmployeeRole} from "@prisma/client";
import {z} from "zod";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import {catchAsync} from "../../lib/catchAsync";
import {redis} from "../../lib/redis";
import type {loggedInUserType} from "../../types/user";
import {getAgentDailyUsage} from "../orders/helpers/agentDailyLimit";

const BulkLimitSchema = z
  .object({
    limit: z.coerce.number().int().min(0).max(10000),
    /** Only this branch's delivery agents; none = all of the company. */
    branchID: z.coerce.number().int().positive().nullish(),
  })
  .strict();

/** A delivery agent's daily limit and how many orders he was assigned today. */
export const getAgentDailyOrders = catchAsync(async (req, res) => {
  const user = res.locals.user as loggedInUserType;
  const agentId = z.coerce
    .number()
    .int()
    .positive()
    .parse(req.params.employeeID);
  const usage = await getAgentDailyUsage(agentId);
  if (!usage || (user.companyID && usage.companyId !== user.companyID)) {
    throw new AppError("المندوب غير موجود", 404);
  }
  const {companyId: _companyId, ...data} = usage;
  res.status(200).json({status: "success", data});
});

/** Company manager: one daily limit for all delivery agents (or one branch's). */
export const setAgentsDailyLimit = catchAsync(async (req, res) => {
  const user = res.locals.user as loggedInUserType;
  if (!user.companyID) {
    throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
  }
  const {limit, branchID} = BulkLimitSchema.parse(req.body);
  const updated = await prisma.employee.updateMany({
    where: {
      companyId: user.companyID,
      role: EmployeeRole.DELIVERY_AGENT,
      deleted: false,
      ...(branchID ? {branchId: branchID} : {}),
    },
    data: {dailyOrdersLimit: limit},
  });
  // Employees lists are cached
  const keys = await redis.keys("employees:*");
  if (keys.length) await redis.del(keys);
  res.status(200).json({status: "success", data: {count: updated.count, limit}});
});
