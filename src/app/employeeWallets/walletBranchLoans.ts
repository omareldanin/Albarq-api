import fs from "node:fs/promises";
import path from "node:path";
import {Prisma} from "@prisma/client";
import Handlebars from "handlebars";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import {generatePDF} from "../../lib/generatePDF";
import type {loggedInUserType} from "../../types/user";
import type {
  BranchLoansTreasuryListType,
  WalletBranchLoanCreateType,
  WalletBranchLoansListType,
  WalletClientSearchType,
} from "./employeeWallets.dto";
import {EmployeeWalletsRepository} from "./employeeWallets.repository";
import {employeeWalletSelect} from "./employeeWallets.responses";

/**
 * Payouts to (إلى فرع) and receipts from (من فرع) another branch through an employee wallet.
 *
 * Both happen at once: the wallet balance changes immediately. Wallets of the main branch deal
 * with every branch of the company, and their entries are deducted from the branch's next
 * report drawn by the main branch:
 *   - FROM_BRANCH (the branch remits money before the report) from its صادر report
 *     (البريد الصادر, orderType "received"): the main branch receives less then;
 *   - TO_BRANCH (money paid to the branch before the report) from its وارد report
 *     (البريد الوارد, orderType "forwarded"): the main branch pays less then.
 * Wallets of other branches deal with their child branches (parentBranchId); their entries are
 * recorded only.
 */

const walletsRepository = new EmployeeWalletsRepository();

const formatAmount = (value: number) =>
  new Intl.NumberFormat("en-US").format(value);
const dates = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Baghdad",
});

/** The main branch is the one holding the company's main repository. */
export const isMainBranch = async (branchId?: number | null) => {
  if (!branchId) return false;
  const repository = await prisma.repository.findFirst({
    where: {branchId, mainRepository: true},
    select: {id: true},
  });
  return Boolean(repository);
};

/** Branches a wallet may deal with: all others for the main branch, otherwise its children. */
const counterpartWhere = (
  wallet: {companyId: number; branchId: number},
  main: boolean,
): Prisma.BranchWhereInput =>
  main
    ? {companyId: wallet.companyId, id: {not: wallet.branchId}}
    : {companyId: wallet.companyId, parentBranchId: wallet.branchId};

const branchLoanSelect = {
  id: true,
  kind: true,
  amount: true,
  note: true,
  deductible: true,
  createdAt: true,
  settledAt: true,
  reportId: true,
  branch: {select: {id: true, name: true}},
  createdBy: {select: {id: true, name: true}},
  transaction: {select: {id: true}},
} satisfies Prisma.BranchLoanSelect;

type BranchLoanRow = Prisma.BranchLoanGetPayload<{
  select: typeof branchLoanSelect;
}>;

const reformBranchLoan = (entry: BranchLoanRow) => ({
  id: entry.id,
  kind: entry.kind,
  amount: entry.amount,
  note: entry.note,
  /** Deducted from the branch's next report (main-branch wallets only). */
  deductible: entry.deductible,
  createdAt: entry.createdAt,
  reportId: entry.reportId,
  settledAt: entry.settledAt,
  status: entry.reportId ? ("settled" as const) : ("open" as const),
  branch: entry.branch,
  createdBy: entry.createdBy,
  transactionId: entry.transaction.id,
});

const walletBranchLoanWhere = (walletID: number) =>
  ({
    deleted: false,
    transaction: {employeeWalletId: walletID, deleted: false},
  }) satisfies Prisma.BranchLoanWhereInput;

const rethrowConflict = (error: unknown): never => {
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
};

// ---------------- Branch reports ----------------

/**
 * The open main-branch entries the new branch report deducts: receipts for a صادر report,
 * payouts for a وارد report. Only reports drawn by the main branch deduct them.
 */
export const getOpenBranchDeductions = async (args: {
  creatorBranchId?: number | null;
  branchId: number;
  orderType?: string | null;
}) => {
  const kind: "FROM_BRANCH" | "TO_BRANCH" =
    args.orderType === "received" ? "FROM_BRANCH" : "TO_BRANCH";
  if (!(await isMainBranch(args.creatorBranchId))) {
    return {ids: [] as number[], total: 0, kind};
  }
  const entries = await prisma.branchLoan.findMany({
    where: {
      branchId: args.branchId,
      kind,
      deductible: true,
      reportId: null,
      deleted: false,
      transaction: {deleted: false},
    },
    select: {id: true, amount: true},
  });
  return {
    ids: entries.map((entry) => entry.id),
    total: entries.reduce((sum, entry) => sum + entry.amount, 0),
    kind,
  };
};

