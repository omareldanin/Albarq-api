import fs from "node:fs/promises";
import path from "node:path";
import {Prisma} from "@prisma/client";
import Handlebars from "handlebars";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import {generatePDF} from "../../lib/generatePDF";
import type {loggedInUserType} from "../../types/user";
import type {
  CompanyLoansTreasuryListType,
  WalletClientSearchType,
  WalletCompanyLoanCreateType,
  WalletCompanyLoansListType,
} from "./employeeWallets.dto";
import {EmployeeWalletsRepository} from "./employeeWallets.repository";
import {employeeWalletSelect} from "./employeeWallets.responses";
import {isMainBranch} from "./walletBranchLoans";

/**
 * Payouts to (سلفة للشركة) and receipts from (استلام من الشركة) a partner company: the company
 * whose forwarded orders we deliver and pay in its delivered company report (كشف الواصل).
 *
 * Both happen at once through a main-branch wallet or the main branch's treasury (company
 * managers, or the main branch's manager), and the partner's next
 * delivered company report counts them: payouts are deducted from what we pay it, receipts are
 * added (like a client's loans and credits).
 */

const walletsRepository = new EmployeeWalletsRepository();

const formatAmount = (value: number) =>
  new Intl.NumberFormat("en-US").format(value);
const dates = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Baghdad",
});

const MAIN_BRANCH_ONLY = "سلف واستلام الشركات من الفرع الرئيسي فقط";

/** New entries come only from the main branch (its wallets or its treasury). */
const assertMainBranch = async (branchId?: number | null) => {
  if (!(await isMainBranch(branchId))) throw new AppError(MAIN_BRANCH_ONLY, 403);
};

/** Every other company can be a partner (same list as the company reports screen). */
const partnerWhere = (companyId: number): Prisma.CompanyWhereInput => ({
  id: {not: companyId},
});

const companyLoanSelect = {
  id: true,
  kind: true,
  amount: true,
  note: true,
  createdAt: true,
  settledAt: true,
  reportId: true,
  partnerCompany: {select: {id: true, name: true}},
  createdBy: {select: {id: true, name: true}},
  transaction: {select: {id: true}},
} satisfies Prisma.CompanyLoanSelect;

type CompanyLoanRow = Prisma.CompanyLoanGetPayload<{
  select: typeof companyLoanSelect;
}>;

const reformCompanyLoan = (entry: CompanyLoanRow) => ({
  id: entry.id,
  kind: entry.kind,
  amount: entry.amount,
  note: entry.note,
  createdAt: entry.createdAt,
  /** The delivered company report that counted it. */
  reportId: entry.reportId,
  settledAt: entry.settledAt,
  status: entry.reportId ? ("settled" as const) : ("open" as const),
  company: entry.partnerCompany,
  createdBy: entry.createdBy,
  transactionId: entry.transaction.id,
});

const walletCompanyLoanWhere = (walletID: number) =>
  ({
    deleted: false,
    transaction: {employeeWalletId: walletID, deleted: false},
  }) satisfies Prisma.CompanyLoanWhereInput;

/** Not cancelled, and its movement not deleted. */
const activeEntry = {
  deleted: false,
  transaction: {deleted: false},
} satisfies Prisma.CompanyLoanWhereInput;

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

const openTotals = async (where: Prisma.CompanyLoanWhereInput) => {
  const open = await prisma.companyLoan.groupBy({
    by: ["kind"],
    where: {AND: [where, activeEntry, {reportId: null}]},
    _sum: {amount: true},
    _count: {id: true},
  });
  const of = (kind: "TO_COMPANY" | "FROM_COMPANY") =>
    open.find((row) => row.kind === kind);
  return {
    /** Deducted from the next delivered report. */
    paid: of("TO_COMPANY")?._sum.amount ?? 0,
    paidCount: of("TO_COMPANY")?._count.id ?? 0,
    /** Added to the next delivered report. */
    received: of("FROM_COMPANY")?._sum.amount ?? 0,
    receivedCount: of("FROM_COMPANY")?._count.id ?? 0,
  };
};

// ---------------- Delivered company reports ----------------

