import {EmployeeRole, Prisma} from "@prisma/client";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import {isAlbarqCompany} from "../../lib/albarqCompany";
import type {loggedInUserType} from "../../types/user";
import {transactionSelect} from "../transactions/transactions.responses";
import type {
  EmployeeWalletCreateType,
  EmployeeWalletListType,
  EmployeeWalletResetType,
  EmployeeWalletTargetsType,
  EmployeeWalletTopUpType,
  EmployeeWalletTransactionCreateType,
  EmployeeWalletTransactionsExportType,
  EmployeeWalletTransactionsType,
  EmployeeWalletUpdateType,
  WalletReportsListType,
} from "./employeeWallets.dto";
import {employeeWalletSelect} from "./employeeWallets.responses";
import {partyFromReport, reportPartySelect} from "./reportBalances";

const walletTransactionSelect = {
  ...transactionSelect,
  employeeWalletId: true,
  approved: true,
  // false = a top-up/reset entry that also moved money in the treasury
  forWallets: true,
  // set = a report transferred to this wallet
  reportId: true,
  // set = a loan paid to / an amount received from a client through this wallet
  clientLoan: {select: {id: true, kind: true, reportId: true, deleted: true}},
  branchLoan: {select: {id: true, kind: true, reportId: true, deleted: true}},
  // A report paid out / received for another amount: due − actual.
  reportBalance: {select: {amount: true}},
  companyLoan: {
    select: {
      id: true,
      kind: true,
      reportId: true,
      deleted: true,
      partnerCompany: {select: {id: true, name: true}},
    },
  },
  branchId: true,
  targetBranchId: true,
  targetClientId: true,
  targetBranch: {select: {id: true, name: true}},
  targetClient: {select: {id: true, user: {select: {name: true}}}},
} satisfies Prisma.TransactionSelect;

/** A wallet's report movement, with what the wallet page shows about the report. */
const walletReportMovementSelect = {
  id: true,
  type: true,
  paidAmount: true,
  approved: true,
  createdAt: true,
  updatedAt: true,
  createdBy: {select: {id: true, name: true}},
  // Set when it was paid out / received for another amount than its due.
  reportBalance: {select: {amount: true, reportId: true}},
  report: {
    select: {
      id: true,
      type: true,
      status: true,
      createdAt: true,
      clientReport: {
        select: {
          secondaryType: true,
          client: {select: {user: {select: {name: true}}}},
          store: {select: {name: true}},
        },
      },
      branchReport: {select: {type: true, branch: {select: {name: true}}}},
      companyReport: {select: {company: {select: {name: true}}}},
      deliveryAgentReport: {select: {deliveryAgent: {select: {user: {select: {name: true}}}}}},
      employeeReport: {select: {employee: {select: {user: {select: {name: true}}}}}},
    },
  },
} satisfies Prisma.TransactionSelect;

const reformReportMovement = (
  row: Prisma.TransactionGetPayload<{select: typeof walletReportMovementSelect}>,
) => {
  const report = row.report;
  const kind = (() => {
    switch (report?.type) {
      case "CLIENT":
        return {label: "كشف عميل", name: report.clientReport?.client.user.name, extra: report.clientReport?.store?.name};
      case "BRANCH":
        return {
          // «received» is البريد الصادر in the report screens.
          label: report.branchReport?.type === "received" ? "كشف فرع صادر" : "كشف فرع وارد",
          name: report.branchReport?.branch.name,
        };
      case "COMPANY":
        return {label: "كشف شركة", name: report.companyReport?.company.name};
      case "DELIVERY_AGENT":
        return {label: "كشف مندوب", name: report.deliveryAgentReport?.deliveryAgent.user.name};
      case "EMPLOYEE":
        return {label: "كشف نسب موظف", name: report.employeeReport?.employee?.user.name};
      default:
        return {label: "كشف", name: undefined};
    }
  })();
  return {
    transactionId: row.id,
    reportId: report?.id ?? null,
    reportType: report?.type ?? null,
    reportLabel: kind.label,
    entityName: kind.name ?? "-",
    store: "extra" in kind ? (kind.extra ?? null) : null,
    direction: row.type === "WITHDRAW" ? "PAY_OUT" : "RECEIVE",
    amount: row.paidAmount,
    /** What was actually paid out / received (settled only). */
    settledAmount: row.approved ? row.paidAmount - (row.reportBalance?.amount ?? 0) : null,
    /** Carried to the party's next report (negative: deducted from it); 0 when paid in full. */
    carried: row.reportBalance?.amount ?? 0,
    /** The next report that counted the carried balance. */
    carriedToReportId: row.reportBalance?.reportId ?? null,
    settled: row.approved,
    settledAt: row.approved ? row.updatedAt : null,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
  };
};