/** Blocks a branch report whose net cannot cover what is deducted from it. */
export const assertBranchDeductionCovered = (
  open: {total: number; kind: "FROM_BRANCH" | "TO_BRANCH"},
  branchNet: number,
) => {
  if (open.total > 0 && open.total > branchNet) {
    throw new AppError(
      `لا يمكن عمل الكشف: ${open.kind === "FROM_BRANCH" ? "المبالغ المستلمة من الفرع" : "المبالغ المصروفة للفرع"} (${formatAmount(open.total)}) أكبر من صافي الكشف (${formatAmount(branchNet)})`,
      400,
    );
  }
};

/** Takes the entries into the report (only those still open) and records the total on it. */
export const settleBranchDeductions = async (
  ids: number[],
  reportId: number,
) => {
  if (ids.length === 0) return 0;
  return prisma.$transaction(async (tx) => {
    await tx.branchLoan.updateMany({
      where: {id: {in: ids}, reportId: null},
      data: {reportId, settledAt: new Date(), releasedReportId: null},
    });
    const settled = await tx.branchLoan.aggregate({
      where: {reportId},
      _sum: {amount: true},
    });
    const total = settled._sum.amount ?? 0;
    await tx.report.update({
      where: {id: reportId},
      data: {branchDeduction: total},
    });
    return total;
  });
};

// ---------------- Wallet side ----------------

export class WalletBranchLoansRepository {
  /** Branches the wallet may pay or receive from, and whether its entries are deducted. */
  searchBranches = async (
    user: loggedInUserType,
    walletID: number,
    filters: WalletClientSearchType,
  ) => {
    const wallet = await walletsRepository.getOwnWallet(user, walletID);
    const main = await isMainBranch(wallet.branchId);
    const {search, page, size} = filters;
    const where: Prisma.BranchWhereInput = {
      ...counterpartWhere(wallet, main),
      ...(search && {name: {contains: search, mode: "insensitive"}}),
    };
    const [branches, count] = await Promise.all([
      prisma.branch.findMany({
        where,
        select: {id: true, name: true},
        orderBy: {id: "asc"},
        skip: (page - 1) * size,
        take: size,
      }),
      prisma.branch.count({where}),
    ]);
    return {
      data: branches,
      page,
      pagesCount: Math.max(1, Math.ceil(count / size)),
      deductible: main,
    };
  };

  /** What the branch's next reports will deduct (main-branch wallets only). */
  branchBalance = async (
    user: loggedInUserType,
    walletID: number,
    branchID: number,
  ) => {
    const wallet = await walletsRepository.getOwnWallet(user, walletID);
    const main = await isMainBranch(wallet.branchId);
    const branch = await prisma.branch.findFirst({
      // AND, not a spread: the main-branch filter has its own «id» and would replace this one.
      where: {AND: [{id: branchID}, counterpartWhere(wallet, main)]},
      select: {id: true},
    });
    if (!branch) throw new AppError("الفرع غير متاح لهذه القاصة", 404);
    if (!main) return {deductible: false, receivedTotal: 0, paidTotal: 0};
    const open = await prisma.branchLoan.groupBy({
      by: ["kind"],
      where: {
        branchId: branch.id,
        deductible: true,
        reportId: null,
        deleted: false,
        transaction: {deleted: false},
      },
      _sum: {amount: true},
    });
    return {
      deductible: true,
      // Deducted from its next صادر report.
      receivedTotal:
        open.find((row) => row.kind === "FROM_BRANCH")?._sum.amount ?? 0,
      // Deducted from its next وارد report.
      paidTotal: open.find((row) => row.kind === "TO_BRANCH")?._sum.amount ?? 0,
    };
  };

  /** إلى فرع / من فرع: the movement, the entry and the wallet balance, together. */
  create = async (
    user: loggedInUserType,
    walletID: number,
    data: WalletBranchLoanCreateType,
  ) => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const wallet = await walletsRepository.getOwnWallet(
            user,
            walletID,
            async (where) =>
              tx.employeeWallet.findFirst({
                where,
                select: employeeWalletSelect,
              }),
          );
          const mainRepository = await tx.repository.findFirst({
            where: {branchId: wallet.branchId, mainRepository: true},
            select: {id: true},
          });
          const main = Boolean(mainRepository);
          const branch = await tx.branch.findFirst({
            where: {AND: [{id: data.branchID}, counterpartWhere(wallet, main)]},
            select: {id: true, name: true},
          });
          if (!branch) {
            throw new AppError(
              main
                ? "الفرع غير موجود في هذه الشركة"
                : "يمكن الصرف والاستلام مع الفروع التابعة لفرع هذه القاصة فقط",
              404,
            );
          }

