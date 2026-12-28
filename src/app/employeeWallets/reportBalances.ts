import {Prisma, ReportType} from "@prisma/client";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import type {loggedInUserType} from "../../types/user";

/**
 * Balances carried between reports (رصيد مرحّل).
 *
 * When a report transferred to a wallet is paid out / received for another amount than its due,
 * the difference (due − actual) is kept for the report's party: the delivery agent, the client,
 * the branch (وارد / صادر), the partner company or the employee. The party's next report of the
 * same kind adds it to its due, whoever makes it (wallet or treasury):
 *   - positive: still to be paid / received (the agent still owes, the client is still owed...);
 *   - negative: more was paid / received, so the next report is that much less.
 */


/** Whose balance it is: the kind of report and the party, as stored on ReportBalance. */
export type BalanceParty = {
  type: ReportType;
  branchReportType?: string | null;
  forChildBranches?: boolean;
  clientId?: number | null;
  branchId?: number | null;
  partnerCompanyId?: number | null;
  deliveryAgentId?: number | null;
  employeeId?: number | null;
};

const formatAmount = (value: number) => new Intl.NumberFormat("en-US").format(value);

/** What partyFromReport needs of a report. */
export const reportPartySelect = {
  type: true,
  clientReport: {select: {clientId: true, secondaryType: true}},
  branchReport: {select: {branchId: true, type: true, forChildBranches: true}},
  companyReport: {select: {companyId: true, secondaryType: true}},
  deliveryAgentReport: {select: {deliveryAgentId: true}},
  employeeReport: {select: {employeeId: true}},
} satisfies Prisma.ReportSelect;

/** The party of a report that moves money; null for the others (returned reports...). */
export const partyFromReport = (
  report: Prisma.ReportGetPayload<{select: typeof reportPartySelect}> | null,
): BalanceParty | null => {
  if (!report) return null;
  switch (report.type) {
    case ReportType.CLIENT:
      return report.clientReport?.secondaryType === "DELIVERED"
        ? {type: report.type, clientId: report.clientReport.clientId}
        : null;
    case ReportType.BRANCH:
      return report.branchReport
        ? {
            type: report.type,
            branchId: report.branchReport.branchId,
            branchReportType: report.branchReport.type,
            forChildBranches: report.branchReport.forChildBranches,
          }
        : null;
    case ReportType.COMPANY:
      return report.companyReport?.secondaryType === "DELIVERED"
        ? {type: report.type, partnerCompanyId: report.companyReport.companyId}
        : null;
    case ReportType.DELIVERY_AGENT:
      return report.deliveryAgentReport
        ? {type: report.type, deliveryAgentId: report.deliveryAgentReport.deliveryAgentId}
        : null;
    case ReportType.EMPLOYEE:
      return report.employeeReport?.employeeId
        ? {type: report.type, employeeId: report.employeeReport.employeeId}
        : null;
    default:
      return null;
  }
};

/** The open balances of exactly this party (same kind of report). */
const partyWhere = (companyId: number, party: BalanceParty): Prisma.ReportBalanceWhereInput => {
  switch (party.type) {
    case ReportType.CLIENT:
      return {companyId, type: party.type, clientId: party.clientId ?? -1};
    case ReportType.BRANCH:
      return {
        companyId,
        type: party.type,
        branchId: party.branchId ?? -1,
        branchReportType: party.branchReportType || "forwarded",
        forChildBranches: party.forChildBranches ?? false,
      };
    case ReportType.COMPANY:
      return {companyId, type: party.type, partnerCompanyId: party.partnerCompanyId ?? -1};
    case ReportType.DELIVERY_AGENT:
      return {companyId, type: party.type, deliveryAgentId: party.deliveryAgentId ?? -1};
    case ReportType.EMPLOYEE:
      return {companyId, type: party.type, employeeId: party.employeeId ?? -1};
    default:
      return {id: -1};
  }
};

/** Open balances of a party, for its next report: their ids and total. */
export const getOpenBalances = async (companyId: number | null | undefined, party: BalanceParty | null) => {
  if (!companyId || !party) return {ids: [] as number[], total: 0, count: 0};
  const rows = await prisma.reportBalance.findMany({
    where: {...partyWhere(companyId, party), reportId: null},
    select: {id: true, amount: true},
  });
  return {
    ids: rows.map((row) => row.id),
    total: rows.reduce((sum, row) => sum + row.amount, 0),
    count: rows.length,
  };
};

/** Blocks a report whose due would be negative with a carried overpayment. */
export const assertCarryCovered = (args: {baseDue: number; carried: number}) => {
  if (args.carried < 0 && args.baseDue + args.carried < 0) {
    throw new AppError(
      `لا يمكن عمل الكشف: الرصيد السابق (${formatAmount(args.carried)}) أكبر من صافي الكشف (${formatAmount(args.baseDue)})`,
      400,
    );
  }
};