export class EmployeeWalletsRepository {
  private scope(user: loggedInUserType, branchID?: number) {
    if (
      !user.companyID ||
      ![EmployeeRole.COMPANY_MANAGER, EmployeeRole.BRANCH_MANAGER].some(
        (role) => role === user.role,
      ) ||
      // Without showTreatury a company manager can't manage wallets, at Albarq only.
      (user.role === "COMPANY_MANAGER" &&
        !user.showTreatury &&
        isAlbarqCompany(user.companyID))
    ) {
      throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
    }

    if (user.role === EmployeeRole.BRANCH_MANAGER) {
      if (
        !user.branchId ||
        (branchID !== undefined && branchID !== user.branchId)
      ) {
        throw new AppError("ليس مصرح لك بإدارة محافظ هذا الفرع", 403);
      }
      return {companyId: user.companyID, branchId: user.branchId};
    }

    return {companyId: user.companyID, branchId: branchID};
  }

  private ownScope(user: loggedInUserType): Prisma.EmployeeWalletWhereInput {
    if (
      !user.companyID ||
      !Number.isInteger(user.id) ||
      user.id <= 0 ||
      ["ADMIN", "ADMIN_ASSISTANT", "CLIENT"].includes(user.role)
    ) {
      throw new AppError("ليس مصرح لك بعرض هذه القاصة", 403);
    }
    return {
      companyId: user.companyID,
      employeeId: user.id,
      employee: {is: {id: user.id, companyId: user.companyID, deleted: false}},
    };
  }

  getOwnWallets = async (user: loggedInUserType) =>
    prisma.employeeWallet.findMany({
      where: this.ownScope(user),
      select: employeeWalletSelect,
      orderBy: {id: "desc"},
    });

  getOwnWallet = async (
    user: loggedInUserType,
    walletID: number,
    findWallet: (
      where: Prisma.EmployeeWalletWhereInput,
    ) => Promise<Prisma.EmployeeWalletGetPayload<{
      select: typeof employeeWalletSelect;
    }> | null> = async (where) =>
      prisma.employeeWallet.findFirst({where, select: employeeWalletSelect}),
  ) => {
    const wallet = await findWallet({id: walletID, ...this.ownScope(user)});
    if (!wallet)
      throw new AppError("القاصة غير موجودة أو غير مرتبطة بحسابك", 404);
    return wallet;
  };

  getOwnWalletFilters = async (user: loggedInUserType, walletID: number) => {
    const wallet = await this.getOwnWallet(user, walletID);
    const where = this.transactionWhere(wallet, {});
    const [branchRows, clientRows] = await Promise.all([
      prisma.transaction.findMany({
        where: {...where, targetBranchId: {not: null}},
        distinct: ["targetBranchId"],
        select: {targetBranch: {select: {id: true, name: true}}},
      }),
      prisma.transaction.findMany({
        where: {...where, targetClientId: {not: null}},
        distinct: ["targetClientId"],
        select: {
          targetClient: {select: {id: true, user: {select: {name: true}}}},
        },
      }),
    ]);
    return {
      branches: branchRows.flatMap((row) =>
        row.targetBranch ? [row.targetBranch] : [],
      ),
      clients: clientRows.flatMap((row) =>
        row.targetClient
          ? [{id: row.targetClient.id, name: row.targetClient.user.name}]
          : [],
      ),
    };
  };