          const payOut = data.kind === "TO_BRANCH";
          if (payOut && wallet.total < data.amount) {
            throw new AppError(
              `الرصيد المتاح (${formatAmount(wallet.total)}) لا يكفي للصرف (${formatAmount(data.amount)}). اطلب شحن المحفظة أولاً`,
              400,
            );
          }
          const note = data.note ?? "";
          const movement = await tx.transaction.create({
            data: {
              type: data.kind,
              for: `${payOut ? "صرف إلى الفرع" : "استلام من الفرع"} ${branch.name}${note ? ` - ${note}` : ""}`,
              paidAmount: data.amount,
              totalPaidAmount: data.amount,
              targetBranchId: branch.id,
              employeeWalletId: wallet.id,
              companyId: wallet.companyId,
              branchId: wallet.branchId,
              employeeId: wallet.employeeId,
              createdById: user.id,
              forWallets: true,
              approved: true,
              approvedforMain: false,
            },
            select: {id: true},
          });
          const entry = await tx.branchLoan.create({
            data: {
              companyId: wallet.companyId,
              branchId: branch.id,
              kind: data.kind,
              amount: data.amount,
              note,
              deductible: main,
              transactionId: movement.id,
              createdById: user.id,
            },
            select: branchLoanSelect,
          });
          const updated = await tx.employeeWallet.update({
            where: {id: wallet.id},
            data: payOut
              ? {
                  total: {decrement: data.amount},
                  paid: {increment: data.amount},
                }
              : {total: {increment: data.amount}},
            select: employeeWalletSelect,
          });
          return {entry: reformBranchLoan(entry), wallet: updated};
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.Serializable},
      );
    } catch (error) {
      return rethrowConflict(error);
    }
  };

  /** Cancels an entry no report deducted yet, reversing the wallet balance. */
  cancel = async (
    user: loggedInUserType,
    walletID: number,
    entryID: number,
  ) => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const wallet = await walletsRepository.getOwnWallet(
            user,
            walletID,
            async (where) =>
              tx.employeeWallet.findFirst({
                where,
                select: employeeWalletSelect,
              }),
          );
          const entry = await tx.branchLoan.findFirst({
            where: {id: entryID, ...walletBranchLoanWhere(wallet.id)},
            select: {
              id: true,
              kind: true,
              amount: true,
              reportId: true,
              transactionId: true,
            },
          });
          if (!entry)
            throw new AppError("العملية غير موجودة في هذه القاصة", 404);
          const payOut = entry.kind === "TO_BRANCH";
          if (entry.reportId) {
            throw new AppError(
              `لا يمكن الإلغاء: المبلغ خُصم من كشف رقم ${entry.reportId}، احذف الكشف أولاً`,
              400,
            );
          }
          if (!payOut && wallet.total < entry.amount) {
            throw new AppError(
              `الرصيد المتاح (${formatAmount(wallet.total)}) لا يكفي لإرجاع المبلغ (${formatAmount(entry.amount)}) للفرع`,
              400,
            );
          }

          const cancelled = await tx.branchLoan.updateMany({
            where: {id: entry.id, reportId: null, deleted: false},
            data: {deleted: true, deletedAt: new Date(), deletedById: user.id},
          });
          if (cancelled.count !== 1)
            throw new AppError("تم تغيير العملية، يرجى التحديث", 409);
          await tx.transaction.update({
            where: {id: entry.transactionId},
            data: {deleted: true},
          });
          const updated = await tx.employeeWallet.update({
            where: {id: wallet.id},
            data: payOut
              ? {
                  total: {increment: entry.amount},
                  paid: Math.max(0, wallet.paid - entry.amount),
                }
              : {total: {decrement: entry.amount}},
            select: employeeWalletSelect,
          });
          return {wallet: updated};
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.Serializable},
      );
    } catch (error) {
      return rethrowConflict(error);
    }
  };

  list = async (
    user: loggedInUserType,
    walletID: number,
    filters: WalletBranchLoansListType,
    personal: boolean,
  ) => {
    const wallet = await walletsRepository.walletFor(user, walletID, personal);
    const {page, size, status, kind} = filters;
    const base = walletBranchLoanWhere(wallet.id);
    const where: Prisma.BranchLoanWhereInput = {
      ...base,
      kind,
      ...(status === "open" && {reportId: null}),
      ...(status === "settled" && {reportId: {not: null}}),
    };
    const [rows, count, open, main] = await Promise.all([
      prisma.branchLoan.findMany({
        where,
        orderBy: {id: "desc"},
        skip: (page - 1) * size,
        take: size,
        select: branchLoanSelect,
      }),
      prisma.branchLoan.count({where}),
      prisma.branchLoan.groupBy({
        by: ["kind"],
        where: {...base, reportId: null},
        _sum: {amount: true},
        _count: {id: true},
      }),
      isMainBranch(wallet.branchId),
    ]);
    const openOf = (value: "TO_BRANCH" | "FROM_BRANCH") =>
      open.find((row) => row.kind === value);
    return {
      data: rows.map(reformBranchLoan),
      count,
      page,
      pagesCount: Math.max(1, Math.ceil(count / size)),
      /** Main-branch wallet: its entries are deducted from the branches' reports. */
      deductible: main,
      open: {
        paid: openOf("TO_BRANCH")?._sum.amount ?? 0,
        paidCount: openOf("TO_BRANCH")?._count.id ?? 0,
        received: openOf("FROM_BRANCH")?._sum.amount ?? 0,
        receivedCount: openOf("FROM_BRANCH")?._count.id ?? 0,
      },
    };
  };

  receiptPDF = async (
    user: loggedInUserType,
    walletID: number,
    entryID: number,
    personal: boolean,
  ) => {
    const wallet = await walletsRepository.walletFor(user, walletID, personal);
    const entry = await prisma.branchLoan.findFirst({
      where: {id: entryID, ...walletBranchLoanWhere(wallet.id)},
      select: {
        ...branchLoanSelect,
        company: {select: {name: true, logo: true}},
      },
    });
    if (!entry) throw new AppError("العملية غير موجودة في هذه القاصة", 404);

    return renderBranchLoanReceipt(entry, {
      id: wallet.id,
      employee: wallet.employee?.user.name ?? "-",
      branch: wallet.branch?.name ?? "-",
    });
  };

  // ---------------- Treasury (managers) ----------------

  /**
   * All wallets' payouts to / receipts from branches, for the treasury page. Branch managers see
   * the entries with their branch and those made from their branch's wallets.
   */
  listForTreasury = async (
    user: loggedInUserType,
    filters: BranchLoansTreasuryListType,
  ) => {
    const scope = treasuryScope(user);
    const {page, size, status, kind, branch_id} = filters;
    const filtersWhere: Prisma.BranchLoanWhereInput[] = [
      scope,
      {deleted: false, transaction: {deleted: false}},
      ...(branch_id ? [{branchId: branch_id}] : []),
      ...(kind ? [{kind}] : []),
    ];
    const where: Prisma.BranchLoanWhereInput = {
      AND: [
        ...filtersWhere,
        ...(status === "open" ? [{deductible: true, reportId: null}] : []),
        ...(status === "settled" ? [{reportId: {not: null}}] : []),
      ],
    };
    const [rows, count, open] = await Promise.all([
      prisma.branchLoan.findMany({
        where,
        orderBy: {id: "desc"},
        skip: (page - 1) * size,
        take: size,
        select: treasuryBranchLoanSelect,
      }),
      prisma.branchLoan.count({where}),
      // What the next branch reports will deduct.
      prisma.branchLoan.groupBy({
        by: ["kind"],
        where: {AND: [...filtersWhere, {deductible: true, reportId: null}]},
        _sum: {amount: true},
        _count: {id: true},
      }),
    ]);
    const openOf = (value: "TO_BRANCH" | "FROM_BRANCH") =>
      open.find((row) => row.kind === value);
    return {
      data: rows.map(reformTreasuryBranchLoan),
      count,
      page,
      pagesCount: Math.max(1, Math.ceil(count / size)),
      open: {
        paid: openOf("TO_BRANCH")?._sum.amount ?? 0,
        paidCount: openOf("TO_BRANCH")?._count.id ?? 0,
        received: openOf("FROM_BRANCH")?._sum.amount ?? 0,
        receivedCount: openOf("FROM_BRANCH")?._count.id ?? 0,
      },
    };
  };

  receiptForTreasury = async (user: loggedInUserType, entryID: number) => {
    const entry = await prisma.branchLoan.findFirst({
      where: {
        AND: [
          {id: entryID, deleted: false, transaction: {deleted: false}},
          treasuryScope(user),
        ],
      },
      select: {
        ...treasuryBranchLoanSelect,
        company: {select: {name: true, logo: true}},
      },
    });
    if (!entry) throw new AppError("العملية غير موجودة", 404);
    const wallet = entry.transaction.employeeWallet;
    return renderBranchLoanReceipt(
      entry,
      wallet
        ? {
            id: wallet.id,
            employee: wallet.employee?.user.name ?? "-",
            branch: wallet.branch?.name ?? "-",
          }
        : null,
    );
  };

  /** Branches the manager may pay or receive from through the treasury. */
  treasuryBranches = async (user: loggedInUserType, search?: string) => {
    const {companyId, branchId, main} = await treasurySide(user);
    return prisma.branch.findMany({
      where: {
        AND: [
          counterpartWhere({companyId, branchId}, main),
          search ? {name: {contains: search, mode: "insensitive"}} : {},
        ],
      },
      select: {id: true, name: true},
      orderBy: {id: "asc"},
    });
  };

  /**
   * صرف لفرع / استلام من فرع through the treasury (company or branch manager): a treasury
   * withdrawal / deposit and the entry, together. From the main branch's treasury it is
   * deducted from the branch's next report like a wallet's.
   */
  createForTreasury = async (
    user: loggedInUserType,
    data: WalletBranchLoanCreateType,
  ) => {
    const {companyId, branchId, main} = await treasurySide(user);
    const branch = await prisma.branch.findFirst({
      where: {
        AND: [{id: data.branchID}, counterpartWhere({companyId, branchId}, main)],
      },
      select: {id: true, name: true},
    });
    if (!branch) {
      throw new AppError(
        main
          ? "الفرع غير موجود في هذه الشركة"
          : "يمكن الصرف والاستلام مع الفروع التابعة لفرعك فقط",
        404,
      );
    }
    const payOut = data.kind === "TO_BRANCH";
    const note = data.note ?? "";
    const entry = await prisma.$transaction(async (tx) => {
      const movement = await tx.transaction.create({
        data: {
          type: payOut ? "WITHDRAW" : "DEPOSIT",
          for: `${payOut ? "صرف إلى الفرع" : "استلام من الفرع"} ${branch.name}${note ? ` - ${note}` : ""}`,
          paidAmount: data.amount,
          totalPaidAmount: data.amount,
          targetBranchId: branch.id,
          companyId,
          branchId,
          createdById: user.id,
          // The main treasury, like client loans paid from the treasury page.
          forWallets: false,
          approved: true,
          approvedforMain: true,
        },
        select: {id: true},
      });
      return tx.branchLoan.create({
        data: {
          companyId,
          branchId: branch.id,
          kind: data.kind,
          amount: data.amount,
          note,
          deductible: main,
          transactionId: movement.id,
          createdById: user.id,
        },
        select: treasuryBranchLoanSelect,
      });
    });
    return reformTreasuryBranchLoan(entry);
  };

  /** Cancels a treasury entry no report deducted yet; its treasury movement is deleted too. */
  cancelForTreasury = async (user: loggedInUserType, entryID: number) => {
    const entry = await prisma.branchLoan.findFirst({
      where: {
        AND: [
          {id: entryID, deleted: false, transaction: {deleted: false}},
          treasuryScope(user),
        ],
      },
      select: {
        id: true,
        reportId: true,
        transactionId: true,
        transaction: {select: {employeeWalletId: true}},
      },
    });
    if (!entry) throw new AppError("العملية غير موجودة", 404);
    if (entry.transaction.employeeWalletId) {
      throw new AppError(
        `هذه العملية من قاصة #${entry.transaction.employeeWalletId}، يلغيها صاحب القاصة من صفحة محفظتي`,
        400,
      );
    }
    if (entry.reportId) {
      throw new AppError(
        `لا يمكن الإلغاء: المبلغ خُصم من كشف رقم ${entry.reportId}، احذف الكشف أولاً`,
        400,
      );
    }
    await prisma.$transaction(async (tx) => {
      const cancelled = await tx.branchLoan.updateMany({
        where: {id: entry.id, reportId: null, deleted: false},
        data: {deleted: true, deletedAt: new Date(), deletedById: user.id},
      });
      if (cancelled.count !== 1)
        throw new AppError("تم تغيير العملية، يرجى التحديث", 409);
      await tx.transaction.update({
        where: {id: entry.transactionId},
        data: {deleted: true},
      });
    });
  };
}

