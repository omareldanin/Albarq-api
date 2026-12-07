import {EmployeeRole} from "@prisma/client";
import {prisma} from "../../../database/db";
import {AppError} from "../../../lib/AppError";

/**
 * Daily limit of orders a delivery agent can be assigned (Employee.dailyOrdersLimit,
 * 0 = no limit). Counted from Order.deliveryAgentAssignedAt, so it resets at 12am
 * Baghdad time. Pickups from clients («مع مندوب الاستلام») don't count.
 */

// Iraq is UTC+3 all year (no daylight saving).
const BAGHDAD_OFFSET_MS = 3 * 60 * 60 * 1000;

/** 12am today in Baghdad, as a UTC Date. */
export const startOfBaghdadDay = (now = new Date()) => {
  const local = new Date(now.getTime() + BAGHDAD_OFFSET_MS);
  local.setUTCHours(0, 0, 0, 0);
  return new Date(local.getTime() - BAGHDAD_OFFSET_MS);
};

/** Orders assigned to this agent today (and still his). */
export const countAssignedToday = (agentId: number) =>
  prisma.order.count({
    where: {
      deliveryAgentId: agentId,
      deleted: false,
      deliveryAgentAssignedAt: {gte: startOfBaghdadDay()},
    },
  });

/** The agent's limit and today's count; limit 0 means no limit. */
export const getAgentDailyUsage = async (agentId: number) => {
  const agent = await prisma.employee.findUnique({
    where: {id: agentId},
    select: {
      role: true,
      dailyOrdersLimit: true,
      companyId: true,
      user: {select: {name: true}},
    },
  });
  if (!agent) return null;
  const limit =
    agent.role === EmployeeRole.DELIVERY_AGENT ? agent.dailyOrdersLimit : 0;
  const assignedToday = limit > 0 ? await countAssignedToday(agentId) : 0;
  return {
    agentId,
    name: agent.user.name,
    companyId: agent.companyId,
    limit,
    assignedToday,
    remaining: limit > 0 ? Math.max(0, limit - assignedToday) : null,
  };
};

/** Throws when assigning one more order would pass the agent's limit today. */
export const assertAgentCanTakeOrder = async (agentId: number) => {
  const usage = await getAgentDailyUsage(agentId);
  if (!usage || usage.limit <= 0) return;
  if (usage.assignedToday >= usage.limit) {
    throw new AppError(
      `وصل المندوب ${usage.name} إلى الحد اليومي (${usage.limit} طلب)، يتجدد الساعة 12 ليلاً`,
      400,
    );
  }
};

// Assignments to the same agent run one after another, so parallel requests
// can't all pass the check together (the API runs as a single process).
const agentQueues = new Map<number, Promise<void>>();

export const withAgentLock = async <T>(
  agentId: number,
  task: () => Promise<T>,
): Promise<T> => {
  const previous = agentQueues.get(agentId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const queued = previous.then(() => current);
  agentQueues.set(agentId, queued);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (agentQueues.get(agentId) === queued) agentQueues.delete(agentId);
  }
};