  getOwnWalletTargets = async (
    user: loggedInUserType,
    walletID: number,
    filters: EmployeeWalletTargetsType,
  ) => {
    const wallet = await this.getOwnWallet(user, walletID);
    const {kind, search, page, size} = filters;
    if (kind === "branch") {
      const where: Prisma.BranchWhereInput = {
        companyId: wallet.companyId,
        name: search ? {contains: search, mode: "insensitive"} : undefined,
      };
      const [data, count] = await Promise.all([
        prisma.branch.findMany({
          where,
          select: {id: true, name: true},
          orderBy: {id: "asc"},
          skip: (page - 1) * size,
          take: size,
        }),
        prisma.branch.count({where}),
      ]);
      return {data, page, pagesCount: Math.ceil(count / size)};
    }
    const where: Prisma.ClientWhereInput = {
      companyId: wallet.companyId,
      deleted: false,
      user: search
        ? {name: {contains: search, mode: "insensitive"}}
        : undefined,
    };
    const [clients, count] = await Promise.all([
      prisma.client.findMany({
        where,
        select: {id: true, user: {select: {name: true}}},
        orderBy: {id: "asc"},
        skip: (page - 1) * size,
        take: size,
      }),
      prisma.client.count({where}),
    ]);
    return {
      data: clients.map((client) => ({id: client.id, name: client.user.name})),
      page,
      pagesCount: Math.ceil(count / size),
    };
  };