/**
 * The treasury a manager's branch entries go through: the company's main treasury for company
 * managers, the manager's branch for branch managers.
 */
const treasurySide = async (user: loggedInUserType) => {
  treasuryScope(user);
  const companyId = user.companyID as number;
  let branchId = user.branchId ?? null;
  if (user.role === "COMPANY_MANAGER") {
    const mainRepository = await prisma.repository.findFirst({
      where: {companyId, mainRepository: true},
      select: {branchId: true},
    });
    branchId = mainRepository?.branchId ?? branchId;
  }
  if (!branchId) throw new AppError("لا يوجد فرع للخزنة", 400);
  return {companyId, branchId, main: await isMainBranch(branchId)};
};

const treasuryScope = (user: loggedInUserType): Prisma.BranchLoanWhereInput => {
  if (
    !user.companyID ||
    (user.role !== "COMPANY_MANAGER" && user.role !== "BRANCH_MANAGER")
  ) {
    throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
  }
  if (user.role === "BRANCH_MANAGER") {
    if (!user.branchId) throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
    return {
      companyId: user.companyID,
      // With their branch, or from their branch's wallets.
      OR: [
        {branchId: user.branchId},
        {transaction: {branchId: user.branchId}},
      ],
    };
  }
  return {companyId: user.companyID};
};