/** The partner's open entries that its new delivered company report counts. */
export const getOpenCompanyLoans = async (args: {
  companyId?: number | null;
  partnerCompanyId: number;
}) => {
  if (!args.companyId) {
    return {
      ids: [] as number[],
      loansTotal: 0,
      creditsTotal: 0,
      loansCount: 0,
      creditsCount: 0,
    };
  }
  const entries = await prisma.companyLoan.findMany({
    where: {
      ...activeEntry,
      companyId: args.companyId,
      partnerCompanyId: args.partnerCompanyId,
      reportId: null,
    },
    select: {id: true, kind: true, amount: true},
  });
  const of = (kind: "TO_COMPANY" | "FROM_COMPANY") =>
    entries.filter((entry) => entry.kind === kind);
  const sum = (kind: "TO_COMPANY" | "FROM_COMPANY") =>
    of(kind).reduce((total, entry) => total + entry.amount, 0);
  return {
    ids: entries.map((entry) => entry.id),
    loansTotal: sum("TO_COMPANY"),
    creditsTotal: sum("FROM_COMPANY"),
    loansCount: of("TO_COMPANY").length,
    creditsCount: of("FROM_COMPANY").length,
  };
};

/** Blocks a delivered report whose net (plus the amounts received) cannot cover the payouts. */
export const assertCompanyLoansCovered = (
  open: {loansTotal: number; creditsTotal: number},
  companyNet: number,
) => {
  if (open.loansTotal > 0 && open.loansTotal > companyNet + open.creditsTotal) {
    throw new AppError(
      `لا يمكن عمل كشف واصل لهذه الشركة: السلف المصروفة لها (${formatAmount(open.loansTotal)}) أكبر من صافي الكشف (${formatAmount(companyNet)})${
        open.creditsTotal
          ? ` مع المبالغ المستلمة منها (${formatAmount(open.creditsTotal)})`
          : ""
      }`,
      400,
    );
  }
};

/** Takes the entries (only those still open) into the report and records the totals on it. */
export const settleCompanyLoans = async (ids: number[], reportId: number) => {
  if (ids.length === 0) return {loans: 0, credits: 0};
  return prisma.$transaction(async (tx) => {
    await tx.companyLoan.updateMany({
      where: {id: {in: ids}, reportId: null},
      data: {reportId, settledAt: new Date(), releasedReportId: null},
    });
    const settled = await tx.companyLoan.groupBy({
      by: ["kind"],
      where: {reportId},
      _sum: {amount: true},
    });
    const loans =
      settled.find((row) => row.kind === "TO_COMPANY")?._sum.amount ?? 0;
    const credits =
      settled.find((row) => row.kind === "FROM_COMPANY")?._sum.amount ?? 0;
    await tx.report.update({
      where: {id: reportId},
      data: {companyLoansDeduction: loans, companyCredits: credits},
    });
    return {loans, credits};
  });
};

// ---------------- Wallet side ----------------

export class WalletCompanyLoansRepository {
  /** Partner companies the wallet may pay or receive from. */
  searchCompanies = async (
    user: loggedInUserType,
    walletID: number,
    filters: WalletClientSearchType,
  ) => {
    const wallet = await walletsRepository.getOwnWallet(user, walletID);
    await assertMainBranch(wallet.branchId);
    const {search, page, size} = filters;
    const where: Prisma.CompanyWhereInput = {
      ...partnerWhere(wallet.companyId),
      ...(search && {name: {contains: search, mode: "insensitive"}}),
    };
    const [companies, count] = await Promise.all([
      prisma.company.findMany({
        where,
        select: {id: true, name: true},
        orderBy: {id: "asc"},
        skip: (page - 1) * size,
        take: size,
      }),
      prisma.company.count({where}),
    ]);
    return {
      data: companies,
      page,
      pagesCount: Math.max(1, Math.ceil(count / size)),
    };
  };

  /** What the partner's next delivered report will deduct and add. */
  companyBalance = async (
    user: loggedInUserType,
    walletID: number,
    partnerID: number,
  ) => {
    const wallet = await walletsRepository.getOwnWallet(user, walletID);
    await assertMainBranch(wallet.branchId);
    return partnerBalance(wallet.companyId, partnerID);
  };