/** Takes the balances (only those still open) into the new report and records their total. */
export const takeBalances = async (ids: number[], reportId: number) => {
  if (ids.length === 0) return 0;
  return prisma.$transaction(async (tx) => {
    await tx.reportBalance.updateMany({
      where: {id: {in: ids}, reportId: null},
      data: {reportId, settledAt: new Date(), releasedReportId: null},
    });
    const taken = await tx.reportBalance.aggregate({
      where: {reportId},
      _sum: {amount: true},
    });
    const total = taken._sum.amount ?? 0;
    await tx.report.update({where: {id: reportId}, data: {carriedBalance: total}});
    return total;
  });
};

/** Text added to the report's movement when it carries a balance. */
export const carriedText = (carried: number) =>
  carried
    ? ` (مع رصيد سابق ${carried > 0 ? "+" : ""}${formatAmount(carried)})`
    : "";

// ---------------- Lists (treasury page, report screens) ----------------

const balanceSelect = {
  id: true,
  type: true,
  branchReportType: true,
  forChildBranches: true,
  amount: true,
  createdAt: true,
  settledAt: true,
  reportId: true,
  sourceReportId: true,
  client: {select: {id: true, user: {select: {name: true, phone: true}}}},
  branch: {select: {id: true, name: true}},
  partnerCompany: {select: {id: true, name: true}},
  deliveryAgent: {select: {id: true, user: {select: {name: true, phone: true}}}},
  employee: {select: {id: true, user: {select: {name: true, phone: true}}}},
  createdBy: {select: {id: true, name: true}},
  sourceTransaction: {
    select: {
      id: true,
      type: true,
      paidAmount: true,
      employeeWallet: {
        select: {
          id: true,
          branch: {select: {id: true, name: true}},
          employee: {select: {user: {select: {name: true}}}},
        },
      },
    },
  },
} satisfies Prisma.ReportBalanceSelect;

const reformBalance = (row: Prisma.ReportBalanceGetPayload<{select: typeof balanceSelect}>) => {
  const party =
    row.client
      ? {id: row.client.id, name: row.client.user.name, phone: row.client.user.phone}
      : row.branch
        ? {id: row.branch.id, name: row.branch.name, phone: ""}
        : row.partnerCompany
          ? {id: row.partnerCompany.id, name: row.partnerCompany.name, phone: ""}
          : row.deliveryAgent
            ? {id: row.deliveryAgent.id, name: row.deliveryAgent.user.name, phone: row.deliveryAgent.user.phone}
            : row.employee
              ? {id: row.employee.id, name: row.employee.user.name, phone: row.employee.user.phone}
              : null;
  const wallet = row.sourceTransaction.employeeWallet;
  const due = row.sourceTransaction.paidAmount;
  return {
    id: row.id,
    type: row.type,
    /** BRANCH: received = صادر, forwarded = وارد. */
    branchReportType: row.branchReportType,
    party,
    /** Added to the party's next report (negative: deducted). */
    amount: row.amount,
    /** The source report's due and what was actually paid / received. */
    sourceReportId: row.sourceReportId,
    sourceDue: due,
    settledAmount: due - row.amount,
    /** PAY_OUT (صرف) or RECEIVE (استلام), as the source report was settled. */
    direction: row.sourceTransaction.type === "WITHDRAW" ? ("PAY_OUT" as const) : ("RECEIVE" as const),
    status: row.reportId ? ("settled" as const) : ("open" as const),
    reportId: row.reportId,
    settledAt: row.settledAt,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    wallet: wallet
      ? {id: wallet.id, employeeName: wallet.employee?.user.name ?? "", branch: wallet.branch}
      : null,
  };
};

/**
 * Treasury page: company managers see the whole company; branch managers the balances left by
 * their branch's wallets.
 */
/**
 * Client and delivery agent balances: those of the clients / agents of one branch (the user's,
 * or for a company manager of the main branch the one chosen on the treasury page). Other
 * balances: the whole company for a company manager, the branch's wallets for a branch manager.
 */
const listScope = async (
  user: loggedInUserType,
  targetBranch?: number,
): Promise<Prisma.ReportBalanceWhereInput> => {
  if (!user.companyID || (user.role !== "COMPANY_MANAGER" && user.role !== "BRANCH_MANAGER")) {
    throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
  }
  const companyId = user.companyID;
  let branchId: number | null | undefined = user.branchId;
  if (user.role === "COMPANY_MANAGER") {
    if (user.mainRepository && targetBranch) branchId = targetBranch;
    if (!branchId) {
      const main = await prisma.repository.findFirst({
        where: {companyId, mainRepository: true},
        select: {branchId: true},
      });
      branchId = main?.branchId;
    }
  }
  if (!branchId) throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);

  return {
    companyId,
    OR: [
      {type: ReportType.CLIENT, client: {is: {branchId}}},
      {type: ReportType.DELIVERY_AGENT, deliveryAgent: {is: {branchId}}},
      {
        type: {notIn: [ReportType.CLIENT, ReportType.DELIVERY_AGENT]},
        ...(user.role === "BRANCH_MANAGER" ? {sourceTransaction: {branchId}} : {}),
      },
    ],
  };
};