const treasuryBranchLoanSelect = {
  ...branchLoanSelect,
  transaction: {
    select: {
      id: true,
      employeeWallet: {
        select: {
          id: true,
          branch: {select: {id: true, name: true}},
          employee: {select: {user: {select: {name: true}}}},
        },
      },
    },
  },
} satisfies Prisma.BranchLoanSelect;

const reformTreasuryBranchLoan = (
  entry: Prisma.BranchLoanGetPayload<{select: typeof treasuryBranchLoanSelect}>,
) => {
  const wallet = entry.transaction.employeeWallet;
  return {
    ...reformBranchLoan(entry),
    wallet: wallet
      ? {
          id: wallet.id,
          employeeName: wallet.employee?.user.name ?? "",
          branch: wallet.branch,
        }
      : null,
  };
};

/** The A5 receipt of a payout to / receipt from a branch. */
const renderBranchLoanReceipt = async (
  entry: BranchLoanRow & {company: {name: string; logo: string | null}},
  /** null: paid / received through the treasury. */
  wallet: {id: number; employee: string; branch: string} | null,
) => {
  const payOut = entry.kind === "TO_BRANCH";
  const staticDir = path.resolve(__dirname, "../../static");
  const [template, font] = await Promise.all([
    fs.readFile(path.join(staticDir, "templates/clientLoanReceipt.hbs"), "utf8"),
    fs.readFile(path.join(staticDir, "fonts/Cairo-VariableFont_slntwght.ttf")),
  ]);
  const html = Handlebars.compile(template, {strict: true})({
    font: font.toString("base64"),
    company: entry.company.name,
    companyLogo: entry.company.logo?.trim() || "",
    title: payOut ? "إيصال صرف إلى فرع" : "إيصال استلام من فرع",
    receiptID: entry.id,
    date: dates.format(entry.createdAt),
    partyLabel: "الفرع",
    partyName: entry.branch.name,
    partyPhone: "",
    walletID: wallet?.id ?? 0,
    walletEmployee: wallet?.employee ?? "",
    source: "الخزنة",
    branch: wallet?.branch ?? "-",
    createdBy: entry.createdBy?.name ?? "-",
    note: entry.note,
    status: !entry.deductible
      ? "مسجّل، ولا يُخصم من الكشوفات"
      : entry.reportId
        ? `خُصم من كشف الفرع رقم ${entry.reportId}`
        : payOut
          ? "يُخصم من كشف الوارد القادم للفرع"
          : "يُخصم من كشف الصادر القادم للفرع",
    amountLabel: payOut ? "المبلغ المصروف" : "المبلغ المستلم",
    amount: entry.amount.toLocaleString("en-GB"),
    partySignature: payOut ? "توقيع مستلم الفرع" : "توقيع مسلِّم الفرع",
    employeeSignature: payOut ? "توقيع الموظف (الصارف)" : "توقيع الموظف (المستلم)",
  });
  return generatePDF(html, undefined, {
    landscape: false,
    format: "A5",
    waitUntil: "load",
  });
};

