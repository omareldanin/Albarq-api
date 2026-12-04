import {EmployeeRole} from "@prisma/client";
import {z} from "zod";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import {catchAsync} from "../../lib/catchAsync";
import {redis} from "../../lib/redis";
import type {loggedInUserType} from "../../types/user";
import {receivingManagerScope} from "../orders/receivingAgentManager";

/**
 * A receiving agents manager links clients of his branch to the receiving agents of his branch.
 * Links to clients of other branches (made by the company) are shown as a count and never changed here.
 */

const AssignClientsSchema = z.object({
  clientsIDs: z.array(z.coerce.number().int().positive()).max(5000),
});

const clearCaches = async () => {
  const keys = [...(await redis.keys("employees:*")), ...(await redis.keys("clients:*"))];
  if (keys.length) await redis.del(keys);
};

const findAgent = async (scope: {companyId: number; branchId: number}, agentId: number) => {
  const agent = await prisma.employee.findFirst({
    where: {id: agentId, ...scope, role: EmployeeRole.RECEIVING_AGENT, deleted: false},
    select: {id: true},
  });
  if (!agent) throw new AppError("مندوب الاستلام غير موجود في فرعك", 404);
  return agent;
};

export const getBranchAgentsClients = catchAsync(async (_req, res) => {
  const scope = receivingManagerScope(res.locals.user as loggedInUserType);

  const [agents, clients] = await Promise.all([
    prisma.employee.findMany({
      where: {...scope, role: EmployeeRole.RECEIVING_AGENT, deleted: false},
      orderBy: {id: "asc"},
      select: {
        id: true,
        user: {select: {name: true, phone: true}},
        inquiryClients: {
          select: {client: {select: {id: true, branchId: true, deleted: true, user: {select: {name: true}}}}},
        },
      },
    }),
    prisma.client.findMany({
      where: {...scope, deleted: false},
      orderBy: {id: "desc"},
      select: {id: true, user: {select: {name: true, phone: true}}},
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
          clients: mine.map((client) => ({id: client.id, name: client.user.name})),
          otherBranchClientsCount: linked.filter((client) => client.branchId !== scope.branchId).length,
        };
      }),
      // Clients this manager can link (his branch only).
      clients: clients.map((client) => ({id: client.id, name: client.user.name, phone: client.user.phone})),
    },
  });
});

export const setAgentClients = catchAsync(async (req, res) => {
  const scope = receivingManagerScope(res.locals.user as loggedInUserType);
  const agentId = z.coerce.number().int().positive().parse(req.params.agentID);
  const clientsIDs = [...new Set(AssignClientsSchema.parse(req.body).clientsIDs)];

  await findAgent(scope, agentId);

  const allowed = await prisma.client.count({
    where: {id: {in: clientsIDs}, ...scope, deleted: false},
  });
  if (allowed !== clientsIDs.length) {
    throw new AppError("يمكنك ربط عملاء فرعك فقط", 400);
  }

  // Replace only this branch's links; links to other branches' clients stay as they are.
  await prisma.$transaction([
    prisma.receivingAgentClients.deleteMany({
      where: {agentId, client: scope, clientId: {notIn: clientsIDs}},
    }),
    prisma.receivingAgentClients.createMany({
      data: clientsIDs.map((clientId) => ({agentId, clientId})),
      skipDuplicates: true,
    }),
  ]);
  await clearCaches();

  res.status(200).json({status: "success", data: {agentId, clientsIDs}});
});