export const listReportBalances = async (
  user: loggedInUserType,
  filters: {
    page: number;
    size: number;
    status: "open" | "settled" | "all";
    type?: ReportType;
    targetBranch?: number;
  },
) => {
  const scope = await listScope(user, filters.targetBranch);
  const base: Prisma.ReportBalanceWhereInput[] = [scope, ...(filters.type ? [{type: filters.type}] : [])];
  const where: Prisma.ReportBalanceWhereInput = {
    AND: [
      ...base,
      ...(filters.status === "open" ? [{reportId: null}] : []),
      ...(filters.status === "settled" ? [{reportId: {not: null}}] : []),
    ],
  };
  const [rows, count, open] = await Promise.all([
    prisma.reportBalance.findMany({
      where,
      orderBy: {id: "desc"},
      skip: (filters.page - 1) * filters.size,
      take: filters.size,
      select: balanceSelect,
    }),
    prisma.reportBalance.count({where}),
    prisma.reportBalance.groupBy({
      by: ["type"],
      where: {AND: [...base, {reportId: null}]},
      _sum: {amount: true},
      _count: {id: true},
    }),
  ]);
  return {
    data: rows.map(reformBalance),
    count,
    page: filters.page,
    pagesCount: Math.max(1, Math.ceil(count / filters.size)),
    /** Open balances per kind of report: total and how many. */
    open: open.map((row) => ({type: row.type, total: row._sum.amount ?? 0, count: row._count.id})),
  };
};

/** Before a report is made: the party's open balance its next report will add. */
export const previewOpenBalance = async (user: loggedInUserType, party: BalanceParty) => {
  if (!user.companyID || ["CLIENT", "CLIENT_ASSISTANT", "ADMIN", "ADMIN_ASSISTANT"].includes(user.role)) {
    throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
  }
  const {total, count} = await getOpenBalances(user.companyID, party);
  return {total, count};
};

/**
 * The balances that concern the user himself (app «المحاسبة»): a delivery agent's own, or a
 * branch manager's branch (its وارد and صادر reports). Null for other roles.
 */
const myBalancesScope = (user: loggedInUserType): Prisma.ReportBalanceWhereInput | null => {
  if (!user.companyID) return null;
  if (user.role === "DELIVERY_AGENT") {
    return {companyId: user.companyID, type: ReportType.DELIVERY_AGENT, deliveryAgentId: user.id};
  }
  if (user.role === "BRANCH_MANAGER" && user.branchId) {
    return {companyId: user.companyID, type: ReportType.BRANCH, branchId: user.branchId};
  }
  return null;
};

export const listMyReportBalances = async (
  user: loggedInUserType,
  filters: {page: number; size: number},
) => {
  const scope = myBalancesScope(user);
  if (!scope) throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
  const [rows, count, open] = await Promise.all([
    prisma.reportBalance.findMany({
      where: scope,
      orderBy: {id: "desc"},
      skip: (filters.page - 1) * filters.size,
      take: filters.size,
      select: balanceSelect,
    }),
    prisma.reportBalance.count({where: scope}),
    prisma.reportBalance.groupBy({
      by: ["branchReportType"],
      where: {AND: [scope, {reportId: null}]},
      _sum: {amount: true},
      _count: {id: true},
    }),
  ]);
  const openOf = (branchReportType: string | null) => {
    const row = open.find((item) => item.branchReportType === branchReportType);
    return {total: row?._sum.amount ?? 0, count: row?._count.id ?? 0};
  };
  return {
    kind: user.role === "DELIVERY_AGENT" ? ("DELIVERY_AGENT" as const) : ("BRANCH" as const),
    /**
     * Open balances (not in a report yet), + left to settle, − settled over.
     * Agent: what he still owes (+) / paid over (−), added to / deducted from his next report.
     * Branch: «وارد» (forwarded: paid to the branch) and «صادر» (received: paid by the branch).
     */
    open:
      user.role === "DELIVERY_AGENT"
        ? {agent: openOf(null)}
        : {forwarded: openOf("forwarded"), received: openOf("received")},
    data: rows.map(reformBalance),
    count,
    page: filters.page,
    pagesCount: Math.max(1, Math.ceil(count / filters.size)),
  };
};