  createOwnTransaction = async (
    user: loggedInUserType,
    walletID: number,
    data: EmployeeWalletTransactionCreateType,
  ) => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const wallet = await this.getOwnWallet(
            user,
            walletID,
            async (where) =>
              tx.employeeWallet.findFirst({
                where,
                select: employeeWalletSelect,
              }),
          );
          if (data.targetBranchId) {
            const branch = await tx.branch.findFirst({
              where: {id: data.targetBranchId, companyId: wallet.companyId},
              select: {id: true},
            });
            if (!branch)
              throw new AppError("الفرع المستهدف غير موجود في هذه الشركة", 400);
          }
          if (data.targetClientId) {
            const client = await tx.client.findFirst({
              where: {
                id: data.targetClientId,
                companyId: wallet.companyId,
                deleted: false,
              },
              select: {id: true},
            });
            if (!client)
              throw new AppError(
                "العميل المستهدف غير موجود في هذه الشركة",
                400,
              );
          }
          // إيداع / سحب change the available balance at once (سحب also counts as spent).
          // approved marks an entry whose amount is in the balances.
          const deposit = data.type === "DEPOSIT";
          const withdraw = data.type === "WITHDRAW";
          if (withdraw && wallet.total < data.paidAmount) {
            throw new AppError(
              `الرصيد المتاح (${wallet.total.toLocaleString("en-US")}) لا يكفي للسحب (${data.paidAmount.toLocaleString("en-US")}). اطلب شحن المحفظة أولاً`,
              400,
            );
          }
          const created = await tx.transaction.create({
            data: {
              type: data.type,
              for: data.for,
              paidAmount: data.paidAmount,
              targetBranchId: data.targetBranchId,
              targetClientId: data.targetClientId,
              employeeWalletId: wallet.id,
              companyId: wallet.companyId,
              branchId: wallet.branchId,
              employeeId: user.id,
              createdById: user.id,
              forWallets: true,
              approved: deposit || withdraw,
              approvedforMain: false,
            },
            select: walletTransactionSelect,
          });
          if (deposit || withdraw) {
            await tx.employeeWallet.update({
              where: {id: wallet.id},
              data: deposit
                ? {total: {increment: data.paidAmount}}
                : {
                    total: {decrement: data.paidAmount},
                    paid: {increment: data.paidAmount},
                  },
            });
          }
          return created;
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.Serializable},
      );
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2034"
      ) {
        throw new AppError(
          "تم تغيير بيانات المحفظة، يرجى التحديث والمحاولة مرة أخرى",
          409,
        );
      }
      throw error;
    }
  };

  /**
   * The owner cancels a إيداع / سحب entry, reversing it on the balance. Entries recorded
   * before they changed the balance (approved false) are just removed.
   */
  cancelOwnTransaction = async (
    user: loggedInUserType,
    walletID: number,
    transactionID: number,
  ) => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const wallet = await this.getOwnWallet(user, walletID, async (where) =>
            tx.employeeWallet.findFirst({where, select: employeeWalletSelect}),
          );
          const entry = await tx.transaction.findFirst({
            where: {
              id: transactionID,
              employeeWalletId: wallet.id,
              forWallets: true,
              deleted: false,
              reportId: null,
              clientLoan: {is: null},
              branchLoan: {is: null},
              companyLoan: {is: null},
              type: {in: ["DEPOSIT", "WITHDRAW"]},
            },
            select: {id: true, type: true, paidAmount: true, approved: true},
          });
          if (!entry) {
            throw new AppError(
              "الحركة غير موجودة، أو تُلغى من تبويبها (الكشوفات أو العملاء أو الفروع أو الشركات)",
              404,
            );
          }
          const deposit = entry.type === "DEPOSIT";
          if (entry.approved && deposit && wallet.total < entry.paidAmount) {
            throw new AppError(
              `الرصيد المتاح (${wallet.total.toLocaleString("en-US")}) لا يكفي لإلغاء الإيداع (${entry.paidAmount.toLocaleString("en-US")})`,
              400,
            );
          }
          const removed = await tx.transaction.updateMany({
            where: {id: entry.id, deleted: false},
            data: {deleted: true},
          });
          if (removed.count !== 1)
            throw new AppError("تم تغيير الحركة، يرجى التحديث", 409);
          const updated = entry.approved
            ? await tx.employeeWallet.update({
                where: {id: wallet.id},
                data: deposit
                  ? {total: {decrement: entry.paidAmount}}
                  : {
                      total: {increment: entry.paidAmount},
                      paid: Math.max(0, wallet.paid - entry.paidAmount),
                    },
                select: employeeWalletSelect,
              })
            : wallet;
          return {wallet: updated};
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.Serializable},
      );
    } catch (error) {
      this.rethrowConflict(error);
    }
  };

  /** Two managers changing the same wallet at once: one of them gets a clear retry message. */
  private rethrowConflict(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2034"
    ) {
      throw new AppError(
        "تم تغيير بيانات المحفظة، يرجى التحديث والمحاولة مرة أخرى",
        409,
      );
    }
    throw error;
  }

  private treasuryEntryText(
    action: string,
    wallet: {id: number; employee: {user: {name: string}} | null},
    note?: string,
  ) {
    const who = wallet.employee?.user.name ?? "بدون موظف";
    return `${action} ${who} (قاصة #${wallet.id})${note ? ` - ${note}` : ""}`;
  }

  /**
   * Top up: the amount leaves the wallet's branch treasury (WITHDRAW) and is added
   * to the wallet's available balance, in one transaction.
   */
  topUpWallet = async (
    user: loggedInUserType,
    walletID: number,
    data: EmployeeWalletTopUpType,
  ) => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const wallet = await tx.employeeWallet.findFirst({
            where: {id: walletID, ...this.scope(user)},
            select: employeeWalletSelect,
          });
          if (!wallet) throw new AppError("محفظة الموظف غير موجودة", 404);
          this.scope(user, wallet.branchId);

          const treasuryEntry = await tx.transaction.create({
            data: {
              type: "WITHDRAW",
              for: this.treasuryEntryText("شحن محفظة", wallet, data.note),
              paidAmount: data.amount,
              companyId: wallet.companyId,
              branchId: wallet.branchId,
              employeeId: wallet.employeeId,
              employeeWalletId: wallet.id,
              createdById: user.id,
              // A treasury movement, approved through the treasury like any other entry.
              forWallets: false,
              approved: false,
              approvedforMain: false,
            },
            select: {id: true},
          });
          const updated = await tx.employeeWallet.update({
            where: {id: wallet.id},
            data: {total: {increment: data.amount}},
            select: employeeWalletSelect,
          });
          return {wallet: updated, treasuryTransactionId: treasuryEntry.id};
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.Serializable},
      );
    } catch (error) {
      this.rethrowConflict(error);
    }
  };

  /**
   * Reset: the available balance goes back to the wallet's branch treasury (DEPOSIT),
   * and the available and spent balances start again from zero, in one transaction.
   */
  resetWallet = async (
    user: loggedInUserType,
    walletID: number,
    data: EmployeeWalletResetType,
  ) => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const wallet = await tx.employeeWallet.findFirst({
            where: {id: walletID, ...this.scope(user)},
            select: employeeWalletSelect,
          });
          if (!wallet) throw new AppError("محفظة الموظف غير موجودة", 404);
          this.scope(user, wallet.branchId);
          if (wallet.total === 0 && wallet.paid === 0) {
            throw new AppError("المحفظة مصفّرة بالفعل", 400);
          }

          let treasuryTransactionId: number | null = null;
          if (wallet.total > 0) {
            const treasuryEntry = await tx.transaction.create({
              data: {
                type: "DEPOSIT",
                for: this.treasuryEntryText("تصفير محفظة", wallet, data.note),
                paidAmount: wallet.total,
                companyId: wallet.companyId,
                branchId: wallet.branchId,
                employeeId: wallet.employeeId,
                employeeWalletId: wallet.id,
                createdById: user.id,
                forWallets: false,
                approved: false,
                approvedforMain: false,
              },
              select: {id: true},
            });
            treasuryTransactionId = treasuryEntry.id;
          }
          const updated = await tx.employeeWallet.update({
            where: {id: wallet.id},
            data: {total: 0, paid: 0},
            select: employeeWalletSelect,
          });
          return {
            wallet: updated,
            movedToTreasury: Math.max(wallet.total, 0),
            treasuryTransactionId,
          };
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.Serializable},
      );
    } catch (error) {
      this.rethrowConflict(error);
    }
  };

  private async validateAssignment(
    companyId: number,
    branchId: number,
    employeeId?: number | null,
  ) {
    const branch = await prisma.branch.findFirst({
      where: {id: branchId, companyId},
      select: {id: true},
    });
    if (!branch) throw new AppError("الفرع غير موجود في هذه الشركة", 400);

    if (employeeId !== undefined && employeeId !== null) {
      const employee = await prisma.employee.findFirst({
        where: {id: employeeId, companyId, branchId, deleted: false},
        select: {id: true},
      });
      if (!employee) throw new AppError("الموظف غير موجود في هذا الفرع", 400);
    }
  }

  createWallet = async (
    user: loggedInUserType,
    data: EmployeeWalletCreateType,
  ) => {
    const branchId = user.branchId;
    const scope = this.scope(user, branchId);

    if (!branchId) throw new AppError("يجب تحديد الفرع", 400);

    await this.validateAssignment(scope.companyId, branchId, data.employeeID);

    return prisma.employeeWallet.create({
      data: {
        companyId: scope.companyId,
        branchId,
        employeeId: data.employeeID,
        createdById: user.id,
      },
      select: employeeWalletSelect,
    });
  };

  getWallets = async (
    user: loggedInUserType,
    filters: EmployeeWalletListType,
  ) => {
    const {page, size, branch_id, employee_id} = filters;
    const where: Prisma.EmployeeWalletWhereInput = {
      ...this.scope(user, branch_id),
      employeeId: employee_id,
    };
    const [data, count] = await Promise.all([
      prisma.employeeWallet.findMany({
        where,
        select: employeeWalletSelect,
        orderBy: {id: "desc"},
        skip: (page - 1) * size,
        take: size,
      }),
      prisma.employeeWallet.count({where}),
    ]);
    return {data, count, page, pagesCount: Math.ceil(count / size)};
  };

  getWallet = async (user: loggedInUserType, walletID: number) => {
    const wallet = await prisma.employeeWallet.findFirst({
      where: {id: walletID, ...this.scope(user)},
      select: employeeWalletSelect,
    });
    if (!wallet) throw new AppError("محفظة الموظف غير موجودة", 404);
    return wallet;
  };

  updateWallet = async (
    user: loggedInUserType,
    walletID: number,
    data: EmployeeWalletUpdateType,
  ) => {
    const wallet = await this.getWallet(user, walletID);
    const branchId = wallet.branchId;
    const employeeId =
      data.employeeID === undefined ? wallet.employeeId : data.employeeID;
    const scope = this.scope(user, branchId);
    const reassigning =
      branchId !== wallet.branchId || employeeId !== wallet.employeeId;

    if (reassigning) {
      if (wallet._count.transactions > 0) {
        throw new AppError(
          "لا يمكن تغيير فرع أو موظف محفظة مرتبطة بحركات مالية",
          409,
        );
      }
      await this.validateAssignment(scope.companyId, branchId, employeeId);
    }

    try {
      return await prisma.employeeWallet.update({
        where: {
          id: walletID,
          ...this.scope(user),
          updatedAt: wallet.updatedAt,
          ...(reassigning && {transactions: {none: {}}}),
        },
        data: {
          branchId,
          employeeId,
        },
        select: employeeWalletSelect,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2025"
      ) {
        throw new AppError(
          "تم تغيير المحفظة، يرجى تحديث البيانات والمحاولة مرة أخرى",
          409,
        );
      }
      throw error;
    }
  };

  deleteWallet = async (user: loggedInUserType, walletID: number) => {
    const wallet = await this.getWallet(user, walletID);
    if (wallet._count.transactions > 0) {
      throw new AppError("لا يمكن حذف محفظة مرتبطة بحركات مالية", 409);
    }
    try {
      await prisma.employeeWallet.delete({
        where: {
          id: walletID,
          ...this.scope(user),
          updatedAt: wallet.updatedAt,
          transactions: {none: {}},
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        ["P2003", "P2025"].includes(error.code)
      ) {
        throw new AppError(
          "تعذر حذف المحفظة بعد تغييرها أو ربطها بحركات مالية",
          409,
        );
      }
      throw error;
    }
  };

  private transactionWhere(
    wallet: {id: number; companyId: number; branchId: number},
    filters: EmployeeWalletTransactionsExportType,
  ): Prisma.TransactionWhereInput {
    const {
      type,
      approved,
      start_date,
      end_date,
      target_branch_id,
      target_client_id,
    } = filters;
    // Calendar dates follow Baghdad time; include the entire selected end day.
    const from = start_date
      ? new Date(`${start_date}T00:00:00+03:00`)
      : undefined;
    const until = end_date ? new Date(`${end_date}T00:00:00+03:00`) : undefined;
    if (until) until.setUTCDate(until.getUTCDate() + 1);
    return {
      employeeWalletId: wallet.id,
      companyId: wallet.companyId,
      branchId: wallet.branchId,
      deleted: false,
      type,
      approved,
      targetBranchId: target_branch_id,
      targetClientId: target_client_id,
      createdAt: from || until ? {gte: from, lt: until} : undefined,
    };
  }

  getTransactionsExport = async (
    user: loggedInUserType,
    walletID: number,
    filters: EmployeeWalletTransactionsExportType,
    personal = false,
  ) => {
    const wallet = personal
      ? await this.getOwnWallet(user, walletID)
      : await this.getWallet(user, walletID);
    const transactions = await prisma.transaction.findMany({
      where: this.transactionWhere(wallet, filters),
      select: walletTransactionSelect,
      orderBy: {id: "desc"},
    });
    return {wallet, transactions};
  };

  getTransactions = async (
    user: loggedInUserType,
    walletID: number,
    filters: EmployeeWalletTransactionsType,
    personal = false,
  ) => {
    const wallet = personal
      ? await this.getOwnWallet(user, walletID)
      : await this.getWallet(user, walletID);
    const {page, size} = filters;
    const where = this.transactionWhere(wallet, filters);
    const [data, count] = await Promise.all([
      prisma.transaction.findMany({
        where,
        select: walletTransactionSelect,
        orderBy: {id: "desc"},
        skip: (page - 1) * size,
        take: size,
      }),
      prisma.transaction.count({where}),
    ]);
    return {data, count, page, pagesCount: Math.ceil(count / size)};
  };

  // ---------------- Reports transferred to a wallet ----------------

  /** The wallet: its owner's (personal) or, for managers, one in their scope. */
  walletFor = async (user: loggedInUserType, walletID: number, personal: boolean) =>
    personal ? this.getOwnWallet(user, walletID) : this.getWallet(user, walletID);

  private reportMovementWhere = (walletID: number, status: WalletReportsListType["status"]) =>
    ({
      employeeWalletId: walletID,
      forWallets: true,
      reportId: {not: null},
      deleted: false,
      report: {is: {deleted: false}},
      ...(status === "pending" ? {approved: false} : status === "settled" ? {approved: true} : {}),
    }) satisfies Prisma.TransactionWhereInput;

  listReportMovements = async (
    user: loggedInUserType,
    walletID: number,
    filters: WalletReportsListType,
    personal: boolean,
  ) => {
    const wallet = await this.walletFor(user, walletID, personal);
    const {page, size, status} = filters;
    const where = this.reportMovementWhere(wallet.id, status);
    const [rows, count, pendingTotals] = await Promise.all([
      prisma.transaction.findMany({
        where,
        orderBy: {id: "desc"},
        skip: (page - 1) * size,
        take: size,
        select: walletReportMovementSelect,
      }),
      prisma.transaction.count({where}),
      prisma.transaction.groupBy({
        by: ["type"],
        where: this.reportMovementWhere(wallet.id, "pending"),
        _sum: {paidAmount: true},
        _count: {id: true},
      }),
    ]);
    return {
      data: rows.map(reformReportMovement),
      count,
      page,
      pagesCount: Math.ceil(count / size),
      pending: {
        toPayOut: pendingTotals.find((row) => row.type === "WITHDRAW")?._sum.paidAmount ?? 0,
        toReceive: pendingTotals.find((row) => row.type === "DEPOSIT")?._sum.paidAmount ?? 0,
        count: pendingTotals.reduce((sum, row) => sum + row._count.id, 0),
      },
    };
  };

  /**
   * The wallet's owner pays out (صرف) or receives (استلام) a report transferred to it.
   * Pay out: pending and available go down, spent goes up. Receive: pending down, available up.
   * `settledAmount` is what was actually paid / received (the report's due when not given); the
   * difference is carried to the party's next report of the same kind (ReportBalance).
   */
  settleReportMovement = async (
    user: loggedInUserType,
    walletID: number,
    transactionID: number,
    settledAmount?: number,
  ) => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const wallet = await this.getOwnWallet(user, walletID, async (where) =>
            tx.employeeWallet.findFirst({where, select: employeeWalletSelect}),
          );
          const movement = await tx.transaction.findFirst({
            where: {id: transactionID, ...this.reportMovementWhere(wallet.id, "all")},
            select: {id: true, type: true, paidAmount: true, approved: true, reportId: true},
          });
          if (!movement?.reportId) throw new AppError("الكشف غير موجود في هذه القاصة", 404);
          if (movement.approved) throw new AppError("تم صرف/استلام هذا الكشف بالفعل", 400);

          // The report's due stays on the movement; the wallet moves what was actually paid.
          const due = movement.paidAmount;
          const amount = settledAmount ?? due;
          const carried = due - amount;
          const payOut = movement.type === "WITHDRAW";
          if (payOut && wallet.total < amount) {
            throw new AppError(
              `الرصيد المتاح (${wallet.total.toLocaleString("en-US")}) لا يكفي لصرف ${amount.toLocaleString("en-US")}. اطلب شحن المحفظة أولاً`,
              400,
            );
          }
          const party =
            carried !== 0
              ? partyFromReport(
                  await tx.report.findUnique({
                    where: {id: movement.reportId},
                    select: reportPartySelect,
                  }),
                )
              : null;
          if (carried !== 0 && !party) {
            throw new AppError("هذا الكشف يُصرف أو يُستلم بمبلغه كاملاً فقط", 400);
          }

          // Only one settlement, even if the button is pressed twice.
          const done = await tx.transaction.updateMany({
            where: {id: movement.id, approved: false, deleted: false},
            data: {approved: true},
          });
          if (done.count !== 1) throw new AppError("تم تغيير الكشف، يرجى التحديث", 409);

          // The whole due leaves «قيد التجهيز»; the balance moves by what was actually paid.
          const updated = await tx.employeeWallet.update({
            where: {id: wallet.id},
            data: payOut
              ? {pending: {decrement: due}, total: {decrement: amount}, paid: {increment: amount}}
              : {pending: {decrement: due}, total: {increment: amount}},
            select: employeeWalletSelect,
          });
          await tx.report.update({where: {id: movement.reportId}, data: {status: "PAID"}});
          if (carried !== 0 && party) {
            await tx.reportBalance.create({
              data: {
                ...party,
                companyId: wallet.companyId,
                amount: carried,
                sourceReportId: movement.reportId,
                sourceTransactionId: movement.id,
                createdById: user.id,
              },
            });
          }
          return {
            wallet: updated,
            transactionId: movement.id,
            reportId: movement.reportId,
            settledAmount: amount,
            /** Carried to the party's next report (negative: deducted from it). */
            carried,
          };
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.Serializable},
      );
    } catch (error) {
      this.rethrowConflict(error);
    }
  };

  /** A report transferred to the wallet, with what the receipt needs about its settlement. */
  getReportMovement = async (
    user: loggedInUserType,
    walletID: number,
    transactionID: number,
    personal: boolean,
  ) => {
    const wallet = await this.walletFor(user, walletID, personal);
    const movement = await prisma.transaction.findFirst({
      where: {id: transactionID, ...this.reportMovementWhere(wallet.id, "all")},
      select: {
        id: true,
        type: true,
        approved: true,
        reportId: true,
        updatedAt: true,
        paidAmount: true,
        reportBalance: {select: {amount: true}},
      },
    });
    if (!movement?.reportId) throw new AppError("الكشف غير موجود في هذه القاصة", 404);
    // The receipt confirms the payout/receipt, so it exists only after settlement.
    if (!movement.approved) {
      throw new AppError("يمكن طباعة الإيصال بعد صرف أو استلام الكشف فقط", 400);
    }
    return {
      reportId: movement.reportId,
      settlement: {
        walletID: wallet.id,
        employee: wallet.employee?.user.name ?? "-",
        direction: movement.type === "WITHDRAW" ? ("PAY_OUT" as const) : ("RECEIVE" as const),
        settledAt: movement.approved ? movement.updatedAt : null,
        settledAmount: movement.paidAmount - (movement.reportBalance?.amount ?? 0),
        carried: movement.reportBalance?.amount ?? 0,
      },
    };
  };
}