  /** سلفة للشركة / استلام من الشركة: the movement, the entry and the wallet balance, together. */
  create = async (
    user: loggedInUserType,
    walletID: number,
    data: WalletCompanyLoanCreateType,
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
          const mainRepository = wallet.branchId
            ? await tx.repository.findFirst({
                where: {branchId: wallet.branchId, mainRepository: true},
                select: {id: true},
              })
            : null;
          if (!mainRepository) throw new AppError(MAIN_BRANCH_ONLY, 403);
          const partner = await tx.company.findFirst({
            where: {AND: [{id: data.companyID}, partnerWhere(wallet.companyId)]},
            select: {id: true, name: true},
          });
          if (!partner) throw new AppError("الشركة غير موجودة", 404);

          const payOut = data.kind === "TO_COMPANY";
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
              for: `${payOut ? "سلفة للشركة" : "استلام من الشركة"} ${partner.name}${note ? ` - ${note}` : ""}`,
              paidAmount: data.amount,
              totalPaidAmount: data.amount,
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
          const entry = await tx.companyLoan.create({
            data: {
              companyId: wallet.companyId,
              partnerCompanyId: partner.id,
              kind: data.kind,
              amount: data.amount,
              note,
              transactionId: movement.id,
              createdById: user.id,
            },
            select: companyLoanSelect,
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
          return {entry: reformCompanyLoan(entry), wallet: updated};
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.Serializable},
      );
    } catch (error) {
      return rethrowConflict(error);
    }
  };

  /** Cancels an entry no report counted yet, reversing the wallet balance. */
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
          const entry = await tx.companyLoan.findFirst({
            where: {id: entryID, ...walletCompanyLoanWhere(wallet.id)},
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
          const payOut = entry.kind === "TO_COMPANY";
          if (entry.reportId) {
            throw new AppError(
              `لا يمكن الإلغاء: المبلغ حُسب في كشف الشركة رقم ${entry.reportId}، احذف الكشف أولاً`,
              400,
            );
          }
          if (!payOut && wallet.total < entry.amount) {
            throw new AppError(
              `الرصيد المتاح (${formatAmount(wallet.total)}) لا يكفي لإرجاع المبلغ (${formatAmount(entry.amount)}) للشركة`,
              400,
            );
          }

          const cancelled = await tx.companyLoan.updateMany({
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
    filters: WalletCompanyLoansListType,
    personal: boolean,
  ) => {
    const wallet = await walletsRepository.walletFor(user, walletID, personal);
    const {page, size, status, kind} = filters;
    const base = walletCompanyLoanWhere(wallet.id);
    const where: Prisma.CompanyLoanWhereInput = {
      ...base,
      kind,
      ...(status === "open" && {reportId: null}),
      ...(status === "settled" && {reportId: {not: null}}),
    };
    const [rows, count, open, main, anyEntry] = await Promise.all([
      prisma.companyLoan.findMany({
        where,
        orderBy: {id: "desc"},
        skip: (page - 1) * size,
        take: size,
        select: companyLoanSelect,
      }),
      prisma.companyLoan.count({where}),
      openTotals(base),
      isMainBranch(wallet.branchId),
      prisma.companyLoan.findFirst({where: base, select: {id: true}}),
    ]);
    return {
      data: rows.map(reformCompanyLoan),
      count,
      page,
      pagesCount: Math.max(1, Math.ceil(count / size)),
      open,
      /** A main-branch wallet: the only wallets that may add entries. */
      main,
      /** The wallet has entries (any status), e.g. from before only main-branch wallets could. */
      hasEntries: Boolean(anyEntry),
    };
  };

  receiptPDF = async (
    user: loggedInUserType,
    walletID: number,
    entryID: number,
    personal: boolean,
  ) => {
    const wallet = await walletsRepository.walletFor(user, walletID, personal);
    const entry = await prisma.companyLoan.findFirst({
      where: {id: entryID, ...walletCompanyLoanWhere(wallet.id)},
      select: {
        ...companyLoanSelect,
        company: {select: {name: true, logo: true}},
      },
    });
    if (!entry) throw new AppError("العملية غير موجودة في هذه القاصة", 404);
    return renderCompanyLoanReceipt(entry, {
      id: wallet.id,
      employee: wallet.employee?.user.name ?? "-",
      branch: wallet.branch?.name ?? "-",
    });
  };

  // ---------------- Treasury (managers) ----------------

  /**
   * All payouts to / receipts from partner companies (wallets and treasury), for the treasury
   * page. Branch managers see those made from their branch (its treasury and wallets).
   */
  listForTreasury = async (
    user: loggedInUserType,
    filters: CompanyLoansTreasuryListType,
  ) => {
    const scope = treasuryScope(user);
    const {page, size, status, kind, company_id} = filters;
    const filtersWhere: Prisma.CompanyLoanWhereInput[] = [
      scope,
      activeEntry,
      ...(company_id ? [{partnerCompanyId: company_id}] : []),
      ...(kind ? [{kind}] : []),
    ];
    const where: Prisma.CompanyLoanWhereInput = {
      AND: [
        ...filtersWhere,
        ...(status === "open" ? [{reportId: null}] : []),
        ...(status === "settled" ? [{reportId: {not: null}}] : []),
      ],
    };
    const [rows, count, open] = await Promise.all([
      prisma.companyLoan.findMany({
        where,
        orderBy: {id: "desc"},
        skip: (page - 1) * size,
        take: size,
        select: treasuryCompanyLoanSelect,
      }),
      prisma.companyLoan.count({where}),
      openTotals({AND: filtersWhere}),
    ]);
    return {
      data: rows.map(reformTreasuryCompanyLoan),
      count,
      page,
      pagesCount: Math.max(1, Math.ceil(count / size)),
      open,
    };
  };

  receiptForTreasury = async (user: loggedInUserType, entryID: number) => {
    const entry = await prisma.companyLoan.findFirst({
      where: {AND: [{id: entryID}, activeEntry, treasuryScope(user)]},
      select: {
        ...treasuryCompanyLoanSelect,
        company: {select: {name: true, logo: true}},
      },
    });
    if (!entry) throw new AppError("العملية غير موجودة", 404);
    const wallet = entry.transaction.employeeWallet;
    return renderCompanyLoanReceipt(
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

  /** Partner companies the manager may pay or receive from through the treasury. */
  treasuryCompanies = async (user: loggedInUserType, search?: string) => {
    treasuryScope(user);
    return prisma.company.findMany({
      where: {
        AND: [
          partnerWhere(user.companyID as number),
          search ? {name: {contains: search, mode: "insensitive"}} : {},
        ],
      },
      select: {id: true, name: true},
      orderBy: {id: "asc"},
      take: 100,
    });
  };

  /** Open totals of one partner, for the add form (treasury). */
  treasuryCompanyBalance = async (user: loggedInUserType, partnerID: number) => {
    const {companyId, branchId} = await treasurySide(user);
    await assertMainBranch(branchId);
    return partnerBalance(companyId, partnerID);
  };

  /**
   * سلفة للشركة / استلام من الشركة through the main branch's treasury (company managers, or the
   * main branch's manager): a treasury withdrawal / deposit and the entry, together. Counted in
   * the partner's next delivered report.
   */
  createForTreasury = async (
    user: loggedInUserType,
    data: WalletCompanyLoanCreateType,
  ) => {
    const {companyId, branchId} = await treasurySide(user);
    await assertMainBranch(branchId);
    const partner = await prisma.company.findFirst({
      where: {AND: [{id: data.companyID}, partnerWhere(companyId)]},
      select: {id: true, name: true},
    });
    if (!partner) throw new AppError("الشركة غير موجودة", 404);
    const payOut = data.kind === "TO_COMPANY";
    const note = data.note ?? "";
    const entry = await prisma.$transaction(async (tx) => {
      const movement = await tx.transaction.create({
        data: {
          type: payOut ? "WITHDRAW" : "DEPOSIT",
          for: `${payOut ? "سلفة للشركة" : "استلام من الشركة"} ${partner.name}${note ? ` - ${note}` : ""}`,
          paidAmount: data.amount,
          totalPaidAmount: data.amount,
          companyId,
          branchId,
          createdById: user.id,
          // The treasury, like branch entries paid from the treasury page.
          forWallets: false,
          approved: true,
          approvedforMain: true,
        },
        select: {id: true},
      });
      return tx.companyLoan.create({
        data: {
          companyId,
          partnerCompanyId: partner.id,
          kind: data.kind,
          amount: data.amount,
          note,
          transactionId: movement.id,
          createdById: user.id,
        },
        select: treasuryCompanyLoanSelect,
      });
    });
    return reformTreasuryCompanyLoan(entry);
  };

  /** Cancels a treasury entry no report counted yet; its treasury movement is deleted too. */
  cancelForTreasury = async (user: loggedInUserType, entryID: number) => {
    const entry = await prisma.companyLoan.findFirst({
      where: {AND: [{id: entryID}, activeEntry, treasuryScope(user)]},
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
        `لا يمكن الإلغاء: المبلغ حُسب في كشف الشركة رقم ${entry.reportId}، احذف الكشف أولاً`,
        400,
      );
    }
    await prisma.$transaction(async (tx) => {
      const cancelled = await tx.companyLoan.updateMany({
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

/** Open totals for a partner company, for the add form. */
const partnerBalance = async (companyId: number, partnerID: number) => {
  const partner = await prisma.company.findFirst({
    where: {AND: [{id: partnerID}, partnerWhere(companyId)]},
    select: {id: true},
  });
  if (!partner) throw new AppError("الشركة غير موجودة", 404);
  const open = await openTotals({companyId, partnerCompanyId: partner.id});
  return {
    // Deducted from its next delivered report.
    paidTotal: open.paid,
    // Added to its next delivered report.
    receivedTotal: open.received,
  };
};

/**
 * The treasury a manager's entries go through: the company's main treasury for company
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
  return {companyId, branchId};
};

const treasuryScope = (
  user: loggedInUserType,
): Prisma.CompanyLoanWhereInput => {
  if (
    !user.companyID ||
    (user.role !== "COMPANY_MANAGER" && user.role !== "BRANCH_MANAGER")
  ) {
    throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
  }
  if (user.role === "BRANCH_MANAGER") {
    if (!user.branchId) throw new AppError("ليس مصرح لك القيام بهذا الفعل", 403);
    // Made from their branch: its treasury or its wallets.
    return {companyId: user.companyID, transaction: {branchId: user.branchId}};
  }
  return {companyId: user.companyID};
};

const treasuryCompanyLoanSelect = {
  ...companyLoanSelect,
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
} satisfies Prisma.CompanyLoanSelect;

const reformTreasuryCompanyLoan = (
  entry: Prisma.CompanyLoanGetPayload<{
    select: typeof treasuryCompanyLoanSelect;
  }>,
) => {
  const wallet = entry.transaction.employeeWallet;
  return {
    ...reformCompanyLoan(entry),
    wallet: wallet
      ? {
          id: wallet.id,
          employeeName: wallet.employee?.user.name ?? "",
          branch: wallet.branch,
        }
      : null,
  };
};

/** The A5 receipt of a payout to / receipt from a partner company. */
const renderCompanyLoanReceipt = async (
  entry: CompanyLoanRow & {company: {name: string; logo: string | null}},
  /** null: paid / received through the treasury. */
  wallet: {id: number; employee: string; branch: string} | null,
) => {
  const payOut = entry.kind === "TO_COMPANY";
  const staticDir = path.resolve(__dirname, "../../static");
  const [template, font] = await Promise.all([
    fs.readFile(path.join(staticDir, "templates/clientLoanReceipt.hbs"), "utf8"),
    fs.readFile(path.join(staticDir, "fonts/Cairo-VariableFont_slntwght.ttf")),
  ]);
  const html = Handlebars.compile(template, {strict: true})({
    font: font.toString("base64"),
    company: entry.company.name,
    companyLogo: entry.company.logo?.trim() || "",
    title: payOut ? "إيصال سلفة لشركة" : "إيصال استلام من شركة",
    receiptID: entry.id,
    date: dates.format(entry.createdAt),
    partyLabel: "الشركة",
    partyName: entry.partnerCompany.name,
    partyPhone: "",
    walletID: wallet?.id ?? 0,
    walletEmployee: wallet?.employee ?? "",
    source: "الخزنة",
    branch: wallet?.branch ?? "-",
    createdBy: entry.createdBy?.name ?? "-",
    note: entry.note,
    status: entry.reportId
      ? `حُسب في كشف الشركة رقم ${entry.reportId}`
      : payOut
        ? "يُخصم من كشف الواصل القادم للشركة"
        : "يُضاف إلى كشف الواصل القادم للشركة",
    amountLabel: payOut ? "المبلغ المصروف" : "المبلغ المستلم",
    amount: entry.amount.toLocaleString("en-GB"),
    partySignature: payOut ? "توقيع مستلم الشركة" : "توقيع مسلِّم الشركة",
    employeeSignature: payOut ? "توقيع الموظف (الصارف)" : "توقيع الموظف (المستلم)",
  });
  return generatePDF(html, undefined, {
    landscape: false,
    format: "A5",
    waitUntil: "load",
  });
};
